import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CPF, createHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => void (h = await createHarness()));
beforeEach(() => h.reset());
afterAll(() => h.close());

/** Pedido com cobranca Pix ativa. */
async function charged() {
  const o = await h.order();
  const res = await h.pay(o).expect(201);
  return { ...o, reference: res.body.reference as string };
}

describe('criacao de cobranca', () => {
  it('envia o valor do banco ao provedor e devolve o QR Code', async () => {
    const o = await h.order(1201);
    const res = await h.pay(o).expect(201);
    expect(res.body).toMatchObject({ status: 'PENDING', amountCents: 1201, qrCode: expect.any(String) });
    expect(h.simulator.trades.get(res.body.reference)!.amount).toBe('12.01');
  });

  it('cliques simultaneos geram uma unica cobranca', async () => {
    const o = await h.order();
    const all = await Promise.all(Array.from({ length: 8 }, () => h.pay(o)));
    expect(new Set(all.map((r) => r.body.reference)).size).toBe(1);
    expect(h.simulator.calls.create).toBe(1);
  });

  it('nao grava o CPF em nenhuma tabela', async () => {
    const o = await charged();
    await h.notify(o.reference, 'SUCCESS', { payer: { identification: { number: CPF } } }).expect(200);
    for (const table of ['orders', 'payments', 'webhook_events', 'order_status_history']) {
      const { rows } = await h.db.query(`SELECT * FROM ${table}`);
      expect(JSON.stringify(rows)).not.toContain(CPF);
    }
  });

  it('recusa documento invalido sem chamar o provedor', async () => {
    const o = await h.order();
    await h.request.post(`/api/v1/orders/${o.id}/payments`).set('x-order-token', o.token).send({ document: '123' }).expect(400);
    expect(h.simulator.calls.create).toBe(0);
  });

  it('informa a recusa do provedor e permite tentar de novo', async () => {
    const o = await h.order();
    h.simulator.mode = 'restricted';
    const res = await h.pay(o).expect(502);
    expect(res.body.error.details.providerCode).toBe('trade-type-restricted');
    h.simulator.mode = 'normal';
    await h.pay(o).expect(201);
  });
});

describe('confirmacao por webhook', () => {
  it('confirma o pedido e ignora repeticoes', async () => {
    const o = await charged();
    for (let i = 0; i < 3; i++) expect((await h.notify(o.reference, 'SUCCESS').expect(200)).text).toBe('success');
    const v = await h.view(o);
    expect(v.status).toBe('PAID');
    expect(v.history.filter((x) => x.to === 'PAID')).toHaveLength(1);
  });

  it('notificacoes simultaneas produzem uma unica transicao', async () => {
    const o = await charged();
    await Promise.all(Array.from({ length: 6 }, () => h.notify(o.reference, 'SUCCESS').expect(200)));
    expect((await h.view(o)).history.filter((x) => x.to === 'PAID')).toHaveLength(1);
  });

  it('recusa assinatura ausente, forjada ou de corpo adulterado', async () => {
    const o = await charged();
    const { body, signature } = h.simulator.notification({ ...h.simulator.trades.get(o.reference)!, status: 'EXPIRED' });
    await h.request.post('/api/v1/webhooks/pagsmile').send(JSON.parse(body) as object).expect(401);
    await h.webhook(body, `t=1,v2=${'0'.repeat(64)}`).expect(401);
    await h.webhook(body.replace('EXPIRED', 'SUCCESS'), signature).expect(401);
    expect((await h.view(o)).status).toBe('AWAITING_PAYMENT');
  });

  it('valor ou moeda divergente nao confirma e vai para analise', async () => {
    const o = await charged();
    await h.notify(o.reference, 'SUCCESS', { amount: '0.01' }).expect(200);
    const v = await h.view(o);
    expect(v.status).toBe('AWAITING_PAYMENT');
    expect(v.payments[0]!.reviewReason).toBe('AMOUNT_MISMATCH');

    const other = await charged();
    await h.notify(other.reference, 'SUCCESS', { currency: 'USD' }).expect(200);
    expect((await h.view(other)).status).toBe('AWAITING_PAYMENT');
  });

  it('avisos fora de ordem nao desfazem um pagamento', async () => {
    const o = await charged();
    await h.notify(o.reference, 'SUCCESS').expect(200);
    await h.notify(o.reference, 'PROCESSING').expect(200);
    await h.notify(o.reference, 'EXPIRED').expect(200);
    expect((await h.view(o)).status).toBe('PAID');
  });

  it('estorno confirmado atualiza o pedido', async () => {
    const o = await charged();
    await h.notify(o.reference, 'SUCCESS').expect(200);
    await h.notify(o.reference, 'REFUNDED').expect(200);
    expect((await h.view(o)).status).toBe('REFUNDED');
  });

  it('pagamento de pedido cancelado e sinalizado para estorno', async () => {
    const o = await charged();
    const cookie = await h.login();
    await h.request.post(`/api/v1/admin/orders/${o.id}/cancel`).set('cookie', cookie).send({ reason: 'desistiu' }).expect(200);
    await h.notify(o.reference, 'SUCCESS').expect(200);
    const v = await h.view(o);
    expect(v.status).toBe('CANCELLED');
    expect(v.payments[0]).toMatchObject({ status: 'PAID', refundRequired: true });
    const list = await h.request.get('/api/v1/admin/orders?attention=true').set('cookie', cookie).expect(200);
    expect(list.body.items).toHaveLength(1);
  });
});

describe('falhas do provedor', () => {
  it.each(['timeout_after_create', 'timeout_before_create', 'error_500', 'invalid_json'] as const)(
    '%s deixa a cobranca incerta e nao cria outra', async (mode) => {
      const o = await h.order();
      h.simulator.mode = mode;
      expect((await h.pay(o).expect(202)).body).toMatchObject({ status: 'UNCERTAIN', qrCode: null });
      await h.pay(o).expect(202);
      expect(h.simulator.calls.create).toBe(1);
    },
  );

  it('cobranca que existe mas perdeu o QR Code e substituida e segue monitorada', async () => {
    const o = await h.order();
    h.simulator.mode = 'timeout_after_create';
    const lost = (await h.pay(o).expect(202)).body.reference as string;
    h.simulator.mode = 'normal';
    await h.reconcile();
    expect((await h.view(o)).payments[0]!.status).toBe('SUPERSEDED');

    const second = (await h.pay(o).expect(201)).body.reference as string;
    expect(second).not.toBe(lost);
    // O comprador paga as duas: o pedido e pago uma vez e o excedente e sinalizado.
    await h.notify(second, 'SUCCESS').expect(200);
    h.simulator.trades.get(lost)!.status = 'SUCCESS';
    await h.reconcile();
    const v = await h.view(o);
    expect(v.status).toBe('PAID');
    expect(v.payments.find((p) => p.reference === lost)).toMatchObject({ status: 'PAID', refundRequired: true });
    expect(v.payments.find((p) => p.reference === second)).toMatchObject({ status: 'PAID', refundRequired: false });
  });

  it('so conclui que a cobranca nao existe depois da carencia', async () => {
    const o = await h.order();
    h.simulator.mode = 'timeout_before_create';
    await h.pay(o).expect(202);
    h.simulator.mode = 'normal';
    await h.reconcile();
    expect((await h.view(o)).payments[0]!.status).toBe('UNCERTAIN');
    await h.reconcile(60);
    expect((await h.view(o)).payments[0]!.status).toBe('FAILED');
    await h.pay(o).expect(201);
  });

  it('confirma por consulta quando o webhook nunca chega', async () => {
    const o = await charged();
    h.simulator.trades.get(o.reference)!.status = 'SUCCESS';
    await h.reconcile();
    expect((await h.view(o)).status).toBe('PAID');
  });

  it('indisponibilidade na consulta mantem o estado e reagenda', async () => {
    const o = await charged();
    h.simulator.mode = 'error_500';
    await h.reconcile();
    expect((await h.view(o)).payments[0]!.status).toBe('PENDING');
    const { rows } = await h.db.query('SELECT 1 FROM payments WHERE next_check_at > now()');
    expect(rows).toHaveLength(1);
  });

  it('dois workers nao processam a mesma cobranca', async () => {
    await charged();
    await h.db.query('UPDATE payments SET next_check_at = now()');
    const [a, b] = await Promise.all([h.payments.reconcileDue(), h.payments.reconcileDue()]);
    expect(a + b).toBe(1);
  });
});
