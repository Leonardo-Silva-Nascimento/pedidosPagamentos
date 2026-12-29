import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Logger } from '../../shared/logger.ts';
import { providerDuration } from '../../shared/metrics.ts';
import { centsToDecimal, decimalToCents } from '../../shared/money.ts';
import type {
  ChargeRequest, CreateResult, NotificationResult, PaymentGateway, ProviderStatus, QueryResult,
} from './gateway.ts';

// Contrato: https://docs.pagsmile.com/reference/payin

const STATUS: Record<string, ProviderStatus> = {
  INITIAL: 'PENDING',
  PROCESSING: 'PENDING',
  RISK_CONTROLLING: 'PENDING',
  SUCCESS: 'PAID',
  EXPIRED: 'EXPIRED',
  CANCEL: 'FAILED',
  REFUSED: 'FAILED',
  REFUNDED: 'REFUNDED',
};

/** Codigos em que o provedor garante que nao ha cobranca pagavel. Todo o resto e tratado como incerto. */
const DEFINITIVE_CODES = new Set(['30000', '30001', '40001', '40002', '40004', '40005', '70001']);
const UNCERTAIN_SUB_CODES = new Set(['duplicate-out_trade_no', 'dublicate-order', 'dublicate-data', 'bank-side-busy', 'SYS-0001']);

const envelope = z.object({ code: z.string(), sub_code: z.string().optional() });
const createdBody = z.object({ trade_no: z.string().min(1), out_trade_no: z.string(), qr_code: z.string().min(1) });
const money = z.union([z.string(), z.number()]).transform(String);
const queriedBody = z.object({
  trade_no: z.string().min(1), out_trade_no: z.string(), trade_status: z.string(), order_amount: money, order_currency: z.string(),
});
const notificationBody = z.object({
  app_id: z.string(), trade_no: z.string().min(1), out_trade_no: z.string().min(1), trade_status: z.string(), amount: money, currency: z.string(),
});

type CallResult = { ok: true; body: unknown } | { ok: false; code: string };

export interface PagsmileOptions {
  baseUrl: string;
  appId: string;
  securityKey: string;
  notifyUrl: string;
  timeoutMs: number;
}

export class PagsmileGateway implements PaymentGateway {
  private readonly opts: PagsmileOptions;
  private readonly logger: Logger;

  constructor(opts: PagsmileOptions, logger: Logger) {
    this.opts = opts;
    this.logger = logger;
  }

  async createPixCharge(req: ChargeRequest): Promise<CreateResult> {
    const r = await this.call('create', '/trade/pay', {
      method: 'PIX',
      out_trade_no: req.outTradeNo,
      notify_url: this.opts.notifyUrl,
      subject: req.subject,
      content: req.subject,
      order_amount: centsToDecimal(req.amountCents),
      order_currency: 'BRL',
      buyer_id: req.buyerId,
      customer: {
        name: req.customer.name,
        email: req.customer.email,
        identify: { type: req.customer.document.length === 11 ? 'CPF' : 'CNPJ', number: req.customer.document },
      },
    });
    if (!r.ok) return { kind: 'uncertain', code: r.code };
    const env = envelope.safeParse(r.body);
    if (!env.success) return { kind: 'uncertain', code: 'INVALID_RESPONSE' };
    const { code, sub_code: subCode } = env.data;
    if (code !== '10000') {
      const definitive = DEFINITIVE_CODES.has(code) && !(subCode && UNCERTAIN_SUB_CODES.has(subCode));
      return { kind: definitive ? 'rejected' : 'uncertain', code: subCode ?? code };
    }
    const body = createdBody.safeParse(r.body);
    if (!body.success || body.data.out_trade_no !== req.outTradeNo) return { kind: 'uncertain', code: 'INVALID_RESPONSE' };
    return { kind: 'created', tradeNo: body.data.trade_no, qrCode: body.data.qr_code };
  }

  async query(outTradeNo: string): Promise<QueryResult> {
    const r = await this.call('query', '/trade/query', { out_trade_no: outTradeNo });
    if (!r.ok) return { kind: 'unavailable', code: r.code };
    const env = envelope.safeParse(r.body);
    if (!env.success) return { kind: 'unavailable', code: 'INVALID_RESPONSE' };
    // "not-exist" nao consta na documentacao; foi observado no sandbox.
    if (env.data.sub_code === 'not-exist') return { kind: 'not_found' };
    if (env.data.code !== '10000') return { kind: 'unavailable', code: env.data.sub_code ?? env.data.code };
    const body = queriedBody.safeParse(r.body);
    if (!body.success || body.data.out_trade_no !== outTradeNo) return { kind: 'unavailable', code: 'INVALID_RESPONSE' };
    const b = body.data;
    return { kind: 'found', trade: snapshot(b.out_trade_no, b.trade_no, b.trade_status, b.order_amount, b.order_currency) };
  }

  readNotification(rawBody: Buffer, header: string | undefined): NotificationResult {
    const signature = header?.split(',').map((p) => p.trim()).find((p) => p.startsWith('v2='))?.slice(3) ?? '';
    // A assinatura cobre os bytes originais do corpo. O "t" do cabecalho nao e assinado,
    // portanto nao serve contra replay: quem protege e a maquina de estados (ver ADR 0003).
    const expected = createHmac('sha256', this.opts.securityKey).update(rawBody).digest();
    const actual = Buffer.from(signature, 'hex');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return { kind: 'invalid_signature' };

    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return { kind: 'invalid_payload' };
    }
    const body = notificationBody.safeParse(json);
    if (!body.success || body.data.app_id !== this.opts.appId) return { kind: 'invalid_payload' };
    const b = body.data;
    return { kind: 'valid', trade: snapshot(b.out_trade_no, b.trade_no, b.trade_status, b.amount, b.currency) };
  }

  private async call(operation: 'create' | 'query', path: string, payload: object): Promise<CallResult> {
    const start = performance.now();
    let outcome = 'ok';
    try {
      const res = await fetch(new URL(path, this.opts.baseUrl), {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json; charset=UTF-8',
          authorization: `Basic ${Buffer.from(`${this.opts.appId}:${this.opts.securityKey}`).toString('base64')}`,
        },
        body: JSON.stringify({ app_id: this.opts.appId, timestamp: new Date().toISOString().slice(0, 19).replace('T', ' '), ...payload }),
        // Cobre a chamada inteira, inclusive a leitura do corpo.
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
      if (!res.ok) {
        outcome = `HTTP_${res.status}`;
        await res.body?.cancel();
        return { ok: false, code: outcome };
      }
      return { ok: true, body: await res.json() };
    } catch (err) {
      outcome = err instanceof SyntaxError ? 'INVALID_RESPONSE' : (err as Error).name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR';
      return { ok: false, code: outcome };
    } finally {
      const ms = performance.now() - start;
      providerDuration.observe({ operation, outcome }, ms / 1e3);
      this.logger.info({ operation, outcome, ms: Math.round(ms) }, 'chamada ao provedor');
    }
  }
}

const snapshot = (outTradeNo: string, tradeNo: string, rawStatus: string, amount: string, currency: string) => ({
  outTradeNo, tradeNo, rawStatus, currency, status: STATUS[rawStatus] ?? null, amountCents: decimalToCents(amount),
});
