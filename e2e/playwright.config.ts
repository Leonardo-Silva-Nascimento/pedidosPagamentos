import { defineConfig, devices } from '@playwright/test';

// O modo do simulador e global, entao os testes rodam um de cada vez.
export default defineConfig({
  testDir: '.',
  workers: 1,
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3100', trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
});
