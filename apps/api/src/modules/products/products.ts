import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../shared/db.ts';
import { conflict, notFound } from '../../shared/errors.ts';
import { idParam, pageQuery, parse, toPage } from '../../shared/http.ts';
import type { AuthService } from '../auth/auth.service.ts';
import { requireRole } from '../auth/auth.http.ts';

interface ProductRow {
  id: string;
  seq: number;
  sku: string;
  name: string;
  description: string;
  price_cents: number;
  active: boolean;
}

const fields = {
  sku: z.string().trim().regex(/^[A-Z0-9-]{3,40}$/, 'use letras maiúsculas, números e hífen (3 a 40)'),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000),
  priceCents: z.number().int().min(10).max(5_000_000),
  active: z.boolean(),
};
const createBody = z.strictObject({ ...fields, description: fields.description.default(''), active: fields.active.default(true) });
const updateBody = z
  .strictObject(fields)
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'informe ao menos um campo');

const toView = (r: ProductRow) => ({
  id: r.id,
  sku: r.sku,
  name: r.name,
  description: r.description,
  priceCents: r.price_cents,
  active: r.active,
});

const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === '23505';
const skuTaken = () => conflict('SKU_TAKEN', 'Já existe um produto com este SKU.');

// CRUD sem regra de negocio relevante: rota e SQL ficam juntos de proposito.
export function productRouters(db: Db, auth: AuthService) {
  const list = async (query: unknown, onlyActive: boolean) => {
    const { limit, cursor } = parse(pageQuery, query);
    const { rows } = await db.query<ProductRow>(
      `SELECT * FROM products WHERE ${onlyActive ? 'active' : 'true'} AND ($1::bigint IS NULL OR seq < $1)
       ORDER BY seq DESC LIMIT $2`,
      [cursor ?? null, limit + 1],
    );
    return toPage(rows, limit, (r) => r.seq, toView);
  };

  const pub = Router();
  pub.get('/', async (req, res) => void res.json(await list(req.query, true)));
  pub.get('/:id', async (req, res) => {
    const { id } = parse(idParam, req.params);
    const { rows } = await db.query<ProductRow>('SELECT * FROM products WHERE id = $1 AND active', [id]);
    if (!rows[0]) throw notFound('Produto');
    res.json(toView(rows[0]));
  });

  const admin = Router();
  admin.get('/', requireRole(auth, 'ADMIN', 'VIEWER'), async (req, res) => void res.json(await list(req.query, false)));
  admin.post('/', requireRole(auth, 'ADMIN'), async (req, res) => {
    const b = parse(createBody, req.body);
    try {
      const { rows } = await db.query<ProductRow>(
        'INSERT INTO products (sku, name, description, price_cents, active) VALUES ($1, $2, $3, $4, $5) RETURNING *',
        [b.sku, b.name, b.description, b.priceCents, b.active],
      );
      res.status(201).json(toView(rows[0]!));
    } catch (err) {
      throw isUniqueViolation(err) ? skuTaken() : err;
    }
  });
  admin.patch('/:id', requireRole(auth, 'ADMIN'), async (req, res) => {
    const { id } = parse(idParam, req.params);
    const b = parse(updateBody, req.body);
    try {
      const { rows } = await db.query<ProductRow>(
        `UPDATE products SET sku = COALESCE($2, sku), name = COALESCE($3, name), description = COALESCE($4, description),
           price_cents = COALESCE($5, price_cents), active = COALESCE($6, active), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, b.sku ?? null, b.name ?? null, b.description ?? null, b.priceCents ?? null, b.active ?? null],
      );
      if (!rows[0]) throw notFound('Produto');
      res.json(toView(rows[0]));
    } catch (err) {
      throw isUniqueViolation(err) ? skuTaken() : err;
    }
  });
  return { pub, admin };
}
