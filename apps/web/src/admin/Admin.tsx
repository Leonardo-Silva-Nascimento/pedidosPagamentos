import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, type Order, type OrderStatus, type OrderSummary, type Product, type User } from '../lib/api.ts';
import { money, ORDER_LABEL, parseMoney, PAYMENT_LABEL, when } from '../lib/format.ts';
import { usePages } from '../lib/useApi.ts';
import { Empty, ErrorBox, Loading, OrderDetails, Status } from '../ui.tsx';

export function AdminLayout() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<{ user: User }>('/auth/me').then(
      (r) => setUser(r.user),
      (err: unknown) => (err instanceof ApiError && err.status === 401 ? setUser(null) : setError(err)),
    );
  }, []);
  if (error != null) return <ErrorBox error={error} retry={() => location.reload()} />;
  if (user === undefined) return <Loading label="Verificando acesso…" />;
  if (user === null) return <Login onLogin={setUser} />;
  const logout = () => api('/auth/logout', { method: 'POST' }).then(() => setUser(null), setError);
  return (
    <>
      <nav className="tabs" aria-label="Administração">
        <NavLink to="/admin" end>Pedidos</NavLink><NavLink to="/admin/produtos">Produtos</NavLink>
        <span className="who">{user.email}</span><button className="btn small" onClick={() => void logout()}>Sair</button>
      </nav>
      <Outlet context={user} />
    </>
  );
}

function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      onLogin((await api<{ user: User }>('/auth/login', { method: 'POST', body: Object.fromEntries(form) })).user);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }
  return (
    <form className="panel narrow" onSubmit={(e) => { e.preventDefault(); void submit(new FormData(e.currentTarget)); }}>
      <h1>Entrar na administração</h1>
      {error != null && <ErrorBox error={error} />}
      <label>E-mail<input name="email" type="email" autoComplete="username" required /></label>
      <label>Senha<input name="password" type="password" autoComplete="current-password" required /></label>
      <button className="btn primary" disabled={busy}>{busy ? 'Entrando…' : 'Entrar'}</button>
    </form>
  );
}

export function AdminOrders() {
  const [params, setParams] = useSearchParams();
  const filter = params.get('filtro') ?? '';
  const query = filter === 'atencao' ? '&attention=true' : filter ? `&status=${encodeURIComponent(filter)}` : '';
  const orders = usePages<OrderSummary>(`/admin/orders?limit=20${query}`);
  return (
    <>
      <header className="head">
        <h1>Pedidos</h1>
        <label className="inline">Mostrar
          <select value={filter} onChange={(e) => setParams(e.target.value ? { filtro: e.target.value } : {})}>
            <option value="">Todos</option><option value="atencao">Exigem atenção</option>
            {(Object.keys(ORDER_LABEL) as OrderStatus[]).map((s) => <option key={s} value={s}>{ORDER_LABEL[s]}</option>)}
          </select>
        </label>
        <button className="btn small" onClick={orders.reload}>Atualizar</button>
      </header>
      {orders.error != null && <ErrorBox error={orders.error} retry={orders.reload} />}
      {orders.items.length > 0 && (
        <div className="scroll"><table>
          <thead><tr><th>Pedido</th><th>Cliente</th><th>Criado em</th><th className="num">Total</th><th>Estado</th></tr></thead>
          <tbody>{orders.items.map((o) => (
            <tr key={o.id}>
              <td><Link to={`/admin/pedidos/${o.id}`}>{o.number}</Link></td><td>{o.customer.name}</td><td>{when(o.createdAt)}</td>
              <td className="num">{money(o.totalCents)}</td>
              <td><Status status={o.status} />{o.needsAttention && <span className="flag">Exige atenção</span>}</td>
            </tr>))}
          </tbody>
        </table></div>
      )}
      {orders.loading && <Loading label="Carregando pedidos…" />}
      {!orders.loading && !orders.error && !orders.items.length && <Empty><p>{filter ? 'Nenhum pedido com este filtro.' : 'Nenhum pedido ainda.'}</p></Empty>}
      {orders.next && !orders.loading && <button className="btn" onClick={() => void orders.more()}>Carregar mais pedidos</button>}
    </>
  );
}

export function AdminOrder() {
  const { id } = useParams();
  const user = useOutletContext<User>();
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<Order>(`/admin/orders/${id}`).then(setOrder, setError);
  }, [id]);
  async function cancel(form: FormData) {
    setError(null);
    try {
      setOrder(await api<Order>(`/admin/orders/${id}/cancel`, { method: 'POST', body: { reason: String(form.get('reason')) } }));
    } catch (err) {
      setError(err);
    }
  }
  async function resolve(paymentId: string) {
    const reason = prompt('O que foi feito? (ex.: estorno emitido no painel do provedor; valor conferido)')?.trim();
    if (!reason || reason.length < 3) return;
    setError(null);
    try {
      setOrder(await api<Order>(`/admin/orders/${id}/payments/${paymentId}/resolve`, { method: 'POST', body: { reason } }));
    } catch (err) {
      setError(err);
    }
  }
  if (!order) return error != null ? <ErrorBox error={error} /> : <Loading label="Carregando pedido…" />;
  return (
    <>
      <Link to="/admin">Voltar para pedidos</Link>
      <header className="head"><h1>Pedido {order.number}</h1><Status status={order.status} /></header>
      {error != null && <ErrorBox error={error} />}
      <p>{order.customer.name}, {order.customer.email}</p>
      <div className="cols"><OrderDetails order={order} /></div>
      <section>
        <h2>Cobranças</h2>
        {!order.payments.length && <p>Nenhuma cobrança gerada.</p>}
        <ul className="charges">{order.payments.map((p) => (
          <li key={p.id}>
            <strong>{PAYMENT_LABEL[p.status]}</strong> <span className="num">{money(p.amountCents)}</span> <time dateTime={p.createdAt}>{when(p.createdAt)}</time>
            <code>{p.reference}</code>
            {p.failureCode && <span>Motivo: <code>{p.failureCode}</code></span>}
            {p.refundRequired && <span className="flag">Estornar no painel do provedor</span>}
            {p.reviewReason && <span className="flag">Analisar: {p.reviewReason}</span>}
            {user.role === 'ADMIN' && (p.refundRequired || p.reviewReason) && (
              <button className="btn small" onClick={() => void resolve(p.id)}>Marcar como resolvido</button>
            )}
          </li>))}
        </ul>
      </section>
      {user.role === 'ADMIN' && order.status === 'AWAITING_PAYMENT' && (
        <form className="panel" onSubmit={(e) => { e.preventDefault(); void cancel(new FormData(e.currentTarget)); }}>
          <h2>Cancelar pedido</h2>
          <p>Se o Pix já emitido for pago depois, a cobrança será sinalizada para estorno.</p>
          <label>Motivo<input name="reason" required minLength={3} maxLength={200} /></label>
          <button className="btn danger">Cancelar pedido</button>
        </form>
      )}
    </>
  );
}

export function AdminProducts() {
  const user = useOutletContext<User>();
  const products = usePages<Product>('/admin/products?limit=50');
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const done = () => { setEditing(null); products.reload(); };
  return (
    <>
      <header className="head"><h1>Produtos</h1>{user.role === 'ADMIN' && !editing && <button className="btn primary" onClick={() => setEditing('new')}>Novo produto</button>}</header>
      {editing && <ProductForm key={editing === 'new' ? 'new' : editing.id} product={editing === 'new' ? null : editing} onDone={done} onCancel={() => setEditing(null)} />}
      {products.error != null && <ErrorBox error={products.error} retry={products.reload} />}
      {products.items.length > 0 && (
        <div className="scroll"><table>
          <thead><tr><th>SKU</th><th>Nome</th><th className="num">Preço</th><th>Situação</th>{user.role === 'ADMIN' && <th><span className="sr">Ações</span></th>}</tr></thead>
          <tbody>{products.items.map((p) => (
            <tr key={p.id}><td><code>{p.sku}</code></td><td>{p.name}</td><td className="num">{money(p.priceCents)}</td><td>{p.active ? 'À venda' : 'Inativo'}</td>
              {user.role === 'ADMIN' && <td><button className="btn small" onClick={() => setEditing(p)}>Editar<span className="sr"> {p.name}</span></button></td>}
            </tr>))}
          </tbody>
        </table></div>
      )}
      {products.loading && <Loading label="Carregando produtos…" />}
      {!products.loading && !products.error && !products.items.length && <Empty><p>Nenhum produto cadastrado.</p></Empty>}
      {products.next && !products.loading && <button className="btn" onClick={() => void products.more()}>Carregar mais produtos</button>}
    </>
  );
}

function ProductForm({ product, onDone, onCancel }: { product: Product | null; onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(form: FormData) {
    const priceCents = parseMoney(String(form.get('price')));
    if (priceCents === null) return setError(new ApiError(0, 'PRICE', 'Informe o preço como 48,90.'));
    setBusy(true);
    setError(null);
    const body = { sku: String(form.get('sku')).toUpperCase(), name: String(form.get('name')), description: String(form.get('description')), priceCents, active: form.has('active') };
    try {
      await api(product ? `/admin/products/${product.id}` : '/admin/products', { method: product ? 'PATCH' : 'POST', body });
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }
  return (
    <form className="panel" onSubmit={(e) => { e.preventDefault(); void submit(new FormData(e.currentTarget)); }}>
      <h2>{product ? 'Editar produto' : 'Novo produto'}</h2>
      {error != null && <ErrorBox error={error} />}
      <label>SKU<input name="sku" required minLength={3} maxLength={40} pattern="[A-Za-z0-9\-]+" defaultValue={product?.sku} /></label>
      <label>Nome<input name="name" required minLength={2} maxLength={120} defaultValue={product?.name} /></label>
      <label>Descrição<textarea name="description" rows={2} maxLength={1000} defaultValue={product?.description} /></label>
      <label>Preço em reais<input name="price" required inputMode="decimal" defaultValue={product ? (product.priceCents / 100).toFixed(2).replace('.', ',') : ''} /></label>
      <label className="check"><input name="active" type="checkbox" defaultChecked={product?.active ?? true} /> Disponível para venda</label>
      <div className="row"><button className="btn primary" disabled={busy}>{busy ? 'Salvando…' : 'Salvar produto'}</button><button type="button" className="btn" onClick={onCancel}>Descartar</button></div>
    </form>
  );
}
