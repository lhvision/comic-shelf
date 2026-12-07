# ADR 0042 — 阅读器画页清晰度增强、对白点读与端侧画页高清修复架构

- **日期**：2026-12-04
- **状态**：Accepted
- **关联**：[领域术语](../../GLOSSARY.md)、[ADR 0001](./0001-reader-settings-global-state.md)、[ADR 0002](./0002-visual-search-sidecar-architecture.md)、[ADR 0008](./0008-guest-abuse-prevention-rate-limiting-and-cooling-lock.md)、[ADR 0012](./0012-dual-format-incremental-webp-cover-cache.md)、[ADR 0017](./0017-comic-dialogue-fts-and-bubble-overlay.md)、[ADR 0038](./0038-page-zoom-high-dpi-raster-separation.md)、[ADR 0041](./0041-ocr-file-extraction-boundary.md)

## 背景与约束

### 1. 真库画质退化与 ADR 0038 后的残余发糊根因

对本地书库 `backend/data/library/` 抽样（50 部作品、1,139.57 MiB，正文 `pages/` 100% 为有损源图，0 PNG / 0 AVIF）表明：

- `copymanga` 与 `picacg` 约 **29%** 的画页宽度 `<= 900px`，密排繁体汉字与假名仅 10–14px，伴随 8×8 DCT 振铃与 4:2:0 彩字劣化；
- `jm` 源图（100% WebP）码率低至 **bpp 0.24**（中位 0.91），且经 `JmImageTool.decode_and_save()` 以默认 WebP q80 完成二次有损解扰，细笔画与密字涂抹明显。

[ADR 0038](./0038-page-zoom-high-dpi-raster-separation.md) 已消除 CSS `scale(2.5)` 拉伸 1× GPU 纹理导致的假性模糊；残余发糊来自欠采样与重压缩源图在 2× Retina / 3× iPhone 上叠加 2.5× **画页放大**后的 **3×–5× 线性上采样**（将 1–2px 边缘拉宽成灰雾并诱发网点摩尔纹）。

### 2. 生产基线、浏览器边界与部署硬件画像

- **生产 OCR 零默认基线**：按 [ADR 0041](./0041-ocr-file-extraction-boundary.md)，`.ocr.json` 属可选离线提取资产，生产环境默认 0 份。零 OCR 依赖的**画页清晰度增强**（Track B1）必须与渐进式**对白点读**（Track B2）彻底解耦。
- **目标浏览器基线与 WebGPU 实际支持**：项目基线为 **Chromium 139+ 与 Safari / iOS 27.3+（显式不考虑 Firefox）**。依据 Modern Web Guidance 核查，WebGPU 稳健支持起点为 **Chrome / Edge 144+ 与 Safari 26+**（Chrome 139–143 或受限 GPU 上 `navigator.gpu.requestAdapter()` 仍可能返回 `null`，且 `shader-f16` 属可选硬件特性），因此清晰度增强不能假设 WebGPU 100% 可用，必须提供完整的三级回退。
- **部署硬件画像（决定本周期裁剪 3B）**：当前宿主机为无独立 GPU 的低功耗 **Intel N5050**（未来可能演进至 Mac mini M7+）。因此本周期**明确承诺纯 3A（端侧 WebGPU Worker Tile 超分）**，**彻底裁撤 3B（服务端 GPU / 离线超分）及 `DATA_DIR/enhanced/` 实现**。同时预先钉死未来演进不变量：若将来算力宿主到位并引入服务端派生超分缓存，派生目录**必须**独立置于 `DATA_DIR/library/` 之外（如 `DATA_DIR/enhanced/<source>/<source_id>/<profile>/<chapter>/<file>.webp`），绝不混入 `library/` 污染以图搜图（`scripts/reindex.sh` 递归扫描 `/app/data/library`）或破坏 `.ocr.json` `source_image` 校验，且必须在删除作品、**重新装订**、删章与章节分组调整时同步清理失效。
- **不可破坏的核心不变量**：
  1. 常态瀑布流与单双页画卷严禁整体替换为 `<canvas>`，保持原生 `<img>` 解码缓存与常驻骨架注水窗；
  2. 严禁覆写 `backend/data/library/` 下的 `pages/` 原图与 `remote.json`；
  3. 生产基础镜像维持轻量 `python:3.14-slim`（`uv sync --locked --no-dev --inexact`，零 torch/CUDA）；
  4. `src/views/ReaderView.vue` `<script setup>` 现为 224 行，严守重编排视图硬上限 `≤ 250` 行且禁止 `// prettier-ignore` 压行——本架构落地对其净增代码行必须控制在 **`≤ +5` 行**。

## 核心决策

### 一、Track B1：画页清晰度增强（防振铃 RCAS，零 OCR 依赖）

1. **按本独立隔离存储**：清晰度档位全局默认关闭（`off`），仅对低清/发软作品按本开启，绝不拖累原生高清本。偏好在 `useReaderSettings` 中以**独立于排版单本覆盖（`overrides`）的按本隔离映射**维护（同样施加有界淘汰上限），避免读者仅为某本开启清晰度便意外将其排版参数从**全局设置**分叉。
2. **三档粒度与漫画防振铃参数**：提供「**关 / 柔和（默认开启档）/ 清晰**」三档，采用约 50 行零权重 **AMD FidelityFX FSR1 RCAS**（3×3 邻域 `[min, max]` 钳制抑制白底黑字振铃白晕；漫画专用参数将 `FSR_RCAS_LIMIT` 下调至 `0.10–0.125`、锐度控制在 `0.25–0.40`，保护细网点不炸裂）。
3. **双入口联动与非侵入式低清感知**：在 `ReaderSettingsPanel.vue` 与抽离后的放大态悬浮栏 `ReaderZoomBar.vue`（「还原视图」胶囊旁）提供联动切换。**画页放大**保持现有 `2.5×` 倍率不变；利用详情已下发的 `PageRecord.w` 对 `w <= 900px` 低清页仅提供非侵入式轻提示，绝不弹窗打断或强制改写倍率。
4. **强制三级渲染回退**：**WebGPU（WGSL，Chrome 144+ / Safari 26+）→ WebGL2（GLSL ES 3.00 兜底）→ 原生 `<img>`（无损回退）**。

### 二、Track B2：对白点读（OCR 气泡矢量浮层，排期解耦于 B1 之后）

1. **后置迭代与零资产静默契约**：B2 独立于 B1 后置迭代。当画页无 `.ocr.json` 伴生资产时，前端不展示空开关、不报错、完全静默；一旦馆长定向执行离线 OCR 提取，对应作品逐页自动具备**对白点读**能力。
2. **直读 `.ocr.json` 的有界只读接口**：新增 `GET /api/library/{source}/{source_id}/pages/{index}/bubbles`。因 `comic_dialogues_fts` 未存储 `orientation` 与 `confidence`，接口须复用 `app.ocr.assets.read_sidecar()` 直读画页旁 `<stem>.ocr.json`（严格继承 [ADR 0041](./0041-ocr-file-extraction-boundary.md) `2 MiB / 1024 气泡 / 8192 字符` 有界预算，并支持 `source_image` 一致性校验），同时复用 `app.ocr.classification`（`is_noise_line`、`advertisement_page_reason`、`classify_dialogue_kind`）在接口层直接丢弃噪声与广告/副文本，**默认仅返回正文对白（`dialogue`）**；缺失伴生文件返回空列表。
3. **权限隔离与防刮取限流边界**：接口经 `_require_meta` 强制守住**全局隐藏** 404 隔离；向**访客通行证**与**单本直达链接**开放单页点读，同时在认证中间件或路由层接入令牌桶限流（与 [ADR 0008](./0008-guest-abuse-prevention-rate-limiting-and-cooling-lock.md) 及 `/file` 限流体系对齐），防止访客按页遍历批量刮取整本台词；批量剧情导出 `/api/search/dialogue-context` 仍维持馆长与机器令牌独占边界。
4. **双引擎无障碍浮层契约**：复用 `ReaderBubbleOverlay.vue` 归一化百分比坐标系 `[ymin, xmin, ymax, xmax]`（随 ADR 0038 放大等比缩放）与 `AppPopover.vue`。鉴于基线内 Chrome / Android 139–150 对 `popover="hint"` 仅部分支持（`crbug 499019927`），且 Safari / iOS 27.3 仍不支持 `interestfor` 及 `@container anchored`，点读浮层**强制采用交互式 `popover="auto"`（toggletip 范式）**：
   - 在气泡旁侧呈现可复制矢量文本（按 `orientation` 自适应竖排/横排排版，低 `confidence` 温和标注），**永不遮盖原画**；
   - 遵守 WCAG 1.4.13 / 3.2.1（悬停不抢占焦点、浮层可移入、支持 Esc / 失焦关闭），若同时提供悬停与点击触发则避免使用 `popovertargetaction="toggle"` 引发状态翻转冲突；
   - 气泡命中区与**画页放大**双击及拖拽平移手势隔离，不劫持正常缩放与漫游。

### 三、Track C：端侧 AI 画页高清修复（纯 3A，WebGPU Worker Tile SR）

1. **轻量单权重本地自托管**：选定单个许可证合规、体积 `≤ 4 MB` 的 FP16 2× 漫画微调 **SPAN** ONNX 模型，随应用本地自托管并经浏览器 Cache API 按需持久化（严禁静默请求外网 HuggingFace 等外部 CDN）。将仓内 `pnpm-lock.yaml` 已锁定的 `onnxruntime-web@1.31.1` 显式升格为 `package.json` 直接依赖，沿用 `vite.config.ts` 的 `parallax-runtime` 独立分包、Workbox `globIgnores`（排除 `**/*.onnx` / `**/*.wasm` / `**/parallax-runtime*`）以及 `backend/app/main.py` 既有的 `.wasm` / `.onnx` MIME 注册。
2. **显式独立开关与 `shader-f16` 硬门禁**：提供独立于清晰度增强的按本隔离开关（「**画页高清修复**」），**严格要求 `WebGPU + shader-f16` 同时可用**；硬件不支持或初始化失败时静默回退至 B1 RCAS，**明确不做慢速 WASM CPU 超分回退**（避免数秒级卡顿与机身发热）。
3. **独立 Module Web Worker 与防 iOS OOM 管线**：
   - 模型下载、会话初始化与静态 Tile 推理全部运行在**独立 Module Web Worker** 中（WebGPU 与 Cache API 均在 Worker 可用；250–600ms 移动端推理严禁占用主线程）；
   - 仅在放大态且视口平移静止后触发，按可见裁剪区域切分 **2–4 块静态 `[1, 3, 256, 256]` Tile**（含 16–24px overlap 去接缝），配 `AbortSignal` 抢占取消，**严禁全页或全注水窗自动推理**；
   - 所有 WebGPU 缓冲分配与指令提交均包裹 `'out-of-memory'` 与 `'validation'` error scopes（防止 `queue.submit()` 静默失败），监听 `uncapturederror` 与 `device.lost`（恢复时重新 `requestAdapter()`）；每次推理完成立即显式调用 `tensor.dispose()` / `buffer.destroy()`，将 VRAM 峰值压在 **`< 100 MB`**。

### 四、单页放大沙箱统一 `<canvas>` 契约与 GPU 工程护栏

1. **统一单页沙箱组件 `<ZoomClarityCanvas>`**：通过 `defineAsyncComponent` 懒加载，仅在唯一激活的 `.page-frame[data-zoomed='true']` 内挂载单个覆层 `<canvas>`。首帧由 B1 RCAS 即时锐化（`< 1–3ms`）；若本作启用 3A 且硬件就绪，在平移静止后于同一画布无缝升级为 Tile SR，避免双画布叠加与纹理重复上传。
2. **`usePageZoom.ts` 静止视口与裁剪矩形契约**：扩展 `usePageZoom.ts` 暴露只读响应式 `settledViewport` 与归一化源图可见裁剪矩形 `srcRect`（覆盖 `toggleZoom` 进入、指针抬起/取消/丢失捕获、`panBy` 滚轮与键盘防抖落定及 `visualViewport` 尺寸变化路径），彻底避免 watch 高频拖拽坐标。画布物理像素尺寸优先经 `ResizeObserver` `device-pixel-content-box` 与未变换 `clientWidth / clientHeight` 测量（回退 `contentRect * dpr`）；鉴于 Safari 不支持 `scheduler.yield()` 与 `TaskController`，任务取消与异步让渡统一采用标准 `AbortController` + Module Worker。
3. **Canvas 上下文互斥与节点替换**：在 WebGPU Device 与渲染管线完全就绪前，**严禁调用 `canvas.getContext('webgpu')`**；若初始化失败或遭遇 `device.lost` 需回退 WebGL2，必须卸载并重建全新 `<canvas>` DOM 节点（已绑定 WebGPU 的画布调用 `getContext('webgl2')` 恒返回 `null`）。
4. **融合 `nsh-platform-web` 五项浏览器 GPU / Canvas 安全工程范式**：
   - **共享 GPU 上下文 + 缩容迟滞（Hysteresis）**：阅读器维护单一懒加载共享 WebGPU Device / WebGL2 回退上下文；画布 backing buffer 按需扩容、缩容施加迟滞（如 1s 或 `resetZoom` 统一释放），避免缩放与窗口抖动引发帧间重分配；
   - **iOS Safari 16.7 MP 静默白屏探测与视口硬钳制**：WebKit 超过 `16,777,216` 像素会静默绘白而不抛异常；`<ZoomClarityCanvas>` backing pixels 严格钳制在 `min(visibleViewportPx * dpr, maxTextureDimension2D, 4096)`（远低于 16.7 MP），并配角像素读取探测与失败尺寸记忆回退；
   - **非破坏性覆层 + 首帧落盘揭示 + 异常瞬时露底**：原生 `<img>` 与气泡层留在底层承担命中测试与无障碍，`<ZoomClarityCanvas>` 声明 `pointer-events: none` 且仅在首个有效帧提交后显现；一旦发生 `device.lost`、`webglcontextlost` 或绘制异常，立即隐藏画布、瞬间露回原生 `<img>`，上下文恢复后自动重绘；
   - **静止触发高精度重绘 + 显式显存释放**：高开销 Tile SR 仅在 `panEnd` / `zoomEnd` 后执行；退出放大（`resetZoom`）或组件卸载时立即显式销毁纹理/缓冲/张量并将 `canvas.width = 0`（JS GC 不追踪 GPU 显存）；
   - **离屏回收组合防线**：不单独依赖 `contentvisibilityautostatechange`（部分浏览器不冒泡，且纸间条漫模式不设 `content-visibility: auto`、放大态亦强制 `content-visibility: visible !important`），改由 `resetZoom` + `onScopeDispose` + `IntersectionObserver` 组合触发 GPU 资源回收。
5. **视图层编排边界**：清晰度偏好、GPU/Worker 生命周期、放大悬浮栏分别下沉至独立 composable 与子组件（`ReaderZoomBar.vue`、`ZoomClarityCanvas.vue`），经 `useReaderInteraction.ts` / `ReaderViewport.vue` 衔接，确保 `ReaderView.vue` `<script setup>` 净增 **`≤ +5` 行**（稳守 `≤ 250` 行硬上限）。

### 五、Phase 3 修订补遗（统一四档交互、自适应整页超分与全链路显存回收）

在首版 Track C 落地后，针对用户心智负担、平移重复推理停顿与空闲资源驻留三项实测痛点，对上述第三、四节作如下修订：

1. **四档统一交互与单一持久化键**：取消「清晰度三档 + 独立高清修复开关」双控件分裂，合并为单一渐进式分段控制「**关 / 柔和 / 清晰 / 高清修复**」（内部持久化枚举维持 `ClarityLevel = 'off' | 'soft' | 'sharp' | 'ai'` 以保障兼容与零存储破坏；按钮 `aria-label` 与说明坚持规范术语「画页高清修复」并明确标注「本机离线 2× 细节重建，不联网、不改动书库数据」，杜绝与云端 AI API 混淆），全部写入唯一按本隔离有界 LRU 键 `CLARITY_STORAGE_KEY`（上限 100 本，与排版 `OVERRIDES_KEY` 保持物理隔离）。`高清修复`（`'ai'`）选项仅在探测到 `WebGPU + shader-f16` 时展示；跨设备读取到已落盘的 `'ai'` 偏好时，不支持硬件经 `effectiveClarityLevel` 无感按 `'soft'` RCAS 渲染，不覆写用户原偏好且零 Worker / 零模型请求。
2. **最终随仓自托管权重与构建边界**：实际入仓权重为 **MIT License**、体积仅 **1.40 MiB**（`1,465,825` 字节，远低于 `≤ 4 MB` 预算）的 FP16 2× SPAN 模型 `src/assets/models/2x_ModernSpanimationV1.onnx`（完整溯源与输出符号维度元数据补丁见 `src/assets/models/NOTICE.md`）；由独立 Module Worker（`src/workers/tileSrWorker.ts`）经同源拉取、校验非 `text/html` 且通过 `InferenceSession.create()` 后再写入 Worker Cache API（`comic-shelf:sr-models:v2`，命中损坏缓存失败时自动驱逐自愈），运行时通过 `{ wasm }` 对象式 `wasmPaths` 仅随产物打包单份 `ort-wasm-simd-threaded.asyncify.wasm`、`worker.rolldownOptions.output.codeSplitting.groups` 独立拆分 `ort-webgpu-worker`，并在 `vite.config.ts` Workbox `globIgnores` 中彻底排除 `**/*.onnx`、`**/*.wasm`、`**/tileSr*`、`**/ort-webgpu-worker*`（首屏零预缓存、零外部 CDN）。
3. **自适应整页 2× 超分、在途平移保活与 0ms UV 重投影**：`planSrSourceCrop()` 按设备能力区分整页 2× 超分上限——桌面端放宽至单边 `<= min(maxTextureDimension2D, 4608)`、总像素 `<= 14 MP`（约 56 MB 驻留纹理，稳居 `< 100 MB` VRAM 红线内）且瓦片总数 `<= 72`（覆盖真库 `1280×1814`、`1351×1920`、`1500×2133` 等常见单页，桌面整页命中率达 ~98%），粗指针移动端维持单边 `<= min(maxTextureDimension2D, 4096)`、总像素 `<= 10 MP` 且瓦片总数 `<= 16`；命中整页后一次性完成 2× 推理并常驻为单张 GPU 纹理（同时主动驱逐 Stage 1 源纹理控显存），后续放大态任意平移通过 `runtime.renderBitmap({ bitmap: null, cacheKey, uvRect })` 直接重投影采样（`0ms`，零重复推理、零闪烁）。Worker 侧在瓦片循环内逐块回发进度心跳续期看门狗、对纯黑白漫画采用单通道亮度累加（14 MP 直省 ~112 MB CPU 内存）并分阶段释放中间缓冲；对超限长条漫或超大扫图自动回退至约 15% 四边过扫描的视口裁剪并将 `maxOutDim` 透传至 `planTileGrid()`（保守单边上限 `<= min(maxTextureDimension2D, 4096)`，桌面 `<= 12` / 移动端 `<= 6` 瓦片），小幅漫游同样 0ms 复用；可见区域原生像素已达画布物理像素 95% 以上的高清页继续短路跳过。同时 `useZoomClarityController` 将 SR 任务代次 `srJobGeneration` 与 Stage 1 RCAS `renderGeneration` 物理分离，在途整页或过扫描覆盖区超分期间若用户平移仍落于在途覆盖区 `coverageNorm` 内，则保活在途 Worker 任务不中止重算、仅以 Stage 1 RCAS 即时跟手重绘，待 2× 位图完成后按最新 `activeSrcRect` 实时映射 UV 上屏。
4. **模块化边界与全链路确定性资源回收**：渲染运行时与视图编排按职责拆分为 `rcasShaders.ts`（纯着色器与预设）、`rcasRuntime.ts`（共享 WebGPU/WebGL2 运行时、Safari WebGPU `copyExternalImageToTexture(HTMLImageElement)` `TypeError` 回退至 `createImageBitmap`/2D 画布、显式共享 `BindGroupLayout` 与缓存 `GPUBindGroup`、异步管线编译、WebGL2 `texSubImage2D` 与 `WEBGL_lose_context`、`gpuEpoch`/`isDestroyed` 初始化防泄漏守卫）、`canvasBackingGuard.ts`（尺寸钳制/缩容迟滞/16.7 MP 白屏探测记忆/共享 `normalizeUvRect`）、`webgpuErrorScope.ts`（主线程与 Worker 共用 2:2 错误边界）以及 `useZoomClarityController.ts`（`ZoomClarityCanvas.vue` 下沉控制器，含 `clientWidth/clientHeight` 防入场动画误测与重试失败瞬时露底）；Worker 侧（`tileSrWorker.ts`）按需启用 WebGPU `subgroups`、复用每块 NCHW 缓冲并以 `tensor.getData(true)` 释放推理张量。退出放大、切离 `'ai'`、画页离屏或画布卸载时即刻驱逐常驻 2× GPU 纹理并调用 `upscaler.releaseSession()`；会话释放后若 **30s**（`IDLE_WORKER_TERMINATE_MS = 30_000`）内无新推理任务，主线程自动 `worker.terminate()` 回收 Worker 线程、WASM 堆与 WebGPU 设备句柄；离开阅读器返回书架时在 `useReaderInteraction.ts` 作用域销毁钩子中同步调用 `destroySharedTileUpscaler()` 与 `destroySharedRcasRuntime()`，保证书架态零后台 Worker 与零 GPU 显存驻留（_注：上述生命周期与缓存策略已于下方第六节 2026-12-07 修订优化_）。

### 六、2026-12-07 性能与隔离修订补遗（宽限期保活、有界压缩结果缓存与按需 WASM 持久化）

针对阅读器短时进出频繁重建 ORT 会话、同页二次放大重复推理以及重复拉取 ~28 MB ORT `.wasm` 三项体验与带宽瓶颈，在坚守 `< 100 MB` VRAM 与空闲 0 显存驻留红线的前提下，对第五节生命周期与缓存策略作如下修订：

1. **退出阅读器宽限期保活 + 全局硬销毁守卫（`src/utils/rcasLifecycle.ts`）**：离开阅读器时不再在 `useReaderInteraction.ts` 卸载钩子同步硬销毁运行时，改由 `scheduleIdleZoomRuntimeCleanup()` 启动宽限期保活（桌面 **60s** `ZOOM_RUNTIME_IDLE_CLEANUP_DESKTOP_MS` / 粗指针移动端 **30s** `ZOOM_RUNTIME_IDLE_CLEANUP_COARSE_MS`），宽限期内重进阅读器经 `cancelIdleZoomRuntimeCleanup()` 取消定时无缝复用温热 GPU/Worker；同时 `ensureZoomRuntimeHardTeardownHooks()` 全局幂等挂载 `onSessionReset()`、`document.visibilitychange('hidden')` 与 `window.pagehide`，任一事件触发立即调用 `destroyRegisteredZoomRuntimes()` 归零 GPU 显存与 Worker 堆（`useZoomClarityController` 在标签页回前台时递增 `canvasKey` 重建 `<canvas>` 以自愈后台 `WEBGL_lose_context`）。
2. **两段式空闲回收（`src/composables/useTileUpscaler.ts`）**：退出放大、画页离屏或画布卸载时仍立即驱逐 2× GPU 纹理，但对 Worker 改调 `upscaler.markIdle()`——先取消在途任务并在 **30s**（`IDLE_SESSION_RELEASE_MS`）宽限期内保活温热 ORT 会话，到期再发 `{ type: 'release' }` 并进入 **30s**（`IDLE_WORKER_TERMINATE_MS`）自动 `worker.terminate()` 倒计时；仅用户显式切离 `'ai'` 档时立即调用 `upscaler.releaseSession()`。
3. **零空闲 VRAM 驻留的有界内存压缩 Blob LRU（`src/utils/srResultCache.ts`）**：Worker 拼接完成后先零延迟回传 `ImageBitmap`，仅在未被取消且无后续排队任务时异步执行 `OffscreenCanvas.convertToBlob()`（优先 WebP `q0.92`；若 Safari 回落 PNG 且体积 `> 2 MiB` 则探测切换 JPEG `q0.92`）回传主线程有界内存 LRU（桌面 **24 MiB / 16 页**，粗指针移动 **10 MiB / 6 页**），空闲态 VRAM 恒为 0，再次放大同页可经 `createImageBitmap()` 瞬时复现；缓存键绑定会话身份、归一化画页 URL（剥离 `?retry=` 保留 `?v=`）、自然宽高、裁剪覆盖区与模型 URL，并订阅 `onSessionReset()` 在登出/401/切号时同步清零（未认证态跳过读写）。
4. **~28 MB ORT `.wasm` 按需 Cache API 持久缓存与初始化失败自愈（`src/workers/tileSrWorker.ts`）**：仅在首次启用高清修复时将 `.wasm` 同源拉取并校验 `\0asm` 魔数后与 `.onnx` 共同持久化至 `comic-shelf:sr-models:v2`（仅在 `InferenceSession.create()` 校验通过后落盘防投毒），初始化通过 `ort.env.wasm.wasmBinary` 直传并在 `finally` 立即置 `undefined` 释放 JS 堆引用（保留对象式 `{ wasm }` `wasmPaths` 兜底）；若首次 WASM 初始化失败触发 ORT 模块级永久失败闩锁，除驱逐坏缓存外透传 `fatalWasmInit: true`，由主线程 `useTileUpscaler.ts` 立即终止 Worker 供下次重试重建自愈（不清空 `supportsWebGpuF16()` 探测缓存，详见 PITFALLS #198）；`useOfflineStorage.ts` 同步扣除 `comic-shelf:sr-models:*` 桶（以 `Blob.size` 避免把 28 MB 拷贝进 JS 堆），防止模型与 WASM 体积误算入封面离线存储。
5. **清晰度偏好按用户命名空间隔离（`src/composables/useZoomClarity.ts`）**：`CLARITY_STORAGE_KEY`（`comic-shelf:zoom-clarity:v1`）开启鉴权后按 `:userId` 命名空间隔离（`getClarityStorageKey`），未认证及 `direct:` 单本沙箱仅维持内存态不落盘，并绑定 `onSessionReset` / `onAuthSuccess` 同步清场与重水合。

## 否决的备选方案（Lock-in）

以下方向经实测与架构核查明确否决，后续迭代不再重复讨论：

| 否决方向                                                                            | 核心否决依据                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AVIF 存量迁移 / 增量懒转码**                                                      | `q65` 损失 6%–23% 边缘能量致密字与网点失锐，`q75` 令 JM WebP 倒涨 +1%～+19%，`libaom`/`dav1d` 编解码慢，且破坏 `imsearch`、`source_image` 校验并造成 JM 三次有损（维持 [ADR 0012](./0012-dual-format-incremental-webp-cover-cache.md)）。                                   |
| **渐进式分层编码 AVIF**                                                             | Safari / WebKit 不支持分层解码，Pillow 12.3.0 未暴露接口，且体积增加 10%–25%。                                                                                                                                                                                              |
| **CSS `image-rendering`（`pixelated`/`crisp-edges`）**                              | 最近邻上采样导致有损漫画斜笔画锯齿断裂、放大 DCT 噪点与网点摩尔纹。                                                                                                                                                                                                         |
| **SVG `<feConvolveMatrix>` / Canvas2D CPU 卷积**                                    | 无局部钳制的线性高通会放大白晕与网点，Safari Retina 存在亚像素核错位，CPU 卷积阻塞主线程。                                                                                                                                                                                  |
| **Anime4K（WGSL CNN）**                                                             | 面向彩色赛璐璐动画训练，在黑白漫画上抹糊半调网点并粘连密排 CJK 小字笔画。                                                                                                                                                                                                   |
| **Rust / WASM ML 运行时（`burn`/`candle`/`tract`/`ort`/PyO3）与 `migrate-to-rust`** | 仓内已锁定 `onnxruntime-web@1.31.1`（零新增 WASM 运行时）；后端为薄 I/O 胶水，`#![forbid(unsafe_code)]` 与 GPU/FFI 冲突。                                                                                                                                                   |
| **`nsh` Rust/WASM 前端架构**                                                        | 其 Web 后端放弃浏览器原生 CSS 布局（改用 Taffy 绝对定位）并附带 1.1–1.4+ MB Brotli WASM 税，且 Web 端无 WebGPU、无 `GpuView`、无原生图片缓存池、无 Canvas 像素滤镜，对清晰度与超分零增益（仅吸收其 5 项浏览器 GPU/Canvas 工程实践；`nsh` 仅在未来独立原生客户端场景另议）。 |
| **`html-in-canvas`（`<canvas content="drawable">`）**                               | 仅 Chrome / Edge 157 支持，Safari / iOS 27.3+ 不支持，违背双引擎基线；B1/3A 处理光栅 `<img>` 像素无需经由 HTML 重绘，B2 保持原生 DOM + `AppPopover`（`popover="auto"`）更锐利且全端一致。                                                                                   |
| **3B 服务端 GPU / 离线超分（本周期裁撤）**                                          | 当前宿主机为无独立 GPU 的 Intel N5050，构建服务端超分管线无即时算力收益；保留上述 `DATA_DIR/enhanced/` 独立根目录红线供未来硬件升级时遵循。                                                                                                                                 |

## 影响、风险与交付门禁

- **正面收益**：
  - B1 纯前端零后端依赖、上线即对全库低清与 JM 二次有损本立竿见影；
  - B2 在不增加生产必选依赖的前提下，为已提取 OCR 的疑难小字本提供 100% 锐利可复制对白；
  - 3A 复用了仓内既有 `onnxruntime-web`（与封面立体鉴赏共用单份 ~27.4 MiB 去重 WASM）、分包、Workbox 忽略表与静态 MIME 基础设施，零服务端 GPU 门槛，自身仅净增 ~1.5 MiB 前端静态产物（1.40 MiB 权重 + Worker 分包），不新增任何后端 Python 依赖。
- **关键风险与缓解**：
  - **模型体积与开源许可合规**：3A 引入的 2× 漫画 SPAN 权重须在入仓或自托管前核验许可证与 `AGPL-3.0-or-later` 兼容性，并严控体积 `≤ 4 MB`；
  - **移动端显存与热稳定性**：通过 256×256 静态 Tile（2–4 块）、视口像素硬钳制、角像素白屏探测、Worker 隔离与显式 `dispose`/`canvas.width = 0` 守住 `< 100 MB` VRAM 与 16.7 MP 安全红线；
  - **端到端回退与权限回归**：每阶段交付须覆盖 WebGPU 不可用 → WebGL2 → 原生 `<img>` 回退、`<canvas>` 节点替换、B2 隐藏本 404 / 访客与单本直达限流单测。
- **交付门禁**：
  - 前端每阶段：`vp check --deny-warnings`、`vpr type-check`、相关 `vp test src/__tests__/<Target>.spec.ts`；涉及结构性 UI 变更（`ReaderZoomBar.vue`、`ReaderSettingsPanel.vue`、B2 浮层）须经独立子代理评审并按 `docs/agents/ui.md` 落盘快照至 `.impeccable/critique/`；
  - 后端 Phase 2（B2 `/bubbles`）：`vpr check:py` + `vpr test:py`（严禁直接裸跑后端测试污染书库）。
