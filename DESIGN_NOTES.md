# 纸间 · Paper Room 设计系统规范与架构基准（Living Design System）

> **文档性质**：纸间视觉与交互设计系统单一真相源（Evergreen SSOT）。UI 评审与交付流程见 [`docs/agents/ui.md`](docs/agents/ui.md)，现代 CSS/JS 特性兼容细节见 [`docs/CSS_RADAR.md`](docs/CSS_RADAR.md) / [`docs/JS_RADAR.md`](docs/JS_RADAR.md)。

## 目录（Index）

1. [设计哲学与反 Slop 红线](#1-设计哲学与反-slop-红线)
2. [设计系统 Token 契约](#2-设计系统-token-契约)
   - [2.1 色彩体系](#21-色彩体系) · [2.2 间距、控件尺寸与字阶体系](#22-间距控件尺寸与字阶体系) · [2.3 动效、触控与无障碍底线](#23-动效触控与无障碍底线) · [2.4 响应式三轴模型与统一断点](#24-响应式三轴模型与统一断点) · [2.5 Z-Index 标尺与层叠上下文](#25-z-index-标尺与层叠上下文) · [2.6 现代 CSS 架构与浏览器基线](#26-现代-css-架构与浏览器基线)
3. [核心组件与页面视觉契约](#3-核心组件与页面视觉契约)
   - [3.1 弹窗、门禁与浮层分层](#31-弹窗门禁与浮层分层) · [3.2 矢量图标单源契约](#32-矢量图标单源契约) · [3.3 书架、卡片与封面预算](#33-书架卡片与封面预算) · [3.4 进度条（AppProgressBar）](#34-进度条appprogressbar) · [3.5 多行截断与气泡（AppTextClamp & AppTooltip）](#35-多行截断与气泡apptextclamp--apptooltip) · [3.6 通用微件胶囊（AppChip）](#36-通用微件胶囊appchip) · [3.7 统一按钮体系（AppButton）](#37-统一按钮体系appbutton) · [3.8 复用分子组件与阅读器视觉边界](#38-复用分子组件与阅读器视觉边界)
4. [核心设计红线与外部锚点](#4-核心设计红线与外部锚点)
   - [§12 破坏性操作双重防护定律](#sec-12) · [§13 Composable 顶层解构与视图轻量化定律](#sec-13) · [§55 画卷折叠架、归档专匣与零重排浮层定律](#sec-55) · [§62 阅读器台词气泡呼吸高亮与直达定位契约](#sec-62) · [§64 前台台词检索浮层与快捷指令交互契约](#sec-64)

---

## 1. 设计哲学与反 Slop 红线

### 1.1 品牌定位与阅览室隐喻

- **定位**：本地优先的个人私有漫画收藏夹（Personal Quiet Archive）；Product 模式，界面隐身退后，让位于画卷、封面与目录质感。
- **视觉隐喻**：**私人阅览室（Reading Room）+ 图书馆卡片目录（Card Catalog）+ 旧书脊与朱砂印（Vermilion Ink）**。基调：Quiet, Tactile, Archival, Unobtrusive。

### 1.2 显式禁止清单（Anti-Slop Redlines）

- ❌ **严禁紫色渐变 / 霓虹极光**：杜绝紫蓝渐变背景与发光描边。
- ❌ **严禁玻璃拟态堆叠**：严禁在长列表卡片或大面积位移角标上使用 `backdrop-filter: blur(...)`；仅允许顶栏、弹窗遮罩与阅读器悬浮控制台采用克制的单层磨砂。
- ❌ **严禁 Unicode 伪字符、散落内联 SVG 与模板裸写 `i-*`**：禁用 `'✕'`, `'✓'`, `'×'`, `'⋯'`, `'←'`, `'→'`、手写 `<svg>` 或在模板直写 `i-*`，全站图标统一登记于 `src/components/icons/index.ts` 并经 `<AppIcon>` / `<AppButton icon>` 消费（ADR 0046）。
- ❌ **严禁无节制巨型圆角与装饰性英文 Eyebrow**：圆角收敛至 `--radius-1..4` / `--radius-pill`，不堆砌无意义英文眉标。
- ❌ **严禁第三方轮播库**：封面轮播统一采用原生 CSS `scroll-snap` + `scrollend`。

---

## 2. 设计系统 Token 契约

所有视觉参数必须收敛至 [`src/styles/tokens.css`](src/styles/tokens.css)，组件层禁止硬编码非 Token 魔法值。

### 2.1 色彩体系

- **纸张底色（Paper）**：`--paper-0`（暖纸主底 `oklch(0.965 0.014 88)` / 暗色暖炭底）、`--paper-1`（次级暖纸卡片面 `oklch(0.925 0.018 86)`）、`--paper-2`（深层纸背与凹槽垫底 `oklch(0.883 0.026 85)`），全系以原生 `oklch()` 与 `--mix()` 声明并随暗色模式自适应（仅 `--accent-contrast: #fff8f2` 保留单处 Hex 字色）。
- **墨色层级（Ink）**：`--ink-0`（主标题浓墨）、`--ink-1`（正文墨色）、`--ink-2`（次要信息与元数据淡墨）。
- **品牌点缀与角标（Accent & Stamp）**：`--accent`（朱砂 `oklch(0.59 0.17 38)`）、`--accent-soft`（印泥淡底）、`--accent-strong`（深朱砂激活态）、`--accent-contrast`（`#fff8f2`，实底按钮与角标反衬字色，暗色模式严禁用 `--paper-0` 替代）、`--stamp-accent-bg`（封面角标统一底色，亮色 92% / 暗色 68% 压暗朱砂）。
- **状态与线条（Status & Line）**：`--success`（松石绿）、`--warning`（赭石黄）、`--amber`（琥珀）、`--danger` / `--danger-soft`（朱红警示）、`--line` / `--line-strong`（纸质装订压痕线）。
- **阅览室暗室（Reader Dark Room，不随系统明暗漂移）**：`--reader-bg`、`--reader-page-bg`、`--reader-ink`、`--reader-muted`、`--reader-accent`、`--reader-warning`、`--reader-line` / `--reader-line-strong` / `--reader-line-soft`、`--reader-surface` / `--reader-surface-strong` / `--reader-surface-hover`、`--reader-scrim*`、`--reader-backdrop`。

### 2.2 间距、控件尺寸与字阶体系

- **4pt 网格与圆角**：间距严格采用 `--space-0-5` (2px) 至 `--space-16`；徽标内边距用 `--space-badge-y` / `--space-badge-x`；圆角用 `--radius-1..4` 与 `--radius-pill: 9999px`。
- **控件高度阶梯**：`--control-xs` (32px) / `--control-sm` (36px) / `--control-md` (44px) / `--control-lg` (52px)。
- **字体分工**：`--font-display`（衬线体，标题与典藏名）、`--font-body`（无衬线体，正文与中文状态提示，数字统一 `font-variant-numeric: tabular-nums`）、`--font-mono`（仅用于车号、ID、路径与页码统计）。
- **字阶底线与长文本收缩边界**：正文字阶底线为 `--text-xs` (12px)；角标徽章采用 `--text-caption` (11px) 配合 `font-size-adjust`，**严禁 `transform: scale()` 缩放文字**。单行自适应收缩（`text-fit: shrink`）仅限阅读器 HUD 与紧凑顶栏且必须具备 `min-width: 0; overflow: hidden; text-overflow: ellipsis;` 基线兜底，**严禁侵入书架卡片网格**（卡片标题坚守固定字阶 + `<AppTextClamp :lines="2">`）。

### 2.3 动效、触控与无障碍底线

- **时长与缓动**：仅限 `--duration-1` (140ms) / `--duration-2` (260ms) / `--duration-3` (420ms)，缓动用 `--ease-out` / `--ease-spring` / `--ease-progress`。
- **减动效降级**：禁止全局 `*, *::before, *::after { animation-duration: 0.01ms !important; }`；在 View Transitions、骨架屏与位移动效上精准降级并保留色彩反馈。JS 侧复用 `@/utils/is` 的 `prefersReducedMotion()`。
- **输入能力解耦**：触控热区由 `@media (pointer: coarse)` 驱动 `--target-size: 44px`（非触控 `24px`），借助 `.touch-target` 伪元素保证 ≥44×44px；悬停样式严格收束于 `@media (hover: hover)`；JS 侧触屏探测走全局共享 `useTouchDevice()`（单一 `matchMedia`）。

### 2.4 响应式三轴模型与统一断点

废除按 UA 猜测设备类型，按三条正交轴适配：

1. **空间轴（Space）**：组件自适应优先 `@container (inline-size)`（`ComicCard` / `MetadataPanel` / `ChapterCard` / `DirectPassModal`）；页面级断点收口为：**超大屏 `>= 1800px`**（容器扩至 1440px、书架 5 列；阅读器连续流独立锁 `--content-width: 1200px`）、**桌面 `> 960px`**（1200px 居中，书架 4 列 / 发现页 5 列）、**平板 `681~960px`**（单栏纵向排布）、**移动 `<= 680px`**（`WIDE_VIEWPORT_QUERY` 紧凑单列、阅读器归一化单列）、**超窄 `<= 480px`**（弹窗底部贴边抽屉）。全屏高度统一用 `100dvh`，`html` 配 `scroll-padding-top`，滚动浮层配 `overscroll-behavior: contain`。
2. **输入能力轴（Input Modality）**：由 `pointer: coarse` 与 `hover: hover/none` 独立驱动，不与视口宽度绑定。
3. **宿主平台与资源预算轴（Platform & Budget）**：仅 PWA 安装引导保留 iOS/iPadOS 平台探测；阅读器注水窗口依据视口、DPR 与 `useNetwork()` 自适应计算。

### 2.5 Z-Index 标尺与层叠上下文

全站 Z-Index 统一在 `src/styles/tokens.css` 声明，禁止组件内散落魔法值或未注册变量：

| Token                                   |          层级 | 职责                                                     |
| --------------------------------------- | ------------: | -------------------------------------------------------- |
| `--z-base` / `--z-card-stamp`           |         1 / 2 | 基础相对定位 / 卡片角标与印章                            |
| `--z-nav` / `--z-back-to-top`           |       20 / 30 | 阅读器导航控件 / 回到顶部按钮                            |
| `--z-dropdown` / `--z-header`           |       35 / 40 | 搜索指令选单与 `.shelf-head` 宿主 / 全站顶栏 `AppHeader` |
| `--z-popover` / `--z-toast`             |       60 / 60 | `AppPopover` 与台词浮层 / `ToastStack`                   |
| `--z-banner` / `--z-modal` / `--z-gate` | 70 / 90 / 100 | `UpdateBanner` / `Modal.vue` / `GateView.vue`            |

### 2.6 现代 CSS 架构与浏览器基线

- **目标基线（`AGENTS.md` 不变量 6）**：**Chromium 148+（桌面端及 Android 10+ Chrome / Edge / WebView 148+、Samsung Internet 31.0+）与 Safari / iOS / iPadOS 27.3+（显式不考虑 Firefox）**。双引擎原生特性（`@function --mix()`、单属性内联 `if()`、`progress()`、`@property`、Anchor Positioning、`scroll-timeline`、`corner-shape`、`clip-path: shape()`、`text-decoration-skip-ink: all`、`:has()`、`@layer`）可直接使用；Safari 27.3 仍未跟进特性（`text-fit`、`row-rule`、`interpolate-size`、`@container anchored`、`border-shape`、`overlay` Top Layer 离散退场；`::scroll-marker` 实践已归档）及基线内低版本仅部分支持特性（`popover="hint"` 在 Safari 27.3+ 已完整支持，Chrome/Android 148–150 及 Samsung 31.0 仍为部分支持，由 `AppTooltip` 展开期 `Escape` 兜底）保留渐进增强兜底（详查 [`docs/CSS_RADAR.md`](docs/CSS_RADAR.md)）。
- **级联与 UnoCSS 混合契约（ADR 0021 / ADR 0046）**：`src/main.ts` 按 `main.css` → `virtual:uno.css` 顺序锁定 `@layer reset, base, components, utilities;` 四层级联，其中 `@layer reset` 提供 `border: 0 solid;` 承接 `presetWind4` 原生边框（同步重置 UA `border-color`），`main.css` 保持零死类并经 `preprocess` 单源保留共享类（`.text-caption` 已交由 UnoCSS 按纯 `font-size: var(--text-caption)` 生成，不再隐式附带 `font-size-adjust` 二次缩字）；新建/重构布局与基础排版可按 `uno.config.ts` 方案 B（`S1-fluid`：`0..4` 线性、`fluid-5..16` 流体，`w-/h-` 线性放行，`separators: [':']`；仅提取 `.vue` `<template>` 静态 `class` 与内联 `:class` 字面量，勿将原子类写进 `<script>` `computed`；禁默认 Tailwind 色板/魔法值/`!`/`important:`/模板裸写 `i-*`，`presetIcons` 仅服务 `src/components/icons/index.ts` 单源注册表，由 `blocklist` 与 `src/__tests__/UnoGovernance.spec.ts` 双重守门）使用 UnoCSS，其余存量组件按需渐进迁移、不强制全量重写；现代 CSS 与复杂交互态留 `<style scoped>`（普通组件无需包 `@layer components`，仅允许外部透传 `class` 覆写自身 scoped 样式的公共基础组件按需包裹）。
- **样式洁净红线（ADR 0021）**：除 `tokens.css` 外全站 0 Hex、0 `var(--x, #fallback)` 虚假兜底；SFC 嵌套 ≤3 层；严禁 `<style scoped>` 同名覆写 `main.css` `@layer components` 共享类名；纯色用 `transition: background-color`、渐变用 `@property` 插值（禁 `transition: all/background`）；通用 `@keyframes` 收敛至 `main.css`。

---

## 3. 核心组件与页面视觉契约

### 3.1 弹窗、门禁与浮层分层

- **通用弹窗（`Modal.vue`）**：基于 HTML5 `<dialog>` + `<Teleport to="body">` + `v-if="open"` + `<Transition>`（`::backdrop` 透明，视觉遮罩由内部元素过渡），支持 `variant="paper" | "reader"`、`size="sm|md|lg|xl"`、`watermark`、`preventClose`（批处理/提交中锁定遮罩、ESC 与取消钮，触发 `is-shaking` 微弹并注入 `beforeunload` 防逃逸）、声明式 `commandfor`/`command="close"`、内嵌 `popover="auto"` 展开时 `Escape` 优先放行关闭浮层并由浮层归还焦点（仅匹配 `popover="auto"` / 空值，不误拦 `popover="hint"` 气泡）与关闭后焦点归还（WCAG 2.4.3）。
- **单本借阅笺弹窗（`DirectPassModal`）与通行凭据（`GuestSuccessVoucher`）**：采用古籍借阅笺与藏书票隐喻（`DirectPassModal` 已签发票笺配 `1px dashed var(--line-strong)`、`GuestSuccessVoucher` 配朱砂混色实线框，均以双引擎原生 `corner-shape: scoop` + `--radius-3` 塑造四角内凹票口）；`DirectPassModal` 4 档黄金时效（2h / 24h / 3d / 7d）挂载 WAI-ARIA `role="radiogroup"` / `role="radio"` 键盘循环切换，页码实时夹取且回车直发。
- **系统门禁（`GateView.vue`）**：未鉴权时根级 Zero-DOM 物理隔离，三态表单复用 `GatePasswordInput.vue`。
- **顶层浮层 vs Combobox Listbox 正交防线**：按钮触发的独立面板（`AppPopover` / `AppTooltip` / `AppDropdown`）基于 Popover API + CSS Anchor Positioning（`AppPopover` 通过 `commandfor` / `showPopover({ source })` 建立隐式锚点，与 `AppTooltip` 统一通过纯 `:popover-open` + 默认 `pointer-events: none` + `@supports (overlay: auto)` 渐进增强 `display, overlay` `allow-discrete` 进退场，`position-try-fallbacks` 含 `flip-block`/`flip-inline` 与 `@position-try --popover-fit-comfort` / `--popover-fit-block` 高度封顶兜底 + 悬停安全桥）；其中 `AppDropdown` 透传 `AppPopover` 的 `commandProps`（`commandfor`/`command="toggle-popover"`）消除展开态点击 Light Dismiss 重入竞态，选定动作时在 `!CSS.supports('overlay', 'auto')` 内核先调用 `closeImmediately()` 同步让出 Top Layer 再派发动作（避免异步 `defineLazyModal` 叠加冻结），展开期于 `window` capture 阶段拦截 `Escape` 并在关闭/选定后仅对原本处于面板/触发器内的焦点归还至触发器，并通过 `ariaLabelledby`（拼接外部标签与内部当前值 id）与 `triggerId` 关联表单标签（避免与 `<label for>` 联用引发二次切换与读屏遮蔽）；搜索输入框附属候选列表（`SearchCommandMenu` / `SearchHistoryMenu`）必须保持普通 DOM 内联 Combobox Listbox，**不复用 `popover="auto"`**，避免打字/IME 触发 Light Dismiss 闪退或劫持三阶 `Escape` 退场。

### 3.2 矢量图标单源契约（ADR 0046）

全站图标单源登记于 `src/components/icons/index.ts`（底层由 UnoCSS `presetIcons` + `@iconify-json/ph` 在构建期按需生成 `@layer components` 纯 CSS 遮罩：器物图标用 `duotone`、实心喜欢用 `fill`、开放几何符号及 `info`/`logout`/`heart` 用同套 `regular`），业务层统一经 `<AppIcon name="..." size="..." />` 或 `<AppButton icon="..." />` 消费（保留 `.app-icon` 与 `.app-icon--<name>` 语义类名，尺寸经 `--_icon-size` 托管并内置 `@media (forced-colors: active)` 防隐身保护），严禁内联 `<svg>`、Unicode 伪字符或在业务模板直接散写 `i-*`。

### 3.3 书架、卡片与封面预算

- **典藏首屏与顶栏导览**：全部藏书视图下 `LibraryHero.vue` 采用单栏留白典藏首屏（两行大宋体标题 + 导语 + 三列朱砂 `tabular-nums` 统计 + 直达来源收录胶囊），单源视图（`?source=...`）保留左右收录工作台与「← 返回全部藏书」面包屑；`TagFilterBar.vue` 标签重置胶囊使用「全部标签」与阅读状态分段器「全部」消歧；顶栏 `AppHeader.vue` 保留带编号/「精选」角标的来源导览，馆长退出收拢为 `AppPopover` 会话浮层防误触。
- **卡片交互与防双点**：悬浮位移与 3D 透视仅在交互态按需激活，作用域锚定至静止宿主 `.comic-card:hover .card-link`（严格收束于 `@media (hover: hover)`）与 `.comic-card:has(.card-link:focus-visible) .card-link`（**严禁泛化 `:focus-within` 或宽泛 `:has(:focus-visible)`** 避免触屏触发伪悬停或聚焦喜欢钮时误浮卡片）；触屏不监听 `touchstart`、`onPointerEnter` 仅响应鼠标指针（触屏预取由 `onPointerDown` 排除 `.cover-favorite` 后触发）、不注入叠牌 DOM、禁用卡内 `AppTextClamp` Tooltip，彻底根治移动端卡片需点击两次的问题（PITFALLS #185）。
- **双端装裱留白与标题节奏（`ComicCard`）**：桌面端（`> 680px`）保持 `.cover-front-stage` `7% 10% 0` 百分比书本装裱比例与 `.card-body` `var(--space-4)` 内边距，为 Hover 3D 倾斜与 `.deck-leaf` 扇形展开预留空间；移动端（`<= 680px`）经内联 `if()` 将封面边距收敛至稳固 `24px`（`calc((var(--space-5) + var(--space-6)) / 2)`，防止百分比在单列宽卡下膨大至 `35px+`）并调整 `.card-body` 为 `var(--space-4) var(--space-5) var(--space-5)`，单列窄屏（`<= 520px`）取消 `.card-title` `min-height` 消除单行标题多余空白。
- **角标防碰撞与元数据洁净**：外卡 `.card-link` 保持方正 `--radius-3` 圆角，顶层封面舞台 `.cover-front-stage` 左上角嵌入 `FavoriteButton`（与 `.cover-front` 共享 3D 倾斜舞台，`.deck-leaf` 静置隐身防透缝穿帮）；仅在渲染 `.cover-favorite` 时经 `:has(> .cover-favorite)` 对 `.cover-front` 以 Baseline 2026 `clip-path: shape(...)` 切出与圆形按钮同心的平滑 S 形内凹槽（Chrome 147+ 渐进升级为原生 `border-shape` 承接 1px 描边与投影，Safari 27.3 以退让切口 `::before` 复用原生 `box-shadow: var(--shadow-2)` 实现零 `filter` 离屏开销，同时 `.cover-front` 自带 `background: var(--paper-2)` 不透明底色防封面加载瞬间透出 `::before` 内截断边）；未喜欢采用暖纸空心印、已喜欢采用 `--stamp-accent-bg` 朱砂实印、只读访客采用无投影印泥淡底描边印章，携作品名 `aria-label`、圆形外偏 44×44px 触控热区防侵入封面，并通过 `min(65%, calc(100% - var(--_notch-extent) - var(--space-3)))` 保护右上阅读/新话印章不与切口碰撞；封面内其余角保留左下以图搜图 `.match-stamp` 与右下车号 `.id-stamp`；归档抽屉内隐藏冗余「已读」角标，角标严禁 `backdrop-filter: blur`；无浏览量时 `<span v-if="comic.views">` 隐退，进度条通过 `.card-progress { margin-left: auto }` 保持右对齐。
- **网格渲染与分批预算**：大容量动态网格（`comic-grid` / `page-grid` / `chapter-grid`）严禁 `<TransitionGroup>`（改用原生 `<div>` + `@starting-style`）与常驻 `viewTransitionName`（仅点击目标动态挂载 `comic-cover-active`）；书架每批 12 本（48 图预算），前 60 本平滑自动加载后触发折叠刹车，全量展开上限 240 本；详情页缩略图按 24 页切片。
- **封面 `srcset` / `sizes` 阶梯**：多阶封面（`360w` / `720w`）必须显式声明 `sizes`（书架卡片 `"(max-width: 680px) 120px, 240px"`，详情 `CoverCarousel.vue` `"(max-width: 680px) 120px, 360px"` + 原生 `scrollend` 同步；严禁 `sizes="auto"` 防止高 DPR 越级拉大图）。
- **静态插画与按需立体鉴赏**：全屏背景水印（`AmbientWatermark.vue`）仅消费离线静态 AVIF 彩插（`getRandomStaticIllustration()`）且无常驻 `will-change: opacity`；详情页「立体鉴赏」（`CoverParallaxModal.vue`）默认关闭零首屏开销，暖纸无黑框悬浮呈现，点击后按需加载独立 `parallax-runtime`（排除出 Workbox 预缓存），遵循 `prefers-reduced-motion` 与无 WebGPU 静默回退静态高清封面。

### 3.4 进度条（AppProgressBar）

统一收口 `track` (3px 药丸槽) / `line` (3px 贴边细线) / `gauge` (6px 标尺槽)；由原生 CSS `progress()` 驱动合成层 `transform: scaleX(...)` 实现零 Reflow；浮点注入经 `truncateProgressFloat` 截断至 4 位小数；业务百分比经 `@/utils/progress` 在未达终态时封顶 99%；未定态采用 `--ease-progress` 非线性缓动模拟，在 `prefers-reduced-motion: reduce` 下回落静置局部占位（`scaleX(0.35)`）防 100% 满格误导。

### 3.5 多行截断与气泡（AppTextClamp & AppTooltip）

- 书架卡片标题 2 行、作者页数 1 行（350ms 唤起延迟，触控端禁用）；详情页元数据 2 行截断，长篇叙述采用 3 行内联折叠（`Inline Disclosure`）。
- 性能铁律：默认 `lazy: true` 首次打开前 0 DOM 与 0 `window` 监听（首次打开后经 `hasOpenedOnce` 保留 DOM，在支持 `overlay` 的内核完整播放纯 `:popover-open` + `@supports (overlay: auto)` `allow-discrete` 退场过渡）；严禁在 `onMounted` / `useResizeObserver` 批量测量高度，推迟至 `pointerenter` / `touchstart` / `focusin` JIT 按需测量（0 首屏 Forced Reflow）。
- 物理分层：`.tooltip__tip` 保持 `overflow: visible; padding: 0` 保护外置小三角与安全桥，内层 `.tooltip__content` 承接 `padding` 与 `overflow-y: auto` 杜绝幽灵滚动条；碰撞翻转由纯 CSS `@container anchored(fallback: ...)` 驱动全逻辑属性 `.anchored-arrow` 与安全桥自适应（不支持的引擎对称扩展安全桥）。
- 触发器与对齐约定：辅助说明 `ⓘ` 触发器不另拆薄包装组件，统一组合 `<AppTooltip toggletip>` 与作用域插槽 `#default="{ triggerAttrs }"`，将 `v-bind="triggerAttrs"`（`aria-describedby` / `popovertarget` / `aria-expanded` / `aria-controls`）直接透传给 `<AppButton variant="ghost" size="sm" icon="info" class="tooltip-icon" />`（由 `main.css` `.btn.tooltip-icon` 通过 `--btn-size: 14px` 渲染无框紧凑态，使触发器与 `14px` 图标和复选框保持同高同奇偶像素，避免 1.5× 等非整数 DPR 下亚像素取整错位，同时自动继承 `.touch-target` 触控热区与 DEV 无障碍校验；统一使用 `popover="hint"` 并仅保留展开期 `Escape` 兜底 Chrome/Android 148–150、Samsung 31.0 及 jsdom）；单行「复选框 / 标题 + 图标」标签文字统一声明 `text-box: trim-both cap alphabetic` 消除字体不对称上下留白，并将原生 checkbox `margin` 归零。

### 3.6 通用微件胶囊（AppChip）

全站标签、筛选与计数胶囊单一入口：纯展示输出 `<span>`，交互或状态切换自动升格为 `<button type="button" :aria-pressed>`；可删胶囊内建 `stopPropagation()` 防误触跳转。书架多标签 AND 复合筛选由纯内存 `useShelfState` 驱动（不高频写路由 query），阅读状态收敛为互斥三态 `SegmentedTabs`（全部 / 在读 / 已读），次级溢出标签由 `AppPopover` 顶层浮层承载（连续点选不自动关闭）。

### 3.7 统一按钮体系（AppButton）

- **单一真相源（ADR 0016）**：全站操作、图标与气泡说明触发按钮统一收敛至 `AppButton.vue`（历史 `ReaderButton.vue` 已删除并入 `theme="reader"`），严禁业务组件裸写 `<button class="btn ...">` 或游离 `<button class="tooltip-icon">`（仅 Tab 切换、步进器内嵌 `-/+`、折叠横幅条与竖排印章提交键等非通用交互原语保留原生 `<button>`）。
- **变体与真实尺寸阶梯**：七种变体 `primary | secondary | ghost | soft | danger | success | text`（其中 `text` 为无边框纯文字轻按钮，支持纸间与暗室双主题）；外观通过局部令牌 `--_btn-bg` / `--_btn-fg` / `--_btn-border`（实心反色变体配 `--_btn-loading-fg`）单源驱动，`:hover` 统一收敛至 `@media (hover: hover)`；四阶尺寸对应 `main.css` 实际高度 `xs` (28px) / `sm` (34.4px) / `md` (44px, `--control-md`) / `lg` (52px)；纯图标模式（`shape="circle|square"` 或无文本插槽）自动 1:1 排布、挂载 `.touch-target`、支持外部通过 `--btn-size` 覆写紧凑尺寸（如 `.btn.tooltip-icon` 的 `14px`、`.title-info-btn` 的 `22px`）并在开发环境强校验 `aria-label`/`title`；图文按钮 Loading 时保留文本插槽并前置 `.btn-spinner`（`prefers-reduced-motion: reduce` 放缓旋转），宿主保持 `opacity: 1` 并经 `--mix()` 柔化局部令牌，避免 iOS WebKit 组透明度合成层裁切 1px 顶边（外置自定义带 `:loading` 按钮亦须走 `--_btn-*` 令牌且禁对 `.is-loading` 叠加 `opacity < 1`，见 `PITFALLS.md` #205）。
- **多态渲染与暗室对比度**：传 `to` 渲染 `<RouterLink>`、传 `href` 渲染 `<a>`（`target="_blank"` 大小写无关强制合并去重 `noopener noreferrer`），**严禁覆写 `role="button"`**（防破坏原生链接语义与 Space 滚动）；禁用/Loading 态下 `RouterLink` 物理降级为 `span[role="link"][aria-disabled="true"][tabindex="-1"]`（阻断左/中键与 `Ctrl/Cmd+Click` 导航），`<a>` 剥离 `href` 并挂载 `role="link"`、`aria-disabled="true"`、`tabindex="-1"` 与点击拦截（禁用/Loading 态下两者均保 `role="link"`，启用态不设 `role`）；阅读器暗室统一传 `theme="reader"` 确保 WCAG AA 对比度（≥4.5:1）。

### 3.8 复用分子组件与阅读器视觉边界

- **表单分子**：三态门禁口令复用 `GatePasswordInput.vue`；自建/追加/重订文件暂存统一复用 `FileStagingDropZone.vue`（支持拖拽多图/PDF 与服务器目录双模）。
- **章节子路由（`ChapterView`）**：三层解耦头部（返回+进度胶囊 / 标题+自然页码 / 移动端 44px 等宽双主按钮 + `···` 管理收纳）；`ChapterSwitcher` 在 >48 话时启用 `±16` 滑动窗口 + `ChapterJumpPopover`，CSS 滚动边缘渐隐；单话隐藏分页栏；`[`/`]` 快捷键过滤修饰键与弹窗。
- **阅读器排版与控件**：
  - **模式正交约束**：翻页模式（`vertical-paged` / `horizontal`）强制刚性 `scroll-snap-type: mandatory` 并锁定整屏适应高度；条漫无缝（`seamless`）强制单列全宽、拔除行内页脚与投影、非首图 `margin-top: -1px` 消除微缝、右下角水墨悬浮页标胶囊、章末渲染行内过渡卡 `.reader-webtoon-chapter-end`；**自动切换仅限离散翻页模式，条漫彻底豁免**；多页日漫遵循 `2 | 1` 右起开本，方向设置仅在横向或多页竖翻时呈现。
  - **双轨设置透明化**：设置面板顶部提供 `本作偏好 / 全局默认` 分段切换，支持即改即分离与「恢复跟随全局」。
  - **胶片轨抽屉（`ReaderFilmstrip`）**：底部磨砂覆盖零重排，展开时隐藏 HUD 并挂起自动切换，RTL 容器配 `dir="rtl"`，鼠标滚轮转横向，依托 `useComicRatioPool`（24 条 LRU）瞬态定盘，触控端抑制悬停预览，遵循三级 `Escape` 级联（设置 → 胶片轨 → 退出阅读器）。
  - **逐帧播放舞台（`ReaderFramePlayer`，ADR 0048）**：位于 `ReaderHud` 胶片按钮正前方的同款居中磨砂胶囊「逐帧」按需唤起的全屏暗室 `<canvas>` 覆层（`z-index: var(--z-header)`，与自动切换、画页放大及 PiP 互斥）；默认 `1 fps` 起播且低帧率（`≤4 fps`）仅预热 2 帧即秒开；播放态顶栏与底部单层 Dock 同步切入 `52%` 轻磨砂半透明（`1.6s` 自动退场并收起 FPS 面板，仅暂停/悬停/键盘聚焦或输入态恢复 `88%` 扎实磨砂）；主栏仅保留进度轨、4 枚 `<AppButton theme="reader">` 播控（`AppButton` 暗室主钮统一采用压暗印章底色 `--stamp-accent-bg` 托白字确保亮/暗系统均达 AA ≥4.5:1，播停/重播动态改文案且不叠加 `aria-pressed`）与 FPS 触发胶囊，点击通过 `interpolate-size: allow-keywords`（Safari 回退 `0fr ⇄ 1fr`）平滑展开 `0.5/1/1.5/2/3/4` 预设、自定义 `0.5–8`（1 位小数）数值输入与快捷键速查；遵守 `prefers-reduced-motion` 默认暂停并显式提示，支持 `Tab` 模态焦点闭环（含隐藏态唤醒落焦）与打开前捕获/退出后精准归还焦点。
  - **末页接卷与离线态**：`ReaderEndCard` 仅在 `useIntersectionObserver` 真实入屏时标记完读，使用 `<AppButton theme="reader">` 提供双向出口；断网时无手动开关，静默切入「纸室离线模式」暗印与水墨缺页骨架（`.page-error.is-offline`）。
- **浏览器扩展选项页（`extension/options.html`）**：对齐 `tokens.css` 亮暗双模（浅色 `--ink-2` 实测 5.94:1 / 6.68:1，亮暗主按钮采用压暗朱砂底 `--stamp-accent-bg` 托白字、状态横幅与图源徽章全态达 WCAG AA ≥4.5:1），原生 `<details>::details-content` 平滑折叠内置域名，删除分流 Chip 后焦点平滑移至相邻项，保存前提供脏状态提示与 `Ctrl/Cmd+S` 拦截。

---

## 4. 核心设计红线与外部锚点

> 全局页码拍平、View Transitions 边界、阅读器自适应阅读线（`Math.min(0.4h, 0.5p)`）与连续流禁用 `content-visibility: auto`、`router.beforeResolve` 捕获间隙前滚与 `shelfScrollY` 复原等工程细则见 `AGENTS.md`、`docs/agents/frontend.md` 与 `docs/PITFALLS.md`。以下保留跨文档强引用的核心设计与交互锚点。

<a id="sec-12"></a>

### §12 破坏性操作双重防护定律

所有不可逆破坏性操作（移除本地藏书、清空离线缓存、裁剪章节分组）必须弹出确认框明确展示影响范围，并强制勾选「我已了解此操作不可逆」后方可激活危险按钮；在读状态下点击「从第 1 页开始」须触发轻量二次确认防误触覆盖断点（未读与已读完直接开卷）。

<a id="sec-13"></a>

### §13 Composable 顶层解构与视图轻量化定律

- Composable 返回的 `Ref` 必须在 `<script setup>` 顶层按需解构后绑定模板，禁止整包透传导致深层 `Ref` 解包失败（`AGENTS.md` 不变量 4）。
- `src/views/*.vue` 仅负责顶层编排与装配树挂载，核心状态机下沉至 `src/composables/`；视图脚本**常规建议 ≤150 行、重编排视图硬上限 ≤250 行**。

<a id="sec-55"></a>

### §55 画卷折叠架、归档专匣与零重排浮层定律

- **受控分批折叠**：书架（60 本自动加载安全刹车，全量展开上限 240 本）与画页索引（24 页切片，尾格 `.page-fold-card` 单步按钮 + `.page-sentinel` 全量/收整控制条）禁止无界贪婪无限滚动及遮盖末项卡片的透明蒙层幽灵焦点（ADR 0015）。
- **卷末归档专匣**：仅默认排序下分桶归档已读作品；标题栏为语义化 `<button aria-expanded>`，闭合态主体强制 `:inert="!archiveOpen"` + `visibility: hidden` 彻底断绝幽灵焦点；全部已读时自动展开。
- **零重排浮层与零 FLIP 网格**：溢出标签统一收进 `AppPopover` 顶层浮层实现 0 像素主干流推移；长列表网格严禁 `<TransitionGroup>`（改用原生 `<div>` + `@starting-style`，ADR 0014）。

<a id="sec-62"></a>

### §62 阅读器台词气泡呼吸高亮与直达定位契约

- **零黑边咬合与加载门禁**：`ComicPageImage` 解码后锁定真实 `:style="{ aspectRatio: naturalRatio }"` 使覆盖层 0 像素误差贴合原图；仅在底图 `imageReady` 后激活 2.2s 朱砂呼吸脉冲（ADR 0017）。
- **双参数与双侧封顶**：`bubble_box` 恒为 4 坐标代表气泡，同页其余命中走独立 `bubble_boxes`（`;` 分隔）静态描边，后端 `MAX_PAGE_BOXES` 与前端 `MAX_HIGHLIGHT_BOXES` 双侧封顶；代表框畸形时提升首个合法同页框顶替且不误挂 `bubble_text`；描边配暗色外键线 + 亮色内键线且不随主题翻转；`useReaderBubble` 的 `watch` 回调按名读 `route.query` 禁位置解构。
- **常规零开销与参数自擦除**：`ReaderViewport` 严格以 `v-if="targetBubble && targetBubble.page === page"` 短路挂载；全链路 `pointer-events: none` + `role="status"` 边缘自适应翻转；高亮结束（2.8s）或翻离当页后立即卸载并 `router.replace` 静默擦除气泡参数。

<a id="sec-64"></a>

### §64 前台台词检索浮层与快捷指令交互契约

1. **静默伴生与快捷指令分流**：书架搜索栏后台 300ms 防抖检索台词，返回 0 条时保持静默隐藏（仅主动按 `ArrowDown` 展开）；键入 `/` 唤出 `SearchCommandMenu`（`/台词`、`/车号`、`/作者`、`/标签`、`/随机`），选定胶囊化后冻结书架过滤或限定检索字段，退格即退出；空框聚焦展示 8 条 LRU `SearchHistoryMenu`（回车或点击直达才沉淀，避开拼音中间态与无效斜杠）。
2. **纯声明式高亮与页级聚合**：以 `parseSnippetTokens` 替代 `v-html` 零 XSS；结果恒为「一页一行」，徽标写「命中 N 页」，命中数标注与阅读器实际可描带坐标框数保持诚实一致（`aria-describedby` + `title`）。
3. **WAI-ARIA Combobox 规范**：宿主声明 `role="combobox"` + `aria-activedescendant`，`role="listbox"` 子节点仅含 `role="option"`（辅助说明节点挂容器外），上下方向键联动 `scrollIntoView`，移动端 `max-height: min(16rem, 38dvh)`。
4. **响应模型禁止默认值伪造（§64.4）**：后端刻意省略或恒发字段（如 `bubble_count`、`rank_score`）在 Pydantic `response_model` 中严禁随意声明误导性默认值，以免在 HTTP 边界补回默认值掩盖漏发或伪造最低分；`rank_score` 为候选池内 0..1 纯相关度，访客与馆长身份仅允许影响业务信号融合排序位序，不改变命中页集合与数值（PITFALLS #139）。
