import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createRequire } from 'node:module'
import { defineConfig, configDefaults } from 'vite-plus'

const require = createRequire(import.meta.url)
const vueReq = createRequire(require.resolve('vue'))
const testUtilsPkg = require.resolve('@vue/test-utils/package.json')
const root = fileURLToPath(new URL('./', import.meta.url))

export default defineConfig({
  test: {
    projects: [
      {
        extends: './vite.config.ts',
        test: {
          name: 'unit',
          environment: 'jsdom',
          include: ['src/**/*.{test,spec}.{ts,tsx,js,jsx}'],
          exclude: [...configDefaults.exclude, 'e2e/**'],
          root,
          alias: {
            '@vue/test-utils': path.resolve(
              path.dirname(testUtilsPkg),
              'dist/vue-test-utils.esm-bundler.mjs',
            ),
            vue: require.resolve('vue/dist/vue.esm-bundler.js'),
            '@vue/runtime-dom': vueReq
              .resolve('@vue/runtime-dom')
              .replace(/index\.js$/, 'dist/runtime-dom.esm-bundler.js'),
            '@vue/runtime-core': vueReq
              .resolve('@vue/runtime-core')
              .replace(/index\.js$/, 'dist/runtime-core.esm-bundler.js'),
            '@vue/reactivity': vueReq
              .resolve('@vue/reactivity')
              .replace(/index\.js$/, 'dist/reactivity.esm-bundler.js'),
            '@vue/shared': vueReq
              .resolve('@vue/shared')
              .replace(/index\.js$/, 'dist/shared.esm-bundler.js'),
            '@vue/server-renderer': vueReq
              .resolve('@vue/server-renderer')
              .replace(/index\.js$/, 'dist/server-renderer.esm-bundler.js'),
            '@vue/runtime-vapor': vueReq.resolve('@vue/runtime-vapor'),
          },
          server: {
            deps: {
              inline: [/@vue/, /vue/],
            },
          },
        },
      },
      {
        extends: false,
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
      },
    ],
  },
})
