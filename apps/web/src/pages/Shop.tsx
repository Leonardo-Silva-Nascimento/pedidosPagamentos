import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError, type Order, type Product } from '../lib/api.ts';
import { money } from '../lib/format.ts';
import { cart, cartTotal, idempotencyKeyFor, savedOrders, setQuantity, type CartLine } from '../lib/store.ts';
import { usePages } from '../lib/useApi.ts';
import { Empty, ErrorBox, Loading } from '../ui.tsx';

function Quantity({ line }: { line: CartLine }) {
  return (
    <div className="qty" role="group" aria-label={`Quantidade de ${line.name}`}>
      <button onClick={() => setQuantity(line, line.quantity - 1)} aria-label="Diminuir">−</button>
      <output>{line.quantity}</output>
      <button onClick={() => setQuantity(line, line.quantity + 1)} disabled={line.quantity >= 100} aria-label="Aumentar">+</button>
    </div>
  );
}

export function Catalog() {
  const products = usePages<Product>('/products');
  const lines = cart.use();
  const total = cartTotal(lines);
  return (
    <>
      <h1>Cafés e acessórios</h1>
      {products.error != null && <ErrorBox error={products.error} retry={products.reload} />}
      {!products.loading && !products.error && !products.items.length && <Empty><p>Nenhum produto disponível no momento.</p></Empty>}
      <ul className="catalog">
        {products.items.map((p) => {
          const line = lines.find((l) => l.productId === p.id);
          return (
            <li key={p.id}>
              <div>
                <h2>{p.name}</h2>
                <p>{p.description}</p>
              </div>
              <div className="buy">
                <span className="price num">{money(p.priceCents)}</span>
                {line ? <Quantity line={line} /> : (
                  <button className="btn" onClick={() => setQuantity({ productId: p.id, name: p.name, priceCents: p.priceCents }, 1)}>
                    Adicionar<span className="sr"> {p.name}</span>
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {products.loading && <Loading label="Carregando produtos…" />}
      {products.next && !products.loading && <button className="btn" onClick={() => void products.more()}>Carregar mais produtos</button>}
      {lines.length > 0 && (
        <div className="cartbar">
          <span>Total <strong className="num">{money(total)}</strong></span>
          <Link className="btn primary" to="/checkout">Finalizar pedido</Link>
        </div>
      )}
    </>
  );
}

export function Checkout() {
  const lines = cart.use();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    const body = {
      customer: { name: String(form.get('name')), email: String(form.get('email')) },
      items: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
      expectedTotalCents: cartTotal(lines),
    };
    try {
      const { order, accessToken } = await api<{ order: Order; accessToken: string }>('/orders', {
        method: 'POST', body, headers: { 'idempotency-key': idempotencyKeyFor(JSON.stringify(body)) },
      });
      savedOrders.set([{ id: order.id, number: order.number, token: accessToken }, ...savedOrders.get().filter((o) => o.id !== order.id)]);
      sessionStorage.removeItem('attempt');
      await navigate(`/pedidos/${order.id}`, { replace: true });
      cart.set([]);
    } catch (err) {
      setError(err);
      setBusy(false);
      if (err instanceof ApiError && err.code === 'PRICE_CHANGED') await refreshCart();
      if (err instanceof ApiError && err.code === 'PRODUCT_UNAVAILABLE') {
        const { missing } = err.details as { missing: string[] };
        cart.set(cart.get().filter((l) => !missing.includes(l.productId)));
      }
    }
  }

  async function refreshCart() {
    try {
      const fresh = await Promise.all(cart.get().map((l) => api<Product>(`/products/${l.productId}`)));
      cart.set(cart.get().map((l, i) => ({ ...l, name: fresh[i]!.name, priceCents: fresh[i]!.priceCents })));
    } catch (err) {
      setError(err);
    }
  }

  if (!lines.length && !busy) {
    return (
      <>
        <h1>Finalizar pedido</h1>
        {error != null && <ErrorBox error={error} />}
        <Empty><p>Seu carrinho está vazio.</p><Link className="btn" to="/">Ver produtos</Link></Empty>
      </>
    );
  }
  return (
    <>
      <h1>Finalizar pedido</h1>
      {error != null && <ErrorBox error={error} />}
      <div className="cols">
        <section>
          <h2>Itens</h2>
          <ul className="lines">
            {lines.map((l) => (
              <li key={l.productId}>
                <span>{l.name}</span><Quantity line={l} /><span className="num">{money(l.priceCents * l.quantity)}</span>
              </li>
            ))}
            <li className="total"><span>Total</span><span className="num">{money(cartTotal(lines))}</span></li>
          </ul>
        </section>
        <form onSubmit={(e) => { e.preventDefault(); void submit(new FormData(e.currentTarget)); }}>
          <h2>Seus dados</h2>
          <label>Nome completo<input name="name" autoComplete="name" required minLength={2} maxLength={120} /></label>
          <label>E-mail<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
          <button className="btn primary" disabled={busy}>{busy ? 'Criando pedido…' : 'Continuar para o pagamento'}</button>
        </form>
      </div>
    </>
  );
}
