# E2E 测试

用例在 `e2e/tests/`，由独立 Vitest 配置（`vitest.e2e.config.ts`）管理（与默认单测配置 `vitest.config.ts` 隔离），通过 `e2e/tests/fixture.ts` 复用 `vite-plus/test` 执行器与 `playwright/test` 浏览器驱动与自动重试断言（`expect`）。

## 什么时候跑

- 不跑：纯样式或 CSS 微调、TS 类型修复、单组件逻辑修复、纯后端逻辑与文档改动。
- 跑单条：新增页面路由、核心跨页流程重构、新增全流程交互，或用户明确要求时，在功能全部写完后的最后阶段跑对应的一条：
  `vp test -c vitest.e2e.config.ts e2e/tests/<file>.spec.ts -t "用例名"`
- 编码过程中不要边改边跑：E2E 启动浏览器与真实页面较慢，收尾验证即可。

## 运行机制与环境变量

- **开发服务器自动托管**（`e2e/global-setup.ts`）：若 `E2E_BASE_URL` 指向的服务已在运行（默认 `https://localhost:5173`），直接复用且测试结束不关闭；否则自动拉起 `vp dev` 并在结束后整组回收。
- 若依赖升级后报错找不到对应 Playwright Chromium revision，可执行 `vp exec playwright install chromium` 同步本地测试浏览器缓存。
- 涉及真实书库接口的回归用例需先确保后端已启动（`vpr api` 或 `vpr dev:all`）。
- 依赖开发书库真实作品或索引的用例（`comic-1211472-regression`、`reader-sibling-bubbles`、`reader-filmstrip`、`large-comic-reader-perf`）默认跳过，需显式设置 `E2E_LIVE_LIBRARY=1` 运行；这些用例会拦截阅读进度写入或快照还原阅读进度，避免污染开发书库状态。
- 常用环境变量：
  - `E2E_BASE_URL`：目标前端地址（默认 `https://localhost:5173`）
  - `E2E_LIVE_LIBRARY=1`：允许运行依赖本地开发书库真实数据的用例（默认跳过）
  - `E2E_HEADED=1`：弹出有头 Chromium 窗口便于目视调试（默认无头运行）
  - `E2E_CDP_URL`：通过 CDP 直连已启动的调试浏览器（如 `http://127.0.0.1:9222`）

## 写用例

- 从 `./fixture` 导入 `{ test, expect }`；用 `gotoRoute('/path')` 直达目标页，避免从首页一路点击进入。
- 优先使用 Playwright Web-First 自动重试断言（`await expect(locator).toBeVisible()`、`expect.poll()` 等），避免手写硬等待。

## 常用命令

- `vp test -c vitest.e2e.config.ts e2e/tests/<file>.spec.ts -t "用例名"`：跑单条用例
- `vp test -c vitest.e2e.config.ts e2e/tests/<file>.spec.ts`：跑单个 spec 文件
- `vpr e2e`：运行全部 E2E 用例（`vp test -c vitest.e2e.config.ts`）
- `vpr e2e:ui`：打开 Vitest UI 交互式运行与排查 E2E 用例
