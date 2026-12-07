# 前端规则与阅读器行为（详细规则）

## 6. 前端文件地图

| 文件                                               | 职责                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/views/LibraryView.vue`                        | 书架视图编排：Hero / 导入 / 筛选工具栏 / 卡片网格                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/views/DiscoveryView.vue`                      | 发现页视图编排：分段榜单切换、分类筛选、榜单卡片网格与一键收录                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/views/ComicDetailView.vue`                    | 详情视图编排：封面流 / 元数据 / 操作栏 / 章节目录 / 页面索引                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/views/ChapterView.vue`                        | 章节子路由：某话章节头（本话缓存进度/重命名/删除管理）+ 该话 PageIndexGrid                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/views/CreateComicView.vue`                    | 自建图集工坊：单话/多章节多图拖拽暂存、PDF 智能分话预检确认、服务器路径导入、元数据与封面编排；路径说明含本地标识双轨（ADR 0027）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/views/ReaderView.vue`                         | 阅读器视图编排：模式切换、DOM 分屏挂载、HUD / 顶栏 / 设置面板接线                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/composables/useAuth.ts`                       | 访问鉴权与门禁状态机：Cookie/Token 会话、离线档案持久化、状态探测、`sessionKey`、`reauthenticating` 续登中态、同源跨标签页 `storage` 事件身份同步（含同步写回防回声守卫）、登录/认领/注销经 `skipUnauthorizedHook` 避开 401 循环、先清本地口令再透传吊销服务端会话及 `notifySessionReset` 跨身份清场联动                                                                                                                                                                                                                                                                                                               |
| `src/composables/useGuestPasses.ts`                | 访客通行证名册管理状态机：登记印发（共享 `creating` 并发锁）、Token 密钥换新、有效期延长、启停、设备踢除联动与忙碌态 `closeModal()` 守卫                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/composables/useDiscovery.ts`                  | 发现页排行榜状态机：双图源（禁漫 JM / 哔咔 PicAcg）模块化切换、分时段榜单拉取、分类过滤、收录状态追踪与 `onSessionReset` 会话清场                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/composables/useUploadQueue.ts`                | 受限并发批量上传队列控制器（3 路 Worker 并发、细粒度进度与取消支持）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/composables/useFileStaging.ts`                | 多图与画页/PDF 暂存：自然文件名数字排序、格式过滤（支持 allowPdf）、`useFileDialog` + `useDropZone` 聚合                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/composables/useLocalWorkshop.ts`              | 自建漫画工坊状态机：服务器本地路径扫描、白名单过滤、单话/多章节模式切换、PDF 双轨分话预览、路径导入封面不封顶、收录成功 toast（含 `display_id`）；空车号双轨分配见后端 ADR 0027                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/composables/useLibrarySync.ts`                | 书架筛选与流式分页协同：内存单例驱动、注册 `store.registerSyncOwner()` 防 `onAuthSuccess` 无筛选冗余拉取、首屏与离散筛选 0ms 立即并发拉取 `/api/library` + `/api/library/facets`（仅关键词输入 250ms 防抖，统一参数模型 `q`）、`onSessionReset` 清去重键与 `onAuthSuccess` 按当前筛选重拉及 SSE 跨端变动感知（0 路由写入，彻底释放顶栏导航原生调度）                                                                                                                                                                                                                                                                   |
| `src/composables/useLibraryFilter.ts`              | 书架检索与多维筛选：双轨自适应（小书库同步 / 万级藏书 Web Worker 卸载）、Scoped Field Search 字段限定过滤（/车号/作者/标签）、4 级相关度分层重排、标签频率统计、多模式排序、阅读状态单选三态与以图搜图映射                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/utils/libraryFilterCore.ts`                   | 书架多维检索与复合排序核心纯函数（主线程与 Web Worker 共享，弱引用小写缓存、四级相关度分层排序算法与自然拼音排序；支持 `all`/`title_id`/`id`/`author`/`tag` 范围对齐）                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/workers/libraryFilter.worker.ts`              | 书架海量检索专用 Web Worker 线程（常驻内存快照、接收微量查询参数、向主线程回传轻量 ID 数组）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/composables/useSearchCommands.ts`             | 快捷指令中枢与命令胶囊状态机：斜杠触发、模糊过滤、键盘选中、字段限定（/车号、/作者、/标签）与台词列表冻结                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/composables/useSearchHistory.ts`              | 搜索历史状态机：按用户命名空间端侧 `localStorage` 驱动（`comic-shelf:search-history:v1[:userId]`，鉴权身份切换/`onSessionReset` 即时隔离重载）、最多 8 条 LRU 淘汰、快捷指令徽标沉淀、防重复置顶、单条移除与一键清空                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/composables/useDialogueSearch.ts`             | 分镜台词全文检索状态机：短词防爆守卫、防抖请求与即时 Enter 执行、后台刷新非破坏防闪烁、**结果粒度是页不是气泡**（`bubble_count` 为候选池内命中数、`>1` 才显示）、直达时一次性带齐 `bubble_box`＋`bubble_boxes`＋`bubble_text`（编解码复用 `useReaderBubble`，两侧各封顶）                                                                                                                                                                                                                                                                                                                                              |
| `src/composables/useShelfState.ts`                 | 书架会话上下文记忆单例：跨路由纵向视口滚动锚定、展开批次、归档开闭、按用户命名空间隔离的端侧核心偏好持久化与跨标签页 `storage` 联动、`resetShelfFilters()` 单次合并落盘、单向 URL 深层水合（`hydrateFromQuery`）与直达分享链接构建（`buildShareUrl`）                                                                                                                                                                                                                                                                                                                                                                  |
| `src/composables/useReadingSession.ts`             | 阅读会话恢复状态机：画卷阅读中断记录、鉴权守卫与单本沙箱隔离、冷启动在读秒级接续直达与轻量提示                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/composables/usePaginationFold.ts`             | 画卷与书架分批折叠展开状态机：受控步进铺开（24页/12本）、60本安全刹车、显式余量徽印计算与平滑滚顶自愈                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/composables/useReaderRecommendations.ts`      | 阅读器末页接卷推荐：启发式元数据权重评分（同作者/同原作/共有标签/在读状态）与未读作品遴选                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/composables/useImageSearch.ts`                | 以图搜图状态机：文件上传、剪贴板粘贴、拖拽、置信度与状态管理                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/composables/useReaderData.ts`                 | 阅读器数据流与路由状态机：元数据拉取、`AbortController` 竞态取消、`onSessionReset` 清场与 `onAuthSuccess` 同身份静默续登原地重载（`reauthenticating` 期间保持 `loading` 防误踢回详情）、403/404 按当前用户精确驱逐 IDB 详情缓存（`deleteCachedComicDetail(..., reqUserId)`）、URL 同步与返回路径                                                                                                                                                                                                                                                                                                                       |
| `src/composables/useReaderPaging.ts`               | 阅读器分页与作用域：分组切片、全局/本地页码映射、跨话首尾探测与边界计算                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/composables/useReaderNavigation.ts`           | 阅读器导航与定位：多屏滚动定位、`spreadElCache`（`Map<number, HTMLElement>`）+ 直探/镜像 `el.children` + 局部邻域 + `binarySearchNearestIndex` $O(\log N)$ 回退（由 `watch(...)` 失效重建）、`scrollend` 经 `AbortSignal` 绑定生命周期防容器变更泄漏、直接调用 Baseline `image.decode()` 的有界 LRU 预解码池、进度计算、横向滚轮适配与跨话切换                                                                                                                                                                                                                                                                         |
| `src/composables/useReaderBoundaryOverscroll.ts`   | 纵向排版边界超拉跨话检测：边缘停留判定、滚轮阈值累积、切话冷却与触控上下拉手势追踪                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/composables/useReaderKeyboard.ts`             | 阅读器键盘与全屏：按键映射（翻页/切话/首末页）、`useFullscreen`、PiP 悬浮态主窗热键互斥与 ESC 还原                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/composables/useAutoTurn.ts`                   | 阅读器自动阅读状态机：离散翻页倒计时（支持自动跨话直至最终话末页、桌面悬浮阅览窗单页粒度续播与抽屉/完读页挂起）、页面可见性与弹窗/胶片轨挂起                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/composables/useReaderChrome.ts`               | 阅读器顶栏/HUD 延时隐藏与交互唤醒控制（PiP 悬浮态保持顶栏可用）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/composables/useReaderInteraction.ts`          | 阅读器交互状态机调度：聚合快捷键（`useReaderKeyboard`）、进度上报（`useReaderSync`）、画页放大与四档清晰度联动（`usePageZoom` / `useZoomClarity`，`activeComicKey` 同步绑定 `detail` 存在性兼容静默续登）、离开阅读器排程宽限期保活回收（桌面 60s / 移动 30s，重进即取消复用；切后台/pagehide/会话重置硬回收）、滚轮/边界触控映射、桌面悬浮阅览窗与自动翻页步进                                                                                                                                                                                                                                                        |
| `src/composables/useZoomClarity.ts`                | 阅读器按本隔离四档统一「画页清晰度增强」状态机（`off / soft / sharp / ai` 对应「关 / 柔和 / 清晰 / 高清修复」，按用户命名空间隔离 `localStorage` 键 `getClarityStorageKey` 且未登录/`direct:` 不落盘、独立 LRU 100 本不脱离全局排版、`onSessionReset` 清空内存与 `onAuthSuccess` 重水合、支持 `WebGPU + shader-f16` 能力探测与跨设备无感映射）                                                                                                                                                                                                                                                                         |
| `src/composables/useZoomClarityController.ts`      | 单页放大清晰度覆层画布控制器（`ZoomClarityCanvas.vue` 下沉状态机）：单飞渲染循环、Stage 1 RCAS 与 Stage 2 在途保活/0ms 缓存 UV 重投影、接入 `srResultCache` 内存压缩 Blob LRU 瞬时复现、退出放大/离屏/卸载走 `markIdle()` 保活温热会话（显式切离 `'ai'` 立即 `releaseSession()`）、切后台硬销毁回前台自动递增 `canvasKey` 重建 `<canvas>` 自愈、`clientWidth` 防入场动画误测与上下文丢失自愈                                                                                                                                                                                                                           |
| `src/composables/useTileUpscaler.ts`               | 端侧本机离线 2× 画页高清修复（ADR 0042 Track C 纯 3A）主线程调度器：`shader-f16` 轻探测缓存、自适应整页/视口规划、单飞抢占取消、逐块心跳续期看门狗、两段式空闲回收（`markIdle()` 保活温热 ORT 会话 30s → 到期发 `release` → 30s 后自动 `worker.terminate()`；显式切离 `'ai'` 立即 `releaseSession()`）、`onEncodedCache` 回调与 `fatalWasmInit` 首次 WASM 失败自动重建 Worker 自愈                                                                                                                                                                                                                                     |
| `src/utils/srResultCache.ts`                       | 端侧 AI 画页高清修复有界内存压缩 Blob LRU 缓存（桌面 24 MiB / 16 页、粗指针移动 10 MiB / 6 页，空闲态 0 VRAM 驻留）：按会话身份、归一化画页 URL（`URL.parse` 剥离 `?retry=` 保留 `?v=`）、自然宽高、裁剪覆盖区与模型哈希键控，绑定 `onSessionReset()` 登出与切号即时清零                                                                                                                                                                                                                                                                                                                                               |
| `src/utils/tileSrMath.ts`                          | 端侧 2× Tile 超分纯数学与切片拼接内核：自适应整页/15% 过扫描视口规划、`maxOutDim` 单边硬约束、原生高清 95% 短路、256×256 重叠网格切分、边界复制填充、整区纯黑白判定与单通道累加、$C^1$ 升余弦羽化与非有限值校验                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/workers/tileSrWorker.ts`                      | 端侧 2× Tile 超分 Module Worker：按需经 Worker Cache API（`comic-shelf:sr-models:v2`）同桶持久缓存自托管 1.40 MiB MIT `2x_ModernSpanimationV1.onnx` 与 ~28 MB `.wasm`（验 `\0asm` 魔数后经 `ort.env.wasm.wasmBinary` 直传并在 `finally` 置空释放堆引用，保留对象式 `{ wasm }` 兜底；会话创建成功后才落盘防缓存投毒，坏缓存自动驱逐，首次 WASM 初始化失败上报 `fatalWasmInit`）；首帧 `ImageBitmap` 零延迟回传后仅在空闲且无排队任务时异步 `OffscreenCanvas.convertToBlob()`（WebP q0.92 / Safari 大 PNG 转 JPEG q0.92）回传缓存 Blob；`subgroups`/`storageBufferCacheMode: 'simple'`、复用 NCHW 缓冲与 2:2 error-scope |
| `src/utils/rcasShaders.ts`                         | 漫画防振铃清晰度管线纯着色器源码与强度预设（WGSL / GLSL ES 3.00 数学逐项等价：5-tap Catmull-Rom + 漫画自适应 RCAS）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/utils/rcasRuntime.ts`                         | 共享 WebGPU / WebGL2 运行时：Stage 1 RCAS、Stage 2 位图直通与 0ms 缓存 UV 重投影、Safari WebGPU 传图回退、显式共享 `BindGroupLayout` 与异步管线、WebGL2 `texSubImage2D`/`WEBGL_lose_context`、源纹理驱逐、上下文互斥与防泄漏守卫                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/utils/rcasLifecycle.ts`                       | 画页放大 GPU/AI 运行时轻量探测、宽限期保活与硬销毁回收注册表：解耦 `ReaderView` 首屏包与重型 `rcasRuntime`/`useTileUpscaler` 的静态依赖，提供会话级缓存的 `supportsWebGpuF16()` 与共享 `isCoarsePointerDevice()`、`scheduleIdleZoomRuntimeCleanup`（桌面 60s / 移动 30s 宽限保活）+ `cancelIdleZoomRuntimeCleanup`（重进取消复用）及 `ensureZoomRuntimeHardTeardownHooks`（`onSessionReset`/`visibilitychange(hidden)`/`pagehide` 立即硬回收）                                                                                                                                                                         |
| `src/utils/canvasBackingGuard.ts`                  | 画布物理像素尺寸钳制、共享 `normalizeUvRect`、超大条漫局部上传规划、backing buffer 缩容迟滞（Hysteresis）与 iOS 16.7 MP 静默白屏探测记忆                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/utils/webgpuErrorScope.ts`                    | 主线程 `rcasRuntime` 与 `tileSrWorker` 共用的 WebGPU `'out-of-memory'` + `'validation'` 2:2 error-scope 执行包装器                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/composables/useReaderPip.ts`                  | 桌面悬浮阅览窗（Document PiP）生命周期：安全上下文探测、`DocumentFragment` 批量同步样式表迁移（含协议校验与无损 `<style>` 复制）、`openingPromise` 防重入、`isDisposed` 竞态关窗、响应式标题同步与主窗定位还原                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/composables/useReaderSync.ts`                 | 阅读进度防抖持久化（800ms）、跨标签广播、单本阅读排版偏好记忆与 `onSessionReset`/`onAuthSuccess` 卸载静默守卫（防登出/切身份卸载刷写旧进度或隐藏作品会话，瞬态 401 同身份静默续登自动恢复）                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/composables/useComicRatioPool.ts`             | 漫画会话级宽高比共享池：24 条 LRU 有界单例 Map，跨组件实时互通解码物理尺寸，提供 O(1) 瞬态定盘与防抖撑高                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/composables/useReaderCompletion.ts`           | 阅读器末页完读感知、接卷推荐算法计算、单本沙箱书目源头隔离与直达离开路由                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/composables/useChapterNavigation.ts`          | 详情/子路由章节导航：锁定章节、章节切片、24 增量渲染、「继续阅读」文案                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/composables/useChapterPageInfo.ts`            | 章节相对页码换算、跨话首尾探测、全局切话快捷键（`[` / `]`，含修饰键/长按防抖及基于 `[popover]:popover-open:not([popover="hint"])` 的精准展开态弹窗拦截，避免顶栏常驻关闭态 `[popover][role="dialog"]` 误拦）与切话跳转状态机                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/composables/useChapterManagement.ts`          | 章节重命名弹窗、删除章节二次确认与全局页码自愈、重新装订本话与在本话追加画页的状态机编排                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/composables/useComicDetail.ts`                | 漫画详情生命周期：`peekCachedDetail` 首帧同步水合、SWR 内存态占位、离线容错降级、`onSessionReset` 清场与 `onAuthSuccess` 同身份静默续登原地重载（`reauthenticating` 期间维持 `loading` 防白屏）、403/404 按当前用户精确驱逐 IDB 详情缓存与后台任务对齐                                                                                                                                                                                                                                                                                                                                                                 |
| `src/composables/useComicDetailActions.ts`         | 漫画详情操作编排：元数据刷新、漫画移除、阅读直达、返回书架与滚动记忆                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/composables/useLazyModal.ts`                  | 按需异步弹窗工厂（`defineLazyModal` + 单源错误提示 `MODAL_LOAD_ERROR_MESSAGE`）：收口 `defineAsyncComponent` + 失败回滚回调 + `finally { fail() }` 解除 `pendingRequest` 挂起                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/composables/useChapterCache.ts`               | 漫画全书与分话后台缓存轮询与进度状态编排：任务驱动按需轮询、页码 `cached` 就地对齐、`sessionEpoch` 与跨作品 `watch([source, sourceId])` 即时重置轮询与本地缓存锁                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/composables/useReaderSettings.ts`             | 阅读器设置全局状态单例持久化（VueUse `createGlobalState`）：单本覆盖字典按用户命名空间隔离 `localStorage` 键（`getReaderOverridesStorageKey`，未登录/`direct:` 不落盘），`onSessionReset` 清空内存与活跃作品、`onAuthSuccess` 重水合，查表均经 `Object.hasOwn` 护卫                                                                                                                                                                                                                                                                                                                                                    |
| `src/composables/useLastRead.ts`                   | 每部作品继续阅读页码持久化读写：本地 LocalStorage + SQLite LWW 时间戳双向对齐、防重读锁死、keepalive 与 pagehide 零延迟强制刷盘                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/composables/useToast.ts`                      | 全局轻量印章通知 Toast 状态机（支持 info / error / success 三态提示）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/composables/useOfflineStorage.ts`             | 端侧离线物理存储探测、纯封面轻量化度量（1000 张上限，扣除 `comic-shelf:sr-models:*` 超分模型/WASM 桶并通过 `Blob.size` 低堆拷贝计长）、旧桶静默自愈清理与 `clearIndexedDbRecords` 晚熟句柄自动关闭 / `deleteDatabase` 完成等待（移除过时 `indexedDB.databases()` 降级分支）                                                                                                                                                                                                                                                                                                                                            |
| `src/composables/useOfflineSync.ts`                | 客户端离线网络感知与记账对齐流水线：断网记账、联网自愈自动回写、`onSessionReset` 清场与 SWR 书架刷新调度                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/utils/compactDetail.ts`                       | 作品详情紧凑线缆 JSON 无损编解码器（ADR 0043）：在 `src/api/` 出口透明还原后端 `pages_compact`（`ext`/`cached`/`dims` RLE，100% 保留缺宽高与逐页异构宽高，配 `MAX_DECODABLE_PAGES` 封顶及畸形 `chapters_compact`/`cached`/`dims` 有限数与类型守卫）与 `chapters_compact`，并供 `offlineDb.ts` 落盘压实与向下兼容读取旧全量记录                                                                                                                                                                                                                                                                                         |
| `src/utils/chunkRecovery.ts`                       | 部署切换期静态分片（JS/CSS）404 自动自愈工具：挂载 Vite `vite:preloadError` 与 Vue Router `onError`，在线经内存锁 + 15s `sessionStorage` 冷却窗在存在 `reg.waiting` 时发 `SKIP_WAITING` 接管后重载，离线或冷却期内保留原始异常不死循环                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/utils/offlineDb.ts`                           | 端侧轻量 IndexedDB 引擎（`comic-shelf-meta` `DB_VERSION = 1`）：按 `${userKey}` 隔离键持久化书架快照/Facets 与 200 本 LRU 漫画详情（落盘自动经 `encodeCompactDetail` 压实、读取与过期 LRU 续期透明还原/自压实并经 `safeDecodeDetail` 隔离异步 `onsuccess` 坏记录异常防 Promise 挂起、向下兼容旧全量记录；`isCuratorUserKey` 门控跨租户回落与 `hidden_from_guest` 过滤、`deleteCachedComicDetail` 支持按 `targetUserId` 精准驱逐当前用户记录、直调 Baseline `durability: 'relaxed'` 松弛落盘、`openEpoch` 防清库后晚熟句柄泄漏）及带 `userId` 签名的严格离线操作队列                                                    |
| `src/utils/source.ts`                              | 全站图源元数据字典与映射工具集：图源全称、简称、印章、识别号前缀与外链单一真理源                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/composables/usePwaInstall.ts`                 | PWA 安装与独立应用视口检测状态机（`beforeinstallprompt` + Standalone）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/composables/usePwaUpdate.ts`                  | PWA Prompt 模式生命周期状态机：更新捕获、装订刷新与视口唤醒自愈探测                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/composables/useSystemEvents.ts`               | 任务驱动型系统事件流（SSE）与多标签广播（BroadcastChannel）：按需长连接编排、同时收敛 `chapter_cache_complete` / `chapter_cache_partial`、`localBroadcastData` 采用 `flush: 'sync'` 监听防同 tick 覆写丢广播、`sessionEpoch` 阻断 `disconnect()` 后在途对账与书架加载回写                                                                                                                                                                                                                                                                                                                                              |
| `src/composables/useIdlePrefetch.ts`               | 闲时意图预热与统一低优先级调度：`useIdlePrefetch` 与 `scheduleBackgroundTask` 合并收敛，优先 `scheduler.postTask({ priority: 'background' })` 并回退 `requestIdleCallback`/`setTimeout(fallbackDelay)`                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/composables/useIllustrationPool.ts`           | 全站看板角色与加载插画发现池：虚拟模块挂载、按需加载、缓存感知与随机防抖轮换                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/composables/useTouchDevice.ts`                | 全局共享的触屏能力探测（`(hover: none), (pointer: coarse)`）：`createSharedComposable` 收敛为单一 `matchMedia` 监听，供书架卡片等高频实例共用                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/composables/useCoverTransition.ts`            | 书架卡片与详情 Hero 共享封面形变（`comic-cover-active`）动态类名与过渡时机调度                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/composables/useBrandIcon.ts`                  | 品牌与动态多态矢量图标映射与解析器                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/composables/useLazyWebMCP.ts`                 | WebMCP 按需异步加载器：仅在宿主暴露 `document.modelContext.registerTool` 且鉴权就绪（非未登录、非单本沙箱）时动态 `import()` 工具模块，经 `waitForToolsUntil(promise)` 覆盖冷启动 `checking` 与异步加载全链路就绪通知，响应身份与写权限变动自动重挂与卸载清理                                                                                                                                                                                                                                                                                                                                                          |
| `src/composables/useShelfWebMCP.ts`                | 书架首页 WebMCP 工具注册：淘书检索、台词全文匹配、以图搜图、直达画页高亮、单本与批量收录（5s安全间隔串行/单例互斥防并发/单本隔离容错）、详情直达与随机翻阅（双轨鉴权防护）                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/composables/useComicDetailWebMCP.ts`          | 漫画详情 WebMCP 工具注册：阅读启动、全本/单话离线缓存调度、章节专注页切换、元数据获取、单本沙箱通行证签发与红心标记（双轨鉴权防护）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/composables/useReaderWebMCP.ts`               | 阅读器视口 WebMCP 工具注册：精准跳页、步进翻页（多步）、排版模式/分屏/日漫方向/无缝连续切换、缩放适配、自动翻页、气泡高亮、跨话切章与红心收藏                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/composables/useDiscoveryWebMCP.ts`            | 发现页 WebMCP 工具注册：官方排行榜拉取、周/月/日榜切换、图源切换、榜单详情与漫画收录（双轨鉴权防护）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/__tests__/testUtils.ts`                       | 前端通用单测工具集：`withSetup` Composable 宿主上下文注入挂载、Pinia 自动初始化与 `flushAsync` 助手                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/pwa.ts`                                       | PWA 与 SSE 系统事件流统一初始化入口                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/components/curator/GuestModal.vue`            | 馆长专属访客簿全屏模态：名册检视、设备抽屉、印发表单与凭证展示装配外壳（写操作在途期间锁定 `:prevent-close` 与标签切换）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/components/curator/guest/`                    | 访客簿模块化组件群：名册卡片（`GuestCard`）、凭据操作组（`GuestPassActions`）、设备抽屉（`GuestDeviceList`）、印发表单与凭据展示（`GuestSuccessVoucher`）与时间格式化                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/components/storage/`                          | 存储管理模块化组件群：头部卡片、PWA 装订、刻度槽与双级清理危险区                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/import/`                           | 收录面板模块化组件群：通用远端收录（`ImportRemoteTab`，参数化驱动禁漫/哔咔等）、本地自建（`ImportLocalTab`）与下载并发步进器                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/components/UpdateBanner.vue`                  | 纸间新卷本装订更新提示横幅（水墨胶囊悬浮卡片、沉浸阅读器自动避让）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/components/GateView.vue`                      | 全屏 Zero-DOM 门禁大门视图：反 DevTools 篡改哨兵与三态表单编排外壳                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/components/gate/`                             | 门禁模块化表单群：初始口令表单、首访认领自设 PIN 表单、已认领 PIN 验证表单                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/components/gate/GatePasswordInput.vue`        | 门禁口令输入分子：自动聚焦、密码显隐切换与回车提交契约单一真理源                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/form/FileStagingDropZone.vue`      | 画卷文件暂存区：自建漫画/追加/重装订拖拽投放与服务器路径扫描双模暂存（原生支持图片与 PDF 徽印及文件类型提示）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/components/Modal.vue`                         | 通用顶层模态对话框：基于 `<dialog>` Top Layer 与焦点圈闭，支持声明式 `commandfor`、内嵌 `popover="auto"` 展开时 `Escape` 优先放行防穿透（不误拦 `popover="hint"`）、焦点自动返还、`preventClose` + `beforeunload` 锁定、防穿透微弹反馈与子表单安全防护                                                                                                                                                                                                                                                                                                                                                                 |
| `src/components/SegmentedTabs.vue`                 | 典藏分段选项卡：支持泛型 `TabItem<T>`/字符串、静态自定义属性 CSS Anchor 胶囊滑块（零 `<style> v-bind()`）、左右/Home/End 键导航与多尺寸                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/components/AppButton.vue`                     | 通用典藏按钮：7 变体（`primary`/`secondary`/`ghost`/`soft`/`danger`/`success`/`text`，纸间/暗室）；禁用/加载态 `RouterLink` 降级 `span`、`<a>` 剥离 `href` 且均保 `role="link"`/`aria-disabled="true"`/`tabindex="-1"`（启用态无 `role`）；`target="_blank"`（大小写无关）合并去重 `noopener noreferrer`                                                                                                                                                                                                                                                                                                               |
| `src/components/AppChip.vue`                       | 通用微件胶囊：多态无障碍渲染（`<span>` ⇄ `<button aria-pressed>`）、标签/筛选/计数/删除单一真理源                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/components/AppIcon.vue`                       | 零分支矢量图标分发器（基于 `<component :is="ICON_MAP[name]">` 动态渲染）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/components/icons/`                            | 纸间统一矢量图标集（`BaseIcon.vue` 底座 + 23 个原子 `Icon*.vue` 组件）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/components/AppTooltip.vue`                    | 现代声明式轻量气泡提示组件（`popover="hint"` + 作用域插槽 `triggerAttrs` 透传 `aria-describedby`、`toggletip` 点击/触摸模式并在不支持 `hint` 的引擎自动降级 `popover="auto"`、`lazy` 首次打开后经 `hasOpenedOnce` 保留 DOM 以完整播放纯 `:popover-open` + `allow-discrete` 退场过渡、静态自定义属性 CSS Anchor 与悬停安全桥，零 `<style> v-bind()`）                                                                                                                                                                                                                                                                   |
| `src/components/AppTextClamp.vue`                  | 统一文本多行自适应截断微件：行数预算约束、JIT 零首屏重排延时探测与 WCAG 悬停安全桥纸印气泡                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/components/AppProgressBar.vue`                | 统一典藏进度条微件：track/line/gauge 三态、GPU transform 驱动、心理学先快后慢拟真未定态及 `prefers-reduced-motion: reduce` 静置局部占位（`scaleX(0.35)`）                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/components/AppPopover.vue`                    | 现代顶层锚定交互浮层（通过 `commandfor` / `showPopover({ source })` 隐式锚点绑定免写 `anchor-name` / `position-anchor`、纯 `:popover-open` + `@starting-style` + `allow-discrete` 进退场过渡、已挂载时同步执行 `showPopover` 再 `emit('open')` 保证 `@open` 焦点/滚动立即生效、外层 `overflow: visible` + 内层 `.app-popover-body` 滚动隔离防裁切小三角、纯 CSS `@container anchored(...)` 碰撞翻转、`@position-try --popover-fit-comfort`/`--popover-fit-block` 高度封顶兜底与轻量失焦关闭）                                                                                                                          |
| `src/components/library/SearchCommandChip.vue`     | 朱砂印章式快捷命令胶囊：视觉前缀提示、独立关闭按钮与无障碍状态展示                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/components/library/SearchCommandMenu.vue`     | 斜杠快捷指令选择面板：Combobox 键盘导航、指令描述与分类高亮                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/components/library/SearchHistoryMenu.vue`     | 搜索历史最近搜索浮层：水墨纸质面板、快捷指令印章徽记区分、单条删除与 Listbox 键盘导航                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/components/library/DialogueSearchPopover.vue` | 台词检索结果浮层：一页一行的分镜卡片、高亮片段安全渲染、`命中 N 页 / N 处命中` 计数（候选池内下界，「至少」只写在 `title` 里）、直达阅读器锚定与读屏预期说明                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/components/StoragePopover.vue`                | 阅览室设备与离线存储管理浮层（3px平直刻度槽/分项账单/双级清理/两步确认）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/components/ReaderPassPopover.vue`             | 访客借阅证浮层：读者身份印章展开、专属阅读统计与平滑交还凭证退出                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/AppDropdown.vue`                   | 现代操作选单与选择器（无依赖 Top Layer + 键盘导航 + 无状态操作菜单模式 + `commandProps` / `triggerId` / `triggerAttrs` 绑定 + `ariaLabelledby` 组合当前值 id 朗读 + 展开态 `Escape` 拦截与关闭/选定焦点归还）                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/components/BackToTop.vue`                     | 正圆暖纸印章回到顶部微件（VueUse `useWindowScroll` 视口监听）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/components/CacheProgress.vue`                 | 实时缓存进度条与后台任务状态指示                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/ToastStack.vue`                    | 全局轻量水墨印章通知堆叠容器（挂载于根视口，自适应多通道 Toast 消息排队）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/components/detail/DetailActionBar.vue`        | 详情页主控操作栏：外露阅读（继续阅读/从第1页开始带在读二次确认）、缓存全部与编辑资料，并将分享/追加/刷新资料/分组管理/重新装订/高危移除按分组收入「更多」菜单；合并紧凑缓存进度摘要行                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/components/detail/EditMetadataModal.vue`      | 典藏资料与标签编排弹窗（实时修改标题、作者、4 张封面展示页码、标签增删、非本地多章节作品自动追更巡检周期配置，切换为对访客隐藏时 `await purgeCoverRuntimeCache()` 清除本地封面缓存）                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/components/detail/ChapterGroupsModal.vue`     | 单本章节分组管理弹窗（默认锁定主连载正文，按需勾选追加单行本等衍生分组，取消时二次危险确认并物理释放磁盘空间）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/components/detail/AppendPagesModal.vue`       | 画页增量追加弹窗（全源支持，追加至已有话或新建分话、复合文件名智能切分、支持网页上传/服务器路径）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/components/detail/ReplacePagesModal.vue`      | 画页重新装订弹窗（全源支持，支持整本重装订或单话靶向替换、复合文件名智能切分、重新装订防逃逸锁定与三层保护提示）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/discovery/DiscoveryCard.vue`       | 榜单漫画卡片：排名徽章、原站外链、分类胶囊与一键收录/在库直达                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/components/form/TagManager.vue`               | 交互式标签管理器（Chip 展示、Enter/空格添加、SVG 居中删除、对齐全馆聚合 top_tags 的热门快选推荐、支持可选 source 图源隔离）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/components/form/CoverIndicesPicker.vue`       | 4 张封面展示页码选定器（`v-for` 四槽、`maxPage` 默认不封顶、已知页数时 blur 纠偏）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/components/detail/ChapterIndex.vue`           | 章节目录整段：head + 分批卡片网格（首屏 24 话增量折叠、受控步进展开/收起、展开记忆）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/components/detail/PageIndexGrid.vue`          | 画页索引网格：平铺画页卡片流 + 末尾独立 +余 N 纸签折叠卡（单步主按钮），底部 `.page-sentinel` 统一承载展开全部与平滑回滚收整                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/components/detail/PageTile.vue`               | 单页索引独立画页瓦片：缩略图渐进呈现、多选/操作插槽与尾格余量徽印解耦                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/components/detail/ChapterCard.vue`            | 目录单卡：第一页封面缩略图（失败回落书脊）+ 序数/标题/页数 + 独立离线缓存操作按钮                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/components/detail/ChapterSwitcher.vue`        | 章节切换条（用于 ChapterView 内跳话）：48 话内全量横向 chips，超长连载自动切换为 ±16 邻域滑动窗口 + 纯 CSS `scroll(self inline)` 边缘渐隐（`mask-clip: no-clip` 渐进增强，零哨兵/零 JS），含异步切话键盘焦点还原与帧调度清理                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/components/detail/ChapterJumpPopover.vue`     | 超长连载章节切换条的快速跳话浮层（`> 48` 话挂载）：基于 `AppPopover` 原生 Top Layer，提供话号/标题关键词直达、百话分段、40 条渲染截断与展开                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/components/FavoriteButton.vue`                | 喜欢标记按钮（书架卡片 overlay，深浅色均维持暗室高对比度底衬与 `pointer: coarse` 44px 触控热区）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/ComicPageImage.vue`                | 每页图片渲染、T=0 `--page-ratio-num`/`--page-w` 防坍塌、同步 `img.complete` 缓存直出快路径、120ms CSS 防闪烁加载卡片（`contain: layout style`）与静默自动重试兜底                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/components/CoverCarousel.vue`                 | 封面轮播：基于物理中心点 JIT 居中计算、左右切换按钮、直接点击侧露卡片对齐与 `scroll-timeline` 封面流（原 `::scroll-marker` 指示点已因与「立体鉴赏」热区邻接易误触于 2026-12 退场并在 `docs/CSS_RADAR.md` 存档）                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/components/reader/ReaderViewport.vue`         | 阅读器画卷视口：三种排版模式（连续/竖翻/横翻）、静态 `--pages-per-view` 规则与 `<ReaderSpread>` 编排挂载                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/components/reader/ReaderSpread.vue`           | 阅读器单屏分屏薄组件：按分屏收敛 Props 与稳定事件引用隔离 `v-for` 重渲染边界（滚动时跳过 912+ 未变分屏），承载 `.reader-page`/`.page-frame`/`.quiescent-paper`、定高 `.page-footer`（0px 注水高度差）及 `ComicPageImage` / `ZoomClarityCanvas` / `ReaderBubbleOverlay`                                                                                                                                                                                                                                                                                                                                                 |
| `src/components/reader/ReaderChapterBanners.vue`   | 阅读器跨话悬浮横幅：话首「← 上一话」与话末「本话完 · 下一话 →」导航交互胶囊                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/components/reader/ReaderEndCard.vue`          | 阅读器末页结尾卡片：视口真实触达感知（`useIntersectionObserver`）、暗室响应式接卷推荐三联卡与双向离开出口                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/components/reader/ReaderFloatingPill.vue`     | 阅读器浮动画卷页标：条漫无缝拼接模式下的非侵入式页码浮标，滚动感应淡入淡出与 HUD 互斥避让                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/components/reader/ReaderFilmstrip.vue`        | 阅读器胶片预览轨抽屉：半透明磨砂横向微缩画卷，分屏组级光标、RTL 镜像流向、三阶梯抗抖防反弹、共享 `centerTile` 居中定位、移动端单行紧凑顶栏（`.touch-target` 扩热区与相邻间距防误触）与桌面鼠标拖拽漫游                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/components/reader/ReaderHoverPreview.vue`     | 阅读器画中画悬停气泡：瞬态定盘、未就绪极简页码胶囊渐进降级与左右 80px 刚性边界安全钳位                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/components/reader/ReaderPipWindow.vue`        | 桌面悬浮阅览窗（Document PiP Teleport 外壳）：顶底栏、热键分发、单页 `contain` + 模式同步切换动画、离散模式自动切换倒计时控制与末页完读推荐                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/components/reader/pip/`                       | 桌面悬浮阅览窗模块化子组件群：连续长卷视口（`ReaderPipContinuousStage`）、选话与快捷换书抽屉（`ReaderPipSwitcherPanel`）及通用书目条目卡片（`ReaderPipBookItem`）                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/components/reader/ReaderZoomBar.vue`          | 阅读器画页放大态底部悬浮控制条：还原视图、统一四档清晰度切换（关 / 柔和 / 清晰 / 高清修复）、瞬态模型载入/修复胶囊与常驻 `aria-live` 播报、≤900px 低清原图轻提示                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/components/reader/ZoomClarityCanvas.vue`      | 阅读器单页放大沙箱统一清晰度覆层画布（`defineAsyncComponent` 懒加载）：Stage 1 B1 RCAS 即时锐化 + Stage 2 整页/视口 2× 超分、内存压缩 Blob LRU 瞬时复现与 0ms 平移 UV 重投影、上下文互斥节点重建与离屏/退放即刻释放 2× GPU 纹理                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/components/reader/ReaderLoadingState.vue`     | 典藏 AVIF/WebP 呼吸微光加载组件（整本首屏与单页渐进式加载；插画采用 `loading="eager"` 无 `fetchpriority="low"`，确保可见加载卡即时呈现插画而非空白灰框）                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/styles/tokens.css`                            | 设计 token 与原生 CSS 样式体系（含全局 `@function --mix()`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/styles/main.css`                              | 全局 `@layer reset/base/components/utilities` 基座与共享样式原语（`.header-badge-btn`、`.gate-form`、`.import-form`、`.fold-card`、`.search-popover`、`.radio-card`、全逻辑属性 `.anchored-arrow`、`.reader-glass`、`.touch-target`、`.scrollbar-thin`、`.grid-2`、`.truncate`、`.line-clamp-*`、`.text-muted`、`.text-fit-shrink` 等）                                                                                                                                                                                                                                                                                |
| `src/stores/library.ts`                            | 书库 Pinia store（SWR 保持、静默回源、`sessionEpoch` 与 `querySeq`/`loadMoreAbortController` 分离防分页/跨身份竞态、`registerSyncOwner()` 避免 `onAuthSuccess` 双发拉取、后台缓存轮询与自动清理收录提示）                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/stores/settings.ts`                           | 下载并发与运行时设置 store                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## 6.4 书架状态记忆、单向 URL 水合与深层直达分享（SSOT & Deep-Link Sharing）

- **单一真理源（SSOT）与端侧核心偏好持久化**：
  书架检索关键词（`search`）、多标签集合（`activeTags`，上限 5 个）、只看喜欢（`favoritesOnly`）、阅读状态（`readingStatus`: all/reading/completed）、排序规则（`sortBy`）以及展开批次和滚动偏移量统一由 `useShelfState`（`createGlobalState` 单例）集中驱动。其中核心视图偏好（来源分区、排序模式、阅读状态与只看喜欢）通过 `useLocalStorage` 安全对象序列化落盘，PWA 进程重启或冷启动自动恢复上次使用偏好，搜索词与标签维持内存瞬态防丢失错觉。
- **阅读会话恢复（Reading Session Resume）与极端退出防丢**：
  读者在阅读器内未完读直接退出应用（如划掉杀后台或锁屏）时，由 `useReadingSession` 记录中断状态；总页数判定严格绑定全书拍平总页数（`detail.value.meta.page_count`），杜绝分话页数冒充全书导致翻页误判为已完读而失活；下次在移动端浏览器或 PWA 启动且处于根路径时，由系统偏好 `resumeOnLaunch`（默认开启）驱动直达上次在读画卷并弹出轻提示，读者主动点击返回书架离开则自动失活不打扰。冷启动恢复时通过 600ms 快速超时探针拉取服务端真实阅读断点（`api.getReadingProgress`），消除多设备阅览时的本地页码陈旧时差，异端读完自动自然完结，作品下架（404）或无权访问（401/403）自动清理幽灵会话，弱网与离线环境毫秒级降级使用端侧 LocalStorage 兜底秒开。结合原生 `keepalive: true` 与 `pagehide` 强制 flush，消除杀后台防抖丢进度风险；严密设立未认证前置守卫与单本沙箱隔离，杜绝越权恢复。作品进度基于秒级时间戳执行 LWW 双向对齐并消除 `Math.max` 重读锁死，阅读器切本时解耦清除上一本残余页码，杜绝跨本踩踏。书架默认「最近收录」排序采用独幅手边书置顶模式（最后翻阅的 1 部在读藏书置顶，其余全部藏书严格按 `imported_at DESC` 排布）。
- **杜绝高频 `router.replace`**：
  严禁在用户日常筛选、输入搜索词或切页过程中高频调用 `router.replace`。这彻底根除了 Vue Router 导航抢占抛出 `NavigationCancelled` 导致顶栏导航与页面跳转被意外中断的问题，保持低延迟交互响应。
- **单向只读水合（`hydrateFromQuery`）**：
  当用户通过外部直达链接、浏览器书签或在新标签页打开带参数的 URL（如 `/?tags=同人,全彩&status=reading`）时，`LibraryView` 仅在 `onMounted` 与 `activeSource` 切换时调用 `shelf.hydrateFromQuery(route.query)` 执行单向状态恢复，不反向回写路由历史栈。
- **按需深层直达分享（`buildShareUrl` + `useClipboard`）**：
  当存在激活的筛选条件时，`TagFilterBar` 工具条底部渲染筛选提示与「复制筛选链接」按钮。点击后由 `shelf.buildShareUrl()` 动态拼装非默认参数，通过 VueUse `useClipboard({ legacy: true })` 写入剪贴板并提示 Toast，实现便捷无缝的视图分享。

## 6.5 页面索引性能策略与全链路图片流水线闭环

### 架构流转图

```
                        ┌──────────────────────────────────────────────┐
                        │              远端 Provider 数据源             │
                        └──────────────────────┬───────────────────────┘
                                               │ (仅首次触发下载 1 次)
                                               ▼
                        ┌──────────────────────────────────────────────┐
                        │        本地磁盘解密持久化 pages/page_0001.webp  │
                        └──────────────┬───────────────────────────────┘
                                       │
                    ┌──────────────────┴──────────────────┐
                    ▼                                     ▼
      ┌───────────────────────────┐         ┌───────────────────────────┐
      │   详情页 / 章节子路由     │         │       沉浸式阅读器        │
      │       页面索引目录        │         │      ComicPageImage       │
      └─────────────┬─────────────┘         └─────────────┬─────────────┘
                    │                                     │
      • 360px WEBP 缩略图（~15KB）          • 本地磁盘原图 0 远端请求秒开
      • useIntersectionObserver             • 缇雅 30s 全长动图装订卡片
        (24 页/批增量懒展开)                  • GPU 硬件加速 opacity 交叉淡显
      • content-visibility: auto            • 视口外页面跳过渲染与 Paint
```

- 详情页页面索引**不要一次渲染全部**：`ComicDetailView` 与 `ChapterView` 默认只渲染前 24 个 tile（`CHAPTER_PAGE_STEP = 24`），
  滚动到 sentinel 自动加载下一批，并显示“已显示 X / Y 页”。
- tile 使用 `/pages/{n}/thumbnail`（360px JPEG，服务端懒生成并缓存），
  不要用 `/pages/{n}/file` 原图做缩略图。
- **分级渲染与隔离准则**：
  - 页面索引 tile、章节卡片、定高翻页模式（`vertical-paged` / `horizontal`）的 `.reader-spread` 以及胶片预览轨（`ReaderFilmstrip`）定尺寸 `.filmstrip-group`（悬停与聚焦时以 `:is(:hover, :focus-within)` 解除为 `visible` 防裁切阴影与焦点环，遵守 PITFALLS #7）使用 `content-visibility: auto`；所有 `vertical-continuous`（含无缝与非无缝）的 `.reader-spread` 统一仅用 `contain: layout style`，严禁 `content-visibility: auto` / `100dvh` 内在尺寸（见 PITFALLS #111）与 `contain: paint`（见 PITFALLS #7）；且 `.is-zoom-locked` 时通过 `.reader-spread:has(.page-frame[data-zoomed='true'])` 仅解除当前放大单屏的 `content-visibility` 与 `contain` 独立堆叠上下文，既避免放大态 `z-index: 20` 画框被兄弟页遮挡，又保留屏外其余画页的渲染隔离；
  - 书架卡片（`ComicCard`）：3D 扇形副封面采用交互延迟加载（鼠标 `pointerenter` / 非触屏 `focusin`，触屏不加载，见 PITFALLS #185；悬停预取带 90ms 防抖避免扫过卡片触发无效请求），`ComicGrid` 对首屏前 2 张卡（`index < 2`）赋予 `priority="high"`（`fetchpriority="high"`）聚焦 LCP、第 3–6 张（`index < 6`）赋予 `'eager'`、其余 `'lazy'`，初始仅请求主封面（12 本 = 12 个请求，降低 75% 初始并发）；**严禁使用 `content-visibility: auto`**（防 `contain: paint` 剪切 Hover 浮动与柔和阴影），改用 `contain: layout style` + `container-type: inline-size` 配合 **12 本/批增量渲染**。
  - 所有存在文本截断的按钮、下拉选择器（`AppDropdown`，全仓已 0 原生 `<select>` 并已清理 `.field-select`）、章节标题与元数据必须 100% 绑定原生 `:title` 属性，确保 a11y 与信息可读性。
- 页面索引虚拟化与渲染：性能优化坚守 thumbnail + 增量 DOM（`CHAPTER_PAGE_STEP = 24` + sentinel 按需加载），禁止为 tile 引入 Canvas 渲染层以防显存暴涨与无法复用原生图片解码缓存。
- **预热机制（Pre-warming）**：后台预缓存任务在拉取原图的同时仅预热官方封面与章节封面（不再逐页预压 `thumbs/` 页面索引缩略图，避免写盘放大与抢占主线程/缩略图信号量，详见 PITFALLS #193）；页面索引 360px 缩略图按需懒生成并受后端 `COMIC_SHELF_THUMB_CONCURRENCY` 门禁保护，进入阅读器可 100% 本地秒开。禁止在阅读器大图使用 LQIP（模糊马赛克底图）以防破坏纸质质感。
- **意图预热与即时元数据占位（Prefetch on Intent & SWR Hero Placeholder）**：
  - **意图预热（卡片与按钮）**：`ComicCard` 在 `pointerenter`（任意 `pointerType`，含触屏按下）/ `focusin` 时去重静默预热 `ComicDetailView.vue` 路由 chunk 与 `api.detail` 接口（写入 `useMemoize` 内存）；`DetailActionBar` 在悬停阅读按钮时同步预热 `ReaderView.vue`；
  - **SWR Hero 占位与边界守卫（消灭白屏/闪烁且杜绝假 0 页与误覆写）**：从书架跳入详情页时，初始调用 `createPlaceholderDetail(store.byId(source, sourceId))` 渲染 Hero 头部（真实标题、封面轮播与透传了 `auto_update_interval_days` 的元数据），使浏览器 View Transition 精准捕获 `comic-cover-active` 完成共享封面形变；同时 `useComicDetail` 暴露 `isPlaceholder` 与 `loadError`，占位期间 `ComicDetailView` / `ChapterView` 仅渲染中性加载骨架（失败且无 IndexedDB 真实离线副本时显式暴露报错与重试按钮，绝不渲染假 `0 页 / 已存档 0%` 章节卡），锁定写操作按钮防止「编辑资料」抹空简介与封面、阅读跳转不拼假 `?chapter=`，`MetadataPanel` 对未载入字段显示中性文案，`useReaderData` 仅对单话作品允许回退概要占位（见 PITFALLS #191）。

### 6.5.1 超大画卷常驻骨架与非对称迟滞注水视窗（Permanent DOM Shell with Hysteresis Hydration Window）

针对 900+ 页超长画卷/条漫（如 `tiya-frames`），避免同步挂载上千张图片导致的 1.1s+ 进场长任务、数百个 CSS 无限动画与 8GB+ 显存溢出，同时彻底规避全量 DOM 虚拟化引发的滚动抖动死锁：

1. **常驻 DOM 外层骨架与分屏重渲染隔离（Permanent DOM Shell & `<ReaderSpread>` Isolation）**：
   - 所有 `<section class="reader-spread">` 与 `<article class="reader-page">` 永久驻留 DOM 树，严禁动态 unmount 外层节点；每屏由独立的薄组件 `<ReaderSpread>` 承接（配命名稳定事件引用与按分屏收敛 Props），滚动切屏时跳过 900+ 未变分屏的重渲染；阅读器子树**严禁使用 `<style> v-bind()`**（已全仓清零），杜绝 Vue `useCssVars` 根级 `MutationObserver` 在高频注水/滚屏时引发 4,600+ 节点样式重算风暴（PITFALLS #195）；
   - 保证容器 `scrollHeight` 绝对恒定、每个 Spread 的 `offsetTop` 物理固定，彻底根除“卸载节点 → scrollHeight 瞬间坍塌 → 视口物理距离被动归零/错位”的连锁反应；
2. **非对称迟滞注水视窗（Hysteresis Hydration Window - `useReaderHydration.ts`）**：
   - 采用 **后向 30 屏 + 前向 15 屏**（单页基准）的非对称缓冲区，结合 VueUse（`useDevicePixelRatio`、`useNetwork`）进行设备与网络自适应（弱网 5/10 屏、高 DPR 移动端 8/15 屏、桌面高速宽带 15/30 屏），并按 `pagesPerView` 以 `Math.ceil(base / ppv)` 等比收敛并设保底（桌面保底 `5/8`、受限环境保底 `3/4`，避免 2/4 页拼屏显存翻倍；`bufferOverride` 不受影响）；
   - 读者向后滚动时，前向提前挂载并预加载图片；读者回头翻看已读画页时，后方全量驻留内存，零组件重挂、零重绘、零闪烁；
   - 逻辑完整收敛于 `src/composables/useReaderHydration.ts`，支持主画卷、画中画悬停预览（Hover Preview）与分卷缩略卷轴（Filmstrip）多场景复用；
3. **宽高比定盘、T=0 尺寸零坍塌与静默纸印占位符（Ratio Latching & Quiescent Paper）**：
   - 未注水页面渲染为无开销的 `.quiescent-paper`，静默展现页码水印，禁止挂载昂贵的插画池或 CSS 无限脉冲动画；非无缝模式下，注水页渲染定高 `.page-footer`（`height: var(--page-footer-h)` = `1.3125rem` + `margin-top: var(--space-2)` = `0.5rem`，合计 29px），未注水页（`.reader-page:not(.is-hydrated)`）通过 `padding-bottom: calc(var(--space-2) + var(--page-footer-h))` 精确预留等高页脚空间，消除脱水/注水切换的 29px 高度跳变（0px hydration delta）；
   - `pageRatios` 以非响应式 Map 记录已解码图片的物理宽高比并结合服务端元数据宽高注入 `--page-ratio`、`--page-ratio-num`、`--page-w` 与 `--quiescent-ratio`；连续模式 `fit="height"` 使用 `--_fit-max-h: calc(100dvh - var(--reader-chrome-h) - var(--reader-frame-pad-v))`（翻页模式 `--_paged-max-h` 再减 `var(--space-2) + var(--page-footer-h)`）与显式宽度 `width: min(100%, var(--page-w, var(--quiescent-w, 100%)), calc(var(--_fit-max-h) * var(--page-ratio-num, var(--quiescent-ratio-num))))` 打破 `width: auto` / `height: 100%` 的 T=0 循环依赖（根除未解码前坍塌成 71×40 的 CLS，见 PITFALLS #195），注水与脱水切换时容器几何 0 像素形变，且批量解码时零模板级联重算；
4. **程序化滚动互锁与长距离降级（Programmatic Lock & Scrollend Fallback）**：
   - 点击翻页、快捷跳页或自动切页时，`lockProgrammaticScroll` 静音被动的 `@scroll` 探测，切断震荡死锁反馈环；
   - 超过 5 屏的长距离跳转（如 Home/End 键）自动降级为 `instant` 即时跳转；仅 `smooth` 滚动挂载 `scrollend` 并在 `lockProgrammaticScroll` / `unlockProgrammaticScroll` / 超时回调 / `onScopeDispose` 清理残留监听，`instant` 严格不挂 `scrollend`（PITFALLS #158）；
5. **台词气泡绝对特权（Target Bubble Hydration Privilege）**：
   - 台词检索等跳转目标所在分组被赋予永久注水特权（$O(1)$ 顶层计算），即便远在视窗外也强制渲染，确保获得真实的 DOM BoundingClientRect 进行高亮贴合。

- **自动化回归保障**：由 `src/__tests__/useReaderHydration.spec.ts` 与 `e2e/tests/large-comic-reader-perf.spec.ts` 执行单元与端到端性能与稳定性检验。

## 6.6 多来源导航

- AppHeader 的导航不是写死的：启动时请求 `/api/providers`，渲染
  “全部” + 每个 provider 一个来源栏位。
- 目前 `01 禁漫`；以后接入哔咔，只要注册 provider 并提供 `short_label`，
  前端会自动出现 `02 哔咔`，数据目录会自动使用 `library/picacg/...`。
- 来源过滤通过路由 query 实现：`/?source=jm`、`/?source=picacg`。

## 6.7 多章节行为（章节目录 + 章节子路由）

- **模型**：`ComicDetail.meta.chapters[]`（`{id,index,title,page_count,start}`）描述多章节；
  `meta.pages` 永远是**全书拍平的全局页码表**，单章节 `chapters` 为空。
- **详情页（多话）只摆章节目录**：`ComicDetailView` 当 `chapters.length > 1` 时渲染
  `ChapterIndex`（目录卡片：该话第一页封面 + 序数/标题/页数），**不铺开几千页**；
  点某话进入章节子路由。
- **章节子路由**：`/comic/:source/:id/chapter/:chapterId` → `ChapterView.vue`，
  只渲染这一话的 `PageIndexGrid`（复用 24 页增量 + 章节前缀计数），头部带
  上一话/下一话 pager + `ChapterSwitcher` 跳话；目标话不存在/单章节时自动回详情页。
- **单话详情页零变化**：`chapters` 为空时 `ComicDetailView` 直接渲染全部
  `PageIndexGrid`（每页平铺），与旧版一致。
- **锁定章节**：`useChapterNavigation.setChapterById(id)` 从子路由进入时锁到某话；
  详情页单话场景 `activeChapter == null`，切片即全书。
- **页索引 tile 链接全局页号**：`PageTile` 的 `RouterLink` 仍是
  `/read/{全局页}`，因此点任意话的任意页都能进正确的阅读位置。
- **阅读器**：`ReaderView` 用 `currentPage`（全局页）在 `chapters` 里找所属章节，
  顶栏显示“第 X 話 · 标题”（`ReaderTopBar.chapter`）。
- **metadata**：`MetadataPanel` 多章节显示“共 N 话”，单章节显示“单话”。

## 6.8 多章节的跨话阅读与信息（T08/T09/T10）

- **跨话翻页（T08）**：`ReaderView` 读到某话末页时，底部浮现「本话完 · 下一话 →」横幅
  （`reader-chapter-next`，`--reader-*` token）；键盘 `N/n` 下一话、`P/p` 上一话。
  仍走 `goToPage(chapter.start)` 全局页码，跨话不重置任何设置。
- **章节条语义（T09）**：`ChapterSwitcher` chip 按 `data-state`（past/active/upcoming）区分，
  当前话显示「当前」徽标、已翻过的淡化；长标题 `text-overflow: ellipsis` + `title` 完整文案。
- **章节级缓存（T10）**：`ComicDetailView` 按 `meta.pages[].cached` 汇总每话本地页数，
  传 `chapterCache` 给 `ChapterIndex→ChapterCard` 显示「本地 N%」。
- **章节封面（T17）**：`ChapterCard` 封面走 `GET /chapters/{id}/cover` 服务端端点
  （池化在 `covers/chapters/`），不再是每话第一页的 thumbnail 端点。
- **危险操作**：移除本地不再占操作栏大按钮，收进「更多 ⋯」菜单 + `Modal` 强二次确认
  （需勾选「我已了解」），见 `DESIGN_NOTES §12`。
- **⚠️ composable 解构约束**：`useChapterNavigation` 这类带回传 Ref 的 composable，
  在 `ChapterView` 里必须**解构到 setup 顶层**再传给子组件/模板；直接 `nav.xxx` 不会自动
  unwrap，会触发 `ChapterSwitcher.findIndex is not a function` 且图片不显示（`DESIGN_NOTES §13`）。

## 6.9 章节缓存状态同步与缩略图落盘感知（Thumbnail-Implied Page Caching）

- **缩略图落盘即缓存（Thumbnail-Implied Caching）**：
  当用户进入章节子路由或浏览画页网格时，`PageTile.vue` 请求 `/thumbnail` 缩略图。在后端实现中，生成缩略图会按需解密并落盘完整画页，将服务端的 `page.cached` 置为 `true`。前端通过 `PageTile` 的 `@load="onThumbLoad"` 监听，当发现 `!props.cached` 时向上触发 `cached(index)`；`PageIndexGrid` 将其转发为 `@page-cached`，由 `ChapterView` 与 `ComicDetailView` 捕获并就地更新内存中对应 `pages[index].cached = true`，同时累加 `cached_pages` 与校验 `cache_complete`，彻底消除“缩略图已渲染但徽标仍为待缓存”的视觉脱节。
- **单话粒度缓存轮询**：
  `ChapterView.vue` 内触发章节缓存时，轮询端点必须严格请求 `api.chapterCacheProgress(source, sourceId, chapterId)`，严禁调用全书级别的 `api.cacheProgress`，防止进度百分比与单话状态失真。
- **客户端内存缓存穿透、有界 LRU 与取消信号隔离（Bypass Cache, Bounded LRU & Abort Isolation）**：
  `api.detail` 在底层使用 `useMemoize` 配合 **50 条有界 LRU 缓存**复用在途/已解析请求（防止长生命周期标签页或 iPad PWA 内存无界增长）；`memoizedDetail` 严禁将单个调用方的 `AbortSignal` 绑定进共享在途 Promise（防止路由切换取消连坐同键新请求，见 PITFALLS #191）。在后台缓存任务完成、手动「刷新资料」或服务端推送数据变更时，重新拉取详情必须传递 `{ bypassCache: true }`（触发内部 `memoizedDetail.delete` 并回源重新请求），防止前端读到旧的未缓存快照。
- **任务驱动 SSE 与 BroadcastChannel 双轨同步**：
  `ChapterView` 与 `ComicDetailView` 均通过 `useSystemEvents` 监听 `lastLibraryEvent`（服务端 `library_changed` SSE 事件流与同源多标签页 `BroadcastChannel` 本地事件通道）。
  - **按需长连接拉起**：当触发后台缓存或导入时，通过 `beginTask` 动态建立长连接；全部任务完成后延迟 5 秒（`TASK_TEARDOWN_COOLDOWN_MS = 5000`）防抖注销，常态浏览保持 0 pending 请求；
  - **跨标签页零流量直达**：本标签页完成操作时，调用 `broadcastLocalChange` 向其他同源标签页同步，接收端收到匹配当前漫画的事件后自动执行后台静默对账（`load(true, true)`）。

## 6.5 书架检索状态驻留与搜索历史体系

- **检索状态跨路由驻留（Session Retention）**：
  读者在书架使用常规关键词过滤、快捷指令（`/台词`、`/作者`、`/车号`、`/标签`）或以图搜图完成检索后，点击漫画进入阅读器或详情页，返回书架时通过 `useShelfState` 保持的 `search`、`searchActiveCommand` 与 `useImageSearch` 结果完整还原退出前的检索态。修复初次挂载时 `useShelfSearch` 内部 immediate watcher 将空值刷入 `shelfSearch` 导致的意外清空 Bug。
- **快捷指令体系与作用域隔离（Slash Command System & Scoped Search）**：
  - **默认占位与收拢**：未激活指令时，搜索框默认占位符收拢为 `标题 / 车号 · 键入 / 唤出指令`，降低认知过载；
  - **指令名册与别名**：
    - `/台词`（别名：`dialogue`, `d`, `tc`, `台词`）：专用于 OCR 台词全文检索，彻底冻结底层书架过滤，避免打字期间藏书网格全空；
    - `/车号`（别名：`id`, `display_id`, `ch`, `车号`）：仅匹配 `display_id` 与 `source_id`（剥离了误导性的 `jm` 别名，契合多图源架构）；
    - `/作者`（别名：`author`, `a`, `zuozhe`, `zz`, `作者`）：仅匹配 `authors` 集合；
    - `/标签`（别名：`tag`, `t`, `biaoqian`, `bq`, `标签`）：仅匹配 `tags` 集合（原占用的 `/台词` 简写 `t` 已收拢释放给标签）；
    - `/随机`（别名：`random`, `r`, `suiji`, `sj`, `随机`）：即时在读/未读随机翻阅一卷直达（即时动作，不切入胶囊输入态）；
  - **平白输入的 4 级相关度分层重排（Tiered Relevance Sorting）**：在无指令平白输入下保持 `scope="all"`，但按命中质量重排：Tier 0（标题/车号完全匹配）> Tier 1（标题包含）> Tier 2（作者包含）> Tier 3（标签/原作/角色/章节名包含），各 Tier 内部维持既定排序规则；
- **搜索历史沉淀机制（Search History & `useSearchHistory`）**：
  - **存储契约**：遵循项目标准前缀，缺省/单人模式沿用端侧 `localStorage['comic-shelf:search-history:v1']`，多租户/鉴权身份按 `comic-shelf:search-history:v1:${userId}` 隔离存储并在身份切换/登出/401（`onSessionReset`）时立即重置内存态并重载对应用户桶，保持本地优先与读者隐私隔离；对外部脏数据执行 `Number.isFinite` 与受控指令枚举（`dialogue | id | author | tag`）严密自愈；
  - **容量与淘汰**：严格执行 8 条上限的 LRU 淘汰策略，重复搜索关键词自动置顶，超出自动剔除最旧记录；
  - **沉淀触发点与语法防御**：仅在按下回车键（`Enter`）、点击书架某本漫画卡片进入详情/阅读、或在台词结果中点击条目直达分镜时记录，彻底隔绝打字过程中的拼音中间态垃圾数据；未激活指令模式下的斜杠指令语法（如 `/` 或 `/未知指令`）严格拦截不沉淀，杜绝误录导致书架过滤置空的死循环；
  - **快捷指令区分**：带参指令（`/台词`、`/车号`、`/作者`、`/标签`）同步沉淀为带印章标签的历史项（如 `[标签] 东方Project`），点击一键切回对应指令胶囊并填词；无参即时动作（`/随机`）不沉淀；
  - **多意图浮层防冲突原则**：仅在输入框聚焦且内容为空时展开 `SearchHistoryMenu.vue`；一旦键入字符或 `/`，历史浮层立刻隐藏，让位给即时筛选与快捷指令选单；
  - **无障碍与触控保障**：遵循 WAI-ARIA Combobox / Listbox 规范，浮层内部辅助按钮设置 `tabindex="-1"` 排除 Tab 焦点序列，由输入框按 `Delete` 键集中调度单条删除；按 `Tab` 键向后失焦时自动平滑收起浮层；移动端删除按钮通过伪类扩展至 44×44px 触控热区，杜绝误触。

## 7. 阅读器当前行为

阅读设置采用**双轨制架构（Dual-Scope Architecture）**：

- **全局基线（Global Baseline）**：保存在 `localStorage['comic-shelf:reader-settings:v1']`；
- **单本专属偏好（Per-Comic Overrides）**：保存在按用户命名空间隔离的 `localStorage['comic-shelf:reader-overrides:v1[:userId]']`（开启鉴权后按 `:userId` 隔离，未登录与 `direct:` 单本沙箱仅内存态不落盘，以 `source:source_id` 为键，FIFO 封顶 100 条；按本清晰度偏好 `comic-shelf:zoom-clarity:v1[:userId]` 遵循同一隔离与 `onSessionReset`/`onAuthSuccess` 重水合契约）；
- **历史脏基线自愈标记**：`localStorage['comic-shelf:baseline-healed:v1']`。

设置面板通过顶部双轨胶囊 `[ 📖 本作偏好 ]` 与 `[ 🌐 全局默认 ]` 透明呈现，支持即改即分离、实时视口联动（Live Sync）与一键「恢复跟随全局」。

```ts
{
  mode: 'vertical-continuous' | 'vertical-paged' | 'horizontal',
  fit: 'width' | 'height',
  pagesPerView: 1 | 2 | 4,
  direction: 'ltr' | 'rtl',   // 横向模式：左→右 或 日漫右→左
  autoTurn: boolean,
  autoTurnInterval: number,   // 离散翻页模式（竖翻/横翻）：1~300 秒，预设 5 | 10 | 15 | 30 秒（竖向连续长卷豁免）
  seamless: boolean,          // 仅 vertical-continuous 下有效，条漫无缝拼接
}
```

- `vertical-continuous`：无 snap，连续自然卷轴流（Webtoon / 条漫流）；`fit: 'width'` 下宽度 100% 且高度随图片原生比例自适应伸展，`fit: 'height'` 限制单屏最大高度；彻底解除与 `vertical-paged` 的尺寸耦合。
- `vertical-paged`：`y proximity` + `scroll-snap-stop: always` 单屏吸附，Flexbox 居中且约束 `max-height: 100dvh`；不要改回 `y mandatory` 或容器级 `scroll-behavior: smooth`，快速滚轮会卡在页缝附近。
- `horizontal`：x snap，一屏 1/2/4 页 grid（窄屏只给 1/2），左右滑动切屏。
- 每屏页数按视口开放：`min-width: 681px` 的 PC/平板允许 1/2/4 页，更窄屏幕（<681px）默认收敛为 1 页（可选 1/2 页）；窄屏下 4 页配置自动降级单列渲染。
- 移动端沉浸交互：彻底废除顶部中央悬浮遮挡画面的折叠按钮，统一由画面点击/轻触（Tap/Click-to-Toggle）唤醒与收起顶栏及 HUD；连续滚动模式下滚动不反复弹顶栏，无操作 2.6s 自动淡出。
- 移动端安全区全覆盖：顶栏与底栏 HUD 均计算 `env(safe-area-inset-top/bottom/left/right)`，移动端跨话悬浮横幅自动垫高避让 HUD。
- 点击详情页/章节页进入阅读器后，精准定位到目标页（`useReaderData` 优先同步命中 Pinia 详情内存缓存 `store.getDetail`，`loading` 初值赋 `false` 零骨架闪烁直出；后台 SWR 失败依托现有缓存静默保活；多章节作品开卷若未指定 `?chapter=` 作用域，由 `canonicalizeChapterScope` 基于当前阅读进度单向对齐补齐 `?chapter=chX`，杜绝千页大合集无边界混拼；`currentPage` 与 `currentGroupIndex` 直接从 `route.params.page || route.query.page` 提级计算初值，首帧即对齐目标分屏，消除二次虚拟 DOM 抖动；`onLoaded` 在 `await nextTick()` 后执行 `scrollToGroup('instant')` 物理定位；缺省 `:page` 时优先回落至 `lastRead.value` 进度；纵向连续模式下由固化目标锚点 `targetAnchorGroupIndex` 配合 `recalibrateTargetOffset` 通过 `requestAnimationFrame` 合批在上方画页异步加载撑高时精准微调位移；读者触控、HUD 点击均立即销毁锚点并辅以 4000ms 兜底自毁超时）。
- **高清画页 URL 契约与 LCP 单源优先级**：
  - `resolvePageCacheVersion(meta)`（`src/api/core/urls.ts`）统一提取 `custom_pages` 的单调 `updated_at` 或分组调整后的 `raw.groups_revision`，同步赋能 `pageFileUrl`、`pageThumbUrl` 与 `chapterCoverUrl` 附带 `?v=` 穿透 `immutable` 强缓存，主图、缩略图与后台预解码池共享同一缓存键；
  - `ComicPageImage.vue` 由单一 `priority?: 'high' | 'default' | 'low'` 属性驱动抓取优先级：当前活跃屏前 2 页及 PiP 单页传 `'high'`（`loading="eager" fetchpriority="high"`），邻近下一屏预热传 `'default'`（`loading="eager"`），其余省略（`loading="lazy"`）；外层绑定 `--page-ratio`、`--page-ratio-num` 与 `--page-w` CSS 变量供 `[data-state='loading']` / `[data-state='error']`（`aspect-ratio: var(--page-ratio, var(--quiescent-ratio, 0.72))`）及连续模式 `fit="height"` 显式宽占位，内层 `.comic-page-img-frame` 保留真实 `aspectRatio` 贴合气泡层；`checkReadyState()` 在 `img.complete && img.naturalWidth > 0` 时同步直达 `ready`（免等 `img.decode()` 往返并标记 `decodingGeneration` 防重复解码），`.page-loading-wrapper` 以 `contain: layout style`（禁 `content-visibility: auto` / `contain: strict`）配 120ms 纯 CSS 渐显延迟消除缓存命中时的「正在装订书页」闪烁；
  - **桌面悬浮窗（Document PiP）主视口保活**：`ReaderView.vue` 在 PiP 悬浮期间保持 `<ReaderViewport>` 挂载（`v-show="!pipOpen"` + `:inert="pipOpen"`），与 `<section v-if="pipOpen" class="reader-pip-placeholder">` 并列；关闭 PiP 后由 `useReaderInteraction` 在 `nextTick()` 即时 `scrollToGroup(..., 'instant')` 校准滚位，0ms 恢复原画且零重挂载/重解码闪烁；
- **跨章节平稳切换与全通道并发互斥（Chapter Transition Mutex & Instant Reset）**：
  - 跨话跳转（`goNextChapter` / `goPrevChapter` / `onSelectChapter`）统一执行 `behavior: 'instant'`，彻底斩断跨数万像素的无效平滑滑行；
  - `scrollToGroup` 仅在 `effectiveBehavior === 'smooth'` 时监听 `scrollend`，严禁 instant/auto 挂载 `scrollend` 提前解锁 `isProgrammaticScrolling` 导致虚拟注水视窗被底部误判篡改；
  - 跨话过程全程受 `isSwitchingChapter`（280ms）互斥锁与 `isChapterSettling`（480ms 落地稳定窗）保护：底层 `setScope(id, page)` 统一收口锁定、单调维护 `lockProgrammaticScroll` 并调用 `goToPage(page, 'instant')`（`goNextChapter` / `goPrevChapter` / `onSelectChapter` 不得重复配对滚动或提前调用 `onUserInteract()`）；行内按钮 `:disabled` 置灰、悬浮横幅禁用、键盘全量导航键与 N/P 拦截、`isSwitchingChapter` 期间屏蔽 `onUserInteract` 且 `isChapterSettling` 期间阻断 `unlockProgrammaticScroll` 提前解锁；`handleScroll` 必须受 `(isProgrammaticScrolling || isSwitchingChapter)` 双锁防护；
  - **iOS 惯性/橡皮筋截断与末页重锚定**：`setScope` 切话瞬间通过 `cancelScrollMomentumAndResnap` 将滚动容器短暂冻结为 `overflow: hidden; scroll-snap-type: none` 两帧（含 `120ms` 后台标签页兜底定时器，清理时按原内联样式恢复 `prevOverflow`/`prevScrollSnapType`），中止 iOS WebKit 原生惯性滑行与橡皮筋回弹，恢复后经 `scrollContainerToGroup` 即时重落位（`recalibrateTargetOffset` 亦复用该定位函数）；`watch(scopeId)` 重建 `targetAnchorPage` 锚点并仅在非 `setScope` 外部改写路径补做 `scrollToGroup`，使 `goPrevChapter` 切回上一话末页后在上方异步画页加载撑高时仍能通过 `recalibrateTargetOffset` 校准位置（见 [PITFALLS #158](../PITFALLS.md#158-沉浸式阅读器跨话切换视口时序撕裂与虚拟注水黑屏死锁) 与 [PITFALLS #184](../PITFALLS.md#184-ios-webkit-触控超拉切话残留惯性橡皮筋回弹覆写-scrollto-导致落地跳页)）；
  - 分屏容器声明 `:key="`${scopeId || 'all'}-${group.index}`"` 保证切话瞬间旧章节 DOM 完全 unmount，新章节 fresh mount，配合 `.reader-scroll` 样式声明 `overflow-anchor: none;`，彻底根除 DOM 原地复用残留与图片异步撑高导致的自激堆叠错位。
- **开本自适应有效阅读线相交与绝对触底夹紧（Adaptive Read-Line & Bottom Clamping）**：
  - 针对条漫切片分幅高度不一、终页高度不足（如终页 584px 矮于视口 900px）导致无法触及顶端的痛点，当滚动容器触底 `position >= max - 24` 时，绝对夹紧至最后一页并激活末话状态；
  - 非极端边界下，以开本自适应阅读线 `threshold = Math.min(el.clientHeight * 0.4, height * 0.5)` 与画页几何相交探测激活当前页码。高画幅长卷保持 40% 视口重心线，矮切片/拆帧画页回退至画页自身高度 50% 中线，彻底消除矮切片被 40% 阅读线超前穿透落入下一页导致的页码误判与自激翻页死锁。
- **条漫流式行内章末过渡卡片与全通道边界自动跨话（In-flow & Boundary Auto Chapter Transition）**：
  - 竖向连续模式下废除遮挡漫画分镜画面的悬浮下一话横幅，改在画卷尾部以文档流自然内嵌行内过渡卡片（`.reader-webtoon-chapter-end`）；卡片下方保留呼吸留白，滚到底部且越过 `220ms` 惯性隔离窗后继续向下滚轮（累计 `>= 80`）或触屏贴底上拉（`>= 48px`）即自动切入下一话，贴顶对称回切上一话（附带 `350ms` 切话冷却与 `280ms` 互斥锁防回弹，`onViewportTouchStart` 在切话及冷却期内忽略新起点采样）；
  - 离散翻页模式（竖翻/横翻及自动翻页 `autoTurn`）在末屏继续向后、首屏继续向前时自动跨越到邻近章节，直至最终话末页停靠「本子翻完了」结尾卡。
- `.reader-view` 必须保留 `timeline-scope: --reader-scroll`：进度条是 `.reader-scroll` 的兄弟节点，
  scroll timeline 只有提升作用域后才能跨子树引用；
- **全场景 CSS 滚动驱动双轨架构**：
  - 竖向排版（连续/翻页）绑定 `scroll-timeline-axis: block`，横向排版动态切换 `scroll-timeline-axis: inline`；
  - 横向 RTL（日漫模式）通过 `@keyframes reader-progress-rtl` 镜像翻转（`scaleX(1) → scaleX(0)`）与 `transform-origin: 100% 50%` 确保从右向左阅读时进度条平滑正向生长；
  - 竖向连续模式在非无缝状态下应用 `animation-timeline: view()` 与 `animation-range: entry 0% entry 100%`，提供纸质微显入场动效（`opacity: 0.15 → 1`、`translateY: 6px → 0`），并在 `prefers-reduced-motion: reduce` 下自动静默降级；无缝长卷模式通过 `:not([data-seamless='true'])` 排除进场位移，杜绝滚动接缝抖动；
  - JS 轨通过 `useReaderNavigation` 引入 `requestAnimationFrame` 调度节流，杜绝主线程 Layout Thrashing。
- 竖向连续模式的 `.reader-spread` 不要加 `min-height: 100dvh`，否则移动端每页后会留整屏空白；标准模式下页间间隔由后续 spread 的 `padding-top` 控制，无缝模式下间距归零并施加 `-1px` 亚像素微咬合与浮动页标（`ReaderFloatingPill`）。
- **自动阅读设计规范（Auto-reading: Paged Discrete Only）**：
  - **离散翻页模式（竖翻/横翻）**：按固定间隔（5/10/15/30 秒，支持 1~300 秒自定义）定时步进分屏（存在下一话时末屏自动切入下一话）；画面在阅读期间保持 100% 绝对静止，手动翻页/滚动无感重置倒计时；最终话最后一屏停止；
  - **连续条漫模式（竖向连续）**：设计上彻底豁免自动化，阅读节奏 100% 交由读者指尖触控与滚轮掌控，彻底杜绝连续像素漂移诱发的视动性动晕症（Cybersickness）；设置面板自动收起自动切换选项，底部 HUD 不展示倒计时；
  - **HUD 状态联动与解耦**：翻页模式运行态显示秒数倒计时，暂停态显示播放图标；末页读卷过程中保持可见，最终话最后一屏自动隐退；顶栏菜单/胶片轨唤出、PiP 小窗悬浮中或切后台时即刻安全暂停。
- `onKeydown` 必须在 `settingsOpen` 时提前返回（除 Escape），否则方向键/Space 会翻动面板背后的页面，
  且会劫持 switch 等原生 button 的 Space 激活。
- 自动切换的滚动行为需尊重 `prefers-reduced-motion: reduce`，此时用 `behavior: 'auto'`。
- **画页局部放大、防脱轨视口平移与安全互斥（Page Zoom, Clamped Pan & Gesture Isolation - `usePageZoom.ts`）**：
  - **对焦触发与黑色留白隔离**：仅在真实漫画图片区域内部双击（PC 双击或移动端 320ms 内且位移 <28px 双触）触发 2.5x 放大，并以点击物理坐标居中对齐；双击/双触外围黑色留白区域静默忽略（但处于放大态时允许双击黑边自愈还原）；双击成功后建立 450ms 静默窗口屏蔽连带的原生 click，杜绝顶栏闪烁；
  - **动静分相高清栅格化与首帧超采样（Render Scale Separation & Instant Supersampling - ADR 0038）**：严禁直接对画页容器施加粗暴的 CSS `scale(2.5)`（会导致 GPU 拉伸 1x 纹理严重模糊）；底层采用动静分相栅格化，仅在当前被放大的单一画页（`data-zoomed="true"`）沙箱内，将真实画格 `.comic-page-img-frame` 渲染尺寸重置为真实 $w \times 2.5$ 与 $h \times 2.5$（`--zoomed-width`/`--zoomed-height`），强制浏览器以 1:1 原画物理像素重栅格化，平移全程由 GPU `translate3d` 硬件加速接管；过渡过程通过 `@keyframes zoom-supersampled-enter` 实现从 `scale(0.4)` 到 `scale(1)` 的首帧超采样丝滑膨胀，长卷条漫注入 `minHeight` 物理锁高杜绝文档流塌陷；
  - **指针安全性与手势滑动隔离**：严格校验 `(event.button ?? 0) === 0` 与 `isPrimary !== false`，全量拦截鼠标右键/中键及非主触控点干扰；单次手势位移超过 12px 即判定为滑动翻阅，丢弃 tap 候选，杜绝翻阅滑动误判为双击；
  - **防脱轨平移约束（Edge Clamping）与瞬时响应**：平移偏移量 $\text{panOffset}$ 严格受限在 $[-\text{maxX}, \text{maxX}]$ 与 $[-\text{maxY}, \text{maxY}]$ 内（$\text{max} = \frac{(\text{scale}-1) \times \text{dim}}{2}$），杜绝画面移出视口露底；基准中心采样前经 `flushPendingPanVars()` 与 `readRenderedPan()` 读取实际渲染位移避免 CSS transition 补间漂移；滚轮高频滚动与键盘方向键长按连击时启用 `instant` 瞬时平移（`transition: none`），彻底消除 260ms CSS 缓动累积造成的粘滞延迟；
  - **独占手势与键盘切页拦截**：放大态下对所有导航键（`ArrowDown`/`Up`/`Left`/`Right`/`PageDown`/`PageUp`/`Space`/`Home`/`End`/`Tab`）全量 `preventDefault()`，阻断浏览器原生滚动与常规翻页，接管为平移视口（方向键步长 45px，翻页键/空格步长 135px，支持 `Shift + Space` 反向向上平移）；同时静默挂起自动翻页倒计时，压制条漫章末过渡卡片；
  - **四阶梯自愈复位（Reset Zoom）**：支持屏幕底部悬浮还原胶囊按钮、再次双击、`Escape` 键级联响应（由 `useReaderKeyboard.ts` 统一调度优先退出放大），并在窗口尺寸突变（屏幕横竖屏旋转/Resize）或切书（`source`/`sourceId` 变更）、切换章节/排版模式时自动自愈复位至 1:1 原始排版并即刻释放高分辨率沙箱与内联 `--pan-x`/`--pan-y`。

## 7.5 每页 loading 兜底与视觉

- 通过 Vite 虚拟模块插件 `virtual:illustrations`（`plugins/illustrations.ts`）自动发现 `public/loading-*.{avif,webp,png,jpg,jpeg}` 资产池，当前包含 11 张离线 AVIF 静态彩插（`/loading-1.avif` ~ `/loading-11.avif`）与 1 张动态 WebP（`/loading-tiya.webp`），由 Workbox `CacheFirst` 运行时按需缓存（排除出首屏预缓存）。
- `useIllustrationPool` 同时暴露全量池与静态子池 `getRandomStaticIllustration()`：全屏水印 `AmbientWatermark.vue` 仅从静态子池抽取，杜绝背景层拉取大体积动图。
- `ReaderView` 每次进入一本漫画时随机选定一个插画路径，并把同一个值传给该本所有 `ComicPageImage`；因此整本书 loading 插画一致，不会逐页乱跳。
- `ReaderLoadingState.vue` 封装磨砂框、轻柔斜向光斑（`shimmer-sweep`）、呼吸微动与朱砂色呼吸指示点，
  统一用于整本首屏加载与单页渐进式加载（`compact` 模式）；动效在 `prefers-reduced-motion` 下自动关闭。
- `ComicPageImage.vue` 给普通 `<img>` 页面提供：居中动态 loading、加载后淡入渐显与失败重试。

## 8. 淘汰反模式：HTML-in-Canvas 列表渲染（Deprecated & Rejected）

- **技术评估与实机复盘**：曾基于早期 Chromium 155 实验旗草案（`#canvas-draw-element` / `<canvas layoutsubtree>`）探索将书架卡片绘制进 Canvas。该规范现已于 **Chrome / Edge / Android 157（2026-11）** 以 `<canvas content="drawable">` + `drawElementImage()` / `updateElementGeometry()` 正式发布（详见 `docs/JS_RADAR.md` §3.6），**能够保留真实 DOM 文本选择、键盘 Tab 导航与原生辅助功能树（Accessibility Tree）**——早期“Canvas 必然丢失无障碍与选中能力”的旧论断已不再成立。但针对长列表/多卡片 UI 的架构禁令依然严格维持，已拔除且严禁后续再次引入：
  1. **双引擎基线不满足（仅 Chrome / Edge / Android 157+ 支持）**：HTML-in-Canvas 目前仅限 Chrome / Edge / Android 157+，基线内的 Chromium 139–156 及 Safari / iOS / iPadOS 27.3+（及 Firefox）均不支持；全站仍须维护完整的原生 DOM/CSS 渲染路径，引入列表代理层只会增加双轨维护成本与体验分叉；
  2. **GPU 显存暴涨与上下文丢失风险**：Retina 屏（2x~~3x DPR）下单张卡片 Canvas 仍需分配独立 GPU Backing Store 离屏位图，书架 50 本漫画即额外占用 70MB~~120MB 未压缩显存，导致移动端与集成显卡面临 WebGL/Canvas 上下文丢失（Context Loss）风险；
  3. **可替换元素布局与 ResizeObserver 自激震荡**：`<canvas>` 为固有尺寸可替换元素（Replaced Element），在 CSS Grid 下将尺寸写回 `canvas.height` 易撑开 Grid 轨道高度并再次触发 `ResizeObserver` 回调，形成恶性尺寸膨胀循环与额外布局成本；
  4. **规范设计定位错位**：HTML-in-Canvas 的主战场是 3D WebGL/WebGPU 场景内嵌交互 UI、对 HTML 施加自定义着色器特效与富排版画布导出，而非长列表/卡片阵列承载；
- **合法边界与性能基准**：
  - **书架与常态画卷**：坚守原生 DOM + CSS Grid + 48 图增量预算与原生 `<img>` 解码管线，由合成器线程处理滚动，帧率稳定在 120 FPS+，严禁为列表或常态画卷引入 Canvas 代理层；
  - **阅读器单页放大清晰度增强（ADR 0042）**：仅在当前唯一激活的放大画页内按需挂载单个视口尺寸受限（钳制于可见视口与 `maxTextureDimension2D`）的非破坏性 `<canvas>` 覆层直接消费 `<img>` 纹理（不依赖 HTML-in-Canvas），退出放大或离屏即刻释放 2× GPU 纹理并进入两段式空闲回收，离开阅读器后经宽限期保活与切后台/`pagehide`/会话重置硬销毁守卫回收至 0 驻留。

## 8.2 淘汰反模式：条漫匀速流卷实验（Deprecated Continuous Auto-Scroll Stream）

- **技术复盘与生理机制**：曾尝试通过 `requestAnimationFrame` 驱动竖向长卷视口以设定速度（40/80/140 px/s）持续线性位移。经实机评估，因视动性眼震、中心凹注视点缺失与视觉-前庭感官冲突（Visual-Vestibular Conflict），极易引发严重的生理性动晕症（视觉眩晕与恶心）。主干已彻底废除条漫流卷与自动化，全站自动阅读收敛至 100% 画面静止的离散翻页架构。

## 9. View Transitions API 行为规范与边界

- **全屏路由过渡**：在 `router.beforeResolve` 拦截跨级跳转（书架 ⇄ 详情 ⇄ 章节 ⇄ 阅读器），依据 `route.meta.rank` 计算 `forward`/`backward` 并派发 `types`。
- **严禁声明 `@view-transition { navigation: auto; }`**：该规则为 MPA 多页原生跳转专属，在 Vue SPA 中声明会导致 Chrome 性能指标采集器抛出 `Cannot read properties of undefined (reading 'startTime')` 空指针崩溃。
- **阅读器内严禁过渡**：同在阅读器内部翻页、切话或滚动时（`to.name === 'reader' && from.name === 'reader'`），**严格禁止触发路由 View Transition**，防止快速翻页时与阅读器内部虚拟滚动冲突产生 `AbortError`。
- **Promise 全生命周期安全兜底**：任何 `startViewTransition` 调用必须为 `ready`、`finished`、`updateCallbackDone` 绑定 `.catch(() => {})`，防止动画被抢占时向控制台泄漏未捕获异常。
- **共享封面形变（神奇移动）**：由 `useCoverTransition` 管理 `comic-cover-active` 赋名，仅在用户点击卡片进入详情页瞬间赋名，并在 `router.afterEach` 延时 400ms 自动清理，防止书架出现重名冲突。
- **页内筛选与卡片动效解耦（Compositor 离散动画与零 JS 重排）**：页内标签筛选、喜欢切换、排序变化全权由现代 CSS `@starting-style` 原生合成器补间接管，**严禁在页内状态变动时调用 `document.startViewTransition`**（避免整屏白闪），**同时海量卡片长列表严禁使用 Vue `<TransitionGroup>` 包装**（切断 render 阶段 `getBoundingClientRect` 连环强制重排）。
- **长列表零闲置快照图层（Zero Idle VT Footprint）**：严禁在常驻书架卡片上声明静态 `view-transition-name`，杜绝常驻离屏快照纹理和合成图层在上游容器重排时引发 GPU/CPU 软解雪崩掉帧。
- **异步网络请求防裹入**：严禁在 `withViewTransition` 回调内部发起或等待网络请求（如 API 修改），更新回调必须为纯净的本地状态与 DOM 同步。
- **弹窗动效分工**：弹窗（`Modal.vue` 及内部子弹窗）必须走 Vue 原生 `<Transition>`，利用组件内 Scoped CSS 分离遮罩（沉降）与面板（微弹），严禁将整个弹窗根容器包装进 View Transition 快照，防止全屏遮罩空间畸变与文字亚像素插值模糊。

## 10. VueUse 优先与 Vue 3.5/3.6 现代语法零胶水代码规范（Modern Vue & Zero-Glue Architecture）

- **查阅门禁**：新增交互组件、修改表单或重构状态逻辑前，必须查阅 `vueuse-functions` skill，严禁重复手写已有 VueUse composable 的样板代码；也不要在终端反复跑 Node 脚本试探函数用法与选项。
- **模板引用全面现代化（`useTemplateRef` 强制门禁）**：
  - 严禁在 `<script setup>` 中手写 `const el = ref<HTMLElement | null>(null)` 作为模板 DOM 引用或子组件引用；
  - 必须统一使用 Vue 3.5+ 原生 `useTemplateRef<T>('el')`（如 `useTemplateRef<HTMLDialogElement>('dialogEl')`、`useTemplateRef<InstanceType<typeof AppTooltip>>('tooltipRef')`），彻底实现模板字符串 ref 与内部变量绑定的强类型解耦；
  - 在由 Composable 驱动的 DOM 容器（如 `useDropZone`、`useShelfSearch`、`useFileStaging`、`useLocalWorkshop`）中，视图/组件层统一通过 `const el = useTemplateRef<HTMLElement>('el')` 声明并在模板中声明标准 `ref="el"`，将该 Ref 作为入参注入 Composable（如 `{ dropZoneRef: el }`），Composable 内部采用 `options.dropZoneRef ?? ref<HTMLElement | null>(null)` 平滑承接并保障 Vitest/SSR 无 DOM 测试；严禁在模板中手写 `:ref="(el) => { dropRef = el }"` 等内联函数式赋值胶水；
  - **函数 Ref（`:ref`）全站单一合法场景**：全站仅保留在 `v-for` 循环中需要按业务动态 ID 进行字典寻址的场景（如 `ChapterSwitcher.vue` 中的 `:ref="(el) => setButtonRef(chapter.id, el)"`）。在此场景下，由于元素需要被 O(1) 按章节 ID 检索居中定位，使用字典型函数 Ref（底层以 `Map` 托管并在卸载时清理）是 Vue 官方推荐且唯一的规范范式（详见 Vue 官方文档 Template Refs on v-for）；其他所有确定节点 100% 收敛为 `useTemplateRef`；
- **双向绑定一等公民（`defineModel` 全面收敛）**：
  - 凡涉及父子双向状态绑定的组件（表单输入、弹窗开闭 `open`、多选标签 `activeTags`、阅读状态 `readingStatus`、抽屉折叠展开、当前页号等），一律使用 Vue 3.4+ `defineModel` 宏，严禁手工声明 `props.modelValue` + `emit('update:modelValue')` 或编写 `internalOpen` + `isOpen` 双轨胶水代码；
  - 消费层一律使用原生 `v-model` / `v-model:name`，彻底消除所有 `@update:xxx` 手写事件绑定；
  - 针对通用容器（如 `AppPopover.vue`、`Modal.vue`、`ComicGrid.vue`），`defineModel('open', { default: false })` 同时原生兼顾非受控内部驱动与外部受控绑定（`v-model:open`）；
- **性能优先：大规模数据结构强行采用 `shallowRef` 杜绝代理风暴（`shallowRef over ref`）**：
  - 核心红线：严禁对大体量集合（如书架全量 `items: LibrarySummary[]`、阅读器全量漫画详情 `detail: ComicDetail`、发现页精选流 `feed: DiscoveryFeed`、分镜台词全文检索结果、以及 Worker 异步排序结果）使用深层 `ref()`；
  - 架构原理：深层 `ref()` 会递归遍历成百上千本漫画对象及其嵌套数组（`authors`、`works`、`tags`、`pages` 等）并为其逐一注入 `reactive()` 代理，带来极其高昂的初始 CPU 消耗、内存占用与垃圾回收（GC）冻结卡顿；
  - 正确规范：必须统一采用 `shallowRef()`，状态更新通过全量引用置换（`items.value = [...items.value]`）或顶层替换触发。只有在特定局部需要深度细粒度监听属性变动时才使用 `ref`；
- **响应式定时器与动态休眠门禁（VueUse `useTimeoutFn` & Vue 3.5 `onWatcherCleanup`）**：
  - 严禁在组件内部书写裸露的 `let timer = setTimeout(...)` 并手工在 `onBeforeUnmount` 中 `clearTimeout`；必须统一使用 VueUse `useTimeoutFn`，利用其响应式作用域自动绑定与注销特性；
  - 浮层视口碰撞与滚动监听器（如 Tooltip / Popover 的 `scroll` / `resize`）必须结合 Vue 3.5 原生 `onWatcherCleanup`：仅在浮层展开可见时挂载监听器，在浮层关闭休眠时自动解绑，达成 **休眠期 0 监听器、0 CPU 唤醒开销**，彻底淘汰外层游离变量与旧式注销样板；
- **零手写事件监听与生命周期安全托管**：
  - 严禁在 `onMounted` / `onBeforeUnmount` 中手写原生 `addEventListener` / `removeEventListener`（如 `toggle`、`scroll`、`resize`、`keydown`）；
  - 必须统一使用 VueUse `useEventListener(target, event, handler)`，依赖响应式生命周期自动注销，杜绝事件监听器泄漏；
- **消除隐藏 DOM**：严禁在模板中放置 `<input type="file" class="visually-hidden">` 并通过 DOM 引用 `.click()` 触发文件选择，必须使用 `useFileDialog({ multiple: true, accept: 'image/*' })`；
- **拖拽响应式化**：拖拽上传与投放区域必须使用 `useDropZone(elRef, { onDrop })`，直接利用其解构出的 `isOverDropZone` 响应式变量驱动高亮样式，杜绝手写 `@dragover.prevent` 与原生 `dataTransfer` 胶水；
- **全局状态与单例**：跨组件持久化配置必须使用 `createGlobalState` 与 `useStorage`；
- **视口与滚动**：交叉监听优先使用 `useIntersectionObserver`，容器滚动优先使用 `useScroll`。

## 11. 前端请求、缓存与生命周期取消规范（SWR & AbortController）

- **集中式强类型请求层、Fetch 优先级与分级超时契约**：全站请求统一由 `src/api/client.ts`（底层 `src/api/core/http.ts`）导出，所有方法必须支持可选的 `options?: RequestOptions`（透传 `signal?: AbortSignal`、`timeoutMs?: number`、`priority?: FetchPriority` 与 `skipUnauthorizedHook?: boolean`）。
  - **Fetch Priority 后台降权**：非关键后台探测与意图预取（`memoizedProviders`、`cacheJobs`、`imageSearchStatus`、`ComicCard` 悬停 `api.detail`）默认透传 `priority: 'low'`，避免与首屏书架/封面 LCP 争抢连接；
  - **401 钩子防循环**：`login` / `claimPass` / `logout` 传入 `skipUnauthorizedHook: true`，防止鉴权端点自身返回 401 时触发重认证死循环；
  - **默认全局熔断**：普通查询 RPC 默认兜底 15 秒超时守护，杜绝长挂起 Socket 耗尽浏览器连接池；
  - **长任务分级超时**：对于耗时较长的长任务接口（如远端多章节目录解析 `importComic` 默认 180s、本地服务端路径收录 `importLocalPath` 与画页上传 `uploadPages` 默认 120s、PDF 嗅探 `inspectPdf` 默认 180s），必须显式配置分级长超时，严禁因缺省超时导致前端在多章节网络同步期间过早熔断报错。
- **SWR 静默回源（Stale-While-Revalidate）**：
  - 书架首页与详情页在内存中已有数据时，**绝不重置 `loading = true` 导致骨架屏闪烁**；
  - 必须优先展示已有卡片/元数据，后台静默对齐最新状态，仅在首次无数据或用户显式刷新时呈现骨架屏。
- **生命周期请求取消与防竞态**：
  - 在页面加载（`ComicDetailView`、`ChapterView`、`ReaderView`）及连续触发场景（`useImageSearch` 重新选图、`useDiscovery` 快速切换周/月/总榜）中，使用局部 `AbortController`；
  - 发起新请求前主动中止上一次未完成的请求，并在组件卸载（`tryOnScopeDispose` / `onBeforeUnmount`）时自动 abort，杜绝无效后台流量与异步竞态覆盖。
- **`useMemoize` 失败自清理与类型签名规范**：
  - 所有使用 `@vueuse/core` 的 `useMemoize` 缓存的异步函数，必须在 catch 中调用 `.delete(key)`，防止因 Abort 或临时网络抖动导致 rejected promise 常驻缓存污染后续访问；
  - 在 `api` 导出对象上必须通过包装函数声明包含 `options?: RequestOptions` 的显式类型签名，杜绝 IDE 参数长度推导偏差。
- **声明式参数过滤与纯函数单源**：严禁在业务 RPC 方法中书写散落的 `new URLSearchParams()` 与冗余 `if (...) set(...)`，或通过模板字符串手工拼接 URL Query；必须统一通过强类型纯函数 `buildQueryString(params?: QueryParams)` 声明式过滤 `undefined` / `null` / `''`，由 `options.params` 统一传递 Plain Object 键值对。
- **变动类模态弹窗防逃逸与防重入契约（Destructive/Mutation Modal Anti-Escape & Guard Contract）**：
  - **防逃逸锁定**：所有包含异步写入、画页替换或元数据保存的弹窗（`ReplacePagesModal`、`AppendPagesModal`、`EditMetadataModal`、`ChapterGroupsModal`、`DirectPassModal` 及 `ChapterView` 章节删改），必须向 `<Modal>` 传入 `:prevent-close="isPending"`；
  - **动作层防护**：提交处理期间，底部「取消」按钮必须绑定 `:disabled="isPending"`，取消回调函数顶部增加 `if (isPending) return` 守卫，杜绝误触中止网络流导致端服状态撕裂；
  - **逻辑层防重入**：提交入口函数顶部必须显式设置 `if (isPending) return`，杜绝连续按键或连击产生的并发写请求；
  - **浏览器原生离页保护**：由 `Modal.vue` 在 `open && preventClose` 时统一挂载 `beforeunload` 监听器，防止耗时写入期间因误按 <kbd>F5</kbd> 或关闭标签页导致写操作截断。

## 12. 来源导航单一真理源与收录工作台解耦架构（Source SSOT Decoupling）

### 12.1 架构原理图

```mermaid
graph TD
  A[顶栏来源导航 AppHeader<br/>全部 / 01 禁漫 / 02 本地 / 03 哔咔] -->|route.query.source| B(路由单一真理源 activeSource)
  B -->|activeSource == '' 全部视图| C[LibraryHero 单栏典藏版式 hero--single]
  C --> C1[书房精神 Lede + 三项统计指标]
  C --> C2[轻量快捷跳转药丸: + 禁漫 / + 哔咔 / + 本地]

  B -->|activeSource == 'jm' / 'picacg' / 'local'| D[LibraryHero 双栏工作台版式]
  D --> D1[专属来源文案与藏书统计]
  D --> D2[逃生通道: 〔 ← 返回全部藏书 〕]
  D --> E[专属收录卡片 ImportPanel :source]
  E --> E1[is-source-locked 紧凑单列流<br/>彻底隐藏内部二级 Tab]
  E --> E2[对应站点输入框: 车号 / 链接 / 本地路径]
  E --> E3[移动端 :inert 键盘防穿透与 visibility 过渡]
```

### 12.2 核心规范与不变量

1. **单一真理源（SSOT）**：
   - 彻底废除 Hero 内部 `ImportPanel` 自主维护的 `.panel-tabs` 与全局 Header 来源导航冲突的“嵌套选项卡”（Tab-in-Tab）反模式；
   - 统一由 `activeSource = computed(() => route.query.source || '')` 驱动全站书架与工作台状态；
2. **全景视图与单源工作台分治**：
   - **「全部」视图（All View, `/?`）**：Hero 回归单栏典藏大片版式（`hero--single`），不常驻收录输入框，消除空间抢夺与视觉焦虑；
   - **「单源」专属视图（Provider View, 如 `/?source=jm`, `/?source=picacg`, `/?source=local`）**：Hero 右侧专精呈现对应站点的收录/扫描面板（`.is-source-locked` 单列紧凑编排），消除中屏视口（961px~1180px iPad 横屏）的双列轨道冲突（664px 刚性下限溢出）；
3. **操作自由度与逃生通道闭环（Escape Hatch）**：
   - 单源模式下在 Hero 左上方显式提供 `〔 ← 返回全部藏书 〕` 面包屑路由锚点；
   - 移动端折叠抽屉严格声明 `:inert="!isDesktop && !isMobileExpanded"` 并配合 `visibility: hidden` 过渡，彻底根除不可见隐藏表单与按钮引发的无障碍幽灵焦点（Ghost Focus）；
   - 移动端快捷药丸严格遵守 WCAG 2.5.5，保底 `min-height: 44px;` 触控物理判定区。

## 13. 万级藏书多维检索 Web Worker 卸载与三层防御规范

### 13.1 双轨自适应计算契约（Dual-Track Architecture）

- **阈值分流（`WORKER_THRESHOLD = 1000`）**：
  - **同步轨（<1000 本或 Node/SSR/Vitest 环境）**：直接在主线程调用 `filterAndSortLibrary` 纯函数执行过滤排序，耗时 `< 0.5ms`，兼顾 0 调度开销与 100% 同步单测稳定性；
  - **异步轨（$\ge 1000$ 本且 `typeof Worker !== 'undefined'`）**：由 `useLibraryFilter` 动态初始化后台工作线程 `libraryFilter.worker.ts`。
- **极简通信协议（Zero Serialization Storm）**：
  - **快照单次同步**：仅在藏书增删改时向 Worker 发送一次 `{ type: 'sync', items }`；
  - **极简参数传递**：用户输入或切换标签时，仅向 Worker 传递 `FilterParams` 纯对象（~50 字节）；
  - **轻量 ID 数组回传**：Worker 仅回传有序的 `idList: string[]`（几十 KB），主线程依托 `itemMap` 以 $O(1)$ 时间复杂度快速还原为视图对象引用，杜绝数十兆全量对象的深度克隆反序列化耗时；
  - **作用域自愈回收**：在 `onScopeDispose` 中自动调用 `workerInstance.terminate()` 销毁实例，杜绝内存泄漏。

### 13.2 万级藏书三层立体防御体系

1. **第 1 层：计算卸载（Web Worker）**：$O(N)$ 模糊检索与 $O(N \log N)$ 中文自然拼音排序转移至独立后台线程，主线程击键开销降至 `< 0.5ms`，光标 120 FPS 绝不掉帧；
2. **第 2 层：DOM 截流（usePaginationFold）**：视图层强制锁定在 12 本/批（安全刹车 60 本）的渲染预算内。用户在搜索框键入字符的一瞬间，折叠逻辑自动将渲染切片重置为首批 12 张卡片，DOM 树上绝不会同时进驻上万个节点；
3. **第 3 层：展开软封顶与局部隔离（Capped Unfolding & Local Containment）**：在 `usePaginationFold` 的 `loadAll` 中设置 120 本软封顶（按需递进展开），在 `.comic-card` 上施加 `contain: layout style` + `container-type: inline-size` 严格隔离布局重排。严禁使用 `content-visibility: auto`，杜绝其隐式激发的 `contain: paint` 剪切卡片 `-0.35rem` 悬浮浮动与弥散阴影（`--shadow-2`）。

## 14. 视图轻量化（View Thinness）与高阶 Composable 聚合规范

### 14.1 分级上限与职责边界

为彻底告别 Vue 视图组件动辄 300~500 行的“巨型神组件（God Component）”反模式，同时避免因 `oxfmt` 换行展开顶层解构而催生 `// prettier-ignore` 压行或无测试的单调用方透传包装层，纸间前端架构确立**视图轻量化（View Thinness）**分级规则：

- **职责边界**：`src/views/*.vue` 只做布局与顶层编排（路由参数捕获、Composable 装配树接线与顶层生命周期调度），状态与业务逻辑下沉到 `src/composables/`；
- **行数上限**：`<script setup>` **常规建议 ≤ 150 行**，多状态机协调的**重编排视图硬上限 ≤ 250 行**（如 `ReaderView.vue`）；
- **格式化红线**：**严禁使用 `// prettier-ignore` 压行凑数**，所有视图脚本必须接受 `vp fmt` 正常折行排版；超出常规建议时优先把纯业务逻辑下沉至领域 Composable，而非制造仅服务单一视图的薄透传门面。

各核心视图的状态下沉职责：

- `src/views/ComicDetailView.vue`：下沉 `useComicDetail`、`useChapterNavigation`、`useChapterCache` 与 `useComicDetailActions`；
- `src/views/ChapterView.vue`：下沉 `useChapterManagement`、`useChapterPageInfo` 与 `useChapterCache`；
- `src/views/ReaderView.vue`：重编排视图（≤ 250 行），下沉 `useReaderData`、`useReaderPaging`、`useReaderNavigation`、`useReaderInteraction`、`useReaderCompletion`、`useAutoTurn`、`useReaderChrome` 等子状态机；
- `src/views/CreateComicView.vue`：下沉 `useLocalWorkshop` 与公共分子 `FileStagingDropZone`。

### 14.2 跨层对象聚合契约（Sub-State Aggregation Pattern）

在重构如 `ReaderView` 这种超大型交互状态机时，若将 10 个 Composable 的 30+ 个离散 Ref 与函数作为平面参数逐一传给高阶交互调度器，会导致视图层出现上百行形如 `param1, param2, ...` 的参数样板代码，极易因形参错位发生静默类型漂移。

**标准解法**：

1. **子状态机整包传递**：高阶 Composable（如 `useReaderInteraction`）直接接收子状态机实例对象：
   ```ts
   useReaderInteraction({
     userInteracted,
     currentPage,
     currentGroupIndex,
     settingsOpen,
     reducedMotion,
     route,
     settings, // useReaderSettings 实例
     bubble, // useReaderBubble 实例
     data, // useReaderData 实例
     paging, // useReaderPaging 实例
     chrome, // useReaderChrome 实例
     navigation, // useReaderNavigation 实例
     autoTurn, // useAutoTurn 实例
   })
   ```
2. **内部按需解构**：在高阶 Composable 函数体头部根据业务调度需要就地精准解构，彻底消除视图层的胶水样板代码。

### 14.3 契约注释与精准解构

- 新增或重构 Composable、子组件时写完整 JSDoc/TSDoc：文件职责、入参、返回值；组件写明 Props 与 Emits 的业务含义。
- 视图只解构模板和方法实际用到的 Ref 与函数。多余的声明由两道检查拦住：`.ts` 走 oxlint 的 `no-unused-vars`（`vite.config.ts`）；`.vue` 由 `vpr type-check` 按 `tsconfig.app.json` 的 `noUnusedLocals` / `noUnusedParameters` 检查，oxlint 对 `.vue` 关掉了这条规则，免得误报模板 ref。错题本 #23、#99。

## 15. 打包分块、长效缓存与异步分流契约（ADR 0022）

### 15.0 构建目标与零冗余产物契约（Vite 8 / Rolldown / LightningCSS）

在 `vite.config.ts` 中，`build` 配置与 `AGENTS.md` 不变量 6 的双引擎基线保持单源对齐：

- **`build.target: ['chrome139', 'edge139', 'safari27.3', 'ios27.3']`**：直接驱动 OXC / Rolldown 的 JS 语法降级与最小化；在 Vite 8 中 `build.cssTarget` 默认继承 `build.target`（无需重复声明 `cssTarget`），同步传给 LightningCSS 自动剔除 `-webkit-backdrop-filter` / `-webkit-mask*` 等过期前缀，同时按 `ios27.3` 目标自动保留 iOS 所需的 `-webkit-user-select`；
- **`build.modulePreload: { polyfill: false }`**：双引擎基线原生支持 `<link rel="modulepreload">`，关闭 Vite 内联运行时 polyfill，同时保留静态 HTML 中的 `<link rel="modulepreload">` 预加载标签；
- **`css.lightningcss.errorRecovery: true`**：Vite 8 内置的 `lightningcss@1.33.0` 尚未合入 `@container anchored(...)` 解析（上游 `#1176`），开启容错后压缩产物可原样保留现代锚点容器查询且零阻断；同步以 `src/__tests__/LightningCssGuard.spec.ts` 全量扫描 `src/styles/*.css` 与所有 Vue SFC `<style>` 编译产物，仅放行白名单内已知上游解析缺口，严防真实 CSS 语法拼写错误被静默吞掉（见 PITFALLS #199）。

### 15.1 框架长效切片（Vue Core Code Splitting）

在 `vite.config.ts` 中，构建配置必须使用 Vite 8 / Rolldown 原生 `build.rolldownOptions.output.codeSplitting.groups`（及 Worker 侧 `worker.rolldownOptions.output.codeSplitting.groups`）严格将全站四大底层核心运行时固化为 `vue-core.js`：

- 范围：`@vue/`, `vue`, `pinia`, `vue-router`, `@vueuse/core`；
- 目标：将业务主入口 `index.js` 压缩至 ~23 kB (gzip)，使业务代码日常迭代时不破坏框架依赖的浏览器持久缓存（`Cache-Control: public, max-age=31536000, immutable`）；
- 红线：严禁将业务代码或 Store/Composable 强制塞入 `vue-core`，防止模块循环依赖死锁；Rolldown `codeSplitting.groups` 必须显式设置 `includeDependenciesRecursively: false`，严防 `parallax-runtime` 递归吸进 `\0vite/preload-helper.js` 导致入口与所有路由静态引入 419 KB 视差/推理运行时（PITFALLS #192）。

### 15.2 权限视图与重型弹窗异步分流（Async Components）

为了维持普通借阅访客与已登录读者首屏的极致轻巧，低频、权限专属的重型组件按形态采用两类异步分流策略并搭配 `v-if` 条件门禁：

- **非点击式视图与渐进增强画布（直接 `defineAsyncComponent`）**：
  1. **`GateView.vue`**：全屏门禁视图，在 `App.vue` 中异步挂载（已认证状态与内网免密环境 0 字节）；
  2. **`ZoomClarityCanvas.vue`**：阅读器放大态清晰度覆层画布（ADR 0042），在 `ReaderSpread.vue` 中静默按需加载（`ReaderView` 经 `rcasLifecycle.ts` 解耦静态依赖）、退出放大即卸载；
- **点击式重型弹窗与按需浮层/面板统一范式（`defineLazyModal` + 单向挂载闩 + 失败双复位/`fail()`）**：统一经 `src/composables/useLazyModal.ts` 的 `defineLazyModal(loader, onLoadError)` 声明并搭配 `*EverOpened` 单向挂载闩或条件 `v-if` 门禁（首次打开按需拉取 chunk、关闭后保活实例以维持退场过渡与焦点归还；chunk 加载失败时由 `onLoadError` 双复位开关与挂载闩卸载失败实例并提示 `MODAL_LOAD_ERROR_MESSAGE`，并在 `finally` 中强制调用 `fail()` 解除 Vue 内部 `pendingRequest` 挂起以便再次点击重试）：
  1. **`ImportPanel.vue` / `DialogueSearchPopover.vue`**：作品收录面板（`v-if="canWrite"`，普通读者首屏减负 ~20 kB）与分镜台词检索结果浮层，均在 `LibraryView.vue` 中通过 `defineLazyModal` 按需挂载；
  2. **`GuestModal.vue`**：馆长专属访客簿，在 `AppHeader.vue` 中挂载 `v-if="canWrite && guestModalEverOpened"`（访客端 0 字节）；
  3. **`CoverParallaxModal.vue`**：详情页立体鉴赏弹窗，在 `CoverCarousel.vue` 中按需挂载（常规浏览零首屏开销、不预加载 419 KB `parallax-runtime`）；
  4. **详情页 5 个管理端弹窗**（`EditMetadataModal`、`AppendPagesModal`、`ReplacePagesModal`、`ChapterGroupsModal`、`DirectPassModal`）：在 `ComicDetailView.vue` 中统一接入，常规读图进详情 0 字节、0 滚动锁与上传队列初始化；
  5. **章节页 2 个装订弹窗**（`ReplacePagesModal`、`AppendPagesModal`）：在 `ChapterView.vue`（配合 `useChapterManagement.ts`）中对齐详情页按需挂载，避免只读访客进入章节页预拉取上传暂存队列；
  6. **`ReaderSettingsPanel.vue`**：阅读器设置面板，在 `ReaderView.vue` 中按需挂载，将设置面板与 `Modal.vue` 整体剥离出阅读器首包；
- **明确不适用 `defineLazyModal` 的轻量高频交互组件（静态导入）**：
  - **`ReaderPipWindow.vue`**：`useReaderPip.ts` 在打开 PiP 窗口时通过 `DocumentFragment` 同步迁移 `document.styleSheets`，静态打入 `ReaderView` 确保样式表首开即就绪且无需 `MutationObserver` 镜像胶水；
  - **`ReaderFilmstrip.vue` / `ReaderZoomBar.vue`**：核心阅读导航与双击放大控制条（gzip 仅数 KB），保持静态导入确保首开零网络延迟；
  - **`SearchCommandMenu.vue` / `SearchHistoryMenu.vue`**：书架搜索框聚焦即现的轻量浮层（合计 ~4 KB gz），静态导入避免首次聚焦触发多路请求与弹出滞后（仅 `DialogueSearchPopover` 保持按需异步拆分）；
- **体验防御机制**：异步组件（排除 `parallax-runtime` 等按需推理运行时外）仍受 PWA Service Worker 全量预缓存管辖。馆长端点击唤起时秒级命中端侧 Cache Storage，绝对杜绝加载骨架抖动；悬停预取通过 `peekCachedDetail()` 支持详情页首帧同步水合（0 占位闪烁、0 悬停 IndexedDB 写），未预取时 `DetailActionBar` 将权限可见（`canWrite`）与占位禁用（`loading`）解耦并展示与 `ChapterCard`/`PageTile` 等比的无外框骨架；`useLibraryPage` 在路由离开与卸载时调用 `store.stopPolling()` 杜绝后台轮询泄漏。

## 16. 单本沙箱、多图源发现与图源字典规范（Single-Book Sandbox & Multi-Source Discovery）

### 16.1 全站统一图源字典（src/utils/source.ts）

- **单一真理源契约（SSOT）**：收敛各组件中散落的 `item.source === 'picacg' ? ... : ...` 硬编码三元表达式与局部 `Record<string, string>` 字典；
- **接口与映射表**：统一定义 `SourceMeta`（`key`, `name`, `shortName`, `badge`, `idLabel`, `externalUrl`），内置 `SOURCE_MAP` 字典（覆盖 `jm`、`picacg`、`local`）；
- **优雅降级与可扩展性**：对未知的新图源（如未来的 `ehentai` 等），纯函数 `getSourceMeta()` 自动转换为全大写印章并提供兜底标识名，杜绝运行时空指针或渲染为 `undefined`；
- **核心工具函数**：全站统一导入 `getSourceName`（全称）、`getSourceShortName`（简称）、`getSourceBadge`（印章徽标）、`getSourceIdLabel`（识别号标签）。

### 16.2 多图源发现排行榜（Discovery Multi-Source Module）

- **双级分段标签联动（SegmentedTabs Hierarchy）**：
  - **一级标签（图源维度）**：`〔 禁漫天堂 (JM) 〕` ⇄ `〔 哔咔漫画 (PicAcg) 〕`；
  - **二级标签（时段维度）**：动态绑定对应站点的时段特色语义：
    - 禁漫（JM）：`本周必看`（周榜）/ `本月热门`（月榜）/ `今日精选`（日榜）；
    - 哔咔（PicAcg）：`7天热门`（周榜）/ `30天热门`（月榜）/ `24小时榜`（日榜）；
- **状态解耦与换源平滑衔接**：`useDiscovery` 独立追踪 `source` 与 `timeframe` 状态，请求时带 `AbortController` 竞态取消；换源时自动清空历史源 feed（`if (feed.value?.source !== src) feed.value = null`）平滑过渡至骨架屏；父级标签变更监听杜绝 `modelValue === key` 假阳性守卫拦截（避坑 #124）；卡片（`DiscoveryCard`）根据 `getSourceShortName` 与 `getSourceBadge` 动态渲染原站跳转外链与来源印章；外链统一通过 `getSourceExternalUrl(source, sourceId)` 生成规范化 Web 阅读器链接（如哔咔标准外链 `https://picawang.com/comic/{source_id}`）。
- **方案 A 按需查看封面交互体系（Scheme A On-Demand Cover Viewing）**：
  - **默认状态（零开销）**：卡片默认保持轻量几何与排版 ID 占位，绝不主动发起图片网络请求；
  - **按需触发（Opt-In）**：当条目带有封面数据（`item.cover_url`）时，卡片右上角渲染 `〔 查看封面 〕` 悬浮触发微件（`<AppIcon name="eye" size="xs" />`）；
  - **平滑加载与收起**：点击触发后通过 `discoveryCoverUrl(source, sourceId, coverUrl)` 调用后端纯内存代理端点（依赖同源 `HttpOnly` Cookie 鉴权，不在 URL 中拼接 `?token=`）；加载过程中呈现旋转动画与骨架覆盖层，图片完全就绪后淡入展示；封面展开状态下提供高对比度 `〔 收起封面 〕`（`<AppIcon name="eye-off" size="xs" />`）半透明悬浮胶囊，可随时一键折叠回占位；
  - **网络容错与重试**：遇到网络异常时呈现专属错误覆盖层与重试按钮；
  - **条目切换自重置**：卡片监听 `props.item.id` 变动，换源或切榜时自动将 `showCover`、`coverLoading` 与 `coverError` 归零，杜绝不同漫画卡片复用时内容残留。

### 16.3 单本沙箱前端闭环与零虚假能力契约（Zero False Affordance）

- **零误导入口（Zero False Affordance）**：对于持有单本临时通行证的读者（`isDirectPass`），前端绝不提供“点击后弹 Toast 提示无权操作”的残次交互，而是从 DOM 层彻底剥除不可用入口：
  1. **详情页返回按钮**：`<AppButton v-if="!isDirectPass" class="detail-back" ... />` 物理隐藏；
  2. **顶栏来源导航**：`<nav v-if="!isDirectPass" class="site-nav" ... />` 物理隐藏；
  3. **顶栏品牌 Logo**：由跳转按钮降级为静态展示微件 `<div class="brand brand--sandbox">...</div>`（`cursor: default`），消除点击跳往书架的可能；
  4. **顶栏存储管理**：`<StoragePopover v-if="!checking && !isDirectPass" />` 物理隐藏（同时阻断首屏鉴权探测前过早挂载估算容量）；
  5. **章节列表缓存按钮**：`<AppButton v-if="canWrite && ..." />` 物理隐藏；
  6. **借阅凭证浮层**：移除“复制入馆链接（换设备看）”入口与 PIN 码引导，印章更新为 `〔 单本沙箱 〕`；
  7. **末页完读卡片**：隐藏“返回书架”按钮，跨本推荐数组彻底置空；
  8. **防二次扩散（URL Sanitation）**：直达链接 `?token=...` 验证成功后，前端立即触发 `window.history.replaceState` 清除 URL 里的 token 参数；
  9. **顶栏图源请求静默收拢（Consolidated Guard）**：`AppHeader.vue` 中的 `fetchProviders()` 在入口处以 `if (checking.value || isDirectPass.value || !route.name || route.name === 'reader') return` 守卫阻断（并在鉴权就绪与 `onAuthSuccess` 后触发，兼容免密模式），彻底消除未鉴权探活前、阅读器路由与单本沙箱对 `/api/providers` 的冗余/越权请求与控制台 403 噪音；
  10. **WebMCP 按需加载与休眠（Lazy WebMCP & Dormancy）**：各视图统一经 `useLazyWebMCP.ts` 按需动态加载（仅在宿主暴露 `document.modelContext.registerTool` 且 `!checking && (!authRequired || authenticated) && !isDirectPass` 时 `import()` 工具模块，并在冷启动 `checking` 阶段即提前注册 `waitForToolsUntil?.(promise)` 覆盖鉴权探活与异步加载全链路就绪通知，兼容免密模式），模块入口亦保留 `if (isDirectPass.value) return` 双保险，杜绝非 WebMCP 浏览器首包冗余与单本沙箱穿透；
  11. **单本直达签发弹窗（DirectPassModal.vue）**：馆长专属“纸间藏书借阅笺”隐喻弹窗，严守 Cowen-4 黄金认知时效选项（2h/24h/3d/7d）、原生 ARIA RadioGroup 键盘焦点流转与起始页码越界实时校验。
- **路由级沙箱强制钳位（Router Navigation Guard）**：
  - 在 `router.beforeEach` 中，单本读者只要尝试访问非本作路径（无论是手动改 URL 还是脚本触发），全自动强制无感重定向回当前单本详情页（`/comic/${source}/${sourceId}`）。

### 16.4 多章节追更巡检与 WebMCP 批量收录前端契约（Auto-Update & Batch Import）

- **多章节追更状态感知（MetadataPanel.vue）**：
  - **展示条件**：仅当作品为多章节且图源非本地（`chapters.length > 1 && source !== 'local'`）时渲染追更行与徽章；单话作品与本地导入作品完全不呈现；
  - **活跃追更状态**：未重新装订且巡检周期大于 0 时，标注 `〔 追更中 〕` 徽章，显示当前巡检周期（如 `每 15 天巡检`）；周期为 0 时显示 `已关闭自动巡检`，不挂徽章；
  - **重新装订豁免**：若作品被馆长重新装订（`custom_pages: true`），状态显示 `已重新装订保护（跳过远端追更）`，杜绝覆盖。
- **案头未读更新置顶与新话印章（ComicCard.vue / useLibraryFilter.ts）**：
  - **置顶条件**：凡翻阅过但追加了新画页的作品（`hasNewChapters = ci.page_count > urp.total_pages && urp.total_pages > 0`），在书架默认 `sort=recent` 排序中赋予 Tier 0 最高置顶优先级，排在案头最前方；
  - **视觉印章**：封面卡片悬挂朱砂印章 `新话 · last_page P / page_count P` 强化视觉感知；读者开卷翻阅新话后，阅读记录与当前总页数对齐，无感自愈归位回原本的历史入馆时序。
- **追更周期设置（EditMetadataModal.vue）**：
  - 仅对非本地多章节作品展示追更下拉选框：`15 天（默认）` / `7 天` / `30 天` / `关闭`；保存后联动更新后端与数据库影子索引。
- **WebMCP 批量收录规范（useShelfWebMCP.ts）**：
  - **工具标识**：`shelf_batch_import_comics`；
  - **图源强契约**：`source`（`jm` / `picacg` / `local`）为必填项，单批次严格同源，杜绝跨平台车号冲突；
  - **输入契约**：`items` Schema 严格定义为纯文本类型（`type: 'string'`），以规避 Chrome DevTools WebMCP 检查面板对联合或复杂类型的输入控件渲染缺陷；支持换行/逗号/分号分隔的纯文本输入，自动容错剥离 Markdown 列表点（`-`、`*`、`•`）与数字编号（`1.`、`2)`、`3、`）；
  - **防护不变量**：以 `5 秒` 安全间隔串行排队防风控，单次最多 50 本；单例互斥锁快速失败（Fail-Fast）拦截并发调用；单本失败隔离容错；已存在藏书命中缓存标记 `skipped`，不改动其红心与标签；红心或标签没有生效时写入该条 `warnings`，汇总 `message` 标明有警告的本数；返回 `{ total, succeeded, skipped, failed, results }` 报告。

## 17. 字面量与业务语义

- **保留含义明确的字面量**：只判断空字符串时直接写 `value === ''`，不要替换成 `EMPTY_STRING`。空字符串、纯空白、未赋值和有效的 `0` 不等价，不要顺手改用 `!value` 或加 `trim()`。`length === 0` 和数组索引转全局页码的 `index + 1` 也可以直写。
- **命名看不出用途的规则**：上限、阈值、默认值和估算值若不能从使用处看出业务含义，就在拥有规则的模块中命名。时间、容量等需要区分单位时，把单位写进名称（如 `_MS`、`_BYTES`）。只合并表达同一规则的值，不因数值相同而共用常量。
- **把业务状态与文字区分开**：如果空字符串或展示文案还表示「未选择」「不限」等状态，在业务判断处让代码说出实际含义，优先复用现有类型或常量。仅清理字面量时，维持输入、输出及边界行为不变。
- **已收口的跨模块单源常量（优先复用，勿重复定义）**：
  - 书库分页与追更：`src/api/modules/library.ts`（`DEFAULT_LIBRARY_PAGE_SIZE = 24`、`MAX_LIBRARY_PAGE_SIZE = 120`、`DEFAULT_AUTO_UPDATE_INTERVAL_DAYS = 15`）；
  - 访客门禁与通行证：`src/api/modules/auth.ts`（`MIN/MAX_GUEST_PIN_LENGTH`、`GUEST_PIN_PATTERN`、`MAX_GUEST_NICKNAME_LENGTH`、`MIN/MAX_DIRECT_PASS_TTL_SECONDS`）；
  - 检索与筛选：`src/api/modules/search.ts`（`MIN_DIALOGUE_QUERY_LENGTH = 2`）、`src/utils/libraryFilterCore.ts`（`MAX_LIBRARY_FILTER_TAGS = 5`）、`src/utils/source.ts`（`ALL_LIBRARY_SOURCES = ''`）；
  - 阅读器设置与 WebMCP 入口同步复用 `src/composables/useReaderSettings.ts` 的 `MIN/MAX_AUTO_TURN_INTERVAL_SECONDS`（`1~300`），并做 `Number.isFinite` 钳位。

## 18. 扁平控制流与安全分发

- **早返回与扁平分发**：按键分发、菜单动作或同质多分支（≥ 3 支）优先用 `switch`、模块级 `Map` 或 `Record` 查表，函数主路径用早返回守卫消解 ≥ 4 层嵌套。
- **防原型污染查表**：使用普通对象（`Record`）承接动态或不可信键（如 `event.key`、外部参数）前必须经 `Object.hasOwn(map, key)` 校验，或直接改用 `Map.get()`。
- **不过度抽象**：≤ 3 支的异质条件守卫（如空值检查、级联 `Escape` 退出）直接写扁平 `if` 即可，不因单一场景强拆策略表。
