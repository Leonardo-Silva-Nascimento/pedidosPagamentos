import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => void (h = await createHarness()));
beforeEach(() => h.reset());
afterAll(() => h.close());

async function charged() {
  const o = await h.order();
  const res = await h.pay(o).expect(201);
  return { ...o, reference: res.body.reference as string };
}

describe('forja de webhook (regressão)', () => {
  it('assinatura válida mas trade_no divergente não confirma e sinaliza', async () => {
    const o = await charged();
    // Mesmo com a chave (assinatura válida), um trade_no que não bate com o da cobrança é barrado.
    await h.notify(o.reference, 'SUCCESS', { trade_no: 'forjado-pelo-atacante' }).expect(200);
    const v = await h.view(o);
    expect(v.status).toBe('AWAITING_PAYMENT');
    expect(v.payments[0]!.reviewReason).toBe('TRADE_NO_MISMATCH');
  });

  it('confirma apenas com a chave E o trade_no reais (defesa em profundidade)', async () => {
    const o = await charged();
    await h.notify(o.reference, 'SUCCESS').expect(200); // trade_no correto, vindo do provedor
    expect((await h.view(o)).status).toBe('PAID');
  });

  it('corpo adulterado após assinar é rejeitado', async () => {
    const o = await charged();
    const { body, signature } = h.simulator.notification({ ...h.simulator.trades.get(o.reference)!, status: 'EXPIRED' });
    await h.webhook(body.replace('EXPIRED', 'SUCCESS'), signature).expect(401);
    expect((await h.view(o)).status).toBe('AWAITING_PAYMENT');
  });
});

describe('resolução de cobrança sinalizada', () => {
  async function flagged() {
    const o = await charged();
    await h.notify(o.reference, 'SUCCESS', { amount: '0.01' }).expect(200); // vira AMOUNT_MISMATCH
    expect((await h.view(o)).payments[0]!.reviewReason).toBe('AMOUNT_MISMATCH');
    return o;
  }
  const resolve = (o: { id: string }, paymentId: string, cookie?: string) => {
    const req = h.request.post(`/api/v1/admin/orders/${o.id}/payments/${paymentId}/resolve`);
    return (cookie ? req.set('cookie', cookie) : req).send({ reason: 'Valor conferido com o provedor' });
  };

  it('exige sessão e papel ADMIN', async () => {
    const o = await flagged();
    const pid = (await h.db.query<{ id: string }>('SELECT id FROM payments WHERE order_id = $1', [o.id])).rows[0]!.id;
    await resolve(o, pid).expect(401);
    await resolve(o, pid, await h.login('viewer@test.dev')).expect(403);
  });

  it('o ADMIN limpa os sinais, registra no histórico e some do filtro de atenção', async () => {
    const o = await flagged();
    const pid = (await h.db.query<{ id: string }>('SELECT id FROM payments WHERE order_id = $1', [o.id])).rows[0]!.id;
    const cookie = await h.login();
    const before = await h.request.get('/api/v1/admin/orders?attention=true').set('cookie', cookie).expect(200);
    expect(before.body.items).toHaveLength(1);

    await resolve(o, pid, cookie).expect(200);
    const v = await h.view(o);
    expect(v.payments[0]!.reviewReason).toBeNull();
    expect(v.payments[0]!.refundRequired).toBe(false);
    expect(v.history.some((x) => x.to === 'AWAITING_PAYMENT')).toBe(true);
    const history = (await h.db.query<{ reason: string }>('SELECT reason FROM order_status_history WHERE order_id = $1 ORDER BY id DESC', [o.id])).rows[0]!;
    expect(history.reason).toContain('Sinalização resolvida');

    const after = await h.request.get('/api/v1/admin/orders?attention=true').set('cookie', cookie).expect(200);
    expect(after.body.items).toHaveLength(0);
  });

  it('resolver uma cobrança não sinalizada responde 409', async () => {
    const o = await charged();
    const pid = (await h.db.query<{ id: string }>('SELECT id FROM payments WHERE order_id = $1', [o.id])).rows[0]!.id;
    const res = await resolve(o, pid, await h.login()).expect(409);
    expect(res.body.error.code).toBe('NOTHING_TO_RESOLVE');
  });

  it('também limpa estorno pendente de pagamento em dobro', async () => {
    const o = await charged();
    const cookie = await h.login();
    await h.request.post(`/api/v1/admin/orders/${o.id}/cancel`).set('cookie', cookie).send({ reason: 'desistiu' }).expect(200);
    await h.notify(o.reference, 'SUCCESS').expect(200);
    const pid = (await h.db.query<{ id: string }>('SELECT id FROM payments WHERE order_id = $1', [o.id])).rows[0]!.id;
    expect((await h.view(o)).payments[0]!.refundRequired).toBe(true);
    await resolve(o, pid, cookie).expect(200);
    expect((await h.view(o)).payments[0]!.refundRequired).toBe(false);
  });
});

describe('teto de sessões por usuário', () => {
  it('nunca passa de 10 sessões e a mais nova continua válida', async () => {
    let cookie = '';
    for (let i = 0; i < 13; i++) cookie = await h.login();
    const { rows } = await h.db.query<{ n: number }>("SELECT count(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = 'admin@test.dev'");
    expect(rows[0]!.n).toBe(10);
    await h.request.get('/api/v1/auth/me').set('cookie', cookie).expect(200);
  });
});

describe('endpoint de métricas', () => {
  it('responde 404 quando não há token configurado', async () => {
    await h.request.get('/metrics').expect(404);
  });

  it('com token, exige o Bearer correto', async () => {
    const m = await createHarness({ metricsToken: 'token-secreto-de-teste' });
    try {
      await m.request.get('/metrics').expect(404);
      await m.request.get('/metrics').set('authorization', 'Bearer errado').expect(404);
      const ok = await m.request.get('/metrics').set('authorization', 'Bearer token-secreto-de-teste').expect(200);
      expect(ok.text).toContain('http_request_duration_seconds');
    } finally {
      await m.close();
    }
  });
});
