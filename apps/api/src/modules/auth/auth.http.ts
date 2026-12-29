import { Router, type Request, type RequestHandler, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from '../../shared/errors.ts';
import { parse } from '../../shared/http.ts';
import type { AuthService, Role, User } from './auth.service.ts';

const COOKIE = 'sid';

function readToken(req: Request): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === COOKIE && value) return value;
  }
  return undefined;
}

/** Exige sessao valida e um dos papeis informados. */
export function requireRole(auth: AuthService, ...roles: Role[]): RequestHandler {
  return async (req, res, next) => {
    const token = readToken(req);
    const user = token ? await auth.authenticate(token) : null;
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Faça login para continuar.');
    if (!roles.includes(user.role)) throw new AppError(403, 'FORBIDDEN', 'Seu perfil não permite esta operação.');
    res.locals.user = user;
    next();
  };
}

export const currentUser = (res: Response) => res.locals.user as User;

export function authRouter(auth: AuthService, opts: { secureCookie: boolean; ttlMinutes: number; loginLimit: number }) {
  const router = Router();
  // SameSite=Strict e corpo JSON obrigatorio cobrem CSRF, ja que interface e API usam a mesma origem.
  const cookie = { httpOnly: true, sameSite: 'strict', secure: opts.secureCookie, path: '/api' } as const;
  const limiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: opts.loginLimit,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    handler: () => {
      throw new AppError(429, 'RATE_LIMITED', 'Muitas tentativas. Aguarde alguns minutos.');
    },
  });

  router.post('/login', limiter, async (req, res) => {
    const body = parse(z.strictObject({ email: z.email().max(254), password: z.string().min(1).max(200) }), req.body);
    const { token, user } = await auth.login(body.email, body.password);
    res.cookie(COOKIE, token, { ...cookie, maxAge: opts.ttlMinutes * 60_000 });
    res.json({ user });
  });
  router.post('/logout', async (req, res) => {
    const token = readToken(req);
    if (token) await auth.logout(token);
    res.clearCookie(COOKIE, cookie);
    res.status(204).end();
  });
  router.get('/me', requireRole(auth, 'ADMIN', 'VIEWER'), (_req, res) => {
    res.json({ user: currentUser(res) });
  });
  return router;
}
