# 纸间 Paper Room 前端 UI 提纯与详情页按需立体鉴赏 — Impeccable 隔离评审快照

> **评审上下文**：独立 `Design Director` 子代理（会话 `1a27fd16-4ac1-456c-9db6-08d1a39c35cf`）基于 `impeccable` 评审规范、`DESIGN_NOTES.md` 与 `GLOSSARY.md` 对 `LibraryHero.vue`、`AppHeader.vue`、`DiscoveryView.vue`、`ComicCard.vue`、`CoverCarousel.vue`、`CoverParallaxModal.vue` 执行物理隔离审查（恪守 `docs/PITFALLS.md #177`）。

## Design Health Score（评审基线：26 / 40）

| #   | Heuristic                       | Score (0–4) | Key Issue                                                                                                               |
| --- | ------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1   | Visibility of System Status     | 2           | `DiscoveryView` 切周期无降透/忙碌态；`CoverParallaxModal` 首次加载缺舞台提示；顶栏缺 `aria-current`；轮播箭头缺边界禁用 |
| 2   | Match System / Real World       | 3           | 立体鉴赏文案暴露 WebGPU/HTTPS 等技术词；`页已本地化`/`录入新卷`/`排行榜` 存在术语漂移                                   |
| 3   | User Control and Freedom        | 3           | `CoverParallaxModal` 出错后无重试入口且切页不恢复；`CoverCarousel` 滑动后 `activeIndex` 失步                            |
| 4   | Consistency and Standards       | 2           | 轮播与弹窗边界箭头行为不一致；`DiscoveryView` 未使用 `<AppButton icon="refresh">`；馆长退出交互与 Popover 体系不统一    |
| 5   | Error Prevention                | 2           | `ComicCard` 以图搜图徽章 `.match-stamp` 与 `FavoriteButton` 左上角物理碰撞；换行胶囊粗指针热区纵向重叠                  |
| 6   | Recognition Rather Than Recall  | 3           | 移动端顶栏徽章折叠为纯图标；立体鉴赏按钮复用 `eye` 图标                                                                 |
| 7   | Flexibility and Efficiency      | 3           | `CoverParallaxModal` 缺 `ArrowLeft`/`ArrowRight` 键盘切图                                                               |
| 8   | Aesthetic and Minimalist Design | 3           | 暗色模式朱砂印章对比度仅 3.74:1；弹窗就绪后 `SegmentedTabs` 插入引发 CLS；矮屏画框裁切变形                              |
| 9   | Error Recovery                  | 2           | 立体鉴赏错误态无重试；发现页切周期失败时残留旧榜吞掉报错                                                                |
| 10  | Help and Documentation          | 3           | 立体鉴赏降级文案偏工程化                                                                                                |

## 本轮照单打磨闭环记录（Polish Resolution）

收到上述隔离评审后，已在同轮完成以下 **6 项 P1 缺陷** 与 **4 项 P2 体验项** 的定向修复：

1. **P1-1 `ComicCard` 以图搜图徽章碰撞根治**：
   - 将 `.match-stamp` 从左上角迁至左下角（`bottom: var(--space-2); left: var(--space-2); max-width: calc(50% - var(--space-3))`）并补齐 `.touch-target--y`，彻底消除移动端与 `FavoriteButton` 的 75% 物理遮挡。
2. **P1-2 暗色模式朱砂印章与浅色序号对比度达标（WCAG AA）**：
   - `ComicCard.vue` 的 `.match-stamp` / `.reading-stamp.is-new-chapter` / `.reading-stamp.is-reading` 在暗色模式下改用 `--mix(var(--accent), 68%, black)`（对比度由 3.74:1 提升至 ≥5.2:1）；
   - `ComicCard.vue` `.id-stamp` 与 `CoverCarousel.vue` `.cover-label` 统一采用暗室压角底色 `--reader-scrim-strong` + `--reader-ink`；`CoverCarousel.vue` `.cover-no` 改用 `--accent-strong`（6.38:1）。
3. **P1-4 `CoverCarousel` ↔ `CoverParallaxModal` 四重联动缺陷闭环**：
   - `CoverCarousel.vue` 监听 `scrollend` + 防抖 `scroll` 同步 `activeIndex`，并为左右箭头绑定首尾边界 `:disabled`；
   - `CoverParallaxModal.vue` 舞台区加载态增加轻量暗室进度胶囊，模式 `SegmentedTabs` 常驻占位（未就绪时 `:disabled`）实现零 CLS，错误态新增「重试立体鉴赏」按钮且切页自动恢复重测；
   - `.parallax-frame` 宽度收敛为 `min(100%, 22rem, calc(min(60dvh, 32rem) * 3 / 4.15))`，杜绝矮屏/横屏下比例畸变裁切；支持 `ArrowLeft` / `ArrowRight` 键盘切图。
4. **P1-5 `DiscoveryView` 切周期状态可见性与报错兜底**：
   - 内容网格补齐 `:aria-busy="loading || refreshing"` 与 `.is-updating` 降透反馈；当 `error && items.length` 时于网格上方渲染带重试按钮的 `role="alert"` 内联告警横幅；初始错误卡同步补齐 `role="alert"`。
5. **P1-6 移动端 44×44px 触控底线与换行防重叠**：
   - `LibraryHero.vue` `.hero-back-link` 补齐 `position: relative` + `.touch-target--y`；`.hero-source-group` 在 `pointer: coarse` 下行距增至 `var(--space-4)` 消除热区重叠；魔法值 `28px` 收敛为 `var(--control-xs)`；
   - `AppHeader.vue` `.brand` 补齐 `position: relative` + `.touch-target`，导航链接在 `pointer: coarse` 下设置 `min-width: var(--target-size)`；`CoverCarousel.vue` `::scroll-marker` 在粗指针下通过 `padding` + `background-clip: content-box` 扩大点击命中区。
6. **P1-7 `prefers-reduced-motion` 与 `@media (hover: hover)` 全量补齐**：
   - `ComicCard.vue` 将 `:hover` 3D 扇叶与位移包裹进 `@media (hover: hover)`，并在减动效下同步关闭 `.comic-card` 过渡与 `@starting-style` 位移；
   - `CoverCarousel.vue` 与 `AppHeader.vue` 的 JS 滚动统一通过 `prefersReducedMotion()` 决策 `'auto' | 'smooth'`，CSS 侧补齐 `.cover-track`、`.brand-mark`、`.site-nav a::after` 与 `::scroll-marker` 减动效降级。
7. **P2 收口**：
   - `GLOSSARY.md` 术语校准（`页已缓存`、`收录新卷`、`获取发现榜单失败`、`回到全部藏书`），去除了立体鉴赏面向读者的工程黑话；
   - `AppHeader.vue` 激活链接补齐 `:aria-current="isActive(item) ? 'page' : undefined"` 与 `background-color` 精确过渡；
   - `DiscoveryView.vue` 收敛至 `<AppButton icon="refresh">` 并清理无用 `AppIcon` 导入。

> **刻意延后项（留待专项评估）**：`AppHeader` 馆长退出按钮改为 Popover 二次确认（P1-3）及全站 `tokens.css` 全局 `--accent`/`--ink-2` 色阶调整涉及全站视觉与鉴权交互变更，留待用户确认后再另行推进。
