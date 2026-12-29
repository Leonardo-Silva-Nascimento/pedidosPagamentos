import { z } from 'zod';

const optional = z
  .string()
  .optional()
  .transform((v) => v || undefined);

/** Apenas estes destinos sao aceitos: a aplicacao se recusa a iniciar apontando para producao. */
const ALLOWED_PROVIDER_HOSTS = new Set(['gateway-test.pagsmile.com', 'localhost', '127.0.0.1', 'simulator']);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.string().min(1),
  ORDER_TOKEN_SECRET: z.string().min(32),
  SESSION_TTL_MINUTES: z.coerce.number().int().positive().default(60),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  PAGSMILE_BASE_URL: z.url().refine((u) => ALLOWED_PROVIDER_HOSTS.has(new URL(u).hostname), {
    message: 'use apenas o sandbox ou o simulador',
  }),
  PAGSMILE_APP_ID: z.string().min(1).max(32),
  PAGSMILE_SECURITY_KEY: z.string().min(16),
  PAGSMILE_NOTIFY_URL: z.url(),
  PAGSMILE_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  SIMULATOR_PUBLIC_URL: optional,
  WORKER_INTERVAL_MS: z.coerce.number().int().positive().default(2_000),
  WRITE_RATE_LIMIT: z.coerce.number().int().positive().default(30),
  METRICS_TOKEN: optional,
  WEB_DIST_DIR: optional,
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Lista so o nome e o motivo, nunca o valor recebido.
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Configuracao invalida: ${problems}`);
  }
  return parsed.data;
}
