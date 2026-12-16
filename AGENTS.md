# 纸间 Paper Room — Agent 索引

本地优先的个人漫画收藏夹；禁止作为泛化爬虫或公开图床。工具链为 Vite+（命令用 `vp help` 查）。

## 按需读取

- 术语：`GLOSSARY.md`；架构决策：`docs/adr/`
- 后端 / 存储 / Provider / 安全 / 后端测试：`docs/agents/architecture.md`
- 前端 / 阅读器 / 路由 / VueUse / 契约注释：`docs/agents/frontend.md`；新增或重构 Vue 组件 / composable 前优先激活 `vueuse-functions` 技能
- 新 UI 组件或视觉重构：`docs/agents/ui.md` + `DESIGN_NOTES.md`（CSS / UnoCSS 契约见 `uno.config.ts` 与 `docs/adr/0021-css-governance-modern-properties-and-tokens.md`）
- 踩坑记录：`docs/PITFALLS.md`（按编号或关键词查，不必通读）
- 引入新 CSS / JS 特性前：查阅 `docs/CSS_RADAR.md` / `docs/JS_RADAR.md`；架构重构优先激活 `modern-web-guidance` 并反哺雷达
- Chrome 插件（`extension/`）：激活 `chrome-extensions`，严格遵循 MV3 纯异步生命周期与存储规范
- 部署与环境变量：`DEPLOYMENT.md`；E2E：`e2e/README.md`

## 不变量

1. 本地优先：import 先查 `album.json`（命中即 `from_cache=true`，不请求远端）；图片懒下载；不得删除 `backend/data/` 及 `remote.json`（摄取清单为追更与解密自愈基石，下载完成亦永久伴生保留）。
2. JM 图片必须经 `JmImageTool.get_num_by_url()` + `decode_and_save()`，不直接存下载字节。
3. 多章节页码按全书拍平为 1..`page_count`，每页带 `chapter`；阅读器、封面、API 都用全局页号。
4. `views/*.vue` 只做布局与顶层编排（状态与业务逻辑下沉到 `src/composables/`；`<script setup>` 常规建议 ≤150 行、重编排视图硬上限 ≤250 行，禁止用 `// prettier-ignore` 压行凑数）；Composable 返回的 Ref 在 `<script setup>` 顶层解构，只解构实际用到的项；新增模块必须编写完整 JSDoc。
5. 样式：颜色、间距、动效走 `src/styles/tokens.css`；新建/重构表单与布局页可按 `uno.config.ts`（`S1-fluid`：`0..4` 线性、`fluid-5..16` 流体，`w-/h-` 线性放行；仅扫描 `<template>` 静态 `class` 与内联 `:class` 字面量，勿将原子类放进 `<script>` `computed`）使用 UnoCSS，其余存量组件按需渐进迁移，现代 CSS 与复杂交互态留 `<style scoped>`（普通组件无需包 `@layer components`）；严禁默认 Tailwind 色板、魔法值、`!`/`important:`、模板裸写 `i-*` 图标类名、紫色渐变、玻璃拟态堆叠与第三方轮播，由 `uno.config.ts` `blocklist` 与 `src/__tests__/UnoGovernance.spec.ts` 双重守门。
6. **浏览器支持策略（Browser Support）**：目标基线为 **Chromium 148+（桌面端及 Android 10+ Chrome / Edge / WebView 148+、Samsung Internet 31.0+）与 Safari / iOS / iPadOS 27.3+（显式不考虑 Firefox 兼容）**。双引擎已就绪的现代能力（`Temporal`、`Uint8Array.fromBase64()`、`text-decoration-skip-ink: all`、`@supports at-rule()`、`if()`、`@function`、`progress()`、`@container style()`、`corner-shape`、`clip-path: shape()` 等）可直接使用，无需编写 Firefox 专属回退；对 Safari 27.3 仍未支持的 Chrome/Samsung 特性（如 `text-fit`、`row-rule`、`interpolate-size`、`@container anchored`、`border-shape`、`<meta name="text-scale">`；`::scroll-marker` 实践已归档于 `docs/CSS_RADAR.md`）、基线内低版本或运行时缺席特性（如 `popover="hint"` 在 Safari 27.3+ 已完整支持但 Chrome/Android 148–150 及 Samsung 31.0 仍为部分支持、`Math.sumPrecise()` 在 Node.js 尚无原生实现、`Modal.vue` 防 Chrome 148–153 触控穿透 `crbug 425579196`）及桌面端/安全上下文/高版本硬件限定能力（Document PiP、WebMCP、Android 12+ Vulkan WebGPU 与 `shader-f16`）仍须保留特性探测与渐进增强回退。
7. 图标只用 `<AppIcon>` / `<AppButton icon>`（底层由 UnoCSS `presetIcons` + `@iconify-json/ph` 按 `src/components/icons/index.ts` 单源注册表生成纯 CSS 遮罩，ADR 0046），新增图标只登记进注册表，不写 Unicode 伪图标、内联 `<svg>` 或模板裸 `i-*` 类名。
8. View Transitions 只用于跨页面跳转，阅读器内翻页、切话不用；`ready` / `finished` / `updateCallbackDone` 必须 catch；弹窗用 `<Transition>`。
9. 仓库内不写宿主机绝对路径（跨文件引用走相对路径，落盘剥离 `file://` 协议）。
10. 优先用 VueUse 和现有依赖，不造轮子：编写或重构 Vue 组件与 composable 时，优先查阅 `vueuse-functions` 技能并使用 VueUse（如 `useTimeoutFn`、`useEventListener`、`useMediaQuery`、`useDropZone`、`useCountdown`、`tryOnScopeDispose` 等），避免手写裸定时器、DOM 事件监听、媒体查询与手工卸载样板（避坑细则见 `docs/agents/frontend.md` §10）。
11. 命令契约统一走 Vite+：
    - 脚本执行：统一使用 `vpr <script>`（禁止 `pnpm run` / `npm run`）；
    - TS/JS 脚本运行：统一使用 `vpx <file.ts|js|mjs>`（禁止引入 `tsx` / `ts-node`）；文件监听重跑使用 `vpx --watch <file>`（取代 `tsx watch` / `nodemon`）；
    - 本地二进制调用：严格调用本地依赖使用 `vp exec <cmd>`（取代 `pnpm exec`，防误下载）；
    - 即时包/临时包运行：使用 `vpx <pkg>` 或一次性执行 `vp dlx <pkg>`（禁止使用 `npx` / `pnpx`）；
    - 依赖增删：统一使用 `vp add / vp remove / vp install`（底层由 pnpm 守门）；
    - 纯 Node 运行时走 `vp node <file.js>`；外部 node 驱动 TS 走 `node --import vite-plus/register <file.ts>`。
12. 扁平控制流：优先用早返回守卫、查表（`Map` / `Record` 配 `Object.hasOwn`、Python `dict`）或 `switch`/`match`，避免 ≥ 3 分支的同质 `else if`/`elif` 链与 ≥ 4 层深嵌套；对不可信键先做类型/归属校验再查表（JS 用 `Object.hasOwn` / `Map.get`，Python 用 `isinstance(..., str)` 防不可哈希 `TypeError`）；≤ 3 分支的异质条件守卫保持直写，不为消 `if` 强行抽象。

## 交付门禁

- `vp check --deny-warnings` 0 错误；改了 `.vue` 再跑 `vpr type-check`。
- 只跑相关单测：`vp test src/__tests__/<Target>.spec.ts`（全量单测走 `vpr test:unit`，日常不跑全量）。
- 改了 Python：`vpr check:py`（ruff 检查 + 格式校验 + ty 类型检查，0 诊断）+ `vpr test:py`（后端测试只经它运行，它负责把数据目录与 `TMPDIR` 隔离到一次性目录；直接跑测试文件会改动正在使用的书库）；增删依赖用 `uv add <pkg>` / `uv remove --no-sync <pkg>`，随后 `vpr setup:py` 同步，不手改 `uv.lock`；不要裸跑 `uv sync`（精确同步会卸掉 `.venv` 里手动追加的可选推理依赖 onnxruntime / tokenizers）。
- 结构性 UI 变更：按 `docs/agents/ui.md` 请独立子代理评审。
- E2E 只在新增路由、跨页流程重构或用户要求时，最后跑单条：`vp test -c vitest.e2e.config.ts e2e/tests/<file>.spec.ts -t "<用例>"`（全量走 `vpr e2e`）。

## 常用命令

`vpr dev:all`（API + Web）· `vpr api` · `vp dev` · `vp build` · `vpr check:py` · `vpr test:py` · `vpr build:ext` · `vpr imsearch <action>` · `vpr detect:perf` · `vpx modern-web-guidance legacy-scan src --json`
