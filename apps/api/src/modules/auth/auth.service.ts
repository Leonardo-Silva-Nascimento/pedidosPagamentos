import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../../shared/db.ts';
import { AppError } from '../../shared/errors.ts';
import { hashPassword, verifyPassword } from './password.ts';

export type Role = 'ADMIN' | 'VIEWER';
export interface User {
  id: string;
  email: string;
  role: Role;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** Sessões simultâneas por usuário. Acima disso, as mais antigas são descartadas no login. */
const MAX_SESSIONS_PER_USER = 10;

export class AuthService {
  private readonly db: Db;
  private readonly ttlMinutes: number;
  private readonly decoyHash = hashPassword(randomBytes(16).toString('hex'));

  constructor(db: Db, ttlMinutes: number) {
    this.db = db;
    this.ttlMinutes = ttlMinutes;
  }

  async login(email: string, password: string): Promise<{ token: string; user: User }> {
    const { rows } = await this.db.query<User & { password_hash: string }>(
      'SELECT id, email, role, password_hash FROM users WHERE email = $1',
      [email.toLowerCase()],
    );
    const user = rows[0];
    // Sempre calcula um hash, para o tempo de resposta nao revelar se o e-mail existe.
    const ok = await verifyPassword(password, user?.password_hash ?? (await this.decoyHash));
    if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'E-mail ou senha inválidos.');

    const token = randomBytes(32).toString('base64url');
    await this.db.query('DELETE FROM sessions WHERE expires_at < now()');
    // So o hash vai para o banco: um vazamento da tabela nao entrega sessoes validas.
    await this.db.query(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + $3 * interval '1 minute')",
      [sha256(token), user.id, this.ttlMinutes],
    );
    // Teto por usuario: descarta as sessoes mais antigas alem do limite, para elas nao se acumularem.
    await this.db.query(
      `DELETE FROM sessions WHERE user_id = $1 AND token_hash NOT IN (
         SELECT token_hash FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2)`,
      [user.id, MAX_SESSIONS_PER_USER],
    );
    return { token, user: { id: user.id, email: user.email, role: user.role } };
  }

  async authenticate(token: string): Promise<User | null> {
    const { rows } = await this.db.query<User>(
      `SELECT u.id, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [sha256(token)],
    );
    return rows[0] ?? null;
  }

  async logout(token: string): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  }
}
