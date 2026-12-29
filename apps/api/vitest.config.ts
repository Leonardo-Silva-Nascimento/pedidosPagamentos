import { defineConfig } from 'vitest/config';

// Os arquivos compartilham um banco, entao rodam em sequencia.
export default defineConfig({ test: { fileParallelism: false, testTimeout: 15_000, hookTimeout: 30_000 } });
