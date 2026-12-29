import { createApp, createGateway, graceSeconds } from './app.ts';
import { loadConfig } from './config.ts';
import { PaymentsService } from './modules/payments/payments.service.ts';
import { createPool } from './shared/db.ts';
import { createLogger } from './shared/logger.ts';

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
const db = createPool(config.DATABASE_URL);
db.on('error', (err) => logger.error({ err }, 'conexao ociosa com o banco falhou'));
const gateway = createGateway(config, logger);
const payments = new PaymentsService(db, gateway, logger, graceSeconds(config));

const server = createApp({ config, db, logger, gateway, payments }).listen(config.PORT, (err) => {
  if (err) throw err;
  logger.info({ port: config.PORT }, 'api no ar');
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'encerrando');
    // Para de aceitar conexoes e espera as requisicoes em andamento.
    server.close(() => void db.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(1), config.PAGSMILE_TIMEOUT_MS + 5_000).unref();
  });
}
