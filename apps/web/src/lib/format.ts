import type { OrderStatus, PaymentStatus } from './api.ts';

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
export const money = (cents: number) => brl.format(cents / 100);
export const when = (iso: string) => dateTime.format(new Date(iso));

export const ORDER_LABEL: Record<OrderStatus, string> = {
  AWAITING_PAYMENT: 'Aguardando pagamento', PAID: 'Pago', CANCELLED: 'Cancelado', REFUNDED: 'Estornado',
};
export const PAYMENT_LABEL: Record<PaymentStatus, string> = {
  CREATING: 'Gerando', UNCERTAIN: 'Em verificação', PENDING: 'Aguardando pagamento', SUPERSEDED: 'Substituída, ainda monitorada',
  PAID: 'Paga', FAILED: 'Não concluída', EXPIRED: 'Expirada', REFUNDED: 'Estornada',
};

/** "48,90" ou "48.90" -> 4890, sem ponto flutuante. */
export function parseMoney(text: string): number | null {
  const m = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}
