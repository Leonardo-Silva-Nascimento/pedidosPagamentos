import { createHmac, randomInt } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/**
 * Simulador local do sandbox da Pagsmile. Reproduz o contrato documentado e as respostas observadas
 * no sandbox real. Existe porque um Pix de sandbox nao pode ser pago nem forcado a falhar sob demanda.
 */

export const MODES = {
  normal: 'Funcionamento normal',
  timeout_after_create: 'Cria a cobrança, mas não responde',
  timeout_before_create: 'Não cria e não responde',
  error_500: 'Responde HTTP 500',
  invalid_json: 'Responde HTML em vez de JSON',
  restricted: 'Recusa a criação (trade-type-restricted)',
} as const;
export type Mode = keyof typeof MODES;

export interface Trade {
  tradeNo: string;
  outTradeNo: string;
  amount: string;
  status: string;
  notifyUrl: string;
  subject: string;
}

export interface SimulatorOptions {
  appId: string;
  securityKey: string;
  /** Se falso, pagar nao envia webhook: util para exercitar a reconciliacao. */
  webhooks?: boolean;
}

export class Simulator {
  readonly trades = new Map<string, Trade>();
  readonly calls = { create: 0, query: 0 };
  mode: Mode = 'normal';
  webhooks: boolean;
  readonly server: Server;
  private readonly opts: SimulatorOptions;

  constructor(opts: SimulatorOptions) {
    this.opts = opts;
    this.webhooks = opts.webhooks ?? true;
    this.server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
  }

  /** Corpo e cabecalho de uma notificacao, assinados como a Pagsmile assina. */
  notification(trade: Trade, overrides: Record<string, unknown> = {}) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      amount: trade.amount, out_trade_no: trade.outTradeNo, method: 'PIX', trade_status: trade.status,
      trade_no: trade.tradeNo, currency: 'BRL', app_id: this.opts.appId, timestamp, ...overrides,
    });
    const v2 = createHmac('sha256', this.opts.securityKey).update(body).digest('hex');
    return { body, signature: `t=${timestamp},v2=${v2}` };
  }

  /** Muda o estado da cobranca e, se habilitado, notifica a aplicacao. Devolve o resultado da entrega. */
  async settle(outTradeNo: string, status: string): Promise<string> {
    const trade = this.trades.get(outTradeNo);
    if (!trade) return 'cobrança inexistente';
    trade.status = status;
    if (!this.webhooks) return 'webhook desligado';
    const { body, signature } = this.notification(trade);
    try {
      const res = await fetch(trade.notifyUrl, {
        method: 'POST', body, signal: AbortSignal.timeout(5_000),
        headers: { 'content-type': 'application/json', 'pagsmile-signature': signature },
      });
      return `HTTP ${res.status}: ${(await res.text()).slice(0, 100)}`;
    } catch (err) {
      return `falha na entrega: ${(err as Error).name}`;
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const path = new URL(req.url ?? '/', 'http://simulator').pathname;

    if (req.method === 'POST' && (path === '/trade/pay' || path === '/trade/query')) return this.api(path, req, raw, res);
    if (req.method === 'POST' && path === '/simulador/modo') {
      const form = new URLSearchParams(raw);
      const mode = form.get('mode') ?? '';
      if (mode in MODES) this.mode = mode as Mode;
      this.webhooks = form.has('webhooks');
      return this.redirect(res, `Aplicado: ${MODES[this.mode].toLowerCase()}, webhooks ${this.webhooks ? 'ligados' : 'desligados'}`);
    }
    if (req.method === 'POST' && path === '/simulador/liquidar') {
      const form = new URLSearchParams(raw);
      return this.redirect(res, await this.settle(form.get('id') ?? '', form.get('status') ?? 'SUCCESS'));
    }
    if (req.method === 'GET' && path === '/') {
      const msg = new URL(req.url ?? '/', 'http://simulator').searchParams.get('msg');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(this.page(msg));
      return;
    }
    res.writeHead(404).end();
  }

  private api(path: string, req: IncomingMessage, raw: string, res: ServerResponse): void {
    const json = (body: unknown) => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const fail = (sub_code: string) => json({ code: '40002', msg: 'Business Failed', sub_code, sub_msg: sub_code });
    const body = JSON.parse(raw) as Record<string, string>;
    const auth = `Basic ${Buffer.from(`${this.opts.appId}:${this.opts.securityKey}`).toString('base64')}`;
    if (req.headers.authorization !== auth || body.app_id !== this.opts.appId) return fail('app-not-match');

    if (path === '/trade/query') {
      this.calls.query++;
      if (this.mode === 'error_500') return void res.writeHead(500).end();
      const t = this.trades.get(body.out_trade_no ?? '');
      if (!t) return fail('not-exist');
      return json({
        code: '10000', msg: 'Success', trade_no: t.tradeNo, out_trade_no: t.outTradeNo,
        trade_status: t.status, order_currency: 'BRL', order_amount: t.amount,
      });
    }

    this.calls.create++;
    const outTradeNo = body.out_trade_no ?? '';
    if (this.mode === 'restricted') return fail('trade-type-restricted');
    if (this.mode === 'error_500') return void res.writeHead(500).end();
    if (this.mode === 'timeout_before_create') return;
    if (this.trades.has(outTradeNo)) return fail('duplicate-out_trade_no');
    const trade: Trade = {
      tradeNo: `${Date.now()}${randomInt(1e5, 1e6)}`, outTradeNo, amount: body.order_amount ?? '', status: 'PROCESSING',
      notifyUrl: body.notify_url ?? '', subject: body.subject ?? '',
    };
    this.trades.set(outTradeNo, trade);
    if (this.mode === 'timeout_after_create') return;
    if (this.mode === 'invalid_json') return void res.writeHead(200).end('<html>Bad gateway</html>');
    json({
      code: '10000', msg: 'Success', trade_no: trade.tradeNo, out_trade_no: outTradeNo, web_url: '', pay_url: '',
      trade_status: 'PROCESSING', qr_code: `SIMULADO-NAO-PAGAVEL-${outTradeNo}`,
    });
  }

  private redirect(res: ServerResponse, msg: string): void {
    res.writeHead(303, { location: `/?msg=${encodeURIComponent(msg)}` }).end();
  }

  private page(msg: string | null): string {
    const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const button = (id: string, status: string, label: string) =>
      `<form method="post" action="/simulador/liquidar"><input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="status" value="${status}"><button>${label}</button></form>`;
    const rows = [...this.trades.values()].reverse().map((t) => `<tr><td>${esc(t.subject)}<br><small>${esc(t.outTradeNo)}</small></td><td>R$ ${esc(t.amount)}</td><td>${esc(t.status)}</td><td class="acts">${button(t.outTradeNo, 'SUCCESS', 'Pagar')}${button(t.outTradeNo, 'EXPIRED', 'Expirar')}${button(t.outTradeNo, 'REFUNDED', 'Estornar')}</td></tr>`).join('');
    const options = Object.entries(MODES).map(([k, v]) => `<option value="${k}"${k === this.mode ? ' selected' : ''}>${v}</option>`).join('');
    return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Simulador de pagamentos</title>
<style>body{font:16px/1.5 system-ui;max-width:880px;margin:32px auto;padding:0 16px;color:#1c1917}h1{font-size:1.4rem}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:10px 8px;border-bottom:1px solid #ddd}.acts{display:flex;gap:6px;flex-wrap:wrap}form{margin:0}button,select{font:inherit;padding:4px 10px}.msg{background:#eef6ee;padding:8px 12px}.warn{background:#fdf0d5;padding:8px 12px}small{color:#666;word-break:break-all}</style>
<h1>Simulador de pagamentos</h1><p>Faz o papel da Pagsmile no ambiente local. Nenhum valor real é movimentado.</p>${msg ? `<p class="msg" role="status">${esc(msg)}</p>` : ''}
<form method="post" action="/simulador/modo"><label>Comportamento <select name="mode" onchange="this.form.submit()">${options}</select></label> <label><input type="checkbox" name="webhooks" onchange="this.form.submit()"${this.webhooks ? ' checked' : ''}> Enviar webhooks</label> <noscript><button>Aplicar</button></noscript></form>${this.mode === 'normal' && this.webhooks ? '' : '<p class="warn">Falha simulada ativa. Volte ao funcionamento normal ao terminar.</p>'}
<h2>Cobranças</h2>${rows ? `<table><tr><th>Cobrança</th><th>Valor</th><th>Estado</th><th>Ações</th></tr>${rows}</table>` : '<p>Nenhuma cobrança ainda. Crie um pedido na loja e recarregue.</p>'}</html>`;
  }
}
