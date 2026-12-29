import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { isValidDocument } from '../src/modules/payments/document.ts';
import { centsToDecimal, decimalToCents } from '../src/shared/money.ts';

describe('dinheiro', () => {
  it.each([[1, '0.01'], [10, '0.10'], [1201, '12.01'], [5_000_000, '50000.00']])('%i centavos vira %s', (cents, text) => {
    expect(centsToDecimal(cents)).toBe(text);
    expect(decimalToCents(text)).toBe(cents);
  });
  it('aceita as variacoes do provedor e recusa o resto', () => {
    expect(decimalToCents('20')).toBe(2000);
    expect(decimalToCents('12.1')).toBe(1210);
    for (const bad of ['', '-1.00', '1.001', '1,00', '1e3', 'NaN']) expect(decimalToCents(bad)).toBeNull();
  });
});

describe('CPF e CNPJ', () => {
  it('confere os digitos verificadores', () => {
    expect(isValidDocument('11032341882')).toBe(true);
    expect(isValidDocument('11222333000181')).toBe(true);
    for (const bad of ['11032341881', '11111111111', '11222333000180', '123']) expect(isValidDocument(bad)).toBe(false);
  });
});

describe('configuracao', () => {
  const env = {
    DATABASE_URL: 'postgres://x', ORDER_TOKEN_SECRET: 'x'.repeat(32), PAGSMILE_BASE_URL: 'https://gateway-test.pagsmile.com',
    PAGSMILE_APP_ID: 'a', PAGSMILE_SECURITY_KEY: 'segredo-muito-secreto', PAGSMILE_NOTIFY_URL: 'https://loja.test/w',
  };
  it('recusa o endereco de producao do provedor', () => {
    expect(() => loadConfig(env)).not.toThrow();
    expect(() => loadConfig({ ...env, PAGSMILE_BASE_URL: 'https://gateway.pagsmile.com' })).toThrow(/PAGSMILE_BASE_URL/);
  });
  it('nao revela valores na mensagem de erro', () => {
    try {
      loadConfig({ ...env, ORDER_TOKEN_SECRET: 'curto-demais' });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).toContain('ORDER_TOKEN_SECRET');
      expect(String(err)).not.toContain('curto-demais');
    }
  });
});
