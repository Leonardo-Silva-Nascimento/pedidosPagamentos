import { expect, test, type Page } from '@playwright/test';

const SIMULATOR = process.env.E2E_SIMULATOR_URL ?? 'http://localhost:4110';
const CPF = '110.323.418-82'; // ficticio, da documentacao do provedor

const post = (path: string, form: Record<string, string>) => fetch(SIMULATOR + path, { method: 'POST', body: new URLSearchParams(form) });
const simulate = (mode: string, webhooks = true) => post('/simulador/modo', { mode, ...(webhooks && { webhooks: 'on' }) });
const settle = (id: string, status = 'SUCCESS') => post('/simulador/liquidar', { id, status });

async function newOrder(page: Page): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: /^Adicionar/ }).first().click();
  await page.getByRole('link', { name: 'Finalizar pedido' }).click();
  await page.getByLabel('Nome completo').fill('Ana Teste');
  await page.getByLabel('E-mail').fill('ana@example.com');
  await page.getByRole('button', { name: 'Continuar para o pagamento' }).click();
  return (await page.getByRole('heading', { name: /^Pedido \d+/ }).innerText()).replace(/\D/g, '');
}
async function requestPix(page: Page) {
  await page.getByLabel('CPF ou CNPJ').fill(CPF);
  await page.getByRole('button', { name: 'Gerar Pix' }).click();
}
const reference = async (page: Page) => (await page.getByLabel('Código Pix').inputValue()).split('-').pop()!;
const status = (page: Page, text: string) => expect(page.getByRole('banner').or(page.locator('main header')).getByText(text, { exact: true })).toBeVisible({ timeout: 40_000 });

async function openAsAdmin(page: Page, order: string) {
  await page.goto('/admin');
  await page.getByLabel('E-mail').fill(process.env.E2E_ADMIN_EMAIL ?? 'admin@example.com');
  await page.getByLabel('Senha').fill(process.env.E2E_ADMIN_PASSWORD ?? 'apenas-para-testes');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByRole('link', { name: order, exact: true }).click();
}

test.beforeEach(() => simulate('normal'));
test.afterAll(() => simulate('normal'));

test('compra confirmada por webhook, sem recarregar a pagina', async ({ page }) => {
  await newOrder(page);
  await requestPix(page);
  await settle(await reference(page));
  await status(page, 'Pago');
});

test('sem webhook, o worker confirma por consulta', async ({ page }) => {
  await simulate('normal', false);
  await newOrder(page);
  await requestPix(page);
  await settle(await reference(page));
  await status(page, 'Pago');
});

test('timeout do provedor: novo Pix e pagamento em dobro sinalizado', async ({ page }) => {
  await simulate('timeout_after_create');
  const order = await newOrder(page);
  await requestPix(page);
  await expect(page.getByText('Estamos confirmando sua cobrança')).toBeVisible();
  await expect(page.getByText('Não conseguimos recuperar o código anterior')).toBeVisible({ timeout: 40_000 });

  await simulate('normal');
  await requestPix(page);
  await settle(await reference(page));
  await status(page, 'Pago');

  await openAsAdmin(page, order);
  const lost = page.getByRole('listitem').filter({ hasText: 'Substituída' });
  await settle((await lost.getByRole('code').first().innerText()).trim());
  await page.reload();
  await expect(page.getByText('Estornar no painel do provedor')).toHaveCount(1);
  await status(page, 'Pago');

  // Admin resolve a cobrança sinalizada pela própria interface.
  page.once('dialog', (d) => void d.accept('Estorno emitido no painel do provedor'));
  await page.getByRole('button', { name: 'Marcar como resolvido' }).click();
  await expect(page.getByText('Estornar no painel do provedor')).toHaveCount(0);
});

test('pedido cancelado no painel aparece cancelado para o comprador', async ({ page }) => {
  const order = await newOrder(page);
  const url = page.url();
  await openAsAdmin(page, order);
  await page.getByLabel('Motivo').fill('Teste de cancelamento');
  await page.getByRole('button', { name: 'Cancelar pedido' }).click();
  await status(page, 'Cancelado');
  await page.goto(url);
  await status(page, 'Cancelado');
  await expect(page.getByRole('button', { name: 'Gerar Pix' })).toHaveCount(0);
});

test('o painel exige login', async ({ page }) => {
  await page.goto('/admin/produtos');
  await expect(page.getByRole('heading', { name: 'Entrar na administração' })).toBeVisible();
});
