# 纸间 Paper Room 阅读器画页清晰度增强（ADR 0042 Phase 1）— Impeccable 隔离评审快照

> **评审上下文**：独立 `ui-reviewer` 隔离评审代理（Design Director 视角）依据 `docs/agents/ui.md`、`DESIGN_NOTES.md`、`GLOSSARY.md`、`src/styles/tokens.css` 与 `impeccable` 评审准则（`critique.md` + `critique-rubric.md`），对 Phase 1 结构性 UI 变更（`src/components/reader/ReaderZoomBar.vue`、`src/components/reader/ReaderSettingsPanel.vue`、`src/components/reader/ReaderViewport.vue`、`src/views/ReaderView.vue`）执行双轨审查（A 轨独立设计评审 + B 轨确定性 Slop 规则扫描），识别 4 项实质性 P1 缺陷与 1 项 P2 体验瑕疵并由 `@reader-ui` 全量闭环修复复核通过。

Method: dual-track isolated review (Design Director: `ui-reviewer` · Deterministic scan: `impeccable detect --json` + `vp run detect:slop`)

## Design Health Score（独立评审初版基线：28 / 40 · Good）

| #         | Heuristic                       | Score (0–4) | Key Issue（初版检出，P1/P2 已在同轮 Polish 闭环）                                                                                                                   |
| --------- | ------------------------------- | ----------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | Visibility of System Status     |           3 | `ReaderZoomBar` 低清角标 `title` 在已开启清晰度时仍提示「可开启…」；放大态下 `ReaderHud` 仍短暂或常驻可见                                                           |
| 2         | Match System / Real World       |           3 | 全链路遵循 `GLOSSARY.md` 规范术语「画页清晰度增强」「画页放大」；`.clarity-scope-badge` 曾对中文短语误用 `--font-mono`                                              |
| 3         | User Control and Freedom        |           3 | 「还原视图」与 `关 / 柔和 / 清晰` 即切即退路径明确，但放大态底部与 `ReaderHud` 发生空间争夺                                                                         |
| 4         | Consistency and Standards       |           2 | 亮白漫画纸底上 `--reader-scrim-strong` + `--reader-muted` 对比度跌至 2.53:1（击穿 AA）；`--accent` 随系统明暗漂移；设置面板 `:hover` 未收束 `@media (hover: hover)` |
| 5         | Error Prevention                |           3 | 默认 `'off'` 且明确隔离排版全局继承，但粗指针下「关」按钮宽仅 ~30px（间距 2px）易误触相邻档位                                                                       |
| 6         | Recognition Rather Than Recall  |           3 | 工具栏与设置面板双向联动清晰；窄屏隐藏「清晰度」文字后仅保留眼睛图标与三档胶囊（属紧凑空间下的合理权衡）                                                            |
| 7         | Flexibility and Efficiency      |           3 | 放大视口内零跳转直切三档，支持 `Esc`/双击还原；Phase 1 保持工具栏克制未新增独立快捷键                                                                               |
| 8         | Aesthetic and Minimalist Design |           2 | `left: 50%` 绝对定位触发 `50vw` 收缩致平板端提前折行；`ReaderHud` 与 `ReaderZoomBar` 同时显露造成双层 `.reader-glass` 叠压                                          |
| 9         | Error Recovery                  |           3 | `ZoomClarityCanvas` 非破坏性覆层异常瞬时露回原生 `<img>`，切回「关」零延迟恢复                                                                                      |
| 10        | Help and Documentation          |           3 | 设置面板三态动态说明与 `w <= 900px` 低清轻提示清晰克制；移动端无法触发 `:title` 悬停详注                                                                            |
| **Total** |                                 | **28 / 40** | **Good（4 项 P1 闭环后达到交付标准）**                                                                                                                              |

## Design Specificity Verdict

- **LLM 设计特异性评估**：符合纸间 **Product / Reading Room（阅览室暗室）** 气质——零紫色渐变、零装饰性眉标、图标统一收敛至 `AppIcon`（`IconRefresh` / `IconEye` / `IconInfo`）、默认关闭且在设置面板内严格归属「本作偏好」并显式标注不脱离全局排版，视觉服务于漫画画面本身，而非套用泛化滤镜工具条模板。
- **确定性扫描（Assessment B）**：
  - `impeccable detect --json` 扫描 `src/components/reader/ReaderZoomBar.vue`、`src/components/reader/ReaderSettingsPanel.vue`、`src/components/reader/ReaderViewport.vue`、`src/views/ReaderView.vue` 返回 `[]`（Exit 0，0 条显性 Slop）。
  - `vp run detect:slop` 对 `ReaderZoomBar.vue` 与 `ReaderSettingsPanel.vue` 返回 Exit 0（项目包装脚本按降级路径平滑退出，已由直调 Impeccable 引擎补齐实扫）。

## Cognitive Load Assessment

- **决策点选项数**：清晰度预设严格控制在 3 档（`关 / 柔和 / 清晰` ≤ 4 项工作记忆红线），与「还原视图」通过细竖线物理分群；低清提示（`低清原图 720px`）仅在 `w <= 900px` 时渐进显现，常态高清作品零噪音。
- **初版认知负荷失分项（2 项，已消除）**：放大态底部与 `ReaderHud` 双浮条竞争注意力（Single focus 受损）；亮白画页下低对比度按钮降低可扫视性（Visual hierarchy 受损）。

## What's Working

1. **双入口同源与作用域诚实表达**：`ReaderZoomBar` 与 `ReaderSettingsPanel` 共享 `useZoomClarity` 单例状态；设置面板在「本作偏好」中独立呈现「画页清晰度增强」并显式申明不破坏全局排版继承，在「全局默认」标签下干净隐藏。
2. **零常态负担的按需覆层边界**：`ReaderViewport` 经 `defineAsyncComponent` 懒加载 `ZoomClarityCanvas`，仅在 `zoomedPage === page && clarityLevel !== 'off'` 挂载，且 `z-index: 1` 严守位于 `ReaderBubbleOverlay`（`z-index: 10`）之下、`pointer-events: none` 不抢手势。
3. **视图脚本克制**：`ReaderView.vue` `<script setup>` 严守 228 行（远低于 250 行硬上限，无 `// prettier-ignore`）。

## Priority Issues（初版检出与本轮 Polish 闭环记录）

1. **[P1-1 · 已修复] 亮白漫画画页背景下的 WCAG AA 对比度击穿与暗室强调色漂移**
   - **位置**：`src/components/reader/ReaderZoomBar.vue`（`.reader-zoom-bar` / `.zoom-clarity-label` / `.zoom-clarity-btn` / `.zoom-low-res-badge`）
   - **问题**：`--reader-scrim-strong`（72% 黑）叠在常见纯白漫画页（`#fff`）上等效底色抬升至 `#474747`，导致未激活按钮与标签使用 `--reader-muted` 时对比度仅 **2.53:1 / 2.80:1**，低清警告徽章仅 **3.59:1**（均低于 AA 4.5:1）；同时 `:focus-visible` 与激活态边框使用随系统主题漂移的 `--accent` 而非暗室恒定色 `--reader-accent`。
   - **修复核验**：底色改为 `--mix(var(--reader-bg), 90%)`，未激活文字提亮至 `--mix(var(--reader-ink), 78%)`，焦点框与激活态切换至 `var(--reader-accent)`。纯白漫画纸底测算对比度：未激活按钮 **7.41:1**、低清角标 **5.64:1**、激活态文字 **7.58:1** / 边框 **5.56:1**，亮暗系统主题完全恒定。
2. **[P1-2 · 已修复] 放大态下 `ReaderHud` 与 `ReaderZoomBar` 底部碰撞及双层磨砂叠压**
   - **位置**：`src/views/ReaderView.vue`（`<ReaderHud :hidden=...>`）
   - **问题**：`ReaderChapterBanners` 与 `ReaderFloatingPill` 均在 `isZoomed` 时退场，但 `ReaderHud` 遗漏 `isZoomed` 条件；进入放大后的 2.6s 延时隐藏窗口、桌面 `mousemove` 或开启自动切换期间，`ReaderHud` 与 `ReaderZoomBar` 在移动端（`≤ 680px`）底部直接重叠并触发 `.reader-glass` 双层叠压（违背 `DESIGN_NOTES.md §1.2`）。
   - **修复核验**：改为 `:hidden="isZoomed || (!chromeVisible && !isAutoTurnActive)"`，同步触发 `ReaderHud` 的 `data-hidden` 退场与 `inert` 隔离。
3. **[P1-3 · 已修复] `left: 50%` 触发 `50vw` 过早折行、粗指针横向热区不足与 `if()` 减动效拆分**
   - **位置**：`src/components/reader/ReaderZoomBar.vue`
   - **问题**：`position: absolute; left: 50%; translate: -50% 0` 在无 `right`/`width` 约束下将 shrink-to-fit 可用宽度锁死在 `50vw`，导致 600–880px 视口下低清角标过早折行；`.touch-target--y` 仅纵向扩展，粗指针下「关」按钮实宽仅 ~30px（`< 44px`）；减动效由两条 `if()` 拆分且在 `else:` 中嵌套逗号列表（违背 `docs/CSS_RADAR.md §2.17`）。
   - **修复核验**：改用 `inset-inline: 0; margin-inline: auto; width: fit-content; max-width: calc(100% - var(--space-4) * 2)`；合并为标准 `@media (prefers-reduced-motion: reduce)` 块；`@media (pointer: coarse)` 下 `.zoom-clarity-btn` 设为 `min-width: var(--control-md); min-height: var(--control-sm)`（配合 `.touch-target--y` 达 ≥44×44px，`.zoom-bar-primary` 总宽 ~268px，375px / 320px 均保持单行不裁切）。
4. **[P1-4 · 已修复] `ReaderSettingsPanel` 触控粘滞 `:hover`、单字按钮宽不足与中文短语误用等宽体**
   - **位置**：`src/components/reader/ReaderSettingsPanel.vue`
   - **问题**：`.segmented button:hover` 等 4 处悬停样式未收束至 `@media (hover: hover)`；「关」按钮宽 ~40px 略低于 44px 基准；`.clarity-scope-badge` 中文说明误用 `--font-mono`（违背 `DESIGN_NOTES.md §2.2`）。
   - **修复核验**：4 处 `:hover` 全部收束至 `@media (hover: hover)`；`.segmented button` 增加 `min-width: var(--control-md)`；`.clarity-scope-badge` 改为 `font-family: var(--font-body); font-size-adjust: ch-width 0.48`。
5. **[P2 · 已修复] 已启用清晰度时低清角标 Tooltip 文案滞后**
   - **位置**：`src/components/reader/ReaderZoomBar.vue`（`lowResTitle`）与 `src/__tests__/ReaderZoomBar.spec.ts`
   - **修复核验**：按 `clarityLevel !== 'off'` 分支显示「已启用画页清晰度增强」，并补齐单测断言。

## Persona Red Flags（针对目标用户核验）

- **Casey（单手移动端读者 · 375px）**：初版「关」按钮仅 ~30px 宽且底部与 `ReaderHud` 碰撞，拇指切换极易误触；修复后三档按钮均为 ≥44×44px、主控行 ~268px 单行完整容纳，`ReaderHud` 即刻退场让位。
- **Sam（无障碍与低视力读者）**：初版纯白漫画底上未激活清晰度档位 2.53:1 难以辨认；修复后所有文字与状态徽章均 ≥5.6:1，`role="toolbar"` / `role="group"` / `aria-pressed` / `role="status"` / `:focus-visible` 完整闭环。
- **Alex（高频读图用户）**：放大后可直接在视口底部单点切档、实时对比效果并按 `Esc` 或双击秒退，无需反复开启设置弹窗。

## Minor Observations & Open Considerations

- `ReaderSettingsPanel.vue` 中 `.clarity-scope-badge` 与三态 `clarityDescription` 均重复强调「不脱离/不影响全局排版」，文案略显保守，后续若读者心智已稳固可精简描述字数。
- 移动端窄屏无法触发原生 `:title` 气泡，当前可见文案「低清原图 720px」已自解释核心事实，属合理克制；若后续 Phase 3 接入端侧 AI 高清修复，建议在同一底部栏维持 ≤4 项决策上限，避免控制条膨胀。

Questions skipped: delegated swarm review run (all P1/P2 findings verified closed).
