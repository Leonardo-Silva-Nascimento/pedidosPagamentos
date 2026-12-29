import type { ReactNode } from 'react';
import { messageOf, type Order, type OrderStatus } from './lib/api.ts';
import { money, ORDER_LABEL, when } from './lib/format.ts';

export const ErrorBox = ({ error, retry }: { error: unknown; retry?: () => void }) => (
  <div className="notice error" role="alert">
    <p>{messageOf(error)}</p>
    {retry && <button className="btn small" onClick={retry}>Tentar de novo</button>}
  </div>
);
export const Loading = ({ label }: { label: string }) => <p className="loading" role="status">{label}</p>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;
export const Status = ({ status }: { status: OrderStatus }) => <span className={`status ${status.toLowerCase()}`}>{ORDER_LABEL[status]}</span>;

export function OrderDetails({ order }: { order: Order }) {
  return (
    <>
      <section>
        <h2>Itens</h2>
        <ul className="lines">
          {order.items.map((i) => (
            <li key={i.productId}>
              <span>{i.quantity} × {i.name}</span>
              <span className="num">{money(i.subtotalCents)}</span>
            </li>
          ))}
          <li className="total"><span>Total</span><span className="num">{money(order.totalCents)}</span></li>
        </ul>
      </section>
      <section>
        <h2>Histórico</h2>
        <ol className="history">
          {order.history.map((h) => (
            <li key={h.at + h.to}>
              <strong>{ORDER_LABEL[h.to]}</strong>
              <span>{h.reason}</span>
              <time dateTime={h.at}>{when(h.at)}</time>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
