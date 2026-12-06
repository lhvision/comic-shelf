import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite-plus'

const root = fileURLToPath(new URL('./', import.meta.url))

export default defineConfig({
  test: {
    name: 'e2e',
    environment: 'node',
    root,
    include: ['e2e/tests/**/*.spec.ts'],
    globalSetup: ['./e2e/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
    maxWorkers: 1,
  },
})
