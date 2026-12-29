import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { Response } from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createHarness, type Harness } from './harness.ts';

interface Operation { responses: Record<string, { $ref?: string }> }
interface Spec { paths: Record<string, Record<string, Operation>> }

const spec = parse(readFileSync(new URL('../../../docs/openapi.yaml', import.meta.url), 'utf8')) as Spec;
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addSchema(spec, 'spec');
const pointer = (s: string) => s.replaceAll('~', '~0').replaceAll('/', '~1');

/** Confere se a resposta real corresponde ao que o documento promete para a rota e o status. */
function conforms(res: Response, method: string, path: string) {
  const response = spec.paths[path]?.[method]?.responses[String(res.status)];
  if (!response) throw new Error(`${method} ${path} respondeu ${res.status}, que nao esta documentado`);
  const base = response.$ref ?? `#/paths/${pointer(path)}/${method}/responses/${res.status}`;
  const validate = ajv.compile({ $ref: `spec${base}/content/application~1json/schema` });
  expect(validate(res.body), `${method} ${path}: ${ajv.errorsText(validate.errors)}`).toBe(true);
  return res;
}

let h: Harness;
beforeAll(async () => void (h = await createHarness()));
beforeEach(() => h.reset());
afterAll(() => h.close());

describe('contrato OpenAPI', () => {
  it('todas as rotas documentadas existem', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of Object.keys(item).filter((m) => m !== 'parameters')) {
        const res = await h.request[method as 'get' | 'post' | 'patch'](`/api/v1${path.replace('{id}', id)}`);
        expect((res.body as { error?: { message: string } }).error?.message, `${method} ${path}`).not.toBe('Recurso não encontrado(a).');
      }
    }
  });

  it('o fluxo do comprador responde como documentado', async () => {
    conforms(await h.request.get('/api/v1/config'), 'get', '/config');
    const product = await h.product();
    conforms(await h.request.get('/api/v1/products'), 'get', '/products');
    conforms(await h.request.get(`/api/v1/products/${product}`), 'get', '/products/{id}');
    conforms(await h.postOrder({}), 'post', '/orders');
    conforms(await h.postOrder({ ...h.body(product), expectedTotalCents: 1 }), 'post', '/orders');
    const created = conforms(await h.postOrder(h.body(product)), 'post', '/orders').body as { order: { id: string }; accessToken: string };
    const o = { id: created.order.id, token: created.accessToken };
    conforms(await h.request.get(`/api/v1/orders/${o.id}`), 'get', '/orders/{id}');

    h.simulator.mode = 'restricted';
    expect(conforms(await h.pay(o), 'post', '/orders/{id}/payments').status).toBe(502);
    h.simulator.mode = 'normal';
    const paid = conforms(await h.pay(o), 'post', '/orders/{id}/payments').body as { reference: string };
    await h.notify(paid.reference, 'SUCCESS').expect(200);
    conforms(await h.webhook('{}', 'v2=00'), 'post', '/webhooks/pagsmile');
    conforms(await h.pay(o), 'post', '/orders/{id}/payments');
    conforms(await h.request.get(`/api/v1/orders/${o.id}`).set('x-order-token', o.token), 'get', '/orders/{id}');

    const other = await h.order();
    h.simulator.mode = 'timeout_before_create';
    expect(conforms(await h.pay(other), 'post', '/orders/{id}/payments').status).toBe(202);
  });

  it('o painel responde como documentado', async () => {
    const o = await h.order();
    conforms(await h.request.get('/api/v1/admin/orders'), 'get', '/admin/orders');
    const cookie = await h.login();
    conforms(await h.request.get('/api/v1/auth/me').set('cookie', cookie), 'get', '/auth/me');
    conforms(await h.request.get('/api/v1/admin/orders?attention=false').set('cookie', cookie), 'get', '/admin/orders');
    conforms(await h.request.get(`/api/v1/admin/orders/${o.id}`).set('cookie', cookie), 'get', '/admin/orders/{id}');
    const cancel = () => h.request.post(`/api/v1/admin/orders/${o.id}/cancel`).set('cookie', cookie).send({ reason: 'teste' });
    conforms(await cancel(), 'post', '/admin/orders/{id}/cancel');
    conforms(await h.request.get('/api/v1/admin/products').set('cookie', cookie), 'get', '/admin/products');
    const body = { sku: 'NOVO-01', name: 'Novo', priceCents: 1000 };
    const create = () => h.request.post('/api/v1/admin/products').set('cookie', cookie).send(body);
    const p = conforms(await create(), 'post', '/admin/products').body as { id: string };
    expect(conforms(await create(), 'post', '/admin/products').status).toBe(409);
    conforms(await h.request.patch(`/api/v1/admin/products/${p.id}`).set('cookie', cookie).send({ active: false }), 'patch', '/admin/products/{id}');
  });
});
