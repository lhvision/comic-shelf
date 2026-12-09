import { fileURLToPath, URL } from 'node:url'

import { defineConfig, lazyPlugins } from 'vite-plus'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import vueDevTools from 'vite-plugin-vue-devtools'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { VitePWA } from 'vite-plugin-pwa'

import { illustrationsPlugin } from './plugins/illustrations'

// https://vite.dev/config/
export default defineConfig({
  staged: {
    '*': 'vp check --fix',
    '*.py': ['uv run ruff check --fix', 'uv run ruff format'],
  },
  fmt: {
    semi: false,
    singleQuote: true,
  },
  lint: {
    plugins: ['eslint', 'typescript', 'unicorn', 'oxc', 'vue', 'vitest'],
    categories: {
      correctness: 'error',
    },
    env: {
      browser: true,
      builtin: true,
    },
    ignorePatterns: ['**/dist/**', '**/dist-ssr/**', '**/coverage/**'],
    rules: {
      'no-array-constructor': 'error',
      'no-unused-vars': 'error',
      'typescript/ban-ts-comment': 'error',
      'typescript/no-empty-object-type': 'error',
      'typescript/no-explicit-any': 'error',
      'typescript/no-namespace': 'error',
      'typescript/no-require-imports': 'error',
      'typescript/no-unnecessary-type-constraint': 'error',
      'typescript/no-unsafe-function-type': 'error',
      'vite-plus/prefer-vite-plus-imports': 'error',
    },
    overrides: [
      {
        files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts', '**/*.vue'],
        rules: {
          'constructor-super': 'off',
          'getter-return': 'off',
          'no-class-assign': 'off',
          'no-const-assign': 'off',
          'no-dupe-class-members': 'off',
          'no-dupe-keys': 'off',
          'no-func-assign': 'off',
          'no-import-assign': 'off',
          'no-new-native-nonconstructor': 'off',
          'no-obj-calls': 'off',
          'no-redeclare': 'off',
          'no-setter-return': 'off',
          'no-this-before-super': 'off',
          'no-undef': 'off',
          'no-unreachable': 'off',
          'no-unsafe-negation': 'off',
          'no-var': 'error',
          'no-with': 'off',
          'prefer-const': 'error',
          'prefer-rest-params': 'error',
          'prefer-spread': 'error',
        },
      },
      {
        files: ['**/*.vue'],
        rules: {
          // Vue 模板 ref 等语法由 vue-tsc (vpr type-check) 的 noUnusedLocals 严格验证，规避 oxlint 对 SFC 模板 ref 的误报
          'no-unused-vars': 'off',
        },
      },
      {
        files: ['src/**/__tests__/*'],
        rules: {
          'vitest/expect-expect': 'error',
          'vitest/no-commented-out-tests': 'error',
          'vitest/no-conditional-expect': 'error',
          'vitest/no-disabled-tests': 'warn',
          'vitest/no-focused-tests': 'error',
          'vitest/no-identical-title': 'error',
          'vitest/no-import-node-test': 'error',
          'vitest/no-interpolation-in-snapshots': 'error',
          'vitest/no-mocks-import': 'error',
          'vitest/no-standalone-expect': 'error',
          'vitest/no-unneeded-async-expect-function': 'error',
          'vitest/prefer-called-exactly-once-with': 'error',
          'vitest/require-local-test-context-for-concurrent-snapshots': 'error',
          'vitest/valid-describe-callback': 'error',
          'vitest/valid-expect': 'error',
          'vitest/valid-expect-in-promise': 'error',
          'vitest/valid-title': 'error',
        },
      },
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    jsPlugins: [
      {
        name: 'vite-plus',
        specifier: 'vite-plus/oxlint-plugin',
      },
    ],
  },
  plugins: lazyPlugins(() => [
    vue({
      template: {
        compilerOptions: {
          // img-auto-parallax 为自定义 Web Component；
          // search 为 HTML Living Standard 原生语义地标（Baseline 2023），Vue 3.6 @vue/shared HTML_TAGS 尚未收录，
          // 显式排除组件解析以避免被误编译为组件或与同名 <script setup> 变量冲突
          isCustomElement: (tag) => tag === 'img-auto-parallax' || tag === 'search',
        },
      },
    }),
    UnoCSS(),
    vueDevTools(),
    { ...basicSsl(), apply: 'serve' as const },
    illustrationsPlugin(),
    VitePWA({
      registerType: 'prompt',
      includeManifestIcons: false,
      manifest: {
        name: '纸间 · Paper Room',
        short_name: '纸间',
        description: '本地优先的个人漫画收藏夹与典藏阅览室',
        lang: 'zh-CN',
        theme_color: '#f3ede3',
        background_color: '#f3ede3',
        display: 'standalone',
        orientation: 'any',
        id: '/',
        categories: ['books', 'entertainment'],
        scope: '/',
        start_url: '/',
        shortcuts: [
          {
            name: '书架首页',
            short_name: '书架',
            description: '前往个人漫画收藏书架',
            url: '/',
            icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: '发现藏书',
            short_name: '发现',
            description: '探索全网藏书与收录',
            url: '/discovery',
            icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff,woff2}'],
        globIgnores: [
          '**/loading-*',
          '**/*.onnx',
          '**/*.wasm',
          '**/parallax-runtime*',
          '**/tileSr*',
          '**/ort-webgpu-worker*',
          // 仅排除 4 个按需异步加载的 WebMCP 工具 Schema，保留离线路由静态引用的 useLazyWebMCP 壳子
          '**/useShelfWebMCP*',
          '**/useReaderWebMCP*',
          '**/useComicDetailWebMCP*',
          '**/useDiscoveryWebMCP*',
          '**/CreateComicView*',
          '**/DiscoveryView*',
          '**/GuestModal*',
          '**/EditMetadataModal*',
          '**/AppendPagesModal*',
          '**/ReplacePagesModal*',
          '**/ChapterGroupsModal*',
          '**/DirectPassModal*',
          '**/CoverParallaxModal*',
          '**/useFileStaging*',
          '**/CoverIndicesPicker*',
          '**/useUploadQueue*',
          '**/ImportPanel*',
          '**/DialogueSearchPopover*',
          '**/pwa-512x512.png',
          '**/apple-touch-icon.png',
          '**/brand-icons/*',
        ],
        navigateFallbackDenylist: [/^\/api/],
        clientsClaim: true,
        skipWaiting: false,
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: ({ url }) =>
              /^\/api\/library\/[^/]+\/[^/]+\/(?:covers\/\d+\/file(?:\.[a-z0-9]+)?|chapters\/[^/]+\/cover(?:\.[a-z0-9]+)?)$/i.test(
                url.pathname,
              ),
            handler: 'CacheFirst',
            options: {
              cacheName: 'manga-images-covers-cache',
              expiration: {
                maxEntries: 1000,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [200],
              },
              plugins: [
                {
                  // 注：notifySessionReset() / logout() 会清除 manga-images-covers-cache，
                  // 确保带有 private 缓存头的藏书封面绝不跨会话或跨身份留存。
                  cacheWillUpdate: async ({ response }: { response: Response }) => {
                    const cc = (response.headers.get('cache-control') || '').toLowerCase()
                    const isHidden = response.headers.get('x-paper-room-hidden') === '1'
                    const isDirect = response.headers.get('x-paper-room-direct') === '1'
                    return isHidden || isDirect || cc.includes('no-store') ? null : response
                  },
                },
              ],
            },
          },
          {
            urlPattern: ({ url }) =>
              url.pathname.match(/\/loading-[^/]+\.(avif|webp|png|jpg|jpeg)$/i),
            handler: 'CacheFirst',
            options: {
              cacheName: 'illustration-pool-cache',
              expiration: {
                maxEntries: 30,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/brand-icons/') && /\.(webp|png|avif)$/i.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'brand-icons-cache',
              expiration: {
                maxEntries: 16,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
              plugins: [
                {
                  // 离线首访随机命中未缓存的看板头像时，回退至已预缓存的 /brand-icon.webp
                  handlerDidError: async () =>
                    caches.match('/brand-icon.webp', { ignoreSearch: true, ignoreVary: true }),
                },
              ],
            },
          },
        ],
      },
    }),
  ]),
  worker: {
    format: 'es',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'ort-webgpu-worker',
              includeDependenciesRecursively: false,
              test: (id: string) =>
                /[\\/]node_modules[\\/]onnxruntime-web[\\/]/.test(id) && !/\.wasm(?:$|\?)/.test(id),
            },
          ],
        },
      },
    },
  },
  css: {
    lightningcss: {
      // lightningcss 1.33 尚未合入 @container anchored(...) 解析（#1176），开启容错以原样保留现代锚点容器查询
      errorRecovery: true,
    },
  },
  build: {
    // 对齐 AGENTS.md 不变量 6；Vite 8 中 build.cssTarget 默认继承 build.target（同时驱动 OXC/Rolldown 与 LightningCSS）
    target: ['chrome139', 'edge139', 'safari27.3', 'ios27.3'],
    modulePreload: {
      polyfill: false,
    },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vue-core',
              priority: 20,
              includeDependenciesRecursively: false,
              test: /[\\/]node_modules[\\/](?:@vue[\\/]|vue[\\/]|vue-router[\\/]|pinia[\\/]|@vueuse[\\/])/,
            },
            {
              name: 'parallax-runtime',
              priority: 10,
              includeDependenciesRecursively: false,
              test: /[\\/]node_modules[\\/](?:img-auto-parallax|vgpu|@vgpu[\\/][^\\/]+|onnxruntime-web)[\\/]/,
            },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
})
