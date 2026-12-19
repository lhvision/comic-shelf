# ADR 0047 — 路由鉴权就绪门禁与 View Transition 导航提交令牌

- **日期**：2026-12-20
- **状态**：Accepted

## 决策

### 1. 鉴权就绪门禁由路由守卫幂等拉起

- `useAuth` 保留模块级共享的 `authReady` Promise（内部复用 `checkStatus()` 进行中的请求），并暴露幂等的 `ensureAuthReady()`；测试通过 `resetAuthReadyState()` 复位模块级状态。
- `router.beforeEach` 首先 `await useAuth().ensureAuthReady()`，确保冷启动带 token、旧身份或单本沙箱直达时，路由判定基于已落定的真实鉴权状态，而非 `App.vue` 的挂载时序。
- `App.vue` 在 `onMounted` 中复用同一个 `ensureAuthReady()`，不重复探测。
- 畸形 `direct:` 身份执行 `await logout()`（吞掉网络失败，`logout` 的 `finally` 仍会复位本地身份）；若目标已是 `/` 则直接放行，避免相同地址无限重定向循环。

### 2. 每次导航尝试使用唯一令牌约束 View Transition 提交

- 模块级 `navigationToken` 在每次 `beforeEach`、`onError` 时递增；`beforeResolve` 捕获当次 `token`。
- `pendingNavigationCommit` 由裸 resolver 改为对象 `{ resolve, timer }`，`flushPendingNavigationCommit()` 同时清理 timer 并 resolve；新的过渡覆盖旧提交前先释放上一次挂起的提交等待（防止并发点击卡死或旧定时器误触发）。
- `performUpdate` 校验 `token === navigationToken`；导航已被新一次更新取代时立即 `safeResolve()` 并退出，不再写入 `hasPreScrolled` 或污染新导航的提交槽。
- `router.afterEach(to, _from, failure)` 遇到 `failure` 直接返回：取消、重复或中止的导航同样会触发 `afterEach`，不得覆盖新导航的 `document.title`、提前放行提交等待或重置共享封面清理状态。

## Considered Options

- **在 `main.ts` 安装 router 前 `await checkStatus()`**：逻辑更直白，但会阻塞首屏渲染与路由安装；且未覆盖运行期身份恢复场景。
- **继续只依赖 `App.vue` 的 `onMounted` 探活**：守卫可能早于探活完成执行，冷启动直达单本沙箱或旧身份时存在越权/误跳窗口，测试也难以稳定复现。
- **维持模块级单槽提交等待、不加导航令牌**：快速连续导航时旧 `startViewTransition` 的迟到回调可能释放新导航的提交槽、写入过期的 `hasPreScrolled`，造成滚动位置错乱或 200ms 卡顿。
- **在 `afterEach` 中不区分失败导航**：被取消或重复的导航会篡改当前页面标题并提前放行 View Transition，导致快照截到半成品 DOM。

## Consequences

- 冷启动首屏导航会等待鉴权状态落定（免密模式为同源 `/api/auth/status` 快路径）；换来单本沙箱、恢复门禁与权限视图的一致性。
- View Transition 的并发、失败、超时与迟到回调路径具备确定性清理；新增并发/失败导航回归用例见 `src/__tests__/routerGuard.spec.ts` 与 `src/__tests__/routerViewTransition.spec.ts`。
- 测试必须在用例间复位鉴权状态与 Pinia 作用域，由 `src/__tests__/setup.ts` 与 `src/__tests__/testUtils.ts`（`createTestPinia()` / `trackTestPinia()` / `cleanupTestPinias()`）统一托管。
