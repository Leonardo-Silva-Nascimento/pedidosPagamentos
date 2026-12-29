import { hashPassword } from './modules/auth/password.ts';
import { createPool } from './shared/db.ts';

const { DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!DATABASE_URL || !ADMIN_EMAIL || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
  throw new Error('Defina DATABASE_URL, ADMIN_EMAIL e ADMIN_PASSWORD (12+ caracteres)');
}

const PRODUCTS: [sku: string, name: string, description: string, priceCents: number][] = [
  ['CAFE-MANTIQUEIRA-250', 'Mantiqueira de Minas 250 g', 'Bourbon amarelo, torra média. Caramelo, laranja e corpo cremoso.', 4890],
  ['CAFE-CAPARAO-250', 'Caparaó 250 g', 'Catuaí vermelho, torra clara. Frutas vermelhas e acidez viva.', 5490],
  ['CAFE-CERRADO-500', 'Cerrado Mineiro 500 g', 'Mundo novo, torra média escura. Chocolate, castanha e baixa acidez.', 7290],
  ['CAFE-CHAPADA-250', 'Chapada Diamantina 250 g', 'Fermentação natural, torra clara. Floral, com mel e pêssego.', 6290],
  ['COADOR-CERAMICA-02', 'Coador de cerâmica 02', 'Para duas a quatro xícaras. Usa filtros cônicos número 02.', 11900],
  ['FILTRO-PAPEL-02', 'Filtros de papel 02, 100 un.', 'Papel branqueado com oxigênio, sem gosto residual.', 3490],
];

const db = createPool(DATABASE_URL);
try {
  // Pode rodar varias vezes: nao sobrescreve usuario nem produtos existentes.
  await db.query("INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'ADMIN') ON CONFLICT (email) DO NOTHING", [
    ADMIN_EMAIL.toLowerCase(),
    await hashPassword(ADMIN_PASSWORD),
  ]);
  for (const p of PRODUCTS) {
    await db.query('INSERT INTO products (sku, name, description, price_cents) VALUES ($1, $2, $3, $4) ON CONFLICT (sku) DO NOTHING', p);
  }
  console.log('seed concluido');
} finally {
  await db.end();
}
