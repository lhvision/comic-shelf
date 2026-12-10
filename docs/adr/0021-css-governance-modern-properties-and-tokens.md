# ADR 0021 — 现代 CSS 架构治理：设计令牌、@property 与原生层叠规范

- **日期**：2026-09-14
- **状态**：Accepted
- **关联**：演进 `DESIGN_NOTES.md` §2 与 §2.5，更新 `docs/CSS_RADAR.md`，对齐 `CONTEXT.md` 设计哲学

## 背景

在纸间（Paper Room）早期的渐进式演化过程中，虽然全局建立了以 `tokens.css` 和 `main.css` 为基础的色彩体系（暖纸色、墨色、朱砂红与 `color-mix(in oklab, ...)`），但随着业务微件与管理界面的快速迭代，样式层出现了若干亟待治理的架构债务与硬编码散落现象：

1. **微距数值散落与魔法值暗疾**：在多个组件（如 `GuestCard`、`GuestDeviceList`、`DialogueSearchPopover`、`ImportConcurrencyStepper` 等）中散落着硬编码的 `2px`、`4px`、`6px` 以及 `0.15rem 0.5rem` 等微观间距；
2. **渐变与数值动效无法被 GPU 合成线程原生插值**：传统的 CSS 自定义属性在浏览器中被解析为任意字符串 Token，无法直接在 `conic-gradient`、`linear-gradient` 的百分比或角度上进行平滑动画插值，以往需要借由 JS `requestAnimationFrame` 轮询或繁复的 DOM 重排模拟；
3. **样式联动依赖繁琐的 JS 胶水状态**：为实现诸如“弹窗打开时页面背景冻结”、“输入框非法高亮”、“卡片复选框选中时边框加亮”等纯展示需求，Vue 组件内部往往堆砌了无意义的响应式布尔状态与事件监听；
4. **原生 CSS 嵌套（CSS Nesting）缺乏工程约束**：缺乏深度的明确上限，容易产生嵌套过深、特异度（Specificity）失控的隐患。

## 方案论证与权衡（Grilling Analysis）

结合 MDN Web Docs 权威兼容性数据（MDN BCD），团队围绕现代 CSS 治理展开了深度论证：

### 1. 样式收敛与提取范式

- **路线 A（纯原子类 / utility 优先）**：在 `main.css` 中大面积手写 utility 类名。
  - _否决理由_：容易破坏纸间 SFC 单文件组件的高内聚性，产生类似 Tailwind 的类名膨胀。
- **路线 B（双轨混合制，推荐）**：
  - 纯排版级样式（布局、网格、卡片结构）收敛到 `main.css` 的 `@layer components`；
  - 微标、芯片、状态指示等语义控件严格复用 `AppChip.vue` 与 `main.css` 现存的 `.badge` / `.pill` 规则。

### 2. 4pt 间距与微距 Token 刚性收敛

- **4pt 阶梯对齐**：全面废除非 Token 偶数像素，严格对齐 `--space-0-5` (2px)、`--space-1` (4px)、`--space-1-5` (6px)、`--space-2` (8px)；
- **微标专属间距**：在 `tokens.css` 中声明 `--space-badge-y: 0.15rem;` 与 `--space-badge-x: 0.5rem;`，使徽章和微缩药丸拥有单源度量。

### 3. `@property` 现代特性落地（Baseline 2024）

MDN 数据显示 `@property` 在 Chrome 85+、Firefox 128+、Safari 16.4+ 均已全面就绪。在纸间“私人阅览室 / 图书馆卡片目录”克制典雅的美学框架下，落地关键场景：

- **`--progress-ratio` (`<percentage>`)**：用于纯 CSS 扇形与环形进度条（`conic-gradient` / `.progress-ring`）平滑过渡，为离线缓存与阅读器加载提供 GPU 级百分比插值能力；
- **`--shimmer-pos` (`<percentage>`)**：用于 120Hz GPU 硬件加速的纸质骨架屏平滑微光，配合对称渐变色标（`calc(var(--shimmer-pos) - 25%)` 至 `calc(var(--shimmer-pos) + 25%)`）形成无拖尾、无停顿的匀速光带，废除昂贵的主线程重排；
- **`--card-glow-color` (`<color>`) 与 `--card-glow-size` (`<percentage>`)**：用于 `DiscoveryCard` 等组件径向渐变（`radial-gradient`）光晕在 Hover 时的平滑色彩与范围插值，解决原生 CSS 无法跨不同 Gradient `<image>` 补间平滑过渡的历史痛点。

### 4. 现代选择器与高级架构

- **`:has()` 与双轨滚动锁（Baseline 2023）**：
  - 在 `main.css` 中使用 `body:has(dialog[open]:not([aria-hidden='true'])) { overflow: clip; }` 实现声明式原生锁屏；
  - 同时在 `Modal.vue` 中保留 `useScrollLock` 作为老旧环境的渐进增强双轨防御；
  - 优化输入框与复合卡片的关联状态选择。
- **CSS Anchor Positioning 原生关键字与 `@position-try` 分层策略**：
  - 首选采用标准 `position-try-fallbacks: flip-block, flip-inline;`，满足绝大多数上下/左右视口越界镜像自适应，消除全局冗余手写规则；
  - 保留 `@position-try` 技术规范与落地范式于 `docs/CSS_RADAR.md` §2.8，供未来非对称避让或特殊方位越界时按需在组件局部声明。
- **原生 CSS 嵌套三层深度定律**：
  - 严格限制原生嵌套深度最大为 3 层（`Block -> Element -> State/Modifier`），锁定特异度权重。
- **CSS Subgrid**：
  - 用于列表与网格卡片（如 `DiscoveryCard`）跨卡片行高刚性对齐。
- **`@scope` 边界守则**：
  - 日常组件坚守 Vue SFC `<style scoped>`；`@scope` 仅作为甜甜圈隔离（Donut Scoping）技术储备，用于富文本与对白插槽防穿透。

### 5. 过渡属性收敛与变量 Fallback 清剿

- **严禁滥用 `transition: background`**：纯色背景必须使用明确的 `transition: background-color`，杜绝触发布局与背景 8 项长写属性的无效重排；渐变背景过渡统一升级为 `@property` 变量插值；
- **清剿硬编码 Fallback Hex**：单源 Token 架构下彻底清除类似 `var(--accent, #b34a36)` 的暗度陈仓式回退，保证主题与 Token 修改时 100% 单源生效。

## 核心决策

1. **Token 单源完备化**：`src/styles/tokens.css` 增加 `--space-badge-y`、`--space-badge-x`、`--radius-pill` 与 `--accent-contrast: #fff8f2;`，并注册 `@property --progress-ratio`、`@property --shimmer-pos`、`@property --card-glow-color` 与 `@property --card-glow-size`；
2. **全局基建增强与死代码清理**：
   - `src/styles/main.css` 注入 `body:has(dialog[open])` 原生声明式锁屏、全局 `@keyframes spin` / `pulse-ring` / `pulse-fade` 以及 `.skeleton-shimmer` 现代组件微光样式；
   - 彻底删除历史遗留废弃类名 `.icon-btn` 及其响应式媒体查询（已被 `AppButton.vue` 统一取代）；
3. **完成存量组件硬编码与散落 Keyframes 清剿**：
   - 彻底治理了各业务组件中的微距硬编码与重复定义的 `@keyframes spin` / `pulse`；
   - 清除了 `DiscoveryView.vue` 中冗余重复的骨架屏渐变与手写 `@keyframes shimmer`，全面并轨到全局 `.skeleton-shimmer`；
   - 彻底清剿了所有业务组件与样式表中的非 Token 硬编码 Hex 颜色，全站非 `tokens.css` 文件内 Hex 颜色达到 **0 残留**；
4. **组件动效集成**：
   - `AppProgressBar.vue` 注入 `--progress-ratio` 响应式 CSS 变量契约；
   - `DiscoveryCard.vue` 接入 `--card-glow-color` 与 `--card-glow-size` 径向渐变过渡；
   - 全局规范化 `transition: background-color` 与 `transition: all` 的精确属性收敛。
5. **后续边界演进（2026-11 卫生收口）**：
   - 维持**双轨混合制**与反原子类拼装底线：不手写 `.flex` / `.items-center` / `.gap-2` 单属性工具类，常规组件布局留在 SFC 语义类中，仅在 `@layer utilities` 保留 `.cluster` / `.grid-2` 等极少数纯结构排版原语，以及 `.truncate` / `.text-caption` / `.text-muted` / `.text-fit-shrink` 文本辅助类；
   - 保持**阅览室（Reader Room）**暗室域样式与全局 `main.css` 隔离；
   - 坚持全局样式**零死类**与**禁止 `<style scoped>` 同名覆盖 `@layer components`**（清理未接入业务的 `.btn-small`、`.error-banner`、`.progress-ring`、`.container-narrow` / `--narrow-width` 及 `AppProgressBar` 迁至原生 `progress()` 后退役的 `--progress-ratio`，雷达文档仅保留示例，保留 `:class` 动态拼接的 `.line-clamp-*` 与 `.btn-soft`，并将 `.text-fit-shrink` 接入 `ReaderTopBar.vue`）。

## 后续演进：UnoCSS 方案 B（S1-fluid 混合方案，2026-12）

在保留上述 Token 单源化、`@property` 与现代 CSS 治理基线的前提下，团队正式落地受控的 **UnoCSS 方案 B（S1-fluid 混合方案）**（`uno.config.ts`，基于 `presetWind4` 且关闭内置 reset；图标预设后经 [ADR 0046](0046-unocss-preset-icons-single-entry.md) 收口接入 `presetIcons` + `@iconify-json/ph` 单源注册表），取代早期“纯手写布局样板”与“无约束原子类”的二元对立，确立以下架构契约：

### 1. 三轨分工

- **`tokens.css` + `main.css`（语义令牌与全局基座）**：
  - `src/styles/tokens.css` 为全站唯一视觉令牌真相源；
  - `src/styles/main.css` 确立 `@layer reset, base, components, utilities;` 四层级联，其中 `@layer reset` 统一提供 `border: 0 solid;`（同步清空 UA `border-color`），使 `border` / `border-t` / `border-dashed` / `border-0` 原生走 `presetWind4` 规则；
  - `src/main.ts` 第 1–2 行固定按 `import './styles/main.css'` → `import 'virtual:uno.css'` 顺序导入以锁定层序；`main.css` 单源管理的共享类名（`RESERVED_NON_UNO_TOKENS`：`.container` 与 `.scrollbar-thin`）由 `uno.config.ts` `preprocess` 避让，杜绝重复生成（原 `main.css` 的 `.truncate`、`.line-clamp-*`、`.scrollbar-none` 已退场交由 Wind4 按需生成；原 `main.css` 中带 `font-size-adjust: ch-width 0.48` 的 `.text-caption` 亦已退役，统一交由 UnoCSS 按纯 `font-size: var(--text-caption)` 生成，避免将 11px 中文/日期二次压缩至 ~8.8px；`font-size-adjust` 仅按需显式声明于封面与阅读器微缩角标的 `<style scoped>` 中）。
- **UnoCSS（`S1-fluid` 混合原子层）**：
  - 仅用于**新建或重构**的布局壳、间距与基础排版，已完成 `CreateComicView.vue`、`DiscoveryView.vue`、`ChapterView.vue`、访客簿全域（`src/components/curator/`）、详情弹窗系（`src/components/detail/*Modal.vue` 与 `CoverParallaxModal.vue`）、表单分子系（`src/components/form/`）、门禁系（`GateView.vue` 与 `src/components/gate/`）、顶栏 Popover 面板（`StoragePopover.vue` / `src/components/storage/` 与 `ReaderPassPopover.vue`）、暗房设置弹窗（`ReaderSettingsPanel.vue`）、详情页结构与跳转栏（`DetailActionBar` / `ChapterIndex` / `PageIndexGrid` / `ChapterJumpPopover`）、书库搜索 Popover/菜单（`SearchCommandMenu` / `SearchHistoryMenu` / `DialogueSearchPopover` / `ImageSearchChip`）及 P3 轻量收口件（`ReaderPipBookItem` / `ReaderPipSwitcherPanel`、`ImportLocalTab` / `ImportRemoteTab` / `ImportConcurrencyStepper`、`LibraryHero`、`UpdateBanner`）迁移，其余存量业务组件按需渐进迁移、不强制全量重写；
  - 间距执行 **S1-fluid** 策略：`0..4` 线性 4pt（`0.5..4` 等价 `--space-0-5..4`），大号盒模型间距（`p*`/`m*`/`gap*`/`space-[xy]` ≥ 5，含负值、小数与逻辑/别名形式）强制使用流体令牌 `fluid-5..16`（`--space-5..16`），`w-`/`h-`/`size-`/`min-*`/`max-*` 线性尺寸放行；
  - 锁定 `separators: [':']` 防止旧 Windi `-` 分隔符误拆存量 kebab-case 类名；通过 `extendTheme` 清零默认 Tailwind 色板并 100% 映射 `tokens.css`（含 `default.transition` 对齐 `--duration-1` / `--ease-out`，配合 `preflights.theme.process` 过滤同名自引用循环变量），提供按宽到窄递增 `parentOrder` 且支持嵌套组合的 `max-md`/`max-sm`/`max-xs`/`hover-only` 自定义变体（粗指针直接复用 Wind4 原生 `pointer-coarse:`）；经 `outputToCssLayers` 将 `shortcuts`（仅保留高频复用的 `flex-between` / `paper-card`）写入 `@layer components`、其余工具类写入 `@layer utilities`。
- **`<style scoped>`（现代 CSS 与复杂交互层）**：
  - 现代 CSS 原语（`if()`、`--mix()`、`@container`、Anchor Positioning、`scroll-timeline`/`view-timeline`、`@property`）、复杂组件状态机与双色混色继续收敛在 SFC `<style scoped>`，不强行原子化。

### 2. `@layer components` 极简规则

- **普通页面与业务组件**：`<style scoped>` **无需**包裹 `@layer components`——无层 scoped 规则天然高于 `@layer utilities`，既允许模板原子类覆写 `main.css` `@layer components` 基座，又避免模板工具类压死组件自身的 `:hover` / `.is-active` / `.disabled` 交互态；
- **公共基础组件**：仅当某个基础组件在设计上明确需要允许外部透传 `class` 覆写其自身 `<style scoped>` 样式时，才按需将其内部样式包入 `@layer components`；全站仍严禁 `<style scoped>` 同名覆写 `main.css` `@layer components` 共享类。

### 3. 治理门禁

- **Vue `<template>` `class`-only 提取器**：`uno.config.ts` 限定 `.vue` 流水线、关闭默认提取器（`extractorDefault: false`），改用 `vue-template-class-only` 仅提取 `<template>` 静态 `class` 与内联 `:class` 静态字面量（跳过 `<script>`、`<style>`、注释与非 `class` 属性），从根源消除盲扫产生的幽灵 CSS；**契约红线**：UnoCSS 原子类必须写在 `<template>` `class` 或内联 `:class` 字面量中，禁止放入 `<script setup>` `computed()` 变量透传（否则既不生成样式也不会触发单测扫描）；组件迁入 UnoCSS 后须同步清除 `<template>` 中零引用的历史空壳类名（仅保留单测/E2E/`querySelector` 活跃语义钩子），且 `<AppIcon>` 尺寸统一走 `size` Prop 而非 `text-*` 字号类（底层纯 CSS 遮罩图标契约见 [ADR 0046](0046-unocss-preset-icons-single-entry.md)）；
- **引擎 `blocklist` + 单测守门（`src/__tests__/UnoGovernance.spec.ts`）**：纳入前端单测流水线，持续守卫五项红线——全仓 `.vue` 防 Slop（0 `blocklist`、0 `!`/`important:`、0 魔法任意值、0 未映射 Tailwind 默认色板、0 模板裸写 `i-*`）、`uno.config.ts` ↔ `src/styles/tokens.css` 令牌单源一致、核心规则与提取器生成回归（含桌面优先断点顺序、复合 `@media` 嵌套、默认过渡令牌与 0 循环自定义属性）、`src/components/icons/index.ts` 单源图标注册表 `presetIcons` 生成回归，以及正反向拦截用例自检。
