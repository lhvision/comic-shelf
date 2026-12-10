# Impeccable 独立设计评审快照：书架卡片「喜欢」内凹槽与古籍票笺 `corner-shape: scoop`

- **评审时间**：2026-12-10
- **评审模式**：A 轨独立 Design Director 子代理静态与几何审计（无运行浏览器截图，降级标注 `DEGRADED: single-context`）+ B 轨 `vp check --deny-warnings` / `vpr type-check` / `vpr detect:perf` / 精准单测
- **评审目标文件**：
  - `src/components/ComicCard.vue`
  - `src/components/FavoriteButton.vue`
  - `src/components/detail/DirectPassModal.vue`
  - `src/components/curator/guest/GuestSuccessVoucher.vue`
  - `src/components/library/ComicGrid.vue`（参照栅格与归档抽屉上下文）
- **目标浏览器基线**：Chromium 139+（桌面及 Android / Samsung Internet 30+）与 Safari / iOS / iPadOS 27.3+（显式不考虑 Firefox）

---

## 一、初审评分汇总（修复前：26 / 40）

| #   | 启发式原则             | 初审得分 | 核心扣分项                                                                                                    |
| :-- | :--------------------- | :------: | :------------------------------------------------------------------------------------------------------------ |
| 1   | 系统状态可见性         |  2 / 4   | 暗色已喜欢态悬停对比度跌至 `2.31:1`（P1-1）；焦点归属模糊与窄卡焦点环碰撞（P1-4）；缺少 `aria-busy`（P2-2）   |
| 2   | 系统与真实世界匹配     |  3 / 4   | 借阅笺残留英文眉标 `SINGLE-BOOK SANDBOX`（P1-5）；只读红心与可交互按钮能指雷同（P2-2）                        |
| 3   | 用户控制与自由         |  3 / 4   | 触屏 44×44px 方形热区侵入 `.card-link` `11.3–13.9px`，点按喜欢误触发详情预取（P1-3）                          |
| 4   | 一致性与标准           |  2 / 4   | 独立按钮缺少作品名 `aria-label`（P1-4）；暗色悬停误用 `--accent-strong`（P1-1）；子组件内部类名耦合（P2-1）   |
| 5   | 防错设计               |  2 / 4   | 触屏热区跨界误触（P1-3）；窄屏票笺操作行溢出刺穿内凹角（P1-5）                                                |
| 6   | 识别而非回忆           |  3 / 4   | 屏幕阅读器按钮列表缺作品名上下文（P1-4）；访客只读态无视觉区分（P2-2）                                        |
| 7   | 灵活性与使用效率       |  3 / 4   | 聚焦喜欢按钮时误触 `loadDeck()` 与详情预取（P1-3、P1-4）                                                      |
| 8   | 美学与极简设计         |  2 / 4   | `254–281px` 主流桌面/归档卡 3D Hover 削切 `.cover-front` 左上角 `0.6–4.0px`（P1-2）；窄屏票笺冲破边框（P1-5） |
| 9   | 帮助识别与从错误中恢复 |  3 / 4   | 窄屏溢出无保护（P1-5）；缺 `aria-busy`（P2-2）                                                                |
| 10  | 帮助与文档             |  3 / 4   | 票笺亮色朱砂小字对比 `4.01:1` 偏弱（P2-3）                                                                    |

---

## 二、分级缺陷与闭环处置记录

### P0（阻断）

- 无。

### P1（必须修复 — 5/5 全部闭环修复）

1. **[P1-1] 已修复 — 暗色模式 `FavoriteButton` 已喜欢态悬停对比度崩溃至 `2.31:1`**
   - **位置**：`src/components/FavoriteButton.vue`
   - **处置**：将 `[aria-pressed='true']:hover` 底色从暗色提亮令牌 `--accent-strong` 改为 `--mix(var(--stamp-accent-bg), 82%, black)`，亮色对比度 `7.66:1`、暗色 `10.15:1`，双模均呈实印按压加重质感。
2. **[P1-2] 已修复 — 主流桌面与卷末归档区 3D Hover 削切 `.cover-front` 左上角**
   - **位置**：`src/components/ComicCard.vue`
   - **处置**：容器查询阈值上调至 `@container (width <= 285px)`（覆盖 `1200p–1920p` 4/5 列与归档抽屉），收缩至 `--_fav-size: 1.625rem` / `--_fav-cutout: 2.25rem`（宽卡 `1.875rem` / `2.625rem`）；`.cover-front` 顶部微调至 `inset: 10% 10% 0`（卡片总高不变）并将 Hover 侧倾镜像为 `rotateY(-4deg)` 避让左上凹槽，3D 投影实算 `240px–320px+` 全宽段净余量 `+1.1px ~ +7.5px`，零削角。
3. **[P1-3] 已修复 — 触屏 `.touch-target` 44×44px 方形热区侵入 `.card-link` 并误触发详情预取**
   - **位置**：`src/components/ComicCard.vue`
   - **处置**：在 `@media (pointer: coarse)` 下将 `.comic-card > .card-favorite::before` 覆写为圆形并向左上网格空隙偏移（宽卡 `-10px`，`<=285px` 窄卡 `-13px`），100% 包裹按钮且 `0px` 侵入 `.card-link`；在 `onPointerEnter` / `onPointerDown` / `onFocusIn` 增加 `isFavoriteEvent()` 守卫，点击或聚焦喜欢钮不再误触 `loadDeck()` 与 `api.detail()`，已补单测回归。
4. **[P1-4] 已修复 — 焦点环碰撞、`:has(:focus-visible)` 语义过宽与无障碍按钮缺作品名**
   - **位置**：`src/components/ComicCard.vue`、`src/components/FavoriteButton.vue`
   - **处置**：双侧 `--_focus-offset` 缩至 `1px`，保证焦点环净余量 `+1.6px ~ +2.8px`；`FavoriteButton` 新增 `comicTitle` prop，输出 `标记喜欢《作品名》` / `取消喜欢《作品名》` / `已标记喜欢《作品名》` 并清理冗余 `.visually-hidden`；整卡上浮与 3D 叠牌触发选择器收窄为 `.comic-card:has(.card-link:focus-visible)`，聚焦喜欢按钮时焦点归属清晰无歧义。
5. **[P1-5] 已修复 — 借阅笺与通行凭据窄屏内容冲破 `corner-shape: scoop` 边框 + 英文眉标残留**
   - **位置**：`src/components/detail/DirectPassModal.vue`、`src/components/curator/guest/GuestSuccessVoucher.vue`
   - **处置**：`DirectPassModal` 题眉行补 `flex-wrap gap-2` 并用中文「单本沙箱」替代英文 `SINGLE-BOOK SANDBOX`，链接输入行补 `max-xs:flex-col` + `<input class="min-w-0 w-full">` + `btn-copy max-xs:w-full`；`GuestSuccessVoucher` 底部双按钮行补 `max-xs:flex-col max-xs:items-stretch`。

### P2（体验建议 — 均已落地或显式记录取舍）

1. **[P2-1] 已采纳**：`ComicCard.vue` 切角选择器解耦为 `.comic-card:has(> .card-favorite) .card-link`，并将 `FavoriteButton.vue` 基础样式收入 `@layer components` 建立显式级联契约。
2. **[P2-2] 已采纳**：未喜欢态按钮背景提亮至 `var(--paper-1)` 增强与 `--paper-0` 区分；只读 `.favorite-badge` 改为无投影印泥淡底描边印章（`var(--accent-soft)` + `var(--accent-strong)`）清晰区隔非交互态；补齐 `:aria-busy="busy || undefined"` 并删除无效 `svg` `fill` 与 `box-shadow` 死过渡。
3. **[P2-3] 部分采纳 + 刻意保留**：两张票笺朱砂小字均升级为 `text-accent-strong`（亮色 `6.38:1` / 暗色 `7.03:1` WCAG AA），`DirectPassModal` 副标升为 `text-ink-1` 且内边距统一为 `p-fluid-5`；按用户本轮确认决策与 `DESIGN_NOTES.md` §3.1 规范，刻意保留 `DirectPassModal` 借阅笺的 `border-dashed` 虚线装订外框隐喻，仅待实机目测有锯齿时再考虑内移。

---

## 三、人工目视反馈后的二次迭代记录（同日追加）

- **用户实机反馈**：外卡 `.card-link` 左上角 `corner-shape: scoop` 破坏书架网格方正秩序、观感突兀，希望将「喜欢」按钮直接嵌入**顶层封面 `.cover-front` 左上角**，同时确认 `GuestCard` 管理列表维持常规圆角以保持与高光票笺的层级区隔。
- **二次迭代方案**：
  - 外卡 `.card-link` 恢复标准 `--radius-3` 圆角，保留既有 3D 叠牌与 Hover 侧倾（`rotateY(4deg)`）；
  - 新增 `.cover-front-stage` 包裹 `.cover-front` 与 `.cover-favorite`（共享 3D 倾斜舞台，`.deck-leaf` 静置态设 `opacity: 0` 杜绝灰角透过凹槽缝穿帮）；
  - 顶层封面 `.cover-front` 左上角落地 **Baseline 2026 `clip-path: shape(...)`** 同心 S 形平滑内凹切口（两端 `--radius-2` 外圆角肩部 + 中间与圆形按钮严格同心的均匀 `4px` / `var(--space-1)` 呼吸缝），并在 Chrome 147+ 经 `@supports (border-shape: shape(from 0px 0px, close))` 渐进升级为原生 `border-shape` 让 1px 描边与 `box-shadow` 沿 S 形曲线无缝贴合（Safari 27.3 以退让左上切口的 `::before` 复用原生 `box-shadow: var(--shadow-2)`，彻底消除 `filter: drop-shadow` 离屏 GPU 开销，同时 `.cover-front` 增补不透明底色 `background: var(--paper-2)` 防止封面懒加载解码期间透出 `::before` 内截断边）；
  - 完整保留首轮评审全部安全护栏（暗色高对比度实印悬停、圆形外偏 44×44px 触控热区 0px 侵入封面、`.reading-stamp` 宽度动态避让、`comicTitle` 无障碍名称与 `:aria-busy`）；二次复查进一步将 `onPointerEnter` 收束为仅响应 `mouse`（根治真实触屏下非冒泡 `pointerenter(touch)` 抢先绕过 `onPointerDown` `isFavoriteEvent` 守卫误发详情预取的缺陷并补全单测），并精简 `FavoriteButton.vue` 中与 `BaseIcon` / `IconHeartFilled` 重复的 25 行冗余 SVG 与只读态过渡样式。
  - **代码审查收尾加固**：降级侧 `.cover-front` 改为 `border-width: 0`（Chrome 147+ `@supports (border-shape)` 恢复 `1px`）消除 Safari 27.3 四周 1px `--paper-2` 边缝；粗指针热区偏移改用 `min(-1px, var(--_notch-edge) - var(--target-size) - 1px)` 自动推导并删除重复窄卡媒体查询；语义化切口几何变量名（`--_fav-half` / `--_notch-edge` / `--_notch-arc-r` / `--_notch-extent`）；`FavoriteButton.vue` 移除与 `AGENTS.md` §5 冲突的冗余 `@layer components` 包裹、将 `:aria-label` 收敛为带 `.trim()` 的 `computed`，并联动 `useOfflineSync.recordOfflineAction` 返回 `boolean` 在 IndexedDB 离线写入失败时准确回滚状态（按历史交互经验保留 `<FavoriteButton>` 在 `.card-link` 内的既有 DOM 位置以保障点击隔离与 Tooltip 稳定性）。
