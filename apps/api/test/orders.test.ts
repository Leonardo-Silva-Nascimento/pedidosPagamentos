import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => void (h = await createHarness()));
beforeEach(() => h.reset());
afterAll(() => h.close());

const count = async () => (await h.db.query<{ n: number }>('SELECT count(*) AS n FROM orders')).rows[0]!.n;

describe('criacao de pedidos', () => {
  it('calcula o total no servidor e registra o historico', async () => {
    const res = await h.postOrder(h.body(await h.product(1201), 3)).expect(201);
    expect(res.body.order).toMatchObject({ status: 'AWAITING_PAYMENT', totalCents: 3603, history: [{ from: null, to: 'AWAITING_PAYMENT' }] });
  });

  it('recusa preco ou total enviados pelo cliente', async () => {
    const body = h.body(await h.product());
    await h.postOrder({ ...body, totalCents: 1 }).expect(400);
    await h.postOrder({ ...body, items: [{ ...body.items[0], unitPriceCents: 1 }] }).expect(400);
    expect(await count()).toBe(0);
  });

  it('recusa um total esperado diferente do calculado', async () => {
    const body = h.body(await h.product(1201));
    const res = await h.postOrder({ ...body, expectedTotalCents: 1 }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'PRICE_CHANGED', details: { totalCents: 1201 } });
    await h.postOrder({ ...body, expectedTotalCents: 1201 }).expect(201);
  });

  it.each([0, -1, 1.5, 101, '2'])('recusa a quantidade %s', async (quantity) => {
    await h.postOrder({ ...h.body(await h.product()), items: [{ productId: await h.product(), quantity }] }).expect(400);
  });

  it('recusa produto inativo, inexistente ou repetido e total acima do limite', async () => {
    await h.postOrder(h.body(await h.product(1000, false))).expect(422);
    await h.postOrder(h.body(randomUUID())).expect(422);
    const id = await h.product();
    await h.postOrder({ ...h.body(id), items: [{ productId: id, quantity: 1 }, { productId: id, quantity: 1 }] }).expect(400);
    await h.postOrder(h.body(await h.product(5_000_000), 2)).expect(422);
  });
});

describe('idempotencia de pedidos', () => {
  it('exige a chave', async () => {
    await h.request.post('/api/v1/orders').send(h.body(await h.product())).expect(400);
  });

  it('requisicoes simultaneas com a mesma chave criam um unico pedido', async () => {
    const body = h.body(await h.product());
    const key = randomUUID();
    const all = await Promise.all(Array.from({ length: 8 }, () => h.postOrder(body, key)));
    expect(new Set(all.map((r) => r.body.order.id)).size).toBe(1);
    expect(all.filter((r) => r.status === 201)).toHaveLength(1);
    expect(all.filter((r) => r.status === 200)).toHaveLength(7);
    expect(await count()).toBe(1);
  });

  it('a repeticao devolve o pedido original mesmo se o preco mudou', async () => {
    const id = await h.product(1000);
    const key = randomUUID();
    await h.postOrder({ ...h.body(id), expectedTotalCents: 1000 }, key).expect(201);
    await h.db.query('UPDATE products SET price_cents = 2000');
    const again = await h.postOrder({ ...h.body(id), expectedTotalCents: 1000 }, key).expect(200);
    expect(again.body.order.totalCents).toBe(1000);
  });

  it('recusa a mesma chave com outro conteudo', async () => {
    const id = await h.product();
    const key = randomUUID();
    await h.postOrder(h.body(id, 1), key).expect(201);
    await h.postOrder(h.body(id, 2), key).expect(422);
  });
});

describe('controle de acesso', () => {
  it('o comprador so ve o proprio pedido', async () => {
    const a = await h.order();
    const b = await h.order();
    await h.view(a);
    await h.request.get(`/api/v1/orders/${a.id}`).expect(404);
    await h.request.get(`/api/v1/orders/${a.id}`).set('x-order-token', b.token).expect(404);
    await h.pay({ id: a.id, token: b.token }).expect(404);
  });

  it('operacoes administrativas exigem sessao e papel', async () => {
    const o = await h.order();
    const product = { sku: 'NOVO-01', name: 'Novo', priceCents: 1000 };
    await h.request.get('/api/v1/admin/orders').expect(401);
    await h.request.get('/api/v1/admin/orders').set('cookie', 'sid=forjado').expect(401);
    await h.request.post('/api/v1/admin/products').send(product).expect(401);

    const viewer = await h.login('viewer@test.dev');
    await h.request.get('/api/v1/admin/orders').set('cookie', viewer).expect(200);
    await h.request.post('/api/v1/admin/products').set('cookie', viewer).send(product).expect(403);
    await h.request.post(`/api/v1/admin/orders/${o.id}/cancel`).set('cookie', viewer).send({ reason: 'teste' }).expect(403);

    const admin = await h.login();
    await h.request.post('/api/v1/admin/products').set('cookie', admin).send(product).expect(201);
    await h.request.post('/api/v1/admin/products').set('cookie', admin).send(product).expect(409);
    await h.request.post(`/api/v1/admin/orders/${o.id}/cancel`).set('cookie', admin).send({ reason: 'teste' }).expect(200);
    expect((await h.view(o)).status).toBe('CANCELLED');
  });

  it('logout e expiracao invalidam a sessao no servidor', async () => {
    const first = await h.login();
    await h.request.post('/api/v1/auth/logout').set('cookie', first).expect(204);
    await h.request.get('/api/v1/auth/me').set('cookie', first).expect(401);
    const second = await h.login();
    await h.db.query("UPDATE sessions SET expires_at = now() - interval '1 second'");
    await h.request.get('/api/v1/auth/me').set('cookie', second).expect(401);
  });

  it('a mensagem de login nao revela se o e-mail existe', async () => {
    const wrong = (email: string) => h.request.post('/api/v1/auth/login').send({ email, password: 'errada' }).expect(401);
    expect((await wrong('admin@test.dev')).body.error.message).toBe((await wrong('ninguem@test.dev')).body.error.message);
  });
});

describe('listagem e erros', () => {
  it('pagina por cursor sem repetir nem pular', async () => {
    for (let i = 0; i < 5; i++) await h.order();
    const cookie = await h.login();
    const seen: number[] = [];
    let cursor: number | null = null;
    do {
      const url = `/api/v1/admin/orders?limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const body = (await h.request.get(url).set('cookie', cookie).expect(200)).body as { items: { number: number }[]; nextCursor: number | null };
      seen.push(...body.items.map((o) => o.number));
      cursor = body.nextCursor;
    } while (cursor);
    expect(seen).toEqual([5, 4, 3, 2, 1]);
  });

  it('responde erros no formato padrao, com o ID de correlacao', async () => {
    const res = await h.request.post('/api/v1/orders').set('x-request-id', 'correlacao-123').set('content-type', 'application/json').send('{quebrado').expect(400);
    expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST', requestId: 'correlacao-123' });
    await h.request.get('/health/ready').expect(200);
  });
});
