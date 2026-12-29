import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Simulator } from '@app/simulator';
import supertest from 'supertest';
import { createApp, createGateway } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { hashPassword } from '../src/modules/auth/password.ts';
import { PaymentsService } from '../src/modules/payments/payments.service.ts';
import { createPool } from '../src/shared/db.ts';
import { createLogger } from '../src/shared/logger.ts';
import { migrate } from '../src/shared/migrations.ts';

export const CPF = '11032341882'; // CPF ficticio publicado na documentacao do provedor
export const PASSWORD = 'senha-de-teste-123';
const KEY = 'chave-de-teste-nao-secreta';
const PROVIDER_TIMEOUT_MS = 300;

export async function createHarness(opts: { metricsToken?: string } = {}) {
  const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgres://app:app@localhost:5433/pedidos_test';
  // Os testes apagam dados: recusa qualquer banco que nao seja claramente de teste.
  if (!new URL(databaseUrl).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL deve terminar em _test');

  const simulator = new Simulator({ appId: 'app-teste', securityKey: KEY, webhooks: false });
  await new Promise<void>((r) => simulator.server.listen(0, '127.0.0.1', r));
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: databaseUrl,
    ORDER_TOKEN_SECRET: 'x'.repeat(32),
    PAGSMILE_BASE_URL: `http://127.0.0.1:${(simulator.server.address() as AddressInfo).port}`,
    PAGSMILE_APP_ID: 'app-teste',
    PAGSMILE_SECURITY_KEY: KEY,
    PAGSMILE_NOTIFY_URL: 'http://127.0.0.1/webhook',
    PAGSMILE_TIMEOUT_MS: String(PROVIDER_TIMEOUT_MS),
    WRITE_RATE_LIMIT: '1000',
    ...(opts.metricsToken && { METRICS_TOKEN: opts.metricsToken }),
  });
  const logger = createLogger(config.LOG_LEVEL);
  const db = createPool(databaseUrl);
  await migrate(db, logger);
  const gateway = createGateway(config, logger);
  const payments = new PaymentsService(db, gateway, logger, 30);
  const request = supertest(createApp({ config, db, logger, gateway, payments }));

  const h = {
    simulator, db, request, payments,
    async reset() {
      await db.query('TRUNCATE users, sessions, products, orders, order_items, order_status_history, payments, webhook_events RESTART IDENTITY');
      simulator.trades.clear();
      simulator.mode = 'normal';
      simulator.calls.create = simulator.calls.query = 0;
      const hash = await hashPassword(PASSWORD);
      await db.query("INSERT INTO users (email, password_hash, role) VALUES ('admin@test.dev', $1, 'ADMIN'), ('viewer@test.dev', $1, 'VIEWER')", [hash]);
    },
    async product(priceCents = 1201, active = true): Promise<string> {
      const { rows } = await db.query<{ id: string }>(
        "INSERT INTO products (sku, name, price_cents, active) VALUES ($1, 'Produto', $2, $3) RETURNING id",
        [randomUUID().toUpperCase(), priceCents, active],
      );
      return rows[0]!.id;
    },
    body: (productId: string, quantity = 1) => ({
      customer: { name: 'Ana Teste', email: 'ana@test.dev' },
      items: [{ productId, quantity }],
    }),
    postOrder: (body: object, key: string = randomUUID()) => request.post('/api/v1/orders').set('idempotency-key', key).send(body),
    async order(priceCents = 1201) {
      const res = await h.postOrder(h.body(await h.product(priceCents))).expect(201);
      const { order, accessToken } = res.body as { order: { id: string }; accessToken: string };
      return { id: order.id, token: accessToken };
    },
    pay: (o: { id: string; token: string }) =>
      request.post(`/api/v1/orders/${o.id}/payments`).set('x-order-token', o.token).send({ document: CPF }),
    async view(o: { id: string; token: string }) {
      return (await request.get(`/api/v1/orders/${o.id}`).set('x-order-token', o.token).expect(200)).body as {
        status: string; history: { to: string }[]; payments: { status: string; qrCode: string | null; refundRequired: boolean; reviewReason: string | null; reference: string }[];
      };
    },
    /** Notificacao assinada; "overrides" altera campos antes de assinar. */
    notify(reference: string, status: string, overrides: Record<string, unknown> = {}) {
      const { body, signature } = simulator.notification({ ...simulator.trades.get(reference)!, status }, overrides);
      return h.webhook(body, signature);
    },
    webhook: (body: string, signature: string) =>
      request.post('/api/v1/webhooks/pagsmile').set('content-type', 'application/json').set('pagsmile-signature', signature).send(body),
    async login(email = 'admin@test.dev') {
      const res = await request.post('/api/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
      return res.get('set-cookie')![0]!.split(';')[0]!;
    },
    /** Avanca o relogio das cobrancas e roda um ciclo do worker. */
    async reconcile(ageSeconds = 0) {
      await db.query("UPDATE payments SET next_check_at = now(), created_at = created_at - $1 * interval '1 second' WHERE next_check_at IS NOT NULL", [ageSeconds]);
      return payments.reconcileDue();
    },
    async close() {
      simulator.server.closeAllConnections();
      await new Promise((r) => simulator.server.close(r));
      await db.end();
    },
  };
  return h;
}
export type Harness = Awaited<ReturnType<typeof createHarness>>;
