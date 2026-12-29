import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { withTransaction, type Db } from '../../shared/db.ts';
import { conflict, notFound } from '../../shared/errors.ts';
import type { Logger } from '../../shared/logger.ts';
import { paymentTransitions } from '../../shared/metrics.ts';
import { addHistory, changeOrderStatus, lockOrder } from '../orders/orders.repo.ts';
import type { PaymentGateway, TradeSnapshot } from './gateway.ts';
import { claimDue, findActive, toPaymentView, type PaymentRow, type PaymentStatus } from './payments.repo.ts';

type Source = 'webhook' | 'reconciliation';
export type ApplyOutcome =
  | 'APPLIED' | 'NO_CHANGE' | 'IGNORED_STATUS' | 'UNKNOWN_PAYMENT' | 'AMOUNT_MISMATCH' | 'TRADE_NO_MISMATCH';

/**
 * Transicoes permitidas a partir de um aviso do provedor. PAID e aceito mesmo apos falha ou expiracao,
 * porque dinheiro recebido nunca pode ser ignorado. Nada tira um pagamento de PAID, exceto o estorno:
 * por isso avisos repetidos ou fora de ordem sao inofensivos.
 */
const ALLOWED: Record<'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED', PaymentStatus[]> = {
  PAID: ['CREATING', 'UNCERTAIN', 'PENDING', 'SUPERSEDED', 'FAILED', 'EXPIRED'],
  FAILED: ['CREATING', 'UNCERTAIN', 'PENDING', 'SUPERSEDED'],
  EXPIRED: ['CREATING', 'UNCERTAIN', 'PENDING', 'SUPERSEDED'],
  REFUNDED: ['CREATING', 'UNCERTAIN', 'PENDING', 'SUPERSEDED', 'FAILED', 'EXPIRED', 'PAID'],
};

const DAY = 86_400;

export class PaymentsService {
  private readonly db: Db;
  private readonly gateway: PaymentGateway;
  private readonly logger: Logger;
  private readonly graceSeconds: number;

  /** graceSeconds: idade minima para concluir que uma cobranca "nao encontrada" de fato nao existe. */
  constructor(db: Db, gateway: PaymentGateway, logger: Logger, graceSeconds: number) {
    this.db = db;
    this.gateway = gateway;
    this.logger = logger;
    this.graceSeconds = graceSeconds;
  }

  /**
   * Cria a cobranca Pix ou devolve a que ja esta ativa. O CPF/CNPJ apenas passa por aqui: nao e persistido.
   * 1) grava CREATING e confirma; 2) chama o provedor fora de transacao; 3) grava o resultado.
   * Uma queda entre os passos deixa um registro que o worker sabe resolver.
   */
  async start(orderId: string, document: string) {
    const { payment, order, isNew } = await withTransaction(this.db, async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (!order) throw notFound('Pedido');
      if (order.status !== 'AWAITING_PAYMENT') throw conflict('ORDER_NOT_PAYABLE', 'Este pedido não aguarda pagamento.');
      const active = await findActive(tx, orderId);
      if (active) return { payment: active, order, isNew: false };
      const id = randomUUID();
      const { rows } = await tx.query<PaymentRow>(
        `INSERT INTO payments (id, order_id, out_trade_no, status, amount_cents, next_check_at)
         VALUES ($1, $2, $3, 'CREATING', $4, now() + $5 * interval '1 second') RETURNING *`,
        [id, orderId, id.replaceAll('-', ''), order.total_cents, this.graceSeconds],
      );
      return { payment: rows[0]!, order, isNew: true };
    });
    if (!isNew) return toPaymentView(payment);

    const result = await this.gateway.createPixCharge({
      outTradeNo: payment.out_trade_no,
      amountCents: payment.amount_cents,
      subject: `Pedido ${order.number}`,
      buyerId: order.id,
      customer: { name: order.customer_name, email: order.customer_email, document },
    });

    // As guardas de status evitam sobrescrever um webhook que tenha chegado antes desta resposta.
    if (result.kind === 'created') {
      await this.db.query(
        `UPDATE payments SET status = 'PENDING', provider_trade_no = $2, qr_code = $3, check_attempts = 0,
           next_check_at = now() + interval '15 seconds', updated_at = now()
         WHERE id = $1 AND status IN ('CREATING', 'UNCERTAIN')`,
        [payment.id, result.tradeNo, result.qrCode],
      );
    } else if (result.kind === 'rejected') {
      await this.db.query(
        "UPDATE payments SET status = 'FAILED', failure_code = $2, next_check_at = NULL, updated_at = now() WHERE id = $1 AND status = 'CREATING'",
        [payment.id, result.code],
      );
    } else {
      await this.db.query(
        `UPDATE payments SET status = 'UNCERTAIN', failure_code = $2, next_check_at = now() + interval '3 seconds', updated_at = now()
         WHERE id = $1 AND status = 'CREATING'`,
        [payment.id, result.code],
      );
    }
    this.logger.info({ paymentId: payment.id, orderId, result: result.kind, code: 'code' in result ? result.code : undefined }, 'criacao de cobranca');
    const { rows } = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [payment.id]);
    if (rows[0]!.status !== 'CREATING') paymentTransitions.inc({ to: rows[0]!.status, source: 'create' });
    return toPaymentView(rows[0]!);
  }

  /**
   * Um administrador declara que tratou uma cobrança sinalizada (divergência ou estorno pendente):
   * limpa os sinais e registra quem fez e por quê. Nunca é automático — só um humano sabe se a
   * divergência foi investigada ou se o estorno foi feito no painel do provedor.
   */
  async resolveAttention(orderId: string, paymentId: string, actor: string, reason: string): Promise<void> {
    await withTransaction(this.db, async (tx) => {
      const order = await lockOrder(tx, orderId);
      if (!order) throw notFound('Pedido');
      const { rows } = await tx.query<PaymentRow>('SELECT * FROM payments WHERE id = $1 AND order_id = $2 FOR UPDATE', [paymentId, orderId]);
      const payment = rows[0];
      if (!payment) throw notFound('Cobrança');
      if (!payment.refund_required && payment.review_reason === null) {
        throw conflict('NOTHING_TO_RESOLVE', 'Esta cobrança não está sinalizada.');
      }
      await tx.query('UPDATE payments SET refund_required = false, review_reason = NULL, updated_at = now() WHERE id = $1', [paymentId]);
      // Auditoria: o status do pedido não muda; o registro documenta a decisão humana.
      await addHistory(tx, orderId, order.status, order.status, actor, `Sinalização resolvida: ${reason}`);
      this.logger.info({ paymentId, orderId, actor }, 'sinalizacao de pagamento resolvida');
    });
  }

  /** Aplica, de forma idempotente, o que o provedor informou sobre uma cobranca. */
  applyTrade(trade: TradeSnapshot, source: Source): Promise<ApplyOutcome> {
    return withTransaction(this.db, (tx) => this.applyInTx(tx, trade, source));
  }

  async applyInTx(tx: PoolClient, trade: TradeSnapshot, source: Source): Promise<ApplyOutcome> {
    const ref = await tx.query<{ order_id: string }>('SELECT order_id FROM payments WHERE out_trade_no = $1', [trade.outTradeNo]);
    if (!ref.rows[0]) return 'UNKNOWN_PAYMENT';
    // Ordem fixa de travas (pedido, depois pagamento) em todo o sistema: sem deadlock.
    const order = (await lockOrder(tx, ref.rows[0].order_id))!;
    const payment = (await tx.query<PaymentRow>('SELECT * FROM payments WHERE out_trade_no = $1 FOR UPDATE', [trade.outTradeNo])).rows[0]!;

    const review = async (outcome: 'AMOUNT_MISMATCH' | 'TRADE_NO_MISMATCH') => {
      await tx.query('UPDATE payments SET review_reason = $2, updated_at = now() WHERE id = $1', [payment.id, outcome]);
      this.logger.error({ paymentId: payment.id, orderId: order.id, outcome, source }, 'divergencia com o provedor');
      return outcome;
    };
    if (payment.provider_trade_no && payment.provider_trade_no !== trade.tradeNo) return review('TRADE_NO_MISMATCH');
    if (trade.status === null) return 'IGNORED_STATUS';
    if (trade.amountCents !== payment.amount_cents || trade.currency !== 'BRL') return review('AMOUNT_MISMATCH');

    if (!payment.provider_trade_no) {
      await tx.query('UPDATE payments SET provider_trade_no = $2 WHERE id = $1', [payment.id, trade.tradeNo]);
    }
    const to = trade.status;
    if (to === 'PENDING' || !ALLOWED[to].includes(payment.status)) return 'NO_CHANGE';

    let refundRequired = false;
    if (to === 'PAID') {
      if (order.status === 'AWAITING_PAYMENT') {
        await changeOrderStatus(tx, order, 'PAID', source, 'Pagamento confirmado pelo provedor');
      } else {
        // Pagamento em dobro ou de pedido cancelado: registrado e sinalizado para estorno.
        refundRequired = true;
        this.logger.warn({ paymentId: payment.id, orderId: order.id, orderStatus: order.status }, 'pagamento exige estorno');
      }
    } else if (to === 'REFUNDED' && payment.status === 'PAID' && !payment.refund_required && order.status === 'PAID') {
      await changeOrderStatus(tx, order, 'REFUNDED', source, 'Estorno confirmado pelo provedor');
    }
    await tx.query(
      `UPDATE payments SET status = $2, refund_required = $3, failure_code = $4, next_check_at = NULL, updated_at = now() WHERE id = $1`,
      [payment.id, to, refundRequired, to === 'FAILED' ? trade.rawStatus : null],
    );
    paymentTransitions.inc({ to, source });
    return 'APPLIED';
  }

  /** Um ciclo do worker: consulta no provedor os pagamentos ainda sem desfecho. */
  async reconcileDue(limit = 10): Promise<number> {
    const due = await claimDue(this.db, limit);
    const results = await Promise.allSettled(due.map((p) => this.reconcile(p)));
    results.forEach((r, i) => {
      if (r.status === 'rejected') this.logger.error({ err: r.reason as unknown, paymentId: due[i]!.id }, 'falha ao reconciliar');
    });
    return due.length;
  }

  private async reconcile(p: PaymentRow): Promise<void> {
    const ageSeconds = (Date.now() - p.created_at.getTime()) / 1e3;
    const unresolved = p.status === 'CREATING' || p.status === 'UNCERTAIN';
    const result = await this.gateway.query(p.out_trade_no);

    if (result.kind === 'found') {
      await this.applyTrade(result.trade, 'reconciliation');
      if (unresolved && result.trade.status === 'PENDING') {
        // A cobranca existe, mas a resposta com o QR Code se perdeu e a consulta nao o devolve.
        // Libera uma nova tentativa e continua monitorando esta (ver ADR 0002).
        await this.transition(p.id, 'SUPERSEDED', 'QR_CODE_LOST');
      }
    } else if (result.kind === 'not_found' && unresolved && ageSeconds >= this.graceSeconds) {
      await this.transition(p.id, 'FAILED', 'NOT_CREATED');
      return;
    }
    await this.reschedule(p, ageSeconds, unresolved);
  }

  private async transition(id: string, to: 'SUPERSEDED' | 'FAILED', code: string) {
    const r = await this.db.query(
      `UPDATE payments SET status = $2, failure_code = $3, next_check_at = CASE WHEN $2 = 'FAILED' THEN NULL ELSE next_check_at END,
         updated_at = now() WHERE id = $1 AND status IN ('CREATING', 'UNCERTAIN')`,
      [id, to, code],
    );
    if (r.rowCount) paymentTransitions.inc({ to, source: 'reconciliation' });
  }

  private async reschedule(p: PaymentRow, ageSeconds: number, unresolved: boolean) {
    if (ageSeconds > 7 * DAY) {
      await this.db.query(
        `UPDATE payments SET next_check_at = NULL, review_reason = COALESCE(review_reason, 'UNRESOLVED_AFTER_7_DAYS')
         WHERE id = $1 AND next_check_at IS NOT NULL`,
        [p.id],
      );
      return;
    }
    // Backoff exponencial com jitter: rapido enquanto o comprador espera, raro depois.
    const cap = unresolved ? 60 : ageSeconds > DAY ? 3_600 : 600;
    const base = unresolved ? 3 : 15;
    const delay = Math.min(cap, base * 2 ** Math.min(p.check_attempts, 10)) * (0.8 + Math.random() * 0.4);
    // next_check_at NULL significa que o pagamento chegou a um estado final neste meio-tempo.
    await this.db.query(
      "UPDATE payments SET next_check_at = now() + $2 * interval '1 second' WHERE id = $1 AND next_check_at IS NOT NULL",
      [p.id, delay],
    );
  }
}
