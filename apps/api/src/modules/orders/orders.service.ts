import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { withTransaction, type Db } from '../../shared/db.ts';
import { AppError, conflict, notFound } from '../../shared/errors.ts';
import { toPage } from '../../shared/http.ts';
import { toPaymentView, type PaymentRow } from '../payments/payments.repo.ts';
import { addHistory, changeOrderStatus, lockOrder, type OrderRow, type OrderStatus } from './orders.repo.ts';

/** Limite por transacao Pix informado pelo provedor: R$ 50.000,00. */
const MAX_TOTAL_CENTS = 5_000_000;

export interface NewOrder {
  customer: { name: string; email: string };
  items: { productId: string; quantity: number }[];
  /** Total exibido ao comprador. Serve so para detectar divergencia; nunca define o valor cobrado. */
  expectedTotalCents?: number | undefined;
}

export class OrdersService {
  private readonly db: Db;
  private readonly tokenSecret: string;

  constructor(db: Db, tokenSecret: string) {
    this.db = db;
    this.tokenSecret = tokenSecret;
  }

  /** Token derivado do ID: a repeticao idempotente devolve o mesmo token sem precisar guarda-lo. */
  accessToken(orderId: string): string {
    return createHmac('sha256', this.tokenSecret).update(`order:${orderId}`).digest('base64url');
  }

  canAccess(orderId: string, token: string): boolean {
    const expected = Buffer.from(this.accessToken(orderId));
    const actual = Buffer.from(token);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  async create(idempotencyKey: string, input: NewOrder): Promise<{ id: string; created: boolean }> {
    const items = [...input.items].sort((a, b) => a.productId.localeCompare(b.productId));
    const requestHash = createHash('sha256')
      .update(JSON.stringify([input.customer.name, input.customer.email, items.map((i) => [i.productId, i.quantity])]))
      .digest('hex');

    const replay = async () => {
      const { rows } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE idempotency_key = $1', [idempotencyKey]);
      const existing = rows[0];
      if (!existing) return null;
      if (existing.request_hash !== requestHash) {
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Esta chave de idempotência já foi usada com outros dados.');
      }
      return { id: existing.id, created: false };
    };

    // Antes de validar precos: uma repeticao deve devolver o pedido original mesmo que o catalogo tenha mudado.
    const previous = await replay();
    if (previous) return previous;

    const createdId = await withTransaction(this.db, async (tx) => {
      const { rows: products } = await tx.query<{ id: string; name: string; price_cents: number }>(
        'SELECT id, name, price_cents FROM products WHERE id = ANY($1::uuid[]) AND active',
        [items.map((i) => i.productId)],
      );
      const byId = new Map(products.map((p) => [p.id, p]));
      const missing = items.filter((i) => !byId.has(i.productId)).map((i) => i.productId);
      if (missing.length) throw new AppError(422, 'PRODUCT_UNAVAILABLE', 'Há produtos indisponíveis no pedido.', { missing });

      const lines = items.map((i) => ({ ...i, product: byId.get(i.productId)! }));
      const total = lines.reduce((sum, l) => sum + l.product.price_cents * l.quantity, 0);
      if (total > MAX_TOTAL_CENTS) throw new AppError(422, 'TOTAL_LIMIT_EXCEEDED', 'O pedido ultrapassa o limite de R$ 50.000,00.');
      if (input.expectedTotalCents !== undefined && input.expectedTotalCents !== total) {
        throw conflict('PRICE_CHANGED', 'O total mudou. Revise o pedido antes de continuar.', { totalCents: total });
      }

      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO orders (status, customer_name, customer_email, total_cents, idempotency_key, request_hash)
         VALUES ('AWAITING_PAYMENT', $1, $2, $3, $4, $5) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [input.customer.name, input.customer.email, total, idempotencyKey, requestHash],
      );
      const id = rows[0]?.id;
      if (!id) return null; // Outra requisicao com a mesma chave venceu a corrida.
      await tx.query(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price_cents, quantity)
         SELECT $1, * FROM unnest($2::uuid[], $3::text[], $4::int[], $5::int[])`,
        [id, lines.map((l) => l.productId), lines.map((l) => l.product.name), lines.map((l) => l.product.price_cents), lines.map((l) => l.quantity)],
      );
      await addHistory(tx, id, null, 'AWAITING_PAYMENT', 'customer', 'Pedido criado');
      return id;
    });

    if (createdId) return { id: createdId, created: true };
    const winner = await replay();
    if (!winner) throw conflict('IDEMPOTENCY_CONFLICT', 'Requisição concorrente. Tente novamente.');
    return winner;
  }

  async get(id: string) {
    const { rows } = await this.db.query<OrderRow>('SELECT * FROM orders WHERE id = $1', [id]);
    const order = rows[0];
    if (!order) throw notFound('Pedido');
    const [items, history, payments] = await Promise.all([
      this.db.query<{ product_id: string; product_name: string; unit_price_cents: number; quantity: number }>(
        'SELECT * FROM order_items WHERE order_id = $1 ORDER BY product_name', [id]),
      this.db.query<{ from_status: string | null; to_status: string; actor: string; reason: string; created_at: Date }>(
        'SELECT * FROM order_status_history WHERE order_id = $1 ORDER BY id', [id]),
      this.db.query<PaymentRow>('SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at DESC', [id]),
    ]);
    return {
      ...summary(order),
      items: items.rows.map((i) => ({
        productId: i.product_id, name: i.product_name, unitPriceCents: i.unit_price_cents,
        quantity: i.quantity, subtotalCents: i.unit_price_cents * i.quantity,
      })),
      history: history.rows.map((h) => ({ from: h.from_status, to: h.to_status, actor: h.actor, reason: h.reason, at: h.created_at })),
      payments: payments.rows.map(toPaymentView),
    };
  }

  async list(q: { limit: number; cursor?: number | undefined; status?: OrderStatus | undefined; attention?: boolean | undefined }) {
    const where: string[] = [];
    const params: unknown[] = [q.limit + 1];
    if (q.cursor) where.push(`o.number < $${params.push(q.cursor)}`);
    if (q.status) where.push(`o.status = $${params.push(q.status)}`);
    if (q.attention) where.push('EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND (p.refund_required OR p.review_reason IS NOT NULL))');
    const { rows } = await this.db.query<OrderRow & { needs_attention: boolean }>(
      `SELECT o.*, EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id
                           AND (p.refund_required OR p.review_reason IS NOT NULL)) AS needs_attention
       FROM orders o ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY o.number DESC LIMIT $1`,
      params,
    );
    return toPage(rows, q.limit, (r) => r.number, (r) => ({ ...summary(r), needsAttention: r.needs_attention }));
  }

  async cancel(id: string, actor: string, reason: string): Promise<void> {
    await withTransaction(this.db, async (tx) => {
      const order = await lockOrder(tx, id);
      if (!order) throw notFound('Pedido');
      if (order.status === 'CANCELLED') return;
      if (order.status !== 'AWAITING_PAYMENT') {
        throw conflict('INVALID_TRANSITION', 'Só é possível cancelar pedidos que aguardam pagamento.');
      }
      // A cobranca segue monitorada: se for paga depois, vira refund_required em vez de reabrir o pedido.
      await changeOrderStatus(tx, order, 'CANCELLED', actor, reason);
    });
  }
}

const summary = (o: OrderRow) => ({
  id: o.id,
  number: o.number,
  status: o.status,
  customer: { name: o.customer_name, email: o.customer_email },
  totalCents: o.total_cents,
  createdAt: o.created_at,
  updatedAt: o.updated_at,
});
