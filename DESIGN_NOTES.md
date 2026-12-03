# 纸间 · Paper Room 设计系统规范与架构基准（Living Design System）

> **文档性质**：纸间设计系统单一真相源（Single Source of Truth）。
> 每次涉及 UI/UX 组件新建、视图重构与视觉打磨前**必读**。

---

## 目录（Index）

1. [设计哲学与品牌隐喻（Design Philosophy & Metaphor）](#1-设计哲学与品牌隐喻design-philosophy--metaphor)
2. [设计系统 Token 契约（Design Tokens System）](#2-设计系统-token-契约design-tokens-system)
3. [核心组件架构与变体规范（Component Architecture）](#3-核心组件架构与变体规范component-architecture)
   - [3.6 通用微件胶囊体系（Universal Chip & Filter System）](#36-通用微件胶囊体系universal-chip--filter-system)
   - [3.7 统一按钮体系（Unified Button Architecture & AppButton）](#37-统一按钮体系unified-button-architecture--appbutton)
4. [核心设计红线与避坑定律（Permanent Laws & Anti-Regression Anchors）](#4-核心设计红线与避坑定律permanent-laws--anti-regression-anchors)
   - [§13 Composable 顶层解构定律](#sec-13)
   - [§12 破坏性操作双重防护定律](#sec-12)
   - [§08/§09 多章节全局页码与目录切片体系](#sec-08)
   - [§21 全局 View Transitions API 安全边界](#sec-21)
   - [§31 纸间单源矢量图标集](#sec-31)
   - [§50 全站弹窗与暗室主题隔离](#sec-50)
   - [§51 阅读器滚动驱动动画双轨架构](#sec-51)
   - [§52 视图轻量化与装配树编排](#sec-52)
   - [§53 卷末归档专匣与双分区抽屉架构](#sec-53)
   - [§54 阅读器末页接卷推荐架构](#sec-54)
   - [§55 画卷折叠架与尾格余量收纳架构](#sec-55)
   - [§56 来源导航单一真理源与收录工作台解耦架构](#sec-56)
   - [§57 条漫无缝拼接与自适应画卷架构](#sec-57)
   - [§58 万级书库流式分页、阅读状态分段胶囊与安全刹车系统](#sec-58)
   - [§59 纸室离线模式与端侧自愈流水线架构](#sec-59)
   - [§60 排版作用域双轨制、存量基线静默自愈与透明化设置架构](#sec-60)
   - [§61 高刷 144Hz 极速性能治理](#sec-61)
   - [§62 阅读器台词对白气泡呼吸高亮与直达定位架构](#sec-62)
   - [§63 阅读器全模式图片适配约束与刚性吸附体系](#sec-63)
   - [§64 前台台词全文检索与联想浮层体系](#sec-64)
   - [§65 搜索框快捷指令中枢、命令胶囊化与书架过滤冻结体系](#sec-65)
   - [§66 条漫连续流卷、开本自适应阅读线探测与行内章末过渡架构](#sec-66)
   - [§67 章节子路由移动端触控底线与双轨分页画卷架构](#sec-67)
   - [§68 胶片预览轨抽屉、全卷宽高比池共享与画中画悬停架构](#sec-68)
   - [§69 开本自适应有效阅读线、未注水骨架 0 CLS 与目标锚点锁定微调架构](#sec-69)
   - [§70 卡片悬浮位移迟滞保护、无浏览量零裸露与多标签复合筛选交互架构](#sec-70)
   - [§71 Vue 3.5/3.6 现代语法演进、模板引用强类型化与零胶水双向绑定架构](#sec-71)
   - [§72 阅读器双页开本排布（2 | 1 日漫开本）、分屏跨话横幅判定与设置项按需收敛体系](#sec-72)
   - [§73 单本沙箱借阅笺弹窗、四档黄金时效单选组与设计 Token 零失真契约](#sec-73)
   - [§74 WebMCP 通用泛型映射、多态组合式函数返回契约与命名洁净架构](#sec-74)
   - [§75 搜索历史沉淀、状态跨页驻留与多意图浮层防冲突架构](#sec-75)
   - [§76 浏览器扩展案头配置、现代折叠抽屉动效与胶囊群无障碍焦点架构](#sec-76)
   - [§77 案头报头瘦身、静态 AVIF 插画池与详情页按需立体鉴赏边界](#sec-77)

---

## 1. 设计哲学与品牌隐喻（Design Philosophy & Metaphor）

### 1.1 品牌定位与受众

- **定位**：本地优先的个人私有漫画收藏夹（Personal Quiet Archive）。不是泛化爬虫，不是公开图床，不搞社交推荐。
- **视觉隐喻**：**私人阅览室（Reading Room）+ 图书馆卡片目录（Card Catalog）+ 旧书脊与朱砂印（Vermilion Ink）**。
- **设计基调**：Quiet, Tactile, Archival, Unobtrusive. 界面隐身退后，让位于画卷、封面与目录纸质质感。

### 1.2 显式禁止清单（Anti-Patterns & Slop Redlines）

- ❌ **严禁紫色渐变 / 霓虹极光**（严禁 AI 高频模板默认的紫蓝渐变背景与发光描边）；
- ❌ **严禁玻璃拟态堆叠**（禁止多层叠加模糊或在长列表卡片上高频使用；允许顶栏、弹窗遮罩与阅读器悬浮控制台采用克制的单层磨砂以体现现代层次感，避免造成文字亚像素发虚与 GPU 卡顿）；
- ❌ **严禁 Unicode 伪字符 / Emoji 当图标**（严禁 `'✕'`, `'✓'`, `'×'`, `'⋯'`, `'←'`, `'→'` 或手写内联 SVG，全站统一基于 `src/components/icons/` 矢量单源扩展）；
- ❌ **严禁无节制的巨型圆角胶囊**（限制为系统统一的 4 档 Radius 规范）；
- ❌ **严禁无意义的英文 Eyebrow 标签**（如在主标题上生硬堆砌小写灰色英文造成视觉噪音）；
- ❌ **严禁引入第三方重量级轮播库**（轮播统一采用原生 CSS `scroll-snap` 实现）。

---

## 2. 设计系统 Token 契约（Design Tokens System）

所有样式必须严格收敛至 `src/styles/tokens.css`，禁止在组件中书写非 Token 魔法值：

### 2.1 色彩体系（Color Palette）

- **纸张底色（Paper）**：`--paper-0`（纯白卡片）、`--paper-1`（暖纸底色）、`--paper-2`（深层纸背）、`--paper-warm`（泛黄书页质感）；
- **墨色层级（Ink）**：`--ink-0`（主标题浓墨）、`--ink-1`（正文浓淡）、`--ink-2`（次要信息与元数据淡墨）、`--ink-3`（边框淡墨与分割线）；
- **品牌点缀（Accent）**：`--accent`（朱砂朱红 `oklch(0.59 0.17 38)`）、`--accent-soft`（朱砂印泥淡底，含深色模式适配）、`--accent-strong`（深朱砂选中态）、`--accent-contrast`（`#fff8f2`，朱砂/实底状态背景上的高对比反衬文本色——深色模式下严禁用 `--paper-0` 代替）；
- **状态感知（Status）**：`--success`（松石绿已缓存/就绪态）、`--warning`（琥珀警示态）、`--danger` / `--danger-soft`（朱红警示与危险操作，均含深色模式低晕光适配）、`--line`（纸质装订压痕线）；
- **阅览室暗室（Reader Dark Room）**：`--reader-bg`（纯黑暗室底）、`--reader-panel`（暗调磨砂控制面板）、`--reader-text`（防刺眼高对比柔白）、`--reader-accent`（暗房提亮朱砂）、`--reader-warning`（暗房提亮琥珀）；

### 2.2 间距与字阶体系（Spacing & Typography）

- **4pt 黄金网格**：间距全部采用 `--space-0-5` (2px)、`--space-1` (4px) 至 `--space-16` (128px)，禁止非 Token 魔法值；微标与芯片统一使用 `--space-badge-y: 0.15rem` 与 `--space-badge-x: 0.5rem`；胶囊药丸统一使用 `--radius-pill: 9999px`；
- **字体分工**：
  - **标题与典藏名**：Serif Display（衬线体，营造书籍装订典雅感）；
  - **正文与控件**：Sans-serif（高可读性现代无衬线体）；
  - **页码与统计元数据**：Monospace 等宽字体（如 `01 / 24 P`，保证排版整齐不抖动）。
- **微标与字阶底线（Typography Floor & Caption）**：全站正文字阶受限于 `--text-xs` (12px) 底线；极小徽章与微标采用 `--text-caption: 0.6875rem` (11px)，借助 `font-size-adjust` 渐进增强突破传统 12px 限制并保持盒模型稳定，**严禁使用 `transform: scale()`**（避免引发盒模型不收缩、文字亚像素发虚与定位漂移反模式）；
- **自适应长文本防折行边界**：单行长文本自适应压缩（未来 `text-fit: shrink per-line`）严格局限于阅读器 HUD / 紧凑工具栏等单体场景，**绝对禁止侵入书架卡片网格阵列**（书架卡片标题坚守固定字阶 + `<AppTextClamp :lines="2">` 截断，杜绝卡片间字号忽大忽小破坏视觉节律）。

### 2.3 动效与触控底线（Motion & Touch Floor）

- **时长与缓动**：动效时长仅限 `--duration-1` (140ms)、`--duration-2` (260ms)、`--duration-3` (420ms)；缓动曲线使用 `--ease-out` 与 `--ease-spring`；
- **无障碍降级**：禁止在全局使用 `*, *::before, *::after { animation-duration: 0.01ms !important; }` 暴力覆盖（易造成反常闪烁并抹杀纯色反馈）；改为在 View Transitions、骨架屏、位移/循环动画上按规则精准降级，保留色彩与边框等非位移状态反馈。JS 侧统一复用 `@/utils/is` 的 `prefersReducedMotion()` 或 `useMediaQuery(REDUCED_MOTION_QUERY)`（强类型 `Ref<boolean>`，消除字符串比较）；
- **触控底线与输入能力解耦**：触控热区扩充与视口宽度解耦，统一由 `@media (pointer: coarse)` 驱动 `tokens.css` 中的 `--target-size: 44px`（非触控默认 `24px`），通过 `::before` / `::after` 伪元素保证 **≥ 44×44px** 命中区；悬停预览与隐显交互统一由 `@media (hover: hover)` / `@media (hover: none)` 控制。

### 2.4 响应式三轴模型与统一断点（Space / Input Modality / Budget）

全站废除“按 UA 猜测设备类型”的二元心智，严格按三条正交轴处理多端适配：

1. **空间轴（Space / Form Factor）**：
   - 组件内部自适应优先使用 **`@container (inline-size)`**（已在 `ComicCard`、`MetadataPanel`、`ChapterCard`、`DirectPassModal` 落地）；
   - 页面级与全局壳层视口断点统一收口为 **3 档**：
     - **桌面视口（> 960px）**：默认 `1200px` 居中容器（书架 4 列 / 发现页 5 列），超大屏（`>= 1800px`）扩至 `1440px`（书架自然延展至 5 列，与发现页对齐）；阅读器连续排版独立锁定 `--content-width: 1200px` 不随超宽屏拉散；
     - **平板视口（681px ~ 960px）**：单栏自适应，目录与详情纵向排布；
     - **移动 / 紧凑视口（≤ 680px）**：紧凑单列排布，顶部导航栏简化，阅读器强制归一化单列（`WIDE_VIEWPORT_QUERY = '(min-width: 681px)'`）与窄视口缓冲（`useReaderHydration`）；
     - **超窄抽屉（≤ 480px）**：弹窗自动切换为底部抽屉贴边形态，目录单卡微调列宽。
   - **动态视口与滚动稳定性**：全屏/高度边界统一使用 `100dvh` / `dvh` 替代 `100vh` / `vh`，`html` 配置 `scroll-padding-top` 防止键盘 Tab 聚焦被吸顶顶栏遮挡（WCAG 2.4.11），滚动弹窗与浮层统一配置 `overscroll-behavior: contain` 与 `scrollbar-gutter: stable`。
2. **输入能力轴（Input Modality）**：由 `pointer: coarse` 与 `hover: hover/none` 独立控制，不与屏幕宽度捆绑。
3. **宿主平台与资源预算轴（Platform & Budget）**：仅 PWA 安装引导（`usePwaInstall`）保留 iOS/iPadOS 平台特征探测；阅读器注水窗口基于视口、DPR 与 `useNetwork()` 自适应计算。

### 2.5 Z-Index 标尺与层叠上下文体系（Elevation & Z-Index Scale）

全站 Z-Index 统一收敛至 `src/styles/tokens.css`，杜绝散落魔法值：

- `--z-base: 1`：基础相对定位与卡片内容；
- `--z-card-stamp: 2`：卡片角落徽章、印章与状态标签；
- `--z-nav: 20`：阅读器导航控件；
- `--z-back-to-top: 30`：回到顶部浮动按钮；
- `--z-dropdown: 35`：搜索框快捷指令选单（`SearchCommandMenu`）、书架头部层叠容器（`.search-container` 与 `.shelf-head`）；
- `--z-header: 40`：全站顶栏（`AppHeader`）；
- `--z-tooltip: 50`：全局文字提示（`AppTooltip`）；
- `--z-popover: 60` / `--z-toast: 60`：气泡浮层（`AppPopover`、`DialogueSearchPopover`）与消息提示栈（`ToastStack`）；
- `--z-banner: 70`：系统更新横幅（`UpdateBanner`）；
- `--z-modal: 90`：通用模态对话框（`Modal.vue`）；
- `--z-gate: 100`：全站安全门禁大门（`GateView.vue`）。

### 2.6 现代 CSS 属性与选择器架构契约（Modern CSS Architecture）

- **`@property` 类型化自定义属性**：涉及平滑数值与渐变插值的 CSS 变量统一由 `@property` 注册（`--mask-left/right` 双滑块遮罩、`--shimmer-pos: <percentage>` 120Hz 骨架屏平滑微光、`--card-glow-color` 与 `--card-glow-size` 径向光晕平滑过渡）；
- **单源设计系统与禁止虚假防御（Single-Source & Zero Local Hex）**：除动态内联注入样式（如 `var(--mask-left, 0px)`）外，严禁在组件内部书写 `var(--name, #fallback)` 等硬编码兜底；全站除 `tokens.css` 外实现 0 十六进制散落；
- **过渡属性精确收敛原则**：纯色背景必须使用长写 `transition: background-color`，渐变背景过渡使用 `@property` 变量插值，严禁滥用 `transition: background` 或 `transition: all`；
- **全局基础动画集中声明**：`@keyframes spin`、`@keyframes pulse-ring`、`@keyframes pulse-fade`、`@keyframes shimmer` 等通用基础动效由 `main.css` 统一声明，严禁在各个业务 SFC 组件中重复手写私有 `spin` / `pulse` keyframes；
- **严禁 `<style scoped>` 同名覆盖 `@layer components`**：由于未分层 scoped 样式天然高于 `@layer`，业务组件内禁止以 `.btn`、`.form-label`、`.field-input`、`.field-group`、`.eyebrow`、`.kbd-hint` 等全局共享类名做静默局部覆盖；需要差异化变体时必须使用组件专属语义类名（如 `.chapter-eyebrow`、`.pass-label`、`.slug-input`）；
- **原生 CSS 嵌套三层深度定律**：全站 SFC 仅允许最大 3 层嵌套（`Block -> Element -> State/Modifier`），锁死特异度权重；
- **`:has()` 状态去胶水代码**：优先使用 `:has()` 接管子元素联动（`body:has(dialog[open])` 原生锁屏、`.field:has(input:focus-visible)`、`.card:has(:checked)`），杜绝维护冗余的纯样式响应式状态；
- **CSS Anchor Positioning 越界自适应翻转**：浮层越界翻转统一采用标准关键字策略（`position-try-fallbacks: flip-block, flip-inline`）；非对称或特殊方位翻转可按需在组件局部通过 `@position-try` 扩展（完整落地范式查阅 `docs/CSS_RADAR.md` §2.8）；
- **现代双引擎基线与 `@function` / `if()` 规范（Chromium 139+ & Safari/iOS 27.3+，不考虑 Firefox）**：
  - 全站 OKLab 混色优先使用 `tokens.css` 定义的 `--mix(--color, --pct, --base: transparent)`（内部委托 `color-mix(in oklab, ...)`），禁止为简单 `clamp()` 额外套壳冗余函数；局部复杂重复拼装（如 `ReaderBubbleOverlay.vue` 的 `--reader-bubble-glow()`）可按需定义局部 `@function`；
  - 单属性响应式、暗色与无障碍减动效分支（如 `--target-size`、`.grid-2`、`AmbientWatermark`、`ReaderTopBar`、`AppButton`、`AppProgressBar`）优先使用内联 `if(media(...))` / `if(supports(...))`，多属性成组条件仍保持标准 `@media` / `@supports` 块；
  - Safari 27.3 仍未支持的特性（`text-fit`、`row-rule`、`::scroll-marker`、`interpolate-size`、`popover="hint"`、`@container anchored`）维持原有渐进增强兜底。

---

## 3. 核心组件架构与变体规范（Component Architecture）

### 3.1 弹窗与浮层分层（Modal & Floating Hierarchy）

1. **通用业务弹窗（`Modal.vue`）**：
   - 变体属性 `variant="paper" | "reader"`：`paper` 为典藏纸张亮色主题，`reader` 为阅读器暗室模式（深底、无亮白水印、高对比焦点环）；
   - 尺寸属性 `size="sm" | "md" | "lg" | "xl"`（适配简单确认至多字段大面板）；
   - 水印开关 `watermark: boolean`（纸间默认开启，暗室默认关闭）；
   - 架构基建：基于 HTML5 原生 `<dialog>` 顶层渲染体系（Top Layer）与原生无障碍焦点陷阱，辅以 `<Transition>` 保持淡出平滑度；
   - 交互契约：支持 `closeOnBackdrop`、`closeOnEsc`、`showCloseButton`、`preventClose` 与 `ariaLabel`，阻止关闭时触发 `is-shaking` 优雅微弹反馈；变动批处理中（`preventClose: true`）底层自动注入 `beforeunload` 原生离页防护（带 `event.returnValue = ''` 跨浏览器规范对齐）；
   - 变动防逃逸协同：所有破坏性或异步变更弹窗（画页重订/追加/元数据保存/章节删改）统一接驳 `:prevent-close="isPending"`，底部取消按钮禁用，表单区应用 `.is-submitting` / `.is-saving`（`pointer-events: none; opacity: 0.7;`），函数入口统一注入顶层防重入守卫；
   - 焦点归还：关闭后自动将光标送回触发源（遵循 WCAG 2.1 2.4.3 Focus Restoration）；
   - 声明式指令：关闭按钮原生挂载 `:commandfor="dialogId" command="close"`，并监听原生 `command` 事件；
2. **系统安全门禁（`GateView.vue` & `src/components/gate/`）**：
   - 根级 Zero-DOM 物理隔离大门（未鉴权时应用骨架与阅读器物理 0 挂载），三态表单（口令/首次认领设 PIN/已认领输 PIN）模块化收敛；会话凭据 `sessionStorage` 暂存自愈，移动端切屏误刷 0 掉态；
3. **轻量浮层与 Popover（`AppPopover.vue` / `AppTooltip.vue`）**：
   - 基于 HTML Popover API + CSS Anchor Positioning（`anchor-name` / `position-anchor`）构建（Chromium 139+ & Safari 27.3+ 双引擎原生支持，已移除过时 `@supports not (anchor-name: ...)` 绝对定位回退）；
   - 触发器原生扩展 `commandfor` 与 `command="toggle-popover"`，保留 `@container anchored` 小三角翻转渐进增强与 WCAG 1.4.13 悬停安全桥（Hover Bridge）保护。

### 3.2 矢量图标单源契约（Unified Iconography）

- 全站图标统一收敛至 `src/components/icons/`（如 `IconClose.vue`, `IconCheck.vue`, `IconArrowLeft.vue`, `IconBookmark.vue`）；
- 所有图标原子组件基于 `BaseIcon.vue`（规范 `size="1em"` 与 `viewBox="0 0 24 24"`）；
- 静态场景直接 `import { IconXxx }`，动态场景用 `<AppIcon :name="..." />`，不要在单个组件里堆 `v-if/v-else-if` 切换图标；
- 严禁在模板中内联书写未封装的 SVG 或 Unicode 字符。

### 3.3 视口渲染性能与预算（Rendering Budget）

- **书架 48 图预算（Shelf 48-Cover Budget）**：首页每本漫画包含 4 张展示封面（1 主封面 + 3 叠牌封面），采用 12 本/批（严格对应 12 × 4 = 48 张封面图）的增量渲染机制（VueUse `useIntersectionObserver` 监听底部哨兵）；
- **详情页 48 页切片（Detail Index Chunking）**：详情页缩略图按 48 页增量展开，避免千页巨作一次性阻塞主线程；
- **Canvas 重绘防抖（Canvas Redraw Debounce）**：Canvas 卡片采用 `redrawKey` + 80ms 防抖调度，消除高频进度重绘带来的掉帧；
- **响应式阶梯封面（Responsive Stepped Covers）**：封面与缩略图遵循 `Cover Dimension Budget`（720px 物理基线）；多阶分发严格遵循 `srcset`（`360w`, `720w`）+ `sizes` 规范，**严禁只写 `w` 漏写 `sizes`**（防浏览器默认 100vw 拉取超大图）。在双阶梯架构下，全站封面统一采用保守低估规范 `sizes="(max-width: 680px) 120px, 240px"`，避免使用 `sizes="auto"`（因现代 2x/3x 高密屏会放大物理像素需求至 400~500px+ 从而全量越级拉取 720w 原图，反噬移动端与首屏加载速度）。

### 3.4 现代进度条与拟真加载体系（Progress Bar System）

- **统一原子组件（`AppProgressBar.vue`）**：收敛全站进度条形态（`track` 3px 药丸槽 / `line` 3px 贴边细线 / `gauge` 6px 标尺槽）；
- **原生 CSS 驱动（`progress()`）**：以 CSS Custom Property `--progress: 0~1`、`--value` / `--max` 驱动 GPU 合成层 `transform: scaleX(progress(var(--value, 0), 0, var(--max, 100)))`，Chromium 138+ 与 Safari 26+ 双引擎原生就绪，实现零 JS 变换计算与零 Reflow 开销；
- **高精亚像素截断（Subpixel Truncation）**：向 `--progress` 与 `scaleX()` 注入浮点数时统一截断保留至 4 位小数（0.0001 精度），在 4K 宽屏下亚像素误差低于 0.38px，彻底消除 16 位 IEEE 754 浮点噪点对 DOM 与 CSS 变量的污染；
- **未达终态不进位法则（Non-terminal Floor Clamp）**：全站进度百分比计算严格收敛于 `@/utils/progress`；当且仅当任务实际就绪（`current >= total`）时才允许返回 100%，进行中（`current < total`）一律封顶 99%，杜绝“显示 100% 却少一页未完成”的认知撕裂；
- **拟真未定态（Indeterminate Mode）**：结合 `--ease-progress`（`cubic-bezier(.08, .81, .29, .99)`）与关键帧实现先快后慢的心理学非线性进度模拟，彻底替代 JS 定时器伪刷新。

### 3.5 文本多行自适应截断与纸印气泡体系（Text Clamping & Paper Tooltip Architecture）

- **统一原子组件（`AppTextClamp.vue`）**：收敛全站单行/多行超长文本截断与悬停气泡提示；
- **行数预算准则**：
  - **书架卡片**：标题 2 行（`line-clamp-2`）、作者与页数严格 1 行（`line-clamp-1`），气泡呼出延迟拉长至 `350ms`（离开缓冲 `250ms`），杜绝光标漫游误触与卡片网格高低不齐；
  - **详情页卡片**：大标题 2 行、元数据网格（作品/登场人物/作者等）2 行截断，超长文案悬停显示气泡；长篇叙述（`description`）升级为内联手风琴折叠（`Inline Disclosure`，3 行折叠 +「展开全文 ▾ / 收起 ▴」），绝不使用半空浮层破坏书籍呼吸感；
- **零开销性能铁律（Zero-DOM & Zero-Listener Overhead）**：
  - 默认状态仅渲染原生语义标签，Tooltip 浮层节点延迟挂载（`lazy: true` 为全局默认），休眠状态 0 额外 DOM；
  - `AppTooltip.vue` 的 `window` 滚动与尺寸监听器仅在 `isVisible === true` 时按需挂载，休眠时监听器开销精确为 0，彻底免疫百张卡片滚动卡顿；
  - **JIT 纯按需测量架构（JIT Layout Measurement & Zero Forced Reflow）**：彻底废除挂载期（`onMounted`/`nextTick`）与无差别 `useResizeObserver` 对全量静态文本的无差别排版测量，实现首屏渲染 0 次 DOM 几何访问与 0 毫秒 Forced Reflow 阻塞；几何尺寸测量严格推迟至读者意图触发时刻（`pointerenter` / `touchstart` / `focusin`）；结合 Tooltip 的延迟生效评估（`Deferred Disabled Evaluation`），在 `delay` 结束时二次核验 `props.disabled`，并解耦 `props.disabled` 与 `props.delay === 0` 的逻辑判定，支持触控端 `touchstart` 显式唤起气泡，兼顾 0 掉帧与 0 误弹出；
- **物理分层与横向翻转对齐（Physical Separation & Dynamic Alignment）**：
  - **装饰与内滚物理分层**：根容器 `.tooltip__tip` 保持 `overflow: visible; padding: 0;`，保护 `::before`（45° 指示小三角）与 `::after`（WCAG 悬停安全桥）自由延伸而不被计入盒模型滚动范围；内部独立内容容器 `.tooltip__content` 承载 `padding` 与 `max-height + overflow-y: auto`，从底层杜绝短文本“幽灵滚动条”；
  - **横向碰撞箭头自适应**：浮层响应式监测几何相对位置（`actualAlign`），当视口边界触发 `flip-inline` 导致浮层向左翻转时，小三角自动从左端（`start`）动态翻转至右端（`end: right 0.85rem`），精准指向触发源；详情页 2 列网格右列天然支持 `:tooltip-align="end"` 默认端对齐。

### 3.6 通用微件胶囊体系（Universal Chip & Filter System）

- **统一原子组件（`AppChip.vue`）**：收敛全站标签、筛选切换器、计数胶囊与可移除微件；
- **多态无障碍渲染（Polymorphic ARIA Rendering）**：
  - 纯展示标签（如作品分类标签）默认渲染为极轻量语义 `<span>`；
  - 绑定交互事件（`@click`）、状态切换（`pressed !== undefined`）或显式声明 `interactive: true` 时，自动升格为 `<button type="button">`；
  - 状态切换模式下原生绑定 `:aria-pressed="pressed ? 'true' : 'false'"`，支持键盘焦点环与活动水墨态；
- **契约解耦与槽位优先**：
  - 支持 `count` 计数字段、`icon` 前置图标快捷声明；
  - 提供 `#prefix`、`#suffix`、`#count` 与 `#remove-icon` 精准插槽，便于扩展心形收藏态与展开旋转折叠箭头；
- **可删除胶囊闭环（Removable Chip）**：
  - `removable: true` 原生挂载无障碍关闭微按钮，点击触发 `emit('remove', event)` 并在底层强制 `event.stopPropagation()`，杜绝点击删除误触父级跳转。

### 3.7 统一按钮体系（Unified Button Architecture & AppButton）

- **单一真相源（`AppButton.vue`）**：全站通用操作、状态提交、二次确认与独立功能图标按钮的统一入口，严禁在业务组件中裸写原生 `<button class="btn btn-*">` 或手写 class 模拟按钮（ADR 0016）；
- **标准变体与尺寸契约**：
  - 六色变体：`variant="primary" | "secondary" | "ghost" | "soft" | "danger" | "success"`（严格映射 `tokens.css` 主色、墨色与状态色，支持 `block` 占满宽度）；
  - 规范四阶尺寸：`size="xs"` (28px) | `"sm"` (32px) | `"md"` (40px, 默认) | `"lg"` (48px)，触控区域结合移动端自适应收缩；
  - **图文与纯图标双轨 Loading 呈现**：纯图标按钮（`isIconOnly: true`）在 `loading: true` 时居中渲染 `.btn-spinner`；常规图文按钮在 `loading: true` 时将 `.btn-spinner` 前置作为 Prefix 图元，**无缝保留文本插槽 `<slot>` 内容**（自动阻断后缀图标），保证用户既能获得 Spinner 动效，又能清晰读取「正在重新装订…」、「保存修改…」等动态反馈文字；
- **多态渲染与跳转安全（Polymorphic ARIA Navigation）**：
  - 传入 `to` 时自动以 `<RouterLink>` 渲染；传入 `href` 时自动以 `<a>` 渲染（支持 `target="_blank"` 自动补齐 `rel="noopener noreferrer"`）；未提供时渲染原生 `<button>`；
  - **链接禁用态拦截铁律**：当处于 `disabled` 或 `loading` 状态时，多态链接自动挂载 `aria-disabled="true"`、`tabindex="-1"`，并在底层强制 `event.preventDefault()` + `event.stopPropagation()`，保持 DOM 节点稳定的同时彻底杜绝链接误触跳转；
  - **原生链接语义纯净律（Semantic Link Purity）**：多态链接严禁滥用 `role="button"` 覆写无障碍树语义，必须保持原生 `link` 语义，杜绝屏幕阅读器误报及缺乏 Space 键拦截引发的视口破坏性滚动（WCAG 2.1.1）；
- **单源图标与独立图标按钮（Icon Button Mode & Dead Import Elimination）**：
  - 支持 `shape="default" | "circle" | "square"`，结合 `icon="<IconName>"` 与 `iconPosition="left" | "right"`（默认 `'left'`）实现属性与插槽双轨制；
  - **形状与内容解耦律**：`shape` 仅控制几何轮廓（圆形/方块），内容模式由插槽与图标共同裁决，支持方块按钮携带自定义文本插槽的标准图文并存；
  - 纯图标模式下自动收敛为 1:1 宽高比与居中排布，开发环境运行时强校验 `aria-label` / `title`，杜绝读屏盲区（WCAG 4.1.2）；
  - **图标单源收敛定律**：通用按钮的前置/后置图标优先通过 `icon` 与 `iconPosition` 声明，禁止在组件层为了单一按钮图标冗余引入 `import AppIcon`，推动业务层消除无用导入（Dead Imports）；
- **阅览室暗室高对比度防御（Reader Dark Room Token Defense）**：
  - 支持 `theme="reader"`，在阅读器暗室背景（`--reader-bg`）下自动激活专属暗室 Token：
    `--reader-surface-strong`（暗室垫层）、`--reader-ink`（防刺眼高对比柔白文字）、`--reader-line-strong`（高对比边框）与 `--reader-surface-hover`（悬浮反馈），确保暗室幽灵按钮达到 WCAG AA 级（≥ 4.5:1）对比度标准，杜绝业务视图手写局部 CSS 补丁；
  - **特化组件最终收敛**：历史特化微件 `ReaderButton.vue`（沉浸阅读工具栏磨砂按钮）已物理删除，全面统一并入 `<AppButton theme="reader">`，实现全站操作按钮单一真相源（SSOT）。

### 3.8 核心输入与暂存分子组件（Molecule Components）

1. **门禁口令与凭据输入分子（`GatePasswordInput.vue`）**：
   - 收敛 `GateSecretForm.vue`、`GatePinForm.vue`、`GateClaimForm.vue` 三态门禁口令输入的单一真理源；
   - 内部封装 VueUse `useFocus` 实现自动对焦与移动端唤起；
   - 统一密码明文/密文切换小眼睛按钮（`IconEye` / `IconEyeOff`）与无障碍 `aria-label`；
   - 支持回车提交（`@submit`），杜绝各表单反复手写显隐状态机与 input 容器布局。
2. **画卷文件暂存区（`FileStagingDropZone.vue`）**：
   - 统一自建漫画（`CreateComicView`）、追加页面（`AppendPagesModal`）与全本重订（`ReplacePagesModal`）的画页暂存容器；
   - 双模输入：支持网页多图拖拽暂存与服务器本地目录就地扫描；
   - 集成 VueUse `useDropZone` 与 `useFileDialog`，内部内聚拖拽高亮态（`isOverDropZone`）；
   - 展示暂存总数、自然序号排序、首尾页码概要校验与批量一键清空。

### 3.9 顶层样式层级与 `@layer` 架构规范（Top-Layer `@layer` Architecture）

- **层级声明**：`src/styles/main.css` 顶层确立 `@layer reset, base, components, utilities;` 级联顺序；
- **组件样式上浮（`@layer components`）**：
  - 将跨弹窗和页面高频复用的表单控件（`.form-label`, `.field-group`, `.form-item`, `.drop-zone`）、顶栏徽章触发器（`.header-badge-btn`）、门禁表单（`.gate-form`, `.input-wrap`, `.gate-actions`, `.gate-error`）、收录表单与进度卡（`.import-form`, `.import-field`, `.import-submit-btn`, `.download-settings__row`, `.tooltip-icon`, `.upload-progress-card`）、画卷折叠卡与哨兵条（`.fold-card`, `.shelf-sentinel`）、搜索浮层与轻量退场过渡（`.search-popover`, `.search-popover-head`, `.kbd-hint`, `.fade-slide-*`）、单选卡片（`.radio-card`, `.path-hint`）、锚点指示小三角（`.anchored-arrow`）以及暗室磨砂显隐基座（`.reader-glass`, `.reader-hideable`）收敛至 `@layer components`；
  - 彻底拔除各业务组件中数百行重复编写的 scoped CSS 样板；
- **实用类上浮（`@layer utilities`）**：
  - 恪守 ADR 0021 反原子类膨胀原则，**不引入 `.flex` / `.items-center` / `.gap-2` 等单属性原子拼接类**；常规业务布局随 SFC 语义类走，仅将少数高频纯结构排版原语与排版辅助类收敛至 `@layer utilities`：`.cluster`（平衡折行胶囊组）、`.grid-2`（响应式双列栅格）、`.touch-target` / `.touch-target--y` / `.touch-target--y-after`（触控热区扩展）、`.scrollbar-none` / `.scrollbar-thin`、`.truncate` / `.line-clamp-*`、`.text-caption` / `.text-muted` / `.text-fit-shrink`（单行长标题自适应收缩，限 `ReaderTopBar` 等紧凑栏使用）；
  - 全局 `main.css` 保持**零死类**约束，未实际接入业务（且非 `:class` 动态拼接）的样式规则应及时清理，雷达文档仅保留参考示例；
  - **阅览室暗室样式域隔离**：阅读器（`Reader Room`）专属暗室样式保留在阅读器组件域内，不强行抽入全局 `main.css` 污染首屏包；
- **Scoped 样式安全保证**：
  - CSS `@layer` 规范中，未分层的样式优先级天然高于任何 `@layer` 声明。因此，各 Vue 组件中编写的特化 `<style scoped>` 规则在需要微调时可随时无侵入覆写 `@layer` 基线，无需借助 `!important`，兼具代码极简与特异性纯净。

---

## 4. 核心设计红线与避坑定律（Permanent Laws & Anti-Regression Anchors）

<a id="sec-13"></a>

### §13. Composable 顶层解构定律（Top-Level Destructuring Law）

- **根因**：Vue 3 模板对顶层变量会自动解包 `Ref`（Unwrap），但如果将 Composable 返回的整包对象传给模板（如 `setup() { return { state }; }` 模板中写 `state.prop`），会导致深层 Ref 解包失败，触发 `undefined is not a function` 或响应式断裂。
- **铁律**：**所有 Composable 的返回值必须在 `<script setup>` 顶层解构后直接绑定到模板或在脚本中使用**。
- **引用**：`AGENTS.md` Rule 5, `src/views/LibraryView.vue`, `src/views/DiscoveryView.vue`.

<a id="sec-12"></a>

### §12. 破坏性操作双重防护定律（Destructive Action Safety Gate）

- **根因**：单次点击直接删除/清空本地文件极易引发用户误触灾难。
- **铁律**：**所有破坏性操作（如「移除本地缓存」、「清空设备离线」）必须具备二次交互防护**：弹窗中明确展示删除范围与风险警示，强制勾选「我已了解此操作不可逆」后方可激活危险动作按钮。
- **在读断点防冲刷防护**：操作栏「从第 1 页开始」针对在读状态（`1 < lastRead < pageCount`）采用轻量公共 `Modal`（`size="sm"` + 朱砂数字强调）进行二次确认，防止误触冲刷读者已有阅读断点；未读与已读完状态则直接开卷，免除无意义打扰。
- **引用**：`docs/agents/frontend.md`.

<a id="sec-08"></a>
<a id="sec-09"></a>

### §08/§09. 多章节全局页码与目录切片体系（Multi-Chapter Global Indexing & Route Slicing）

- **体系架构**：
  1. **全书页码拍平**：多章节漫画在底层拍平为单一大书（`1..page_count`），每页元数据记录所属 `chapter_id` 与 `chapter_index`；
  2. **详情页章节目录化**：详情页只呈现「章节目录」网格，点击具体章节进入子路由（`/comic/:src/:id/chapter/:cid`）查看该话缩略图；
  3. **阅读器全局统揽**：阅读器、封面生成、以图搜图与本地缓存始终基于全局页码，保证跨话阅读零摩擦过渡。

<a id="sec-21"></a>

### §21. 全局 View Transitions API 安全边界（View Transitions Safety Boundary）

- **铁律**：
  1. **全屏路由过渡仅限跨页面跳转**（书架 ⇄ 详情 ⇄ 章节 ⇄ 阅读器）；
  2. **严禁在阅读器内部翻页、切话或 HUD 显隐时触发 `startViewTransition`**（彻底杜绝微任务调度抢占导致的 `AbortError` 崩溃）；
  3. 所有 `document.startViewTransition` 调用必须显式捕获并静默处理 `ready`、`finished`、`updateCallbackDone` 的 Promise 异常；
  4. **WebKit / iPadOS 路由过渡超时防卫（Safe Timeout Race Guard）**：在全局解析守卫（`router.beforeResolve`）中对 `startViewTransition` 必须绑定 `safeResolve` 与 350ms 严格超时竞速；针对 WebKit Level 2 对象传参（`{ update, types }`）做降级兼容（若 WebIDL 无法识别对象则回退至纯函数回调），并在 `finally` 中严格清理定时器句柄，杜绝移动端连续翻章导致导航无限挂死；
  5. **过渡实例生命周期兜底**：必须同时捕获 `transition.updateCallbackDone` 与 `transition.finished`，即便捕获帧渲染被浏览器底层中断，亦能安全退出过渡态。

<a id="sec-31"></a>

### §31. 矢量图标单源收敛定律（Unified Iconography Law）

- **铁律**：严禁在模板中书写 Unicode 伪图标字符（`✕`, `✓`, `×`, `⋯`, `←`, `→`）或散落手写内联 `<svg>`；统一基于 `src/components/icons/` 扩展原子图标。

<a id="sec-50"></a>

### §50. 全站弹窗与暗室主题隔离（Modal Variants & Theme Isolation）

- **铁律**：业务功能弹窗全面收敛至 `Modal.vue`（通过 `variant="paper" | "reader"` 与 `size` 变体控制），禁止在阅读器内手写独立遮罩导致亮色穿透与视觉割裂。

<a id="sec-51"></a>

### §51. 阅读器滚动驱动动画双轨架构（Dual-Track Scroll Architecture）

- **架构契约**：
  1. **A 轨（GPU / CSS Scroll-Driven）**：利用 `scroll-timeline`、`view-timeline` 与 `timeline-scope` 由合成器线程 120Hz 驱动顶部进度条与页面进场纸质微动；
  2. **B 轨（Vue Reactivity / JS Composable）**：利用 `useReaderNavigation` 结合 `requestAnimationFrame` 节流调度本地进度持久化（`useLastRead`）与相邻画卷后台预热（`preloadAround`），消除高频 DOM 读取引起的 Layout Thrashing。

<a id="sec-52"></a>

### §52. 视图轻量化与装配树编排（View Thinness & Assembly Tree Law）

- **铁律**：`src/views/*.vue` 单文件脚本严格 ≤ 150 行，只负责顶层生命周期编排与装配树挂载；核心业务状态机下沉至 `src/composables/`，复杂子视口与交互横幅抽离为专职子组件（如 `ReaderViewport.vue`, `ReaderChapterBanners.vue`）。

<a id="sec-53"></a>

### §53. 卷末归档专匣与双分区抽屉架构（Shelf Archive Drawer & Read Deemphasis Architecture）

- **分桶与排序契约**：书架仅在「最近收录（未读优先）」默认排序下执行两层分桶（案头未读藏书区 `activeComics` 独占主书架，卷末已读书卷移入底部的归档专匣 `completedComics`）；在切换为按标题、页数、本地完整度时保持纯粹字典序单一网格；
- **卷末归档专匣（Archive Drawer）**：
  1. **语义化 Disclosure 按钮**：抽屉标题栏为语义化 `<button type="button" class="archive-drawer-header">`，标配 `:aria-expanded="archiveOpen"` 与焦点环，告别无障碍不可达的 `div` 点击反模式；
  2. **绝对断绝幽灵焦点（Ghost Focus Elimination）**：抽屉主体容器配置 `:inert="!archiveOpen"` 并在 CSS 中配合 `visibility: hidden; transition: visibility ...`，确保闭合状态下读者键盘 Tab 键或读屏器直接越过收拢抽屉，杜绝在不可见卡片上迷航；
  3. **智能感应展开**：当书架全部书目均已翻阅完毕（`allCompleted`）时，抽屉默认自动展开，无需读者多余手动拉开；
- **微降权质感**：归档抽屉内卡片应用克制的微降权（`opacity: 0.88; filter: grayscale(0.08)`），并在读者悬浮或聚焦时平滑还原为 100% 彩色与不透明度，兼具典雅书脊陈列感与新鲜阅读重心。

<a id="sec-54"></a>

### §54. 阅读器末页接卷推荐架构（Reader End Next Reads Architecture）

- **视口真实触达感知**：严禁在 `onMounted` 钩子中盲目将作品标记为「已读完」；必须使用 VueUse `useIntersectionObserver` 监听末页卡片容器（`cardEl`），仅当读者真正滚动至书末并进入视口后才触发完成事件；
- **暗室多端响应**：桌面端采用三联卡片网格，移动端（≤680px）采用垂直图文列表排列（封面在左、书名作者在右、右侧附详情入口），兼顾单手点选便捷性与一屏紧凑呈现；底部统一提供「回到详情」与「返回书架」双向离开出口；
- **触控安全与双向出口**：详情辅助按钮通过 `::before` 伪元素扩展至 ≥ 44×44px 物理判定热区，与大卡片直接开读解耦；底部统一提供「回到详情」与「返回书架」双向离开出口；
- **阅览室暗室按钮对比度防御（Reader Dark Room Button Isolation）**：阅读器暗室背景（`--reader-bg`）与全站默认浅色模式隔离。全站通用的 `.btn-ghost`（浅色模式下为近黑墨色文本）在暗室环境下会与纯黑底色混为一体导致完全不可见；末页操作统一使用 `<AppButton theme="reader">`（基于 `--reader-ink`、`--reader-surface-strong`、`--reader-line-strong` 与悬浮态 Token），确保达到 WCAG AA 级（≥ 4.5:1）无障碍可读性。

<a id="sec-55"></a>

### §55. 画卷折叠架与尺寸插值动效架构（Collapsed Thumbnail Rack & Size Interpolation Architecture）

- **滚动逃逸根治**：页面索引与书架网格彻底废除长距离 `useIntersectionObserver` 引起的贪婪无节制自动追加，避免读者在浏览时纵向滚动条持续失控伸长；
- **尾格余量折叠卡与单源焦点**：
  1. **页面索引（PageIndexGrid）**：超出首屏预算的画页在网格末尾以独立的 `.page-fold-card`（保留 `.page-tile-overflow` 兼容）收纳卡呈现，视觉与交互与书架函套卡对齐；为保持约 `120×166px` 窄缩略图格内零拥挤与零行高畸变，折叠卡内仅保留单个主步进按钮「再展开 N 页」，将「展开全部」与「收起画卷」统一收敛至底部 `.page-sentinel` 控制条（两者职责正交、零重复控件），面对超大画卷接入 `DEFAULT_LOAD_ALL_CAP = 120` 顶线保护；严禁以透明蒙层盖死最后一个内容画页，彻底杜绝 DOM `RouterLink` 幽灵焦点与读屏语音冲突；
  2. **书架网格（ComicGrid）**：未展开藏书在网格末尾以函套收纳卡（`.shelf-fold-card`）呈现，严格采用 `var(--radius-3)` 与 26rem 最小高度，彻底根治单卡成行时的断层塌陷；全部展开后底部呈现 `.shelf-sentinel` 单按钮收整书架；
- **尺寸插值与溢出标签顶层浮层演进（interpolate-size & Overflow Tag Popover）**：
  1. **尾部归档抽屉插值**：位于书架尾部、不推挤复杂图形卡片的归档专匣（`.archive-drawer-body`）采用 `interpolate-size: allow-keywords; height: 0 ⇄ auto;` 实现平滑展开，并通过 `@supports not` 降级；
  2. **溢出标签顶层浮层升维（Zero-Reflow Popover）**：标签栏次级溢出标签彻底拔除在主干流中推挤整架卡片的尺寸插值机制，全面收敛为基于 HTML Popover API 与 CSS Anchor Positioning 的 `AppPopover` 顶层浮层；视口高度与下游网格保持绝对静止（0 像素推移、0 几何重排），从根源杜绝 144Hz 高刷屏与核显上的 GPU 合成器卡顿；
  3. **无障碍焦点归还与操作闭环（WCAG 2.4.3 Focus Restoration & Loop Closure）**：次级浮层关闭后自动通过 `nextTick` 归还焦点至触发胶囊；当激活次级标签时，外露触发胶囊显式呈现 `:pressed="true"`，浮层头部提供置顶清除入口与「当前在看」微标，彻底消解“选择墙”找回成本；
  4. **常驻合成层与滤镜瘦身铁律（Zero Idle VT Footprint & De-blurred Stamps）**：网格卡片禁止常驻绑定静态 `viewTransitionName`（仅在激活/点击目标上动态挂载 `comic-cover-active`），避免 Blink 为全架数十张卡片在位移时维护独立合成快照图层；大面积位移重排的微标印章（`.id-stamp`、`.match-stamp`、`.reading-stamp`）严禁滥用 `backdrop-filter: blur(...)`，改用高感知半透明墨色背景（`color-mix(in oklab, var(--ink-0) 88%, transparent)`）配合微阴影，彻底消除低配核显与软解模式下的每秒数千次高斯模糊重采样卡顿；吸顶栏增加 `contain: layout style; isolation: isolate;`，全屏水印增加 `contain: strict; will-change: opacity;`；
- **网格长列表禁绝 `<TransitionGroup>`（No TransitionGroup on Mass Grids）**：书架（`comic-grid`）、画页（`page-grid`）与章节目录（`chapter-grid`）等大容量动态网格全面废除 `<TransitionGroup>`（及其遗留的 `.leave-active` 绝对定位反模式），统一采用原生标准 `<div>` 容器 + 现代 CSS `@starting-style` 合成器补间，彻底杜绝 FLIP 算法与 render 阶段子节点连环 `getBoundingClientRect` 测量的强制同步重排；
- **触控靶心底线与防迷航回滚**：
  1. **移动端 WCAG 2.5.5 与折叠卡片防畸变**：在 `max-width: 680px` 下，所有折叠步进与全量展开按钮保底 `min-height: var(--control-md)`（44px）；窄画页折叠卡保持 `aspect-ratio: 3 / 4.15` 单按钮排布，次级操作（展开全部与收起画卷）统一由 `.page-sentinel` 底部控制条承载，根治画页网格行高畸变；
  2. **视口锚点自愈与动效无障碍（Reduced Motion Adaptation）**：点击收起时通过 `@/utils/is` 的 `prefersReducedMotion()` 探测读者系统动效偏好，在开启减少动效时以 `behavior: 'auto'` 瞬间就位，关闭时以 `behavior: 'smooth'` 平滑回退至网格顶部锚点，兼顾防迷航与前庭功能障碍读者的视觉舒适度。

<a id="sec-56"></a>

### §56. 来源导航单一真理源与收录工作台解耦架构（Source SSOT & Provider Ingest Decoupling Architecture）

- **双层嵌套 Tab 根治与单一真理源（Single Source of Truth）**：
  1. 彻底废除 Hero 内部 `ImportPanel` 自主维护的 `.panel-tabs` 与全局 Header 来源导航冲突的“嵌套选项卡”（Tab-in-Tab）反模式；
  2. 确立 `activeSource = computed(() => route.query.source || '')` 为全局唯一驱动源。各站点 Provider 与通用书架彻底解耦；
- **全景视图与单源工作台分治**：
  1. **全部视图（All View, `/?`）**：Hero 回归优雅的单栏典藏大片版式（`hero--single`），不常驻收录输入框，聚焦于书房精神 lede、三项统计指标与阅读氛围；在统计区下方提供轻巧典雅的「录入新卷：`[+ 禁漫] [+ 哔咔] [+ 本地]`」导航胶囊，点击顺滑切入对应源专属工作台；
  2. **单源视图（Provider View, 如 `/?source=jm`, `/?source=picacg`, `/?source=local`）**：Hero 右侧专精呈现对应站点的收录/扫描面板（`.is-source-locked` 单列紧凑编排），隐藏内部多余 Tab，消除中屏视口（961px~1180px iPad 横屏）的双列轨道冲突（664px 刚性下限溢出）；
- **操作自由度与逃生通道闭环（Escape Hatch）**：
  1. 单源模式下在 Hero 左上方显式提供 `〔 ← 返回全部藏书 〕` 面包屑路由锚点，避免用户因过滤后无处退回产生被劫持感；
  2. 移动端折叠抽屉严格声明 `:inert="!isDesktop && !isMobileExpanded"` 并配合 `visibility: hidden` 过渡，彻底根除不可见隐藏表单与按钮引发的无障碍幽灵焦点（Ghost Focus）；
  3. 移动端快捷药丸严格遵守 WCAG 2.5.5，保底 `min-height: 44px;` 触控物理判定区。

### <a id="sec-57"></a>§57 条漫无缝拼接与自适应画卷架构（Webtoon Seamless Stitched View & Floating Pill Architecture）

- **业务背景与物理割裂根治**：
  条漫（韩漫/国漫/Webtoon）在创作源头为单一连续垂直长卷，但在分发与收录时被切片成离散图片（如 3200px + 1912px）。若沿用普通分页漫画的行内装订页脚（`<footer class="page-footer"><span>021</span></footer>`）、页间外边距（`padding-top: var(--reader-gap)`）与单页阴影（`box-shadow`），原本连续的画格、衣服折痕与对白气泡会被硬生生腰斩截断。
- **排版硬约束防撕裂（Constraint Guard）**：
  1. 切片高度往往极不规律，若按「适应高度（fit: height）」缩放会导致相邻切片宽度失配并产生横向错位。系统在开启无缝模式（`seamless === true`）时强制锁定为「适应全宽（`fit: 'width'`）」且「单列呈现（`pagesPerView = 1`）」；
  2. 设置面板中相应互斥项呈现为禁用态并挂载朱砂微标（`〔 条漫已锁定单页全宽 〕`），避免冲突。
- **亚像素微咬合与零缝咬合（Micro-Overlap）**：
  1. 对非首图施加 `margin-top: -1px` 微咬合，彻底消除高 DPR 视网膜屏与浏览器缩放（125%/150%）下的浮点舍入背景漏缝；
  2. 物理拔除行内占位页脚，剥离阴影并去除进场位移动画，确保滚动平滑顺畅。
- **浮动画卷页标（Floating Page Pill）**：
  1. 替代行内页码，采用视口右下角半透明水墨胶囊（高不透明度半透明纯色背景 `var(--reader-scrim)` 加微投影，彻底移除高频滚动期间 GPU 高斯模糊滤镜开销 + 单源等宽字体 `021 / 045`）；
  2. 滚动时感应淡入（`opacity: 0.92`），停止滚动 1.5 秒后静默淡出；呼出全局 HUD 时主动隐退，杜绝视觉冲突；内置 `role="status"` 与 `prefers-reduced-motion` 契约。
- **单本偏好记忆与智能启发感知（Per-Comic Overrides & Heuristics）**：
  1. 本地持久化单本阅读偏好（`comic-shelf:reader-overrides:v1`），维护严格的单本与全局基线状态机隔离，单本偏好决不反向污染全局用户默认；
  2. 引入 `MAX_OVERRIDES = 100` 的 FIFO/LRU 驱逐策略，防止本地存储无界膨胀；
  3. 首次进入尚未配置偏好的漫画时，若标签命中 `条漫` / `韩漫` / `Webtoon`，自动默认启用无缝拼接，读者开箱即享沉浸长卷。

### <a id="sec-58"></a>§58 万级书库流式分页、阅读状态分段胶囊与安全刹车系统（Large-scale Paginated Shelf, Segmented Reading Status & Safety Brake System）

- **业务背景与架构升级（承接 ADR 0015）**：
  藏书规模迈入万级后，全量下发导致传输风暴与前端卡顿；读者在浏览过程中反复手动点击「再看 12 本」割裂感强烈；阅读状态原仅有「只看已读」，缺少「只看在读」，且布尔开关并列容易造成交集为空的非预期白屏。
- **阅读状态单选收敛（Segmented Reading Status）**：
  1. 彻底废弃「只看已读」与「只看在读」的多布尔并列反模式，收敛为互斥的**三态分段胶囊（SegmentedTabs）**：`[ 全部 | 在读 | 已读 ]`（`readingStatus: 'all' | 'reading' | 'completed'`）；
  2. 「只看喜欢」保持为正交独立的偏好微件，互不干扰；
  3. 状态通过 URL Query（`?status=...&favorite=...`）双向同步，刷新或从详情页回跳时无损还原。
- **阈值流式展开与安全刹车（Safety Brake）**：
  1. 前 5 批（共 60 本 / 240 张封面图）由 `useIntersectionObserver` 触底哨兵自动无感平滑加载，读者滚动即加载，彻底消除点击阻滞；
  2. 达到 60 本安全阈值后，主动触发**安全刹车**：暂停贪婪滚动，在网格末尾露出折叠函套卡，提供「继续向下探索 24 本」与「展开全部」的主动掌控权，同时确保底部的卷末归档专匣（已读完作品）可平滑触达；
  3. 全量展开设定 240 本安全上限（Safety Cap），彻底杜绝万级图片导致移动端标签页 OOM 崩溃闪退。
- **识图穿透与跨端同步闭环**：
  1. 以图搜图命中历史藏书时，通过 `/api/library?ids=...` 精准定向拉齐，杜绝分页导致的“搜得出但看不见”历史断层；
  2. 跨端 SSE 事件（增删本子、重装订）联动刷新首屏切片与全貌统计（Facets），保持多端一致。

### <a id="sec-59"></a>§59 纸室离线模式与端侧自愈流水线架构（Offline-First Resilience & Reconciliation Pipeline）

- **业务背景与架构升级（承接 ADR 0005 决议 3）**：
  传统 PWA 缓存静态资源后，由于书架首屏和详情页强依赖 `/api/library` 远端接口，一旦断网便陷入白屏空架或强退首页；粗暴在 Service Worker 缓存 API 又会因缺乏鉴权头隔离导致多租户数据泄露与权限穿透。
- **端侧元数据持久化与 0ms 水合（IndexedDB SWR）**：
  1. 建立轻量 `comic-shelf-meta` IndexedDB 引擎，书架快照（`shelf_${userId}`）与漫画详情（`${userId}:${source}:${sourceId}`）按用户身份物理分区；
  2. 漫画详情内置 200 本 LRU 淘汰机制，杜绝端侧存储无限膨胀；
  3. 冷启动或断网时 0ms 水合 IndexedDB 快照，网络请求失败时不破坏已有 DOM，平滑展示「〔 纸室离线模式 〕」暗印状态；
  4. 彻底废弃常态工具栏的「只看离线」手动开关，全面收敛为静默离线接管（Zero-Toggle Offline Resilience）：断网时由后台自动触发快照呈现与离线模式提示，消弭在线状态下的交互割裂。
- **全链路离线漫游与水墨缺页骨架**：
  1. 详情页与章节页在离线断网时自动降级读取 IndexedDB 详情或概要占位（`createPlaceholderDetail`），彻底拔除 `router.replace('/')` 强退首页逻辑；
  2. 阅读器未下载画页展示典雅的「〔 画页未离线缓存 〕」水墨纸印骨架（`.page-error.is-offline`），拒绝原生破图图标。
- **离线记账与联网自愈回写流水线（Reconciliation Pipeline）**：
  1. 离线翻页进度（`useLastRead`）与喜欢变动（`FavoriteButton`）打上当前 `userId` 签名并自动暂存至本地 `offline_actions` 事务队列，UI 保持瞬时乐观响应；
  2. 由 `App.vue` 顶层统一挂载的 [`useOfflineSync`](src/composables/useOfflineSync.ts) 监听 VueUse `useNetwork().isOnline`；
  3. 网络重连时执行身份校验（`item.userId === currentUid`），安全批量回写后端 SQLite 并触发 SWR 后台静默刷新。

### <a id="sec-60"></a>§60 排版作用域双轨制、存量基线静默自愈与透明化设置架构（Dual-Scope Reader Preference, Stale Baseline Healing & Transparent Settings Architecture）

- **业务背景与痛点根因**：
  为防范条漫（Webtoon）反向污染日漫基线引入单本独立偏好（`overrides`）后，因阅读器设置面板仅在阅读时唤起，`activeComicKey` 恒为真，导致用户在此所做的任何调节只能落入单本字典，全局基线 `stored` 在 UI 上沦为死锁黑盒。存量设备若因历史漏洞写入了 `fit: 'width'`，后续所有新开的普通日漫均会被强制以宽度适配展示，用户误以为“设置不生效”，产生强烈的割裂感与不透明感。
- **作用域双轨制交互规范（Dual-Scope UI Model）**：
  1. 阅读设置面板顶部设立分段切换胶囊：`[ 📖 本作偏好 ]` 与 `[ 🌐 全局默认 ]`（集成原子矢量图标 `IconGlobe.vue`）；
  2. **智能感知与状态指示**：本作偏好胶囊动态标注当前状态（`条漫` / `已自定义` / `跟随全局`），并搭配上下文感知提示条说明修改所影响的范围；
  3. **即改即分离（Detached on Edit）**：本作处于继承态时，修改任意排版项立即为本作生成专属偏好，底部常驻「恢复跟随全局」操作通道，随时可一键撤销；
  4. **所见即所得实时联动（Live Viewport Sync）**：读者在「全局默认」标签下修改配置时，若当前漫画处于继承状态，视口画卷立即实时响应，实现所见即所得；
- **存量设备一次性静默自愈（Baseline Healing Pipeline）**：

### <a id="sec-61"></a>§61 高刷 144Hz 极速性能治理：捕获缝隙瞬时归零、CSS @starting-style 声明式进场与 2D/3D 按需升维（144Hz Zero-Reflow Pipeline, In-Flight Pre-Capture Scroll & Lazy 3D Elevation）

- **业务背景与 144Hz 显卡瓶颈复盘（Trace-20260911）**：
  在配备 144Hz 高刷屏幕与较弱集成显卡的终端上，单帧渲染预算从常规 60Hz 的 16.67ms 骤降至极其严苛的 **6.94ms**。任何超过 7ms 的主线程强排或 GPU 片元滤镜着色，都会造成肉眼可见的卡顿顿挫。经 Chrome DevTools MCP 性能火焰图与 4x 降速洞察，系统定位出三大性能黑洞：
  1. **跨页面路由推进 209ms 同步重排**：Vue Router 同步滚顶在新组件挂载未排版时调用 `window.scrollTo`，触发整屏新视图强制重排；
  2. **书架分类标签切换 168ms FLIP 布局抖动**：Vue `<TransitionGroup>` 在 30+ 张卡片上循环读取 `getBoundingClientRect` 与 `getComputedStyle`；
  3. **首屏吸顶栏 57ms 几何重排**：`AppHeader` 初始化时 `useScroll` 强读 `scrollLeft` 与 `clientWidth`。
- **捕获缝隙瞬时归零架构（In-Flight Pre-Capture Instant Scroll）**：
  1. 在保留全局 View Transitions 丝滑推进质感的前提下，于 `router.beforeResolve` 的 `performUpdate` 回调入口（此时旧视图已由浏览器生成离屏 GPU 纹理冻结在屏幕上，新视图尚未开始挂载）执行 `window.scrollTo({ top: 0, behavior: 'instant' })`；
  2. 结合模块级 `hasPreScrolled` 锁，`router.scrollBehavior` 探测到后直接返回 `false`，0 几何属性读取，**209ms / 134ms 强制重排彻底清零**；
  3. 新视图挂载即处于原点，`::view-transition-new(root)` 截取的新页面无撕裂、无位移畸变。
- **CSS `@starting-style` 声明式动效与闲置 2D / 交互 3D 按需升维（Lazy 3D Elevation）**：
  1. 彻底废除 `<TransitionGroup>` 包装，回归原生标准 `<div class="comic-grid">`，切断 Vue 运行时在 render 阶段无条件轮询 `getBoundingClientRect` 与离场 `getComputedStyle` 的隐式重排机制；
  2. 采用现代 Baseline 2024 标准 CSS `@starting-style` 与 `transition-behavior: allow-discrete`，卡片筛选入场直接由浏览器合成器线程执行 GPU 硬件补间，离场直接剔除，**筛选切换 Forced Reflow 彻底归零（0ms）**，消除 DevTools 中所有掉帧警告；
  3. 卡片常态下剥离昂贵的 `perspective: 60rem` 与 `.deck-leaf` 的片元着色器 `filter: saturate() brightness()`，以高性能原子色彩混合 `color-mix` 替代；仅在读者鼠标悬停（`:hover`）或触碰聚焦时激活 3D 透视折叠，将 GPU 每一帧常驻 3D 纹理开销压减为 0。
- **IntersectionObserver 隐形双哨兵边缘感知（Zero-Reflow Sentinels）**：
  在吸顶导航列表前后嵌入 1px 透明哨兵节点（`sentinelStartEl` / `sentinelEndEl`），通过 VueUse `useIntersectionObserver` 异步感知边缘可见性，彻底剔除 `useScroll` 与 `useResizeObserver`，**首屏 57ms 强制重排彻底归零**。

### <a id="sec-62"></a>§62 阅读器台词对白气泡呼吸高亮与直达定位架构（Breathing Bubble Overlay & Dialogue Direct-Jump Architecture）

- **业务背景与设计隐喻**：
  读者在全站通过台词全文检索（SQLite FTS5 + Trigram）定位经典台词时，需要从命中结果直达阅读器具体页码（`?page=42&bubble_box=0.1,0.2,0.3,0.4` 或 `?page=42&highlight_bubble=1`）。系统在此对白分镜位置呈现纸间专属的**朱砂金墨呼吸高亮气泡**（`ReaderBubbleOverlay.vue`），重现传统书房典籍批注中“朱砂圈点”的温润墨印质感。
- **排版几何锚点与零黑边偏移（Aspect-Ratio Lock Frame & Zero Letterbox Drift）**：
  1. 气泡归一化坐标 `[ymin, xmin, ymax, xmax]` ∈ [0, 1] 以漫画原图实际像素为基准；
  2. 在 `ComicPageImage.vue` 底图解码后，动态注入真实物理宽高比 `:style="{ aspectRatio: naturalRatio }"` 并设为 `display: block; width: auto; height: auto; max-width: 100%; max-height: 100%`；
  3. `ReaderViewport.vue` 中 `vertical-paged` 与 `horizontal` 模式将底层 `img` 设为 `width: 100%; height: 100%`，确保外层 `.comic-page-img-frame` 与 `img` 边界绝对贴紧，百分比定位彻底与外层视口 Letterbox / Pillarbox 留白解耦，在任何模式与屏幕高宽比下实现 0 像素误差咬合。
- **时序同步与加载期防夭折门禁（Image Ready Gate）**：
  1. 通过 `ComicPageImage` 的插槽向外透传 `:ready="!loading && !failed"` 状态；
  2. 仅当大图完成网络下载与 `@load` 解码渲染上屏后，才触发 2.2 秒 `@keyframes breathing-pulse` 动效，彻底杜绝大图加载期将高亮动画在骨架屏背后消耗殆尽的体验断层。
- **同页多气泡一次描全（Sibling Bubble Outlining）与 URL 参数契约**：
  1. `bubble_box` 语义恒定为「代表气泡」——承载定位与台词 callout（`useReaderHydration` 的直达落点只看 `page`，不读坐标）；同页其余命中气泡走**独立的** `bubble_boxes`（`;` 分隔），只做静态描边。绝不把多个框塞进 `bubble_box`：`parseBubbleBox` 严格只收 4 个数，混入会让既有跳转与 WebMCP 遥控整体判 null；
  2. 代表气泡坐标缺失或畸形时，提升第一个合法的同页其余命中气泡顶替定位，剩下的照旧静态描边——弹层已经按「N 处命中」承诺过，不能让它们跟着消失。顶替时**不挂 `bubble_text`**：代表句不在这个框里，callout 与读屏不许把它标到别的气泡上。一个合法坐标都没有、且带了 `highlight_bubble` 时，才退回占位框；
  3. 封顶必须**双侧**执行：后端 `MAX_PAGE_BOXES` 截 `other_boxes`，前端 `parseBubbleBoxes` 再 `slice(0, MAX_HIGHLIGHT_BOXES - 1)`。URL 是用户可手改、MCP 可直接投喂的外部输入边界，只在前端或只在后端夹都会被灌满屏；
  4. 描边压在任意漫画底图上（深色场、密网点、纯白气泡都可能遇到），只靠半透明朱砂在暗场等于没画，须配一道暗色外键线 + 一道亮色内键线；这两道键线刻意**不随主题翻转**——它们要对的是图片，不是纸面；
  5. ⚠️ `useReaderBubble` 的 `watch` 源数组**只可追加、回调严禁按位置解构**：插入 `bubble_boxes` 后若回调仍写 `([box, b1, b2])`，尾部的 `highlight_bubble` 会静默掉出触发条件，导致 `?page=42&highlight_bubble=1` 这条无 box 的遥控 URL 渲染出基准假框却**永不自愈、参数永不擦除**。回调一律 `route.query.xxx` 按名读取。
- **无障碍与边界防碰撞防护**：
  1. 全链路声明 `pointer-events: none`，翻页触控、双击缩放与滚动交互零感穿透；
  2. 顶部分镜（`ymin < 0.12`）微标胶囊自适应翻转至气泡框下方，右侧分镜（`xmin > 0.65`）自适应靠右对齐；
  3. 原生挂载 `role="status"` 与 `aria-live="polite"`，保障辅助技术屏幕阅读器对命中文本的即时感知。
- **常规阅读 0 开销物理隔离与参数原地静默擦除（Zero-Overhead Isolation & Silent Param Erasure）**：
  1. `ReaderViewport.vue` 挂载 `<ReaderBubbleOverlay>` 必须严格由 `v-if="targetBubble && targetBubble.page === page"` 设卡。常规淘书或非搜索进入时 `targetBubble` 为 `null`，Vue 编译为注释占位，全书数百页 0 组件实例化、0 计算属性、0 VNode 调度，100% 保持原生阅读器极简性能；
  2. 气泡高亮完成 2.2 秒水墨呼吸脉冲后（2.8 秒）或读者主动翻离当前画页时，自动调用 `dismissBubble()` 物理卸载组件，并借由 `router.replace` 原地静默擦除 URL 中的 `bubble_box`、`bubble_boxes`、`bubble_text` 与 `highlight_bubble` 查询参数，保持读者书签与分享链接纯净。WebMCP 的 `reader_locate_bubble` 在擦除窗口内再次定位时，先丢掉上一次的这几项再合并，旧页的框与台词不许叠到新页上。

### <a id="sec-63"></a>§63 阅读器全模式图片适配约束与刚性吸附体系（Reader Modes Fit Constraints & Rigid Snap Architecture）

- **业务背景与交互心智**：
  读者在切换阅读模式（纵向连续 / 纵向翻页 / 横向翻页）时，曾出现翻页模式下“图片适配选项消失”与“翻页变连续滑移”的认知困惑。排版系统据此建立离散翻页与连续长卷的正交设计约束。
- **翻页模式整屏锁定（Full-Frame Discrete Constraint）**：
  1. **离散翻页视野确定性**：翻页模式（`vertical-paged` / `horizontal`）以“一次一屏”为核心契约，排版强制锁定为「整屏完整入目（适应高度）」，杜绝在单屏内产生二次纵向滚动甚至手势撕裂；
  2. **设置面板约束显式透出**：设置面板（`ReaderSettingsPanel.vue`）对图片适配选项全模式常驻，在翻页模式下呈置灰锁定态，展示胶囊徽标 `〔 翻页已锁定整页入目 〕` 并辅以自解释说明，根除选项丢失疑惑；
  3. **条漫长卷自适应锁定**：在条漫无缝拼接（`seamless`）模式下，同样以徽标 `〔 条漫已锁定适应宽度 〕` 显式明示全宽长卷约束。
- **刚性翻页吸附（Rigid Mandatory Snap）**：
  1. 竖向翻页（`vertical-paged`）废除松散的 `y proximity`，全面升级为刚性强吸附 `scroll-snap-type: y mandatory`；
  2. 与横向翻页（`x mandatory`）保持绝对一致的物理翻页手感，无论滚轮或滑动手势快慢，停手后必严格吸附对齐至单页边界，消除停滞在两页缝隙间的伪连续假象。

### <a id="sec-64"></a>§64 前台台词全文检索与联想浮层体系（Dialogue FTS5 Search & Popover System）

- **业务背景与双重搜索意图解耦（Dual Intent Quiet Coexistence）**：
  书架搜索栏承担「本地藏书书名/作者/标签过滤」与「全书 OCR 台词分镜全文检索」双重意图。为避免通用搜索联想破坏本地书架心智，确立静默伴生原则：
  1. **零打扰静默门禁**：输入关键词时，后台 300ms 防抖执行 FTS5 异步检索；若台词返回 0 条，浮层**严格保持静默隐藏**，绝不弹出侵入性空状态弹窗遮挡书架已命中的漫画列表；
  2. **命中显式唤醒**：仅当台词检索命中实际分镜对白，或用户主动下按方向键（`ArrowDown`）探寻台词时，才在搜索栏正下方展开水墨纸本联想浮层。
- **纯声明式分镜高亮与零 XSS（Tokenized Declarative Highlight）**：
  1. 废除 `v-html` 潜在漏洞，构建专属 `parseSnippetTokens` 结构化切分器，将后端 `<mark>` 标签安全解析为 `{ text: string, isMark: boolean }[]`；
  2. 命中字词采用朱砂印泥金墨质感微标（`background: color-mix(in oklab, var(--accent) 22%, transparent); color: var(--accent-strong)`），行内优雅高亮。
- **页级聚合展示契约（Page-Granularity Result Aggregation）**：
  1. **检索单元是气泡，展示单元必须是页**：FTS5 一行 = 一个 OCR 气泡，高频词下同一页的多个命中会并排刷屏。后端 `search_dialogues` 按 `(source, source_id, page_index)` 聚合，**一行 = 一页**，`snippet`/`text`/`box`/`bubble_id` 取该页相关度最高的「代表句」，`bubble_count` 标注该页命中几处；
  2. **聚合粒度由「用户点下去要跳到哪里」决定**，不由数据长相决定：聚到作品级会毁掉直达跳转，那不是搜索是导航；
  3. **2 字短词没有 bm25，但有同向的近似分**：trigram 只产 3 字符 token，实测任何 2 字串走 `MATCH` 恒 0 行（`可爱*`、`"可爱"`、`"可爱"*` 全部返回 0——**「前缀改写救两字词」这条路在本项目栈上不成立**）。这类查询落到 `LIKE` 扫描，后端改按 `词频 ÷ 文本长度` 排序，即 bm25 中真正区分候选的那两项（IDF 对单次查询是常数，除掉不影响顺序）。因此两条路径的代表句与 `bubble_count` 都可信，无需「不可信就不上报」的抑制；
  4. ⚠️ **响应模型的默认值会伪造后端省略**：可选字段若写成 `bubble_count: int = 1` 这类必填带默认值，`response_model` 会在 HTTP 边界把后端刻意 `pop` 掉的字段补回默认值，db 层单测完全抓不到。契约口径必须用 `model_dump()` 断言锁死；
  5. **诚实预告优先于完美功能**：命中数标注必须同时携带 `aria-describedby` 说明文案与 `title`，且**文案里的数字必须与画面对得上**——阅读器最多描出 `MAX_HIGHLIGHT_BOXES`（6）处，而描出几处只能数带坐标的框（`1 + other_boxes.length`，再按上限封顶），不能拿 `bubble_count` 推算：没有坐标的命中气泡也计入了命中数，却画不出来。数不齐时须写「这一页至少命中 N 处，阅读器只描出最相关的 M 处」，严禁沿用「仅高亮代表句那一个」这类已被实现推翻的旧口径；覆盖层 `aria-label` 只报「描出几处」，绝不冒用后端 `bubble_count`（封顶时两者不等）；
  6. **命中数是本行唯一新增信号**，视觉权重须提到 `var(--accent-strong)` + `600`，但刻意不加底色，避免与 `.page-tag` 抢层级；
  7. `total` 恒等于返回的**页数**（后端未做全库 `COUNT`），徽标必须写「命中 N 页」而非裸数字，否则会读成条数；
  8. **顶到坑位上限时留谁，不再由偶然次序决定**：实测 `老师` 候选池 100 页里前 20 名的相关度**全部打平在 1.0**（2 字 `LIKE` 的 `词频 ÷ 文本长度` 是个很粗的比值），旧写法截断等于按 `(source, page_index)` 蒙。现由后端在页级聚合后叠加四类业务信号（热度 / 收藏 / 完读率 / 最近阅读，权重与推导见 ADR 0017 决策 9），**只抬升不压低、合计封顶 0.5**：相关度差得远的翻不了盘，无信号时抬升为 0、顺序退回纯相关度。前端契约侧只有两条要记：新增的 `rank_score` 是 **0..1 的纯相关度**（池内 min-max，跨查询不可比，也**不含**业务信号抬升），以及**只有顺序随身份变**——同一页的 `bubble_count`/`text`/`rank_score` 与访客或馆长身份无关（错题本 #139）。
- **WAI-ARIA Combobox 标准与键盘无障碍视口对齐（Accessible Viewport Tracking）**：
  1. 宿主输入框完整声明 `role="combobox"`、`aria-autocomplete="list"`、`aria-controls` 与 `aria-activedescendant`；浮层里的结果列表（`.results-list`）声明 `role="listbox"`，内含带唯一 ID 的 `role="option"`。加载中、报错或无结果时浮层开着但列表不渲染，宿主的 `aria-expanded` / `aria-controls` 只在列表真正渲染时才指向它；
  2. **`role="listbox"` 的子节点只能是 `role="option"`**：浮层内的辅助说明（如页级命中的 `aria-describedby` 目标 `.visually-hidden` 节点）必须挂在列表容器**之外**，否则破坏 listbox 语义；原生 `title` 属鼠标专属，键盘与读屏用户拿不到，不可作为唯一的预期管理通道；
  3. 键盘上下方向键导航时，监听 `focusedIndex` 并执行 `scrollIntoView({ block: 'nearest', behavior: 'smooth' })`，彻底消除长列表盲人摸象式盲航；
  4. 回车键支持智能首项兜底（未手动选中时默认直达最佳匹配项），兑现“输入回车即达分镜”交互承诺；
  5. 移动端防护：限制浮层高度在软键盘呼出时不挤压遮挡（`max-height: min(16rem, 38dvh)`），触控按钮判定热区统一满足 `≥ 44×44px`。

### <a id="sec-65"></a>§65 搜索框快捷指令中枢、命令胶囊化与书架过滤冻结体系（Search Slash Commands & Frozen Shelf Decoupling Architecture）

- **业务背景与交互心智痛点**：
  在引入 OCR 台词检索后，搜索框同时承担“书名/作者/标签过滤”与“台词 FTS5 检索”。读者输入长句台词时，书架本地过滤同步将网格中所有漫画过滤为 0 本（列表全空），打断了案头浏览心智。系统确立以显式指令分流与命令胶囊化为核心的解耦规范。
- **快捷指令中枢（Slash Command Palette & `useSearchCommands`）**：
  1. **默认占位符收敛**：常规模式占位符精炼为 `标题 / 车号 · 键入 / 唤出指令`，降低首屏干扰；
  2. **语法触发与选单**：搜索框输入 `/` 时展开 `SearchCommandMenu.vue`，展示指令清单（`/台词`、`/车号`、`/作者`、`/标签`、`/随机`）；
  3. **键盘导航与补全**：支持 `↑` / `↓` 视口跟随、`Tab` 或 `Enter` 快速补全，支持纯中文、拼音与全缩写别名：
     - `/台词`（别名：`dialogue`, `d`, `tc`, `台词`）
     - `/车号`（别名：`id`, `display_id`, `ch`, `车号`；剥离误导性的 `jm` 别名以贴合全源藏书架构）
     - `/作者`（别名：`author`, `a`, `zuozhe`, `zz`, `作者`）
     - `/标签`（别名：`tag`, `t`, `biaoqian`, `bq`, `标签`；水墨风 `IconTag` 标签印章，原 `/台词` 占用的 `t` 别名收拢让渡）
     - `/随机`（别名：`random`, `r`, `suiji`, `sj`, `随机`）
  4. **随手翻一本（/随机）**：即时从在读或未读藏书中随手翻阅一卷直达，辅以朱砂 Toast 提示，不改变搜索框输入态；
  5. **层叠上下文与 Token 标尺隔离（Stacking Context Elevation & Zero Occlusion）**：搜索容器 `.search-container` 与 `.shelf-head` 统一挂载 `z-index: var(--z-dropdown)`（35），选单浮层 `SearchCommandMenu` 使用 `var(--z-dropdown)`，台词联想浮层 `DialogueSearchPopover` 使用 `var(--z-popover)`（60），确保在包含 `contain: layout`、`transform` 及印章徽记（`z-index: 2`）的下方封面卡片网格前绝对置顶且位于顶栏（`--z-header: 40`）下方，彻底根绝卡片穿透遮挡。
- **命令胶囊化与字段限定检索（Command Chip & Scoped Field Search）**：
  1. **状态物理解耦与胶囊化**：选定指令后，输入框左侧生成朱砂印章质感的专属胶囊（`SearchCommandChip.vue`）；
  2. **网格 100% 冻结与字段隔离**：在 `/台词` 胶囊模式下，底层书架过滤词被强制置空（`shelfSearch = ''`），书架藏书大网格完全不动，彻底消灭“列表变空”假象；在 `/车号`、`/作者`、`/标签` 胶囊模式下，`scope` 锁定为对应字段，服务端与前端仅对限定字段执行精准包含过滤，彻底杜绝跨字段假阳性匹配；
  3. **常规平白输入的 4 级相关度分层重排（Tiered Relevance Sorting）**：平白输入模式下保持全能匹配兜底（`scope="all"`），但前端与后端均引入**四级相关度分层重排**（Tier 0 标题/车号精准匹配 > Tier 1 标题包含 > Tier 2 作者包含 > Tier 3 标签/原作/角色/章节名包含；同 Tier 内维持既定排序规则）；
  4. **退格键秒级自愈**：输入框内容为空时按退格键（`Backspace`）或点击胶囊 `×`，秒级退出专注模式切回常规书架搜索。
- **短词全表扫描防爆守卫与双库解耦（Short-Query Guard & Dual DB Isolation）**：
  1. **短词前端设卡**：台词输入少于 2 个有效字符时前端不发起网络请求，浮层提示“请输入至少 2 个字以检索台词”；
  2. **后端无索引全表扫描物理拔除**：后端对 `< 2` 字符刚性拦截，彻底杜绝十万级数据下 Trigram 截断导致的裸 `LIKE %xx%` 扫表 CPU 占满隐患；
  3. **专库物理隔离（Zero Lock Contention）**：台词全文表拆入 `backend/data/comic_dialogues.db`，海量离线 OCR 批量同步时完全不占用主库写锁，读者端翻页与喜欢写入 0 延迟。

### <a id="sec-66"></a>§66 条漫连续流卷、视口有效阅读线探测与行内章末过渡架构（Webtoon Continuous Auto-Scroll Stream & In-flow Chapter Transition Architecture）

- **业务背景与交互心智割裂痛点**：
  在竖向连续（条漫 / Webtoon）长卷模式下，过往沿用离散翻页逻辑（固定秒数直接跨屏 Jump 滚动）产生强烈眩晕与阅读打断感；同时，由于不同漫画切片长短差异悬殊，当最后一页画幅高度小于屏幕视口（例如单图 584px 矮于桌面 900px）时，因物理触底后该图顶边无法触及视口顶端，传统“最临近顶边算法”永久将倒数第二页识别为当前页（停滞于 `160 / 161`），导致章末状态不激活、下一话浮层消失。
- **40% 视口有效阅读线与绝对触底夹紧（40% Read-Line & Bottom Clamping）**：
  1. **阅读线几何相交**：以视口顶部向下 40% 处（读者肉眼视觉重心线）作为动态探测指针，与所有画卷分镜做空间包围盒相交，精准感知当前实际注视的画格切片；
  2. **绝对触底夹紧（Bottom Clamping）**：当滚动容器抵达底端安全区（`position >= max - 24`）时，强制将当前屏归一化为末组（`lastGroupIndex`），确保无论末页高度多么小巧，均 100% 确定性点亮最后一张画页并激活章末状态。
- **流式行内章末过渡卡片（In-flow Chapter Transition Card）**：
  1. **零遮挡正文流嵌入**：在条漫排版下彻底废弃绝对定位的右下角浮动下一话胶囊（避免遮挡尾页正文或气泡），改在末页正文画卷后方以文档流内联渲染 `.reader-webtoon-chapter-end`；
  2. **呼吸感与典藏装订质感**：带有水墨印章徽记（`〔 本话完 〕`）、优雅次级下一话标题提示与朱砂主色「进入下一话」典藏按钮，底部预留 25vh 充足留白，为连载阅读带来自然舒缓的歇息感。
- **匀速漫游流卷与交互瞬时避让（Auto-scroll Stream & Soft Yield）**：
  1. **rAF 亚像素匀速滑移**：开启自动阅读时，条漫模式动态分流为由 `requestAnimationFrame` 驱动的像素级流卷（默认预设 40/80/140 px/s，支持 20~400 px/s 自定义），彻底淘汰生硬跳跃；
  2. **毫秒级 Soft Yield 软避让**：读者介入滚轮微调、触屏长按拖拽或拖动原生滚动条时，流卷状态机即刻避让挂起 1.5 秒，手势停止后平滑自愈续卷；读者若从话末向上回滚离开（`scrollTop < max - 40`），自动解冻停靠锁继续流卷；
  3. **话末平缓停靠（Dock & Hold）**：流卷到达末页卡片底端时平缓刹车停靠，停止 rAF 耗电；点击下一话后无缝直达下一话顶部并自动继续开跑；
  4. **HUD 双轨解耦**：HUD 按钮在连续模式下流卷时展示实时速率（如 `80px`），暂停时展示播放图标；在全本末页阅读过程中全程保持可见与可控，到达物理底端后才优雅收整。

### <a id="sec-67"></a>§67 视图轻量化全量达标、状态机细粒度拆分与高阶 Composable 聚合架构（View Thinness 150-Line Limit & Sub-State Aggregation Architecture）

- **业务背景与架构痛点**：
  随着纸间功能不断演进，核心视图逐渐膨胀为 300~500 行的“巨型神组件（God Component）”，其中混杂了大量的 API 轮询、IndexedDB 降级、弹窗状态、键盘监听与历史偏好序列化代码，严重违反单一职责原则（SRP）。
- **视图轻量化（View Thinness ≤150 行）硬门禁**：
  1. `views/*.vue` 严格仅负责顶层生命周期编排与装配树挂载，脚本行数必须 ≤ 150 行；
  2. 经过系统性治理，四大核心视图 100% 达标：
     - `src/views/ComicDetailView.vue`（142 行）：下沉 `useComicDetail` 与 `useComicDetailActions`；
     - `src/views/ChapterView.vue`（150 行）：下沉 `useChapterManagement` 与 `useChapterPageInfo`；
     - `src/views/ReaderView.vue`（146 行）：下沉 `useReaderInteraction`、`useReaderSync` 与 `useReaderCompletion`；
     - `src/views/CreateComicView.vue`（45 行）：抽离公共暂存区分子 `FileStagingDropZone`；
- **子状态机对象整包聚合契约（Sub-State Aggregation Pattern）**：
  1. 杜绝向高阶编排 Composable 平铺传入 30+ 离散参数的参数爆炸反模式；
  2. 统一按照子状态机整包传递（`{ settings, bubble, data, paging, chrome, navigation, autoTurn }`），并在高阶 Composable 内部就地精准解构，彻底消除视图层胶水代码；
- **VueUse 优先与顶层解构终验**：
  1. 深度使用 VueUse 标准函数（`useTimeoutFn`、`useLocalStorage`、`StorageSerializers.object`、`useFocus`、`useDropZone`）；
  2. 严格执行 `vpr type-check` 验证模板解构绑定的完整性，彻底杜绝 TS2339 / TS2551 盲区。

### <a id="sec-67"></a>§67 章节子路由移动端触控底线与双轨分页画卷架构

针对多章节漫画的 Rank 3「章节子路由详情（ChapterView）」在移动端（≤680px）下的布局重构与规范演进：

1. **头部信息三层解耦架构（Three-tier Decoupled Header）**：
   - **首层（状态与导航）**：左侧 `[< 返回]` 圆形按钮 + `第 N 話` 眉题；右侧放置轻量胶囊化的 `CacheProgress` 进度印章，杜绝进度条挤压操作按钮；
   - **中层（主标题与文档属性）**：大标题（Serif Display）+ 典雅元数据（“全书第 1–24 页 · 本子「…」”），剥离底层数据库“全局页”工程术语；
   - **下层（触控友好双按钮）**：移动端 Primary「开始/继续阅读」与 Secondary「缓存本话」等分撑满（`flex: 1 1 0`，高度 `min-height: 2.75rem` 满足 44px 触控底线），管理动作（编辑名称/删除/重订/追加）全量收敛进右侧独立的 44×44px 正方形 `···` 胶囊。
2. **通边画卷、滑动窗口与 CSS 滚动渐隐遮罩（Full-bleed Windowed Switcher & Scroll-driven Mask）**：
   - 横向切话卷轴（`ChapterSwitcher`）在移动端通过负外边距（`margin-inline: calc(-1 * var(--space-3-5))`）冲破卡片内边距局限，实现全宽通边探索；超过 48 话自动启用以当前话为中心的 `±16` 邻域滑动窗口，并在外侧挂载独立子组件 `ChapterJumpPopover`（基于原生 Top Layer `AppPopover`，支持话号/标题过滤、百话分段与 40 条渲染上限）；
   - 废除 JS 滚动状态轮询与 `useScroll` `arrivedState` 绑定，优先由 `@property --mask-left` / `--mask-right`、`mask: ... subtract` 与 `animation-timeline: scroll(self inline)` + `scroll-padding-inline` 驱动纯 CSS 边缘渐隐（不支持时由首尾哨兵 `IntersectionObserver` 兜底）；
   - 胶囊按钮、端点省略触发与外置跳话按钮在移动端高度坚守 44px 底线（`min-height: 2.75rem`），彻底根除单手误触。
3. **单章节幽灵分页防退化与页面级快捷键**：
   - 分页栏挂载 `v-if="chapters.length > 1"`，单话作品自然隐退整套分页器；
   - 移动端「上一话/下一话」收纳为左右各 44×44px 的正方形翻页箭钮，横向夹持 `ChapterSwitcher` 维持单行秩序；
   - 页面级监听 `[` 与 `]` 键盘事件，并严格过滤修饰键（`metaKey`/`ctrlKey`/`altKey`）、活动模态框（`<dialog[open]>`）与输入框焦点，阻断浏览器原生后退与双重路由竞争。

### <a id="sec-68"></a>§68 胶片预览轨抽屉、全卷宽高比池共享与画中画悬停架构

针对阅读器底部长卷快速定位与跨模式多图预览演进出的四重防护架构：

1. **胶片抽屉受控覆盖与 HUD 避让闭环（Controlled Filmstrip Drawer & HUD Clearance）**：
   - 胶片轨抽屉（`ReaderFilmstrip`）以半透明磨砂（`--reader-scrim-strong`）悬浮覆盖在阅读器底部，主画卷视口 0 重排、0 颠簸；
   - 抽屉展开时 HUD 自动平滑退避隐退（`:data-hidden="hidden || filmstripOpen" :inert="hidden || filmstripOpen"`），彻底根除状态重叠与操作死锁；抽屉关闭或完成选页后 HUD 瞬间原位复现；
2. **全卷会话级物理宽高比共享（Shared Comic Ratio Pool & useComicRatioPool）**：
   - 通过 `useComicRatioPool` 维护按 `comicKey` 索引的轻量 Map 共享池，主视口大图解码后就地写入；
   - 胶片单元格与画中画悬停气泡（`ReaderHoverPreview`）读取共享池实现 $O(1)$ 瞬态定盘，彻底消灭弹窗尺寸几何抖动；
3. **分屏组级光标框定与 RTL 镜像流向（Group-level Framing Cursor & RTL Mirroring）**：
   - 在 1/2/4 页多开分屏模式下保持单页微缩卡片尺寸单调恒定（52×68px），通过外层朱砂金色线框（`.group-active`）将当前视口分屏组整体圈定高亮，消灭模式切换时的横向几何坍塌；单页激活态附着朱砂底标（`.tile-badge`）；
   - 横向日漫右翻模式下容器严格声明 `dir="rtl"`，胶片滑动流向与读者滚轮/手势物理直觉 100% 对齐；视口居中锚定统一基于几何中点相对差值（`delta`）执行 `scrollBy`，根除不同内核浏览器在 RTL 负坐标轴下的截断归零死锁；
4. **桌面端横向滚轮映射与 Pointer Capture 抓取漫游（Wheel Remapping & Desktop Pan Gesture）**：
   - 胶片滚动轨挂载 `@wheel.prevent.stop="onRailWheel"`，将鼠标滚轮垂直 `deltaY` 平滑转化为横向 `scrollLeft`，坚决杜绝滚轮事件穿透冒泡导致背景正文意外跳屏翻页；
   - 辅以指针捕获（`setPointerCapture`）实现桌面端鼠标抓取任意空白平滑拖拽漫游；
5. **画中画悬停安全钳位与触控屏抑制（Edge Clamping & Touch Sticking Prevention）**：
   - 基于视口与胶片轨容器边界执行左右 80px 刚性钳位（Edge Clamping），120ms 防抖；图片就绪后局部自适应撑开真实宽高比并增加严格 URL 校验防竞态；
   - 触控端（`@media (hover: none)`）物理抑制悬停气泡，点击直达跳页，彻底根除触控屏气泡悬挂黏滞；
6. **阶梯式 Escape 级联收起与全键盘热键生态（Cascading Escape & Keyboard Affordance）**：
   - 在 `useReaderKeyboard` 中严格确立三级 Escape 拦截闭环：`settingsOpen`（设置面板优先）➔ `filmstripOpen`（胶片轨次之）➔ `backToDetail`（阅读器退回详情页），杜绝收起胶卷时误退阅读器；
   - 键盘监听严格过滤修饰键（`metaKey`/`ctrlKey`/`altKey`），坚决杜绝浏览器原生 `Ctrl+S`（保存）、`Ctrl+T`（新标签页）、`Ctrl+F`（搜索）被意外劫持；
   - 键盘操作者支持单键 `T`（Thumbnails / 缩略胶卷）与 `S`（Strip / 胶片轨）一键切换抽屉显隐，无需挪动鼠标唤起控制台；
7. **多状态机防干扰守护与暗室遮罩（State Machine Immunity & Backdrop Dismissal）**：
   - 胶片轨抽屉展开时，`useAutoTurn` 自动感知并挂起后台翻页倒计时，杜绝阅读器在读者专注选页时自动切屏与胶卷轨道被强行居中拖走；
   - `useReaderChrome` 自动将胶片抽屉纳入可见态保活，暂停 2.6s 自动隐退定时器；
   - 抽屉背后挂载轻量半透明纸质遮罩（`filmstrip-backdrop`），读者点击上方漫画任意区域即可自然收起抽屉；
8. **三阶梯抗震消抖与单向物理定盘（Three-Stage Anti-Oscillation & Trajectory Lock）**：
   - 彻底阻断大跨度点击跳转时因动态注水高度未稳定而引发的被动中间态误读与胶片轨反向倒退（Ping-pong Bouncing）；
   - 将 `lockProgrammaticScroll` 静音锁时效提升至 480ms，胶片轨通过 `lockClickNavigation` 实施 500ms 单向确定性位移锁定，并在 Playwright E2E 中引入 20ms 高频物理探针校验位移反转次数为 0；
9. **右键穿透防御与手势安全防护（Right-Click & Gesture Isolation）**：
   - 阅读器主点击 `onReaderClick` 严格限制为主鼠标按键（`event.button === 0`），阻断右键菜单或辅助点击穿透冒泡导致 HUD 闪烁或抽屉意外收起；
   - 胶片轨与悬停图片显式声明 `draggable="false"`，并绑定 `@contextmenu` 立即隐退悬停气泡，杜绝浏览器原生拖拽残影与气泡反复进退闪烁；
10. **全卷宽高比池有界 LRU 与零胶水生命周期（Bounded LRU & Zero DOM Glue）**：
    - `useComicRatioPool` 挂载 24 条有界 LRU 缓存，通过命中时重入队实现真实 LRU 淘汰，彻底阻断长会话多本漫游时的内存膨胀；
    - 胶片轨内部定时器全部交由 VueUse `useTimeoutFn` 托管，自动响应 `onScopeDispose` 闭环销毁，实现 0 内存泄漏与 0 原生 DOM 粘连。

### <a id="sec-69"></a>§69 开本自适应有效阅读线、未注水骨架 0 CLS 与目标锚点锁定微调架构（Adaptive Read-Line, Zero-CLS Placeholder & Anchor-Locked Recalibration Architecture）

针对长卷排版在移动端面对矮切片（如 16:9 视频拆帧漫、四格漫）下的几何穿透、离屏伪 100dvh 塌陷与自激震荡重构：

1. **开本自适应阅读线探测（Adaptive Read-Line Probe）**：
   - 传统硬编码 40% 视口阅读线（`position + el.clientHeight * 0.4`）在单页高度小于视口 40% 时发生严重穿透，导致即使对齐当前页顶端也被误判为后序画页；
   - 重构为动态开本阈值 `threshold = Math.min(el.clientHeight * 0.4, height * 0.5)`，高画幅长卷保持 40% 视口重心线，矮切片回退为自身 50% 中线，数学上保证对齐画页顶端时 100% 确定识别当前页；
2. **长卷排版豁免 `content-visibility: auto` 与骨架零 CLS（Continuous Layout Exemption & Zero-CLS Quiescent Paper）**：
   - 将 `content-visibility: auto; contain-intrinsic-block-size: auto 100dvh;` 严格限制在单屏固定高度的翻页模式（`vertical-paged` 与 `horizontal`）；
   - 连续模式（`vertical-continuous`）下彻底废除离屏伪 100dvh 尺寸推断，由已挂载真实宽高比的轻量占位符 `.quiescent-paper`（释放 `min-height: 0`）直接由浏览器计算真实物理高度，消除 849px ➔ 239px（-610px/页）的剧烈塌陷与幽灵滚动条；
3. **全通道交互驱动锚点终结与 4 秒自毁（User Interaction Anchor Teardown & 4s TTL）**：
   - 直达深层页码（如 `/read/8` 或 `/read/13`）时固化初始目标锚点（`targetAnchorGroupIndex` / `targetAnchorPage`）；
   - 外部 HUD 控制台点击（上一屏/下一屏/胶片轨/切章）与视口触控手势统一调度 `onUserInteract()`，彻底销毁初始锚点；
   - 冷启动挂载 VueUse `useTimeoutFn` 4000ms 兜底定时器超时自毁；
   - `recalibrateTargetOffset` 挂载 `groupIndex === currentGroupIndex.value` 刚性守卫，杜绝向过期历史分组抢占回弹；
4. **平滑滚动免打断保护（Uninterrupted Smooth Navigation）**：
   - `goToGroup` / `goToPage` 的 `nextTick` 仅在 `behavior === 'instant' || behavior === 'auto'` 时才执行微调，严禁在平滑过渡（`behavior === 'smooth'`）期间执行即时快跳，保障视觉流转顺畅自然；
5. **内存缓存秒级直出与后台 SWR 保活抗震（Memory Cache Instant Render & SWR Offline Resilience）**：
   - 进入阅读器时优先同步探测并命中 Pinia 详情缓存（`store.getDetail`），`loading` 初始直接置 `false` 秒开渲染，彻底消除 100ms 骨架闪烁与全量组件卸载-挂载双重抖动（移动端首屏耗时由 701ms 降至 480ms）；
   - 后台网络接口静默对齐失败时，若内存中已有可用详情在正常渲染，静默保活不阻断阅读会话，严禁粗暴下发 toast 或路由回退至详情页；
   - 响应式状态（`currentPage` / `currentGroupIndex`）在挂载前直接由 `route.params.page || route.query.page` 提级赋初值，首帧即对齐目标分屏，消除异步 watch 诱发的全量二次 VDOM 虚拟重渲染；
6. **脱水画页轻量化与 RAF 合批消抖（Hydration Pruning & RAF Batching）**：
   - 脱水画页通过 `v-if="isGroupHydrated(group.index)"` 隐藏页脚 footer 容器，首屏削减 1,800 个冗余 DOM 节点；合成器滚动时间线限制在已激活画页（`.reader-page:has(.comic-page-image)`），避免 900+ 个 ViewTimeline 并发实例化；
   - `recalibrateTargetOffset` 采用 `requestAnimationFrame` 调度合批，在同一帧内取消并覆盖历史 pending 任务，彻底杜绝并发多图就绪引发的强制同步重排（Forced Reflow Thrashing）。

### <a id="sec-70"></a>§70 卡片悬浮位移迟滞保护、无浏览量零裸露与多标签复合筛选交互架构（Hover Hysteresis Guard, Null Views Guard & Multi-Tag Compound Filter Architecture）

针对首页卡片悬停边缘自激抖动、自建漫画元数据缺省与多维度多标签交集检索的设计系统演进：

1. **悬浮位移迟滞保护（Hover Hysteresis Guard）**：
   - 传统在位移卡片本身（`.card-link`）上直接声明 `.card-link:hover { translate: 0 -0.35rem; }`，当光标停留在卡片底边 1-5px 区域时，卡片上浮导致光标移出边界（失去 hover），卡片回落时光标重新进入（触发 hover），引发 30~60Hz 剧烈自激抖动死循环（Jitter Loop）；
   - 将 `:hover` 作用域提升重构至几何位置绝对静止的父级容器 `.comic-card:hover .card-link` 与键盘焦点容器 `.comic-card:focus-within .card-link`，同时保留 `.card-link:focus-visible` 无障碍兜底。即便内部卡片向上位移，光标依然处于外层父容器安全判定区内，彻底消灭振荡死锁；
2. **零浏览量与缺省元数据隐退（Null Views Guard & Clean Metadata）**：
   - 本地自建或第三方源未统计浏览量时，卡片底部严禁直接裸露空前缀「 次观看」；
   - 约束为 `<span v-if="comic.views" class="views">` 严格条件渲染，保障自建画卷与未收录画卷卡片信息流干净纯粹；
   - **状态项右对齐刚性锁（Pinned Progress Right-Alignment）**：当 `v-if="comic.views"` 条件未满足（如本地自建无浏览量）时，由于 Flex 容器仅剩单个子项，`justify-content: space-between` 会导致进度条退化为靠左对齐。通过为 `<CacheProgress>` 赋予 `.card-progress { margin-left: auto; }`，无论左侧是否有统计项，进度条始终刚性锚定在右下角，与整行所有卡片保持绝对水平基线对齐；窄屏容器折叠时自动复位；
3. **多标签复合筛选与交集（AND）契约（Multi-Tag Compound Filter & AND Semantics）**：
   - 筛选标签交互全面升级为支持复合多选。点击未选标签将其追加至激活集合，点击已选标签执行反选移除，点击「全部」一键排空；
   - 检索语义定为严格交集（AND），画卷需同时包含所有已选标签方可匹配命中；
   - 浮层容器（`Popover`）内点选次级溢出标签时，保持浮层常驻不自动关闭，支持连续点选并动态在外露主按钮呈现 `更多 · N (已选 M)`；
   - 状态纯粹收敛至纯内存响应式状态（`useShelfState`），完全解耦 URL 路由查询参数，杜绝路由监听导致的跨页面导航中断与卡死；同时底层 API 客户端收敛为声明式 `options.params` 映射，消除冗余繁琐的手工 `URLSearchParams` 样板代码。

### <a id="sec-71"></a>§71 Vue 3.5/3.6 现代语法演进、模板引用强类型化与零胶水双向绑定架构（Vue Modern Syntax & Zero-Glue Architecture）

随着项目底层依赖升级至 Vue `3.6.0-rc.8` 与 `@vueuse/core` 14.x，前端对历史遗留的旧式 Vue 胶水代码进行了全面现代化重构：

1. **模板 DOM 引用强类型化与解耦（`useTemplateRef`）**：
   - 彻底废除全仓 20 余处手写 `const el = ref<HTMLElement | null>(null)` 并依托模板隐式字符串匹配的旧样板；
   - 全面推行 Vue 3.5+ 原生 `useTemplateRef<T>('el')`（覆盖 `Modal`、`AppPopover`、`AppDropdown`、`ComicPageImage`、`CoverCarousel`、`ComicGrid`、`ReaderViewport`、`ReaderFilmstrip`、`ReaderHoverPreview` 等所有交互分子与容器）；
   - 明确解耦模板标识符与脚本内部变量命名，提升重命名重构与类型推导的鲁棒性；
2. **声明式双向绑定全面收敛（`defineModel`）与 `@update:` 胶水全面清零**：
   - 通用容器组件（`Modal.vue`、`AppPopover.vue`）的 `open` 状态重构为 `const open = defineModel<boolean>('open', { default: false })`，彻底消灭原先在 `AppPopover` 内部手写的 `internalOpen` 本地 ref、`isOpen` 双轨计算属性、手动 `update:open` 派发以及 20+ 行条件分支判断；
   - 书架多选标签工具栏（`TagFilterBar.vue`）全面使用 `defineModel` 收敛 `trayExpanded`、`activeTags`、`readingStatus`；
   - 书架网格（`ComicGrid.vue`）使用 `defineModel` 收敛 `archiveOpen`、`activeCount`、`archiveCount`、`unifiedCount`；
   - 全站 Vue SFC 模板中历史遗留的手写 `@update:xxx` 事件绑定彻底清零，统一提升为语法糖级受控双向绑定（`v-model` / `v-model:name`）；
3. **性能优先：大规模数据杜绝深层代理（`shallowRef over ref`）**：
   - 书架全量藏书（`items: LibrarySummary[]`）、详情缓存（`detailCache: Record<string, ComicDetail>`）、统计汇总（`facets`）以及阅读器全量漫画详情（`detail: ComicDetail`）、发现页流（`feed`）全部升级为 `shallowRef`；
   - 避免 Vue 对成百上千本漫画对象及百页分镜数据进行昂贵的递归深度 Proxy 代理，降低大列表渲染时的内存占用与 GC 压力，数据更新统一通过全量引用置换驱动；
4. **动态休眠与定时器安全生命周期（`onWatcherCleanup` & `useTimeoutFn`）**：
   - 消除组件内部手写的 `let timer = null` 与 `onBeforeUnmount` 手动 `clearTimeout`，统一由 VueUse `useTimeoutFn` 自动托管作用域生命周期；

### <a id="sec-72"></a>§72 阅读器双页开本排布（2 | 1 日漫开本）、分屏跨话横幅判定与设置项按需收敛体系（Spread Layout 2 | 1, Spread-Aware Banner Detection & Adaptive Settings Panel Architecture）

针对多页分屏排版、传统日漫实体开本视线、章节边界交互触达及阅读器设置项的视觉噪声抑制演进：

1. **分屏跨话横幅范围探测契约（Spread-Aware Boundary Detection）**：
   - 传统逻辑仅使用当前激活单页码（`currentPage`）对比章节边界页（`start_page` 与 `start_page + page_count - 1`）。在双页分屏（`pagesPerView = 2`）场景下，当翻至最后一屏（例如第 `[29, 30]` 页），`currentPage` 为该屏首张 `29`，小于末页 `30`，导致 `atChapterEnd` 恒为 `false`，全话完结横幅与下一话按钮彻底丢失；
   - 重构 `useReaderPaging`：将 `pageGroups` 响应式计算前置，`atChapterEnd` 与 `atChapterStart` 升级为组级范围匹配——只要当前分屏包含的画页集合中存在章节末页（`group.includes(endPage)`），即确定性判定为章节末屏并激活跨话横幅；同理包含第一页时激活起始横幅；
2. **日漫模式 2 | 1 开本排布（RTL Spread Layout 2 | 1）**：
   - 实体日漫遵循右起翻页与由右向左的视线流。在双页横向或竖向分屏下，若按照西方排版将第 1 页置于左、第 2 页置于右，会产生严重剧情时序倒流与跨页通栏分镜错位；
   - 遵循「2 | 1」日漫开本法则：当 `direction === 'rtl'` 且 `pagesPerView >= 2` 时，主视口通过 CSS `direction: rtl` 驱动分屏 Flex 容器由右向左排列子项，并在内部 `.reader-page` 强制重置为 `direction: ltr` 保护页面内文字与图层；
   - 第 1 页自动排入屏幕右侧，第 2 页自动排入屏幕左侧，完美贴合实体日漫翻页习惯与跨页大跨幅拼版效果；
3. **设置面板语义作用域收敛与按需隐退（Adaptive Direction Settings & Scope Discipline）**：
   - 「横向阅读方向」选项仅在具有横向视线意义的排版下有效。在竖向连续长卷（条漫）模式下无任何横向概念，原先无差别展示造成认知负担与设置冗余；
   - 约束展示契约：仅在 `mode === 'horizontal'`（横向翻页）或 `mode === 'vertical-paged' && pagesPerView >= 2`（多页竖向翻页）时呈现方向控制；
   - 在多页竖向翻页下，将文案自适应调整为「双页排版流向」，并提供明确开本提示（`左起 (1 | 2)` 与 `右起 (2 | 1 日漫)`），消除读者的理解歧义；条漫模式下彻底隐退；
4. **单行本章末衬页嗅探与双页洁净（Separator Blank Page Cleansing & Dual-Page Purity）**：
   - 日漫单行本为维持实体跨章扉页始终位于特定版面（奇偶对齐），出版商在章末往往留有单色纯黑或纯白衬页。在电子化解包入库时若未过滤，双页模式下全章最后一幕右侧将突兀拼接一块死黑无意义图像；
   - 本地 PDF 导入管道（`backend/app/storage/pdf.py`）增加章末纯色衬页智能截断嗅探，对于灰度标准差接近 0 的章末衬页自动剥离，保障双页合订本正文分镜原汁原味与末页收尾的视觉纯净。

### <a id="sec-73"></a>§73 单本沙箱借阅笺弹窗、四档黄金时效单选组与设计 Token 零失真契约（Single-Book Sandbox Bookplate Modal, 4-Choice ARIA RadioGroup & Zero-Token-Drift Architecture）

针对单本专属沙箱临时分享、古籍借阅笺实体隐喻及原子设计 Token 零失真演进：

1. **古籍图书借阅笺实体纸质隐喻（Bookplate & Library Card Metaphor）**：
   - 杜绝生硬的 Web 网络时效与云盘式分享弹窗，将单本通行证重构为典雅的「纸间借阅笺」；
   - 结果面板采用虚线装订压痕（`1px dashed var(--line-strong)`）、书籍题眉、起阅画页戳印（`SINGLE-BOOK SANDBOX`）与温润墨韵底色，配合一键直达与地址栏参数自动脱敏；
2. **四档黄金认知时效与无障碍单选组（4-Choice ARIA RadioGroup）**：
   - 严格遵循 Cowan 认知负荷法则（Working Memory ≤ 4），将原先杂乱冗余的 5 档时长精简收敛为 4 档黄金时效（2 小时速览、24 小时推荐、3 天数日、7 天长效）；
   - 父容器挂载 `role="radiogroup"`，各选项卡片挂载 `role="radio"` 与 `:aria-checked`；
   - 支持键盘左右上下方向键（←/→/↑/↓）循环聚焦切换，并配以高对比朱砂激活态（`var(--accent)` 描边与 `var(--accent-soft)` 印泥淡底）；
3. **设计 Token 严守铁律与虚构排查（Zero Token Hallucination）**：
   - 严禁在样式中捏造未经声明的通用 CSS Token（如 `--color-vermilion`, `--color-surface`, `--radius-sm`）；
   - 全面收敛至 `tokens.css` 单源：纸张底色 `--paper-0/1/2`、墨色 `--ink-0/1/2`、朱砂品牌色 `--accent/accent-soft/accent-strong/accent-contrast`、圆角 `--radius-1/2`，杜绝样式计算失效导致的“不可点/无响应”假死事故；
4. **实时边界防御与键盘加速通道（Live Page Clamp & Instant Enter Ingress）**：
   - 起始页码输入框内嵌在组合边框容器中，提供实时范围校验（1 ~ 全书总页数）与动态非法高亮；
   - 支持在输入框按下 Enter 键直接触发立即签发，生成成功后自动平滑聚焦「复制直达链接」按钮，为高效馆长打通零鼠标极速借阅流。

### <a id="sec-74"></a>§74 WebMCP 通用泛型映射、多态组合式函数返回契约与命名洁净架构（WebMCP Mapped Type Generator, Polymorphic Composable Return & Naming Purity Architecture）

针对多页面 WebMCP 工具注册契约、沙箱条件早退类型收敛及非 DOM 响应式变量的语义纯化演进：

1. **WebMCP 工具通用映射泛型生成器（`WebMCPComposableReturn<K>`）**：
   - 杜绝在沙箱模式早退分支中使用 `as any` 逃避类型检查，亦彻底消除为满足推导而手写 8~10 行 `undefined` 字段的空对象样板代码；
   - 在 `src/types/index.ts` 集中抽象映射泛型：
     ```ts
     export type WebMCPTool = ReturnType<typeof useWebMCP>
     export type WebMCPComposableReturn<K extends string = never> = {
       isSupported: Ref<boolean>
     } & {
       [P in K]?: WebMCPTool
     }
     ```
   - 各业务 Composable 仅需声明对应的 Tool Key 联合（如 `UseShelfWebMCPReturn = WebMCPComposableReturn<'searchComicsTool' | ...>`），早退分支 1 行代码 `return { isSupported: ref(false) }` 自动满足可选属性契约，消费端解构兼具 100% 强类型智能补全与可选值安全守卫；
2. **非 DOM 响应式变量正本清源铁律（Anti-Hungarian Notation & Single Source of Truth）**：
   - 严禁对页码、时间戳等纯逻辑数值变量附加 `*El` 伪 DOM 匈牙利后缀（避免误读为 `HTMLElement`）；
   - 彻底废除函数体内 `const lastReadPage = progressEl` 的局部影子赋值缝合模式；
   - 变量命名全面以正统语义的 `lastReadPage` 为单一事实源，仅在最终 `return` 导出对象中为第三方或遗留代码提供 `@deprecated` 兼容桥梁。

### <a id="sec-75"></a>§75 搜索历史沉淀、状态跨页驻留与多意图浮层防冲突架构（Search History, State Retention & Multi-Intent Popover Decoupling Architecture）

针对书架多维淘书检索输入框的会话级状态保持、端侧历史词沉淀及多浮层互斥设计：

1. **跨路由检索状态驻留（Session-level State Retention）**：
   - 彻底修复从书架点击漫画进入详情/阅读器后返回时搜索框被意外擦除的问题；
   - `useShelfState` 统一纳入 `searchActiveCommand` 响应式状态，在会话生命周期内单例保持当前激活的指令胶囊（如 `/台词`、`/作者`、`/车号`）及检索词；
   - 调整 `useShelfSearch` 的 watcher 触发时序，杜绝初次挂载时将空字符串强制覆写全局书架状态；以图搜图（`useImageSearch`）搜图结果与预览胶囊在会话内跨页往返完整保留。
2. **端侧轻量搜索历史沉淀（Lightweight Client-Side Search History）**：
   - 遵循项目全局命名规范，基于端侧 `localStorage['comic-shelf:search-history:v1']` 驱动，保持读者隐私绝对隔离，0 服务端开销；
   - 严格遵循 LRU 淘汰机制，上限设定为 8 条；重复检索自动置顶，超出自动淘汰最旧项；
   - **严格防抖、语法防御与拼音中间态隔离**：仅在按下 `Enter` 确认搜索、点击书架漫画卡片进入详情/阅读、或点击台词浮层命中条目直达分镜时沉淀有效关键词，杜绝输入过程中的拼音中间态垃圾数据；未激活指令模式下的斜杠指令语法（如 `/` 或 `/未知指令`）严格拦截不沉淀，杜绝误录导致书架过滤置空的死循环。
3. **快捷指令多态沉淀与印章标签（Slash Command History with Ink Seals）**：
   - 带参数指令（`/台词`、`/作者`、`/车号`）同步收纳进历史，在历史浮层中以专属朱砂微标呈现（如 `[台词] xxx`）；点击一键切回该指令专注模式并填词重搜；
   - 过滤无参数即时动作（`/随机` 抽一本），防范空指令污染历史。
4. **多意图浮层零冲突调度（Zero-Collision Multi-Intent Popover Hierarchy）**：
   - **空态显式唤醒**：仅在输入框聚焦（Focus）且当前内容为空（`searchInput.trim() === ''`）且未处于命令胶囊模式时展示 `SearchHistoryMenu.vue`；
   - **键入即刻避让**：读者一旦开始键入任何字符或 `/`，历史浮层即刻隐藏，无缝让位给即时筛选列表与快捷指令选单（`SearchCommandMenu.vue`）；
   - **无障碍、全键盘契约与触控防护**：严格遵循 WAI-ARIA Combobox / Listbox 规范，浮层内部按键配置 `tabindex="-1"` 排除 Tab 焦点序列；支持 `↑` / `↓` 方向键高亮选词、`Enter` 填词提交、`Delete` 键单条删除、`Tab` 键向后失焦自动平滑关闭；移动端删除按钮通过 `::after` 扩展至 44×44px 规范触控热区，杜绝触屏误触父级跳转。
5. **Combobox 候选列表与通用 Top-layer Popover 的架构正交防线（Combobox Listbox vs Generic Popover Orthogonality）**：
   - **机制冲突与不复用原因**：通用弹出层 `AppPopover.vue` 基于 HTML 原生 `popover="auto"` 运行于浏览器的 Top-layer（顶层画布），带有底层的原生 Light Dismiss 机制。在实时打字的搜索输入框（Combobox）中，用户高频键入文本或呼出输入法（IME）时，焦点处于普通 DOM 层，浏览器底层的 Popover API 会误判为外部交互而引发浮层闪退；此外原生 `popover="auto"` 的 ESC 监听会强行抢占搜索框专属的三级阶梯式退出（退浮层 -> 清文本 -> 销胶囊）。
   - **架构归位原则**：严格将「按钮触发的独立 Top-layer 富面板（`AppPopover`）」与「表单复合输入内联候选列表（Combobox Listbox，如 `SearchCommandMenu`、`SearchHistoryMenu`）」解耦为两个正交模式；各搜索浮层保持内聚独立与满宽几何贴合，不引入多余的 Slot Shell 抽象层，坚守轻量、直观与高维护性。

### <a id="sec-76"></a>§76 浏览器扩展案头配置、现代折叠抽屉动效与胶囊群无障碍焦点架构（Browser Extension Options, Details-Content Animation & Accessible Chip System Architecture）

针对纸间 Chrome 浏览器扩展选项页（`options.html` / `options.js`）的视觉统一度、图源分流管理交互与无障碍健壮性：

1. **案头视觉规范同构（Extension Theming & Design Tokens Conformance）**：
   - 彻底废除硬编码深色与 Chrome 默认样式，全量对齐 `tokens.css` 核心变量体系；
   - 支持 `@media (prefers-color-scheme: dark)` 亮暗自适应双模，亮色采用米暖纸底 `--paper-0` 与浓墨 `--ink-0`，暗色采用纸墨深调与明朱砂 `--accent`；浅色模式下针对正文辅助说明将 `--ink-2` 加深至 `#595349`，实测保证 WCAG AA 5.3:1 高保真对比度；
   - 坚守零 Unicode 伪字符铁律，配置页所有状态提示、清除徽标、加载指示均基于纯内联 SVG 矢量图标渲染。
2. **现代折叠抽屉动效渐进增强（Modern CSS `::details-content` Animation）**：
   - 基于 Chromium 原生现代 CSS 特性，内置三大图源 11 个官方发布页域名通过 `<details class="builtin-drawer">` 实现平滑高度过渡；
   - 样式利用 `interpolate-size: allow-keywords;` 与 `::details-content { transition: height 0.32s var(--ease-spring), content-visibility 0.32s allow-discrete; height: 0; overflow: clip; }`；
   - 搭配 Chevron 矢量图标随 `[open]` 状态顺滑旋转 180°，并兼容 `prefers-reduced-motion: reduce` 静默降级，实现 0 JS 开销的极致平滑折叠体验。
3. **分流胶囊群微交互、触控外扩与键盘焦点回退（Accessible Tag Chips, Touch Expansion & Focus Restoration）**：
   - **触控底线（WCAG 2.5.5）**：微型移除按钮通过 `::before { position: absolute; inset: -12px; }` 物理外扩点击热区至 ≥44×44px，平板与触摸板零误触；
   - **键盘焦点回退（Focus Restoration）**：在通过键盘 `Space` / `Enter` 触发删除某 Chip 后，算法自动将焦点平滑转移到相邻下一个 Chip（若为末项则前移，空列表则安全回退至输入框），彻底杜绝焦点坠落至 `<body>` 的 Ghost Focus 恶疾；
   - **长文本截断防御**：Chip 内部域名挂载 `max-width: 220px; text-overflow: ellipsis;`，防御超长域名撑爆卡片盒模型。
4. **单提交语义、防御性 URL 校验与草稿脏状态逃生（Single Submit Semantics, RFC URL Validation & Dirty State Guard）**：
   - **RFC URL 严格校验**：`validateServerUrl` 基于标准 `new URL()` 校验，严格限制 http/https 协议并核验有效主机名，阻断非法输入污染存储；
   - **脏状态感知与离开保护**：实时比对当前草稿与持久化快照，当发生变更时在保存按钮激活高亮小黄点，并在 `window.onbeforeunload` 注册离开警示，防止读者误关标签页静默丢失心血；
   - **逃生与快捷保存**：提供「重置修改」快捷逃生通道恢复原状；全局捕获 `Ctrl+S` / `Cmd+S` 拦截浏览器默认保存网页窗口，直达配置保存。
5. **通知推送可控与上下文单向直达（Notification Opt-out & Context-Aware Silent Navigation）**：
   - **通知推送即时落盘开关**：选项页提供即时落盘存储的「接收系统通知推送」独立开关；关闭时彻底阻断系统弹窗气泡，仅通过工具栏图标彩色短角标反馈状态，彻底规避操作系统专注助手/通知中心对声音和横幅的拦截；
   - **智能上下文单向直达与双向白名单防线**：在漫画页面点击扩展图标，经分流域名白名单核验（严格排除纸间自身路由与无关网页假阳性），直接在新标签页打开纸间该本子详情页并在后台静默确保入库；纯跳转上下文下对正常入库保持静默（不闪烁「已在」或「✓」角标），若发生服务未连或鉴权失败等异常则仍保留轻量错误反馈；右键点选超链接同样接入白名单防御，拦截非法广告外链；杜绝过度工程化的逆向跳出抽象，严格遵循单体收藏馆「纸间即归宿」的设计哲学。

### <a id="sec-77"></a>§77 案头报头瘦身、静态 AVIF 插画池与详情页按需立体鉴赏边界（Masthead Consolidation, Static AVIF Pool & On-Demand Cover Parallax）

1. **案头报头直入藏书（Masthead Consolidation）**：
   - 全部藏书视图下，`LibraryHero.vue` 废除营销着陆页式双行大标语、独立统计条与重复的 4 来源胶囊排，收敛为单行紧凑案头报头（书架标题 + 内联 `tabular-nums` 统计 + 单一「收录新卷」下拉菜单），让首屏直达藏书封面；单源收录视图仍保留紧凑左右工作台；
   - 顶栏（`AppHeader.vue`）移除非序列来源编号前缀与静态口号，馆长退出按钮升格为 `AppPopover` 会话浮层防误触登出；发现页（`DiscoveryView.vue`）移除装饰性胶囊；中文状态与提示文本回归 `--font-body` 并统一使用 `font-variant-numeric: tabular-nums`，`--font-mono` 仅保留给车号、ID 与路径；
   - `LibraryView.vue` 编排逻辑下沉至 `useLibraryPage.ts`，严格守住视图脚本 ≤150 行红线（§52）；归档抽屉内卡片隐藏冗余「已读」角标，`ComicCard.vue` 以图搜图 `.match-stamp` 落位于封面左下角防碰撞，且触屏交互禁止在 `touchstart` 注入叠牌 DOM 或触发卡片内 Tooltip，根治移动端卡片需点击两次才进入详情的问题。
2. **静态彩插离线 AVIF 与水印静动分离（Static Illustration Pool vs Animated Loader）**：
   - 遵循 ADR 0012，后端书库画页与衍生封面/缩略图维持原格式零转码与 WebP；
   - 前端 `public/` 一次性离线静态彩插（`loading-1..11.avif`）采用 AVIF（q=58），动画加载图 `loading-tiya.webp` 截帧减半；`useIllustrationPool` 暴露 `getRandomStaticIllustration()` 专供 `AmbientWatermark.vue` 全屏背景水印使用，物理杜绝全屏背景拉取大体积动态图，并移除水印层常驻 `will-change: opacity`。
3. **详情页封面阶梯清晰度与按需立体鉴赏（Detail Cover Fidelity & Isolated Parallax）**：
   - `CoverCarousel.vue` 采用 `sizes="(max-width: 680px) 120px, 360px"`（移动端保持 360w 秒开，桌面高分屏自动升级 720w）；
   - 通过 `CoverParallaxModal.vue` 提供默认关闭、零首屏开销的按需「立体鉴赏」弹层：封面画框直接悬浮于弹窗暖纸底面（`--paper-1` 底色 + `1px solid var(--line)` + `--shadow-3`，无黑色外框黑边）；点击后才动态加载独立 chunk `parallax-runtime`（含 `img-auto-parallax` Web Component），并将 `parallax-runtime`、`.onnx`、`.wasm` 全部排除出 Workbox 预缓存；初始化前探测 WebGPU `shader-f16` 能力，不支持时自动切至本地随包 `fastdepth` 模型（0 外部 CDN 请求），并遵循 `prefers-reduced-motion` 与无 WebGPU 静默回退高清静态封面。
4. **评审收尾加固（Post-Review Hardening）**：
   - 封面角标（以图搜图匹配 / 新话 / 在读）底色统一收敛为 `tokens.css` 的 `--stamp-accent-bg`（亮色 92%、暗色 68% 压暗朱砂），组件内不再内联 `if(media(prefers-color-scheme))` 三份副本；
   - 触屏能力探测收敛为全局共享的 `useTouchDevice()`（`createSharedComposable` + 单一 `matchMedia`），书架 N 张卡片不再各注册一份监听；卡片键盘聚焦反馈改用 `.comic-card:has(:focus-visible)`，卡内收藏按钮聚焦同样抬起，触屏点按不误触发（PITFALLS #185）；
   - `CoverCarousel.vue` 仅以原生 `scrollend`（Chromium 114+ / Safari 26.2+，落在基线内）同步居中索引，移除防抖 `scroll` 兜底；详情页互跳组件复用时监听 `covers` 变化归位首张，避免箭头禁用态沿用上一本索引；
   - `vite.config.ts` 的 `parallax-runtime` 分包正则修正 `@vgpu/*` 作用域包匹配，并删除与正则重复的 `id.includes('node_modules')` 前置判断。
