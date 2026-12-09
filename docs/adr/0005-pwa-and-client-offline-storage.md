# ADR 0005 — 渐进式 PWA 离线架构与客户端存储管理隔离机制

- **日期**：2026-08-29
- **状态**：Accepted（端侧会话退场清扫与受控媒体 `Cache-Control: private` 演进见 [ADR 0044](./0044-cookie-only-curator-session-and-mcp-isolation.md)）

## 背景

纸间定位于「本地优先的个人漫画收藏夹」，读者常在手机、平板及桌面电脑上翻阅漫画。

在此场景下存在两项核心诉求与边界冲突：

1. **端侧离线运行与独立窗口（PWA）**：读者期望在通勤弱网或断网环境下能够无缝启动应用、阅读已缓存的页面，并支持直接「添加至桌面/主屏幕」作为独立应用运行。
2. **高频阅览引发的端侧存储膨胀与误删恐惧**：漫画图片文件体量大，阅览几十本本子后浏览器 CacheStorage 会占用数百 MB 乃至数 GB 的设备存储空间；用户需要获知真实空间占用并可主动清理。但系统存在一条不可逾越的红线——**服务端的漫画书库数据（`backend/data/library/`）严禁被删除**。若不从架构与概念上做出严格区隔，用户极易误以为「清理缓存」会毁掉服务器珍藏。

## 决策

1. **双层存储严格隔离与客户端自主权**：
   - 明确建立**「客户端离线缓存（Client Offline Cache）」**与**「服务端书库数据（Library Data）」**的正交概念边界；
   - 查看与清理功能 100% 作用于浏览器端侧（`StorageManager` / `CacheStorage` / `ServiceWorker`），零服务端破坏性 API 调用，用户可随时安全清空图片缓存，绝不触碰服务器数据。

2. **分级离线缓存与 PWA 规范全量达标（Tiered Offline Caching via Workbox）**：
   - 遵循 Vite PWA 官方规范与 Web App Manifest 最低要求：
     - 入口点补齐 `<meta name="description">`，替换 Apple Touch Icon 为标准的 PNG 格式与 Favicon 兼容降级；
     - Web App Manifest 完整配置 `start_url`、`scope`、`display: standalone`，以及满足 Android / iOS 规范的 `any` 与 `maskable` 双分辨率图标；
     - 引入 `workbox-window` 与 `virtual:pwa-register`，实现生命周期托管与每小时周期性更新探测（`onRegisteredSW` + 弱网安全容错）；
     - 服务端 `SPAStaticFiles` 注册 `application/manifest+json` MIME 类型，并对关键入口（`/`、`index.html`、`sw.js`、`manifest.webmanifest`）强制下发 `Cache-Control: no-cache, no-store, must-revalidate`，避免客户端被陈旧脚本死锁；
     - **App Shell 核心资产（HTML/JS/CSS/WebP/字体）**：采用 Precache 结合 Stale-While-Revalidate，实现断网毫秒级启动与静默后台更新；
     - **API 动态元数据**：采用 Network-First，避免书库增删、收藏、鉴权状态出现陈旧脏数据；
     - **漫画原图与缩略图（`/pages/.../file`、`/thumbnail`、`/covers/...`）**：采用 Cache-First（配合后端已下发的 `immutable` 响应头），并配置 `maxEntries: 1000, maxAgeSeconds: 30天` 的 LRU 自动淘汰规则，形成防止手机写满的第一道安全阀。

3. **双粒度测量与安全清理交互**：
   - 基于 `navigator.storage.estimate()` 毫秒级测量当前 Origin 的真实物理占用；
   - 细分展示「纸间核心资产」（直接度量 `workbox-precache-*` 桶，~1 MB）与「漫画阅览缓存」（基于浏览器真实物理配额扣除核心外壳反求得出，杜绝抽样偏差与核心资产虚假膨胀）；
   - 清理操作提供两档选择：
     - **日常级**：「清理阅览图片缓存」——只清空图片与插画 Cache 桶，保留 App Shell 核心外壳，应用断网依然可启动；
     - **重置级**：「重置全部离线环境」——引入两步确认交互防线（5秒超时自动回滚），防止误触注销 Service Worker。

4. **私人阅览室美学落地与浮层体系闭环**：
   - 采用 `<StoragePopover />` 挂载于 `AppHeader.vue` 顶栏，基于 `AppPopover` 展开；
   - 标尺采用 3px 平直纸印规范与朱砂强调色；
   - 移动端小屏自适应收拢为 44px 舒适触控印章；
   - 全面剔除常驻红点等干扰性通知，保持阅览室静谧典雅。

## 后果

- **正面收益**：
  - 纸间正式具备完整的 PWA 独立安装与离线断网阅览能力；
  - 用户可随时直观掌控本设备存储消耗，并能安全释放空间；
  - 彻底消除了用户误删服务器 NAS 漫画的顾虑。
- **注意事项**：
  - iOS WebKit 目前对 PWA 的 `beforeinstallprompt` 事件不提供原生 API 支持，需通过 Safari 原生「分享 → 添加到主屏幕」进行安装；
  - 新版本上线后，Workbox 会在下一次页面空闲时静默完成 SW 激活。

---

## 补充决议（2026-09）：IndexedDB 物理归因与 OPFS 选型边界

1. **IndexedDB 物理占用归因（~1.2 MB）**：
   - 用户在 DevTools 观测到的 ~1.2 MB IndexedDB（`workbox-expiration/cache-entries`），系 Chromium 底层 LevelDB 引擎在初始化数据库时预分配的最小日志（WAL）、元数据与 B-Tree 磁盘块；
   - 内部仅存放漫画画页的 `{ url, timestamp }`，不含任何图片二进制数据；该 1.2 MB 是换取 3,000 张上限后台滚动淘汰（LRU）的必要物理底线，无数据膨胀与泄漏；
   - 在前端界面通过透明化注脚消除用户困惑。

2. **OPFS（Origin Private File System）与 CacheStorage 边界澄清**：
   - **漫画画页请求流**：坚守 **CacheStorage + Service Worker** 原生管道，由浏览器 C++ 网络栈直接解码渲染 `<img :src="...">`，绝不引入由 JS 读取 OPFS 句柄并反复创建 Blob URL 的高开销反模式；
   - **OPFS 定位**：作为前瞻技术储备收录于 `docs/JS_RADAR.md`，专用于未来「整本漫画离线导出归档包（`.cbf`/`.zip`）」与「独立典藏中文字体离线落盘（`woff2`）」等非 HTTP 语义的大单体流式写入场景（遵循 YAGNI 原则，暂不编写空置抽象）。

3. **端侧元数据持久化与离线模式韧性架构（Client Metadata IndexedDB Cache & Offline Mode）**：
   - **API 缓存安全边界**：坚守 Service Worker **不裸缓存** 动态 API（`/api/library`、`/api/library/*`）的原则，杜绝跨用户身份（馆长 vs 访客）或登出后的权限污染与隐私泄露；
   - **端侧 IndexedDB 快照镜像**：在前端 Pinia Store 与 Composable 层基于轻量 IndexedDB（`comic-shelf-meta`）建立元数据镜像，按当前用户身份（`userId` / `curator`）隔离存储书架列表、全貌统计与漫画详情（LRU 200 本）；冷启动与离线断网 0ms 秒开，联网时后台静默 SWR 对齐；
   - **纸室离线模式与无缝容错**：断网自适应激活静默离线接管，书架全景陈列；详情页与阅读器断网时不强退首页，未缓存画页以降级水墨纸印骨架占位呈现；
   - **离线记账与联网自愈对齐**：离线翻页进度与喜欢标记写入本地持久化事务队列，待网络自愈时静默回写服务端，管理操作在离线时安全置灰。

---

## 补充决议（2026-10）：全站图片离线预算（4,000 张）与双桶度量对齐

1. **双 Cache 桶物理隔离与预算对齐**：
   - 将离线图片明确划分为正文画页桶 `manga-images-cache`（3,000 张上限）与书库封面桶 `manga-images-covers-cache`（1,000 张上限）；
   - 建立「4,000 张全站图片离线总预算」基准（3,000 画页 + 1,000 封面），并在管理面板细分透出画页与封面的二级账单，消除单桶分母与多桶分子脱节的假性爆表（>100% 赤红警示）；
2. **iOS PWA 挂起防御与端侧自愈修剪（Safe Client Trim）**：
   - 针对 iOS Standalone PWA 激进挂起 Service Worker 导致 Workbox 淘汰滞后的游离超额（如突破 4,000 的部分），在展开 `<StoragePopover>` 探测存储时由前端轻量并发调用 Cache API 剪除超额最早项，直接释放磁盘空间；
   - 在 Workbox 运行时缓存中为画页桶补充 `matchOptions: { ignoreSearch: true }`，确保重试页面在后台淘汰时被正确命中。

---

## 补充决议（2026-10）：废弃端侧正文缓存，全面回归纯封面轻量化离线

1. **确立「正文画页阅后即走」哲学并废弃 `manga-images-cache`**：
   - 正文画页不再由 Service Worker 强行拦截并写入持久 `CacheStorage`，全量交由浏览器原生网络栈按服务端 HTTP 响应头（`Cache-Control: public, max-age=2592000, immutable`）进行内存与磁盘缓存；
   - 读者在阅读器内前后翻页、放大复查与重试，由浏览器标准 HTTP 缓存原生保障零延迟命中，彻底消除在端侧维护 3,000 张画页带来的巨大复杂度；
   - 彻底规避 3,000 张画页引发的 iOS Standalone PWA 线程休眠淘汰滞后、LevelDB WAL 磁盘预分配以及端侧 FIFO 自愈修剪代码；
   - 客户端初始化探测时对存量设备旧的 `manga-images-cache` 桶执行一次性静默自愈删除，无感释放老用户数个 GB 孤岛空间。

2. **精简客户端离线预算为主书库封面（1,000 张上限）**：
   - 客户端离线图片预算全量收敛为 `manga-images-covers-cache` 单桶（包含作品封面与章节封面，1,000 张上限，约 30~50MB）；
   - 彻底移除双桶预算换算与端侧手动修剪逻辑，仪表盘全面做减法，聚焦于「书库封面离线预算（1,000 张上限）」与「纸间核心外壳」，操作按钮对齐为「清理书库封面缓存」。

---

## 补充决议（2026-12）：鉴权媒体私有缓存与登出/401 全量清扫（ADR 0044）

- 门禁开启时，受鉴权保护的画页与封面响应头统一使用 `Cache-Control: private, max-age=2592000, immutable`（仅免密模式下使用 `public`），防范共享反代或中间层缓存越权串流；
- 读者主动退出登录或因 `401 Unauthorized` / 会话校验失活回落至未授权态时，客户端联动执行全局会话重置（`notifySessionReset`，清空内存缓存与 `localStorage` 活跃在读会话 `SESSION_KEY`）、`purgeUserOfflineMetadata()`（按用户命名空间清除 `comic-shelf-meta` IndexedDB 书架快照、作品详情与离线队列）以及 `purgeCoverRuntimeCache()`（删除 `manga-images-covers-cache` 封面缓存桶），杜绝共享设备残留馆长隐藏藏书元数据与封面（详见 [ADR 0044](./0044-cookie-only-curator-session-and-mcp-isolation.md)）。
