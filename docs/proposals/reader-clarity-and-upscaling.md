# 纸间 · 阅读器清晰度增强与 AI 超分提案（Track B / C 交接文档）

> **用途**：供新会话以 `grill-with-docs`（`grilling` + `domain-modeling`）围绕第 5 节决策树逐项拍板，按门禁沉淀 [GLOSSARY.md](../../GLOSSARY.md) 领域术语与 `docs/adr/0042-*.md`，再进入实施。
> **状态**：Proposal（只读调研与架构交接，尚未进入实现） · **日期**：2026-12-04
> **前置基线**：Track A（阅读器渲染管线优化）+ Track D（AVIF 直通与安全加固）已落盘 `main`（`fcccc045` → `77071f4f`）。

---

## 1. 背景与已落地基线（Track A + D）

### 1.1 本地真库抽样与“越放大越糊”根因

对本地书库 `backend/data/library/` 的只读抽样（50 部本子，总计 1,139.57 MiB；正文 `pages/` 占 89.0%，**0 PNG / 0 AVIF，100% 已为有损源图**；`thumbs/` 89.54 MiB、`covers/` 32.30 MiB）：

| 来源        | 样本规模与格式        | 宽度分布（min / p25 / med / max）                  | 码率与物理退化特征                                                                                                                                                         |
| ----------- | --------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `copymanga` | 204 张（100% JPEG）   | **29%（23/80）≤ 900px**（566 / 891 / 1000 / 1500） | bpp 0.58–4.21，~75% 黑白页，密排繁体汉字/假名仅 10–14px                                                                                                                    |
| `picacg`    | 70 张（100% JPEG）    | **29%（20/70）≤ 900px**（650 / 900 / 950 / 1672）  | bpp 0.88–3.10，~70% 黑白页，8×8 DCT 振铃与 4:2:0 彩字劣化                                                                                                                  |
| `jm`        | 1,793 张（100% WebP） | 910 / 960 / 1280 / 3000（中位 1280×1806）          | **bpp 最低压至 0.24（中位 0.91）**，且 `backend/app/providers/jm.py` 经 `JmImageTool.decode_and_save()` 以 Pillow 默认 WebP q80 完成**二次有损解扰**，细笔画与密字涂抹明显 |

- **为何 [ADR 0038](../adr/0038-page-zoom-high-dpi-raster-separation.md) 后仍感发糊**：ADR 0038 已消除 CSS `scale(2.5)` 拉伸 1× GPU 纹理的假性模糊；残余发糊来自**源图欠采样 + 压缩伪影**在 2× Retina / 3× iPhone 叠加 2.5× 放大后的 **3×–5× 线性上采样**（把 1–2px 边缘拉宽成 4–8px 灰雾，并与 1.5–3px 周期半调网点产生摩尔纹）。
- **生产 `.ocr.json` 现状**：本地开发库有 1,764 份 PP-OCRv6 伴生资产，但**生产环境默认 0 份 `.ocr.json`**（按 [ADR 0041](../adr/0041-ocr-file-extraction-boundary.md) 属可选离线提取）。因此 Track B 必须解耦为**零 OCR 依赖的 B1** 与**渐进增强的 B2**。

### 1.2 目标浏览器基线与架构硬约束

- **双引擎基线**：**Chromium 139+ 与 Safari / iOS 27.3+（显式不考虑 Firefox）**。WebGPU（含 `shader-f16`）、WebGL2、`scroll-timeline`、`view()`、`scrollend`、`content-visibility` 均双引擎就绪。
- **不可破坏的不变量**（见 `AGENTS.md`、[frontend.md](../agents/frontend.md)、[PITFALLS.md](../PITFALLS.md)）：
  1. 常态瀑布流/单双页画卷严禁整体替换为 `<canvas>`，保留原生 `<img>` 解码缓存与常驻骨架注水窗；
  2. 严禁覆写 `backend/data/library/` 下的 `pages/` 原图与 `remote.json`（摄取清单永久伴生）；
  3. 生产基础镜像保持轻量（`python:3.14-slim` 零 torch/Rust，见 PITFALLS #168）；
  4. **`src/views/ReaderView.vue` `<script setup>` 现为 224 行**（按新版 `AGENTS.md` 不变量 4 移除 4 处 `// prettier-ignore` 后，距重编排视图硬上限 `≤ 250` 行仅余 **26 行**，且严禁再以 `// prettier-ignore` 压行）——Track B/C 全部新状态与逻辑必须下沉至 `src/composables/` 或独立子组件。

### 1.3 Track A + D 已落地基线（Commits `fcccc045` → `77071f4f`）

| Commit     | 已就绪的前置能力（供 Track B / C 直接复用或遵守）                                                                                                                                                                                                                                                                                        |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fcccc045` | `PageRecord` 新增可选 `w` / `h`（惰性读头 + EXIF 校正 + `save_fetched(refresh=True)` 保留）；抽离共享 `is_avif_bytes` 魔数嗅探直通。                                                                                                                                                                                                     |
| `1cf88b06` | `usePageZoom.ts` 拖拽/滚轮平移改为 rAF 直写活动页 `--pan-x` / `--pan-y`（零 O(N) VDOM 重渲染）；`ComicPageImage.vue` 落地代际校验 `img.decode()`；`useReaderNavigation.ts` 落地 URL 键控有界 LRU 预解码池；缩放锁定态禁用邻页 `view()` 动画。                                                                                            |
| `28dd64a7` | `reconcile_cached_pages` 存量宽高回填；隐藏本 `Cache-Control` 边界加固；`imsearch` AVIF 搜图内存转码。                                                                                                                                                                                                                                   |
| `a050c167` | 预解码池网络拉取与 2 路并发 decode 解耦；`usePageZoom.ts` 切本自动重置、坐标有限值防卫与游离 DOM 丢弃；条漫统一 `contain: layout style`。                                                                                                                                                                                                |
| `77071f4f` | `src/components/reader/ReaderViewport.vue` 在 `.reader-scroll.is-zoom-locked .reader-spread` 强制 `content-visibility: visible !important; contain: none !important`，根除条漫 `contain: layout` 遮挡 `z-index: 20` 放大页；`imsearch` AVIF 搜图加 16MP / 8192 边上限 + 并发槽/IP 令牌桶限流；切本/切话同步 `preloadAround.cancel?.()`。 |

- **给 Track B / C 的关键接口启示**：
  1. 缩放沙箱层叠上下文已通过 `.reader-spread:has(.page-frame[data-zoomed='true'])` 按单屏精确解除（外层 `.comic-page-image` 继承 `min-height` 且释放 `contain`），屏外画页保持渲染隔离，B1/B2/C 覆层可安全挂在 `.page-frame[data-zoomed='true']` 内；
  2. `usePageZoom` 平移已脱离高频响应式 `panOffset`，**Track C 3A 必须订阅平移落定钩子（`pointerup` / 去抖 `panEnd`）**，不可 watch 高频坐标；
  3. `PageRecord.w / h` 已随详情接口下发，B1/B2 无需等图片解码即可预判 `w <= 900px` 低清源图。

---

## 2. 已否决方向与实测依据（防新会话重复讨论）

| 否决方向                                               | 实测 / 代码证据与核心否决原因                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 结论与边界                                                                                                                                                                                                 |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AVIF 存量迁移 / 增量懒转码**                         | 真库压测：`q65` 损失 **6%–23%** 拉普拉斯边缘能量（`EdgeMAE 4.0–7.0`，禁 CDEF/restoration 仍无解，密排汉字与网点失锐）；提至 `q75` 后 JM WebP **体积倒涨 +1%～+19%**；`libaom` 单核 1.2–1.3s/页，`dav1d` 解码比 `libjpeg-turbo` 慢 2.6–5.9×；无损 AVIF 比无损 WebP 大 17%–21%。三重耦合雷区：① `scripts/reindex.sh` 调 `imsearch add` 默认 `--suffix jpg,png,webp` 且容器 OpenCV 缺 libavif，`.avif` 会被以图搜图静默丢弃；② 原地转码破坏 `backend/app/ocr/assets.py` 的 `source_image`（`size`/`mtime_ns`）校验令存量 `.ocr.json` 过期，双文件并存则触发 `ocr/files.py` 伴生冲突；③ JM 原图已是二次有损，再转 AVIF 沦为三次有损。 | **否决**（确认 [ADR 0012](../adr/0012-dual-format-incremental-webp-cover-cache.md)）：`pages/` 保持 100% 原图直通，`covers/` & `thumbs/` 保持 WebP q80，仅构建期静态插画 `public/loading-*.avif` 用 AVIF。 |
| **渐进式分层编码 AVIF**                                | **Safari / WebKit 不支持**分层 AVIF（违背双引擎基线，退化为整图解完才绘）；Pillow 12.3.0 `AvifImagePlugin` 未暴露 `extraLayerCount`；额外增加 **+10%–25%** 体积；本地优先架构已有 360px WebP 缩略图 + `immutable` 缓存。                                                                                                                                                                                                                                                                                                                                                                                                          | **硬否决**。                                                                                                                                                                                               |
| **CSS `image-rendering`**                              | `pixelated` / `crisp-edges` 上采样退化为最近邻锯齿，令有损扫描斜笔画断成阶梯、放大 DCT 噪点并诱发网点摩尔纹失控。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **否决**。                                                                                                                                                                                                 |
| **SVG `<feConvolveMatrix>` / Canvas2D 卷积**           | 线性高通 USM 无局部钳制，同步放大白底黑字振铃白晕与细网点；Safari Retina 存在亚像素核错位及 ADR 0038 展开掉帧隐患；Canvas2D CPU 卷积阻塞主线程数十至百毫秒。                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **否决**（不作主力）。                                                                                                                                                                                     |
| **Anime4K（WGSL CNN）**                                | 面向彩色赛璐璐动画视频训练，在黑白漫画上将半调网点误判为噪点抹糊/花屏，`DarkLines`/`ThinLines` 令密排 CJK 小字笔画粘连畸变。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **否决**。                                                                                                                                                                                                 |
| **Rust / WASM（`burn`/`candle`/`tract`、`ort`/PyO3）** | ① Track A 属 DOM/CSS/合成器管线，WASM 无法直操 DOM 且强行自解码入 Canvas 违背前端不变量；② Track C 3A 仓内**已安装 `onnxruntime-web@1.31.1`**（复用 0 KB 额外 WASM），Safari WebGPU 瓶颈在 Metal VRAM 而非 JS 调度，引入第二套 Rust ML 运行时净增包体且缺 `wasm-pack` 构建链；③ Track C 3B >95% 耗时在 C++ CUDA/cuDNN 内核，复用 `.venv-ocr`（`onnxruntime-gpu`）与 Rust `ort` 耗时差 <1%，不破坏 `<300 MiB` 轻量镜像。                                                                                                                                                                                                           | **原则否决**；**唯一例外**：无 NVIDIA CUDA 的 Intel/AMD 核显 NAS 若需本机 GPU 超分，仅此时评估预构建 **C++ `ncnn-vulkan` Sidecar**（传 `/dev/dri`，非 Rust）。                                             |
| **`migrate-to-rust` 技能**                             | 专为遗留 C/C++/Fortran/CPU 密集代码向 `#![forbid(unsafe_code)]` Safe Rust 等价迁移设计；纸间后端为轻量 I/O 胶水（重活已在 Pillow/SQLite/ORT 原生库），且禁 `unsafe` 与 GPU/FFI 冲突。                                                                                                                                                                                                                                                                                                                                                                                                                                             | **跳过**。                                                                                                                                                                                                 |

---

## 3. Track B：清晰度快速增强（拆分为独立 B1 / B2）

因生产环境默认无 `.ocr.json`，Track B 拆分为两条完全解耦的能力轨：B1 线上立即可用、零后端成本；B2 纯渐进增强，无 OCR 资产时完全静默。

### 3.1 B1：单本清晰度设置槽 + 缩放沙箱防振铃 RCAS（100% 纯前端，立即可用）

- **单本偏好槽与低清感知**：
  - 复用 `src/composables/useReaderSettings.ts` 的双轨架构（`globalSettings` + 上限 100 本的 `overrides` / `OVERRIDES_KEY`），新增单本级 `clarity` 偏好（默认 `off`），只对模糊本子按本开启，绝不拖累原生高清本。
  - `src/composables/usePageZoom.ts` 可读取 `PageRecord.w`（或 `img.naturalWidth`），对 `w <= 900px` 极低清源图提供温和档位或轻提示，避免盲目 `DEFAULT_ZOOM_SCALE = 2.5` 触发 5× 线性发虚。
- **ADR 0038 单页缩放沙箱内防振铃 RCAS**：
  - 仅在 `ReaderViewport.vue` 唯一激活的 `.page-frame[data-zoomed='true']` 内按需挂载单个 `<canvas>`，运行约 50 行零权重 **AMD FidelityFX FSR1 RCAS**（三级回退：WebGPU 优先 → WebGL2 兜底 → 原生 `<img>`），单帧 `< 1–3ms`；常态瀑布流/单双页保持 100% 原生 `<img>`。
  - **防白晕与网点保护**：利用 3×3 邻域 `[min, max]` 钳制压制振铃，并将漫画专用 `FSR_RCAS_LIMIT` 下调至约 **`0.10–0.125`**（低于默认 `0.1875`）、锐度控制在 **`0.25–0.40`**，显著改善 900–1280px 轻中度发软（如 JM WebP）且不炸密网点（物理上限：无法无中生有还原已糊死的 600px 笔画）。
  - **视口钳制防破 iOS 显存上限**：ADR 0038 将 `.comic-page-img-frame` 扩至 `w*2.5 × h*2.5`，长条漫或 3× DPR iPhone 极易突破 iOS Safari **~16.7 MP 画布上限**或 WebGPU **`maxTextureDimension2D`（8192）**。RCAS `<canvas>` 的 backing pixels **必须钳制在当前视口可见区（或 `min(naturalDim, maxTextureDimension2D)`）**，严禁按 `--zoomed-height * dpr` 分配全页画布。
  - **复用仓内 GPU 生命周期范式**：沿用 `src/components/CoverParallaxModal.vue` 的 `navigator.gpu.requestAdapter()` 探测、`defineAsyncComponent` 懒加载、`device.lost` 恢复/回退；退出放大态（`resetZoom`）或 `contentvisibilityautostatechange` 离屏时立即 `.destroy()` 释放纹理与缓冲。

### 3.2 B2：OCR 气泡矢量点读浮层（纯渐进增强，无 `.ocr.json` 时静默）

- **最高小字可读性 ROI**：面对 600px 糊死笔画的密排 CJK 小字，直接以系统矢量字体呈现识别台词可实现 100% 锐利且零触碰原图像素/网点。
- **线上无 `.ocr.json` 静默契约**：无伴生资产时不展示空开关、不报错、不要求全库补跑 OCR；一旦馆长对某部难读本子定向执行离线提取（`vpr ocr run --source <src> --id <id> --workers 4`），该本子立即逐页自动激活点读。
- **前端复用**：复用 `src/components/ReaderBubbleOverlay.vue` 既有 `diff(img, frame) === 0` 归一化百分比坐标系 `[ymin, xmin, ymax, xmax]`（随 ADR 0038 放大等比缩放）+ `src/components/AppPopover.vue`（Anchor Positioning），点击/悬停气泡在旁侧展示可复制矢量文本（按 `orientation: vertical | horizontal` 自适应排版，低 `confidence` 温和标注，**永不遮盖原画**）。
- **后端新端点与安全守卫**：
  - 建议新增轻量只读端点 `GET /api/library/{source}/{source_id}/pages/{index}/bubbles`（经 `_require_meta` 守住隐藏本隔离，优先按 [ADR 0041](../adr/0041-ocr-file-extraction-boundary.md) 有界读取 `2 MiB / 1024 气泡 / 8192 字符` 直读 `.ocr.json`，保留 `orientation`/`confidence` 及旁白；无伴生文件返回空列表）。
  - **必守两道红线**：
    1. **广告框过滤（ADR 0041）**：原始 `.ocr.json` 包含未过滤的广告、二维码与角落水印框，须复用 `backend/app/ocr/` 分类器在接口层过滤或标注 `ad`，避免把垃圾文字弹给读者；
    2. **访客限流与权限边界**：`backend/app/main.py` 目前仅对 `/file`、`/thumbnail` 施加访客 180P/min 令牌桶限流，而 `backend/app/routers/search.py` 的批量 `dialogue-context` 仅限馆长与 Machine Token；`/bubbles` 必须显式收口权限（仅限馆长，或对访客按单页接入限流防批量刮取整本台词）。

---

## 4. Track C：像素级 AI 超分（3A 端侧 vs 3B 后端 vs 混合）

当 B1 的防振铃锐化触及物理信息上限时，Track C 引入神经网络 2× 像素重建。模型筛选结论：黑白/密字漫画以 **`2x_MangaJaNai`**（服务端金标准）与轻量漫画微调 **`2x_SPAN`**（端侧首选，比 ESRGAN 快 5–10×）为主；`Real-CUGAN` 在黑白网点易糊成灰斑、高降噪会圆化小汉字，`Waifu2x` 已被代差超越，均作次选。

| 维度               | 3A · 端侧 WebGPU Tile 超分                                                   | 3B · 后端按需 / 离线超分                                                        | 混合方案（3A + 3B）                    |
| ------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------- |
| **核心模型**       | 轻量漫画微调 2× **SPAN**（FP16 `.onnx`，~2–4 MB）                            | **`2x_MangaJaNai`**（黑白网点/小字金标准）+ 彩色轻模型按饱和度分流              | 3A 放大即时预览 + 3B 离线/按需精修缓存 |
| **画质与网点保护** | 中高（真实重建笔画，局部裁剪降低背景误伤）                                   | **极高**（黑白半调网点与重压缩小字天花板）                                      | 兼得即时性与画质天花板                 |
| **延迟与端侧负担** | 2–4 块 `256×256` Tile 约 80–250ms（桌面）/ 250–600ms（iOS）；VRAM `< 100 MB` | 服务端 GPU ~0.3–1.5s/页；缓存命中后**端侧纯 `<img>`，0 算力 / 0 电量 / 0 发热** | 无缓存端侧兜底，有缓存秒开             |
| **后端算力依赖**   | **零**（低功耗 NAS / 无 GPU 主机通用）                                       | 需 NVIDIA GPU（`.venv-ocr`）或核显 NAS（`ncnn-vulkan` Sidecar）                 | 按部署环境渐进启用                     |

### 4.1 方案 3A：端侧 WebGPU 视口裁剪 Tile 超分

- **复用仓内既有基建（0 KB 新增运行时 WASM）**：
  - `onnxruntime-web@1.31.1` **已在 `pnpm-lock.yaml` 中**（经 `img-auto-parallax` 传递安装；若 `src/` 直接导入，显式升格为 `package.json` 直接依赖）；
  - `vite.config.ts` 已将其切分至独立 `parallax-runtime` 分包，且 Workbox 预缓存 `globIgnores` 已排除 `**/*.onnx`、`**/*.wasm`、`**/parallax-runtime*`；
  - `backend/app/main.py` 已注册 `.wasm`（`application/wasm`）与 `.onnx`（`application/octet-stream`）MIME；
  - 沿用 `CoverParallaxModal.vue` 的 `supportsWebGpuF16()` 探测 + 本地自托管权重 + Cache API 持久化（严禁静默访问外网 HuggingFace）。
- **防 iOS Safari 27.3 OOM 管线设计**：
  - **严禁全页/全注水窗自动推理**：全页 `1200×1800 → 2400×3600` 激活张量峰值达 500MB–1.5GB，极易触发 WebKit Jetsam 强杀；
  - **Zoom-Crop 静态 Tile 管线**：仅在 ADR 0038 放大态且平移落定后（订阅 `usePageZoom` 新增的 `panEnd` / `pointerup` 去抖钩子，配 `AbortSignal` 抢占取消），按可见视口裁剪 **2–4 块静态 `[1, 3, 256, 256]` Tile**（含 16–24px overlap 去接缝）走 `shader-f16` 推理，峰值显存压在 **`< 100 MB`**；每次推理完毕立即显式调用 `tensor.dispose()` / `buffer.destroy()`。瀑布流、单页、双页三模式逻辑 100% 统一。

### 4.2 方案 3B：后端按需 / 离线 `2x_MangaJaNai`

- **算力通道**：
  - **NVIDIA 算力机（首选）**：复用 `pyproject.toml` 与 `scripts/ocr.sh` 隔离的 `.venv-ocr`（`onnxruntime-gpu[cuda,cudnn]==1.30.0`），零新增构建链、基础镜像保持 `< 300 MiB`；按图像饱和度自动分流黑白漫画（`2x_MangaJaNai`）与彩色页模型。
  - **无 NVIDIA 的 Intel/AMD 核显 NAS（唯一例外）**：因 ONNX Runtime Linux Vulkan EP 支持弱，仅在此场景评估预构建 C++ `ncnn-vulkan` HTTP Sidecar（参考 [ADR 0002](../adr/0002-visual-search-sidecar-architecture.md) 与 `docker-compose.yml` `imsearch` 模式，透传 `/dev/dri`，需 `.param`/`.bin` 转换模型）。
- **不可逾越的存储与接口红线**：
  1. **缓存必须独立于 `backend/data/library/` 之外**：派生超分图**必须落盘于 `backend/data/enhanced/<source>/<source_id>/<profile>/<chapter>/<file>.webp`**（高质 WebP `q=92` 或无损 WebP），**严禁放入 `backend/data/library/` 内**——`scripts/reindex.sh` 递归执行 `imsearch add /app/data/library`（默认扫描 `jpg,png,webp`），且 `backend/app/imsearch.py` 的 `_PAGE_PATTERN` 仅匹配 `covers|pages|thumbs`，混入 `library/` 会直接污染以图搜图 Top-K 结果！
  2. **绝不覆写 `pages/` 与 `remote.json`**：守住 `AGENTS.md` 不变量 1、`imsearch` 索引稳定性与 `.ocr.json` `source_image` 校验。按需端点 `GET /api/library/{source}/{source_id}/pages/{index}/enhanced` 复用 `_lock_for_page` + 有界信号量防惊群（[PITFALLS.md](../PITFALLS.md) #53），并遵守隐藏本 `Cache-Control` 边界。
- **进阶协同（Bubble-ROI SR）**：当某页具备 `.ocr.json` 气泡框时，3A/3B 可仅对气泡框内约 15%–25% 像素做 2× 超分，推理提速 4–6× 且 **100% 避开背景半调网点**。

---

## 5. 新会话 `grill-with-docs` 决策树清单（待拍板项）

标注 `➡️` 为当前调研推荐默认，新会话按边界分轮确认即可：

1. **D1 · B1（防振铃 RCAS）交互入口、档位与低清感知**
   - 分支：仅放设置面板单本覆盖（`useReaderSettings` `overrides`） / 放大态悬浮胶囊旁加一键开关 / 两者联动；二态开关 vs 「关 / 柔和 / 清晰」三档；对 `PageRecord.w <= 900px` 低清本是否展示轻提示或提供可选倍率（如 1.8× / 2.5×）？
   - ➡️ 推荐：默认全库 `off` + 单本 `overrides` 持久化 + 放大态胶囊旁快捷切换；做「关 / 柔和（默认）/ 清晰」三档，不对低清本强行弹窗打扰。
2. **D2 · B2（OCR 气泡矢量点读）排期与权限边界**
   - 分支：与 B1 同轮实施 / B1 先上线、B2 独立迭代；`GET /pages/{index}/bubbles` 对访客通行证是「单页限流开放（接入令牌桶）」还是「仅限馆长」；广告框（ADR 0041）在接口层直接过滤还是标 `ad` 由前端折叠？
   - ➡️ 推荐：B1 先行（线上立即可用），B2 解耦跟进；接口默认过滤 `ad` 框，首版限馆长或对访客套用与 `/file` 同级的单页限流。
3. **D3 · Track C 部署路线（3A vs 3B vs 混合）与目标硬件画像**
   - 分支：纯 3A（端侧 WebGPU Tile）/ 纯 3B（服务端 GPU/离线）/ 混合；明确生产/自用宿主机是否具备 NVIDIA GPU、Intel/AMD 核显，还是纯无 GPU 轻主机。
   - ➡️ 推荐：无常驻 GPU 选 **3A**；有 NVIDIA 算力机优先 **3B（离线批处理低清本 + 单页按需修复）**，再视移动端延迟决定是否叠加 3A。
4. **D4 · Track C 模型选型、触发入口与 `backend/data/enhanced/` 治理**
   - 分支：3A 选定许可证合规的 2× 漫画 SPAN FP16 权重（≤ 4 MB，是否彩/黑白双权重分流）；3B 入口选「CLI 按低清阈值（中位宽 ≤ 950px）离线批处理」「阅读器单页高清修复按钮」或双入口；派生缓存目录采用手动按本清理还是带容量上限的 LRU 回收？
   - ➡️ 推荐：3A 单模型 ≤ 4 MB 本地自托管 + Cache API；3B 双入口并存，`backend/data/enhanced/` 独立配额并支持按本清理。
5. **D5 · 单页缩放沙箱共享契约（`usePageZoom` × B1 × 3A）**
   - 分支：是否由 `usePageZoom.ts` 统一暴露 `panEnd` 防抖钩子与可见裁剪矩形，让 B1（视口钳制 RCAS）与 3A（Zoom-Crop Tile SR）共享同一单页沙箱 `<canvas>` 管线（首帧 RCAS 即时清晰 → 平移落定后 Tile SR 升级），避免双画布叠加与重复上传纹理？
   - ➡️ 推荐：统一单页沙箱 `<canvas>` 契约，所有新状态与 GPU 资源管理下沉至独立 composable，严守 `ReaderView.vue` 重编排硬上限 `≤ 250` 行（现 224/250，禁 `// prettier-ignore` 压行）。
6. **D6 · 领域文档沉淀（`GLOSSARY.md` 与 `docs/adr/0042-*.md`）**
   - 分支：拍板后是否在 [GLOSSARY.md](../../GLOSSARY.md) 固化新术语（如「画页清晰度增强」「对白点读」「派生超分缓存」及 `_Avoid_` 禁用词），并按 `domain-modeling` 三重门禁沉淀 `docs/adr/0042-*.md`？
   - ➡️ 推荐：Track C 选型与 `backend/data/enhanced/` 独立根目录红线满足 ADR 三重门禁（难逆、缺上下文易污染 `imsearch`、真实权衡），应落盘 `docs/adr/0042-*.md` 并同步 `GLOSSARY.md`。

> **实施阶段交付门禁提醒**：遵守 `AGENTS.md`（`ReaderView.vue ≤ 250` 行重编排硬上限且禁 `// prettier-ignore`、`vp check --deny-warnings`、`vpr type-check`、相关 `vp test`、改 Python 跑 `vpr check:py` + `vpr test:py`、结构性 UI 变更跑独立评审并 `vpr critique write`、不改动 `backend/data/`）。

---

### 新会话开场 Prompt（可直接复制）

```text
请先激活 grill-with-docs 技能，阅读 docs/proposals/reader-clarity-and-upscaling.md（结合 AGENTS.md、GLOSSARY.md 与 docs/adr/0038、0041），不要重复讨论第 2 节已否决方向。直接围绕第 5 节决策树 D1–D6 分轮向我提问并给出推荐选项，全部拍板后再沉淀 GLOSSARY.md / docs/adr/0042-*.md 并制定分阶段实施计划。
```
