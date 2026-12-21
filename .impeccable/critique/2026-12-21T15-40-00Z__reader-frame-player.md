# 评审快照：阅读器逐帧播放舞台（ReaderFramePlayer & ReaderTopBar）

- **时间**：2026-12-21T15:40:00Z
- **评审模式**：A 轨独立子代理 Design Director（隔离上下文静态深审）+ B 轨静态门禁（`vp check --deny-warnings`、`vpr detect:perf`、`UnoGovernance.spec.ts`、`LightningCssGuard.spec.ts`）
- **目标文件**：`src/components/reader/ReaderFramePlayer.vue`、`src/components/reader/ReaderTopBar.vue`、`src/views/ReaderView.vue`、`src/composables/useReaderChrome.ts`

## B 轨客观门禁结果

- `vp check --deny-warnings`：0 错误、0 警告
- `vpr detect:perf`：210 个前端源码文件 0 强制同步重排 / 性能反模式
- `UnoGovernance.spec.ts` & `LightningCssGuard.spec.ts`：全部通过

## A 轨独立设计总监（Design Director）初审结论

- **初审综合分**：**22 / 40（55% · Acceptable）**
- **分项打分**：H1 系统状态可见性 2/4 · H2 真实世界匹配 3/4 · H3 用户控制与自由 2/4 · H4 一致性与标准 2/4 · H5 防错设计 2/4 · H6 识别而非回忆 2/4 · H7 灵活性与效率 3/4 · H8 审美与极简 2/4 · H9 错误恢复 2/4 · H10 帮助与文档 2/4

### P1 实质性缺陷（全部纳入本轮修复）

1. **[F1 · P1] 模态焦点闭环与退出焦点归还破口**：缺少对话框内 `Tab` / `Shift+Tab` 焦点循环；自动隐藏未感知键盘聚焦（`controlsFocused`）导致 `:inert` 吞噬焦点；`useReaderChrome` 未感知 `framePlaybackOpen` 导致退出时 `ReaderTopBar` 仍处 `inert`、焦点归还失效。
2. **[F2 · P1] 冷启动自动起播漏触发控制栏自动隐藏**：`useFramePlayback` 同步调用 `play()` 后 `watch(playing)` 未触发首次隐藏计时，触屏与键盘用户打开后顶底栏永久常驻。
3. **[F3 · P1] 移动端与粗指针触控适配破口**：`<=680px` 直接 `display: none` 隐藏远端未存档提示；粗指针下进度条仅 32px、自定义 FPS 输入框 24px/12px 缺 `inputmode="numeric"`（iOS 自动缩放风险）；顶栏窄屏新增按钮易折行。
4. **[F4 · P1] 底部 Dock 控件超载（12 项平铺）**：6 枚预设 + 自定义按钮全铺在底栏，超工作记忆上限且移动端占屏过高。
5. **[F5 · P1] 自定义 FPS 输入交互漏洞**：清空输入触发 `Number("") -> 0 -> 1 fps`；框内按 `Esc` 误提交而非取消；键入中间态实时落盘；回车提交不 `blur()` 导致快捷键失效；缺 `1–60` 范围提示。
6. **[F6 · P1] 违背 `AppButton` 单源契约与暗室色彩红线**：底部 4 枚播控钮裸写 `<button>` 并混用随系统明暗漂移的 `--accent` / `--accent-strong`，暗色系统下白字对比度跌破 AA。

### P2 体验打磨（一并收敛）

7. **[F7 · P2]** 末帧停驻按钮切换为「重播」（`refresh` 图标），减弱动效冷启动暂停增加温和可见提示。
8. **[F8 · P2]** 单帧错误卡片补充「跳过此帧」次级操作与排查提示。
9. **[F9 · P2]** `@mousemove` 改为 `@pointermove` 并过滤 `pointerType === 'mouse'`，防触屏合成事件误唤控条。
10. **[F10 · P2]** 顶栏入口改称「逐帧」，在 FPS 面板内嵌单行快捷键速查。
11. **[F11 · P2]** 去除帧号左侧固定 `padStart(3, '0')`，统一采用 `current / total` + `tabular-nums`。
12. **[F12 · P2]** 覆层层级对齐 `tokens.css` 的 `--z-header`，阴影改用暗室 `--reader-scrim-strong`，激活胶囊文字用高对比 `--reader-ink`。

## 修复追踪

- F1–F6（全部 6 项 P1）与 F7–F12（全部 6 项 P2）均于本轮 polish 中落地修复，并通过 `vp check --deny-warnings`、`vpr type-check`、`vpr detect:perf` 与全套相关单测验证。
