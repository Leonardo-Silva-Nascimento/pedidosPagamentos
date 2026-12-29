import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createGateway, graceSeconds } from './app.ts';
import { loadConfig } from './config.ts';
import { PaymentsService } from './modules/payments/payments.service.ts';
import { createPool } from './shared/db.ts';
import { createLogger, runWithContext } from './shared/logger.ts';

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
const db = createPool(config.DATABASE_URL);
db.on('error', (err) => logger.error({ err }, 'conexao ociosa com o banco falhou'));
const payments = new PaymentsService(db, createGateway(config, logger), logger, graceSeconds(config));

const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort());

logger.info('worker no ar');
while (!stop.signal.aborted) {
  try {
    await runWithContext({ jobId: randomUUID() }, () => payments.reconcileDue());
  } catch (err) {
    logger.error({ err }, 'ciclo do worker falhou');
  }
  await sleep(config.WORKER_INTERVAL_MS, undefined, { signal: stop.signal }).catch(() => undefined);
}
await db.end();
logger.info('worker encerrado');
