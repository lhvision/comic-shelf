# JavaScript 前瞻技术雷达（JavaScript Foresight Radar）

> **用途**：纸间（Paper Room）项目的 JavaScript / Web API 现代特性追踪文档。记录已落地用法、降级方案与尚在草案中的特性，供下一次迭代直接查阅，无需重复阅读 MDN、Can I Use 或频繁翻阅技术博客与 TC39 规范草案。
>
> **目标浏览器基线**：**Chromium 148+（桌面端及 Android 10+ Chrome / Edge / WebView 148+、Samsung Internet 31.0+）与 Safari / iOS / iPadOS 27.3+**（显式不考虑 Firefox 兼容，见 `AGENTS.md` 不变量 6；桌面端专属、安全上下文与 Android 12+ Vulkan WebGPU 等受限能力统一保留特性探测与优雅降级）。
>
> **维护约定**：每次引入新 JS 特性或发现规范升级时，更新对应条目的 **状态** 与 **用法片段**。坚守零外部侵入性 Polyfill、零实验性 Babel 宏插件的工程底线。

---

## 目录

1. [兼容性快查表](#1-兼容性快查表)
2. [已落地特性（Shipped）](#2-已落地特性shipped)
   - [2.1 `Promise.withResolvers()` — 异步承诺与状态解耦控制（Baseline 2024）](#21-promisewithresolvers--异步承诺与状态解耦控制baseline-2024)
   - [2.2 `Promise.try()` — 统一同步与异步错误边界（Baseline 2025）](#22-promisetry--统一同步与异步错误边界baseline-2025)
   - [2.3 `AbortSignal.any()` 与 `AbortSignal.timeout()` — 原生复合取消信号管线（Baseline 2024）](#23-abortsignalany-与-abortsignaltimeout--原生复合取消信号管线baseline-2024)
   - [2.4 `HTMLImageElement.prototype.decode()` — 异步离屏图片解码管线（Baseline 2020）](#24-htmlimageelementprototypedecode--异步离屏图片解码管线baseline-2020)
   - [2.5 `Set.prototype` 原生集合运算 — 零分配标签过滤体系（Baseline 2024）](#25-setprototype-原生集合运算--零分配标签过滤体系baseline-2024)
   - [2.6 `Map.groupBy` / `Object.groupBy` — 声明式多维数据聚合（Baseline 2024）](#26-mapgroupby--objectgroupby--声明式多维数据聚合baseline-2024)
   - [2.7 `Intl.Collator` — 高性能本地化文本排序与拼音对齐（Baseline 2020）](#27-intlcollator--高性能本地化文本排序与拼音对齐baseline-2020)
   - [2.8 `WeakMap` 弱引用缓存 — 高频列表检索与多维度元数据无泄漏记忆（Baseline）](#28-weakmap-弱引用缓存--高频列表检索与多维度元数据无泄漏记忆baseline)
   - [2.9 Module Web Workers 与极简结构化通信 — 海量藏书主线程 CPU 卸载（Baseline 2023）](#29-module-web-workers-与极简结构化通信--海量藏书主线程-cpu-卸载baseline-2023)
   - [2.10 Vue 3.5/3.6 现代语法与零胶水实现（`useTemplateRef` & `defineModel`）](#210-vue-3536-现代语法与零胶水实现usetemplateref--definemodel)
   - [2.11 `Element.prototype.setPointerCapture()` — 指针独占捕获与防点击截胡实战（Baseline 2020）](#211-elementprototypesetpointercapture--指针独占捕获与防点击截胡实战baseline-2020)
   - [2.12 原生基线 API 收敛（`URL.parse` / `Array` 不可变方法 / `scrollend` / View Transitions Level 2 / bfcache 安全落盘）](#212-原生基线-api-收敛urlparse--array-不可变方法--scrollend--view-transitions-level-2--bfcache-安全落盘)
3. [渐进增强特性（Progressive Enhancement & Newly Available）](#3-渐进增强特性progressive-enhancement--newly-available)
   - [3.1 Iterator Helpers — 生成器流式管道与惰性求值（Baseline 2025）](#31-iterator-helpers--生成器流式管道与惰性求值baseline-2025)
   - [3.2 Explicit Resource Management（`using` / `Symbol.dispose`）— 声明式 RAII 作用域资源清理](#32-explicit-resource-managementusing--symboldispose--声明式-raii-作用域资源清理)
   - [3.3 `Temporal API` — 新一代不可变高精度时间与时区系统（Stage 3-4）](#33-temporal-api--新一代不可变高精度时间与时区系统stage-3-4)
   - [3.4 Import Attributes（`with { type: 'json' }`）— 声明式静态模块导入属性（Baseline 2025 / ES2025）](#34-import-attributeswith--type-json--声明式静态模块导入属性baseline-2025--es2025)
   - [3.5 OPFS（Origin Private File System）— 源私有文件系统与流式高性能本地落盘（Baseline 2023）](#35-opfsorigin-private-file-system--源私有文件系统与流式高性能本地落盘baseline-2023)
   - [3.6 HTML-in-Canvas（`<canvas content="drawable">`）— DOM 子树 Canvas 栅格化（Chrome / Android / Edge 157+）](#36-html-in-canvascanvas-contentdrawable--dom-子树-canvas-栅格化chrome--android--edge-157)
   - [3.7 Vue 3.6 Vapor Mode — 去虚拟 DOM 响应式直接编译（Newly Available 2026）](#37-vue-36-vapor-mode--去虚拟-dom-响应式直接编译newly-available-2026)
   - [3.8 `Math.sumPrecise()` — 浮点无损精确求和与多维数值规约（TC39 Stage 4 / Baseline 2026）](#38-mathsumprecise--浮点无损精确求和与多维数值规约tc39-stage-4--baseline-2026)
   - [3.9 WebMCP (`document.modelContext`) — 浏览器原生模型上下文协议与 Agent 意图直达（Origin Trial 2026）](#39-webmcpdocumentmodelcontextregistertool--浏览器原生模型上下文协议与-agent-意图直达origin-trial-2026)
   - [3.10 `Document Picture-in-Picture API` — 桌面悬浮阅览窗（Desktop Progressive Enhancement）](#310-document-picture-in-picture-api--桌面悬浮阅览窗desktop-progressive-enhancement)
   - [3.11 `Prioritized Task Scheduling (scheduler.postTask)` 与 `IDBTransactionOptions.durability` — 低优先级后台调度与松弛事务落盘](#311-prioritized-task-scheduling-schedulerposttask-与-idbtransactionoptionsdurability--低优先级后台调度与松弛事务落盘)
   - [3.12 `CSS.supports()` 探测契约与 CSS Wrapped 2026 DOM/JS API 筛选归档](#312-csssupports-探测契约与-css-wrapped-2026-domjs-api-筛选归档)
4. [实验草案特性（Experimental / Stage 1-2 Proposals）](#4-实验草案特性experimental--stage-1-2-proposals)
   - [4.1 模式匹配（Pattern Matching: `match / when`）](#41-模式匹配pattern-matching-match--when)
   - [4.2 管道运算符（Pipeline Operator: `\|>` 与 Topic `%`）](#42-管道运算符pipeline-operator--与-topic-)
   - [4.3 不可变复合类型（Record & Tuple: `#{}` 与 `#[]`）](#43-不可变复合类型record--tuple--与-)
   - [4.4 高精度进位数值类型（Decimal: `0.1m`）](#44-高精度进位数值类型decimal-01m)
   - [4.5 安全赋值操作符与 Try 表达式（Safe Assignment `?=`）](#45-安全赋值操作符与-try-表达式safe-assignment-)
5. [升级路线图（Roadmap）](#5-升级路线图roadmap)
6. [参考资源（MDN & 博客专栏）](#6-参考资源mdn--博客专栏)

---

## 1. 兼容性快查表

> 数据来源：MDN BCD (Browser Compatibility Data) + Can I Use，更新于 2026-12。本项目目标基线：**Chromium 148+（桌面端及 Android 10+ Chrome / Edge / WebView 148+、Samsung Internet 31.0+）& Safari / iOS / iPadOS 27.3+**（不考虑 Firefox）。表中 `Chrome / Android` 列版本号默认同时对应桌面端与 Chrome for Android / Android System WebView；存在桌面独占或移动端硬件门槛差异的条目均显式标注。

| 特性 / API                                                              |                             Chrome / Android                              |             Firefox              |       Safari        |        规范状态 / Baseline        |                                                                         本项目落地状态                                                                         |
| :---------------------------------------------------------------------- | :-----------------------------------------------------------------------: | :------------------------------: | :-----------------: | :-------------------------------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------: |
| **`Promise.withResolvers()`**                                           |                                   119+                                    |               121+               |        17.4+        |         ✅ Baseline 2024          |                         ✅ 已落地（原生直调，已移除历史 `utils/promise.ts` 垫片：`router` / `offlineDb` / `useOfflineStorage` / 单测）                         |
| **`Promise.try()`**                                                     |                                   128+                                    |               134+               |        18.2+        |         ✅ Baseline 2025          |                       ✅ 已落地（原生直调，已移除垫片：`src/api/core/http.ts` `notifyUnauthorized` / `notifyAuthSuccess` 鉴权回调隔离）                        |
| **`AbortSignal.any()`**                                                 |                                   116+                                    |               124+               |        17.4+        |         ✅ Baseline 2024          |                                      ✅ 已落地（`src/api/core/http.ts` 原生复合取消，已移除旧版 `addEventListener` 回退）                                      |
| **`AbortSignal.timeout()`**                                             |                                   124+                                    |               100+               |         16+         |         ✅ Baseline 2024          |                                           ⚠️ 架构决策（因无法提前取消定时器，短命 RPC 采用受控定时器 + 原生 `any`）                                            |
| **`Set` 集合运算 (`isSubsetOf` 等)**                                    |                                   122+                                    |               127+               |         17+         |         ✅ Baseline 2024          |                               ✅ 已落地（`src/utils/libraryFilterCore.ts`：`WeakMap` 标签集缓存 + `Set.prototype.isSubsetOf()`）                               |
| **`Map.groupBy` / `Object.groupBy`**                                    |                                   117+                                    |               119+               |        17.4+        |         ✅ Baseline 2024          |                                                 📋 基线已就绪（待按需落地，当前 `src/` 0 处调用，见 Phase 4b）                                                 |
| **`Array` 不可变与索引方法 (`toSorted` / `with` / `toSpliced` / `at`)** |                            110+<br>_(at 92+)_                             |        115+<br>_(at 90+)_        | 16+<br>_(at 15.4+)_ |         ✅ Baseline 2023          |                                    ✅ 已落地（`useUploadQueue` / `useFileStaging` / `stores/library` / `useSearchHistory`）                                    |
| **`URL.parse()`**                                                       |                                   126+                                    |               126+               |         18+         |         ✅ Baseline 2024          |                                                   ✅ 已落地（`src/api/core/urls.ts` `withWidth` 零异常解析）                                                   |
| **`Element` `scrollend` 事件**                                          |                                   114+                                    |               109+               |        26.2+        |       ✅ Baseline 2025/2026       |                      ✅ 已落地（`useReaderNavigation.ts` 原生直调 + `AbortSignal` 托管生命周期，已移除 `onscrollend` 探测与每帧进度回退）                      |
| **`Fetch Priority` (`fetch(..., { priority })`)**                       |                                   101+                                    |               132+               |        17.2+        |         ✅ Baseline 2024          |     ✅ 已落地（`src/api/core/http.ts` `RequestOptions.priority`，后台探测 `memoizedProviders`/`cacheJobs`/`imageSearchStatus` 与卡片悬停预取传入 `'low'`）     |
| **`pagehide` + `visibilitychange` (bfcache 落盘)**                      |                                  全支持                                   |              全支持              |       全支持        |   ✅ Baseline Widely Available    |                                         ✅ 已落地（`useLastRead.ts` 以 VueUse `useEventListener` 取代 `beforeunload`）                                         |
| **`crypto.randomUUID()`**                                               |                                    92+                                    |               95+                |        15.4+        |         ✅ Baseline 2021          |                                                    ✅ 已落地（`useSearchHistory.ts` 原生随机唯一标识生成）                                                     |
| **`HTMLImageElement.decode()`**                                         |                                    65+                                    |               68+                |         11+         |         ✅ Baseline 2020          |                     ✅ 已落地（`ComicPageImage` 解码门控揭示 + `useReaderNavigation` 有界 LRU 预解码池，已移除过时 `typeof decode` 守卫）                      |
| **`Element.setPointerCapture()`**                                       |                                    55+                                    |               59+                |         13+         |         ✅ Baseline 2020          |                                         ✅ 已落地（`usePageZoom` / `ReaderFilmstrip` 延迟接管与 `lostpointercapture`）                                         |
| **`Document Picture-in-Picture API`**                                   |                         116+💻<br>_(Android ❌)_                          |     151+💻<br>_(Android ❌)_     |         ❌          |       🔶 Limited (仅桌面端)       |                                             ✅ 桌面端渐进落地（`useReaderPip`，HTTPS 安全上下文 + 移动端静默隐藏）                                             |
| **`scheduler.postTask()` (Prioritized Task Scheduling)**                |                                    94+                                    |               142+               |         ❌          |      🔶 Limited Availability      |    ✅ 已落地（`useIdlePrefetch.ts` 与 `scheduleBackgroundTask` 合并收敛，复用至路由预热/阅读器/识图/存储，Safari 降级 `requestIdleCallback`/`setTimeout`）     |
| **`IDBTransactionOptions.durability: 'relaxed'`**                       |                                    83+                                    |               126+               |        17.2+        |         ✅ Baseline 2024          |                      ✅ 已落地（`src/utils/offlineDb.ts` 缓存快照与详情写事务直接调用 Baseline 松弛落盘；`offline_actions` 保持 strict）                       |
| **WebGPU API (`navigator.gpu`)**                                        | 144+💻 _(113+ Win/macOS)_<br>121+📱 _(Android 12+ Vulkan；146+ 兼容模式)_ | 141+💻 _(Win/macOS; Android ❌)_ |         26+         | 🔶 Limited (需 HTTPS / GPU 驱动)  |              ✅ 已落地（`CoverParallaxModal` / `rcasRuntime` WebGL2 兜底 / `useTileUpscaler` + `tileSrWorker` `wasmBinary` 按需 Cache API 缓存）               |
| **`Intl.Collator`**                                                     |                                    24+                                    |               29+                |         10+         |         ✅ Baseline 2020          |                                                    ✅ 已落地（`useLibraryFilter.ts` 中文拼音极速排序引擎）                                                     |
| **`WeakMap` 弱引用缓存模式**                                            |                                    36+                                    |                6+                |         8+          |            ✅ Baseline            |                                                ✅ 已落地（`useLibraryFilter.ts` 藏书全文字段小写搜索索引缓存）                                                 |
| **Module Web Workers (`type: 'module'`)**                               |                                    80+                                    |               114+               |         15+         |         ✅ Baseline 2023          |                                          ✅ 已落地（`useLibraryFilter.ts` / `libraryFilter.worker.ts` 万级检索卸载）                                           |
| **`Math.sumPrecise()` 高精求和**                                        |                                   147+                                    |               137+               |        26.2+        |         ✅ Baseline 2026          |                       ✅ 已落地（`src/utils/math.ts` 门面 + 离线容量统计；浏览器端 148+/27.3+ 全通，仅因 Node.js 尚无原生实现保留兜底）                        |
| **WebMCP (`document.modelContext`)**                                    |                        149+OT💻<br>_(Android ⏳)_                         |                ❌                |         ❌          |    🔶 Origin Trial 2026 (桌面)    | ✅ 已落地（`useLazyWebMCP` 按需加载 + `waitForToolsUntil` 覆盖鉴权与加载全链路；Chrome 154+ `consequentialHint` / 159+ `outputSchema` 待 `@vueuse/core` 跟进） |
| **Import Attributes (`with { type }`)**                                 |                                   123+                                    |               138+               |        17.2+        |         ✅ Baseline 2025          |                                                          📋 路线图（模块化 JSON 元数据与多语言字典）                                                           |
| **OPFS (`getDirectory()`)**                                             |                                    86+                                    |               111+               |        15.2+        |         ✅ Baseline 2023          |                                           📋 储备特性（单体大文件流式落盘/整本离线包/字体；网络图片走 CacheStorage）                                           |
| **Iterator Helpers (`.map()/.take()`)**                                 |                                   122+                                    |               131+               |        18.4+        |         ✅ Baseline 2025          |                                                          📋 路线图（IndexedDB 游标与分批上传流水线）                                                           |
| **`using` (Explicit Resource Mgmt)**                                    |                                   134+                                    |               141+               |        27.3+        | ✅ Baseline 2026 _(Safari 27.3+)_ |                                                         📋 路线图（Canvas Context / ObjectURL 作用域）                                                         |
| **`Temporal API`**                                                      |                                   144+                                    |               139+               |        27.3+        | ✅ Baseline 2026 _(Safari 27.3+)_ |                    ✅ 已落地（`src/utils/format.ts` / `DirectPassModal.vue` 原生解析与本地化格式化；热点数值排序与内部 `Date.now()` 不变）                     |
| **`Uint8Array.fromBase64()`**                                           |                                   140+                                    |               133+               |        18.2+        |       ✅ Baseline 2025/2026       |                         ✅ 已落地（`useShelfWebMCP.ts` 同步解码以图搜图 Base64 图像数据，取代 `fetch(dataUri)` / `atob` 手工字节循环）                         |
| **`Document.ariaNotify()`**                                             |                                   141+                                    |               150+               |         27+         |         ✅ Baseline 2026          |                             ⏳ 雷达观测（Toast 已具完整 `aria-live`；ChromeOS 空实现与 macOS VoiceOver 并发播报 caveat 暂不叠加）                              |
| **Vue 3.6 Vapor Mode (`<template vapor>`)**                             |                                  全支持                                   |              全支持              |       全支持        |           🔶 Vue 3.6 RC           |                                                              ✅ 局部探针已落地（`PageTile.vue`）                                                               |
| **Vue `useTemplateRef()` 模板引用**                                     |                                  全支持                                   |              全支持              |       全支持        |          ✅ Vue 3.5+ GA           |                                             ✅ 已落地（全站 20+ 组件模板引用强类型化，彻底消灭 `ref(null)` 样板）                                              |
| **Vue `defineModel()` 声明式双向绑定**                                  |                                  全支持                                   |              全支持              |       全支持        |          ✅ Vue 3.4+ GA           |                                            ✅ 已落地（`Modal` / `AppPopover` / `TagFilterBar` 等双向绑定胶水清零）                                             |
| **HTML-in-Canvas (`content="drawable"`)**                               |            157+<br>_(含 Android；148–156 与 Samsung 31.0 ❌)_             |                ❌                |         ❌          |      🔶 Limited (2026-10/11)      |                     ⚠️ 前瞻雷达（基线内 148–156、Samsung 31.0 及 Safari 27.3+ 不支持；严禁用于长列表；仅作 157+ 零 polyfill 按需导出储备）                     |
| **`CSS.supports()` 静态方法**                                           |                         28+<br>_(单参免括号 61+)_                         |          22+<br>_(55+)_          |    9+<br>_(11+)_    |   ✅ Baseline Widely Available    |                   📋 探测契约（`src/` 零调用：优先 CSS `@supports` / `if(supports(...))`，不迁移既有原型探测，禁用于行为差异判定，见 §3.12）                   |
| **`AnimationEvent.animation`**                                          |                          151+<br>_(Samsung ❌)_                           |               152+               |         27+         |    ✅ Baseline Newly Available    |                                       ⏳ 雷达观测（`src/` 0 处 `animationend` / `getAnimations()` 手写监听，维持纯 CSS）                                       |
| **`[focusgroup]`（HTML 全局属性）**                                     |                          150+<br>_(Samsung ❌)_                           |                ❌                |         ❌          |          🧪 Experimental          |                                          ⏳ 雷达观测（非标准草案；工具栏与快捷键导航已有完备实现，详见 `CSS_RADAR`）                                           |
| **模式匹配 (`match / when`)**                                           |                                    ❌                                     |                ❌                |         ❌          |            🧪 Stage 1             |                                                                🚫 严禁引入转译插件，纯草案观测                                                                 |
| **管道运算符 (`\|>`)**                                                  |                                    ❌                                     |                ❌                |         ❌          |            🧪 Stage 2             |                                                                🚫 严禁引入转译插件，纯草案观测                                                                 |
| **`Record & Tuple` (`#{} / #[]`)**                                      |                                    ❌                                     |                ❌                |         ❌          |            🧪 Stage 2             |                                                                🚫 严禁引入转译插件，纯草案观测                                                                 |
| **`Decimal` (`0.1m`)**                                                  |                                    ❌                                     |                ❌                |         ❌          |            🧪 Stage 1             |                                                               🚫 纸间无浮点货币场景，纯草案观测                                                                |
| **安全赋值 (`?=`) / Try 表达式**                                        |                                    ❌                                     |                ❌                |         ❌          |            🧪 Stage 1             |                                                                   🚫 语法尚未定稿，暂不采用                                                                    |

**图例**：✅ 已落地 · 🔶 部分/最新可用 · 🧪 实验草案 · ❌ 未原生支持 · 🚫 本项目不采用

---

## 2. 已落地特性（Shipped）

### 2.1 `Promise.withResolvers()` — 异步承诺与状态解耦控制（Baseline 2024）

**MDN**：[Promise.withResolvers()](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/withResolvers)  
**Baseline**：2024 · Chrome / Chrome Android 119+ · Firefox 121+ · Safari / iOS 17.4+ · Node.js 22.0+ · Bun 1.0+  
**参考**：[张鑫旭 Promise.try()和Promise.withResolvers()作用速览](https://www.zhangxinxu.com/wordpress/2026/01/promise-try-withresolvers/)  
**本项目落地位置**（双引擎基线下已删除历史兼容垫片 `src/utils/promise.ts`，全仓原生直调）：

- `src/router/index.ts`（路由级 View Transition 异步推进契约）
- `src/utils/offlineDb.ts` & `src/composables/useOfflineStorage.ts`（IndexedDB 事务封装与 1.5s 清理兜底定时器）
- `src/__tests__/useImageSearch.spec.ts`（单测请求插桩与按需完成控制）

#### 核心原理与解决的反模式

传统 JavaScript 中，若要在 Promise 构造器外部根据事件流或异步回调触发状态解决，必须先在作用域外部声明变量，再在构造器回调内闭包逃逸赋值：

```ts
// ❌ 经典反模式：逃逸变量、外部可变状态、非空类型断言
let resolveFetch!: (res: Response) => void
const pendingPromise = new Promise<Response>((resolve) => {
  resolveFetch = resolve
})
```

在 Chromium 148+ / Samsung 31.0+ & Safari/iOS 27.3+ 基线下直接调用原生 `Promise.withResolvers()`，Promise 实例与其控制函数以单源元组形式一次性返回：

```ts
// ✅ 纸间标准范式：原生直调，一行解构即用，零垫片、不可变且具备单次落地保障
const { promise: pendingPromise, resolve: resolveFetch } = Promise.withResolvers<Response>()
```

#### 实战样板 A：`router/index.ts` 路由过渡与零死锁超时守卫

在跨页路由 `beforeResolve` 钩子中，通过原生 `Promise.withResolvers()` 构造可控路由放行承诺，并配合 350ms `VIEW_TRANSITION_GUARD_TIMEOUT_MS` 超时守卫与 `document.startViewTransition({ update, types })`，既消除外部 `let resolve!` 非空断言，又杜绝 WebKit / iPadOS 下快照被抢占时的路由挂死：

```ts
const { promise, resolve } = Promise.withResolvers<void>()
let resolved = false
const safeResolve = () => {
  if (!resolved) {
    resolved = true
    resolve()
  }
}

const timeoutId = setTimeout(safeResolve, VIEW_TRANSITION_GUARD_TIMEOUT_MS)
const transition = document.startViewTransition({
  update: performUpdate,
  types: [direction],
})
transition.ready.catch(safeResolve)
transition.updateCallbackDone.catch(safeResolve)
transition.finished.catch(() => {})
```

#### 实战样板 B：`useOfflineStorage.ts` 优雅竞争定时器

IndexedDB 在连接未彻底断开时执行 `deleteDatabase` 极易触发 `blocked` 挂死。通过原生 `Promise.withResolvers()` 绑定 1.5s 兜底定时器，消灭了原先手写的 `let settled = false` 标记位（利用了 Promise 原生具备的幂等兑现特性）：

```ts
const { promise, resolve } = Promise.withResolvers<void>()
const timer = setTimeout(resolve, 1500)

const openReq = indexedDB.open(dbName)
openReq.onsuccess = () => {
  // 业务处理完成直接 resolve，即便 1.5s 超时后触发也不会产生二次执行副作用
  resolve()
}
```

---

### 2.2 `Promise.try()` — 统一同步与异步错误边界（Baseline 2025）

**MDN**：[Promise.try()](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/try)  
**Baseline**：2025 · Chrome / Chrome Android 128+ · Firefox 134+ · Safari / iOS 18.2+ · Node.js 23.0+ · Bun 1.1+  
**参考**：[张鑫旭 Promise.try()和Promise.withResolvers()作用速览](https://www.zhangxinxu.com/wordpress/2026/01/promise-try-withresolvers/)  
**本项目落地位置**（双引擎基线下已删除 `src/utils/promise.ts` 垫片，直接调用原生 `Promise.try()`）：

- `src/api/core/http.ts`（`notifyUnauthorized` / `notifyAuthSuccess` 鉴权回调隔离）

#### 核心原理与设计哲学

当一个高阶函数接受由使用者传入的回调 `callback: () => T | Promise<T>` 时，传统 `new Promise(resolve => resolve(callback()))` 存在隐患：如果 `callback` 在同步阶段直接 `throw new Error()`，在缺乏顶层 `try/catch` 的调用点会直接导致未捕获异常抛出，中断主调用链。

`Promise.try(callback)` 的语义为：

1. 立即执行 `callback`；
2. 若同步抛出错误，直接返回 rejected Promise，错误不会逸出为未捕获异常；
3. 若同步返回普通值，封装为 resolved Promise；
4. 若返回已有的 Promise，平滑连缀到下游。

#### 张鑫旭专栏关键勘误与纸间守则

1. **宏任务错误不可捕获**：`Promise.try` **不能**捕获脱离上下文的宏任务内部错误（如 `setTimeout(() => { throw err }, 100)`）。宏任务必须在自身内部包裹 Promise；
2. **纯 async/await 下无需滥用**：在普通线性 `async function` 中，原生 `try/catch` 结构更为直观高效；`Promise.try` 的主战场在于**公共门面库、生命周期 Hook 触发器、Composable 外部注入函数隔离**。

#### 纸间原生直调范式（`src/api/core/http.ts`）

在 Chromium 148+ / Samsung 31.0+ & Safari/iOS 27.3+ 基线下无需包装垫片，直接在广播器等公共入口原生调用 `Promise.try(handler)` 隔离同步/异步异常（注意：热路径如 `useReaderNavigation.ts` LRU 图片预解码池保持 `try { Promise.resolve(item.image.decode()) }` 零额外微任务跳数快路径）：

```ts
export function notifyUnauthorized(): void {
  for (const handler of unauthorizedHandlers) {
    Promise.try(handler).catch(() => {})
  }
}
```

---

### 2.3 `AbortSignal.any()` 与受控生命周期超时 — 原生复合取消信号管线（Baseline 2024）

**MDN**：[AbortSignal.any()](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/any_static) · [AbortSignal.timeout()](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static)  
**Baseline**：2024 · Chrome / Chrome Android 116+（`any`）/ 124+（`timeout`）· Firefox 124+ · Safari / iOS 17.4+（`any`）/ 16+（`timeout`）· Node.js 20.3+  
**本项目落地位置**：`src/api/core/http.ts`（底层 HTTP 请求拦截与主动/超时联合取消；消费侧 `useUploadQueue.ts`、`useChapterCache.ts`、`stores/library.ts` 等统一通过局部 `AbortController` 透传 `callerSignal`，在作用域销毁或新请求到达时主动中止在途请求）

#### 为什么不裸用 `AbortSignal.timeout()`？（MDN 警示与架构权衡）

MDN 官方文档与 W3C DOM 规范明确警示：

> _"AbortSignal.timeout() does not provide a way to cancel its timeout. Finishing the operation early... does not cancel the timeout... If resources are constrained and you want to definitively cancel timeouts early, use an AbortController with setTimeout() instead, and call clearTimeout() when the operation finishes."_

在日常高频短生命周期 RPC（如搜索防抖请求、封面懒加载、章节状态拉取）中，请求通常在数十毫秒内即兑现。若直接裸用 `AbortSignal.timeout(15000)`，该定时器在请求结束后仍会在浏览器引擎内部挂满 15 秒并持有引用，在频繁页面切换或热重载时会导致大量悬空定时器堆积，阻碍垃圾回收（GC）。

#### 纸间最佳架构实践：受控定时器 + 原生 `AbortSignal.any()`

纸间采取两者优势结合的工程范式：

1. **可控超时生命周期**：采用 `AbortController` + `setTimeout`，并在请求 `finally` 阶段立即执行 `clearTimeout(timer)`，杜绝无意义定时器空转；
2. **零胶水复合信号合成**：当调用方传入 `callerSignal` 时，直接通过原生 `AbortSignal.any([controller.signal, callerSignal])` 交由引擎底层合成，**彻底消除手写 `addEventListener('abort')` 与 `removeEventListener` 的样板胶水与闭包泄漏风险**；
3. **一致的异常模型与已中止短路**：超时发生时保持统一的人性化 `TimeoutError: 请求超时，请重试` 提示；若 `callerSignal` 已提前中止，在分配定时器前直接短路返回；
4. **移除过时回退**：Chromium 148+ / Samsung 31.0+ & Safari/iOS 27.3+ 双引擎已全面内置 `AbortSignal.any()`，`src/api/core/http.ts` 已彻底删除历史 `addEventListener('abort')` / `removeEventListener` 降级分支。

```ts
// ✅ 纸间现代复合信号标准（src/api/core/http.ts）
function combineSignals(
  timeoutMs: number,
  callerSignal?: AbortSignal | null,
): { signal: AbortSignal; cleanup: () => void } {
  if (callerSignal?.aborted) {
    return { signal: callerSignal, cleanup: () => {} }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new DOMException('请求超时，请重试', 'TimeoutError'))
  }, timeoutMs)

  const cleanup = () => {
    clearTimeout(timer)
  }

  return {
    signal: callerSignal ? AbortSignal.any([controller.signal, callerSignal]) : controller.signal,
    cleanup,
  }
}
```

---

### 2.4 `HTMLImageElement.prototype.decode()` — 异步离屏图片解码管线（Baseline 2020）

**MDN**：[HTMLImageElement.decode()](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/decode)  
**Baseline**：2020 · 全主流浏览器通用  
**本项目落地位置**：

- `src/components/ComicPageImage.vue`（`onLoad` 入口即中止自动重试定时器并先 `img.decode().catch(() => {})`，配合单调递增代次号拦截切页/重试竞态后再切换 `data-state="ready"`，`watch(() => props.src)` 以 `nextTick(checkReadyState)` 承接内存缓存同步命中，消除首帧白闪与解码卡顿）
- `src/composables/useReaderNavigation.ts`（`preloadAround` URL 键控有界 LRU 后台预解码池：桌面端上限 8 张、移动端/高 DPR 上限 4 张，`fetchPriority = 'low'`；下载与解码解耦，待 `load`/`complete` 就绪后再竞争最多 2 个 `img.decode()` 槽位，避免慢速远端拉取阻塞解码；Baseline 2020 下已移除历史 `typeof image.decode === 'function'` 守卫；LRU 淘汰、切话 `scopeId`、切书、版本变更与卸载时立即清 handler 并置空 `img.src = ''` 释放位图与中止在途请求）

#### 核心痛点与优化

在漫画阅读器渲染高分辨率 WebP / AVIF 画页时，如果仅凭 `onload` 就将 `<img>` 揭示到前台，浏览器仍可能在首次绘制帧同步执行昂贵的光栅解码，导致翻页闪白或 16ms 丢帧；而无界预取 `new Image()` 则会在长卷浏览时无限堆积已解码位图内存。

`img.decode()` 配合代次取消与有界 LRU 池将解码调度到后台线程并严格封顶显存：

```ts
// 1. ComicPageImage.vue：解码门控揭示（带 src 变更/重试代次守卫）
const gen = loadGeneration
if (img && typeof img.decode === 'function') {
  void img
    .decode()
    .catch(() => {})
    .then(() => finalizeReady(gen))
}

// 2. useReaderNavigation.ts：下载与解码解耦的有界 LRU 预解码池（fetchPriority='low'，并发 ≤2）
image.decoding = 'async'
image.fetchPriority = 'low'
image.onload = queueDecode // 网络就绪后再进入 decodeQueue 竞争并发槽
image.src = pageFileUrl(source, sourceId, targetPage, { ext: rec?.ext, v: cacheVersion })
if (image.complete && image.naturalWidth > 0) queueDecode()
```

---

### 2.5 `Set.prototype` 原生集合运算 — 零分配标签过滤体系（Baseline 2024）

**MDN**：[Set methods](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set#set_composition_methods)  
**Baseline**：2024 · Chrome 122+ · Firefox 127+ · Safari 17+ · Node.js 22.0+  
**主要 API**：`setA.intersection(setB)` / `setA.union(setB)` / `setA.difference(setB)` / `setA.isSubsetOf(setB)`

#### 纸间标签系统实战场景（`src/utils/libraryFilterCore.ts`）

漫画书架具备多标签交集（AND）筛选（“同时包含所有已选标签”），结合 `WeakMap<LibrarySummary, Set<string>>` 懒缓存每部藏书的标签集合与原生 `Set.prototype.isSubsetOf()`：

```ts
// ✅ 纸间落地范式（src/utils/libraryFilterCore.ts）：WeakMap 无泄漏标签集缓存 + 原生 C++ 哈希子集判定
const itemTagSetCache = new WeakMap<LibrarySummary, Set<string>>()

function getTagSet(item: LibrarySummary): Set<string> {
  let cached = itemTagSetCache.get(item)
  if (!cached) {
    cached = new Set(item.tags ?? [])
    itemTagSetCache.set(item, cached)
  }
  return cached
}

const selectedTagsSet = new Set(selectedTags)
const matches = selectedTagsSet.isSubsetOf(getTagSet(comic))
```

---

### 2.6 `Map.groupBy` / `Object.groupBy` — 声明式多维数据聚合（Baseline 2024）

**MDN**：[Map.groupBy()](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map/groupBy) · [Object.groupBy()](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Object/groupBy)  
**Baseline**：2024 · Chrome 117+ · Firefox 119+ · Safari 17.4+ · Node.js 21.0+

#### 潜在应用场景（基线已就绪，待按需落地）

当前 `src/` 尚未引入调用点（规划于 Phase 4b 按需采用）；未来在详情页和阅读器目录树中若需要将拍平的 `pages`（1..N）按章节 ID 或分卷聚合，可直接原生采用：

```ts
// 传统写法：手写 reduce 样板代码，并需要防御性创建空数组
const byChapter = pages.reduce<Record<string, Page[]>>((acc, p) => {
  ;(acc[p.chapterId] ??= []).push(p)
  return acc
}, {})

// ✅ 现代标准写法：语义清晰，单次扫描完成分组
const pagesByChapter = Map.groupBy(pages, (page) => page.chapterId)
```

---

### 2.7 `Intl.Collator` — 高性能本地化文本排序与拼音对齐（Baseline 2020）

**MDN**：[Intl.Collator](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Collator)  
**Baseline**：2020 · Chrome 24+ · Firefox 29+ · Safari 10+ · Node.js 0.12+

#### 解决的痛点

在书架成千上万本藏书按拼音名称排序时，传统代码常在 `sort()` 比较器内部直接调用 `a.title.localeCompare(b.title, 'zh-CN')`。由于每次比较都会重新创建或查找底层 C++ 国际化校对配置，导致排序变慢 10~30 倍。

单例化复用 `Intl.Collator` 后，比较器直接调用预初始化的 `zhCollator.compare`：

```ts
// ❌ 传统低效写法：sort 循环内部重复初始化校对器
list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))

// ✅ 纸间落地范式（src/composables/useLibraryFilter.ts）：模块级单例化复用，V8 引擎下提速数十倍
const zhCollator = new Intl.Collator('zh-CN')
list.sort((a, b) => zhCollator.compare(a.title, b.title))
```

---

### 2.8 `WeakMap` 弱引用缓存 — 高频列表检索与多维度元数据无泄漏记忆（Baseline）

**MDN**：[WeakMap](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/WeakMap)  
**Baseline**：全平台原生支持

#### 解决的痛点

书架搜索过滤需要在每次击键时比对标题、作品、作者、角色、标签以及章节标题等多维字段。如果每次过滤都把这些数组项重新小写化并遍历，单次按键在千本藏书下会瞬间产生上万个临时小写字符串，造成严重的 GC 掉帧。

通过 `WeakMap` 绑定数据对象生命周期，在首次检索时一次性提取拼接文本并缓存。当藏书被移除或重载时，弱引用缓存自动垃圾回收，杜绝内存泄漏：

```ts
// ✅ 纸间落地范式（src/composables/useLibraryFilter.ts）：零内存泄漏的击键级搜索极速缓存
const itemSearchTextCache = new WeakMap<LibrarySummary, string>()

function getSearchText(item: LibrarySummary): string {
  if (!item) return ''
  let cached = itemSearchTextCache.get(item)
  if (cached !== undefined) return cached

  const parts = [
    item.title || '',
    item.display_id || '',
    ...(item.authors || []),
    ...(item.works || []),
    ...(item.actors || []),
    ...(item.tags || []),
    ...(item.chapter_titles || []),
  ]
  // 采用换行符分隔，杜绝跨字段词语意外粘连，并转换为小写
  cached = parts.join('\n').toLocaleLowerCase()
  itemSearchTextCache.set(item, cached)
  return cached
}
```

### 2.9 Module Web Workers 与极简结构化通信 — 海量藏书主线程 CPU 卸载（Baseline 2023）

**MDN**：[Worker: Worker() constructor](https://developer.mozilla.org/en-US/docs/Web/API/Worker/Worker)  
**Baseline**：2023 · Chrome 80+ · Firefox 114+ · Safari 15+

#### 解决的痛点

在个人漫画收藏量达到万级时，模糊搜索多维过滤与中文字符串排序会消耗 20ms~~50ms 主线程 CPU 计算，导致输入掉帧与光标卡顿。而如果在主线程与 Worker 之间全量传输万级藏书对象，浏览器的 `structuredClone` 深度克隆反序列化开销亦会高达 30ms~~60ms，抵消计算卸载收益。

#### 纸间落地规范

1. **Vite 原生模块化 ESM Worker 实例化**：采用 `new Worker(new URL('@/workers/libraryFilter.worker.ts', import.meta.url), { type: 'module' })`；
2. **内存快照单次同步**：Worker 内存常驻藏书快照，仅在数据增删改时同步一次全量数据；
3. **微量参数 + 轻量 ID 交换（Zero Clone Storm）**：主线程击键检索时仅发送微量入参（~50 字节）；Worker 计算完毕后仅向主线程返回有序的 `idList: string[]`（几十 KB），主线程依托 `itemMap` 快速指针还原，耗时 `< 0.3ms`；
4. **双轨平滑降级**：`WORKER_THRESHOLD = 1000`，小于 1000 本或在 Node/SSR/Vitest 无 DOM/Worker 环境下自动回退为主线程同步纯函数运算，确保生产极致灵敏且单测 100% 稳健。

---

### 2.10 Vue 3.5/3.6 现代语法与零胶水实现（`useTemplateRef`、`defineModel`、`shallowRef` 与动态休眠）

**官方规范**：[Vue 3.5 Released](https://blog.vuejs.org/posts/vue-3-5) · [Vue 3.4 Released](https://blog.vuejs.org/posts/vue-3-4)  
**规范状态**：Vue 3.4+ / 3.5+ GA（本项目当前运行于 Vue `3.6.0-rc.18`）  
**本项目落地位置**：

- `src/stores/library.ts`（全量藏书 `items`、详情缓存 `detailCache`、统计汇总 `facets` 升级为 `shallowRef`，彻底杜绝深层代理消耗）
- `src/composables/useReaderData.ts`（阅读器漫画元数据 `detail: ShallowRef<ComicDetail | null>` 杜绝百页漫画深度代理风暴）
- `src/composables/useLibraryFilter.ts`（Worker 过滤结果 `workerFiltered: shallowRef`）与 `useDiscovery.ts`（精选流 `feed: shallowRef`）
- `src/components/Modal.vue`（`open` 升级为 `defineModel`，`dialogEl` / `panel` 升级为 `useTemplateRef`，`useTimeoutFn` 托管微弹防误触）
- `src/components/AppPopover.vue`（`open` 升级为 `defineModel`，`useTimeoutFn` 托管悬停展开/收起延迟）与 `src/components/AppTooltip.vue`（`useTimeoutFn` 托管展开/收起延迟，`watch(isVisible)` 配合 Vue 3.5 `onWatcherCleanup` + `useEventListener` 仅在展开态挂载 `document` `Escape` 监听，达成休眠期 0 监听器开销）
- `src/components/library/ComicGrid.vue` 与 `LibraryView.vue`（`archiveOpen`、`activeCount`、`archiveCount`、`unifiedCount` 统一升级为 `defineModel`，全站模板消灭所有 `@update:xxx` 手写事件）
- 全站 20+ 核心组件模板 DOM 引用（`AppDropdown`、`AppHeader`、`ComicPageImage`、`CoverCarousel`、`ReaderViewport`、`ReaderFilmstrip`、`ReaderHoverPreview` 等）全面普及 `useTemplateRef`

#### 核心机制与解决的历史反模式

1. **模板引用与变量名称解耦（`useTemplateRef`）**：
   - ❌ **旧反模式**：在 `<script setup>` 中书写 `const imageEl = ref<HTMLImageElement | null>(null)`，依赖变量名与模板中的 `ref="imageEl"` 隐式字符串匹配。容易引发重命名漏改、类型断言混乱以及无法在不同作用域灵活复用；
   - ✅ **新范式**：`const imageEl = useTemplateRef<HTMLImageElement>('imageEl')`，明确声明模板 ref 标识符与目标 DOM/组件实例的强类型契约，赋初值逻辑由 Vue 编译器接管；
2. **声明式双向绑定（`defineModel`）**：
   - ❌ **旧反模式**：手动声明 `props.modelValue` / `emit('update:modelValue')`，并需要借助中间 computed 或 watcher 监听向上传递；或在组件内部维护 `internalOpen` 和 `props.open` 的双轨判定逻辑；
   - ✅ **新范式**：`const open = defineModel<boolean>('open', { default: false })`，一行声明即可天然兼顾非受控内部驱动（无外部绑定时作为独立 ref 工作）与外部双向受控同步（`v-model:open`），彻底消除 20+ 行冗余的事件派发与本地镜像状态；全站 `@update:xxx` 事件胶水 100% 清零。
3. **性能提升：大规模数据杜绝深层代理（`shallowRef over ref`）**：
   - ❌ **旧反模式**：对包含成百上千本漫画对象的数组（`LibrarySummary[]`）或百页漫画文档（`ComicDetail`）使用深层 `ref()`，Vue 递归代理每个对象及其内部嵌套数组，产生数以千计的 Proxy 实例，引发沉重的内存压力与 GC 掉帧；
   - ✅ **新范式**：对大体量且采用不可变引用置换更新的数据集合统一使用 `shallowRef`，只在顶层 `.value` 引用变化时触发渲染通知，内部属性保持纯净原生对象，渲染帧率与内存占用获得显著优化。
4. **动态休眠与定时器安全生命周期（`onWatcherCleanup` & `useTimeoutFn`）**：
   - ❌ **旧反模式**：在组件或 composable 外层声明 `let timer = null`，在 `onBeforeUnmount` / `onScopeDispose` 中手工 `clearTimeout`；或在挂载时无条件绑定全局键盘/视口监听器，即使浮层关闭休眠仍常驻监听；
   - ✅ **新范式**：使用 VueUse `useTimeoutFn` 自动关联组件/EffectScope 注销（全仓组件与 composable 定时器如 `AppTooltip`、`ComicCard`、`useLibrarySync`、`useSystemEvents`、`usePageZoom`、`useReaderNavigation`、`stores/library` 已全面收敛；注意 `@vueuse/shared@15.1.0` 的 `useDebounceFn` 不会随作用域自动取消，须优先用 `useTimeoutFn` 或显式 `tryOnScopeDispose(cancel)`，见 `docs/agents/frontend.md` §10）；使用 Vue 3.5 `onWatcherCleanup` 在 `watch` 激活态动态绑定按需监听或帧调度（如 `AppTooltip` 展开态按需挂载 `Escape`、`ChapterSwitcher` 清理 rAF），失活时立即自清理，达成真正的零开销休眠。

---

### 2.11 `Element.prototype.setPointerCapture()` — 指针独占捕获与防点击截胡实战（Baseline 2020）

**MDN**：[Element.setPointerCapture()](https://developer.mozilla.org/en-US/docs/Web/API/Element/setPointerCapture) · [lostpointercapture event](https://developer.mozilla.org/en-US/docs/Web/API/Element/lostpointercapture_event)  
**Baseline**：2020 · Chrome 55+ · Firefox 59+ · Safari 13+  
**参考**：[张鑫旭 JS拖拽交互必用setPointerCapture方法 (2026-11)](https://www.zhangxinxu.com/wordpress/2026/11/js-drag-set-pointer-capture/) · `modern-web-guidance` (`drag` / `2d-panning`)  
**本项目落地位置**：

- `src/composables/usePageZoom.ts` & `src/components/reader/ReaderViewport.vue`（画页 2.5× 放大态拖拽平移）
- `src/components/reader/ReaderFilmstrip.vue`（胶片轨横向拖拽漫游）

#### 核心机制与纸间双轨守则

`setPointerCapture(pointerId)` 将同一指针后续的所有 `pointermove` / `pointerup` / `pointercancel` 事件定向路由到捕获元素，彻底免除向 `document` / `window` 挂载全局监听器并担心指针滑出容器或浏览器窗口后丢帧。在工程落地中，纸间遵循两条关键防坑规范：

1. **延迟捕获防点击截胡（容器拖拽子项共存场景）**：
   - **坑点**：当父容器同时承载子项点击（如 `ReaderFilmstrip.vue` 的 `.filmstrip-tile` 点击跳页）时，若在 `pointerdown` 立即调用 `rail.setPointerCapture(e.pointerId)`，浏览器会把随后的原生 `click` 事件一并重定向给 `rail`，导致子项无法响应点击；
   - **解法**：在 `pointerdown` 仅记录起点与 `pointerId`，直到 `pointermove` 位移超过阈值（`> 5px`）确认进入真实拖拽态后，再调用 `rail.setPointerCapture(activePointerId)`。
2. **`hasPointerCapture` + `lostpointercapture` 统一兜底清理**：
   - **坑点**：仅监听 `pointerup` / `pointercancel` 在节点意外卸载、窗口失焦或系统手势接管时可能漏收；
   - **解法**：`lostpointercapture` 在指针捕获以任何原因终止时都会由引擎派发；释放前先校验 `hasPointerCapture(pointerId)`，并将清理状态绑定至 `@lostpointercapture` 保证 `isDragging` 永不卡死，同时配合 `touch-action: none` 与 `-webkit-user-select: none; user-select: none`（兼容 Safari）。

---

### 2.12 原生基线 API 收敛（`URL.parse` / `Array` 不可变方法 / `scrollend` / View Transitions Level 2 / bfcache 安全落盘）

在 **Chromium 148+（桌面与 Android，含 Samsung Internet 31.0+）与 Safari / iOS / iPadOS 27.3+** 双引擎基线下，纸间于 2026-12 完成两轮 JS / Web API 现代基线收敛，消除过时特性探测与手写胶水：

1. **`URL.parse()` 零异常解析（`src/api/core/urls.ts` / `src/utils/srResultCache.ts`）**：
   - Chrome / Android 126+、Firefox 126+、Safari / iOS 18+（✅ Baseline 2024）；`withWidth()` 与 `normalizeSrImageUrl()` 统一使用 `URL.parse(url, 'http://localhost')` 取代 `try { new URL(...) } catch`。
2. **`Array` 不可变与索引方法 + 模块级 `Intl.Collator`**：
   - `Array.prototype.with()`（`src/stores/library.ts` 的 `setFavoriteLocal` / `setReadingProgressLocal`）、`Array.prototype.toSpliced()`（`src/composables/useSearchHistory.ts`）与 `Array.prototype.at(-1)`（`src/composables/useUploadQueue.ts`，复用 `useFileStaging.ts` 模块级单例 `Intl.Collator` 自然排序）；指数运算统一采用 `**`（`src/composables/useSystemEvents.ts`）。
3. **View Transitions Level 2 `{ update, types }` 直调（`src/router/index.ts`）**：
   - Chrome / Android 125+、Safari / iOS 18.2+ 原生支持 `{ update, types }` 选项对象，已移除旧版函数回退与双重断言（保留 `ready` / `updateCallbackDone` / `finished` `.catch()` 与 350ms 零死锁守卫）；历史零调用的 `useViewTransition.ts` 包装门面已按极简原则退役清理。
4. **原生 `scrollend`（`AbortSignal` 托管）/ `Fetch Priority` / 移除过时 Baseline 降级分支**：
   - `src/composables/useReaderNavigation.ts` 移除 `CSS.supports('animation-timeline', 'scroll()')` 60Hz 逐帧进度回退、`'onscrollend' in window` 探测、`fetchPriority` 类型强转及 `typeof image.decode === 'function'` 旧守卫，并以 `AbortSignal` 托管 `scrollend` 监听防容器变更泄漏；
   - `src/api/core/http.ts` 落地 Fetch Priority（`RequestOptions.priority: 'high' | 'low' | 'auto'`，Baseline 2024），后台探测（`memoizedProviders`、`cacheJobs`、`imageSearchStatus`）与卡片悬停预取（`ComicCard` `api.detail`）默认传入 `'low'` 保护首屏 LCP；
   - `src/utils/offlineDb.ts` 移除 `IDBTransactionOptions.durability: 'relaxed'` 的历史 `try/catch` 降级分支直接调用原生 API；`src/composables/useOfflineStorage.ts` 移除 `indexedDB.databases()` 缺失时的硬编码 `'workbox-expiration'` 旧回退分支（保留函数存在性探测兼容 jsdom 单测）。
5. **Worker Cache API 按需持久缓存 `.wasm` 与 `ort.env.wasm.wasmBinary` 直传（`src/workers/tileSrWorker.ts`）**：
   - 仅在首次启用端侧 AI 高清修复时，将自托管 `.onnx` 与 ~28 MB `.wasm`（先验 `\0asm` 魔数）同桶缓存在 Worker Cache API（`comic-shelf:sr-models:v2`，会话创建校验通过后再落盘防投毒）；初始化期通过 `ort.env.wasm.wasmBinary` 直传跳过 Emscripten 重复网络拉取，并在 `finally` 立即置 `undefined` 释放 JS 堆引用（保留 `{ wasm }` 对象式 `wasmPaths` 兜底）；首次 WASM 初始化失败时上报 `fatalWasmInit: true`，由主线程 `useTileUpscaler.ts` 终止并重建 Worker 自愈（见 PITFALLS #198）。
6. **bfcache 安全进度落盘（`src/composables/useLastRead.ts`）**：
   - 以 VueUse `useEventListener` 监听 `window` `pagehide` 与 `document` `visibilitychange`（`hidden`）取代无条件 `window` `beforeunload`，保护浏览器往返缓存（bfcache），并保留 `tryOnScopeDispose(flushProgress)`。
7. **生产构建目标对齐（`vite.config.ts`）**：
   - 锁定 `build.target: ['chrome148', 'edge148', 'safari27.3', 'ios27.3']` 并关闭 `build.modulePreload.polyfill`（双引擎原生支持 `<link rel="modulepreload">`，详查 [`docs/agents/frontend.md`](agents/frontend.md#150-构建目标与零冗余产物契约vite-8--rolldown--lightningcss)）。
8. **`Uint8Array.fromBase64()` 原生 Base64 解码（`src/composables/useShelfWebMCP.ts`）**：
   - Chrome/Android 140+、Safari/iOS 18.2+、Samsung 30.0+、Node 25.0+ 原生就绪；`shelf_search_image` 直接同步解析 `;base64,` / 裸 Base64 为 `Uint8Array`（取代 `fetch(dataUri)` + `atob`/`charCodeAt` 字节循环），仅非 Base64 `data:` URI 回退 `fetch`，并在读取前统一校验 MIME（拒绝 `image/svg*`、非图像媒体及 RFC 2397 省略媒体类型的 `data:` 头）与 15 MiB 体积上限。
9. **必须保留的兼容性护栏（不得误删）**：
   - `Math.sumPrecise`（浏览器端 148+ / Safari 27.3+ / Samsung 31.0+ 已全通，仅因 Node.js 尚无原生实现保留轻量累加兜底供 Vitest 单测使用）；
   - `requestIdleCallback`（Safari iOS 不支持，保留 `setTimeout` 回退）；
   - `crypto.randomUUID`（强制安全上下文，纸间须支持纯内网 HTTP，保留非安全上下文回退）；
   - `e.keyCode === 229` 联合 `e.isComposing`（规避 Safari WebKit bug #165004 IME `compositionend` 时序问题）。
10. **`CSS.supports()` 与 JS 特性探测边界**：不人为改造既有 CSS `@supports` / `if(supports(...))` 或 JS 原型检测（如 `CSSFunctionRule`）；`CSS.supports()` 仅在 JS 确有分支需求且目标属**可解析语法**时按需调用，禁用于非语法行为判定（详查 §3.12）。

---

## 3. 渐进增强特性（Progressive Enhancement & Newly Available）

### 3.1 Iterator Helpers — 生成器流式管道与惰性求值（Baseline 2025）

**MDN**：[Iterator](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Iterator)  
**Baseline**：2025 · Chrome 122+ · Firefox 131+ · Safari 18.4+ · Node.js 22.0+

#### 核心价值

允许在任意生成器或迭代器上直接链式调用 `.map()`、`.filter()`、`.take(N)`、`.drop(N)`、`.toArray()`，无需将成千上万项元素先全量转换为中间 Array。

**纸间落地蓝图（`useUploadQueue.ts` / IndexedDB 惰性切片）**：

```ts
// 面对单行本数百张图片的批量上传，无需 slice 大数组，流式按需分批：
function* fileGenerator(files: File[]) {
  for (const f of files) yield f
}

const batch = fileGenerator(allFiles).drop(completedOffset).take(batchSize).toArray()
```

---

### 3.2 Explicit Resource Management（`using` / `Symbol.dispose`）— 声明式 RAII 作用域资源清理

**MDN**：[using statement](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/using)  
**支持**：Chrome / Chrome Android 134+ · Firefox 141+ · Safari / iOS 27.3+ · Node.js 24+ · TypeScript 5.2+

#### 解决的痛点

在处理 Blob 预览地址、临时 Canvas、Worker 连接或事件订阅时，传统代码充斥着繁琐的 `try...finally { URL.revokeObjectURL(url) }`。

`using` 提供类似 C++ / Rust 的 RAII（Resource Acquisition Is Initialization）作用域守卫：

```ts
class TempBlobUrl implements Disposable {
  constructor(public readonly url: string) {}
  [Symbol.dispose]() {
    URL.revokeObjectURL(this.url)
  }
}

// 块级作用域退出时（无论正常结束还是抛出异常），自动调用 [Symbol.dispose] 撤销 URL
{
  using blobRef = new TempBlobUrl(URL.createObjectURL(file))
  await drawPreview(blobRef.url)
} // 立即释放内存
```

---

### 3.3 `Temporal API` — 新一代不可变高精度时间与时区系统（Stage 3-4）

**MDN**：[Temporal](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Temporal)  
**支持**：Firefox 139+ · Chrome / Chrome Android 144+ · Samsung Internet 31.0+ · Safari / iOS 27.3+ · Node.js 26+

#### 为什么是现代基建的未来

旧版 `Date` 存在三大历史原罪：

1. **对象可变（Mutable）**：调用 `date.setDate(...)` 直接篡改原对象，极易引发隐藏竞态 Bug；
2. **时区地狱**：计算跨时区（如漫画源所在服务器时区）极其繁琐；
3. **月份 0-indexed 诡异设计**：`getMonth() === 0` 代表一月。

`Temporal` 全量不可变，清晰区隔纯日历日期（`PlainDate`）与瞬时时间戳（`Instant` / `ZonedDateTime`）：

```ts
// 纯日期严格校历 + 瞬时本地化格式化（src/utils/format.ts）
Temporal.PlainDate.from('2026-10-17', { overflow: 'reject' })
Temporal.Instant.fromEpochMilliseconds(epochMs)
  .toZonedDateTimeISO(Temporal.Now.timeZoneId())
  .toPlainDateTime()
  .toString({ smallestUnit: 'second', roundingMode: 'trunc' })
  .replace('T', ' ')
```

**纸间落地状态**：✅ **已收敛落地（2026-12 基线抬升至 Chromium 148+ / Samsung 31.0+ / Safari 27.3+ 后直接原生启用，零 Polyfill）**——在 `src/utils/format.ts`（导出 `MAX_TEMPORAL_EPOCH_MS` 单源边界，`parseDateToMs` / `formatDateTime` 严格区分纯日期 `PlainDate`、服务端空格 UTC 时间串、显式偏移/Z `Instant` 与本地化 `ZonedDateTime`，阻止非法历法偏移 ISO 串滑落至 `Date.parse`）与 `src/components/detail/DirectPassModal.vue`（复用 `MAX_TEMPORAL_EPOCH_MS` 并拦截非正数时间戳后以 `Temporal.Instant.fromEpochMilliseconds(...).toLocaleString` 格式化）正式落地；同时保持 `libraryFilterCore.ts` 热点排序 `WeakMap<Comic, number>` 与所有内部 TTL/Toast `Date.now()` 数值时间戳不变，避免无效对象分配。

---

### 3.4 Import Attributes（`with { type: 'json' }`）— 声明式静态模块导入属性（Baseline 2025 / ES2025）

**MDN**：[import with](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/import/with)  
**Baseline**：2025 · Chrome / Chrome Android 123+ · Safari / iOS 17.2+ · Firefox 138+ · Node.js 22.0+

#### 核心价值与安全防御

过去在 JavaScript 中直接 `import data from './data.json'` 存在安全风险：如果远端服务被攻击返回了恶意可执行脚本，浏览器若仅凭后缀推断 MIME 类型，可能执行恶意代码。

`with { type: 'json' }` 语法在浏览器引擎解析阶段提供强制静态断言：

```ts
// 静态导入断言（若服务器返回的 MIME 类型不是 application/json，引擎立即阻断执行）
import packageMeta from '../package.json' with { type: 'json' }

// 动态条件导入断言
const themeConfig = await import(`./themes/${themeName}.json`, {
  with: { type: 'json' },
})
```

**纸间落地决策**：在 Vite+ 工具链与 Node 24+ 环境中完全就绪，后续在引入静态 JSON 元数据或本地多语言字典时作为标准范式采用。

---

### 3.5 OPFS（Origin Private File System）— 源私有文件系统与流式高性能本地落盘（Baseline 2023）

**MDN**：[Origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)  
**Baseline**：2023 · Chrome 86+ · Firefox 111+ · Safari 15.2+ · Node.js 20+  
**参考**：[张鑫旭《别再使用IndexedDB，大文件读写就用OPFS》](https://www.zhangxinxu.com/wordpress/2026/09/indexdb-navigator-storage-getdirectory/)

#### 核心机制与性能优势

传统 Web 前端在持久化存储大体积二进制资源（如数 MB 的字体、音频片段、离线压缩包）时常存在反模式——直接使用 `IndexedDB` 存储 `Blob` 或 `ArrayBuffer`。此举会触发浏览器的结构化克隆（Structured Clone）机制，导致主线程瞬时内存翻倍、GC 卡顿，且无法实现流式追加或随机读取。

**OPFS（源私有文件系统）** 是通过 `navigator.storage.getDirectory()` 暴露的原生沙盒文件系统：

1. **真实沙盒文件句柄**：直接获得 `FileSystemDirectoryHandle` 与 `FileSystemFileHandle`，不暴露宿主 OS 路径，免除弹窗授权；
2. **流式落盘（`pipeTo`）**：支持将 `fetch()` 的 `ReadableStream` 响应体直连管道写入磁盘（`res.body.pipeTo(await handle.createWritable())`），数据无需全量驻留 JS 堆内存；
3. **Worker 线程极速同步句柄**：在 Web Worker 内部支持 `createSyncAccessHandle()`，可实施类似 C 语言 `read/write/seek` 的字节级高性能同步读写。

#### 纸间三层端侧存储选型准则（CacheStorage vs OPFS vs IndexedDB）

在纸间客户端架构中，不同存储方案具备严格的领域边界：

| 方案                          | 适用领域                         | 纸间实践与选型依据                                                                                                                                                                                              |
| :---------------------------- | :------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cache Storage (Cache API)** | **HTTP 网络资源 / 漫画画页流**   | **主力**。由 Service Worker 拦截 `/api/library/.../pages/...` 并在 C++ 网络层零拷贝直连解码，原生完美支持 `<img :src="...">`，零 JS 内存周转。                                                                  |
| **OPFS (`getDirectory`)**     | **非 HTTP 独立大单体二进制文件** | **技术储备**。未来在支持「整本漫画离线导出归档包（`.cbf`/`.zip`）」或「典藏中文字体离线落盘（`woff2`）」时作为首选；绝不侵入正文画卷 HTTP 请求链（规避反复调用 `createObjectURL` 导致的主线程句柄与内存泄露）。 |
| **IndexedDB**                 | **结构化键值元数据与查询索引**   | **轻量辅助**。仅由 Workbox Expiration 插件维护漫画画页 LRU 时间戳队列（3,000 张上限）。注：Chromium LevelDB 底层引擎新建数据库会固有预分配 ~1.2 MB 预写日志与 B-Tree 块，属正常底层基准开销。                   |

#### 标准代码样板（流式落盘与读取）

```ts
// 1. 获取 OPFS 根目录句柄
const root = await navigator.storage.getDirectory()
const FILE_KEY = 'offline-package-sample.bin'

// 2. 流式写入（直连管道，零内存膨胀）
const res = await fetch('/api/export/package.cbf')
const fileHandle = await root.getFileHandle(FILE_KEY, { create: true })
const writable = await fileHandle.createWritable()
await res.body?.pipeTo(writable)

// 3. 读取为 File 对象
const handle = await root.getFileHandle(FILE_KEY)
const file = await handle.getFile()
```

---

### 3.6 HTML-in-Canvas（`<canvas content="drawable">`）— DOM 子树 Canvas 栅格化（Chrome / Android / Edge 157+）

**规范**：[WICG HTML-in-Canvas](https://github.com/WICG/html-in-canvas)  
**支持状态**：🔶 Limited Availability · **Chrome 157+（含 Chrome for Android 157+ / Android WebView 157+，2026-10-26 发布并于 11 月推至稳定通道）/ Edge 157+（2026-11 同步）**（此前 M147–156 为 `#canvas-draw-element` 实验旗、M148–160 为 Origin Trial，并已取代 `<canvas layoutsubtree>` 早期草案）；**基线内 Chromium 148–156（桌面/Android）与 Samsung Internet 31.0 默认不可用** · **Safari / iOS（含 27.3+）❌**（`WebKit/standards-positions#630` 评估中）· **Firefox ❌**（`mozilla/standards-positions#1076` 未定稿）  
**参考**：`modern-web-guidance`（`expose-canvas-content-to-browser-features` / `export-html-media-from-canvas` / `apply-webgl-shaders` / `interactive-content-in-3d-scenes`）  
**本项目落地状态**：因基线内 Chromium 148–156、Samsung 31.0 与 Safari / iOS 27.3+ 均不支持且 ADR 0042 已显式否决该方案，仓内已移除无生产调用的 `src/utils/canvasProbe.ts` 探测模块；绝不引入 `html2canvas` / `three-html-render` 等 Polyfill，仅可在未来按需作为 Chrome / Android / Edge 157+ 零负担渐进增强（探测通过时显露，其余环境零痕迹降级）。

#### 核心机制与正式 API 原语

HTML-in-Canvas 允许 Web 开发者将真实 HTML DOM 子树直接作为可绘制源渲染进 `<canvas>` 的 2D、WebGL2 或 WebGPU 上下文，同时保留底层 DOM 树与浏览器原生能力：

1. **`<canvas content="drawable">` 与分上下文特性探测**：在 `<canvas>` 上声明 `content="drawable"` 以启用子 DOM 布局与绘制管线（取代旧草案 `layoutsubtree`）；运行时除 `'content' in HTMLCanvasElement.prototype` 外，须按渲染上下文联合校验 `'requestPaint' in HTMLCanvasElement.prototype` 与对应绘制原语（2D：`'drawElementImage' in CanvasRenderingContext2D.prototype`；WebGL2：`'texElementSubImage2D' in WebGL2RenderingContext.prototype`；WebGPU：`typeof device.queue.drawElementImageToTexture === 'function'`）；
2. **`drawable` 子元素标记与安全隐私边界**：为每个需要绘制的元素（包含 canvas 的直接子节点）声明 `drawable` 属性，自动捕获其子树但排除嵌套的其他 `drawable` 后代；**严禁嵌入跨域内容**（规范不支持）；`:visited` 样式、浏览器自动填充 UI 与跨域 `<iframe>` 不可经像素导出外泄，同源资源可安全调用 `toBlob()` / `toDataURL()`；
3. **HiDPI 像素对齐与 `onpaint` 生命周期**：使用 `ResizeObserver`（优先 `{ box: 'device-pixel-content-box' }` 读取 `devicePixelContentBoxSize`，不支持时回退 `Math.round(contentRect.* * devicePixelRatio)`；严禁在 `onpaint` 回调内初始化 `ResizeObserver`）同步画布物理像素；所有绘制与纹理上传在 `canvas.onpaint` 中执行并由 `canvas.requestPaint()` 驱动，且须检查 `event.changedElements?.length > 0` 避免未变更时重复上传；
4. **三渲染上下文绘制原语与 Worker 传递**：
   - **2D**：`ctx.drawElementImage(element, x, y)` 执行绘制（返回 `void`）并自动同步命中测试与无障碍几何（如需手动管理或多次绘制同一元素，可传 `{ preserveElementGeometry: true }` 配合 `updateElementGeometry()`）；
   - **WebGL2**：先以 `canvas.captureElementImage(element)` 获取物理画布像素尺寸（返回 `ElementImage`，可转移至 Worker `OffscreenCanvas`；测得尺寸 `Math.ceil` 后立即 `.close()`；尚无首绘记录抛错时调 `requestPaint()` 待下次 `paint` 重试），再用**可变存储** `gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)` 预分配（不可使用不可变 `texStorage2D`）并设 `TEXTURE_MIN_FILTER = LINEAR`，最后调用 `gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, element, { width, height })` 上传；
   - **WebGPU**：同样按 `captureElementImage(element)` 尺寸创建具备 `TEXTURE_BINDING | COPY_DST | RENDER_ATTACHMENT` 用途的 `GPUTexture`（尺寸变动时销毁重建纹理与 BindGroup），通过 `device.queue.drawElementImageToTexture({ source: element }, { texture, size })` 拷贝（注：WebGPU 基础能力基线为 Chrome/Edge 144+、Chrome Android / WebView 121+ 与 Safari 26+，且 `shader-f16` 为可选适配器特性；而 `drawElementImageToTexture` 属 HTML-in-Canvas 扩展，仍仅限 Chrome / Android / Edge 157+）；
5. **原生交互与无障碍几何同步**：元素始终留在活跃 DOM 与辅助功能树（Accessibility Tree）中，支持原生点击、文本选择、表单输入、键盘 Tab 聚焦、读屏器焦点环、页内查找、浏览器翻译与打印；2D 上下文自动同步，WebGL2 / WebGPU 需计算 `DOMMatrix`（`Viewport * MVP * Normalization`）并调用 `canvas.updateElementGeometry(element, { canvasTransform, preserveHitTestOrder, canvasClip })` 对齐，隐藏元素时调用 `canvas.clearElementGeometry(element)` 移除命中测试。

#### 纸间架构约束与避坑红线

- **🚫 严禁用于文档流长列表 / 卡片网格（PITFALLS §78）**：
  即便正式版 `content="drawable"` + `updateElementGeometry()` 已补齐真实 DOM 与无障碍支持，长列表/多卡片画布化仍维持彻底否决：① **基线内 Chromium 148–156、Samsung 31.0 与 Safari / iOS 27.3+ 均不支持**，违背纸间双引擎基线，强行引入必须全量双轨维护 DOM 回退；② **HiDPI 显存与 Context Loss 风险未消**，50+ 独立 Canvas Backing Store 在 2×–3× Retina 屏下仍吞噬 70–120MB+ 显存；③ `<canvas>` 作为可替换元素在 CSS Grid 弹性轨道中回写 `canvas.height` 仍存在 `ResizeObserver` 自激震荡风险。
- **🚫 不用于阅读器清晰度增强与对白点读（ADR 0042）**：
  放大态画页清晰度增强与端侧 AI 超分直接消费已解码 `<img>` 纹理上传 WebGPU/WebGL2（双引擎原生直通，无需经 HTML-in-Canvas）；对白点读浮层坚守原生 DOM（`ReaderBubbleOverlay` + `AppPopover`），避免单引擎栅格化劣化矢量字形。
- **✅ 适用场景前瞻储备（Chrome / Android / Edge 157+ 零 Polyfill 渐进增强，不满足时零痕迹降级）**：
  1. **借阅笺 / 访客凭据卡按需 PNG 导出（`export-html-media-from-canvas`）**：如 `DirectPassModal`（`.bookplate-card`）、`GuestSuccessVoucher`（`.issued-voucher-card`）等单体排印卡片的 2D `drawElementImage()` + `toBlob('image/png')` 本地导出（导出结束立即归零 `canvas.width = canvas.height = 0` 释放显存，且**不得在导出图片中默认泄露明文口令/通行令牌**）；
  2. **对 HTML 覆层施加 WebGL / WebGPU 着色器特效（`apply-webgl-shaders`）**：如远期为封面立体鉴赏覆层或 2D 互动富排版气泡施加着色器扭曲合成（需保留 CSS DOM 覆盖层回退）；
  3. **注意**：对于纯 SVG 矢量路径回放（如 VTracer 矢量图层），仍优先采用 Canvas 2D 原生 `new Path2D(d)` 硬件加速流式绘制，跳过 DOM 树以获得 120 FPS 极限性能。

---

### 3.7 Vue 3.6 Vapor Mode — 去虚拟 DOM 响应式直接编译（Newly Available 2026）

**官方规范**：[Vue 3.6 Vapor Mode RFC](https://github.com/vuejs/rfcs)  
**实验状态**：Vue 3.6 RC (`3.6.0-rc.18`) · `@vue/runtime-vapor`  
**本项目落地位置**：

- `src/components/detail/PageTile.vue`（详情页与章节页画卷索引缩略图高密度探针）
- `docs/adr/0023-vue-3-6-vapor-mode-local-probe-and-progressive-enhancement.md`
- `docs/PITFALLS.md` §97（Vapor 模式禁忌原语与避坑防线）

#### 核心机制与架构优势

Vue 3.6 Vapor Mode 汲取了 SolidJS 的编译期优化思想，将 SFC 单文件组件中的 `<template vapor>` 编译为直接操作原生 DOM 的指令：

1. **零 VNode 内存分配**：跳过创建虚拟节点对象树，对于成千上万个卡片或图块，彻底消除垃圾回收（GC）周期中的内存碎片；
2. **零树形递归 Diff**：当响应式状态变更时，直接由编译期生成的精准 Effect 执行单个 DOM 文本节点或属性的微粒原地补丁；
3. **同构响应式底座**：100% 共享 `@vue/reactivity` 的 `ref`、`computed` 与 `watch`，无缝复用 Pinia 与 VueUse。

---

### 3.8 `Math.sumPrecise()` — 浮点无损精确求和与多维数值规约（TC39 Stage 4 / Baseline 2026）

**TC39 规范**：[proposal-math-sum](https://github.com/tc39/proposal-math-sum)  
**Baseline / 支持**：Baseline 2026（2026-04）· Chrome / Chrome Android / WebView 147+ · Samsung Internet 31.0+ · Firefox 137+ · Safari / iOS 26.2+（浏览器侧已纳入基线，仅因 Node.js 单元测试运行时尚无原生实现，保留累加兜底）  
**参考**：[张鑫旭《还在reduce求和吗？该使用Math.sumPrecise()方法啦》(2026-08)](https://www.zhangxinxu.com/wordpress/2026/08/js-math-sumprecise/)  
**本项目落地位置**：

- `src/utils/math.ts`（全仓统一单源收敛门面：`sumPrecise`、`sumBy`、`clamp`、`round`、`toFiniteNumber`）
- `src/utils/format.ts`（`formatBytes` 字节大小格式化单源收敛）
- `src/composables/useLibraryFilter.ts`（全书页码与本地化缓存页码统计）
- `src/composables/useLocalWorkshop.ts`（多章节拆帧图片总数统计）
- `src/composables/useOfflineStorage.ts`（离线缓存资产字节容量规约）
- `src/utils/progress.ts`（进度条亚像素截断与浮点百分比统一基于 `round` + `EPSILON` 规约）

#### 核心机制与解决的反模式

传统 JavaScript 中，数组求和通常采用 `arr.reduce((acc, v) => acc + v, 0)`。在多项小数累加或大数与小数混合场景下，存在两大历史缺陷：

1. **累积舍入漂移**：`[0.1, 0.2, 0.3].reduce(...)` 计算结果为 `0.6000000000000001`；
2. **大数相消吞噬**：`[1e20, 0.1, -1e20].reduce(...)` 中间大数先合并后导致小数精度丢失，最终误算为 `0`（预期为 `0.1`）。

原生 `Math.sumPrecise(iterable)` 接收任意可迭代对象，在数学累加过程中执行无损归约，最终再舍入为 IEEE 754 双精度浮点值。

#### 关键认知勘误与纸间守则

1. **无法逆转 IEEE 754 底层物理表示限制**：
   `Math.sumPrecise([0.1, 0.2])` 的结果**依然是** `0.30000000000000004`。这是由于 `0.1` 与 `0.2` 转换为二进制浮点数时本身就是近似值，`Math.sumPrecise` 解决的是**求和累加顺序与中间精度丢失**，而不是十进制 Arbitrary Precision 运算。对于 UI 展示，必须配合 `round(val, decimals)` 或 `truncateProgressFloat`。
2. **零原型污染与平滑降级（`src/utils/math.ts`）**：
   纸间通过 `sumPrecise` 运行时检测并优先调用原生 `Math.sumPrecise`，不修改全局 `Math`。未支持的宿主使用普通累加降级，不保证与原生实现相同的浮点精度；另因原生 `Math.sumPrecise([])` 按 IEEE 754 规范返回 `-0`（经 `.toLocaleString()` 会渲染为 `"-0"`），门面统一通过 `+ 0` 将结果中的 `-0` 规约为 `+0`，保证双路径展示一致。该入口保留为 Web 前沿特性的渐进增强实践。
3. **`sumBy` 零分配流式聚合**：
   `sumBy(list, item => item.page_count)` 直接遍历集合累加，用于页数等整数统计，不创建中间数组，也不调用 `sumPrecise`。

---

### 3.9 WebMCP（`document.modelContext.registerTool()`）— 浏览器原生模型上下文协议与 Agent 意图直达（Origin Trial 2026）

- **规范出处**：W3C Web Machine Learning CG / Google Chrome AI Architecture（Chrome 146 开发者预览，Chrome 149+ 桌面端公测 Origin Trial，`chrome://flags/#enable-webmcp-testing`；已从早期 `navigator.modelContext` 迁至 `document.modelContext`，需安全上下文，移动端 Chrome Android 常规版暂未开放）
- **纸间落地模块**：
  - `src/composables/useLazyWebMCP.ts`（按需动态加载与就绪协调器：仅在宿主暴露 `document.modelContext.registerTool` 且鉴权通过、非单本沙箱时 `import()` 视图工具模块；在冷启动 `auth.checking` 阶段即提前注册 `waitForToolsUntil(promise)`，覆盖鉴权探活 + 异步加载全链路避免 Agent 读到空工具表）
  - `src/composables/useShelfWebMCP.ts`（书架视口：淘书多维筛选、分镜台词检索、以图搜图、直达画页高亮、本子收录、详情直达与随机翻阅）
  - `src/composables/useComicDetailWebMCP.ts`（详情与章节视口：智能开篇、整本/单话离线缓存、章节子路由专注页、元数据获取与红心收藏）
  - `src/composables/useReaderWebMCP.ts`（阅读器视口：精准跳页、步进翻页、排版/分屏/日漫方向切换、缩放适配、自动翻页、气泡呼吸高亮与跨话切章）
  - `src/composables/useDiscoveryWebMCP.ts`（发现与排行视口：榜单数据拉取、周/月/日榜切换、漫画一键收录与详情直达）
  - 挂载点视图：`src/views/LibraryView.vue`、`src/views/ComicDetailView.vue`、`src/views/ChapterView.vue`、`src/views/ReaderView.vue`、`src/views/DiscoveryView.vue`
  - `src/__tests__/WebMCP.spec.ts`（模拟上下文执行单测，覆盖视口工具与权限隔离）
- **底层依赖**：VueUse 15 `useWebMCP`

#### 核心机制与架构优势

1. **结构化 RPC 替代脆弱的 DOM 模拟点击**：
   网站主动向浏览器暴露强类型 JSON Schema Tool。AI Agent 无需再通过视觉截屏、DOM 遍历、猜测按钮位置来模拟交互，而是通过结构化参数直接调用页面动作。
2. **视口生命周期绑定沙箱（Viewport-Scoped Tools）**：
   工具与 Vue 组件作用域深度绑定（`ScopeDispose`）。进入阅读器注册翻页与气泡工具，退出阅读器即刻自动销毁注销，杜绝跨页面越权与状态污染。
3. **零侵入安全静默降级（Graceful Degradation）**：
   在未开启 WebMCP 支持的常规浏览器（Safari、Firefox、移动端 WebView）中，`useWebMCP` 内部基于 `useSupported` 安全空跑，0 运行时报错、0 性能损耗。
4. **画卷意图直达与沉浸式 UI 解耦**：
   阅读器 HUD 与顶栏通常自动隐藏以提供沉浸式体验。WebMCP 绕过 UI 可见性，直接操作 Vue 底层响应式状态与阅读器导航核心。

---

### 3.10 `Document Picture-in-Picture API` — 桌面悬浮阅览窗（Desktop Progressive Enhancement）

**MDN**：[Document Picture-in-Picture API](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API) · [Using the Document Picture-in-Picture API](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API/Using)  
**兼容性（MDN BCD）**：Limited availability（非 Baseline，强制 **Secure Context HTTPS / localhost**）· Chrome 116+ · Edge 116+ · Firefox 151+（2026-05）· **Safari ❌ · iOS / Android（Chrome Android / Android WebView / Samsung Internet）移动端全不支持 ❌**  
**参考**：[张鑫旭 Document Picture-in-Picture API与任意元素画中画实现 (2026-10)](https://www.zhangxinxu.com/wordpress/2026/10/document-picture-in-picture-api/)  
**本项目落地位置**：

- `src/composables/useReaderPip.ts`（桌面悬浮阅览窗生命周期、样式表同步与作用域自销毁）
- `src/components/reader/ReaderPipWindow.vue`（与子组件 `src/components/reader/pip/` 一并静态打入 `ReaderView` chunk，首开即就绪主文档样式表）、`ReaderTopBar.vue`、`ReaderView.vue`

#### 核心约束与纸间渐进架构

1. **零痕迹静默降级（Zero-Footprint Fallback）**：
   - 移动端（Chrome Android / Safari iOS）与桌面 Safari 均不支持该 API，且非 HTTPS 局域网 IP 访问时 `window.documentPictureInPicture` 为 `undefined`；
   - 仅当 `isSecureContext && 'documentPictureInPicture' in window` 且非粗指针触控端时展示顶栏「悬浮窗」入口，其余环境完全隐藏，不打扰核心阅读体验。
2. **样式隔离迁移与 `@media (display-mode: picture-in-picture)`**：
   - 通过 `requestWindow({ width, height })` 打开独立同源浏览上下文后，以单次 `DocumentFragment` 同步迁移主文档 `document.styleSheets` 至 `pipWindow.document.head`（外链 `<link>` 校验 `http:`/`https:`/`blob:` 安全协议并保留 `media` / `crossorigin` / `integrity` / `referrerpolicy`，内联 `<style>` 优先无损复制 `textContent`），因 `ReaderPipWindow` 静态打包于 `ReaderView`，首开即确保 `tokens.css` 暗室变量与组件 Scoped CSS 完整生效；
   - 借助 Vue `<Teleport>` 将轻量单页视图挂载至 `pipWindow.document.body` 容器，保持响应式状态与翻页逻辑单源复用。
3. **单页同步伴读、连续条漫镜像与自动切换闭环**：
   - 常规排版下小窗以单页 `object-fit: contain` 完整自适应呈现（Grid 阶段严格 `minmax(0, 1fr)` 与 `overflow: clip` 防止超大图撑高裁切或滑移容器意外滚动），复用 `ComicPageImage` 提供微光加载、限流重试与离线占位，并以 Vue `<Transition>` 配合 `@media (prefers-reduced-motion: no-preference)` 复刻与主阅读器当前模式一致的方向性切换动画（横向按 LTR/RTL 左右滑移、竖向翻页上下滑移）；
   - 当主阅读器处于 `vertical-continuous` 且开启 `seamless`（条漫）或 `fit === 'width'` 时，小窗同步切换为竖向连续滚动长卷（复用 `useReaderHydration` 滑动注水、`binarySearchNearestIndex` `O(log N)` 页码探测、`scrollbar-gutter: stable` 与 `0px` 无缝拼接，隐藏左右点击热区并在卷尾提供流式下一话/完读衔接卡）；
   - 离散翻页模式下小窗延续主阅读器「自动切换（Auto-turn）」配置与倒计时（主窗切换标签页至后台时小窗仍保持倒计时运行；底栏提供紧凑倒计时胶囊一键暂停/继续；打开选话/换书面板或停留在完读推荐页时自动挂起；到话末自动跨话，到达全书最终页停在末页画面不自动跳出推荐页）；
   - 借助同路由组件复用（`/comic/:source/:sourceId/read/:page?` 不重建 `ReaderView`），小窗内置 **多章节目录直选**、**末页「全卷完 · 接卷推荐」** 与 **顶栏「快捷换书」** 抽屉（遵循「单本直达链接」沙箱隐藏跨本切书并在源头置空 `libraryItems`；书目封面接入 `coverSrcset` + `sizes="120px"` 优先 360w 缩略图，快捷换书限制前 30 条），无需回主窗口即可连贯选话或无缝切换下一本（同时响应式同步小窗标题并退出完读页）；
   - 悬浮期间主窗口保持顶栏可唤醒并锁定主窗翻页热键（`Esc` 还原主窗）、隐藏 HUD / 胶片轨并渲染暗室占位提示，同时以 `v-show="!pipOpen"` + `:inert="pipOpen"` 保持 `<ReaderViewport>` 挂载（还原主窗 0ms 直出、零重挂载重解码闪烁）；
   - `openPip()` 内置 `openingPromise` 并发防重入锁与 `isDisposed` 离场竞态兜底（等待授权期间若路由已离开则立即关闭新开窗口）；监听 `pipWindow` 的 `pagehide` 自动恢复主窗口定位，并在离开阅读器路由（`tryOnScopeDispose`）时主动 `close()` 销毁小窗。

---

### 3.11 `Prioritized Task Scheduling (scheduler.postTask)` 与 `IDBTransactionOptions.durability` — 低优先级后台调度与松弛事务落盘

- **`scheduler.postTask({ priority: 'background', delay, signal })`**：
  - **支持**：Chrome / Android 94+ · Firefox 142+ · **Safari ❌**（需保留 `requestIdleCallback` / `setTimeout` 渐进回退）；
  - **本项目落地位置**：`src/composables/useIdlePrefetch.ts` 将 `useIdlePrefetch` 路由预热与 `scheduleBackgroundTask(task, { delay, timeout, fallbackDelay })` 合并收敛（返回取消句柄，内部统一 `AbortController` + `.catch(() => {})`），供路由异步 chunk 预热、`useReaderCompletion.ts`（书库元信息延后预取）、`useReaderInteraction.ts`（WebGPU `shader-f16` 能力探测）、`useImageSearch.ts`（识图探活）、`StoragePopover.vue`（离线容量估算）、`AmbientWatermark.vue`（页面级水印背景图延后挂载）与 `usePwaUpdate.ts`（首屏后延迟注册 Service Worker）单源复用，避免非关键后台任务抢占首屏 LCP。
- **`IDBTransactionOptions.durability: 'relaxed'`**：
  - **支持**：Baseline 2024 · Chrome / Android 83+ · Firefox 126+ · Safari / iOS 17.2+；
  - **本项目落地位置**：`src/utils/offlineDb.ts` `openTransaction(db, storeNames, mode, relaxed)` 仅对可重建缓存表（`shelf_snapshots`、`comic_details` 写入与 LRU 刷新）直接启用 Baseline `{ durability: 'relaxed' }` 降低 fsync 阻塞（已移除历史 `try/catch` 回退），而离线写队列（`offline_actions`）维持默认 strict 落盘保障。

---

### 3.12 `CSS.supports()` 探测契约与 CSS Wrapped 2026 DOM/JS API 筛选归档

- **`CSS.supports()` 静态方法（MDN BCD：Chrome / Android 28+、Safari / iOS 9+；单参条件字符串 61+ / 11+，✅ Baseline Widely Available）**：
  - **定位约定**：`src/` 当前 **0 处直接调用**（样式侧由原生 `@supports` / `if(supports(...))` 承担，仅 E2E 用例 [modern-css-engine.spec.ts](../e2e/tests/modern-css-engine.spec.ts) 用于引擎真渲染断言）；
  - **防误用红线**：不重构既有 CSS 级 `@supports` 与 JS 原型探测（如 `typeof globalThis.CSSFunctionRule === 'function'`、`'startViewTransition' in Element.prototype`）；仅在 JS 运行时确实需要分支判定 **CSS 语法可解析性** 时才按需使用 `CSS.supports(prop, value)` / `CSS.supports(conditionText)`，**严禁用它误判非语法级浏览器行为差异**（例如 Chrome 144 无溢出容器 `overscroll-behavior` 生效与 Safari WebKit #243452、`sizes="auto"` DPR 拉取策略、以及 `CSS.supports('color: attr(x color)')` 解析期返回 `true` 但计算期 IACVT 的陷阱）。
- **CSS Wrapped 2026 DOM/JS API 筛选与排除**：
  - **`AnimationEvent.animation`**（Chrome/Android 151+、Safari/iOS 27+、Firefox 152+，✅ Baseline Newly Available）与 **`CSSPseudoElement` objects**（Chrome 147+/152+）：`src/` 与 `extension/` 当前 **0 处** `animationend`/`transitionend`/`getAnimations()` 手工动画监听，继续以纯 CSS 动效与 Vue `<Transition>` 为主，保持观测；
  - **`OpaqueRange` / `Out-of-order Streaming` / `Renewed HTML insertion & streaming methods`（Chrome 157+）**：纸间为 Vue 3 SPA 客户端渲染且无 Shadow DOM 富文本编辑器或服务端乱序 HTML 流式补丁场景，且工程安全基线禁止危险 HTML 字符串直插，明确排除不接入。

---

## 4. 实验草案特性（Experimental / Stage 1-2 Proposals）

> ⚠️ **纸间工程铁律**：严禁在生产构建工具链中安装 Babel 实验性插件或 Babel Macro 来提前使用 Stage 1-2 草案语法。此类特性仅作前瞻记录，等待 TC39 推进至 Stage 4 及主流引擎支持。

### 4.1 模式匹配（Pattern Matching: `match / when`）

- **阶段**：Stage 1
- **展望**：为复杂的 API 状态码、路由分支、漫画状态提供如 Rust/OCaml 般强类型解构匹配，取代庞杂的 `switch` 嵌套。

### 4.2 管道运算符（Pipeline Operator: `|>` 与 Topic `%`）

- **阶段**：Stage 2 (Hack-style)
- **展望**：将深层嵌套的函数调用链 `f(g(h(x)))` 转换为左向右流式流水线 `x |> h(%) |> g(%) |> f(%)`，提升数据加工可读性。

### 4.3 不可变复合类型（Record & Tuple: `#{}` 与 `#[]`）

- **阶段**：Stage 2
- **展望**：原生深层基于值的不可变结构，`#{ a: 1 } === #{ a: 1 }` 直接判定为 `true`，彻底消除前端框架深层比较的计算开销。

### 4.4 高精度进位数值类型（Decimal: `0.1m`）

- **阶段**：Stage 1-2
- **展望**：消除 IEEE 754 浮点精度缺陷（`0.1 + 0.2 === 0.3m`）。本项目非金融场景，关注即可。

### 4.5 安全赋值操作符与 Try 表达式（Safe Assignment `?=`）

- **阶段**：Stage 1
- **展望**：将 `const [err, data] ?= await fetch(...)` 直接收敛在语法层，省去手写包装函数。

---

## 5. 升级路线图（Roadmap）

### 已落地

- [x] **Phase 1: 异步基建安全闭环（2026-09 已完成）**
  - 在 `src/api/client.ts` 落地原生 `AbortSignal.any` + `AbortSignal.timeout`；
  - 在 `router/index.ts`、`http.ts`、`useOfflineStorage.ts` 及单元测试插桩中全面实装 `Promise.withResolvers` 与 `Promise.try`（早期独立封装的零调用 `useViewTransition.ts` 已于 2026-12 清理退役）；
  - 确立 `env.d.ts` 全局标准契约，确保 `vpr type-check` 与 `vp check` 0 报错。
- [x] **Phase 2: Vue 3.6 Vapor Mode 局部探针与渐进增强（2026-09 已完成首批闭环）**
  - 全局依赖锁定 `vue@3.6.0-rc.18`，全站默认成熟 VDOM；
  - 高密度生产叶子探针 `PageTile.vue`（`<template vapor>` + 原生链接直驱）接入画页索引网格；
  - 独立基准沙盒已于 2026-09-20 下线，历史测量结果保留在 ADR 0023；
  - 固化 ADR 0023 与 `docs/PITFALLS.md` §97 禁忌原语防线。
- [x] **Phase 3: 高精代数规约与单源工具下沉（2026-09 已完成）**
  - 在 `src/utils/math.ts` 落地 `sumPrecise`、`sumBy`、`clamp`、`round`、`toFiniteNumber`；
  - 下沉 `src/utils/format.ts`（`formatBytes`）并全仓重构替换手写 `reduce` 与冗余 `Math.min(Math.max(...))`。
- [x] **Phase 4a: 双引擎基线原生 API 收敛与零分配集合筛选（2026-12 已完成）**
  - 移除历史 `src/utils/promise.ts` 垫片与 `AbortSignal.any` 旧版事件监听回退，全面原生直调 `Promise.withResolvers` / `Promise.try` / `AbortSignal.any` / `URL.parse` / `Array.with` / `toSpliced` / `at` / `scrollend` / View Transitions Level 2 `{ update, types }`；
  - 在 `src/utils/libraryFilterCore.ts` 落地 `WeakMap<LibrarySummary, Set<string>>` + `Set.prototype.isSubsetOf()` 多标签 AND 筛选；
  - `useLastRead.ts` 迁移至 `pagehide` + `visibilitychange` 保护 bfcache。
- [x] **Phase 4c: Chromium 148+ / Samsung 31.0+ / Safari 27.3+ 基线抬升与 Temporal 收敛（2026-12 已完成）**
  - 将 `vite.config.ts` `build.target`、扩展 `minimum_chrome_version` 与文档基线统一抬升至 Chromium 148+ / Samsung 31.0+ / Safari 27.3+；
  - 在 `src/utils/format.ts` 与 `src/components/detail/DirectPassModal.vue` 直接采用原生 `Temporal`（共享 `MAX_TEMPORAL_EPOCH_MS` 边界）严格校验与格式化，阻止带偏移的历法溢出 ISO 串滑落 `Date.parse`，保留热点排序 `WeakMap` 数值缓存与 `Date.now()`；
  - 在 `src/composables/useShelfWebMCP.ts` 用原生 `Uint8Array.fromBase64()` 取代 `fetch`/`atob` 字节循环并补齐 SVG/MIME/RFC 2397 与 15 MiB 上传前防线；将 `Document.ariaNotify()` 与 WebMCP 154+/159+ 元数据纳入雷达观察。

### 待演进

- [ ] **Phase 4b: 聚合运算按需演进**
  - 按需评估将目录树和书架分组进一步重构为 `Map.groupBy`。
- [ ] **Phase 5: 流式管道与资源作用域（2027 展望）**
  - 在大批量漫画离线下载与 IndexedDB 分页查询中引入 `Iterator Helpers`；
  - 随着 Chrome / Android 134+ 与 Safari 27.3+ 双引擎均已支持 `using`，后续可按需在图片 Blob 与 Canvas 渲染中采用 RAII 资源守卫。

---

## 6. 参考资源（MDN & 博客专栏）

- [张鑫旭 — 还在reduce求和吗？该使用Math.sumPrecise()方法啦 (2026-08)](https://www.zhangxinxu.com/wordpress/2026/08/js-math-sumprecise/)
- [张鑫旭 — Promise.try()和Promise.withResolvers()作用速览 (2026-01)](https://www.zhangxinxu.com/wordpress/2026/01/promise-try-withresolvers/)
- [张鑫旭 — Document Picture-in-Picture API与任意元素画中画实现 (2026-10)](https://www.zhangxinxu.com/wordpress/2026/10/document-picture-in-picture-api/)
- [张鑫旭 — JS拖拽交互必用setPointerCapture方法 (2026-11)](https://www.zhangxinxu.com/wordpress/2026/11/js-drag-set-pointer-capture/)
- [MDN Web Docs — Document Picture-in-Picture API](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API)
- [MDN Web Docs — Element.setPointerCapture()](https://developer.mozilla.org/en-US/docs/Web/API/Element/setPointerCapture)
- [MDN Web Docs — CSS.supports()](https://developer.mozilla.org/en-US/docs/Web/API/CSS/supports_static)
- [MDN Web Docs — AnimationEvent.animation](https://developer.mozilla.org/en-US/docs/Web/API/AnimationEvent/animation)
- [CSS Wrapped 2026 交互式总览](https://chrome.dev/css-wrapped-2026/)
- [Chrome Developers: CSS Wrapped 2026](https://developer.chrome.com/blog/css-wrapped-2026)
- [大知闲闲 — JavaScript还能这样写？！ES2025新语法让代码优雅到极致](https://juejin.cn/post/7566929798098944015)
- [MDN Web Docs — Promise.withResolvers()](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/withResolvers)
- [MDN Web Docs — Promise.try()](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/try)
- [MDN Web Docs — AbortSignal.any()](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/any_static)
- [MDN Web Docs — AbortSignal.timeout()](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static)
- [TC39 Proposals Repository](https://github.com/tc39/proposals)
