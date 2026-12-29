import { createHash } from 'node:crypto';
import express, { Router } from 'express';
import { withTransaction, type Db } from '../../shared/db.ts';
import { AppError } from '../../shared/errors.ts';
import type { Logger } from '../../shared/logger.ts';
import { webhooksReceived } from '../../shared/metrics.ts';
import type { PaymentGateway } from './gateway.ts';
import type { PaymentsService } from './payments.service.ts';

/** Deve ser montado ANTES do parser JSON: a assinatura e calculada sobre os bytes originais. */
export function webhookRouter(db: Db, gateway: PaymentGateway, payments: PaymentsService, logger: Logger) {
  const router = Router();
  router.post('/pagsmile', express.raw({ type: () => true, limit: '64kb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const n = gateway.readNotification(raw, req.get('pagsmile-signature'));
    if (n.kind !== 'valid') {
      webhooksReceived.inc({ outcome: n.kind });
      logger.warn({ outcome: n.kind }, 'notificacao recusada');
      if (n.kind === 'invalid_signature') throw new AppError(401, 'INVALID_SIGNATURE', 'Assinatura inválida.');
      throw new AppError(400, 'INVALID_PAYLOAD', 'Notificação inválida.');
    }
    // Efeito e auditoria na mesma transacao. Se falhar, a resposta e 500 e o provedor reenvia.
    const outcome = await withTransaction(db, async (tx) => {
      const result = await payments.applyInTx(tx, n.trade, 'webhook');
      await tx.query(
        `INSERT INTO webhook_events (body_hash, out_trade_no, trade_status, outcome) VALUES ($1, $2, $3, $4)
         ON CONFLICT (body_hash) DO UPDATE SET deliveries = webhook_events.deliveries + 1, last_seen_at = now()`,
        [createHash('sha256').update(raw).digest('hex'), n.trade.outTradeNo, n.trade.rawStatus, result],
      );
      return result;
    });
    webhooksReceived.inc({ outcome });
    logger.info({ outcome, outTradeNo: n.trade.outTradeNo, tradeStatus: n.trade.rawStatus }, 'notificacao processada');
    // Divergencias tambem sao confirmadas: reenviar nao as resolveria, e ja estao sinalizadas no painel.
    res.type('text/plain').send('success');
  });
  return router;
}
