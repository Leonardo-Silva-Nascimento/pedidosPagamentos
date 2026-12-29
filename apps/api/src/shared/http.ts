import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from './errors.ts';
import { runWithContext, type Logger } from './logger.ts';
import { httpDuration } from './metrics.ts';

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'Os dados enviados são inválidos.',
    r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );
}

export const idParam = z.object({ id: z.uuid() });

export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.coerce.number().int().positive().optional(),
});

/** Recebe limit + 1 linhas para saber se ha proxima pagina sem um COUNT(*). */
export function toPage<R, T>(rows: R[], limit: number, cursorOf: (r: R) => number, map: (r: R) => T) {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { items: page.map(map), nextCursor: rows.length > limit && last ? cursorOf(last) : null };
}

export function requestContext(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    const requestId = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', requestId);
    const start = process.hrtime.bigint();
    runWithContext({ requestId }, () => {
      res.on('finish', () => {
        const seconds = Number(process.hrtime.bigint() - start) / 1e9;
        // Usa o padrao da rota: evita cardinalidade infinita nas metricas e IDs nos logs.
        const pattern = (req.route as { path?: unknown } | undefined)?.path;
        const route = typeof pattern === 'string' ? req.baseUrl + pattern : 'unmatched';
        httpDuration.observe({ method: req.method, route, status: res.statusCode }, seconds);
        logger.info({ method: req.method, route, status: res.statusCode, ms: Math.round(seconds * 1e3) }, 'http');
      });
      next();
    });
  };
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, _req, res, next) => {
    if (res.headersSent) return next(err);
    const requestId = res.getHeader('x-request-id');
    const send = (status: number, code: string, message: string, details?: unknown) =>
      res.status(status).json({ error: { code, message, details, requestId } });

    if (err instanceof AppError) return void send(err.status, err.code, err.message, err.details);
    // Erros do body-parser (JSON malformado, corpo grande demais).
    const status = (err as { status?: unknown } | null)?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return void send(status, 'BAD_REQUEST', 'Requisição malformada.');
    }
    logger.error({ err }, 'erro nao tratado');
    send(500, 'INTERNAL_ERROR', 'Erro interno. Tente novamente.');
  };
}
