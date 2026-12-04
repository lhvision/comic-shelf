# 纸间 Paper Room 首页书架首屏与筛选工具栏精修 — Impeccable 隔离评审快照

> **评审上下文**：独立 `Design Director` 子代理（会话 `cd0831e8-9ab3-4e54-b99d-67e0b244174a`）基于 `impeccable` 评审规范（`critique.md` + `critique-rubric.md`）、`DESIGN_NOTES.md`、`GLOSSARY.md` 与 `tokens.css`，对首页报头与筛选工具栏重构执行物理隔离审查；经用户对照线上版（`image2.png` / `image3.png`）终审拍板，最终方案收敛为**完整恢复线上版典藏大宋体 Hero、原版 `.shelf-head` 搜索排序栏、原尺寸 `TagFilterBar` 胶囊与顶栏 `01..04 / 精选` 编号角标**，同时保留全部无视觉侵入的无障碍、触控防误触、减动效与术语校准修复，并经真浏览器 `1280×800` 实机视觉复核。

## Design Health Score（独立评审基线：28 / 40）

| #   | Heuristic                       | Score (0–4) | Key Issue                                                                                                                   |
| --- | ------------------------------- | ----------: | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | Visibility of System Status     |           3 | `TagFilterBar` `.filter-note` 缺少 `role="status"`/`aria-live="polite"`；排序框聚焦/展开朱砂边框被 `:deep()` 覆盖失效       |
| 2   | Match System / Real World       |           3 | `LibraryView` 存在术语漂移（「快捷命令」应为「快捷指令」、「本地完整度」应为「缓存完整度」）                                |
| 3   | User Control and Freedom        |           3 | `.copy-link-btn`/`.clear-btn`/`.overflow-clear-btn` 仅 15–18px 高，移动端退出筛选易误触                                     |
| 4   | Consistency and Standards       |           2 | 初版单行报头主 CTA 暗色对比度击穿 AA 且移动端热区缩至 36px；Landmark 重复命名；4 处 `:hover` 未收束 `@media (hover: hover)` |
| 5   | Error Prevention                |           2 | 粗指针下 `TagFilterBar` 多行 44px 热区垂直重叠 4–7px；`.search-field` 上下存在 ~10px 点击死区；相机按钮热区逼近原生清空按钮 |
| 6   | Recognition Rather Than Recall  |           3 | `ThemeSelect` 内联「排序」前缀标为 `aria-hidden="true"` 且 `label` 未写入无障碍名，读屏器无法识别排序控件                   |
| 7   | Flexibility and Efficiency      |           3 | 初版窄桌面 `961px–1080px` 单行报头导致搜索框与联想浮层受挤压                                                                |
| 8   | Aesthetic and Minimalist Design |           3 | 移动端初版 `<h1>` 小于 `<h2>`；`TagFilterBar` 窄屏折行出现孤立竖线分隔符                                                    |
| 9   | Error Recovery                  |           3 | `.camera-btn.is-muted`（`opacity: 0.55`）断连态图标辨识度偏弱                                                               |
| 10  | Help and Documentation          |           3 | 窄屏/窄桌面下搜索浮层可用宽度受限                                                                                           |

## 本轮终审收敛与修复闭环记录（Polish Resolution）

结合上述隔离评审与用户对线上版视觉气质的最终裁定，本轮实际落地的改动与刻意取舍如下：

1. **P1-1 首屏回归线上典藏大宋体版式与触控热区闭环**：
   - `LibraryHero.vue` 恢复线上版两行大宋体典藏首屏（「读过的，都收进纸间。」/ 单源「禁漫藏卷，入册安放。」）、三列朱砂 `tabular-nums` 藏书票统计（术语统一为 `页已存档` / `收录新卷：`）与原尺寸直达来源胶囊，彻底规避单行报头双标题打架与主 CTA 暗色对比度击穿；
   - 来源胶囊保留原轻巧内边距（`padding: var(--space-1) var(--space-2-5)`），通过 `.touch-target--y` 与 `@media (pointer: coarse) { row-gap: var(--space-4) }` 保证触屏 44px 热区不重叠；
   - 移动端校准 `<h1>`（`--text-xl`）> `<h2>全部藏书</h2>`（`--text-lg`），消除实机核验发现的移动端字阶倒挂。
2. **P1-3 `TagFilterBar` 粗指针热区防重叠、双「全部」消歧与内联操作热区补齐**：
   - 保持线上版纤细胶囊尺寸，将标签重置胶囊文案改为「全部标签」以与阅读状态分段器的「全部」清晰区分；
   - 在 `@media (pointer: coarse)` 下将 `.filter-cluster`、`.overflow-cluster` 与 `.filter-note` 的 `row-gap`（及 `.filter-note` 顶距）提至 `var(--space-4)`；为 `.overflow-clear-btn`、`.copy-link-btn`、`.clear-btn` 挂载 `position: relative` 与 `.touch-target--y`；窄屏（`<=680px`）隐藏 `.filter-divider` 防折行孤立竖线。
3. **P1-4 Landmark 去重与 ARIA 实时播报**：
   - `LibraryHero.vue` 根容器改为 `<header>` 消除与下方 `<section class="shelf">` 的重复命名 `region` 地标，统计块升级规范 `<dl>/<dt>/<dd>`（`<dt>` 在前、`<dd>` 通过 `order: -1` 保持视觉在前）；
   - `TagFilterBar.vue` `.filter-cluster` 补齐 `role="group"`，并挂载常驻 `.visually-hidden` `role="status" aria-live="polite"` 播报节点（与可视摘要按钮隔离，保障首次筛选即可稳定播报）。
4. **顶栏编号角标与安全/卫生项收口**：
   - `AppHeader.vue` 恢复 `01..04` 来源编号与 `精选 发现` 复古角标（`.nav-index` 标记 `aria-hidden="true"` 保持无障碍名洁净），同时保留馆长退出防误触 `AppPopover`、`aria-current="page"` 与 `prefersReducedMotion()`；
   - 全部新增/改动区域的 `:hover` 规则收束至 `@media (hover: hover)`；清理 `LibraryView.vue` 的 `z-index: 1` → `var(--z-base)`、`TagFilterBar.vue` 的 `padding-block: 2px` → `var(--space-0-5)`，并全站将服务端画页落盘状态统一为「存档 / 已存档 / 存档完整度 / 移出书库」（保留「缓存」专指浏览器离线缓存），同步校准 `aria-label` 中的「快捷指令」术语。

> **刻意保留项（人类终审拍板）**：
>
> - `LibraryView.vue` `.shelf-head`（原版三列搜索栏、圆形以图搜图按钮与外置「排序」下拉框）、`ThemeSelect.vue` / `AppDropdown.vue` 及 `TagFilterBar.vue` 原尺寸胶囊按用户明确审美偏好保持线上原貌（`ThemeSelect` 聚焦态与无障碍名保持原组件基线，未额外穿透修改）；
> - `TagFilterBar.vue` `.more-tags` 的 `:pressed="isOverflowActive"` 保留以兼容既有单测断言；
> - 全局 `tokens.css` 的 `--ink-2` / `--line-strong` 色阶调整留待全站专项评估。
