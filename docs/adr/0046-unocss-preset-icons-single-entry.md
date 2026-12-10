# ADR 0046 — UnoCSS `presetIcons` 单入口图标架构（Phosphor 单源注册表）

- **日期**：2026-12-10
- **状态**：Accepted
- **取代**：[ADR 0021](0021-css-governance-modern-properties-and-tokens.md) 中“关闭 `presetIcons`”的旧禁令（其余 CSS 治理与 UnoCSS S1-fluid 契约不变）

## 决策

全站图标由手写 `src/components/icons/Icon*.vue` + `BaseIcon.vue` 切换为 UnoCSS `presetIcons` + `@iconify-json/ph`（Phosphor，MIT，纯构建期 `devDependencies`），但**继续严格收口于 `<AppIcon>` 与 `<AppButton icon>` 单入口**，不在业务 `.vue` `<template>` 中直接散写裸 `i-*` 原子类。

核心契约：

1. **零 Vue 依赖单源注册表**：`src/components/icons/index.ts` 定义唯一的 `ICON_REGISTRY`（`IconName -> i-ph-*` 短横线类名，契合 `uno.config.ts` 的 `separators: [':']`），同时驱动 `uno.config.ts` 的 `safelist` 与 `AppIcon.vue` 的运行时解析（经 `typeof` 与 `Object.hasOwn` 防非字符串及原型键穿透，数值与小数像素字符串均自动补 `px` 防 CSS IACVT），0 自定义 SVG。
2. **Phosphor 水墨双阶选型**：实体/器物类图标采用 `duotone`（CSS `mask` + `currentColor` 呈现 100% 浓墨轮廓 + 20% 淡墨水洗衬底，自动适配暖纸、朱砂与暗室阅读器），实心喜欢态采用 `i-ph-heart-fill`；纯开放几何/方向符号（`close`、`check`、`plus`、`minus`、`menu`、`refresh`、箭头、折角）以及在 12–14px 淡墨或空实对比下易受灰底衬干扰的 `info`、`logout`、`heart` 采用同套 `regular`。
3. **移除 `strokeWidth`、层叠尺寸与高对比度契约**：移除 `<AppIcon>` 的 `strokeWidth` prop（CSS mask 烘焙静态 SVG，不支持逐实例改线宽）；`presetIcons` 规则落入 `@layer components` 并经 `processor` 移除重复的 `width`/`height` 及多余的 `color: inherit`（避免后加载的 `.i-ph-*` 覆写 `main.css` `@layer components` 中的 `.fold-badge-icon` / `.sentinel-icon` 等共享图标着色），由 `AppIcon.vue` 在 `@layer components` 通过 `--_icon-size` 统一托管尺寸（确保外部 `<style scoped>` 与 `@layer utilities` 可按层序覆写且不受遗留 `font-size` 误影响）；高对比度防隐身规则置于 `@layer components` 外的 `@media (forced-colors: active) { .app-icon.app-icon { forced-color-adjust: preserve-parent-color; color: inherit; } }`（无 `!important` 提权压过父组件单类 scoped 着色），在防遮罩背景被改写为 `Canvas` 的同时精确继承父元素的系统强制色（`ButtonText` / `GrayText` / `LinkText` / `CanvasText`）。
4. **双门禁守卫**：`uno.config.ts` `blocklist` 以谓词函数在引擎层直接阻断所有未登记、异构图标集或带变体/模式的 `i-*`（仅放行 `ICON_SAFELIST`）；`src/__tests__/UnoGovernance.spec.ts` 同步守卫两条红线——① 禁止业务 `.vue` `<template>` 直接出现任何裸 `i-*`（含已登记名）；② 校验 `ICON_REGISTRY` 全量图标均归属 `i-ph-*` 且经 `presetIcons` 真实生成非空 CSS 遮罩（不含 `width`/`height`/`color` 声明，防拼写错误静默空白与层叠着色覆写）。

## Considered Options

- **维持手写 `Icon*.vue` + `BaseIcon.vue`（ADR 0021 原状）**：零新依赖且保留逐实例 `:stroke-width`，但手写组件已随功能演进从 23 个涨至 39 个；每个图标在长列表（如 240 张书架卡片的 `FavoriteButton`）产生 3 层 Vue 组件实例与重复 `<svg><path>` DOM，且无法 Vapor 化（见 [ADR 0023](0023-vue-3-6-vapor-mode-local-probe-and-progressive-enhancement.md)）。
- **启用 `presetIcons` 并允许业务模板直写 `i-*`**：会破坏 [ADR 0016](0016-unified-action-and-polymorphic-button-architecture.md) 的 `<AppButton icon>`（90 处调用）与动态图标传参，且极易在模板中混入多套图标集或用 `text-*` 破坏尺寸阶梯，增加防 Slop 治理成本。
- **改选 `@iconify-json/tabler` / `@iconify-json/lucide`**：Tabler 线条偏管理后台、视觉过于朴素；Lucide 原生缺少实心变体（需为 `heart-filled` 等维护自定义补丁）且偏通用后台模板感。

## Consequences

- **维护与运行时收益**：删除 41 个手写图标组件与类型文件，后续新增图标只需在 `src/components/icons/index.ts` 增加一行映射；图标 DOM 压平为单个 `<span class="app-icon app-icon--<name> i-ph-*" aria-hidden="true">`，保留 `.app-icon--<name>` 测试钩子；约 ~2 KB gzip 负载从首屏 JS 迁至首屏 CSS（总传输体积基本持平，Docker 最终运行镜像零增量，0 运行时 CDN 请求）。
- **代价与边界**：放弃逐实例 `stroke-width` 微调（全站统一 Phosphor 标准笔触）；生产 CSP 依赖既有 `img-src 'self' blob: data:` 放行 `data:image/svg+xml`（已在 `backend/tests/test_auth_proxy_and_limits.py` 显式加锁防回退）；纯原生构建的浏览器扩展 `extension/` 不走 Vite/UnoCSS，不在本架构范围内。
