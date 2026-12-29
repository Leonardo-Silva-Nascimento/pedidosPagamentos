import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError, notFound } from '../../shared/errors.ts';
import { idParam, pageQuery, parse } from '../../shared/http.ts';
import type { AuthService } from '../auth/auth.service.ts';
import { currentUser, requireRole } from '../auth/auth.http.ts';
import { isValidDocument } from '../payments/document.ts';
import type { PaymentsService } from '../payments/payments.service.ts';
import type { OrdersService } from './orders.service.ts';

// strictObject: enviar "unitPrice" ou "total" e recusado, nao ignorado em silencio.
const orderBody = z.strictObject({
  customer: z.strictObject({ name: z.string().trim().min(2).max(120), email: z.email().max(254).toLowerCase() }),
  items: z
    .array(z.strictObject({ productId: z.uuid().toLowerCase(), quantity: z.number().int().min(1).max(100) }))
    .min(1)
    .max(50)
    .refine((items) => new Set(items.map((i) => i.productId)).size === items.length, 'produto repetido'),
  expectedTotalCents: z.number().int().positive().optional(),
});
const paymentBody = z.strictObject({
  document: z.string().transform((d) => d.replace(/[.\-/\s]/g, '')).refine(isValidDocument, 'CPF ou CNPJ inválido'),
});
const listQuery = pageQuery.extend({
  status: z.enum(['AWAITING_PAYMENT', 'PAID', 'CANCELLED', 'REFUNDED']).optional(),
  attention: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

export function orderRouters(orders: OrdersService, payments: PaymentsService, auth: AuthService, writeLimit: number) {
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: writeLimit,
    standardHeaders: true,
    legacyHeaders: false,
    handler: () => {
      throw new AppError(429, 'RATE_LIMITED', 'Muitas requisições. Aguarde um minuto.');
    },
  });

  /** Token errado responde 404, para nao confirmar que o pedido existe. */
  const ownOrderId = (req: Request) => {
    const { id } = parse(idParam, req.params);
    if (!orders.canAccess(id, req.get('x-order-token') ?? '')) throw notFound('Pedido');
    return id;
  };

  const customer = Router();
  customer.post('/', limiter, async (req, res) => {
    const key = z.uuid().safeParse(req.get('idempotency-key'));
    if (!key.success) throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Envie o cabeçalho Idempotency-Key com um UUID.');
    const { id, created } = await orders.create(key.data, parse(orderBody, req.body));
    res.status(created ? 201 : 200).json({ order: await orders.get(id), accessToken: orders.accessToken(id) });
  });
  customer.get('/:id', async (req, res) => void res.json(await orders.get(ownOrderId(req))));
  customer.post('/:id/payments', limiter, async (req, res) => {
    const id = ownOrderId(req);
    const payment = await payments.start(id, parse(paymentBody, req.body).document);
    if (payment.status === 'FAILED') {
      throw new AppError(502, 'PROVIDER_REJECTED', 'O provedor recusou a cobrança.', { providerCode: payment.failureCode });
    }
    // 202: ainda sem QR Code; o desfecho aparece em GET /orders/:id.
    res.status(payment.status === 'PENDING' ? 201 : 202).json(payment);
  });

  const admin = Router();
  admin.get('/', requireRole(auth, 'ADMIN', 'VIEWER'), async (req, res) => void res.json(await orders.list(parse(listQuery, req.query))));
  admin.get('/:id', requireRole(auth, 'ADMIN', 'VIEWER'), async (req, res) => void res.json(await orders.get(parse(idParam, req.params).id)));
  const reasonBody = z.strictObject({ reason: z.string().trim().min(3).max(200) });
  admin.post('/:id/cancel', requireRole(auth, 'ADMIN'), async (req, res) => {
    const { id } = parse(idParam, req.params);
    const { reason } = parse(reasonBody, req.body);
    await orders.cancel(id, `user:${currentUser(res).id}`, reason);
    res.json(await orders.get(id));
  });
  admin.post('/:id/payments/:paymentId/resolve', requireRole(auth, 'ADMIN'), async (req, res) => {
    const { id, paymentId } = parse(z.object({ id: z.uuid(), paymentId: z.uuid() }), req.params);
    const { reason } = parse(reasonBody, req.body);
    await payments.resolveAttention(id, paymentId, `user:${currentUser(res).id}`, reason);
    res.json(await orders.get(id));
  });
  return { customer, admin };
}
