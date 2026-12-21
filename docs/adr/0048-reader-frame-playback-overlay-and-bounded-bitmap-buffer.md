# 0048. 阅读器逐帧播放采用按需异步画布覆层与有界位图缓冲池

为了支持游戏拆帧与连续差分画集在**阅读器**中按自定义帧率（`1–60 fps`）流畅回放，同时零侵入现有 900+ 页大画卷的滚动与注水架构，我们决定将**逐帧播放（Frame Playback）**实现为挂载于 `ReaderView` 最外层的独立按需异步 `<canvas>` 覆层（`ReaderFramePlayer.vue` + `useFramePlayerStage.ts` + `useFramePlayback.ts` + `useFrameBitmapPool.ts` + `useFramePlaybackPrefs.ts`），采用 VueUse `useRafFn` 固定时间步长累加器、有界滑动窗口 `ImageBitmap` 预解码池（滑出窗口即调用 `.close()` 释放显存，并对未存档远端画页自动降并发限流）以及按本隔离的前端 FPS 偏好存储，而不修改后端 `album.json`、不新增独立路由，也不扩展**自动切换（Auto-turn）**至亚秒级。

## Considered Options

- **扩展现有 `useAutoTurn` 至毫秒级并驱动 `ReaderViewport` 滚动**：`ReaderViewport` 依赖物理滚动容器、`scroll-snap`、`useReaderHydration` 滑动注水与 `useReaderSync` 进度写回；在 `12–30 fps` 下高频滚动 DOM 会引发吸附抢占、注水抖动与未解码白帧，且每帧触发进度同步。
- **新增独立路由视图（如 `/comic/:source/:sourceId/play/:page?`）**：看似独立，实际牵动 `src/router/index.ts`（路由表、单本沙箱 `isDirectPass` 白名单、View Transition 豁免）、`AppHeader` 与 `useReadingSession`；进出播放会触发 `ReaderView` 整树卸载与 900+ 页 DOM 重新水合，打断停帧精读与双击放大体验。
- **阅读器内按需异步 `<canvas>` 覆层（已采纳）**：通过 `defineLazyModal` 按需分包加载（未点播帧时 0 字节首包与 0 运行时开销）；开启时仅对主视口设 `v-show` / `:inert` 并挂起自动切换与主窗热键，退出瞬间无重水合精准落回当前帧；复用了全部鉴权、单本沙箱、章节作用域与画页清单。

## Consequences

- 900+ 页高分辨率拆帧作品连续播放时显存受滑动窗口与像素预算（桌面 48M / 移动与高 DPR 24M 像素）双重上界约束，预热帧数按帧率自适应（`≤4 fps` 预热 2 帧即秒开，`>4 fps` 预热 6 帧）并感知剩余像素预算避免 4K/高清页死锁，滑出或超预算即刻 `.close()` 回收，不依赖浏览器 GC 滞后回收。
- 播放遇未就绪帧时保持上一帧定格并呈现缓冲态，不闪白屏、不丢帧；远端未存档画页依据 `PageRecord.cached` 自动收敛并发，避免触发上游图源风控。
- 默认帧加载器复用 `http.ts` 鉴权与超时信号，遇 HTTP 401 同步触发 `notifyUnauthorized()` 联动 `onSessionReset` 立即停播、清零全部位图并退出覆层，防止跨会话画面滞留或误写进度；进度仅在暂停、松手寻帧、退出与离场（`pagehide`/卸载）时回写。
- 帧率偏好以独立命名空间 key（`comic-shelf:frame-playback-fps:v1`，遵循用户与单本沙箱隔离契约）按本记忆，与排版单本覆盖及书库元数据解耦。
