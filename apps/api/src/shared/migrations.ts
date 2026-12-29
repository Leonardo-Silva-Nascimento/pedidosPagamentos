import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Db } from './db.ts';
import type { Logger } from './logger.ts';

const DIR = new URL('../../migrations/', import.meta.url);
const LOCK_ID = 727_274;

/** Aplica os arquivos SQL pendentes, em ordem, cada um em sua transacao. */
export async function migrate(db: Db, logger: Logger): Promise<void> {
  const client = await db.connect();
  try {
    // Duas instancias subindo juntas nao migram ao mesmo tempo.
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const { rows } = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    const applied = new Map(rows.map((r) => [r.name, r.checksum]));
    for (const name of (await readdir(DIR)).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = await readFile(new URL(name, DIR), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = applied.get(name);
      if (previous === checksum) continue;
      if (previous) throw new Error(`A migracao ${name} foi alterada depois de aplicada. Crie uma nova.`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
      logger.info({ migration: name }, 'migracao aplicada');
    }
  } finally {
    // Fechar a conexao tambem libera o lock, mesmo apos falha.
    client.release(true);
  }
}
