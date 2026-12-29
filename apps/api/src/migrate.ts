import { createPool } from './shared/db.ts';
import { createLogger } from './shared/logger.ts';
import { migrate } from './shared/migrations.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL ausente');
const db = createPool(url);
try {
  await migrate(db, createLogger('info'));
} finally {
  await db.end();
}
