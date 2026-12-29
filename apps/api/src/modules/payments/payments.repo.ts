import type { Queryable } from '../../shared/db.ts';

export type PaymentStatus = 'CREATING' | 'UNCERTAIN' | 'PENDING' | 'SUPERSEDED' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED';

export interface PaymentRow {
  id: string;
  order_id: string;
  out_trade_no: string;
  provider_trade_no: string | null;
  status: PaymentStatus;
  amount_cents: number;
  qr_code: string | null;
  failure_code: string | null;
  refund_required: boolean;
  review_reason: string | null;
  next_check_at: Date | null;
  check_attempts: number;
  created_at: Date;
}

export const toPaymentView = (p: PaymentRow) => ({
  id: p.id,
  status: p.status,
  amountCents: p.amount_cents,
  // So devolve o codigo enquanto ele deve ser pago.
  qrCode: p.status === 'PENDING' ? p.qr_code : null,
  reference: p.out_trade_no,
  failureCode: p.failure_code,
  refundRequired: p.refund_required,
  reviewReason: p.review_reason,
  createdAt: p.created_at,
});

export async function findActive(tx: Queryable, orderId: string): Promise<PaymentRow | undefined> {
  const { rows } = await tx.query<PaymentRow>(
    "SELECT * FROM payments WHERE order_id = $1 AND status IN ('CREATING', 'UNCERTAIN', 'PENDING')",
    [orderId],
  );
  return rows[0];
}

/**
 * Reserva pagamentos vencidos para verificacao. SKIP LOCKED permite varios workers;
 * o novo next_check_at funciona como lease: se o worker morrer, o item volta a fila.
 */
export async function claimDue(db: Queryable, limit: number): Promise<PaymentRow[]> {
  const { rows } = await db.query<PaymentRow>(
    `UPDATE payments SET next_check_at = now() + interval '1 minute', check_attempts = check_attempts + 1
     WHERE id IN (SELECT id FROM payments WHERE next_check_at <= now()
                  ORDER BY next_check_at LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [limit],
  );
  return rows;
}
