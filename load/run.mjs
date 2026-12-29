// Teste de carga curto contra o ambiente descartavel (ver docs/carga.md).
import { randomUUID } from 'node:crypto';
import autocannon from 'autocannon';

const BASE = process.env.LOAD_BASE_URL ?? 'http://localhost:3100';
if (new URL(BASE).hostname !== 'localhost') throw new Error('Rode somente contra o ambiente local');
const api = (path) => `${BASE}/api/v1${path}`;
const json = { 'content-type': 'application/json' };

const { items } = await (await fetch(api('/products?limit=1'))).json();
const body = JSON.stringify({ customer: { name: 'Carga', email: 'carga@example.com' }, items: [{ productId: items[0].id, quantity: 1 }] });
const { order, accessToken } = await (await fetch(api('/orders'), { method: 'POST', headers: { ...json, 'idempotency-key': randomUUID() }, body })).json();
const login = await fetch(api('/auth/login'), {
  method: 'POST', headers: json,
  body: JSON.stringify({ email: process.env.LOAD_ADMIN_EMAIL ?? 'admin@example.com', password: process.env.LOAD_ADMIN_PASSWORD ?? 'apenas-para-testes' }),
});
if (!login.ok) throw new Error(`login: HTTP ${login.status}`);
const cookie = login.headers.getSetCookie()[0].split(';')[0];

const scenarios = [
  { nome: 'Listar produtos', url: api('/products') },
  { nome: 'Consultar pedido (polling)', url: api(`/orders/${order.id}`), headers: { 'x-order-token': accessToken } },
  { nome: 'Criar pedido', url: api('/orders'), requests: [{ method: 'POST', body, setupRequest: (r) => ({ ...r, headers: { ...r.headers, ...json, 'idempotency-key': randomUUID() } }) }] },
  { nome: 'Painel: listar', url: api('/admin/orders'), headers: { cookie } },
  { nome: 'Painel: página profunda', url: api('/admin/orders?cursor=500'), headers: { cookie } },
  { nome: 'Painel: exigem atenção', url: api('/admin/orders?attention=true'), headers: { cookie } },
];
const rows = [];
for (const { nome, ...options } of scenarios) {
  const r = await autocannon({ connections: 20, duration: 6, ...options });
  rows.push({ cenário: nome, 'req/s': Math.round(r.requests.average), 'p50 ms': r.latency.p50, 'p97,5 ms': r.latency.p97_5, 'p99 ms': r.latency.p99, falhas: r.non2xx + r.errors });
}
console.table(rows);
if (rows.some((r) => r.falhas)) process.exitCode = 1;
