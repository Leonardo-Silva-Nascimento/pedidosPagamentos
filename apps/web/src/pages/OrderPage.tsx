import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type Order, type Payment } from '../lib/api.ts';
import { money, when } from '../lib/format.ts';
import { savedOrders, type SavedOrder } from '../lib/store.ts';
import { Empty, ErrorBox, Loading, OrderDetails, Status } from '../ui.tsx';

const ACTIVE = ['CREATING', 'UNCERTAIN', 'PENDING'];

export function OrderPage() {
  const { id } = useParams();
  const saved = savedOrders.use().find((o) => o.id === id);
  if (!saved) {
    return <Empty><h1>Pedido não encontrado</h1><p>Este pedido não foi feito neste navegador.</p><Link className="btn" to="/">Ver produtos</Link></Empty>;
  }
  return <OrderView key={saved.id} saved={saved} />;
}

function OrderView({ saved }: { saved: SavedOrder }) {
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setOrder(await api<Order>(`/orders/${saved.id}`, { headers: { 'x-order-token': saved.token } }));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [saved]);

  const open = !order || order.status === 'AWAITING_PAYMENT';
  // Le apenas o nosso banco; quem conversa com o provedor e o worker. Pausa com a aba oculta.
  useEffect(() => {
    void load();
    if (!open) return;
    const tick = () => { if (!document.hidden) void load(); };
    const timer = setInterval(tick, 3000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [load, open]);

  if (!order) return error != null ? <ErrorBox error={error} retry={() => void load()} /> : <Loading label="Carregando pedido…" />;
  const active = order.payments.find((p) => ACTIVE.includes(p.status));
  return (
    <>
      <header className="head"><h1>Pedido {order.number}</h1><span aria-live="polite"><Status status={order.status} /></span></header>
      {error != null && <ErrorBox error={error} />}
      {order.status === 'PAID' && <div className="notice ok"><p>Pagamento confirmado. Obrigado pela compra, {order.customer.name.split(' ')[0]}!</p></div>}
      {order.status === 'CANCELLED' && <div className="notice"><p>Este pedido foi cancelado. Não pague códigos Pix gerados para ele.</p></div>}
      {order.status === 'AWAITING_PAYMENT' && (active ? <ActivePayment payment={active} /> : <StartPayment saved={saved} last={order.payments[0]} onDone={load} />)}
      <div className="cols"><OrderDetails order={order} /></div>
    </>
  );
}

function ActivePayment({ payment }: { payment: Payment }) {
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const [simulator, setSimulator] = useState<string | null>(null);
  useEffect(() => {
    api<{ simulatorUrl: string | null }>('/config').then((c) => setSimulator(c.simulatorUrl), () => undefined);
  }, []);
  if (!payment.qrCode) {
    return (
      <div className="notice" role="status">
        <p><strong>Estamos confirmando sua cobrança com o provedor.</strong></p>
        <p>A resposta demorou mais que o normal. Isso costuma levar menos de um minuto e esta página se atualiza sozinha. Não é preciso fazer outro pedido.</p>
      </div>
    );
  }
  const code = payment.qrCode;
  const copy = () => navigator.clipboard.writeText(code).then(() => setCopied('ok'), () => setCopied('fail'));
  return (
    <section className="pix">
      <div className="qr"><QRCodeSVG value={code} size={208} title="QR Code do Pix" /></div>
      <div>
        <h2>Pague {money(payment.amountCents)} com Pix</h2>
        <p>Aponte a câmera do app do seu banco para o QR Code ou use o código copia e cola.</p>
        <label>Código Pix<textarea readOnly rows={3} value={code} onFocus={(e) => e.currentTarget.select()} /></label>
        <button className="btn primary" onClick={() => void copy()}>Copiar código Pix</button>
        <span className="hint" role="status">{copied === 'ok' ? 'Código copiado' : copied === 'fail' ? 'Não foi possível copiar. Selecione o código acima.' : ''}</span>
        <p className="hint">A confirmação aparece aqui automaticamente.</p>
        {simulator && <p className="hint">Ambiente de teste: <a href={simulator} target="_blank" rel="noreferrer">abra o simulador para pagar</a>.</p>}
      </div>
    </section>
  );
}

function StartPayment({ saved, last, onDone }: { saved: SavedOrder; last: Payment | undefined; onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    try {
      await api(`/orders/${saved.id}/payments`, { method: 'POST', body: { document: String(form.get('document')) }, headers: { 'x-order-token': saved.token } });
    } catch (err) {
      setError(err);
    }
    await onDone();
    setBusy(false);
  }
  return (
    <form className="panel" onSubmit={(e) => { e.preventDefault(); void submit(new FormData(e.currentTarget)); }}>
      <h2>{last ? 'Gerar um novo Pix' : 'Pagar com Pix'}</h2>
      {last?.status === 'EXPIRED' && <p>O código anterior expirou.</p>}
      {last?.status === 'SUPERSEDED' && <p>Não conseguimos recuperar o código anterior. Gere um novo para pagar.</p>}
      {error != null && <ErrorBox error={error} />}
      <label>CPF ou CNPJ do pagador<input name="document" inputMode="numeric" autoComplete="off" required maxLength={18} aria-describedby="doc-hint" /></label>
      <p className="hint" id="doc-hint">Exigido pelo provedor de pagamento. Não guardamos este dado.</p>
      <button className="btn primary" disabled={busy}>{busy ? 'Gerando Pix…' : 'Gerar Pix'}</button>
    </form>
  );
}

export function MyOrders() {
  const orders = savedOrders.use();
  return (
    <>
      <h1>Meus pedidos</h1>
      {orders.length ? <ul className="cards">{orders.map((o) => <SavedCard key={o.id} saved={o} />)}</ul>
        : <Empty><p>Você ainda não fez pedidos neste navegador.</p><Link className="btn" to="/">Ver produtos</Link></Empty>}
    </>
  );
}

function SavedCard({ saved }: { saved: SavedOrder }) {
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<Order>(`/orders/${saved.id}`, { headers: { 'x-order-token': saved.token } }).then(setOrder, setError);
  }, [saved]);
  return (
    <li>
      <Link to={`/pedidos/${saved.id}`}>Pedido {saved.number}</Link>
      {order ? <><span>{when(order.createdAt)}</span><span className="num">{money(order.totalCents)}</span><Status status={order.status} /></>
        : <span>{error != null ? 'Não foi possível carregar' : 'Carregando…'}</span>}
    </li>
  );
}
