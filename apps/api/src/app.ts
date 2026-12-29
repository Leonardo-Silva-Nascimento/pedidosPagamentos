import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import type { Config } from './config.ts';
import { AuthService } from './modules/auth/auth.service.ts';
import { authRouter } from './modules/auth/auth.http.ts';
import { orderRouters } from './modules/orders/orders.http.ts';
import { OrdersService } from './modules/orders/orders.service.ts';
import type { PaymentGateway } from './modules/payments/gateway.ts';
import { PagsmileGateway } from './modules/payments/pagsmile.gateway.ts';
import type { PaymentsService } from './modules/payments/payments.service.ts';
import { webhookRouter } from './modules/payments/webhook.http.ts';
import { productRouters } from './modules/products/products.ts';
import type { Db } from './shared/db.ts';
import { notFound } from './shared/errors.ts';
import { errorHandler, requestContext } from './shared/http.ts';
import type { Logger } from './shared/logger.ts';
import { registry } from './shared/metrics.ts';

export function createGateway(config: Config, logger: Logger): PaymentGateway {
  return new PagsmileGateway(
    {
      baseUrl: config.PAGSMILE_BASE_URL,
      appId: config.PAGSMILE_APP_ID,
      securityKey: config.PAGSMILE_SECURITY_KEY,
      notifyUrl: config.PAGSMILE_NOTIFY_URL,
      timeoutMs: config.PAGSMILE_TIMEOUT_MS,
    },
    logger,
  );
}

/** A carencia e sempre maior que o timeout, para nunca concluir "nao existe" com a criacao ainda em voo. */
export const graceSeconds = (config: Config) => Math.max(30, (config.PAGSMILE_TIMEOUT_MS * 3) / 1e3);

export interface AppDeps {
  config: Config;
  db: Db;
  logger: Logger;
  gateway: PaymentGateway;
  payments: PaymentsService;
}

export function createApp({ config, db, logger, gateway, payments }: AppDeps) {
  const app = express();
  const testing = config.NODE_ENV === 'test';
  const secure = config.COOKIE_SECURE ? config.COOKIE_SECURE === 'true' : config.NODE_ENV === 'production';
  const auth = new AuthService(db, config.SESSION_TTL_MINUTES);
  const orders = new OrdersService(db, config.ORDER_TOKEN_SECRET);

  app.set('trust proxy', config.TRUST_PROXY);
  app.use(
    helmet({
      // Atras de HTTP local, forcar HTTPS quebraria os assets.
      strictTransportSecurity: secure,
      contentSecurityPolicy: { directives: { 'upgrade-insecure-requests': secure ? [] : null } },
    }),
  );
  app.use(requestContext(logger));

  app.get('/health/live', (_req, res) => void res.json({ status: 'ok' }));
  app.get('/health/ready', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  // Sempre registrado, para /metrics nunca cair no catch-all que serve a interface.
  // Sem token configurado, a rota responde 404, como se não existisse.
  const digest = (v: string) => createHash('sha256').update(v).digest();
  const expected = config.METRICS_TOKEN ? digest(`Bearer ${config.METRICS_TOKEN}`) : null;
  app.get('/metrics', async (req, res) => {
    if (!expected || !timingSafeEqual(digest(req.get('authorization') ?? ''), expected)) throw notFound('Recurso');
    res.type(registry.contentType).send(await registry.metrics());
  });

  const api = express.Router();
  api.use((_req, res, next) => {
    res.setHeader('cache-control', 'no-store');
    next();
  });
  api.use('/webhooks', webhookRouter(db, gateway, payments, logger));
  api.use(express.json({ limit: '64kb' }));
  api.get('/config', (_req, res) => void res.json({ simulatorUrl: config.SIMULATOR_PUBLIC_URL ?? null }));
  api.use('/auth', authRouter(auth, { secureCookie: secure, ttlMinutes: config.SESSION_TTL_MINUTES, loginLimit: testing ? 1000 : 10 }));
  const products = productRouters(db, auth);
  api.use('/products', products.pub);
  api.use('/admin/products', products.admin);
  const order = orderRouters(orders, payments, auth, config.WRITE_RATE_LIMIT);
  api.use('/orders', order.customer);
  api.use('/admin/orders', order.admin);
  api.use(() => {
    throw notFound('Recurso');
  });
  app.use('/api/v1', api);

  // Em producao a API tambem serve a interface: mesma origem, sem CORS.
  if (config.WEB_DIST_DIR) {
    const dist = path.resolve(config.WEB_DIST_DIR);
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(dist));
    app.get('/{*path}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use(errorHandler(logger));
  return app;
}
