import type { Queryable } from '../../shared/db.ts';

export type OrderStatus = 'AWAITING_PAYMENT' | 'PAID' | 'CANCELLED' | 'REFUNDED';

export interface OrderRow {
  id: string;
  number: number;
  status: OrderStatus;
  customer_name: string;
  customer_email: string;
  total_cents: number;
  request_hash: string;
  created_at: Date;
  updated_at: Date;
}

/** Ponto de serializacao: toda mudanca de pedido ou pagamento comeca travando o pedido. */
export async function lockOrder(tx: Queryable, id: string): Promise<OrderRow | undefined> {
  return (await tx.query<OrderRow>('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
}

/** Unico caminho para mudar o status de um pedido; garante que o historico sempre acompanha. */
export async function changeOrderStatus(tx: Queryable, order: OrderRow, to: OrderStatus, actor: string, reason: string) {
  await tx.query('UPDATE orders SET status = $2, updated_at = now() WHERE id = $1', [order.id, to]);
  await addHistory(tx, order.id, order.status, to, actor, reason);
  order.status = to;
}

export async function addHistory(tx: Queryable, orderId: string, from: OrderStatus | null, to: OrderStatus, actor: string, reason: string) {
  await tx.query(
    'INSERT INTO order_status_history (order_id, from_status, to_status, actor, reason) VALUES ($1, $2, $3, $4, $5)',
    [orderId, from, to, actor, reason],
  );
}
