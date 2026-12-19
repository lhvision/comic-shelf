# CSS 前瞻技术雷达（CSS Foresight Radar）

> **用途**：纸间（Paper Room）项目的 CSS 现代特性追踪文档。记录已落地用法、降级方案与尚在草案中的特性，供下一次迭代直接查阅，无需重复读 MDN 或频繁回查张鑫旭老师专栏。
>
> **目标浏览器基线**：**Chromium 148+（桌面端及 Android 10+ Chrome / Edge / WebView 148+、Samsung Internet 31.0+）与 Safari / iOS / iPadOS 27.3+**（显式不考虑 Firefox 兼容，见 `AGENTS.md` 不变量 6；对 Safari 27.3 仍未跟进的 Chrome/Samsung 前沿特性继续保留渐进增强回退）。
>
> **维护约定**：每次引入新 CSS 特性或发现规范升级时，更新对应条目的 **状态** 与 **用法片段**。

---

## 目录

1. [兼容性快查表](#1-兼容性快查表)
2. [已落地特性（Shipped）](#2-已落地特性shipped)
   - [2.1 `light-dark()` — 双相原子色彩令牌](#21-light-dark--双相原子色彩令牌审慎评估与双层回退守则)
   - [2.2 `color-mix(in oklab, ...)` — 色彩混合](#22-color-mixin-oklab---色彩混合)
   - [2.3 `@container (inline-size)` — 容器查询](#23-container-inline-size--容器查询)
   - [2.4 `@layer` — 级联层](#24-layer--级联层)
   - [2.5 CSS Nesting（`&`）](#25-css-nesting)
   - [2.6 `@property` — 带类型的自定义属性](#26-property--带类型的自定义属性)
   - [2.7 HTML Popover API (`popover="auto"`) — 原生顶层浮层体系](#27-html-popover-api-popoverauto--原生顶层浮层体系)
   - [2.8 CSS Anchor Positioning — 锚点定位与动态指示器](#28-css-anchor-positioning--锚点定位与动态指示器)
   - [2.9 全局 View Transitions API (`startViewTransition`) — 页面级丝滑过渡](#29-全局-view-transitions-api-startviewtransition--页面级丝滑过渡)
   - [2.10 `-webkit-line-clamp` 与多行文本截断体系（W3C 兼容规范与单源收敛）](#210--webkit-line-clamp-与多行文本截断体系w3c-兼容规范与单源收敛)
   - [2.11 `font-size-adjust` — 字形度量均衡与微型字阶渲染（Baseline 2024）](#211-font-size-adjust--字形度量均衡与微型字阶渲染baseline-2024)
   - [2.12 `srcset` 与 `sizes` — 响应式阶梯封面与多密屏幕自适应（HTML5/CSS 媒体管线）](#212-srcset-与-sizes--响应式阶梯封面与多密屏幕自适应html5css-媒体管线)
   - [2.13 `HTML5 <dialog>` 与原生顶层模态体系（Top Layer Dialog & Baseline 2022/2026）](#213-html5-dialog-与原生顶层模态体系top-layer-dialog--baseline-20222026)
   - [2.14 `CSS Counters` 与网格超出余量指示体系（CSS Counters & Overflow Indicators）](#214-css-counters-与网格超出余量指示体系css-counters--overflow-indicators)
   - [2.15 `@starting-style` 与 Compositor 离散动画（废除 JS FLIP 消除高刷重排）](#215-starting-style-与-compositor-离散动画废除-js-flip-消除高刷重排)
   - [2.16 动静分相栅格化架构与首帧超采样（Render Scale Separation & Instant Supersampling — ADR 0038）](#216-动静分相栅格化架构与首帧超采样render-scale-separation--instant-supersampling--adr-0038)
   - [2.17 CSS `if()` 行内条件函数](#217-css-if-行内条件函数)
   - [2.18 CSS `@function` 自定义函数](#218-css-function-自定义函数)
   - [2.19 现代排版、表单与语义收敛（`field-sizing` / `text-box` / `<search>` / `clip-path` / Level 4 范围语法）](#219-现代排版表单与语义收敛field-sizing--text-box--search--clip-path--level-4-范围语法)
   - [2.20 `corner-shape` — 原生内凹切角与古籍票笺轮廓（双引擎已就绪）](#220-corner-shape--原生内凹切角与古籍票笺轮廓双引擎已就绪)
   - [2.21 `<meta name="text-scale" content="scale">` — 尊重系统字体缩放](#221-meta-nametext-scale-contentscale--尊重系统字体缩放android--chrome-progressive-opt-in)
3. [渐进增强特性（Progressive Enhancement）](#3-渐进增强特性progressive-enhancement)
   - [3.1 `interpolate-size: allow-keywords` 与 CSS Grid 复合轨道](#31-interpolate-size-allow-keywords-与-css-grid-复合轨道)
   - [3.2 `::details-content` — 原生展开内容伪元素](#32-details-content--原生展开内容伪元素)
   - [3.3 `@container scroll-state(...)` — 滚动状态容器查询](#33-container-scroll-state---滚动状态容器查询)
   - [3.4 `scroll-timeline` 与 `view-timeline` — 滚动驱动动画](#34-scroll-timeline-与-view-timeline--滚动驱动动画dual-track-渐进增强架构)
   - [3.5 `popover="hint"` — 非互斥轻量浮层与多层叠加](#35-popoverhint--非互斥轻量浮层与多层叠加)
   - [3.6 `@container anchored(fallback)` — 锚点容器查询与小三角自适应翻转](#36-container-anchoredfallback--锚点容器查询与小三角自适应翻转)
   - [3.7 `Element.prototype.startViewTransition` — 局部作用域视图过渡](#37-elementprototypestartviewtransition--局部作用域视图过渡)
   - [3.8 Interest Invokers API (`interestfor`) — 声明式悬停意图交互](#38-interest-invokers-api-interestfor--声明式悬停意图交互)
   - [3.9 Invoker Commands API (`commandfor` & `command` / `CommandEvent`)](#39-invoker-commands-api-commandfor--command--commandevent)
   - [3.10 `ToggleEvent` 体系（`beforetoggle` / `toggle` 与 `source` 属性）](#310-toggleevent-体系beforetoggle--toggle-与-source-属性)
   - [3.11 CSS Carousel 原生轮播体系（`::scroll-button()` / `::scroll-marker()` 与 `:target-current`）](#311-css-carousel-原生轮播体系scroll-button--scroll-marker-与-target-current)
   - [3.12 `CSS Gap Decorations`（`column-rule` / `row-rule` / `rule-break` / `rule-visibility-items`）— Flex/Grid 间隙装饰线体系](#312-css-gap-decorationscolumn-rule--row-rule--rule-break--rule-visibility-items-flexgrid-间隙装饰线体系)
   - [3.13 `flex-wrap: balance` — 弹性多行胶囊平衡折行](#313-flex-wrap-balance--弹性多行胶囊平衡折行)
4. [实验草案与非双引擎特性（Experimental / Reference）](#4-实验草案与非双引擎特性experimental--reference)
   - [4.1 CSS `if()` 行内条件函数（已晋升落地，见 §2.17）](#41-css-if-行内条件函数已晋升落地见-217)
   - [4.2 CSS `@function` 自定义函数（已晋升落地，见 §2.18）](#42-css-function-自定义函数已晋升落地见-218)
   - [4.3 `@container style(...)` 样式容器查询（范围语法）](#43-container-style-样式容器查询范围语法)
   - [4.4 CSS `progress()` 数学函数](#44-css-progress-数学函数)
   - [4.5 CSS 动态鼠标跟随锚点（Mouse-Follow Anchor）](#45-css-动态鼠标跟随锚点mouse-follow-anchor)
   - [4.6 `text-fit` — 容器宽度文字自动适配（Stage 1-2 / Chrome 150+）](#46-text-fit--容器宽度文字自动适配stage-1-2--chrome-150)
   - [4.7 CSS `border-shape`、`polygon(round)` 与 `shape()` 一体化轮廓裁切](#47-css-border-shapepolygonround-与-shape-一体化轮廓裁切)
   - [4.8 `contrast-color()` — 背景对比色自动推导（Baseline 2026 / 评估否决）](#48-contrast-color--背景对比色自动推导baseline-2026--评估否决)
   - [4.9 `attr()` — CSS Values Level 5 高级类型解析（双引擎已就绪 / 评估归档）](#49-attr--css-values-level-5-高级类型解析双引擎已就绪--评估归档)
   - [4.10 CSS Wrapped 2026 交集筛选与排除归档](#410-css-wrapped-2026-交集筛选与排除归档)
5. [升级路线图（Roadmap）](#5-升级路线图roadmap)
6. [参考资源（MDN & 博客专栏）](#6-参考资源mdn--博客专栏)

---

## 1. 兼容性快查表

> 数据来源：MDN BCD + Can I Use，更新于 2026-12。本项目目标基线：**Chromium 148+（桌面端及 Android 10+ Chrome / Edge / WebView 148+、Samsung Internet 31.0+）& Safari / iOS / iPadOS 27.3+**（不考虑 Firefox）。表中 `Chrome / Android` 列版本号同时适用于桌面 Chrome / Edge、Chrome for Android 与 Android System WebView（148+ 要求 Android 10+；Samsung Internet 31.0+ 核内完整支持 `Temporal`、`<meta name="text-scale">`、`border-shape`、`text-decoration-skip-ink: all` 与 `@supports at-rule()`，尚缺 Chrome 149+ `row-rule`、Chrome 150+ `text-fit` / `named-feature()` 与 Chrome 151+ 完整 `popover="hint"`）。

| 特性 / API                                             |           Chrome / Android            |             Firefox              |                Safari                 |                 规范状态 / Baseline                  |                                                                                              本项目落地状态                                                                                               |
| :----------------------------------------------------- | :-----------------------------------: | :------------------------------: | :-----------------------------------: | :--------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: |
| `light-dark()`                                         |                 123+                  |               120+               |                 17.5+                 |                   ✅ Baseline 2024                   |                                                             ⚠️ 审慎评估（`tokens.css` 已清剿 `oklch()` 前冗余 `#hex`，保留暗色 `@media` 块）                                                              |
| `color-mix(in oklab, ...)`                             |                 111+                  |               113+               |                 16.2+                 |                   ✅ Baseline 2023                   |                                                                                 ✅ 已落地（tokens.css / 柔和半透明色阶）                                                                                  |
| `@container (inline-size)`                             |                 105+                  |               110+               |                  16+                  |                   ✅ Baseline 2023                   |                                                              ✅ 已落地（`ComicCard` / `MetadataPanel` / `ChapterCard` / `DirectPassModal`）                                                               |
| `@layer`                                               |                  99+                  |               97+                |                 15.4+                 |                   ✅ Baseline 2022                   |                                                                    ✅ 已落地（main.css 四层级联声明，对接 UnoCSS `outputToCssLayers`）                                                                    |
| CSS Nesting (`&`)                                      |                 120+                  |               117+               |                 17.2+                 |                   ✅ Baseline 2024                   |                                                                               ✅ 已落地（全站 SFC 样式规范，限制最大 3 层）                                                                               |
| `@property`                                            |                  85+                  |               128+               |                 16.4+                 |                   ✅ Baseline 2024                   |                                                               ✅ 已落地（遮罩变量 / --shimmer-pos / --card-glow-color / --card-glow-size）                                                                |
| `:has()` (Parent / Relational Selector)                |                 105+                  |               121+               |                 15.4+                 |                   ✅ Baseline 2023                   |                                                                 ✅ 已落地（body:has(dialog[open]) 锁屏与 .input-wrap:has(:user-invalid)）                                                                 |
| `:user-invalid` (Interaction Form Validation)          |                 119+                  |               88+                |                 16.5+                 |                   ✅ Baseline 2023                   |                                                                        ✅ 已落地（`GatePasswordInput.vue` / 失焦校验与防提早报错）                                                                        |
| `text-wrap: pretty` (Typographic Rag & Orphan Prev)    |                 117+                  |                ⏳                |                  18+                  |               🔶 Newly Available 2024                |                                                                        ✅ 已落地（`main.css` / p, blockquote 多行段落防孤字排版）                                                                         |
| CSS Subgrid (`subgrid`)                                |                 117+                  |               71+                |                  16+                  |                   ✅ Baseline 2023                   |                                                                             ⏳ 候选/评估中（卡片网格跨卡片行高刚性对齐候选）                                                                              |
| **Standard Scrollbars (`scrollbar-width/color`)**      |                 121+                  |               64+                |                 17.2+                 |                   ✅ Baseline 2024                   |                                                                             ✅ 已落地（`main.css` / 跨端标准墨色纸本滚动条）                                                                              |
| **HTML Popover (`auto`/`manual`)**                     |                 114+                  |               125+               |                  17+                  |                   ✅ Baseline 2024                   |                                                                       ✅ 已落地（`AppPopover` / `AppDropdown` / `StoragePopover`）                                                                        |
| **HTML Popover (`hint`)**                              |      151+<br>_(133–150 partial)_      |               153+               |                 27.3+                 |               🔶 Limited Availability                |                              ✅ 已落地（`AppTooltip.vue`；Safari/iOS 27.3+、Chrome 148+、Samsung 31.0+ 均识别 `hint`，已移除运行时 `auto` 降级，仅保留展开期 `Escape` 兜底）                              |
| **CSS Carousel (`::scroll-marker/button`)**            |                 135+                  |                ⏳                |                  ⏳                   |               🔶 Newly Available 2025                |                                     📦 已实证并主动退场（存档：曾在 `CoverCarousel.vue` 落地零 JS 指示点，后因与下方工具栏热区重叠易误触且与左右按钮/滑动冗余而移除）                                     |
| **CSS Gap Decorations (`row-rule` / `column-rule`)**   |                 149+                  |                ⏳                |                  ⏳                   |               🔶 Newly Available 2026                |                                                                             ✅ 渐进增强（`MetadataPanel.vue` 双列网格装饰线）                                                                             |
| **`flex-wrap: balance`**                               |                 150+                  |                ⏳                |                  ⏳                   |               🔶 Limited Availability                |                                                                  ✅ 渐进增强（`main.css` `.cluster` / `TagFilterBar.vue` 标签平衡换行）                                                                   |
| **HTML5 `<dialog>` (Top Layer)**                       |                  37+                  |               98+                |                 15.4+                 |                   ✅ Baseline 2022                   |                                                                                   ✅ 已落地（`Modal.vue` 核心弹窗基建）                                                                                   |
| **`<dialog closedby="any">`**                          |                 134+                  |               141+               |                 27.3+                 |                   ✅ Baseline 2026                   |                                                    ✅ 已落地（`Modal.vue`；保留蒙层点击兜底防 Chrome 148–153 触控穿透 `crbug 425579196` 及淡出/jsdom）                                                    |
| **Invoker Commands (`commandfor`)**                    |                 135+                  |               144+               |                 26.2+                 |                ✅ Baseline 2025/2026                 |                                                              ✅ 已落地（`Modal` / `AppPopover` 原生调用 + 隐式锚点绑定，`ToggleEvent` 同步）                                                              |
| **`ToggleEvent` (`beforetoggle/toggle`)**              |    114+ (popover)<br>132+ (dialog)    | 125+ (popover)<br>133+ (dialog)  |     17+ (popover)<br>26+ (dialog)     |                ✅ Baseline 2025/2026                 |                                                                            ✅ 已落地（`Modal.vue` / `AppPopover.vue` 状态机）                                                                             |
| **Interest Invokers (`interestfor`)**                  |                 149+                  |                ⏳                |                  ⏳                   |               🔶 Limited Availability                |                             📋 储备特性（HTML 规范仅对 `<button>`/`<a>`/`<area>` 生效；通用容器 `AppTooltip.vue` 已移除非法挂载，改由纯 CSS Anchor + `popover="hint"` 驱动）                              |
| **CSS Anchor Positioning API**                         |                 125+                  |               147+               |                  26+                  |                ✅ Baseline 2025/2026                 |                                                           ✅ 已落地（`AppPopover` 隐式锚点 / `AppTooltip` 惰性锚点 / `SegmentedTabs` 胶囊滑块）                                                           |
| **`@container anchored(fallback)`**                    |                 143+                  |                ⏳                |                  ⏳                   |                   🧪 Experimental                    |                                                                        ✅ 渐进增强（`AppPopover` / `AppTooltip` 小三角自适应翻转）                                                                        |
| **全局 View Transitions API**                          |        111+<br>_(125+ types)_         |      144+<br>_(147+ types)_      |        18+<br>_(18.2+ types)_         |                ✅ Baseline 2024/2025                 |                                                                             ✅ 已落地（`src/router/index.ts` 跨页面路由推进）                                                                             |
| **`-webkit-line-clamp` / `line-clamp`**                |    6+ (前缀)<br>_(Preview 无前缀)_    | 68+ (前缀)<br>_(Preview 无前缀)_ | 5+ (前缀)<br>_(18.2-18.3 误开已回退)_ | ✅ W3C 兼容事实标准（前缀）<br>⏳ 规范草案（无前缀） |                                                                          ✅ 已落地（`AppTextClamp.vue` / Wind4 `.line-clamp-*`）                                                                          |
| **`font-size-adjust`**                                 |                 127+                  |     3+<br>_(92+ two-values)_     |      16.4+<br>_(17+ two-values)_      |                   ✅ Baseline 2024                   |                                                                           ✅ 渐进增强（微标 `--text-caption` 与多语言字形排版）                                                                           |
| **`CSS Counters` (`counter-reset`)**                   |                 全通                  |               全通               |                 全通                  |             ✅ Baseline Widely Available             |                                                                                ✅ 已落地（页面网格与折叠指示双轨混合架构）                                                                                |
| **动静分相高分栅格化架构 (ADR 0038)**                  |                 全通                  |               全通               |                 全通                  |             ✅ Baseline Widely Available             |                                                              ✅ 已落地（`usePageZoom.ts` / `ReaderViewport.vue` 1:1 原画清晰度与首帧超采样）                                                              |
| **`scroll-margin-top` / `scroll-padding`**             |                 全通                  |               全通               |                 全通                  |             ✅ Baseline Widely Available             |                                                                                 ✅ 已落地（画卷折叠平滑回顶吸顶锚点补偿）                                                                                 |
| **`srcset` / `sizes` (`w` 描述符)**                    |         38+<br>_(34+ srcset)_         |               38+                |         9.1+<br>_(8+ srcset)_         |                   ✅ Baseline 2016                   |                                                                      ✅ 已落地（全站统一 `sizes="(max-width: 680px) 120px, 240px"`）                                                                      |
| **`sizes="auto"` (懒加载原生联动)**                    |                 126+                  |               150+               |            27+ _(partial)_            |                   ✅ Baseline 2026                   |                                                                        ⚠️ 实测避坑（双档架构因 DPR 放大拉大图，维持人工低估规范）                                                                         |
| **局部 Element-Scoped VT**                             |                 147+                  |                ⏳                |                  ⏳                   |                      🧪 Stage 2                      |                                                                   📋 前瞻储备（Safari 未支持；原零调用 `useViewTransition.ts` 已退役）                                                                    |
| `interpolate-size: allow-keywords`                     |                 129+                  |                ⏳                |                  ⏳                   |               🔶 Limited Availability                |                                                                       ✅ 已落地（TagFilterBar / MetadataPanel / ImportPanel 展开）                                                                        |
| `::details-content`                                    |                 131+                  |               143+               |                 18.4+                 |               🔶 Limited Availability                |                                                                                 ✅ 渐进增强（main.css 全局 details 动画）                                                                                 |
| **`content-visibility: auto` / `contain-intrinsic-*`** |                 108+                  |               130+               |                  26+                  |                   ✅ Baseline 2025                   | ✅ 已落地（`ReaderViewport` 翻页模式、`ReaderFilmstrip` 胶片组 `:is(:hover, :focus-within)` 解除、目录卡片、`AppDropdown` 长列表屏外项 `:nth-child(n + 16)`；竖向连续全模式仅用 `contain: layout style`） |
| `scroll-timeline` / `view-timeline`                    |                 115+                  |              111+🚩              |                  26+                  |           ✅ Baseline 2026（双引擎已就绪）           |                                            ✅ 已落地（`ReaderView`/`ReaderViewport`/`AppHeader`/`ChapterSwitcher`/`CoverCarousel`，去 `@supports` 与 JS 哨兵）                                            |
| `@container scroll-state(...)`                         |       133+<br>_(scrolled 144+)_       |                ❌                |                  ❌                   |                   🧪 Experimental                    |                                                                         ⚠️ Safari/iOS ❌ 且 LightningCSS 解析限制，降级为 VueUse                                                                          |
| `@container style(...)`                                |       111+<br>_(范围语法 142+)_       |               151+               |        18+<br>_(范围语法 ❌)_         |                     🔶 有限支持                      |                                                                           — 暂未采用（范围语法尚缺 Safari 支持，见 §4.3 勘误）                                                                            |
| `CSSStyleSheet` (Constructable)                        |                  73+                  |               101+               |                 16.4+                 |                   ✅ Baseline 2023                   |                                                                                     ⚠️ 与 Vue SFC scoped CSS 模式冲突                                                                                     |
| CSS `progress()` 数学函数                              |                 138+                  |               155+               |                  26+                  |               🔶 Newly Available 2026                |                                                                         ✅ 已落地（`AppProgressBar` 原生直驱，移除 JS 变换回退）                                                                          |
| CSS 动态鼠标跟随锚点                                   |                 144+                  |                ⏳                |                  27+                  |                      🧪 Stage 2                      |                                                                                 📋 路线图（未来漫画阅读器局部高倍放大镜）                                                                                 |
| **`text-box` (`text-box-trim` / `text-box-edge`)**     |                 133+                  |                ❌                |                 18.2+                 |       🔶 Limited Availability（双引擎已就绪）        |                                        ✅ 已落地（`main.css` `.cache-check` / 导入设置行 / `GuestModal` / `StoragePopover` / `CreateComicView` 单行图标文字对齐）                                         |
| **`text-fit`**                                         |                 150+                  |                ❌                |                  ❌                   |                      🧪 Stage 2                      |                                                    ✅ 渐进增强（`ReaderTopBar` `.text-fit-shrink` / `MetadataPanel` `.meta-id`，Safari 回退 ellipsis）                                                    |
| **`corner-shape`（`scoop`/`bevel`/`squircle`）**       |                 139+                  |            _preview_             |                 27.3+                 |       🔶 Limited Availability（双引擎已就绪）        |                                                             ✅ 已落地（`DirectPassModal` 已签发借阅笺 / `GuestSuccessVoucher` 访客通行凭据）                                                              |
| **`shape()`（`<basic-shape>` 矢量路径）**              |                 135+                  |               148+               |                 18.4+                 |                   ✅ Baseline 2026                   |                                                   ✅ 已落地（`ComicCard` 顶层封面 `.cover-front` 左上同心 S 形喜欢内凹槽，零渐变锯齿，取代多层 `mask`）                                                   |
| **`border-shape` / `polygon(round ...)`**              | 147+ / 150+<br>_(Samsung 31.0+ / ❌)_ |                ❌                |                  ❌                   |                   🧪 Experimental                    |                               ✅ 渐进增强（`ComicCard` 顶层封面在 Chromium 148+/Samsung 31.0+ 基线原生贴合描边+阴影；Safari 27.3 回退 `clip-path: shape()` + 退让切口底影）                               |
| CSS `if()` 行内条件                                    |                 137+                  |                ❌                |                 27.3+                 |       🔶 Limited Availability（双引擎已就绪）        |                                                                  ✅ 已落地（单属性 `@media`/`@supports` 内联收敛，LightningCSS 0 告警）                                                                   |
| CSS `@function`                                        |                 139+                  |                ❌                |        27.3+ _(MWG BCD 未录)_         |       🔶 Limited Availability（双引擎已就绪）        |                                                            ✅ 已落地（`--mix()` / `--reader-bubble-glow()`，LightningCSS 非致命 minify 告警）                                                             |
| **`field-sizing: content`**                            |                 123+                  |               152+               |                 26.2+                 |                   ✅ Baseline 2026                   |                                                                    ✅ 已落地（`main.css` `.field-textarea` 自动撑高 + `4.5lh`–`14lh`）                                                                    |
| **HTML `<search>` 语义元素**                           |                 118+                  |               118+               |                  17+                  |                   ✅ Baseline 2023                   |                                                                 ✅ 已落地（`LibraryView.vue` 原生 `<search>` 取代 `div[role="search"]`）                                                                  |
| **Media / Container 范围语法 (`width <= ...`)**        |              104+ / 105+              |            63+ / 110+            |              16.4+ / 16+              |                   ✅ Baseline 2023                   |                                                                  ✅ 已落地（全站 24 处 `@media` / `@container` 升级至 Level 4 范围语法）                                                                  |
| **`contrast-color()`**                                 |                 147+                  |               146+               |                  26+                  |               🔶 Newly Available 2026                |                                                                   🚫 经 ui.md 评估否决（抽干纸墨暖调致水泥灰，击穿 WCAG AA 且暗室穿透）                                                                   |
| **`attr()`（Values Level 5 类型解析）**                |                 133+                  |               155+               |                 27.3+                 |               🔶 Newly Available 2026                |                                                   🚫 不作 UnoCSS 全局预设（动态样式走 Vue `:style` 变量 + `progress()`；仅纯声明式 `data-*` 特例直写）                                                    |
| **`forced-color-adjust: preserve-parent-color`**       |                 106+                  |                ❌                |                  ❌                   |               🔶 Limited Availability                |                           ✅ 已落地（`AppIcon.vue` `@media (forced-colors: active)` 纯 CSS 遮罩图标高对比度防隐身并精确继承父系统色；Safari 未实现 `forced-colors`，ADR 0046）                            |
| **`<meta name="text-scale" content="scale">`**         |       146+<br>_(Samsung 31.0+)_       |                ❌                |                  ❌                   |               🔶 Limited Availability                |                                               ✅ 渐进增强落地（`index.html`；实测修复 `ReaderTopBar` / `CacheProgress` / `DetailActionBar` 200% 缩放溢出）                                                |
| **`interactive-widget=resizes-content`**               |    Android 108+<br>_(Samsung 21+)_    |           Android 133+           |                 27.3+                 |               🔶 Mobile Viewport Meta                |                                 ✅ 渐进增强落地（已合入 `index.html` `<meta name="viewport">`；软键盘弹起时收缩布局视口，桌面端无软键盘静默，待真机复核底栏固定浮层位移）                                 |
| **`text-decoration-skip-ink: all`**                    |       148+<br>_(Samsung 31.0+)_       |               75+                |                 15.4+                 |                   ✅ Baseline 2026                   |                                                            ✅ 已落地（`main.css` `@layer base` `body` 全局继承，避免 CJK/混排下划线压穿字形）                                                             |
| **`@supports at-rule()` / `named-feature()`**          |              148+ / 150+              |            157+ / ❌             |                 27.3+                 |               🔶 Limited Availability                |                               📋 探测契约（`at-rule()` 已于 Chrome 148+/Samsung 31.0+/Safari 27.3+ 就绪，`named-feature()` 缺 Samsung 31.0；探测 `@function` 沿用值表达式）                               |

**图例**：✅ 可用 · 🔶 部分支持 · 🧪 实验旗 · 🚩 需开 Flag · ❌ 未支持 · 🚫 本项目不采用

---

## 2. 已落地特性（Shipped）

### 2.1 `light-dark()` — 双相原子色彩令牌（审慎评估与双层回退守则）

**MDN**：[light-dark()](https://developer.mozilla.org/en-US/docs/Web/CSS/color_value/light-dark)  
**Baseline**：2024 · Chrome 123+ · Firefox 120+ · Safari 17.5+  
**本项目落地决策**：⚠️ **`tokens.css` 已在双引擎基线下移除 `oklch()` 前的 30 行冗余 `#hex` 回退（仅保留无 oklch 配对的 `--accent-contrast: #fff8f2`），暂不全量替换为 `light-dark()`，继续保留 `@media (prefers-color-scheme: dark)` 主题块**

**实战复盘与避坑红线**：

1. **为什么保留 `@media (prefers-color-scheme: dark)` 而不强迁 `light-dark()`**：
   - `light-dark()` 只接受 `<color>` 值，**不能用于非颜色复合属性**（如 `--shadow-*` 多层阴影令牌）；
   - `e2e/tests/modern-css-engine.spec.ts` 校验亮/暗模式下的计算令牌差值（如 `--accent-soft`），保留暗色 `@media` 块结构清晰且与非颜色令牌协同一致；
2. **纸间当前生产色板范式（`oklch()` Chrome 111+ / Safari 15.4+ 双引擎原生直写）**：
   ```css
   :root {
     --paper-0: oklch(0.965 0.014 88);
     --ink-0: oklch(0.225 0.012 70);
     --warning: oklch(0.6 0.11 75);
     --accent-contrast: #fff8f2;
   }

   @media (prefers-color-scheme: dark) {
     :root {
       --paper-0: oklch(0.225 0.012 120);
       --ink-0: oklch(0.935 0.016 88);
       --warning: oklch(0.78 0.14 78);
     }
   }
   ```
3. **后续评估前提**：若未来确需评估局部 `light-dark()`，须保证不拆碎暗色 `@media` 下的非颜色令牌，并通过自动化视觉回归校验 0 色彩偏差。

---

### 2.2 `color-mix(in oklab, ...)` — 色彩混合

**MDN**：[color-mix()](https://developer.mozilla.org/en-US/docs/Web/CSS/color_value/color-mix)  
**Baseline**：2023

**用法**：

```css
/* 透明色柔化 */
--accent-soft: color-mix(in oklab, var(--accent) 13%, transparent);
--line: color-mix(in oklab, var(--ink-0) 15%, transparent);

/* 暗色叠加 */
background: color-mix(in oklab, var(--paper-1) 50%, transparent);
```

**为什么用 oklab 而不是 srgb**：oklab 是感知均匀色彩空间，混合后不会出现"灰泥感"或红绿叠加变棕的问题。

---

### 2.3 `@container (inline-size)` — 容器查询

**MDN**：[CSS Containment / @container](https://developer.mozilla.org/en-US/docs/Web/CSS/@container)  
**Baseline**：2023

**用法**：

```css
/* 1. 卡片外层声明为行内尺寸容器（ComicCard.vue） */
.comic-card {
  container-type: inline-size;
  contain: layout style;
}

/* 2. 卡片内部根据自身宽度自适应（Level 4 范围语法）—— 在窄列宽下紧凑布局，完全解耦全局视口媒体查询 */
@container (width <= 220px) {
  .card-foot {
    align-items: flex-start;
    flex-direction: column;
    gap: var(--space-1);
  }

  .card-progress {
    margin-left: 0;
  }
}
```

---

### 2.4 `@layer` — 级联层

**MDN**：[CSS @layer](https://developer.mozilla.org/en-US/docs/Web/CSS/@layer)  
**Baseline**：2022

**本项目用法（main.css 顶层声明）**：

```css
@layer reset, base, components, utilities;

@layer reset {
  *,
  *::before,
  *::after {
    box-sizing: border-box;
    border: 0 solid;
  }
}
@layer base {
  /* ... */
}
@layer components {
  /* ... */
}
@layer utilities {
  /* ... */
}
```

> **与 UnoCSS 方案 B 协同（ADR 0021）**：`src/main.ts` 第 1–2 行按 `main.css` → `virtual:uno.css` 顺序锁层；`uno.config.ts` 通过 `outputToCssLayers` 将 `shortcuts` 归入 `@layer components`、其余工具类归入 `@layer utilities`；普通页面与业务组件的 `<style scoped>` 保持无层（天然高于 `@layer utilities`），仅允许外部透传 `class` 覆写自身 scoped 样式的公共基础组件按需包裹 `@layer components`。

---

### 2.5 CSS Nesting（`&`）

**MDN**：[CSS Nesting](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_nesting)  
**Baseline**：2024 (Chrome 120+, Firefox 117+, Safari 17.2+)

```css
.import-field {
  border: 1px solid var(--line);

  &:focus-within {
    border-color: var(--accent);
  }

  &.is-invalid:focus-within {
    border-color: var(--danger);
  }
}
```

---

### 2.6 `@property` — 带类型的自定义属性

**MDN**：[@property](https://developer.mozilla.org/en-US/docs/Web/CSS/@property)  
**Baseline**：2024 · Chrome 85+, Firefox 128+, Safari 16.4+  
**本项目落地状态**：✅ 已在 `src/styles/tokens.css` 与 `src/styles/main.css` 全面落地

```css
/* 1. 导航栏双滑块遮罩平滑滑动 */
@property --mask-left {
  syntax: '<length>';
  inherits: false;
  initial-value: 0px;
}

@property --mask-right {
  syntax: '<length>';
  inherits: false;
  initial-value: 0px;
}

/* 2. 纯 CSS 扇形/环形进度条平滑插值参考示例（原 --progress-ratio 已于 AppProgressBar 迁至原生 progress() 后退役） */
@property --progress-ratio {
  syntax: '<percentage>';
  inherits: false;
  initial-value: 0%;
}

.progress-ring-demo {
  display: inline-block;
  aspect-ratio: 1;
  background: conic-gradient(
    var(--accent) var(--progress-ratio),
    color-mix(in oklab, var(--line) 30%, transparent) 0
  );
  transition: --progress-ratio var(--duration-2) var(--ease-out);
}

/* 3. 120Hz GPU 硬件加速纸张骨架屏平滑微光（对称光斑平移，零主线程重排） */
@property --shimmer-pos {
  syntax: '<percentage>';
  inherits: false;
  initial-value: -100%;
}

.skeleton-shimmer {
  background: linear-gradient(
    90deg,
    var(--paper-1) calc(var(--shimmer-pos) - 25%),
    color-mix(in oklab, var(--paper-2) 65%, transparent) var(--shimmer-pos),
    var(--paper-1) calc(var(--shimmer-pos) + 25%)
  );
  animation: shimmer-sweep 1.8s var(--ease-out) infinite;
}

@keyframes shimmer-sweep {
  0% {
    --shimmer-pos: -30%;
  }
  100% {
    --shimmer-pos: 130%;
  }
}

/* 4. 径向渐变光晕 hover 平滑色彩与范围插值（DiscoveryCard 等） */
@property --card-glow-color {
  syntax: '<color>';
  inherits: false;
  initial-value: transparent;
}

@property --card-glow-size {
  syntax: '<percentage>';
  inherits: false;
  initial-value: 60%;
}

.cover-placeholder {
  background:
    radial-gradient(
      circle at top right,
      var(--card-glow-color) 0%,
      transparent var(--card-glow-size)
    ),
    linear-gradient(145deg, var(--paper-1) 0%, var(--paper-2) 100%);
  transition:
    --card-glow-color var(--duration-2) var(--ease-out),
    --card-glow-size var(--duration-2) var(--ease-out);
}

.cover-link:hover .cover-placeholder {
  --card-glow-color: color-mix(in oklab, var(--accent) 25%, transparent);
  --card-glow-size: 70%;
}
```

---

### 2.7 HTML Popover API (`popover="auto"`) — 原生顶层浮层体系

**MDN**：[Popover API](https://developer.mozilla.org/en-US/docs/Web/API/Popover_API)  
**Baseline**：2024 · Chrome 114+, Firefox 125+, Safari 17+  
**参考**：[张鑫旭 JS原生HTML popover实现下拉菜单](https://www.zhangxinxu.com/wordpress/2024/01/js-html-popover-dropdown/)  
**本项目落地状态**：✅ 已在 `AppPopover.vue` / `AppDropdown.vue` / `StoragePopover.vue` / `ReaderPassPopover.vue` 落地

**核心原理与优势**：

1. **顶级渲染层（Top Layer）**：由浏览器将浮层提升至专有顶层，彻底解决父级容器 `overflow: hidden`、`contain: paint` 带来的像素硬截断与 `z-index` 无休止叠加冲突；
2. **原生失焦关闭（Light Dismiss）**：点击浮层外部空白或按下键盘 `Esc` 时，浏览器原生自动收起浮层，无需手动绑定 `document.addEventListener('click')` 全局监听；
3. **安全离散进出场过渡（Discrete Transitions & @starting-style）**：配合 `overlay` / `display` 的 `allow-discrete` 特性与 `@starting-style`，实现原生浮层 0 布局闪烁的平滑缩放淡入淡出。

**纸间生产落地范式（`AppPopover.vue`）**：

```html
<template>
  <div class="app-popover-root">
    <div class="app-popover-trigger">
      <slot :toggle="toggle" />
    </div>

    <div :id="popoverId" ref="popoverEl" popover="auto" class="app-popover-panel surface">
      <slot name="content" :close="closePopover" />
    </div>
  </div>
</template>
```

```css
.app-popover-panel {
  margin: 0;
  inset: auto;
  position: fixed;
  box-sizing: border-box;

  /* 进退场与离散动画：基础层保留入场与安全即时收起，仅在支持 overlay 的内核渐进增强离散退场 */
  pointer-events: none;
  opacity: 0;
  scale: 0.98;
  transition-property: opacity, scale;
  transition-duration: var(--duration-1);
  transition-timing-function: var(--ease-out);
}

@supports (overlay: auto) {
  .app-popover-panel {
    transition-property: opacity, scale, display, overlay;
    transition-behavior: allow-discrete;
  }
}

/* 展开态（纯 :popover-open 驱动，避免 .is-open 干扰 Top Layer overlay + allow-discrete 退场过渡） */
.app-popover-panel:popover-open {
  display: flex;
  flex-direction: column;
  pointer-events: auto;
  opacity: 1;
  scale: 1;
}

/* 入场前初始帧 */
@starting-style {
  .app-popover-panel:popover-open {
    opacity: 0;
    scale: 0.96;
  }
}
```

> 同步调用护栏：`AppPopover.vue` 在面板已接入文档（`isConnected`）时同步调用 `panel.showPopover({ source })` 后再触发 `emit('open')`，确保父组件 `@open` 回调中的 `focus()` / `scrollIntoView()` 执行时面板已处于 `:popover-open`（脱离 UA `display: none`）。另因 Safari/iOS（含 27.3）尚不支持对 `overlay` 执行 `allow-discrete` 过渡，`AppPopover.vue` 与 `AppTooltip.vue` 均将 `display, overlay` 与 `transition-behavior: allow-discrete` 收口于 `@supports (overlay: auto)` 渐进增强，默认置 `pointer-events: none`（仅 `:popover-open` 恢复 `pointer-events: auto`），不支持内核退场即时归零 `display`（入场 `@starting-style` 仍照常播放）；同时 `AppPopover.vue` 暴露 `closeImmediately()` 供 `AppDropdown.vue` 在 `!CSS.supports('overlay', 'auto')` 时先同步让出 Top Layer 再派发可能异步挂载 `defineLazyModal`（`<dialog>.showModal()`）的菜单动作，支持内核继续享受平滑离散退场（详见 [PITFALLS.md #203](./PITFALLS.md#203-ios-273-appdropdownapppopover-离散退场与异步-definelazymodal-top-layer-点击冻结陷阱)）。`AppTooltip.vue` 同样采用纯 `:popover-open` 进退场过渡，并在 `lazy: true` 模式下通过 `hasOpenedOnce` 首次打开后保留 DOM，确保支持内核的 `allow-discrete` 退场过渡完整播放。

---

### 2.8 CSS Anchor Positioning — 锚点定位与动态指示器

**MDN**：[CSS Anchor Positioning](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Anchor_positioning)  
**Baseline**：2025/2026 · Chrome 125+, Firefox 147+, Safari 26+  
**参考**：[张鑫旭 CSS 锚点定位 API 深入浅出](https://www.zhangxinxu.com/wordpress/2024/06/css-anchor-positioning-api/)  
**本项目落地状态**：✅ 已在 `AppPopover.vue` / `AppTooltip.vue` / `SegmentedTabs.vue` 落地

**核心原理与优势**：

1. **九宫格声明式定位（`position-area`）**：彻底取代传统 JS 坐标重算与繁琐的 `anchor(top)` 手动计算，使用 `position-area: bottom span-right` 或 `top` 配合 `justify-self: anchor-center` 直观宣告相对锚点的相对方位；
2. **视口越界自适应翻转（`position-try-fallbacks` 与 `@position-try`）**：
   - **首选内置关键字**：声明 `position-try-fallbacks: flip-block, flip-inline`，满足 95% 的镜像翻转需求，浏览器渲染引擎自动判定并翻转，**无需手写任何额外规则**；
   - **高级定制回退（`@position-try`）**：当主方向与镜像翻转均放不下完整高度（如弹窗内百话章节下拉）或需要非镜像避让时，通过 `@position-try --name { ... }` 声明专属高度封顶/重排策略（如 `AppPopover.vue` 的 `--popover-fit-comfort` 与 `--popover-fit-block`）并在 `position-try-fallbacks` 末尾挂载组合引用；
3. **物理滑动胶囊动效（`SegmentedTabs.vue`）**：利用 `anchor-name` 给当前激活项赋予锚点名，滑块指示器纯 CSS 绑定锚点四边，实现 0 JS 重排的 120Hz 满帧跟手滑动。

**纸间生产落地范式 A（`AppPopover.vue` 隐式锚点定位，全仓已清零 `<style> v-bind()`；通过 `commandfor` / `showPopover({ source })` 自动建立隐式锚点，无需手写 `anchor-name` / `position-anchor`，外层保持 `overflow: visible` + 内层 `.app-popover-body` 滚动隔离防裁切小三角）**：

```css
.app-popover-panel {
  overflow: visible;
  max-height: min(80dvh, 36rem);
  position: fixed;
  /* 隐式锚点由 commandfor 或 showPopover({ source }) 自动绑定，无需 position-anchor */
  position-area: var(--_pop-area, block-end span-inline-end);
  justify-self: var(--_pop-justify, start);
  align-self: var(--_pop-align, auto);
  position-try-fallbacks:
    flip-block,
    flip-inline,
    flip-block flip-inline,
    --popover-fit-comfort,
    --popover-fit-comfort flip-block,
    --popover-fit-comfort flip-inline,
    --popover-fit-comfort flip-block flip-inline,
    --popover-fit-block,
    --popover-fit-block flip-block,
    --popover-fit-block flip-inline,
    --popover-fit-block flip-block flip-inline;
  container-type: anchored;
}

/* 当主方向与镜像翻转均放不下完整高度（如弹窗内百话章节下拉）时，先优先选择有舒适高度的一侧再压缩至 position-area 可用区间 */
@position-try --popover-fit-comfort {
  min-height: min(14rem, 40dvh);
  max-height: min(calc(100% - var(--space-4)), 80dvh, 36rem);
}

@position-try --popover-fit-block {
  max-height: min(calc(100% - var(--space-4)), 80dvh, 36rem);
}
```

> 注：在 Chromium 148+（桌面端及 Android / Samsung 31.0+）& Safari / iOS / iPadOS 27.3+ 双引擎基线下，CSS Anchor Positioning 已全量原生支持（Chrome Android / WebView 125+、`position-area` 129+，Samsung Internet 27+），生产代码中已移除 `@supports not (anchor-name: ...)` 绝对定位回退；`AppTooltip.vue` 保留惰性 `anchor-name: var(--_tip-anchor, none)` 服务悬停/聚焦气泡；仅保留 Chromium/Samsung 侧的 `@container anchored(fallback)`（Chrome / Chrome Android 143+，Safari 27.3 尚不支持）小三角翻转渐进增强，并在 `src/styles/main.css` 收敛为全逻辑属性（`inline-size`/`block-size`/`inset-block-*`/`inset-inline-*`/`border-block-*`/`border-inline-*`）的 `.anchored-arrow`。

**纸间生产落地范式 B（`SegmentedTabs.vue` 纯 CSS 滑动胶囊指示器）**：

```css
/* 当前激活的 Tab 项被赋予锚点名 */
.segmented-tab.is-active {
  anchor-name: --tab-active;
}

/* 胶囊指示器基于锚点尺寸与位置直接插值定位 */
.segmented-indicator {
  position: absolute;
  position-anchor: --tab-active;
  inset: anchor(top) anchor(right) anchor(bottom) anchor(left);
  background: var(--paper-0);
  border-radius: var(--radius-pill);
  box-shadow: var(--shadow-sm);
  transition:
    inset var(--duration-2) var(--ease-out),
    opacity var(--duration-1) var(--ease-out);
}
```

---

### 2.9 全局 View Transitions API (`startViewTransition`) — 页面级丝滑过渡

**MDN**：[View Transition API](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API)  
**Baseline**：2024/2025 · Chrome 111+ (125+ types), Firefox 144+ (147+ types), Safari 18+ (18.2+ types)  
**参考**：[张鑫旭 View Transitions API 基础与 SPA 实践](https://www.zhangxinxu.com/wordpress/2024/08/view-transitions-api/)  
**本项目落地状态**：✅ 已在 `src/router/index.ts` 落地（跨页面路由推进）

**核心原理与安全不变量**：

1. **共享封面形态插值（Shared Element Morph）**：书架卡片 `view-transition-name: comic-cover-active` 在跳转详情页 Hero 封面时，浏览器自动计算尺寸与坐标插值（神奇移动）；
2. **批量类名过渡（`view-transition-class`）**：针对网格多卡片批量形变，声明 `view-transition-class: book-card-transition`，使用 `::view-transition-group(.book-card-transition)` 统一定义伪元素动画，避免对每张卡片手写重复规则；
3. **类型状态机（`types`）**：调用 `document.startViewTransition({ update, types: ['forward'] })`，通过 CSS `:active-view-transition-type(forward)` 区分前后推进动画；
4. **安全边界与架构红线（Invariant Rule 8 & 动效分工）**：
   - **Promise 异常捕获**：必须捕获 Promise 异常（`ready`、`finished`、`updateCallbackDone`），防止快速切页触发 `AbortError` 导致未捕获异常抛出；
   - **严格禁止在阅读器内部翻页/切话触发全局快照**：防止打断 GPU 虚拟滚动与文字亚像素模糊；
   - **页内筛选与卡片动效解耦（Compositor 离散动效与零 JS 重排）**：严格禁止在页内数据筛选（如标签切换、只看喜欢、排序调整）中调用 `document.startViewTransition`。若页面内无显式跨元素形态映射，全屏快照会导致 `::view-transition-group(root)` 截取整个视口发生突兀的白色闪屏；同时严禁使用 Vue `<TransitionGroup>` 包装海量卡片网格（防范 render 阶段 `getBoundingClientRect` 与离场样式的连环强制重排），新卡片入场由现代 CSS `@starting-style` 在 Compositor 合成器线程硬件补间，实现 0ms 主线程重排阻塞与 120 FPS 满帧呈现；
   - **长列表零闲置快照图层（Zero Idle Snapshot Layer）**：严格禁止在长列表/书架网格的常驻卡片上声明静态 `view-transition-name`。Blink 对每个命名元素分配独立的快照纹理和合成图层，在上游发生重排（如标签抽屉展开）时会导致栅格化与重绘开销呈指数级激增；卡片封面过渡仅在用户实际点击卡片跳转详情页时由 `useCoverTransition` 瞬时挂载 `comic-cover-active`；
   - **严禁包裹异步网络请求**：严禁在 `withViewTransition` 回调内部发起或等待外部网络请求（如 API 变更、导入任务等），避免快照保持期间页面冻结、UI 假死及状态竞态覆盖；
   - **弹窗与微交互规范**：弹窗使用原生 `<dialog>` 或 Vue 原生 `<Transition>`，微交互使用 CSS scale / keyframe，杜绝滥用全局快照。

---

### 2.10 `-webkit-line-clamp` 与多行文本截断体系（W3C 兼容规范与单源收敛）

**MDN**：[line-clamp](https://developer.mozilla.org/en-US/docs/Web/CSS/line-clamp) · [CSS Compatibility Specification](https://compat.spec.whatwg.org/#css-simple-aliases)  
**Baseline / 规范状态**：

- 前缀语法（`-webkit-line-clamp`）：✅ **全网事实标准（De-facto Standard）** · Chrome 6+ · Safari 5+ · Firefox 68+ (2019) · Edge 79+
- 无前缀标准（`line-clamp`）：⏳ **规范草案与实验阶段**（Chrome/Firefox 需开实验旗预览；Safari 18.2 误开后已在 18.4 移除）  
  **本项目落地状态**：✅ 已在 `src/components/AppTextClamp.vue`（`--_clamp-lines`）落地单源收敛，静态多行截断交由 UnoCSS Wind4 按需生成 `.line-clamp-*`

**为什么不盲目写标准属性 `line-clamp`**：

1. **历史倒逼的标准**：`-webkit-line-clamp` 虽然带着 `-webkit-` 前缀，但并不是 iOS 独占，而是 2010 年代 WebKit 时代留下的全网通用方案。现代 Firefox 甚至在 2019 年反向实现了 `-webkit-line-clamp` 与 `display: -webkit-box`；WHATWG / W3C 在《CSS 兼容性规范》中直接将这套组合拳列为所有浏览器内核必须实现的规范特性；
2. **VS Code 虚假警告根源**：VS Code CSS 语言服务机械化提示 `Also define the standard property 'line-clamp' for compatibility`，但由于无前缀标准目前并未在主流浏览器正式投产，若盲目在业务中双写 `line-clamp: N`，目前不仅无效，还可能在未来标准语法（包含 `continue: collapse` 和 `block-ellipsis`）发生变化时产生未定义行为；
3. **消除虚假告警**：在 `.vscode/settings.json` 中配置 `"css.lint.vendorPrefix": "ignore"` 消除噪音。

**纸间黄金截断组合拳（底层标准实现）**：

```css
/* 现代浏览器全内核 100% 稳定截断 */
display: -webkit-box;
-webkit-box-orient: vertical;
-webkit-line-clamp: 2;
overflow: hidden;
```

**工程落地与单源收敛守则**：

1. **Vue 视图层优先使用 `<AppTextClamp>`**：
   - 业务组件（如卡片标题、作者、简介）一律使用 `<AppTextClamp :lines="2" :text="item.title">`；
   - 优势：不仅自动处理跨浏览器 line-clamp，还采用 JIT 按需几何探测（仅在 `pointerenter` / `touchstart` / `focusin` 瞬间单次测量，零首屏 `ResizeObserver` 与 Forced Reflow），仅在**真实发生截断**时才激活原生 HTML Popover + CSS Anchor Positioning 浮层，鼠标悬浮或 Tab 聚焦即可阅读全文，短文本 0 DOM 冗余；
2. **无需悬停全文气泡的静态截断使用 Wind4 `.line-clamp-*`**：
   - `.line-clamp-*` 不再由 `src/styles/main.css` 硬编码，而由 UnoCSS `presetWind4` 在 `<template>` 静态 `class` 中按需生成于 `@layer utilities`（如 `DialogueSearchPopover.vue` 的 `.line-clamp-2`），需要动态行数或溢出 Tooltip 时统一使用 `AppTextClamp.vue` 的 `--_clamp-lines`；
   - 如纯静态 HTML 骨架或片段仅需截断，直接复用 Wind4 `.line-clamp-*`，严禁在业务组件 `<style scoped>` 中重复手写样板代码；
3. **属性级联顺序与过时前缀清理**：
   - **级联顺序**：在 Chromium 148+（含 Samsung 31.0+）& Safari 27.3+ 基线下，`backdrop-filter`、`mask-image`、`scrollbar-width`/`scrollbar-color` 已全部使用无前缀标准属性（历史 `-webkit-backdrop-filter`、`-webkit-mask-image`、`::-webkit-scrollbar` 已全仓清理）；仅保留仍需前缀的 `-webkit-line-clamp` / `-webkit-text-size-adjust` 与 iOS 触控选择属性。若未来引入实验性前缀与标准属性并存，仍遵循“前缀在前、标准在后”；
   - **过时前缀清理**：彻底剔除 2011 年 iOS 5 遗留的 `-webkit-overflow-scrolling: touch`，自 iOS 13 起该属性已被官方移除并默认为原生惯性平滑滚动，全仓已作为死代码清理。

---

### 2.11 `font-size-adjust` — 字形度量均衡与微型字阶渲染（Baseline 2024）

**MDN**：[font-size-adjust](https://developer.mozilla.org/en-US/docs/Web/CSS/font-size-adjust)  
**Baseline**：2024 · Chrome 127+ (2024-07) · Firefox 3+ (92+ 双值语法) · Safari 16.4+ (17+ 双值语法)  
**参考**：[张鑫旭 不要搞混了，不是text而是CSS font-size-adjust属性](https://www.zhangxinxu.com/wordpress/2025/02/css-font-size-adjust/)  
**本项目落地决策**：✅ **渐进增强（已在设计规范确立，用于微型徽标 `--text-caption` (11px) 与多语言书名排版）**

**核心原理与度量体系**：

传统 Web 排版中，不同字体的字形高度与宽度比例截然不同（例如英文字体 Times 相比 Verdana 显得小一圈；中文字体楷体比苹方显得小一圈）。`font-size-adjust` 允许声明一个比率值，强制浏览器按指定度量微调字符视觉尺寸，使不同字体或回退字体展现出近乎一致的视觉字重。

支持 5 种字体度量（Font Metrics）模式：

- `ex-height`（默认）：基于小写字母 `x` 的高度占比调节；
- `cap-height`：基于大写字母高度调节；
- `ch-width`：基于数字 `0` 的宽度调节（单等宽数字排版极佳）；
- `ic-width`：基于中文字“水”的宽度调节；
- `ic-height`：基于中文字“水”的高度调节。

**三大核心价值与纸间落地场景**：

1. **突破 12px 最小渲染限制（取代 `transform: scale()` 反模式）**：
   - **痛点**：纸间设计系统中定义了极小徽标/角标 Token `--text-caption: 0.6875rem`（11px）。在过往前端实践中，由于桌面端浏览器有 12px 渲染限制，开发者常通过 `transform: scale(0.85)` 缩放，但这会导致外层盒模型尺寸不缩小、定位基准偏移、文本模糊与鼠标命中区错位；
   - **解法**：通过 `font-size-adjust: ic-width 0.6875` 或结合等宽数字 `font-size-adjust: ch-width 0.5`，可在不改变 `font-size` 真实计算值（保持盒模型几何稳定）的前提下，由文本渲染引擎直接将字形清晰微调至 11px 真实大小，0 变形、0 模糊。
2. **不影响 `em` 相对单位计算**：
   - `font-size-adjust` 仅调整字形的视觉渲染大小，并不改变元素的 `font-size` 计算值。因此，子元素或内联图标如果使用 `width: 1em; height: 1em;`，依然会严格锚定原始的 `font-size` 物理像素，不会产生意外的布局雪崩。
3. **中日西文混排与后备字体平滑过渡**：
   - 漫画车号、汉化组署名、多语言长书名常包含中/日/西文与特殊符号。当首选西文字体（如 `Avenir Next`）与中文字体（如 `Noto Sans SC`）切换时，统一声明 `font-size-adjust: from-font` 或指定 `ex-height`，可消除视觉下沉感与字形撕裂。

**代码范式（微标与紧凑徽章）**：

```css
.badge-caption {
  font-family: var(--font-mono);
  font-size: var(--text-xs); /* 12px 兜底 */
  font-size-adjust: ch-width 0.48; /* 视觉微调至 ~11px，保持盒模型完整 */
  line-height: var(--leading-tight);
}
```

---

### 2.12 `srcset` 与 `sizes` — 响应式阶梯封面与多密屏幕自适应（HTML5/CSS 媒体管线）

**MDN**：[HTMLImageElement: srcset](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/srcset) · [HTMLImageElement: sizes](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/sizes)  
**Baseline**：2016（全网事实标准）· Chrome 38+ · Firefox 38+ · Safari 9.1+  
**现代演进**：`sizes="auto"`（Chrome 126+, Firefox 150+, Safari 27+ _partial_）  
**参考**：[张鑫旭 响应式图片srcset全新释义sizes属性w描述符](https://www.zhangxinxu.com/wordpress/2014/10/responsive-images-srcset-size-w-descriptor/) · [张鑫旭 懒加载图片新支持了sizes="auto"属性，其作用是？](https://www.zhangxinxu.com/wordpress/2026/10/loading-lazy-img-sizes-auto/)  
**本项目落地决策**：✅ **全站统一采用 `sizes="(max-width: 680px) 120px, 240px"` 保守低估规范（`ChapterCard` 为 `160px`），全终端优先拉取 360px 极速缩略图**

**核心机制与关键原理**：

1. **`w` 描述符是物理像素，不是视口宽**：
   - 例如 `srcset="cover-360.webp 360w, cover-720.webp 720w"` 表示各张切片真实的物理像素宽度。
2. **`sizes` 是渲染预期的 CSS 槽位尺寸**：
   - 浏览器在解析 HTML 阶段，尚未执行 CSS 样式计算和重排，不知道图片最终在屏幕上会渲染成多大；
   - `sizes` 用于在 HTML 解析阶段提前告知浏览器该图片在不同断点下的预期槽位宽度（如 `sizes="(max-width: 680px) 120px, 240px"`）；
   - 浏览器将 `sizes 计算宽度 × 设备像素比 (DPR)`，计算出所需的最小物理像素数，再从 `srcset` 中选择最适宜的一档资源。
3. **避坑红线：严禁只写 `w` 描述符而省略 `sizes`**：
   - **痛点复盘**：如果写了 `srcset="... 360w, ... 720w"` 却漏写了 `sizes`，WHATWG 规范规定浏览器默认按 `sizes="100vw"` 处理；
   - **后果**：在桌面 2K/4K 屏幕上，即便书架卡片在界面上只占 180px 宽度，浏览器也会按 2000px+ 视口计算，导致强行下载最大的 720w 超大原图，带来严重的带宽浪费与解码内存暴涨！必须始终配套编写精确的 `sizes`。
4. **现代演进与实测避坑：`sizes="auto"` 陷阱**：
   - Chrome 126+、Firefox 150+（2026-04）与 Safari 27+（2026-09，`partial_implementation`：与 `object-fit` 混用渲染 SVG 存在变形 bug 324661）已支持在 `loading="lazy"` 时使用 `sizes="auto"` 自动按布局宽匹配 `srcset`；
   - **实测暗坑**：在后端仅提供 `360w` 和 `720w` 粗粒度双档架构下，WHATWG 规范的候选图选择算法具有“保清晰不容忍模糊（向上取整）”特性。现代手机（DPR=3）单列卡片（276px × 3 = 828px）与视网膜高分屏（220px × 1.5/2 = 330~440px）都会被 `auto` 诚实算出的物理像素超出 360w，导致全终端无论手机还是大屏全量被浏览器越级拉取 720w 大图，彻底反噬首屏极速加载初衷！
   - **纸间最佳工程决策**：全站封面（`ComicCard`、`CoverCarousel`、`ReaderEndCard`，以及更紧凑的 `ChapterCard` `160px`）一律采用人工保守低估规范 `sizes="(max-width: 680px) 120px, 240px"`，并清理 `ComicCard.vue` 中原 `(max-width: 1200px) 25vw` 断点以防止平板/小窗被高 DPR 触发越级拉取 `720w`，完美守住全终端优先 360px 极速缩略图模式。

**纸间生产落地契约（封面响应式声明标准范式）**：

```html
<!-- 书架卡片、轮播图与尾页推荐响应式声明范式 -->
<img
  :src="coverUrl"
  :srcset="`${coverUrlThumb} 360w, ${coverUrl} 720w`"
  sizes="(max-width: 680px) 120px, 240px"
  loading="lazy"
  decoding="async"
  alt="封面"
  class="comic-cover"
/>
```

---

### 2.13 `HTML5 <dialog>` 与原生顶层模态体系（Top Layer Dialog & Baseline 2022/2026）

**MDN**：[<dialog>](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog) · [HTMLDialogElement: closedBy](https://developer.mozilla.org/en-US/docs/Web/API/HTMLDialogElement/closedBy)  
**Baseline**：

- `<dialog>` 基础与 `showModal()`：✅ **Baseline 2022**（Chrome 37+, Firefox 98+, Safari 15.4+）
- `<dialog closedby="any">`：✅ **Baseline 2026**（Chrome / Chrome Android / WebView 134+、Samsung Internet 29+、Firefox 141+、Safari / iOS 27.3+）  
  **参考**：[张鑫旭 HTML command属性和JS toggle事件](https://www.zhangxinxu.com/wordpress/2026/06/html-common-toggle-beforetoggle-event/)  
  **本项目落地状态**：✅ 已在 `src/components/Modal.vue` 全面落地

**核心原理与架构升级**：

1. **原生 Top Layer 与 0 层叠冲突**：
   - 彻底免除传统模态弹窗因父级容器声明了 `transform`、`perspective`、`filter`、`overflow: hidden` 或 `contain: paint` 导致的位置偏移与像素截断；
   - 浏览器原生将通过 `dialog.showModal()` 唤起的对话框提升至视口最顶层，无需在 CSS 中维系危险膨胀的 `z-index`。
2. **原生 `::backdrop` 透明隔离、`.modal-scrim` 同步淡入淡出与滚动穿透阻断**：
   - 原生提供全屏遮罩伪元素 `dialog::backdrop`，内置阻断下层页面一切鼠标与触控事件，天然防背景点击穿透；
   - 纸间将 `.modal-root::backdrop` 设为 `background: transparent` 并声明 `overflow: hidden; overscroll-behavior: contain`（Chrome 144+ 原生防滚动链穿透），视觉遮罩（`background: var(--reader-scrim-strong)` + `backdrop-filter: blur(4px)`）由内部 `.modal-scrim` 承载，同时配合 `<Teleport to="body">` + `v-if="open"` + Vue `<Transition name="modal">` 实现蒙层与面板 100% 同频淡入淡出（消除关闭闪退与宿主上下文污染）；同步在 `.modal-root` 声明 `overscroll-behavior: contain` 并保留 `useScrollLock` / `body:has(dialog[open])` 兼容 Safari 27.3（WebKit bug 243452）。
3. **原生焦点捕获（Focus Trapping）与 Esc 监听**：
   - 键盘 Tab 键焦点被浏览器原生锁定在 `<dialog>` 内部循环，无需手写复杂的 Focus Trap 事件循环；
   - 按下 `Escape` 键原生派发 `cancel` 事件，支持被 `event.preventDefault()` 拦截以防未保存表单误关。
4. **原生 `closedby` 与蒙层点击兜底**：
   - 动态绑定 `:closedby="closedByAttr"`（`'any' | 'closerequest' | 'none'`，Chrome / Android 134+、Safari / iOS 27.3+ 双引擎均已支持）；
   - 仍保留 `.modal-scrim` 与 `onDialogClick` 兜底：一方面防范 **Chrome 148–153** 在 `closedby="any"` 下蒙层触控事件向下穿透的内核缺陷（`crbug 425579196`，154 起修复），另一方面承接 `.modal-scrim` 淡出过渡与 jsdom 单测环境。

**纸间生产落地范式（`Modal.vue`）**：

```html
<Teleport to="body">
  <Transition name="modal">
    <dialog
      v-if="open"
      :id="dialogId"
      ref="dialogEl"
      class="modal-root modal-dialog"
      :aria-labelledby="title || $slots.title ? titleId : undefined"
      :closedby="closedByAttr"
      @cancel="onCancel"
      @click="onDialogClick"
      @toggle="onToggle"
      @command="onCommand"
      @submit.prevent
    >
      <div class="modal-scrim" aria-hidden="true" @click="handleBackdropAction" />
      <div
        ref="panel"
        class="modal-panel surface"
        :class="[`is-${variant}`, `size-${size}`]"
        role="document"
      >
        <!-- 头部、正文、底部 -->
      </div>
    </dialog>
  </Transition>
</Teleport>
```

```css
.modal-root {
  overscroll-behavior: contain;
}

.modal-root::backdrop {
  background: transparent;
  overflow: hidden;
  overscroll-behavior: contain;
}

.modal-scrim {
  position: absolute;
  inset: 0;
  background: var(--reader-scrim-strong);
  backdrop-filter: blur(4px);
}
```

---

### 2.14 `CSS Counters` 与网格超出余量指示体系（CSS Counters & Overflow Indicators）

**MDN**：[Using CSS counters](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_counter_styles/Using_CSS_counters) · [counter()](https://developer.mozilla.org/en-US/docs/Web/CSS/counter) · [counter-increment](https://developer.mozilla.org/en-US/docs/Web/CSS/counter-increment)  
**Baseline**：Widely Available（CSS 2.1+ 全浏览器通用）  
**前沿参考**：[XboxYan CodePen - 九宫格自动提示超出数量](https://codepen.io/xboxyan/pen/rNmWxyp) · [微信专栏：CSS 计数器实现九宫格自动提示超出数量](https://mp.weixin.qq.com/s/rMb4iMqujP6jn6_qvyPRSw)

**机制与前瞻思路**：
通过在父容器声明 `counter-reset: count`，在每个子卡片声明 `counter-increment: count`，再结合 CSS 现代选择器 `:has()` 与 `:nth-child(n + 10)`，使末尾卡片直接读取伪元素 `content: "+" counter(count)`。整个余量计算与提示完全运行在 CSS 样式计算层，无需 JS 介入，零响应式开销。

```css
/* 纯 CSS 九宫格余量示意（XboxYan 原型机制） */
.grid-container {
  counter-reset: count;
}
.grid-item {
  counter-increment: count;
}
.grid-item:nth-child(n + 9) {
  display: none;
}
.grid-container:has(> :nth-child(10)) .grid-item:nth-child(9)::after {
  content: '+' counter(count);
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
}
```

**纸间落地决策与架构对比（纯 CSS vs 虚拟切片双轨混合架构）**：

1. **纯 CSS 方案的致命性能暗礁**：
   - 纯 CSS 的 `display: none` 仅在渲染树中隐藏元素，**但浏览器仍必须把成百上千个 DOM 节点完整构建到文档树中**；
   - 在纸间面对 150+ 话的多话连载目录（150 个带封面卡片）或单章节几百页漫画时，如果一次性渲染全部 DOM，不仅会触发数百张网络图片的瞬时并发加载，还会导致主线程重排卡死与移动端内存泄漏。纯 CSS 余量计算在重型媒体场景下属于“掩耳盗铃”。
2. **纸间工程化双轨落地架构**：
   - **Vue 掌控 DOM 预算（JS 控数据流）**：首屏与步长严格受控（书架 12 本 / 目录与画页 24 步长），无论全书有几千页，文档树中始终只有确定批次的活动节点，彻底消解长滚动条失控与并发图片风暴；
   - **CSS 掌控物理装订与弹性网格（CSS 控视觉）**：
     - 网格末尾以流式独立卡片渲染 `.shelf-fold-card` 与 `.page-tile-overflow`；
     - 配合 `display: grid; grid-template-columns: repeat(auto-fill, minmax(...))` 动态自适应；
     - 结合双相设计令牌 `var(--accent-glow)`、`var(--paper-2)` 与物理纸签印章排版，呈现典藏实物装订感。

**避坑红线与设计法则**：

- **严禁幽灵焦点（No Ghost Focus）**：严禁在已有功能性卡片（如第 24 页的 `RouterLink`）上方直接绝对定位半透明 `+N` 遮罩！否则底层链接仍留在可聚焦树中，键盘 Tab 导航与视障屏幕阅读器会产生隐形聚焦陷阱。溢出指示卡必须是独立的网格占位节点；
- **自适应行高塌陷防护**：在 `auto-fill` 网格中，尾部折叠卡必须指定与普通卡片相同的 `border-radius` 与 `min-height`（如 `26rem`），防止只剩单张卡片成行时因无内容撑开而导致网格视觉高度塌陷；
- **双向掌控闭环**：任何步进展开必须随时提供配套的「收起」出口，并结合 `scrollIntoView({ behavior: 'smooth', block: 'start' })` 平滑回滚，保证读者始终掌控滚动条长度。

---

### 2.15 `@starting-style` 与 Compositor 离散动画（废除 JS FLIP 消除高刷重排）

**MDN**：[@starting-style](https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style)  
**Baseline**：2024 · Chrome 117+, Firefox 129+, Safari 17.5+  
**本项目落地状态**：✅ 已在 `ComicCard.vue`（书架卡片）、`PageTile.vue`（画卷余页）、`ChapterCard.vue`（章节目录）与 `AppPopover.vue` / `<dialog>` 落地

**核心原理与优势**：

1. **彻底废除 `<TransitionGroup>` 包装与 JS FLIP 循环，0 主线程重排**：Vue 官方运行时不仅在 `.move` 中执行 JS FLIP，在 render 阶段更是无条件循环读取所有子节点的 `getBoundingClientRect()`，并在离场时密集调用 `getComputedStyle()`，引发连环 Forced Reflow（实测 30~168ms）。全面废除 `<TransitionGroup>` 并回归原生 `<div>` 容器后，新卡片入场交由原生 `@starting-style`，动画完全由 GPU Compositor 合成器线程接管，主线程重排耗时直接归零（0ms）；
2. **首次渲染初始帧定义**：通过 `@starting-style` 宣告元素挂载到 DOM 树但尚未完成首帧渲染时的初始视觉状态（如 `opacity: 0; transform: translateY(0.75rem) scale(0.98)`），浏览器自动从该初始状态平滑过渡到常规 CSS 状态，无需任何 JS `requestAnimationFrame` 或双重 `nextTick` 欺骗；
3. **结合 Lazy 3D Elevation 减轻弱 GPU 负荷**：静态状态下保持纯 2D 平面并移除重度片段着色器，仅在 `:hover` 与 `:focus-visible` 时激活 `perspective: 60rem`，彻底杜绝数十个卡片同时驻留 GPU 3D 渲染通道引发的显存带宽瓶颈。

**纸间生产落地范式（`ComicCard.vue`）**：

```css
.shelf-card {
  opacity: 1;
  transform: translateY(0) scale(1);
  transition:
    opacity var(--duration-2) var(--ease-out),
    transform var(--duration-2) var(--ease-out);
}

/* 首次挂载入场动画初始帧，Compositor 线程原生驱动 */
@starting-style {
  .shelf-card {
    opacity: 0;
    transform: translateY(0.75rem) scale(0.98);
  }
}

/* 仅在悬浮与聚焦时按需激活 3D 透视（Lazy 3D Elevation） */
.shelf-card:hover,
.shelf-card:focus-visible {
  perspective: 60rem;
}
```

### 2.16 动静分相栅格化架构与首帧超采样（Render Scale Separation & Instant Supersampling — ADR 0038）

**规范状态**：✅ Baseline Widely Available（标准 CSS Transforms 与原生栅格化渲染管线）  
**本项目落地状态**：✅ 已在 `usePageZoom.ts` 与 `ReaderViewport.vue` 落地（画页放大 2.5x 原画级锐利对焦）

**核心原理与优势**：

1. **废除直接 CSS `scale(...)` 放大，消除 GPU 双线性拉伸模糊**：
   常规布局下浏览器按视口尺寸（如 400px~800px）将 `<img>` 栅格化为标准 GPU 纹理。若直接对父容器执行 `scale(2.5)`，GPU 合成器仅对低分纹理做双线性拉伸（Bilinear Blit），无法从原图解码位图重采样；
2. **动静分相解耦（Render Scale Separation）**：
   画页放大激活时，仅在单页沙箱内将物理渲染尺寸（`--zoomed-width: w * scale` 与 `--zoomed-height: h * scale`）扩充至放大倍率，强制浏览器按 1:1 原画物理像素重栅格化 `<img>`；读者的拖拽平移、滚轮漫游由 `usePageZoom.ts` 经 `requestAnimationFrame` 直写活动页 `--pan-x`/`--pan-y` 驱动 `transform: translate3d(var(--pan-x, 0px), var(--pan-y, 0px), 0)` 硬件加速承载，平移全程 0 Reflow、0 全卷 VDOM 重算，帧率稳定 60/120fps；
3. **首帧超采样动效（Instant Supersampling）**：
   自双击激活瞬时起即由高分辨率图层驱动 `@keyframes zoom-supersampled-enter`，从 `scale(0.4)` 平滑膨胀至 `scale(1)`，杜绝两段式模糊闪烁（Flash of Blur）；
4. **单页沙箱与物理锁高**：
   仅对激活页扩展渲染尺寸，长卷条漫注入 `minHeight` 物理锁高杜绝文档流塌陷，退出放大（Reset Zoom）即刻释放高分层。

**纸间生产落地范式（`ReaderViewport.vue`）**：

```css
.page-frame[data-zoomed='true'] :deep(.comic-page-img-frame) {
  position: absolute;
  left: 50%;
  top: 50%;
  width: var(--zoomed-width) !important;
  height: var(--zoomed-height) !important;
  max-width: none !important;
  max-height: none !important;
  transform: translate(-50%, -50%);
  animation: zoom-supersampled-enter var(--duration-2) var(--ease-out) forwards;
}

@keyframes zoom-supersampled-enter {
  from {
    transform: translate(-50%, -50%) scale(calc(1 / var(--zoom-scale, 2.5)));
  }
  to {
    transform: translate(-50%, -50%) scale(1);
  }
}
```

---

### 2.17 CSS `if()` 行内条件函数

**MDN**：[if()](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/if) · `css.types.if`  
**规范状态**：CSS Values and Units Module Level 5（Standard Track，`experimental: false`）  
**可用性（MDN BCD 2026-12）**：Chrome / Edge / Chrome Android / WebView **137+**（2025-05 起免 Flag；Samsung Internet **30+**）、Safari / iOS **27.3+** · Firefox ❌（[bugzil.la/1981485](https://bugzil.la/1981485)）；`style()` 范围语法为 Chrome / Chrome Android 142+ / Safari 27.3+  
**构建工具链实测**：`LightningCSS 1.33.0` minify **0 警告、0 错误**直接透传  
**参考**：[张鑫旭 CSS if 函数](https://www.zhangxinxu.com/wordpress/2025/07/css-if-function/)  
**本项目落地状态**：✅ **已落地（基于 Chromium 148+ / Samsung 31.0+ & Safari 27.3+ 双引擎基线，收敛单属性 `@media` / `@supports` 分支）**

**适用边界与实践准则**：

1. **只收单属性条件分支，不拆多属性成组规则**：
   - 适合在单个声明内根据 `media(...)`、`supports(...)` 或 `style(...)` 切换取值（例如 `--target-size`、`.grid-2` 列模板、`AmbientWatermark.vue` 暗色混合模式、`AppButton.vue` 窄屏尺寸、`ReaderTopBar.vue` 响应式间距与 `text-fit`、单条 `prefers-reduced-motion` 动效关闭）；
   - 当同一个媒体/特性查询内需要联动修改多个属性或整组选择器（如 `MetadataPanel.vue` 的 `row-rule` + 去边框重置）时，继续使用块级 `@media` / `@supports`，避免把相关规则拆碎；
   - `tokens.css` 的 `oklch()` 色板与 `@media (prefers-color-scheme: dark)` 主题块继续保持原样稳定运行。
2. **语法陷阱提醒（MDN 契约）**：
   - `if(` 之间**严禁空格**；各分支间以分号 `;` 分隔（末尾分号可选），`condition : value` 以冒号分隔；
   - 必须提供 `else:` 默认分支（未写 `else:` 且条件不满足时返回 `guaranteed-invalid`，会把该属性重置为初始值）。

**纸间生产落地范式**：

```css
/* tokens.css — 触控输入能力单属性条件令牌 */
:root {
  --target-size: if(media(pointer: coarse): 44px; else: 24px);
}

/* main.css — 双列栅格 */
.grid-2 {
  display: grid;
  grid-template-columns: if(media(width <= 680px): 1fr; else: repeat(2, minmax(0, 1fr)));
  gap: var(--space-3);
}

/* src/components/reader/ReaderTopBar.vue（<style scoped>）— 单行防折行收缩 */
.text-fit-shrink {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-fit: if(supports(text-fit: shrink): shrink consistent; else: none);
}

/* AmbientWatermark.vue — 暗室混合模式与滤镜单属性内联切换 */
.ambient-watermark.is-page {
  opacity: if(media(prefers-color-scheme: dark): 0.055; else: 0.038);
  mix-blend-mode: if(media(prefers-color-scheme: dark): screen; else: multiply);
}
```

---

### 2.18 CSS `@function` 自定义函数

**MDN**：[@function](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@function) · `css.at-rules.function`  
**规范状态**：CSS Functions and Mixins Module Level 1（Standard Track，`experimental: false`）  
**可用性（MDN BCD 2026-12）**：Chrome / Edge / Chrome Android / WebView **139+**（2025-08 起免 Flag；Android 端自 139 起要求 Android 10+；Samsung Internet **30+**）、Safari / iOS **27.3+** · Firefox ❌  
**构建工具链实测**：`LightningCSS 1.33.0` minify 完整保留规则与调用，仅输出非致命告警 `Unknown at rule: @function`（与 `CoverCarousel` `::scroll-marker`、`@container anchored` 同属由 `src/__tests__/LightningCssGuard.spec.ts` 白名单放行的已知上游解析缺口）  
**参考**：[张鑫旭 CSS @function at-rules](https://www.zhangxinxu.com/wordpress/2025/09/css-function-at-rules/) · `modern-web-guidance` (`reduce-style-repetition`)  
**本项目落地状态**：✅ **已落地（全局 `--mix()` 统一 OKLab 混色 + 局部 `--reader-bubble-glow()` 收敛多帧光晕）**

**设计准则（防过度抽象）**：

1. **只封装真实高频重复或参数化复合值**：
   - 全局在 `src/styles/tokens.css` 声明 `--mix(--color <color>, --pct <percentage>, --base <color>: transparent) returns <color>`，替代全仓近两百处冗长的 `color-mix(in oklab, <color> <pct>, transparent/<base>)`；
   - 局部高重复复合值（如 `ReaderBubbleOverlay.vue` 呼吸动画 5 个关键帧中的 3 层朱砂发光 `box-shadow`）抽取为局部 `@function --reader-bubble-glow(...)`，并可直接嵌套调用全局 `--mix()`；
   - **禁止无意义套壳**：对本身已单行自解释的 `clamp()` 间距与字阶令牌，严禁再包一层 `--fluid()` 增加认知跳转（遵循 `modern-web-guidance` `reduce-style-repetition` 准则）。
2. **特异度与返回语义**：
   - 函数内部没有早退（early return），`result` 描述符遵循 CSS 级联“后者覆盖前者”；
   - 若未来需要在未知旧引擎探测支持性，优先使用 `@supports (color: --mix(red, 50%))` 或 JS `globalThis.CSSFunctionRule`（注：MDN BCD 显示 `@supports at-rule(@function)` 已于 Chrome/Android 148+、Safari/iOS 27.3+、Samsung 31.0+ 原生就绪，而 `@supports named-feature(...)` 为 Chrome/Android 150+、Safari 27.3+、Samsung ❌；探测 `@function` 本身仍以值表达式更直观）；
   - **关于 `alpha()` 相对透明度函数（Chrome 152+ / Safari 27+）**：仅调整单色 Alpha 通道且基线 Chromium 148–151 与 Samsung 31.0 缺席，无法表达 `--mix()` 的 OKLab 双色混合与动态基底，继续以 `@function --mix()` 为单源实现。

**纸间生产落地范式**：

```css
/* src/styles/tokens.css — 全站单源 OKLab 混色函数 */
@function --mix(--color <color>, --pct <percentage>, --base <color>: transparent) returns <color> {
  result: color-mix(in oklab, var(--color) var(--pct), var(--base));
}

:root {
  --accent-soft: --mix(var(--accent), 13%);
  --shadow-1: 0 1px 2px --mix(var(--ink-0), 12%), 0 2px 6px --mix(var(--ink-0), 7%);
}

/* src/components/ReaderBubbleOverlay.vue — 局部复合阴影函数 */
@function --reader-bubble-glow(
  --w <length>,
  --b1 <length>,
  --b2 <length>,
  --a1 <percentage>,
  --a2 <percentage>,
  --a3 <percentage>,
  --ring-base <color>: transparent
) {
  result:
    0 0 0 var(--w) --mix(var(--accent), var(--a1), var(--ring-base)),
    0 0 var(--b1) --mix(var(--accent), var(--a2)),
    inset 0 0 var(--b2) --mix(var(--accent), var(--a3));
}
```

---

### 2.19 现代排版、表单与语义收敛（`field-sizing` / `text-box` / `<search>` / `clip-path` / Level 4 范围语法）

在 **Chromium 148+（含 Android / Samsung Internet 31.0+）与 Safari / iOS / iPadOS 27.3+** 双引擎基线下，以下已广泛就绪的现代 CSS / HTML 原语已全站收敛落地（2026-12）：

1. **`field-sizing: content` 自动撑高文本域（`src/styles/main.css`）**：
   - **兼容性**：Chrome / Chrome Android / WebView 123+（Samsung Internet 27+）、Safari / iOS 26.2+、Firefox 152+（✅ Baseline 2026）；
   - `.field-textarea` 声明 `field-sizing: content; min-block-size: 4.5lh; max-block-size: 14lh; resize: vertical;`，免 JS 随文本行数自然伸缩且封顶防撑爆弹窗，同时锁定仅允许纵向手调防止横向撑破容器。
2. **现代无障碍隐藏 `clip-path: inset(50%)`（`src/styles/main.css`）**：
   - `.visually-hidden` 以 `clip-path: inset(50%) !important` + `:where(:not(:focus-within, :active))` 取代已废弃的 `clip: rect(0 0 0 0) !important`，保留屏幕阅读器可读性与键盘聚焦可见。
3. **原生 `<search>` 与原生 `<form>` / IME 安全提交**：
   - `LibraryView.vue` 将 `<div role="search">` 升级为原生 `<search>` 语义地标（Chrome / Android 118+、Firefox 118+、Safari / iOS 17+，✅ Baseline 2023）；由于 Vue 3.6 `@vue/shared` 的 `HTML_TAGS` 尚未收录 `search`，已在 `vite.config.ts` 的 `vue({ template: { compilerOptions: { isCustomElement } } })` 显式透传 `'search'`（见 `PITFALLS #189`）；
   - `ChapterView.vue` 采用原生 `<form id="edit-chap-form" @submit.prevent>` + `<AppButton type="submit" form="edit-chap-form">` 取代手写 `@keydown.enter.prevent`；`TagManager.vue` 与 `ChapterJumpPopover.vue` 补齐 `isComposing || keyCode === 229` 组合输入法防护（兼顾 Safari WebKit bug 165004）。
4. **Media / Container Query Level 4 范围语法（全站 24 个样式与组件文件）**：
   - **兼容性**：`@media` 范围语法 Chrome / Android 104+、Safari / iOS 16.4+；`@container` 范围语法 Chrome / Android 105+、Safari / iOS 16+（✅ Baseline 2023）；
   - 全仓统一将 `@media (max-width: ...)` / `@media (max-height: ...)` / `@container (max-width: ...)` 迁移为 `width <= ...` / `height <= ...` 现代范围表达。
5. **移动端前缀保留边界**：`css.properties.user-select` 在 macOS Safari 27.3 虽已无前缀，但 **iOS Safari / WebView iOS 仍须保留 `-webkit-user-select`**，与 `-webkit-line-clamp`、`-webkit-text-size-adjust`、`-webkit-touch-callout` 一并维持保留（并严格遵守前缀在前、标准在后的级联顺序，见 `PITFALLS #36`）。
6. **构建目标与 LightningCSS 对齐（`vite.config.ts`）**：`build.target` 显式锁定 `['chrome148', 'edge148', 'safari27.3', 'ios27.3']`（Vite 8 自动将该值继承给 `build.cssTarget`），生产产物零 `-webkit-backdrop-filter` / `-webkit-mask*` 冗余前缀，同时自动保留 `ios27.3` 所需的 `-webkit-user-select`（详见 [`docs/agents/frontend.md`](agents/frontend.md#150-构建目标与零冗余产物契约vite-8--rolldown--lightningcss)）。
7. **精准单行文字垂直对齐 `text-box: trim-both cap alphabetic`（`src/styles/main.css` 与表单/标题图标行）**：
   - **兼容性**：Chrome / Edge / Chrome Android / WebView 133+、Safari / iOS 18.2+（双引擎已就绪，Firefox 尚未支持时自动忽略无副作用）；
   - `text-box` 不可继承，需直接作用于包含文本的叶子 `<span>`，用于消除中文字体（尤其是 Windows 微软雅黑等）上下不对称幽灵留白，使单行复选框（同步 `margin: 0`）、设置提示胶囊（`ReaderSettingsPanel.vue` `.reader-pill-badge > span`）、标签文字与相邻 `AppButton` 图标（如 `.cache-check > span`、`.download-settings__title`、`.guest-modal-title > span`）精确居中对齐；正文长段落不启用。
8. **避让笔画下划线 `text-decoration-skip-ink: all`（`src/styles/main.css`）**：
   - **兼容性**：Chrome / Edge / Chrome Android / WebView 148+、Samsung Internet 31.0+、Safari / iOS 15.4+（✅ Baseline 2026，已在 Chromium 148+ 与 Safari 27.3+ 双引擎完全就绪）；
   - 利用该属性在 CSS Text Decor 4 中可继承（`Inherited: yes`）的特性，在 `@layer base` `body` 单源声明 `text-decoration-skip-ink: all`，全站链接与下划线动作按钮（如 `MetadataPanel` 来源链接、`ToastStack` 关闭、`StorageActionsSection` 重置按钮）自动避让 CJK 字形笔画与西文下延部，无需在组件 `scoped` 中重复书写。

---

### 2.20 `corner-shape` — 原生内凹切角与古籍票笺轮廓（双引擎已就绪）

**MDN**：[`corner-shape`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/corner-shape) · [`corner-top-left-shape`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/corner-top-left-shape) · [CSS Borders Level 4](https://drafts.csswg.org/css-borders-4/#corner-shaping)  
**可用性（MDN BCD 2026-12）**：Chrome / Edge / Chrome Android / WebView **139+**、Samsung Internet **30.0+**、Safari / iOS / iPadOS **27.3+**（Firefox preview）；完美命中纸间双引擎目标基线  
**构建工具链实测**：`LightningCSS 1.33.0`（含 `minify: true`）**0 错误、0 警告**原样输出 `corner-shape` 与单角长属性  
**本项目落地状态**：✅ **已落地（`DirectPassModal.vue` 已签发借阅笺与 `GuestSuccessVoucher.vue` 访客通行凭据）**

#### 核心价值与工程降维（对比 `chokcoco/iCSS #271`）

传统实现「镂空内凹圆角边框」（如 [chokcoco/iCSS #271](https://github.com/chokcoco/iCSS/issues/271)）需要利用 `radial-gradient` 平铺偏移叠加 4 条 `linear-gradient` 拼凑四边，不仅公式繁琐、抗锯齿易露接缝，而且无法原生支持 `border-dashed` 虚线边框、`box-shadow` 阴影与 `:focus-visible` 焦点环。

在双引擎基线下，`corner-shape: scoop` 直接在 `border-radius` 划定的角区将外凸圆弧翻转为内凹 1/4 圆弧：

1. **全装饰属性原生跟随**：`background`、`border`（含 `solid` / `dashed` 虚线）、`box-shadow`、`outline` 与 `overflow: hidden` 全部自动沿内凹圆弧渲染，零额外 DOM 与 `filter: drop-shadow` 网格合成开销；
2. **克制分级边界**：仅用于单张高光仪式凭据（`DirectPassModal` 借阅笺与 `GuestSuccessVoucher` 通行凭据），不泛化到高密度纵向管理列表（`GuestCard` 维持常规圆角避免视觉噪声）；
3. **几何边界（与 `shape()` / `border-shape` 分工）**：`corner-shape: scoop` 画出的是单段 1/4 内凹圆弧（两端与直边干脆相交，恰如古籍藏书票/票券缺角），不适合需要两端平滑外圆角且与圆形按钮同心等距的凹槽；书架卡片顶层封面 `.cover-front` 左上喜欢切口因此采用 Baseline 2026 `clip-path: shape(...)` + Chrome 147+ `border-shape` 渐进增强（见 §4.7）。

#### 纸间生产落地范式

```css
/* 古籍借阅笺与访客通行凭据四角内凹弧（DirectPassModal.vue / GuestSuccessVoucher.vue） */
.direct-pass-voucher,
.issued-voucher-card {
  border-radius: var(--radius-3);
  corner-shape: scoop;
}
```

**避坑要点**：

- `corner-shape` 必须搭配非零 `border-radius` 生效，且若同元素声明了 `border-shape`，`border-radius` 与 `corner-shape` 会被整体忽略；
- 内凹弧会沿角区向内吃进半径 `r`，须确保容器内边距留出安全余量（借阅笺保持 `p-fluid-5` 与 `max-xs:flex-col` / `min-w-0` 防窄屏内容冲破内凹边框）。

---

### 2.21 `<meta name="text-scale" content="scale">` — 尊重系统字体缩放（Android / Chrome Progressive Opt-in）

**MDN / 规范**：[text-scale](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/text-scale) · `html.elements.meta.name.text-scale`  
**可用性（MDN BCD 2026-12）**：Chrome / Edge / Chrome Android / WebView **146+**、Samsung Internet **31.0+** · Firefox ❌ · Safari / iOS ❌（未支持浏览器静默以 `16px` 标准基线渲染并保留页面缩放/双指放大）  
**参考**：`modern-web-guidance` (`respect-os-text-scale`) · [CSS Wrapped 2026: `<meta name="text-scale">`](https://chrome.dev/css-wrapped-2026/)  
**本项目落地状态**：✅ **渐进增强已落地（`index.html` + 200% 文本缩放紧凑区弹性修正）**

**工程红线与契约**：

1. **禁止覆盖 `:root` / `html` `font-size` 与双重放大**：`index.html` `<head>` 声明 `<meta name="text-scale" content="scale" />` 后，严禁在 `:root` 或 `html` 设置任何 `font-size`，亦严禁叠加 `env(preferred-text-scale)` 导致 `200% × 200%` 双重倍增；仅在 `body` 维持 `--text-md` 并确保 `tokens.css` 全部字号/间距走 `rem`/`clamp()` 与无单位 `line-height`。
2. **断点策略（保持全局 `px` 断点，局部弹性自洽）**：全站响应断点（`480 / 680 / 960 / 1800`）同时对齐 `DESIGN_NOTES.md` §2.4、JS `WIDE_VIEWPORT_QUERY`、封面 `sizes` 与 E2E 用例，维持 `px` 不改写；`ComicGrid.vue` 已通过 `minmax(min(15rem, 100%), 1fr)` 在 `1rem` 放大时自动减列（`1440px` 从 4 列退为 2 列），局部紧凑区优先借助 `flex-wrap` 与 `min(..., 100%)` 保证容器内不溢出。
3. **Chromium 159（200% 根字号 `32px`）多视口实测修复清单**：
   - `ReaderTopBar.vue`：原单行 `grid-template-columns: auto minmax(0, 1fr) auto` 在 `390×844 @ 200%` 下 4 枚按钮占满 `521px`，将 `.reader-title` 挤至 `0px` 并截断右侧「设置/全屏」。改为 `flex-wrap: wrap` + `.reader-title { flex: 1 1 5rem; min-width: min(5rem, 100%); }` + `.reader-tools { flex-wrap: wrap; max-width: 100%; margin-left: auto; }` 后，桌面端与 `390×844 @ 100%` 保持单行 `60px`，`200%` 下自动折行、标题完整可见且零横向裁切；
   - `ComicCard.vue` / `CacheProgress.vue` / `ChapterCard.vue`：`320×844 @ 200%` 下 `.card-foot` 原无 `flex-wrap` 且 `.cache-progress` 硬设 `min-width: 6.5rem`（`208px`）导致超出卡片右界；后改写为 `min-width: min(6.5rem, 100%)` 时又因在 `ChapterCard` 自适应宽度容器 `.chapter-cache-action` 内触发百分比循环解析，导致 `.cache-progress` 强占整行宽度并将 `.chapter-cache-btn` 挤出卡片边界。现收敛为 `.cache-progress { width: 6.5rem; min-width: 0; max-width: 100%; }` 搭配 `.card-foot { flex-wrap: wrap }` 与 `ChapterCard` `.chapter-info { grid-template-columns: minmax(0, 1fr); }` / `.chapter-meta-row` 折行保护及 `.chapter-cache-btn { --btn-size: 1.5rem; }`（消除旧样式与 `AppButton` `min-height` 冲突造成的椭圆畸变）。
   - `DetailActionBar.vue`：`390×844` / `320×844 @ 200%` 下主按钮 `min-w-36`（`288px`）冲出卡片 `.surface` 右缘且长标签按钮不换行。已追加 `max-sm:min-w-0`、`.detail-actions :deep(.btn) { max-width: 100%; white-space: normal; text-align: center; }` 与进度摘要 `max-sm:whitespace-normal`。

> **关联视口特性（`interactive-widget=resizes-content`）**：MDN BCD（`html.elements.meta.name.viewport.interactive-widget`，2026-12）记录该属性已在 Chrome Android 108+、Samsung Internet 21.0+、Firefox Android 133+ 及 **Safari / iOS / WebView iOS 27.3+** 支持（桌面端无软键盘不生效）。现已直接合并写入 [index.html](../index.html) 的唯一 `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content" />` 标签（避免声明重复 `viewport` 标签相互覆盖）；真机验证时需重点观察软键盘弹出收缩布局视口后 `ToastStack`、`UpdateBanner`、`BackToTop` 等底栏固定悬浮层以及表单弹窗的自适应表现。

---

## 3. 渐进增强特性（Progressive Enhancement）

### 3.1 `interpolate-size: allow-keywords` 与 CSS Grid 复合轨道

**MDN**：[interpolate-size](https://developer.mozilla.org/en-US/docs/Web/CSS/interpolate-size)  
**可用**：Chrome 129+（全局无级插值）；全主流浏览器（CSS Grid 复合轨道 `0fr ⇄ 1fr` 插值）  
**参考**：[张鑫旭 calc-size 与 interpolate-size](https://www.zhangxinxu.com/wordpress/2024/11/css-calc-interpolate-size/)

**作用**：允许浏览器在 `height: 0` 与 `height: auto` 之间进行纯数值插值，彻底消除 JS 测量 `scrollHeight` 的重排开销与异步闪烁。

**范式：书架归档专匣与局部折叠（`ComicGrid.vue` 优雅降级）**：

```css
/* 现代插值优先：interpolate-size: allow-keywords + 基础盒模型 height 尺寸过渡 */
.archive-drawer-body {
  interpolate-size: allow-keywords;
  height: 0;
  overflow: clip;
  opacity: 0;
  visibility: hidden;
  transition:
    height var(--duration-3) var(--ease-spring),
    opacity var(--duration-2) var(--ease-out),
    visibility var(--duration-2) var(--ease-out);
}

.shelf-archive-drawer.is-open .archive-drawer-body {
  height: auto;
  opacity: 1;
  visibility: visible;
}

/* 优雅降级：不支持 interpolate-size 的旧版环境降级为 CSS Grid 复合轨道 */
@supports not (interpolate-size: allow-keywords) {
  .archive-drawer-body {
    display: grid;
    grid-template-rows: 0fr;
    transition:
      grid-template-rows var(--duration-3) var(--ease-spring),
      opacity var(--duration-2) var(--ease-out),
      visibility var(--duration-2) var(--ease-out);
    height: auto;
  }

  .shelf-archive-drawer.is-open .archive-drawer-body {
    grid-template-rows: 1fr;
  }

  .archive-drawer-inner {
    min-height: 0;
    overflow: clip;
  }
}
```

**性能权衡与重排爆破半径（Trace-20260910 真实复盘与架构升维）**：

- **流式高度过渡的隐形陷阱**：在推挤海量卡片长列表的主干流中，无论是旧版 `grid-template-rows: 0fr ⇄ 1fr` 还是现代 `interpolate-size: allow-keywords`，在动画全程的每一帧都会改变元素高度。当下游存在 4800px+ 的复杂卡片网格、吸顶毛玻璃（`backdrop-filter: blur(14px)`）与全屏正片叠底水印时，下游卡片的连续几何推挤会导致 GPU 每秒重算数十次高斯模糊与混合模式，在 144Hz 屏或核显设备上导致帧率暴跌至 6~12 FPS；
- **标签栏全面升维至顶层浮层**：`TagFilterBar.vue` 次级溢出标签彻底放弃文档流推挤，升维为基于 HTML Popover API + CSS Anchor Positioning 的**顶层气泡浮层（Top Layer Popover / `AppPopover`）**。页面高度与下游网格保持绝对静止（0 像素位移、0 几何重排），满帧稳定 144 FPS；
- **`interpolate-size` 适用边界收敛**：现代尺寸插值专用于**下游无复杂推挤或位于页面尾部**的场景：
  1. **页面尾部专匣（如 `ComicGrid.vue` 卷末归档）**：位于书架最末端，下方无任何被推挤的复杂卡片树；
  2. **局部内联展开（如 `MetadataPanel.vue` 叙述简介）**：仅在详情页卡片内部进行 `3lh ⇄ auto` 水墨渐隐展开，封闭在单一受限容器内。

---

### 3.2 `::details-content` — 原生展开内容伪元素

**MDN**：[::details-content](https://developer.mozilla.org/en-US/docs/Web/CSS/::details-content)  
**可用**：Chrome / Chrome Android / WebView 131+（Samsung Internet 29+）, Firefox 143+, Safari / iOS 18.4+（双引擎原生就绪）  
**参考**：[张鑫旭 details target-content-open](https://www.zhangxinxu.com/wordpress/2025/11/css-details-target-content-open/)

```css
details {
  interpolate-size: allow-keywords;
}

::details-content {
  height: 0;
  overflow: clip;
  transition:
    height 240ms ease-out,
    content-visibility 240ms ease-out allow-discrete;
}

details[open]::details-content {
  height: auto;
}
```

---

### 3.3 `@container scroll-state(...)` — 滚动状态容器查询

**MDN**：[scroll-state containment](https://developer.mozilla.org/en-US/docs/Web/CSS/@container#scroll-state_container_queries)  
**可用**：Chrome / Chrome Android **133+**（`scrolled` 子状态 **144+**，Samsung **29.0+ / 31.0+**）· Firefox / Safari / iOS ❌  
**参考**：[张鑫旭 CSS container scroll-state](https://www.zhangxinxu.com/wordpress/2025/08/css-container-scroll-state/)

> ⚠️ **工具链限制（2026-09 现状）**：Vite 底层的 **LightningCSS** 解析器遇到 `scroll-state()` 语法时会抛出 `{ expected` 解析错误。目前仍以 VueUse `useScroll` 注入 `.has-scroll-*` 状态类作为稳定兜底。

---

### 3.4 `scroll-timeline` 与 `view-timeline` — 滚动驱动动画（Dual-Track 渐进增强架构）

**MDN**：[CSS Scroll-driven Animations](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_scroll-driven_animations)  
**可用**：Chrome / Chrome Android / WebView 115+（Samsung Internet 23+）, Safari / iOS 26+（本项目目标基线 Chromium 148+ 含 Android / Samsung 31.0+ & Safari / iOS / iPadOS 27.3+ 双引擎原生就绪） · Firefox 需开 Flag  
**参考**：[张鑫旭 不能落后，好好缕缕CSS滚动动画](https://www.zhangxinxu.com/wordpress/2024/08/css-scroll-timeline/)

**落地场景（`ReaderView.vue` / `ReaderViewport.vue` / `AppHeader.vue` / `ChapterSwitcher.vue` / `CoverCarousel.vue`）**：

```css
.reader-scroll {
  scroll-timeline-name: --reader-scroll;
  scroll-timeline-axis: block;
}

.reader-view {
  timeline-scope: --reader-scroll;
}

.reader-view :deep(.reader-progress span) {
  transform: none;
  animation-name: reader-progress;
  animation-duration: auto;
  animation-timing-function: linear;
  animation-fill-mode: both;
  animation-timeline: --reader-scroll;
  transform-origin: 0 50%;
}
```

> **工程守则与联动**：
>
> - **去 `@supports` 直驱与 `animation-duration: auto` 长属性防坑**：双引擎基线下已全面移除 `ReaderView.vue`、`ReaderViewport.vue` 与 `CoverCarousel.vue` 外层的 `@supports (animation-timeline: ...)` 包裹（保留 `@media (prefers-reduced-motion: no-preference)`）；**严禁**将滚动驱动动画写入 `animation` 简写（CSS Animations Level 2 中 `auto` 仅在长属性有效，且 LightningCSS 压缩简写可能产出 `animation-duration: 0s` 破坏驱动），全站统一显式书写 `animation-name` / `animation-duration: auto` / `animation-timeline` 长属性；
> - **零 JS 进度回退**：`useReaderNavigation.ts` 已移除 `CSS.supports('animation-timeline', 'scroll()')` 60Hz 逐帧进度回退与 `'onscrollend' in window` 探测，直接依靠原生 `scrollend` 同步 ARIA 数值，将进度条动画完全卸载至合成线程；
> - `ReaderViewport.vue` 的 `view()` 进场动画使用显式状态类 `.reader-page.is-hydrated`（避免 `:has()` 样式重算），并在 `.reader-scroll.is-zoom-locked` 时禁用，防止相邻页堆叠上下文裁切放大态 `z-index: 20` 画框；
> - **竖向连续模式 Containment 守则（`ReaderViewport.vue`）**：仅 `vertical-paged` / `horizontal` 等定高翻页模式使用 `content-visibility: auto; contain-intrinsic-block-size: auto 100dvh;`（横向为 `contain-intrinsic-inline-size: auto 100dvw`）；所有 `vertical-continuous`（含无缝与非无缝）统一仅施加 `contain: layout style`——严禁 `content-visibility: auto` / `100dvh` 伪高度（防缩放瞬移、向上滚回矮切片跳变及覆盖精确 `w`/`h` 比例占位，遵守 `PITFALLS #111`）且严禁 `contain: paint`（保护非无缝弥散阴影与 `view()` 进场动画，遵守 `PITFALLS #7`）；且 `.reader-scroll.is-zoom-locked .reader-spread:has(.page-frame[data-zoomed='true'])` 按屏清零 `content-visibility: visible !important; contain: none !important;`（仅解除当前放大屏 `contain: layout` 创建的独立堆叠上下文，屏外其余画页继续维持渲染隔离）；
> - **胶片预览轨 Containment 守则（`ReaderFilmstrip.vue`）**：定尺寸 `.filmstrip-group` 按 `[data-pages='1'|'2'|'4']` 与移动端断点精确声明 content-box `contain-intrinsic-inline-size` / `contain-intrinsic-block-size` 并启用 `content-visibility: auto` 跳过屏外千页布局/绘制；交互态通过 `.filmstrip-group:is(:hover, :focus-within) { content-visibility: visible; }` 解除 `contain: paint`，确保悬停上浮阴影与键盘焦点环不被裁切（遵守 `PITFALLS #7`）；
> - **顶栏导航与横向切话条零 JS 边缘渐隐（`AppHeader.vue` & `ChapterSwitcher.vue`）**：两者均已彻底移除 `IntersectionObserver` 与首尾哨兵 `<span>` 节点，统一以纯 CSS `animation-timeline: scroll(self inline)` 驱动 `@property --mask-left` / `--mask-right` + `scroll-padding-inline` 实现自适应边缘渐隐（`ChapterSwitcher.vue` 仅对 `mask-clip: no-clip` 保留 `@supports (mask: linear-gradient(black, black) no-clip subtract)` 渐进增强，因 Safari / iOS 尚不支持 `no-clip`，见 WebKit bug 137293）。

---

### 3.5 `popover="hint"` — 非互斥轻量浮层与多层叠加

**MDN**：[popover="hint"](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/popover#hint)  
**可用**：Chrome / Chrome Android / WebView 151+（133–150 与 Samsung 31.0 仅部分支持，crbug 499019927）, Firefox 153+, Safari / iOS 27.3+（因基线引擎均已识别 `hint`，`AppTooltip.vue` 已移除运行时 `detectPopoverHintSupport()` 与 `popover="auto"` 降级分支，仅保留展开期 `Escape` 兜底部分实现）  
**参考**：[张鑫旭 HTML popover=hint 提示类型](https://www.zhangxinxu.com/wordpress/2025/07/html-popover-hint/)  
**本项目落地状态**：✅ 已在 `src/components/AppTooltip.vue` 落地

核心优势：

- `popover="auto"` 在打开新浮层时会关闭先前的 auto 浮层（互斥）；
- `popover="hint"` 专为气泡提示设计，**可以在保持下拉菜单或对话框处于打开状态的同时叠加浮现**，绝不破坏前台已有的交互上下文。

```html
<!-- AppTooltip 采用 popover="hint" -->
<span id="tip-1" popover="hint" role="tooltip" class="tooltip__tip"> 提示内容 </span>
```

---

### 3.6 `@container anchored(fallback)` — 锚点容器查询与小三角自适应翻转

**规范阶段**：CSS Anchor Positioning Level 2 · Experimental  
**可用**：Chrome / Chrome Android / WebView 143+ · Firefox / Safari ❌  
**参考**：[张鑫旭 CSS Anchor + Container Query 容器查询](https://www.zhangxinxu.com/wordpress/2025/12/css-anchor-container-query/)  
**本项目落地状态**：✅ 已在 `src/components/AppPopover.vue` 与 `src/components/AppTooltip.vue` 落地

**解决的痛点**：
当锚定浮层声明了 `position-try-fallbacks: flip-block`（空间不足向上翻转）时，浮层本身位置倒转，但传统的 `::before` 伪元素小三角依然指向下方空气。通过把浮层声明为 `container-type: anchored`，CSS 引擎可在触发 fallback 时自动重置小三角边框与方位，**0 JS 监听**。

**生产标准写法（`AppTooltip.vue` / `AppPopover.vue`）**：

```css
.tooltip__tip {
  container-type: anchored;
  position-try-fallbacks: flip-block, flip-inline;
}

/* 默认下方箭头：指向触发源 */
.tooltip__tip.side-top::before {
  bottom: -0.3rem;
  border-top: none;
  border-left: none;
  border-bottom: 1px solid var(--line-strong);
  border-right: 1px solid var(--line-strong);
}

/* 锚点容器查询：当发生垂直轴翻转 fallback 时，小三角与悬停安全桥自动颠倒指向 */
@container anchored((fallback: flip-block) or (fallback: flip-block flip-inline)) {
  .tooltip__tip.side-top::before {
    bottom: auto;
    top: -0.3rem;
    border-bottom: none;
    border-right: none;
    border-top: 1px solid var(--line-strong);
    border-left: 1px solid var(--line-strong);
  }

  .tooltip__tip.side-bottom::before {
    top: auto;
    bottom: -0.3rem;
    border-top: none;
    border-left: none;
    border-bottom: 1px solid var(--line-strong);
    border-right: 1px solid var(--line-strong);
  }

  .tooltip__tip[data-side='top']::after {
    bottom: auto;
    top: calc(-1 * var(--space-2));
  }

  .tooltip__tip[data-side='bottom']::after {
    top: auto;
    bottom: calc(-1 * var(--space-2));
  }
}

/* 当发生水平侧边翻转 fallback 时（side-left ⇄ side-right） */
@container anchored((fallback: flip-inline) or (fallback: flip-block flip-inline)) {
  .tooltip__tip.side-left::before {
    right: auto;
    left: -0.3rem;
    border-top: none;
    border-right: none;
    border-bottom: 1px solid var(--line-strong);
    border-left: 1px solid var(--line-strong);
  }

  .tooltip__tip.side-right::before {
    left: auto;
    right: -0.3rem;
    border-bottom: none;
    border-left: none;
    border-top: 1px solid var(--line-strong);
    border-right: 1px solid var(--line-strong);
  }

  .tooltip__tip[data-side='left']::after {
    right: auto;
    left: calc(-1 * var(--space-2));
  }

  .tooltip__tip[data-side='right']::after {
    left: auto;
    right: calc(-1 * var(--space-2));
  }
}
```

> 💡 **工程避坑守则（现行浏览器落地实录）**：
>
> 1. **物理分层（避免幽灵滚动条与箭头裁切）**：当浮层内有超长内容需要滚动时，**绝对禁止**将 `overflow-y: auto` 施加在包含 `::before`（小三角）与 `::after`（安全桥）的根浮层容器上，否则负边距伪元素会被裁切或计入溢出导致短内容常驻滚动条；`AppTooltip`（`.tooltip__content`）与 `AppPopover`（`.app-popover-body`）均保持外层 `overflow: visible`，将滚动严格收敛至内层独立容器；
> 2. **纯 CSS 锚点容器查询翻转、构建容错与单测防吞错守卫（零 JS 重排）**：`AppTooltip.vue` 与 `AppPopover.vue` 已彻底移除 JS `updateActualSide()` 与 `window` `scroll`/`resize` 监听，统一以逻辑 `position-area`（`block-start` / `span-inline-end` 等）配合 `@supports (container-type: anchored)` + W3C Level 2 `<anchored-query>` 组内或写法 `@container anchored((fallback: flip-block) or ...)` 纯 CSS 驱动全逻辑属性 `.anchored-arrow` 小三角与悬停安全桥翻转；不支持 `container-type: anchored` 的 Safari/iOS 27.3+（Chromium 148+ 与 Samsung 31.0+ 已原生就绪）依 MWG 渐进省略方向箭头并使用对称悬停桥；`vite.config.ts` 开启 `css.lightningcss.errorRecovery: true` 以确保 `lightningcss@1.33.0`（`#1176`）在生产构建中完整保留 `@container anchored(...)`，同时以 `src/__tests__/LightningCssGuard.spec.ts` 全量扫描 `src/styles/*.css` 与所有 `.vue` SFC `<style>` 编译产物，仅放行已知上游缺口白名单，彻底杜绝 `errorRecovery: true` 静默吞掉真实 CSS 语法错误（见 PITFALLS #199）。

---

### 3.7 `Element.prototype.startViewTransition` — 局部作用域视图过渡

**MDN**：[Element: startViewTransition()](https://developer.mozilla.org/en-US/docs/Web/API/Element/startViewTransition)  
**规范阶段**：CSS View Transitions Level 2 · Stage 2  
**可用**：Chrome 147+ (2026-04), Opera 131+ · Firefox / Safari 规划中  
**参考**：[张鑫旭 Element.prototype.startViewTransition 与 DOM 局部更新](https://www.zhangxinxu.com/wordpress/2026/07/sethtml-element-startviewtransition/)  
**本项目落地状态**：📋 前瞻储备（Safari 27.3+ 尚不支持；原独立封装的 `useViewTransition.ts` 因项目内零业务调用已于 2026-12 退役，遵循 `AGENTS.md` 不变量 8 仅将 View Transitions 聚焦于跨页面路由跳转）

**核心原理与适用边界**：

- `document.startViewTransition` 捕获整屏快照，在并发多个组件状态变更时容易冲突抢占；
- `element.startViewTransition(callback)` 仅在指定 DOM 子树容器（`transitionRoot`）建立过渡根，使局部容器内部的复杂形态重组（如阅读器浮层形态切换、长文折叠排版变形）在局域内平滑过渡且不阻塞外部视图；
- **微交互反模式警示**：对于单一按钮图标变化（如红心点赞、复选标记、计数器增减），**严禁滥用局域 View Transitions**！捕获快照纹理会引入额外的图层提升与光栅化开销，导致快速点击时出现卡顿甚至抢占。微交互必须优先使用原生 CSS `transform: scale(...)` 物理微弹或 Vue 原生 `<Transition>`；未来若引入真实局部过渡需求，应直接特性探测 `'startViewTransition' in Element.prototype`，不支持时直跑回调（切勿回退至 `document.startViewTransition`）。

---

### 3.8 Interest Invokers API (`interestfor`) — 声明式悬停意图交互

**MDN**：[Using interest invokers](https://developer.mozilla.org/en-US/docs/Web/API/Popover_API/Using_interest_invokers)  
**规范阶段**：HTML / OpenUI Standard Track · Stage 2  
**可用**：Chrome / Chrome Android / WebView 149+（2026-06 发布，与第 1 节快查表对齐） · Firefox / Safari 规划中  
**参考**：[张鑫旭 CSS interestfor 与 Invoker Target/Source 机制](https://www.zhangxinxu.com/wordpress/2026/03/css-interestfor-invoker-target-source/) · [张鑫旭 新时代下的tooltip提示效果的最佳实现](https://www.zhangxinxu.com/wordpress/2026/09/best-tooltip-effect/)  
**本项目落地状态**：📋 储备特性（规范仅对 `<button>`/`<a>`/`<area>` 生效且 Safari 尚未支持；通用包裹器 `AppTooltip.vue` 已移除非法的 `<span>` 挂载，改由纯 CSS Anchor + `popover="hint"` + `toggle`/`Escape` 闭环实现）

**核心机制**：

1. **声明式悬停关联**：`<button interestfor="tooltip-id">` 自动将悬停/聚焦意图派发至目标 popover，无需手写 JS 监听 mouseenter/mouseleave；
2. **隐式锚点（Implicit Anchor）**：目标浮层只需声明 `position-area: top` 即可自动与触发源关联并完成定位，在现代原生支持环境下无需显式生成 `--tip-xxx` 锚点名与 `position-anchor`；
3. **状态伪类与关键帧联动（`:interest-target`）**：目标 Popover 被激活时浏览器引擎自动赋予 `:interest-target` 伪类，可直接触发硬件加速入场动画（`animation: tinydown 0.2s`）；
4. **CSS 延迟与连环触发**：通过 `interest-delay: 100ms 150ms` 避免鼠标滑过时的误触，结合 `p:has(:interest-source) button { interest-delay-start: 0s }` 实现群组图标连续划过即时显现。

---

### 3.9 Invoker Commands API (`commandfor` & `command` / `CommandEvent`)

**MDN**：[Invoker Commands API](https://developer.mozilla.org/en-US/docs/Web/API/Invoker_Commands_API) · [CommandEvent](https://developer.mozilla.org/en-US/docs/Web/API/CommandEvent)  
**Baseline**：2025/2026 · Chrome 135+, Firefox 144+, Safari 26.2+  
**参考**：[张鑫旭 全是好东西！HTML command属性和JS toggle事件](https://www.zhangxinxu.com/wordpress/2026/06/html-common-toggle-beforetoggle-event/)  
**本项目落地状态**：✅ **已在 `Modal.vue`（`command="close"` 与 `@command` 监听）、`AppPopover.vue`、`AppDropdown.vue`、`ChapterJumpPopover.vue`、`StoragePopover.vue`、`ReaderPassPopover.vue`、`AppHeader.vue` 与 `TagFilterBar.vue`（`command="toggle-popover"`）全量实装落地**

**核心原理与优势**：

1. **声明式无 JS 控制交互元素**：
   - `<button commandfor="my-dialog" command="show-modal">` 原生调用目标元素的 `showModal()` 方法；
   - `<button commandfor="my-dialog" command="close">` 原生调用 `close()`；
   - `<button commandfor="my-popover" command="toggle-popover">` 原生切换 popover。
2. **自定义命令与事件总线（`CommandEvent`）**：
   - 声明 `command="--custom-action"`，触发目标元素上派发的 `command` 原生事件：
     ```js
     element.addEventListener('command', (event) => {
       if (event.command === '--custom-action') {
         // 执行业务自定义逻辑
       }
     })
     ```
3. **隐式无障碍控制与隐式 CSS 锚点关系**：
   - 相比手写 `@click`，浏览器根据 `commandfor` 自动在可访问性树（A11y Tree）中建立触发者与目标弹窗/浮层的控制关系（`aria-controls` / invoker relationship），并在展开 Popover 时同步建立隐式 CSS Anchor 关系（程序化展开由 `showPopover({ source })` 补齐），使 `AppPopover.vue` 彻底免去手写 `anchor-name` / `position-anchor`。

---

### 3.10 `ToggleEvent` 体系（`beforetoggle` / `toggle` 与 `source` 属性）

**MDN**：[ToggleEvent](https://developer.mozilla.org/en-US/docs/Web/API/ToggleEvent) · [HTMLElement: beforetoggle event](https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/beforetoggle_event)  
**Baseline**：

- Popover 元素的 `beforetoggle` / `toggle`：✅ **Baseline 2024**（Chrome 114+, Firefox 125+, Safari 17+）
- `<dialog>` 元素的 `beforetoggle` / `toggle`：✅ **Baseline 2025/2026**（Chrome 132+, Firefox 133+, Safari 26+）
- `ToggleEvent.source`：Chrome / Chrome Android 140+, Firefox 145+, Safari / iOS 26.5+  
  **本项目落地状态**：✅ 已在 `src/components/Modal.vue` 与 `src/components/AppPopover.vue` 落地双向状态对齐

**核心价值与纸间落地守则**：

1. **Vue 响应式与原生 DOM 状态机的双向单源同步**：
   - 当弹窗或浮层由外部 HTML 原生 `commandfor` 按钮、Esc 键、或原生 Light Dismiss（点击蒙层）触发开关时，Vue 响应式变量尚未感知；
   - 在 `<dialog>` 或 Popover 挂载 `@toggle="onToggle"`，通过 `event.newState === 'open'` 即时向父组件 `emit('update:open', newState)`，完美维系单向数据流的一致性。
2. **`beforetoggle` 的微时序拦截与准备**：
   - 在弹窗正式进入 Top Layer 前派发，可用于预热子组件、重置内部表单验证错误或执行 `event.preventDefault()` 阻止未授权展开。
3. **`ToggleEvent.source` 精准焦点归还**：
   - 在多处入口可触发同一对话框时，通过 `event.source` 捕获发起关闭或开启的精确 DOM 节点，关闭后自动归还焦点，实现无障碍体验闭环。

---

### 3.11 CSS Carousel 原生轮播体系（`::scroll-button()` / `::scroll-marker()` 与 `:target-current`）

**规范**：[CSS Overflow Module Level 5 (CSS Carousels)](https://drafts.csswg.org/css-overflow-5/#carousel)  
**可用**：Chrome 135+ (2025-04 正式支持) · Safari (WebKit Bug #274944 跟踪中) · Firefox (规划中)  
**参考**：[张鑫旭 CSS ::scroll-button ::scroll-marker伪元素又是干嘛用的？](https://www.zhangxinxu.com/wordpress/2025/06/css-scroll-button-marker/)  
**本项目落地状态**：📦 **已实证并主动退场（存档）**（曾在 `CoverCarousel.vue` 落地零 JS 纸印指示点与 `:focus-visible` 原生焦点环，验证了 Chrome 135+ 内核级联能力；2026-12 经交互复盘主动移除页面渲染并保留此实践档案）

#### 核心机制解构

CSS Overflow Level 5 彻底打破了“写轮播必须引入 JS 监听、状态与定时器”的传统枷锁，由浏览器内核在合成线程（Compositor Thread）直接接管翻页与标记：

1. **`::scroll-button(direction)` 伪元素函数**：
   - 方向枚举：`left`、`right`、`up`、`down`、`inline-start`、`inline-end`、`block-start`、`block-end` 或通配符 `*`；
   - 浏览器自动为滚动容器生成原生翻页按钮，零 DOM 节点开销；
   - **智能步长与吸附联动**：默认滚动步长为容器视口的 85%，在配合 `scroll-snap` 时**由内核底层直达下一个吸附目标（Snap Point）**；
   - **原生状态驱动**：滚动到达边界时，`::scroll-button(left)` 自动匹配 `:disabled` 状态；支持 `:active`、`:hover` 以及容器级 `:has(::scroll-button(left):disabled)` 边缘光效感知。

2. **`scroll-marker-group` 属性 与 `::scroll-marker-group` 伪元素**：
   - 属性声明：`scroll-marker-group: before | after | none;`；
   - 浏览器在容器外侧自动生成伪元素包装槽位 `::scroll-marker-group`，支持 Flexbox / Grid 自由布局与间距调校。

3. **`::scroll-marker` 伪元素 与 `:target-current` 状态伪类**：
   - 声明在滚动子项（如 `.cover-slide::scroll-marker`）上；
   - 每一个滚动子元素自动向 `::scroll-marker-group` 投射一个导航标记（圆点、方块或序号）；
   - **零 JS 双向响应式**：
     - 点击 marker，浏览器自动平滑将对应卡片滚至居中；
     - 手势或滚轮滑动时，正居中吸附的卡片所对应的 marker **自动匹配 `:target-current` 伪类**，支持即时点亮高光；
   - **原生无障碍（A11y）**：无障碍树将其自然映射为 `tablist` / `tab` 契约，键盘 Tab 键与方向键可在标记间无缝切换，WCAG 2.1 规范天然达标。

4. **与 CSS Anchor Positioning 的天作之合**：
   - 借助 `anchor-name: --carousel` 与 `position-anchor: --carousel`，`::scroll-button` 可完全脱离传统 `translate(-50%, -50%)` 胶水代码，通过 `align-self: anchor-center` 与 `right: calc(anchor(left) - 45px)` 实现纯 CSS 优雅锚定。

#### 纸间实践存档（Historical Implementation Snapshot）

纸间曾在 `CoverCarousel.vue` 中采用**双轨渐进增强架构**验证该规范，保留核心样式范例供未来纯画廊场景参考：

```css
/* 现代轨（Chrome 135+ / CSS Overflow 5 渐进增强） */
@supports (scroll-marker-group: after) {
  .cover-track {
    scroll-marker-group: after;
  }

  .cover-slide::scroll-marker {
    content: '';
    display: inline-block;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: var(--radius-full);
    background: var(--line-strong);
    cursor: pointer;
    transition: all var(--duration-2) var(--ease-out);
  }

  /* 居中激活态：朱砂微光指示点 */
  .cover-slide::scroll-marker:target-current {
    background: var(--accent);
    transform: scale(1.25);
  }

  ::scroll-marker-group {
    display: flex;
    justify-content: center;
    gap: var(--space-2);
    margin-top: var(--space-3);
  }
}
```

- **基准轨（Baseline Fallback）**：保留语义化 `<button class="carousel-arrow">` 与基于视口中点的即时 DOM `scrollIntoView({ inline: 'center' })`，0 全局滚动监听器，在旧版浏览器中稳健可用；
- **现代轨（Modern Enhancement）**：在 Chrome 135+ 自动浮现内核驱动的零 JS 纸印指示点（`:target-current`），随卡片吸附丝滑点亮，将 CSS 前瞻能力优雅融入纸间阅读空间。

#### 场景边界与体验反思（Design Boundaries & Slop Elimination）

在系统演进中，我们曾深入实测将 `::scroll-button()` 推广至漫画阅读器（`ReaderViewport.vue`）与章节条（`ChapterSwitcher.vue`），并经真实渲染与用户体验复盘做出明确裁撤决策：

1. **阅读器内容零遮挡红线**：漫画画幅是读者的核心视觉重心。居中上下/左右悬浮按钮不仅直接压在画面正文、对话气泡与页码上，而且内核默认步进跳跃缺乏平滑阻尼动效，破坏了纸间原本精致流畅的物理翻页质感；
2. **拒绝多头冗余**：阅读器右下角已有成熟精美的浮动 HUD 胶囊（包含页码指示与前后切页）；屏幕额外堆砌方块属于典型的“为用技术而用技术”的过度工程；
3. **章节条流线纯粹性**：章节切换条依靠滚轮与拖拽已具备极佳横向流线，在「下一话」按钮狭缝中硬塞伪元素按钮严重破坏排版均衡；
4. **移动端阅读器严禁嵌套横向手势轮播**：在 `ReaderEndCard.vue` 实测复盘中，阅读器本身即为全屏手势容器。在卷末推荐区域硬塞横向轮播会导致严重父子手势冲突（左右滑动误翻页跳回前话）、卡片被物理截断断裂、且滑动时极易误触点击进书。移动端尾页坚决采用紧凑垂直列表与并排退出按钮，以首屏 380px 完整居中呈现所有推荐与出口；
5. **封面轮播退场复盘（2026-12 存档）**：在 `CoverCarousel.vue` 实际长期使用中发现，底部 4 枚 `::scroll-marker` 指示点虽然零 JS 且动效顺滑，但（a）与紧邻其下的「立体鉴赏」操作按钮桌面端仅隔 `4px`，触屏端因按钮 `.touch-target--y` 与指示点 padding 甚至存在 `4px` 物理热区重叠，极易在点击「立体鉴赏」时误触切图；（b）单封面作品在无额外条件守卫下还会额外渲染 1 枚无意义圆点；（c）封面流本身已具备左右箭头按钮、侧露卡片直接点击、原生横向滑动及键盘切换四种成熟交互，且 Safari 27.3+ 原本即不渲染该伪元素（Chrome 154+ 新增的 `scroll-marker-group` `contain` / `nearest` 模式 Safari 同样 ❌ 且不解决热区重叠问题）。综合交互简洁度与误触风险，2026-12 从 `CoverCarousel.vue` 移除 `::scroll-marker` 页面显示，将完整实践与复盘归档于本节，后续仅在「无显式翻页按钮且下方无紧凑工具条」的纯展示场景按需重新启用。
6. **PC 横向滚轮归因**：PC 端横向阅读器滚动受阻的本质并非缺乏 CSS 原生轮播按钮，而是鼠标单向纵向滚轮（`deltaY`）与 `scroll-snap: x mandatory` 的阈值回弹冲突；纸间通过「离散滚轮步进与双轴分流」机制由真实的物理 `scrollTo` 驱动翻页，既赋予 PC 滚轮丝滑翻页体验，又 100% 维持了合成线程 `scroll-timeline` 进度条与动画的原生联动。

---

### 3.12 `CSS Gap Decorations`（`column-rule` / `row-rule` / `rule-break` / `rule-visibility-items`）— Flex/Grid 间隙装饰线体系

**MDN**：[`row-rule`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/row-rule) · [`column-rule`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/column-rule) · [CSS Gaps Module Level 1](https://drafts.csswg.org/css-gaps-1/)  
**Baseline / 兼容性**：Newly Available 2026 · Chrome 149+ (2026-06), Edge 149+, Opera 133+ · Firefox ⏳ · Safari ⏳  
**参考**：[张鑫旭 来了来了，Flex/Grid布局的间隙装饰线它来了](https://www.zhangxinxu.com/wordpress/2026/08/css-flex-grid-column-row-rule/)  
**本项目落地状态**：✅ **渐进增强（已在 `MetadataPanel.vue` 双列网格落地，彻底消除 `:nth-child(even)` 边框修补代码）**

#### 核心机制与全套属性体系

`column-rule` 诞生近二十年，但长期仅作用于已极少使用的多栏排版（CSS Multicol）。随着 W3C _CSS Gap Decorations Module Level 1_ 推进并在 Chromium 149+ 正式落地，间隙装饰线正式全面支持 Flexbox 与 Grid 布局，并补齐了前所未有的间隙几何与平铺控制能力：

1. **基础简写与独立维度控制**：
   - `column-rule`: 控制列间隙纵向分隔线（简写包含 `width`、`style`、`color`）；
   - `row-rule`: 控制行间隙横向分隔线；
   - `rule`: 同时声明水平与垂直规则的二维简写。
2. **多值循环与平铺函数（`repeat()` & `repeat(auto, ...)`）**：
   - 规则值支持逗号分隔的多值模式，渲染引擎按间隙序号自动循环平铺；
   - 支持 `repeat(N, <rule>)` 重复模式，以及 `repeat(auto, <rule>)` 自动填补中间所有间隙（支持定义不同首尾线）。
3. **交叉断开避让（`rule-break: intersection`）**：
   - 在二维 Grid 或换行 Flex 中，纵横分割线相遇时，声明 `rule-break: intersection` 会使相交点自动截断留白，解决十字交错点墨迹糊成一团的问题。
4. **边缘缩进与膨胀（`rule-inset`）**：
   - `rule-inset-cap`: 针对无交汇的末端端点留白距离（如两端距边缘内缩 4px）；
   - `rule-inset-junction`: 针对与其他间隙交汇处的留白距离；
   - 负值即可实现向外膨胀穿透。
5. **稀疏网格可见性过滤（`column-rule-visibility-items: between`）**：
   - **痛点**：在 Grid 布局中，若单数行末尾缺失元素（如 5 项分为 3 行），默认会在空白槽位右侧绘制多余的“幽灵竖线”（Ghost Rules）；
   - **深坑警示**：若使用合写属性 `rule-visibility-items: between`，会导致水平横向的 `row-rule` 也只在“上下两侧均有元素”时才绘制，造成奇数项所在行上方的分割线右半截凭空消失（断线缺陷）；
   - **解法**：精准声明单向的 `column-rule-visibility-items: between`，保持 `row-rule` 横向贯穿整行（默认 `normal`），垂直列线在无邻接项时自动消隐。

#### 纸间双轨落地范式（`MetadataPanel.vue`）

在漫画详情页的元数据双列网格中，传统实现必须在每个子行写 `border-bottom`，并借助 `:nth-child(even)` 强行添加 `border-left` 与补丁 `padding-left`，遇到奇数项时末行极易产生断线与漏边。引入渐进增强后：

```css
/* 基准轨（Baseline Fallback）：传统边框与奇偶伪类 */
.meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-block: 1px solid var(--line);
}

.meta-row {
  display: grid;
  grid-template-columns: minmax(4.8rem, 0.45fr) 1fr;
  gap: var(--space-3);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--line);
}

.meta-row:nth-child(odd) {
  padding-right: var(--space-4);
}
.meta-row:nth-child(even) {
  padding-left: var(--space-4);
  border-left: 1px solid var(--line);
}
.meta-row:last-child {
  border-bottom: 0;
}

/* 现代渐进增强轨（Chrome 149+ 原生网格装饰线体系） */
@supports (row-rule: 1px solid red) {
  .meta-grid {
    column-gap: var(--space-8);
    column-rule: 1px solid var(--line);
    row-rule: 1px solid var(--line);
    column-rule-visibility-items: between; /* 奇数项时右侧空白绝对不漏幽灵竖线，且横向分割线完整贯穿 */
  }

  .meta-row {
    border-bottom: 0;
  }

  .meta-row:nth-child(odd),
  .meta-row:nth-child(even) {
    padding-inline: 0;
    border-left: 0;
  }
}
```

#### 设计边界与防过度工程红线（Zero-Slop Rule）

- **分组语义优先于盲目去 DOM 化**：对于 `TagFilterBar.vue`（分类标签栏）中「只看喜欢 ｜ 阅读状态 ｜ 全部标签」这三类异构功能块之间的分隔，其分割线具有明确的局部语义分段意图。如果强行用全局 `column-rule`，会导致流式 Chip 之间也被画满竖线，必须强行嵌套多个子 `div` 包装，反而增加 DOM 复杂度与样式层级。因此对此类非均匀语义分组，坚决保持 `<span class="filter-divider" aria-hidden="true" />`，避免为了使用新 CSS 特性而增加抽象复杂度。

---

### 3.13 `flex-wrap: balance` — 弹性多行胶囊平衡折行

**规范**：[CSS Flexbox Level 2 (`flex-wrap: balance`)](https://drafts.csswg.org/css-flexbox-2/)  
**可用**：Chrome / Edge 150+ · Firefox ⏳ · Safari ⏳  
**本项目落地状态**：✅ **渐进增强（已在 `src/styles/main.css` `.cluster` 与 `TagFilterBar.vue` `.overflow-cluster` 落地）**

#### 核心机制与回退保护

针对分类标签流折行时末行常仅剩 1~2 枚孤立胶囊（Orphan Chip）的视觉失衡问题，在声明标准 `flex-wrap: wrap` 之后追加 `flex-wrap: balance`：

```css
.cluster {
  display: flex;
  flex-wrap: wrap; /* Firefox / Safari / 旧内核无缝回退 */
  flex-wrap: balance; /* Chrome 150+ 各行胶囊数量自动均衡 */
  gap: var(--space-2);
}
```

不支持该关键字的引擎会自动忽略第二条声明，不破坏基础布局；仅用于流式标签胶囊组（`.cluster`、`.overflow-cluster`），不强行套用于固定列数栅格。

---

## 4. 实验草案与非双引擎特性（Experimental / Reference）

### 4.1 CSS `if()` 行内条件函数（已晋升落地，见 §2.17）

已于 2026-11 脱离 Stage 1/Flag 限制并在双引擎（Chrome 137+ / Safari 27.3+）就绪落地，完整用法与规范见 [2.17 CSS `if()` 行内条件函数](#217-css-if-行内条件函数)。

---

### 4.2 CSS `@function` 自定义函数（已晋升落地，见 §2.18）

已于 2026-11 在双引擎（Chrome 139+ / Safari 27.3+）就绪落地，完整用法与规范见 [2.18 CSS `@function` 自定义函数](#218-css-function-自定义函数)。

---

### 4.3 `@container style(...)` 样式容器查询（范围语法）

**规范阶段**：CSS Containment Level 3 · 部分落地  
**可用（MDN BCD 2026-12）**：Chrome / Android **111+**（范围语法 **142+**，Samsung **30.0+**）、Firefox **151+**、Safari / iOS **18+**（**范围语法 ❌**）  
**参考**：[张鑫旭 CSS style container range syntax](https://www.zhangxinxu.com/wordpress/2025/12/css-style-container-range-syntax/)

---

### 4.4 CSS `progress()` 数学函数

**规范阶段**：CSS Values and Units Module Level 5 · Standard Track  
**可用**：Chrome 138+, Firefox 155+, Safari 26+  
**本项目落地状态**：✅ 已在 `AppProgressBar.vue` 原生直驱（双引擎已就绪，移除 JS `v-bind(scaleTransform)` 回退）  
**参考**：[张鑫旭 CSS progress() 函数简介](https://www.zhangxinxu.com/wordpress/2025/12/css-progress-function/)

---

### 4.5 CSS 动态鼠标跟随锚点（Mouse-Follow Anchor）

**规范阶段**：CSS Anchor Positioning Level 2 · Stage 2  
**可用**：Chrome / Chrome Android / WebView 144+（支持 `position_after_layout` / 动态 point 锚点）, Safari / iOS 27+  
**参考**：[张鑫旭 CSS 锚点定位实现鼠标跟随效果](https://www.zhangxinxu.com/wordpress/2025/11/css-anchor-position-mouse-follow/)

**原理与场景**：
通过在阅读器画卷容器监听鼠标移动并将坐标写入 CSS 自定义属性（`--mouse-x`、`--mouse-y`），结合纯 CSS 锚点或动态定位，实现**零 JS 重排循环的漫画高分辨率局部放大镜（Loupe Zoom）与悬浮检字预览卡片**。

```css
/* 鼠标跟随浮动放大镜模型 */
.manga-loupe {
  position: fixed;
  position-anchor: --cursor-anchor;
  position-area: top span-right;
  pointer-events: none;
  width: 180px;
  height: 180px;
  border-radius: var(--radius-full);
  box-shadow: var(--shadow-3);
}
```

---

### 4.6 `text-fit` — 容器宽度文字自动适配（Stage 1-2 / Chrome 150+）

**MDN / 规范**：[CSS Text Module Level 5: text-fit](https://drafts.csswg.org/css-text-5/#text-fit-property)  
**规范阶段**：Stage 1-2（Experimental / Standard Track）  
**可用**：Chrome 150+ (2026-06-30), Opera 134+ · Firefox ❌ · Safari ❌  
**参考**：[张鑫旭 卧靠，这是好东西，CSS text-fit属性简介](https://www.zhangxinxu.com/wordpress/2026/08/css-text-fit/)  
**本项目落地决策**：✅ **渐进增强已落地（`.text-fit-shrink` 已下沉回 `src/components/reader/ReaderTopBar.vue` `<style scoped>`，`MetadataPanel.vue` `.meta-id.truncate` 直接声明内联 `if(supports(text-fit: shrink): ...)`；严格界定使用边界，严禁侵入书架网格阵列）**

**语法与适配模型**：

```css
text-fit: <fit-type> <fit-target>;
```

- `<fit-type>`（缩放类型）：
  - `none`：不进行自动适配；
  - `grow`：放大文本以填满可用空间；
  - `shrink`：缩小过长文本以防止溢出。
- `<fit-target>`（适配目标）：
  - `per-line`：逐行单独计算，让每行各自填满容器；
  - `per-line-all`：所有行共同参与、强制填满；
  - `consistent`：整块文本按统一比例等比缩放，保持行间字号相对一致。

**纸间适配场景与设计红线**：

1. **强适用场景（阅读器顶栏 HUD & 紧凑工具栏）**：
   - **痛点**：在 `ReaderView` 顶栏或手机端窄屏下，部分长篇漫画书名（如《关于我转生变成史莱姆这档事...》）会换行并撑破沉浸式工具栏，以往必须手写 JS 测量或粗暴截断；
   - **解法**：在单行顶栏标题使用 `.text-fit-shrink`（`text-fit: if(supports(text-fit: shrink): shrink consistent; else: none)`），详情车号胶囊 `.meta-id.truncate` 声明 `text-fit: if(supports(text-fit: shrink): shrink; else: none)`，配合 `white-space: nowrap; overflow: hidden; text-overflow: ellipsis;` 在 Chrome 150+ 无级缩小、在 Safari 27.3+ 静默回退省略号。
2. **严苛禁止场景（书架卡片网格流）**：
   - **红线**：**绝对禁止在书架卡片网格的标题中使用 `text-fit: grow`**！
   - **根因**：网格排版依赖严整的视觉节律与统一字阶底线（见 `DESIGN_NOTES.md` §2.2「字阶底线与长文本收缩边界」）。如果短标题（如 4 个字）被放大至 36px，长标题被缩小至 12px，整个书架卡片网格的字号高低错落，视觉美感完全丧失。书架卡片标题坚决坚守 `<AppTextClamp :lines="2">` 截断 + 悬停 Tooltip 浮层。

**纸间生产落地范式**：

```css
/* src/components/reader/ReaderTopBar.vue（<style scoped>，用于标题/车号/章节名） */
.text-fit-shrink {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-fit: if(supports(text-fit: shrink): shrink consistent; else: none);
}

/* src/components/MetadataPanel.vue（详情页紧凑单行车号胶囊，配合 .truncate） */
.meta-id {
  min-width: 0;
  max-width: 100%;
  text-fit: if(supports(text-fit: shrink): shrink; else: none);
}
```

---

### 4.7 CSS `border-shape`、`polygon(round)` 与 `shape()` 一体化轮廓裁切

**MDN**：[`border-shape`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/border-shape) · [`shape()`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/basic-shape/shape) · [`polygon()`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/basic-shape/polygon) · [CSS Borders Level 4](https://drafts.csswg.org/css-borders-4/#border-shape)  
**可用性（MDN BCD 2026-12）**：

- **`shape()`（`<basic-shape>`）**：Chrome / Android **135+**（Samsung 29+）、Safari / iOS **18.4+**、Firefox **148+**（✅ **Baseline 2026**，双引擎 100% 原生可用，用于 `clip-path` / `offset-path`）；
- **`border-shape`**：Chrome / Edge / Chrome Android / WebView **147+**（Samsung **31.0+**）· Firefox ❌ · Safari / iOS ❌（实验特性，仅作 Chrome 独占渐进增强）；
- **`polygon(round <length>, ...)`**：Chrome / Edge / Chrome Android / WebView **150+** · Firefox ❌ · Safari / iOS ❌ · Samsung ❌（实验特性）。  
  **构建工具链实测**：`LightningCSS 1.33.0` 对 `border-shape: polygon(round ...)`、`border-shape: shape(...)`、`clip-path: shape(...)` 与对应 `@supports` 条件均 **0 错误、0 警告**原样透传。  
  **参考**：[张鑫旭 全新的CSS border-shape属性简介](https://www.zhangxinxu.com/wordpress/2026/06/css-border-shape/) · [张鑫旭 新时代下的tooltip提示效果的最佳实现](https://www.zhangxinxu.com/wordpress/2026/09/best-tooltip-effect/) · [chokcoco/iCSS #272 内凹平滑圆角](https://github.com/chokcoco/iCSS/issues/272)  
  **本项目落地决策**：✅ **分层落地 — `ComicCard.vue` 顶层封面 `.cover-front` 左上喜欢凹槽已落地双引擎 `clip-path: shape(...)` + Chrome 147+ `border-shape` 渐进增强（以变量推导同心圆弧 + 两端平滑外圆角肩部，彻底取代 `chokcoco/iCSS #272` 多层 `mask`）；古籍票笺四角内凹走 `corner-shape: scoop`（见 §2.20）；通用动态浮层（`AppTooltip` / `AppPopover`）继续坚守 Popover + Anchor 方案。**

**核心原理与关键限制**：

1. **一体化路径轮廓（`shape(...)` 与 `polygon(round ...)`）**：
   - `shape()` 使用 CSS 原生路径指令（`from` / `hline` / `vline` / `line` / `arc` / `close`），支持 `var()` / `calc()` / `%` 混合坐标，**双引擎 Baseline 2026 已全通**；配合 `clip-path` 可直接淘汰 [chokcoco/iCSS #272](https://github.com/chokcoco/iCSS/issues/272) 的多层 `radial-gradient` `mask` + `sin/cos` 拼接（零抗锯齿毛边且精准裁切命中热区），但会裁掉元素自身的 `border` 与 `box-shadow`（Modern Web Guidance `shaped-cutouts` 亦强调只应对纯图/纯视觉层裁切，严禁直接套在含动态文字容器上防裁字）；
   - `polygon(round var(--r), ...)` 可对多边形全部顶点统一倒圆角，写法极简（如 `border-shape: polygon(round var(--r), ...)` 切出随图标大小缩放的 S 形内凹角），但所有顶点共享同一倒圆半径且目前仅 Chrome 150+ 支持。
2. **原生不规则边框（`border-shape`）**：
   - 解决 `clip-path` 裁断描边与阴影的历史痛点，`border`、`outline` 与 `box-shadow` 沿任意 `<basic-shape>` 曲线贴合渲染；
   - **规范硬限制**：一旦声明 `border-shape`，元素上的 `border-radius` 与 `corner-shape` 会被整体忽略；`border-style` 强制以 `solid` 渲染（不支持 `dashed` 虚线）；`border-width` / `border-color` 取单边统一应用于整圈轮廓。

```css
.mention-tooltip {
  --tooltip-shape: shape(
    from 5% 0%,
    hline to 95%,
    arc to 100% 21.05% of 5% 21.05% small cw,
    vline to 57.89%,
    arc to 95% 78.95% of 5% 21.05% small cw,
    hline to 55%,
    line to 50% 100%,
    line to 45% 78.95%,
    hline to 5%,
    arc to 0% 57.89% of 5% 21.05% small cw,
    vline to 21.05%,
    arc to 5% 0% of 5% 21.05% small cw,
    close
  );
  aspect-ratio: 4.211;
  clip-path: var(--tooltip-shape);
}

@supports (border-shape: none) {
  .mention-tooltip {
    clip-path: none;
    border: 1px solid var(--line-strong);
    border-shape: var(--tooltip-shape);
  }
}
```

**纸间实战评估与避坑红线（为什么通用 `<AppTooltip>` 不能直接照搬）**：

1. **几何自适应与非线性形变暗礁**：
   - `shape()` 中的坐标百分比是与盒模型尺寸强绑定的。张文中案例成立的前提是其固定了 `aspect-ratio: 4.211` 且文案固定；
   - 纸间的 `src/components/AppTooltip.vue` 是全站通用的顶层组件，内部承载的内容涵盖单行简短徽章、多行折行长句、富文本 slot（如详情页致谢排版、阅读器快捷键指引等），宽度与高度完全动态。一旦把固定百分比的 `shape()` 应用到动态高度/宽度的容器，**三角形小尖角和四角圆角会被不可控地等比拉伸或扁平化畸变**；
2. **视口碰撞翻转时的极度复杂性**：
   - 传统方案通过 `@container anchored(fallback: flip-block)`，只需通过 CSS 重置伪元素 `::before` 的 `top/bottom` 方向即可反转小尖角；
   - 若使用 `shape()`，在发生 `flip-block`（向上翻转）或 `flip-inline`（向左翻转）时，必须为每一种方位分别逆向计算一套全新的 `shape()` 路径字符串，维护成本与认知负荷极高；
3. **纸间的最佳落地场景与降级细节**：
   - **已落地生产场景**：`src/components/ComicCard.vue` 顶层封面 `.cover-front`（纯图片视觉层，不包裹动态折行文本）使用双引擎 `clip-path: shape(...)`（变量推导固定半径同心圆弧 + 两端 `--radius-2` 外圆角肩部，随 `@container` 断点响应缩放、零比例畸变），并在 Chrome 147+ 经 `@supports (border-shape: shape(from 0px 0px, close))` 渐进升级为原生 `border-shape`（恢复 `border-width: 1px`）；Safari 27.3 降级侧清零 `border-width: 0`（避免 `border-color: transparent` 叠加不透明底色露出 1px 边缝），以退让左上切口的 `::before` 复用原生 `box-shadow: var(--shadow-2)`（零 `filter` 离屏开销），并给 `.cover-front` 设置不透明暖纸底色 `background: var(--paper-2)` 防止图片加载瞬间透出 `::before` 内截断边；
   - **保留边界**：通用复杂浮层（`<AppTooltip>` / `<AppPopover>`）继续坚定采用黄金组合拳（HTML Popover API + CSS Anchor Positioning + `@container anchored(fallback)` + 伪元素小三角），禁止套用百分比 `shape()`。

---

### 4.8 `contrast-color()` — 背景对比色自动推导（Baseline 2026 / 评估否决）

**MDN**：[contrast-color()](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/color_value/contrast-color) · [CSS Color Module Level 5 #contrast-color](https://drafts.csswg.org/css-color-5/#contrast-color)  
**Baseline**：Newly Available 2026 · Chrome 147+ (2026-04), Firefox 146+ (2025-12), Safari 26+ (2025-09)  
**参考**：[张鑫旭 CSS contrast-color()函数简介](https://www.zhangxinxu.com/wordpress/2026/06/css-contrast-color/) · [张鑫旭 CSS好用的color-mix颜色函数也可以使用啦](https://www.zhangxinxu.com/wordpress/2024/11/css-color-mix-function/)  
**本项目落地决策**：🚫 **经 `docs/agents/ui.md` 独立设计评审正式否决，全站生产代码坚决不采用**（评审快照见 [`.impeccable/critique/2026-11-09T16-06-04Z__css-contrast-color-proposal.md`](../.impeccable/critique/2026-11-09T16-06-04Z__css-contrast-color-proposal.md)）

#### 核心机制与规范现状

1. **二值极色算法（Black/White MVP）**：
   - CSS Color Module Level 5 MVP 规范中，`contrast-color(var(--bg))` 严格只返回命名颜色 `white` 或 `black`（挑选对比度最高的一方）；
   - 自定义候选色列表（如 `contrast-color(var(--bg) vs red, blue)`）已被推迟至 CSS Color 6 草案。
2. **混合柔化探索（`color-mix` 复合公式）**：
   - 理论设想：通过 `color-mix(in oklab, contrast-color(var(--bg)) 85%, var(--bg))` 稀释机械死黑/冷白，使文本带有背景的色相回染（Hue Bleed），实现自适应按钮文字。

#### 为什么纸间坚决不采用（四大避坑红线）

1. **品牌核心隐喻遭工业死黑/冷白污染与 OKLab 水泥灰漂移**：
   - 规范返回的纯黑纯白其彩度（Chroma）严格为 0；在 OKLab 感知均匀色彩空间中插值时，纯黑白会迅速抽干暖纸（`--paper-0`）与松烟墨（`--ink-0`）微弱但关键的暖色相（Hue 70~88），沉淀出发青、发冷的**“水泥冷灰”与“塑料白”**；
   - 严重破坏纸间“温润暖纸、水墨书卷、朱砂印章”的核心视觉隐喻，将文人典雅质感降解为廉价代码控制台。
2. **次级混融打折导致 WCAG AA 对比度底线被击穿**：
   - 纸间核心朱砂色 `--accent`（`#c74c35` / `oklch(0.59 0.17 38)`）与纯白的原生对比度仅为 **4.88:1**（刚好满足 WCAG AA 4.5:1）；
   - 一旦为了追求“柔和”打折 15%~20%，对比度直接砸穿至 **3.2:1 ~ 3.8:1**，在日光或弱视读者视线下文字严重融化发虚。
3. **阅读器暗室（Reader Dark Room）主题隔离被动态穿透与 Alpha 误判**：
   - `contrast-color()` 仅为静态语法解析，不具备视口像素合成感知能力；
   - 暗室中的幽灵按钮与气泡常伴有极微透明蒙层（如 `--reader-surface`），算法根据局部未合成 Alpha 容易误判为“浅底”并输出 `black`，导致暗室中的“退出”与“翻页”按钮在纯黑背景上彻底隐形。
4. **业务上属于过度工程（纸间无此痛点）**：
   - 纸间是精致克制的单体收藏馆，不是通用换肤工具。按钮固定为 7 种标准变体（含 `text`），均已人工校准了高保真象牙暖白令牌（`--accent-contrast: #fff8f2`）与墨色令牌，0 兼容风险且表现远超算法。

#### 未来边缘防御储备（若引入未知外部色块）

若未来在纯沙箱或未知外部来源色块中必须使用，严格遵循双层级联与 `@supports` 防护，杜绝旧内核语法丢弃导致文字隐形：

```css
.dynamic-tag-badge {
  /* 1. 基线兜底：使用纸间标准象牙暖白 */
  color: var(--accent-contrast);

  /* 2. 现代渐进增强（仅在未知动态背景沙箱中激活） */
  @supports (color: contrast-color(red)) {
    color: contrast-color(var(--external-tag-bg));
  }
}
```

---

### 4.9 `attr()` — CSS Values Level 5 高级类型解析（双引擎已就绪 / 评估归档）

**MDN / 规范**：[attr()](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/attr) · [CSS Values and Units Module Level 5 #attr-notation](https://drafts.csswg.org/css-values-5/#attr-notation)  
**可用性（MDN BCD 2026-12）**：Chrome / Edge / Chrome Android / WebView **133+**、Firefox **155+**、Safari / iOS / iPadOS **27.3+**（双引擎已就绪；jsdom 29 单测环境不支持）  
**构建工具链实测**：`LightningCSS 1.33.0`（无论 `errorRecovery` 开关）均 **0 错误、0 警告**原样透传 `attr(...)`（作为不透明替换 Token，构建期不会拦截非法旧文法）  
**本项目落地决策**：🚫 **不作为 UnoCSS 全局预设引入**；全站动态数据样式继续采用 Vue `:style="{ '--_xxx': val }"` 局部 CSS 变量 + 原生 `progress()` / `@property`；**仅限极个别纯声明式 `data-*` 特例按需原生直写**。

#### 正式文法与避坑要点

```css
/* W3C CSS Values Level 5 最终文法 */
/* attr() = attr( <attr-name> <attr-type>? , <declaration-value>? ) */
/* <attr-type> = type( <syntax> ) | raw-string | number | <attr-unit> */

/* 仅限极个别纯声明式 data-* 特例按需原生直写 */
.demo-chip[data-accent] {
  --_chip-color: attr(data-accent type(<color>), var(--accent));
  --_chip-order: attr(data-order type(<integer>), 0);
  color: var(--_chip-color);
  order: var(--_chip-order);
}

.demo-chip[data-label]::before {
  content: attr(data-label raw-string, '');
}
```

1. **废止旧草案裸关键字**：仅 `raw-string`、`number` 与单位缩写 `<attr-unit>`（如 `px` / `rem` / `%` / `deg`）允许裸写；`<color>`、`<integer>`、`<length>`、`<percentage>`、`<angle>`、`<string>` 与通配 `*` 均须包裹在 `type(...)` 内（`type(<color>)` / `type(<integer>)`）；旧草案的 `color`、`integer`、`string` 裸关键字已废止（`string` 更名为 `raw-string`），且规范禁止 `type(<url>)`。
2. **静默失效陷阱**：`CSS.supports('color: attr(x color)')` 在 Chromium 解析期仍返回 `true`，到计算值期才静默回退/IACVT，且 LightningCSS 原样透传不会告警，必须严格按正式文法书写。
3. **仅用合法 `data-*` kebab-case 属性**：避免非标属性或驼峰属性在 SVG/XML 大小写敏感解析及 Vue `fallthrough attrs` 中引发歧义。

#### 架构决策（为何不作 UnoCSS 全局预设引入）

1. **与 UnoCSS 方案 B（S1-fluid）防 Slop 门禁对立**：通用 `attr-*` 预设的 `type(*)` / `type(<color>)` 会暴露无约束任意值后门，直接绕过 `uno.config.ts` `blocklist` 与 `src/__tests__/UnoGovernance.spec.ts`（仅扫描 `class` / `:class`），击穿 `tokens.css` 令牌体系与 Z-Index 标尺。
2. **单属性模型与三轴变体及级联冲突**：单一 HTML 属性无法承载 `hover:` / `max-sm:` / `hover-only:` / `pointer-coarse:` 响应式变体；若归入 `@layer utilities`，其优先级低于未分层的 Vue `<style scoped>`，无法像内联 `:style` 那样稳定覆写；且全量 `safelist` 会向首屏注入约 3 KB 死 CSS。
3. **Vue `:style` 局部 CSS 变量 + `progress()` 已完备覆盖**：全仓动态数据样式（`AppProgressBar` `--value`/`--max`、`ComicPageImage` 比例占位、`ReaderBubbleOverlay` 坐标、`AppPopover`/`AppTooltip`/`SegmentedTabs` 锚点变量）通过 `:style` 传递受控数据变量，零首屏冗余 CSS、受 TS 类型约束且在全浏览器与 jsdom 下 100% 稳态。

---

### 4.10 CSS Wrapped 2026 交集筛选与排除归档

对 [CSS Wrapped 2026](https://chrome.dev/css-wrapped-2026/) 全量 33 项特性按纸间**双引擎基线（Chromium 148+ / Samsung 31.0+ & Safari/iOS 27.3+）**及业务架构收敛筛选如下（不再为无关规范冗余展开）：

- **本仓已有归档/落地或明确延续既定方案**：`border-shape`（§4.7）、`text-fit`（§4.6）、`CSS Gap Decorations`（§3.12）、`flex-wrap: balance`（§3.13）、`Element-Scoped View Transitions`（§3.7）、`<meta name="text-scale">`（§2.21 已落地）、`text-decoration-skip-ink: all`（§2.19 已落地）、`contrast-color()`（§4.8 维持否决）、`alpha()`（Chrome 152+/Safari 27+ 仅单色改透明，不替换 `@function --mix()`）、`light-dark()` image value（维持 `tokens.css` 暗室独立令牌与媒体块）、`HTML-in-Canvas`（见 `JS_RADAR.md` §3.6）。
- **滚动与交互类（iOS / Safari 兼容核查，保持现状或雷达静观）**：
  - `overscroll-behavior` 无溢出容器生效（Chrome/Android 144+、Samsung 31.0+ 已全量支持，仅 Safari/iOS WebKit Bug #243452 仍部分失效且属非语法行为变更，已用于 `Modal.vue` `::backdrop` 无需特征探测）；
  - `timeline-trigger` / `animation-trigger`（Chrome/Android 146+、Samsung 31.0+，Safari/iOS ❌）、`@container scroll-state(scrolled)`（Chrome/Android 144+，Safari/iOS ❌，§3.3）、`scroll-axis-lock`（Chrome 153+，Safari/iOS ❌）、`scroll-marker-group` modes（Chrome 154+，Safari/iOS ❌，§3.11）；继续以 `scroll-timeline`/`view-timeline`（Safari 26+）及现有阅读器滚动引擎驱动；
  - `The Named Timeline Range "scroll"`（Chrome 147+/153+，Safari/iOS 26.5+）与 `Single-axis scroll containers` + `@supports named-feature(...)`（Chrome 156+/150+，Safari/iOS 27.3+，Samsung 31.0 ❌）：当前无业务痛点，保留归档；
  - `[focusgroup]`（Chrome 150+ 实验属性，Safari/iOS ❌）：工具栏与快捷键导航已有完备实现，暂不引入。
- **通用生产力 / 排版微特性（静观，待基线吞并后按需评估）**：`revert-rule`（Chrome 148+/Safari 27+，已入基线但当前无级联覆写场景先静观）、`random()`（Chrome 156+/Safari 26.2+，无随机排版场景）、`margin-trim`（Chrome 155+/Safari 16.4+ block 轴，基线 148–154 缺席）、CSS Anchor Positioning with transforms（Chrome 144+）。
- **与本项目架构/元素无关、明确排除**：`Customizable Select Listbox`（全仓仅 `extension/options.html` 存在 1 处简单单选 `<select>`）、`Column Wrapping for Multicol`（0 处 `column-count`/`column-width`）、`Media element state pseudo-classes`（0 处 `<video>`/`<audio>`）、`Responsively-sized iframes`（0 处 `<iframe>`）、`CSS :navigation-source`（MPA 专用，纸间为 Vue Router SPA）。

---

## 5. 升级路线图（Roadmap）

### 已落地（2026-08 / 2026-09）

- [x] **`@property` 整合到 `tokens.css`**：已为 `--mask-left`、`--mask-right` 声明 `<length>` 类型，支持渐变遮罩的纯 CSS 平滑数值插值；
- [x] **HTML Popover API 与现代浮层基础设施（ADR 0004）**：全站下拉选单与卡片收敛至 `AppPopover.vue` / `AppDropdown.vue`，享受原生 Top Layer 与 Light Dismiss；
- [x] **CSS Anchor Positioning 九宫格与动态滑动指示器**：在 `AppPopover`、`AppTooltip` 与 `SegmentedTabs` 落地纯 CSS 锚定与胶囊滑动动效；
- [x] **`@container anchored(fallback)` 箭头自适应反转**：`AppPopover` 与 `AppTooltip` 补齐容器查询翻转规则，视口越界时小三角纯 CSS 倒转；
- [x] **`popover="hint"` 轻量提示规范**：`AppTooltip.vue` 落地非互斥顶层 `popover="hint"`、纯 CSS `@container anchored(...)` 悬停安全桥翻转与 WCAG 1.4.13 `Escape` 退出（`interestfor` 因规范限定交互元素且 Safari 未支持，归入下方储备待演进）；
- [x] **跨页 View Transitions (`src/router/index.ts`)**：落地 `document.startViewTransition({ update, types })`，完善 `ready` / `updateCallbackDone` / `finished` Promise 异常拦截、350ms 零死锁超时守卫与 Rule 8 边界防护（早期零调用的 `useViewTransition.ts` 已于 2026-12 清理）；
- [x] **CSS Grid 复合轨道无级折叠动效**：已在 `TagFilterBar.vue` 与 `ImportPanel.vue` 落地；
- [x] **`oklch()` 色彩基线演进**：早期采用 `#hex` + `oklch()` 双层回退，2026-12 双引擎基线对齐后已清理 `tokens.css` 30 行冗余 `#hex`（仅保留 `--accent-contrast: #fff8f2`）；
- [x] **`AppProgressBar.vue` 统一 CSS 进度条架构**：全站进度条收敛为 CSS 变量 `--progress` + GPU 合成层驱动；
- [x] **`font-size-adjust` 字形度量规范确立**：确立在 `--text-caption` (11px) 微标与多语言混排中取代 `transform: scale()` 盒模型副作用的渐进增强方案；
- [x] **`CSS Gap Decorations` 双轨渐进增强**：已在详情页 `MetadataPanel.vue` 双列网格落地 `column-rule` / `row-rule` 与 `rule-visibility-items: between`，彻底消灭奇偶伪类边框修补代码；
- [x] **`@layer` 顶层级联架构深化**：在 `main.css` `@layer components` 收敛高频表单/暂存容器（`.form-label`, `.field-group`, `.form-item`, `.drop-zone`）、顶栏按钮（`.header-badge-btn`）、门禁与收录表单（`.gate-form`, `.input-wrap`, `.import-form`, `.import-field`, `.import-submit-btn`, `.upload-progress-card`）、折叠哨兵（`.fold-card`, `.shelf-sentinel`）、搜索浮层与过渡（`.search-popover`, `.fade-slide-*`）、单选卡片（`.radio-card`）、锚点小三角（`.anchored-arrow`）及暗室玻璃基座（`.reader-glass`, `.reader-hideable`）；在 `@layer utilities` 收敛 `.grid-2`、`.touch-target*`、`.scrollbar-none`/`.scrollbar-thin`、`.truncate`/`.line-clamp-*`，消除数百行重复 scoped CSS 且不干扰 Vue 组件特异性。
- [x] **双引擎过时回退清理与小 `@media` 内联收敛（2026-11）**：移除 Chromium 139+ / Safari 27.3+ 下冗余的 `@supports not (anchor-name / scrollbar-color)`、`-webkit-backdrop-filter`、`-webkit-mask-image`、`::-webkit-scrollbar` 及 `3lh` `calc()` 回退，并将单/双属性 `@media` 块统一内联为 `if()`。
- [x] **三轴多端与现代视口/无障碍基线治理（2026-11）**：全站统一视口断点为 `480 / 680 / 960` 并扩展 `@container (inline-size)` 至 `MetadataPanel` / `ChapterCard` / `DirectPassModal`；触控热区解耦为纯 `@media (pointer: coarse)` 驱动 `--target-size: 44px`；全面替换 `100vh`/`vh` 为 `100dvh`/`dvh`、补充 `scroll-padding-top` / `overscroll-behavior: contain` / `scrollbar-gutter: stable` 与 `.cluster` `flex-wrap: balance`，废除全局 `0.01ms !important` 减动效反模式，并清剿存量未定义 Token、局部 Hex、死前缀与 `transition: all`。
- [x] **双引擎基线确立与 `@function` / `if()` / `progress()` 原生收敛（2026-11）**：确立 Chromium 139+ & Safari/iOS 27.3+ 双引擎目标基线（显式排除 Firefox，写入 `AGENTS.md`）；在 `tokens.css` 落地全局 `--mix()` 自定义函数并收敛全仓近两百处 `color-mix(in oklab, ...)`，`ReaderBubbleOverlay.vue` 落地 `--reader-bubble-glow()`；在 `tokens.css` / `main.css` / `AmbientWatermark.vue` / `AppButton.vue` / `ReaderTopBar.vue` / `MetadataPanel.vue` / `BackToTop.vue` / `CacheProgress.vue` / `ReaderLoadingState.vue` / `ReaderFloatingPill.vue` 落地内联 `if()`；`AppProgressBar.vue` 剥离 JS `scaleTransform` 回退改为原生 CSS `progress()` 直驱。
- [x] **Android 基线对齐与现代 CSS/HTML 深度清理（2026-12）**：清理 `tokens.css` `oklch()` 前 30 行冗余 `#hex` 回退；剥离 `ReaderView` / `ReaderViewport` / `CoverCarousel` 过时 `@supports (animation-timeline)` 包裹，将 `AppHeader` 与 `ChapterSwitcher` 全面升格为零 JS / 零哨兵的纯 CSS `scroll(self inline)` 边缘渐隐（统一显式 `animation-duration: auto` 长属性，`ChapterSwitcher` 仅保留 `mask-clip: no-clip` `@supports` 护栏）；落地 `.field-textarea` `field-sizing: content`、`.visually-hidden` `clip-path: inset(50%)`、原生 `<search>`、`<form>` + IME 防护、`Modal` `overscroll-behavior: contain` 以及全站 24 文件 Media/Container Level 4 范围语法。
- [x] **双引擎原生 `corner-shape: scoop` 与封面同心 S 形 `shape()` / `border-shape` 落地（2026-12）**：在 `ComicCard.vue` 顶层封面舞台 `.cover-front-stage` 左上角嵌入暖纸/朱砂 `FavoriteButton`（与封面共享 3D 倾斜舞台，`.deck-leaf` 静置隐身防灰角穿帮），以 Baseline 2026 `clip-path: shape(...)` 切出与圆形按钮 100% 同心的平滑 S 形内凹槽（Chrome 147+ 渐进升级为 `border-shape` 还原 1px 描边+投影，Safari 27.3 以退让切口 `::before` 复用原生 `box-shadow: var(--shadow-2)` 实现零 `filter` 离屏开销），外卡恢复方正 `--radius-3` 圆角；在 `DirectPassModal.vue` 借阅笺与 `GuestSuccessVoucher.vue` 通行凭据落地四角 `corner-shape: scoop` 强化古籍藏书票隐喻。
- [x] **OS 文本缩放 `<meta name="text-scale" content="scale">` 与 200% 紧凑区适配（2026-12）**：在 `index.html` 注入 `<meta name="text-scale" content="scale" />` 渐进拥抱 Android / Chrome 146+ 系统字体缩放，并经 Chromium 159 实测修复 `ReaderTopBar.vue`、`ComicCard.vue` / `CacheProgress.vue` 与 `DetailActionBar.vue` 在 `390×844` / `320×844 @ 200%` 下的紧凑溢出。
- [x] **`ComicCard.vue` 移动端装裱留白 `if()` 解耦（2026-12）**：桌面端保持 `.cover-front-stage` `7% 10% 0` 书本装裱比例与 3D 叠牌展开空间；移动端（`<= 680px`）以 CSS `if(media(...))` 将封面留白收敛为 `calc((var(--space-5) + var(--space-6)) / 2)`（稳固 `24px`）、`.card-body` 调整为 `var(--space-4) var(--space-5) var(--space-5)`，单列窄屏（`<= 520px`）消除 `.card-title` `min-height` 空行。
- [x] **Chromium 148+ / Samsung 31.0+ / Safari 27.3+ 双引擎基线抬升（2026-12）**：将 `vite.config.ts` `build.target`（`['chrome148', 'edge148', 'safari27.3', 'ios27.3']`）、`LightningCssGuard.spec.ts`、扩展 `minimum_chrome_version` 与文档雷达对齐至 148+；在 `main.css` `@layer base` `body` 落地全局继承的 `text-decoration-skip-ink: all`；删除 `AppTooltip.vue` 已失效的 `detectPopoverHintSupport()` / `popover="auto"` 降级分支（保留展开期 `Escape` 兜底 Chrome 148–150 / Samsung 31.0 部分实现），并同步更新 `@container anchored` 与 `border-shape` 在 Chrome/Samsung 侧的基线状态（仅因 Safari 27.3 尚不支持保留渐进增强回退）。
- [x] **Safari/iOS Top Layer 渐进退场与移动端键盘/卡片微修（2026-12）**：针对 Safari/iOS 27.3 尚不支持 CSS `overlay` 过渡，在 `AppPopover.vue` 与 `AppTooltip.vue` 均以 `@supports (overlay: auto)` 收口离散退场与非展开态 `pointer-events: none`（安全桥走 `pointer-events: inherit`），并由 `AppDropdown.vue` 在 `!CSS.supports('overlay', 'auto')` 时先同步调用 `closeImmediately()` 退出 Top Layer（保留支持内核完整离散动效与非触摸焦点归还）；于 `index.html` 合入 `interactive-widget=resizes-content`；修复 `CacheProgress.vue` 百分比 `min-width` 在 `ChapterCard.vue` `inline-flex` 内的循环坍塌、`--btn-size` 正圆尺寸统一及 `ComicDetailView.vue` 骨架列宽对齐。

### 短期（预计 2026 Q4，等 Safari / 双引擎对齐）

- [ ] **`::details-content` 全双引擎对齐**（Safari 18.4+ 已支持，Firefox 不再纳入阻塞条件）：统一核验全站原生 `<details>` 折叠展开；
- [ ] **全量启用原生 `interestfor` 意图触发**：当 Chromium 与 WebKit 正式版稳定支持后，逐步减少 Tooltip 中的 `useTimeout` 定时器；
- [x] **响应式阶梯封面（Responsive Stepped Covers）**：全站封面全面对齐 `srcset` (`360w`, `720w`) + `sizes="(max-width: 680px) 120px, 240px"` 低估规范，实测验证并规避 `sizes="auto"` 越级拉取大图的性能陷阱。

### 中期（预计 2027，等 Safari 跟进或规范演进）

- [ ] **漫画阅读器高倍放大镜（Mouse-Follow Loupe）**：基于 CSS 鼠标跟随锚点实现画卷高倍率检字与画质细节放大器；
- [ ] **`@container style(...)` 范围语法演进**：Chrome/Android 142+（Samsung 30.0+）已支持范围语法，待 Safari / iOS 跟进范围语法后（当前 Safari 仅支持精确等值，范围语法仍 ❌），再按需将离散密度状态演进为样式查询。

### 长期（等 `text-fit` / `border-shape` 等 Chrome 独占特性在 Safari 落地）

- [ ] **`text-fit` 阅读器顶栏长标题压缩去 `@supports`**：当前已有 `if(supports(text-fit: shrink): ...)` 渐进增强，待 Safari 稳定支持后可直接无条件启用 `text-fit: shrink consistent`；
- [ ] **`border-shape` 书架封面切口去降级伪元素**：待 Safari 稳定支持 `border-shape: shape(...)` 后，移除 `ComicCard.vue` 的 `@supports not (border-shape: ...)` `::before` 阴影降级分支。

---

## 6. 参考资源（MDN & 博客专栏）

### 规范与 MDN 官方文档

- [MDN CSS 参考](https://developer.mozilla.org/en-US/docs/Web/CSS)
- [MDN corner-shape 属性](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/corner-shape)
- [MDN border-shape 属性](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/border-shape)
- [MDN shape() 函数](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/basic-shape/shape)
- [MDN polygon() 函数](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/basic-shape/polygon)
- [MDN contrast-color() 函数](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/color_value/contrast-color)
- [MDN attr() 函数](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/attr)
- [W3C CSS Values and Units Module Level 5: attr()](https://drafts.csswg.org/css-values-5/#attr-notation)
- [MDN color-mix() 函数](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/color_value/color-mix)
- [MDN row-rule 属性](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/row-rule)
- [MDN column-rule 属性](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/column-rule)
- [W3C CSS Gap Decorations Module Level 1 草案](https://drafts.csswg.org/css-gaps-1/)
- [MDN font-size-adjust 属性](https://developer.mozilla.org/en-US/docs/Web/CSS/font-size-adjust)
- [MDN HTMLImageElement: srcset 属性](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/srcset)
- [MDN HTMLImageElement: sizes 属性](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/sizes)
- [W3C CSS Text Module Level 5: text-fit 草案](https://drafts.csswg.org/css-text-5/#text-fit-property)
- [MDN Popover API](https://developer.mozilla.org/en-US/docs/Web/API/Popover_API)
- [MDN Using Interest Invokers](https://developer.mozilla.org/en-US/docs/Web/API/Popover_API/Using_interest_invokers)
- [MDN CSS Anchor Positioning](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Anchor_positioning)
- [MDN View Transition API](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API)
- [MDN Element.prototype.startViewTransition](https://developer.mozilla.org/en-US/docs/Web/API/Element/startViewTransition)
- [MDN `<meta name="text-scale">`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/text-scale)
- [MDN `@supports`（含 `at-rule()` / `named-feature()`）](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@supports)
- [CSS Wrapped 2026 交互式总览](https://chrome.dev/css-wrapped-2026/)
- [Chrome Developers: CSS Wrapped 2026](https://developer.chrome.com/blog/css-wrapped-2026)
- [W3C CSS Working Group 草案](https://www.w3.org/Style/CSS/current-work)
- [Can I Use](https://caniuse.com)
- [Baseline (web-platform-dx)](https://web.dev/baseline)

### 张鑫旭技术博客专栏清单

| 特性分类     | 特性名称 / 主题                                          | 专栏文章链接                                                                             |
| :----------- | :------------------------------------------------------- | :--------------------------------------------------------------------------------------- |
| **排版间距** | CSS Flex/Grid 间隙装饰线 `row-rule` / `column-rule` 详解 | https://www.zhangxinxu.com/wordpress/2026/08/css-flex-grid-column-row-rule/              |
| **排版字效** | CSS `font-size-adjust` 属性详解与字形度量                | https://www.zhangxinxu.com/wordpress/2025/02/css-font-size-adjust/                       |
| **排版字效** | CSS `text-fit` 容器宽度文本自动适配                      | https://www.zhangxinxu.com/wordpress/2026/08/css-text-fit/                               |
| **媒体管线** | 响应式图片 `srcset` 全新释义、`sizes` 属性与 `w` 描述符  | https://www.zhangxinxu.com/wordpress/2014/10/responsive-images-srcset-size-w-descriptor/ |
| **媒体管线** | 懒加载图片新支持 `sizes="auto"` 属性与适用边界           | https://www.zhangxinxu.com/wordpress/2026/10/loading-lazy-img-sizes-auto/                |
| **浮层交互** | CSS `interestfor` 与 Invoker Target/Source 机制          | https://www.zhangxinxu.com/wordpress/2026/03/css-interestfor-invoker-target-source/      |
| **浮层交互** | 新时代下的 tooltip 提示效果的最佳实现                    | https://www.zhangxinxu.com/wordpress/2026/09/best-tooltip-effect/                        |
| **浮层交互** | 全新的 CSS `border-shape` 属性简介                       | https://www.zhangxinxu.com/wordpress/2026/06/css-border-shape/                           |
| **浮层交互** | HTML `popover="hint"` 提示类型深度解析                   | https://www.zhangxinxu.com/wordpress/2025/07/html-popover-hint/                          |
| **浮层交互** | JS 原生 HTML `popover` 实现下拉菜单                      | https://www.zhangxinxu.com/wordpress/2024/01/js-html-popover-dropdown/                   |
| **锚点定位** | CSS Anchor Positioning API 深入浅出                      | https://www.zhangxinxu.com/wordpress/2024/06/css-anchor-positioning-api/                 |
| **锚点定位** | CSS Anchor + Container Query 容器查询                    | https://www.zhangxinxu.com/wordpress/2025/12/css-anchor-container-query/                 |
| **锚点定位** | CSS 锚点定位实现鼠标跟随效果                             | https://www.zhangxinxu.com/wordpress/2025/11/css-anchor-position-mouse-follow/           |
| **视图过渡** | `Element.prototype.startViewTransition` 与 DOM 局部更新  | https://www.zhangxinxu.com/wordpress/2026/07/sethtml-element-startviewtransition/        |
| **视图过渡** | View Transitions API 基础与 SPA 实践                     | https://www.zhangxinxu.com/wordpress/2024/08/view-transitions-api/                       |
| **现代函数** | CSS `progress()` 函数简介与应用                          | https://www.zhangxinxu.com/wordpress/2025/12/css-progress-function/                      |
| **现代函数** | CSS `if()` 行内条件函数                                  | https://www.zhangxinxu.com/wordpress/2025/07/css-if-function/                            |
| **滚动容器** | `@container scroll-state(...)` 状态感知                  | https://www.zhangxinxu.com/wordpress/2025/08/css-container-scroll-state/                 |
| **动画折叠** | `interpolate-size` 与 `calc-size()` 无级尺寸插值         | https://www.zhangxinxu.com/wordpress/2024/11/css-calc-interpolate-size/                  |
| **滚动驱动** | `scroll-timeline` 滚动驱动动画详解                       | https://www.zhangxinxu.com/wordpress/2024/08/css-scroll-timeline/                        |
| **色彩管理** | `light-dark()` 色彩函数实战                              | https://www.zhangxinxu.com/wordpress/2026/06/css-color-theme-light-dark-function/        |
| **色彩管理** | CSS `contrast-color()` 颜色函数与无障碍配色              | https://www.zhangxinxu.com/wordpress/2026/06/css-contrast-color/                         |
| **色彩管理** | CSS `color-mix()` 颜色函数与色相混融                     | https://www.zhangxinxu.com/wordpress/2024/11/css-color-mix-function/                     |
| **原生折叠** | `<details>` & `::details-content` 伪元素                 | https://www.zhangxinxu.com/wordpress/2025/11/css-details-target-content-open/            |
| **函数规则** | CSS `@function` at-rules 自定义函数                      | https://www.zhangxinxu.com/wordpress/2025/09/css-function-at-rules/                      |

### 前端侦探 / CodePen 参考

| 特性 / 技巧                 | 资源                                                                                           |
| :-------------------------- | :--------------------------------------------------------------------------------------------- |
| CSS 拟真非线性进度条        | https://mp.weixin.qq.com/s/LIDMxVSqBhT1RX41WnCKHg （前端侦探《CSS 如何模拟“真实”的进度条？》） |
| 拟真进度条交互 CodePen Demo | https://codepen.io/xboxyan/pen/emOmazz                                                         |
