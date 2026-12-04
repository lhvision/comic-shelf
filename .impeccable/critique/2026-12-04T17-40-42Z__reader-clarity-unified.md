# 纸间 Paper Room 阅读器统一四档画页清晰度增强（ADR 0042 Phase 3 修订）— Impeccable 隔离评审快照

> **评审上下文**：独立 `polish-ui-reviewer` 隔离评审代理（Design Director 视角）依据 `docs/agents/ui.md`、`DESIGN_NOTES.md`、`GLOSSARY.md`、`AGENTS.md`、`src/styles/tokens.css`、`docs/adr/0042-reader-clarity-enhancement-and-ai-upscaling.md` 与 `impeccable` 评审准则（`critique.md` + `critique-rubric.md`），对统一四档清晰度交互（`关 | 柔和 | 清晰 | 高清修复`，内部枚举维持 `'ai'`）涉及的 4 个核心视图与组件（`src/components/reader/ReaderZoomBar.vue`、`src/components/reader/ReaderSettingsPanel.vue`、`src/components/reader/ReaderViewport.vue`、`src/views/ReaderView.vue`）执行双轨审查（A 轨独立设计评审 + 无头 Chromium 320px–1280px 细/粗指针与系统明暗主题实机测量 + 纯白 `#fff` 画页 WCAG 对比度实测；B 轨确定性 `impeccable detect --json` 扫描）。初审检出 2 项实质性 P1 缺陷并交由 `@sr-polish-ui` 原位闭环修复，经二轮 Chromium 实机与确定性扫描复核通过；终版提交前将第四档用户可见文案定稿为「高清修复」并强化「本机离线 2× 细节重建，不联网、不改动书库数据」说明。

Method: dual-track isolated review (Design Director: `polish-ui-reviewer` · Deterministic scan: `impeccable detect --json` · Layout & contrast audit: headless Chromium `320px–1280px` fine/coarse pointer + Light/Dark OS `prefers-color-scheme` + CDP browser default font-size scaling `16px–32px`)

## Design Health Score（独立评审初版基线：32 / 40 · Good）

| #         | Heuristic                       | Score (0–4) | Key Issue（初版检出，2 项 P1 已在本轮 Polish 闭环）                                                                                                                            |
| --------- | ------------------------------- | ----------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1         | Visibility of System Status     |           3 | `ReaderZoomBar` 常驻 `.zoom-ai-live`（WCAG 4.1.3）与状态胶囊表现扎实；初版 `ReaderSettingsPanel` 动态 `.clarity-setting-desc` 缺少 `aria-live="polite"`，读屏切档静默          |
| 2         | Match System / Real World       |           4 | 全链路严格遵循 `GLOSSARY.md` 规范术语（「画页清晰度增强」「画页高清修复」「画页放大」「条漫」「书库数据」），零 WebGPU/ONNX/Tile 黑话；`IconUpscale` 光学取景框无 AI 星星      |
| 3         | User Control and Freedom        |           4 | 统一为单组渐进四档（`关 / 柔和 / 清晰 / 高清修复`），默认关闭、单点切档、不脱离排版全局继承，跨设备不支持硬件无感映射至「柔和」且不覆写已保存偏好                              |
| 4         | Consistency and Standards       |           2 | 初版 `ReaderSettingsPanel` `.segmented button[aria-pressed='true']` 与 `:focus-visible` 误用 `var(--accent)` 随系统明暗漂移，且「关」档以朱砂高亮，与 `ReaderZoomBar` 语义分裂 |
| 5         | Error Prevention                |           3 | `aiUpscaleSupported === false` 时严格隐藏第四档与状态播报零 AI 文案泄露；粗指针触控热区全部 ≥ 44×44px 且零热区重叠；初版未防禁用分段钮悬停变色                                 |
| 6         | Recognition Rather Than Recall  |           3 | 放大底栏与设置面板共用同一渐进四档模型并双向同步，降低学习与记忆负担；第四档内嵌 `IconUpscale` 与「高清修复」文字（`aria-label="画页高清修复"`）清晰辨识                       |
| 7         | Flexibility and Efficiency      |           4 | 放大态底栏即点即切四档且单行紧凑（700px/1280px 下 597.6×48.4px）；常规页整页 2× 重建后平移零延迟复现，消除原双控件重复决策                                                     |
| 8         | Aesthetic and Minimalist Design |           3 | 合并双控件后底栏由 3 群收敛为 2 群、375px 移动端总高由 98px 降至 83.1px；初版在 681px–700px 浏览器 175%–200% 字号放大下 `.zoom-bar-divider` 残留为孤立竖线                     |
| 9         | Error Recovery                  |           3 | 端侧异常静默回退至柔和增强并保留原图与书库数据不变；底栏 `:title` 与设置面板动态说明均诚实呈报 `fallback` 状态                                                                 |
| 10        | Help and Documentation          |           3 | 设置面板按四档及 `downloading` / `processing` / `fallback` 状态就地提供简明 `var(--font-body)` 说明；触屏端虽无 `:title` 悬停，但面板单处说明完整覆盖                          |
| **Total** |                                 | **32 / 40** | **Good（2 项 P1 缺陷闭环后达到交付标准）**                                                                                                                                     |

## Design Specificity Verdict

- **LLM 设计特异性评估**：严格立足纸间 **Product / Reading Room（阅览室暗室）** 气质——将此前分裂的「清晰度三档 + 独立高清修复开关」收敛为单一渐进式分段组 `关 | 柔和 | 清晰 | 高清修复`，在「私人阅览室隐身工具条」心智下明显降低视觉噪音与决策步骤；第四档沿用无 AI 星星套路的光学取景框 `IconUpscale`（`size="xs"`、`aria-hidden="true"`）并仅在 `WebGPU + shader-f16` 可用时现身；整体复用单层 `.reader-glass`、`tokens.css` 暗室色系（`--reader-bg`、`--reader-ink`、`--reader-accent`、`--reader-warning`）与 `main.css` 共享 `@keyframes pulse-fade`，零紫色渐变、零内联 `<svg>`、零 Unicode 伪字符。
- **纯白 `#fff` 漫画页背景 & 暗室面板 WCAG 对比度与主题不变性实测（Chromium 二轮复核）**：
  - `ReaderZoomBar`（`--_glass-bg: --mix(var(--reader-bg), 90%)` 叠纯白 `#fff` 画页等效 `#252624`，浅色与深色系统主题 100% 一致）：
    - `.zoom-clarity-label`：`#c2bdb2` on `#252624` = **8.12:1**（WCAG AAA）
    - `.zoom-clarity-btn` 未激活态：`#c4beb4` on `#2d2e2c` = **7.39:1**（WCAG AAA）
    - `.zoom-clarity-btn[data-level='off'][aria-pressed='true']`：`#ece5d8` on `#474743` = **7.45:1**（WCAG AAA）
    - `.zoom-clarity-btn:not([data-level='off'])[aria-pressed='true']`（`柔和 / 清晰 / 高清修复`）：`#eee7da` on `#5b4137` = **7.57:1**（WCAG AAA），朱砂边框 `#ef7c59` vs `#2d2e2c` = **5.00:1**（WCAG 1.4.11 ≥ 3:1）
    - `.zoom-ai-status` 状态胶囊（`载入模型` / `修复中`）：`#d6cec1` on `#42332c` = **7.73:1**（WCAG AAA）
    - `.zoom-ai-status-dot` 脉动圆点：`#ef7c59` on `#42332c` = **4.42:1**（WCAG 1.4.11 ≥ 3:1）
    - `.zoom-low-res-badge` 低清原图徽章：`#e5ac4c` on `#40392a` = **5.63:1**（WCAG AA）
  - `ReaderSettingsPanel`（实底 `--reader-bg: #0d0e0c`，修复后浅色与深色系统主题 100% 一致）：
    - `.clarity-setting-group` 激活增强档（`柔和 / 清晰 / 高清修复`）：`#eee7da` on `#3a241c` = **11.79:1**（WCAG AAA），`var(--reader-accent)` 边框 `#ef7c59` vs `#0d0e0c` = **7.09:1**（WCAG 1.4.11 ≥ 3:1），`font-weight: 600`
    - `.clarity-setting-group` 激活「关」档（中性态对齐底栏）：`#eee7da` on `#2d2d29` = **11.24:1**（WCAG AAA），中性边框 `#6b6962` vs `#0d0e0c` = **3.52:1**（WCAG 1.4.11 ≥ 3:1），`font-weight: 600`
    - 未激活分段钮：`#eee7da` on `#1f1f1c` = **13.44:1**（WCAG AAA）；`.clarity-scope-badge` **5.01:1**（WCAG AA）；标题与说明正文 **5.86:1**（WCAG AA）
- **确定性扫描（Assessment B）**：
  - `impeccable detect --json` 扫描 `src/components/reader/ReaderZoomBar.vue`、`src/components/reader/ReaderSettingsPanel.vue`、`src/components/reader/ReaderViewport.vue`、`src/views/ReaderView.vue` 在初审与二轮复核均返回 `[]`（Exit 0，0 条显性 Slop）。

## Cognitive Load Assessment

- **单决策点与工作记忆收敛（≤ 4 项）**：原先底栏与设置面板并存「清晰度三档 + 高清修复独立开关」两套互相耦合的增强入口，迫使读者在脑中拼装两控件叠加效果；收敛为单一渐进式四档（`关 | 柔和 | 清晰 | 高清修复`）后，任意时刻清晰度决策严格为 1 组互斥选择且可见选项 ≤ 4 项（符合 Cowan 4-item 工作记忆上限）。
- **渐进披露与零泄漏**：不支持 `WebGPU + shader-f16` 的设备仅见基础三档（`关 | 柔和 | 清晰`），已保存 `'ai'` 偏好通过 `effectiveClarityLevel` 无感高亮「柔和」且底栏 Tooltip、低清徽章与设置面板说明均零 AI 文案泄露；异步状态胶囊仅在 `downloading` / `processing` 瞬态现身，就绪后零常驻噪音。

## What's Working

1. **双入口心智统一与极低视图开销**：`ReaderZoomBar.vue` 与 `ReaderSettingsPanel.vue` 彻底移除旧分栏（`.zoom-ai-cluster` / `.zoom-bar-divider--ai` / `.ai-upscale-setting-group`），`ReaderView.vue` `<script setup>` 进一步收紧至 **228 行**（零 `// prettier-ignore`，稳守 ≤ 250 行硬上限），`ReaderViewport.vue` 常态与 `clarityLevel === 'off'` 维持 100% 纯原生 `<img>`。
2. **移动端多端收敛与粗指针触控扎实**：全控件同时可见（还原视图 + 4 档 + 状态胶囊 + 低清原图 720px）下，Chromium 实测 `320px`（100%/112.5%/125%）、`375px`（100%/112.5%）、`700px`、`1280px` 全项 `overflow = false`、`orphanDivider = false`，粗指针下 5 枚交互按钮有效触控热区全部 ≥ 44×44px 且 `touchOverlapPx = 0`，`375px` 移动端仅占 2 排（总高 `83.1px`）。
3. **无障碍与动效边界完整**：`ReaderZoomBar` 坚持常驻 `.zoom-ai-live[role="status"][aria-live="polite"]` 与视觉胶囊 `aria-hidden="true"` 防漏报与重报；`@media (hover: hover)` 严格隔离触屏伪悬停；`prefers-reduced-motion: reduce` 下脉动点、底栏位移与开关滑行精准降级。

## Priority Issues（初版检出与本轮 Polish 闭环记录）

1. **[P1-1 · 已修复] `ReaderSettingsPanel` 暗室分段控件使用 `var(--accent)` 随系统明暗漂移、「关」档语义错位及动态说明缺失 `aria-live="polite"`**
   - **位置**：`src/components/reader/ReaderSettingsPanel.vue#L465`、`#L857-L897`
   - **问题**：`.segmented button[aria-pressed='true']` 与继承自 `main.css` 的 `:focus-visible` 均使用会随 `prefers-color-scheme` 变化的 `var(--accent)`，实测浅色系统下边框降为 `#cd4f24`（`4.37:1`）、深色系统漂移为 `#e56c46`（`6.05:1`），违背 `DESIGN_NOTES.md` §2.1 阅览室暗室不变性并与 `ReaderZoomBar` 的 `var(--reader-accent)`（`#ef7c59`）割裂；同时 `.clarity-setting-group` 的「关」档以朱砂高亮、缺乏 `font-weight: 600` 非色彩字重区分（WCAG 1.4.1），且 `.clarity-setting-desc` 随档位与运行态动态变化却未声明 `aria-live="polite"`（WCAG 4.1.3）。
   - **修复核验**：为 `.clarity-setting-desc` 补充常驻 `aria-live="polite"` 并补齐 `ReaderComponents.spec.ts` 回归断言；`.segmented button:focus-visible` 与 `[aria-pressed='true']` 统一收敛至 `var(--reader-accent)` + `font-weight: 600`，悬停收窄为 `:not([aria-pressed='true']):not(:disabled):hover`，为 `.clarity-setting-group .segmented button[data-level='off'][aria-pressed='true']` 增加中性激活态（`--mix(var(--reader-ink), 42%)` 边框 + `var(--reader-surface-hover)`）。Chromium 二轮复核确认浅/深系统主题下激活增强档恒为 `#ef7c59`（文字 `11.79:1`、边框 `7.09:1`），「关」档恒为中性激活（文字 `11.24:1`、边框 `3.52:1`）。
2. **[P1-2 · 已修复] `ReaderZoomBar` 在 681px–700px 浏览器 175%–200% 字号放大下残留孤立分隔线（WCAG 1.4.4）**
   - **位置**：`src/components/reader/ReaderZoomBar.vue#L437-L458`
   - **问题**：`@media (max-width: 680px)` 仅以绝对 `px` 控制 `.zoom-bar-divider` 显隐，不随浏览器默认字号缩放；Chromium 实测 `681px`（175%/200%）与 `700px`（200%）下 `.zoom-bar-primary` 将 `.zoom-clarity-cluster` 折至次行，导致 `.zoom-bar-divider` 滞留首行末尾成为孤立竖线（`orphanDivider: true`），且底栏膨胀至 `233px`。
   - **修复核验**：将媒体查询扩展为 `@media (max-width: 680px), (max-width: 42.5em)`（`16px` 标准字号下与 `680px` 完全等价，浏览器调大默认字号至 `24px–32px` 时自动提前隐藏分隔线与装饰文字）。Chromium CDP `Page.setFontSizes`（`16px / 24px / 28px / 32px`）二轮实测 `681px`、`700px`、`1280px` 全项 `orphanDivider = false`、`overflowBar = false`，`700px@32px` 底栏高度亦由 `233px` 收敛至 `147px`。

## Persona Red Flags（针对目标用户核验）

- **Casey（单手移动端读者 · 320px / 375px）**：全状态同显时 `375px` 收敛为 2 排紧凑胶囊（`83.1px`），`320px` 收敛为 3 排（`123.5px`），零横向溢出、零孤立分隔线，全部 5 枚交互按钮有效热区 ≥ 44×44px 且零热区重叠；设置面板 4 档按钮在 `320px` 与 `375px` 均单排容纳（`44×44px`–`86×44px`）。
- **Sam（无障碍与低视力读者）**：纯白漫画底上所有清晰度控件、状态胶囊与低清徽章对比度达 `5.63:1–8.12:1`，设置面板达 `5.01:1–13.44:1`；底栏 `.zoom-ai-live` 与设置面板 `.clarity-setting-desc` 均具备常驻 `aria-live="polite"`；`150%–200%` 浏览器默认字号放大下无孤立分隔线与横向溢出；激活态兼具边框、底色与 `font-weight: 600` 非色彩区分。
- **Alex（高频读图用户）**：桌面端（`700px` / `1280px`）底栏单行仅 `597.6×48.4px`，四档一键直达无需在双控件间来回切换；`Esc` 或双击任意处即刻还原。

## Minor Observations & Open Considerations

- `ReaderZoomBar` 中的主操作按钮「还原视图」复用全站公共组件 `<AppButton theme="reader" variant="primary" size="sm">`，在系统深色模式下 `AppButton.vue` 使用 `var(--accent)`（`#e56c46`）配 `--accent-contrast`（`#fff8f2`），文字对比度为 `3.04:1`（浅色模式 `4.21:1`）；该现象属于 `AppButton.vue` 全局暗室主按钮既有 Token 选型（本次未改 `AppButton.vue` / `tokens.css`），后续可在全站按钮对比度专项中统一压暗 `is-reader.btn-primary` 底色以达成全天候 ≥ 4.5:1。
- `ReaderZoomBar.vue` 中 `.zoom-low-res-badge` 使用 `--text-caption`（11px）但尚未像 `.zoom-ai-status` 一样显式声明 `font-size-adjust: ch-width 0.48`，属既有样式细微差异（P3，不阻塞交付）。

Questions skipped: delegated swarm review run (all P1 findings verified closed).
