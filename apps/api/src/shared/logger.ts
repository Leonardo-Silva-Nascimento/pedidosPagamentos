import { AsyncLocalStorage } from 'node:async_hooks';
import { pino } from 'pino';

interface LogContext {
  requestId?: string;
  jobId?: string;
}

const context = new AsyncLocalStorage<LogContext>();
export const runWithContext = <T>(ctx: LogContext, fn: () => T): T => context.run(ctx, fn);

export function createLogger(level: string) {
  return pino({
    level,
    // Correlacao automatica: toda linha emitida durante a requisicao leva o requestId.
    mixin: () => ({ ...context.getStore() }),
    // Rede de seguranca. A regra principal e nao passar objetos com dados pessoais ao logger.
    redact: ['*.password', '*.authorization', '*.cookie', '*.customer', '*.document', '*.token', '*.qrCode'],
    formatters: { level: (label) => ({ level: label }) },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type Logger = ReturnType<typeof createLogger>;
