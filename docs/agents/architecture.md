# 架构与不变量（详细规则）

> 给后续 AI / 维护者：先读这份文件，再改代码。品牌名「纸间 Paper Room」。目标是“本地优先的个人漫画收藏夹”，
> 不是泛化爬虫，也不是公开站点。

## 1. 项目现状

- 已实现：书架、导入禁漫车、多章节目录与子路由、详情页、封面流、阅读器（三种模式 + 分屏 + 自动翻页）、以图搜图（ORB 特征）、访问门禁与防盗链、本地持久化缓存。
- 代码迁移时未复制 `backend/data/`；首次收录后会自动生成本地缓存。
- 服务启动后：
  - API: http://127.0.0.1:8000 （FastAPI docs 在 `/docs`）
  - Web: http://127.0.0.1:5173 （Vite，`/api` 代理到 8000）

## 2. 技术栈

| 层       | 技术                                                                            |
| -------- | ------------------------------------------------------------------------------- |
| 前端     | Vite 8 + Vue 3 + TypeScript + Vue Router + Pinia + VueUse + VitePWA (Workbox)   |
| 样式     | 原生 CSS：`@layer`、Nesting、`color-mix()`、`oklch()`、`calc()`、`clamp()`      |
| 后端     | Python 3.14 + FastAPI + uvicorn（依赖由 uv 管理：`pyproject.toml` + `uv.lock`） |
| 禁漫源   | `jmcomic==2.7.13`（API 为主 + HTML 降级与双日期探测，图片解密用 `JmImageTool`） |
| 图片处理 | Pillow（封面缩略图、解密）                                                      |
| 识图引擎 | `imsearch`（Docker Sidecar / 本地独立进程，ORB 特征 + 倒排索引）                |

约定：**不用 SCSS**。新增视觉请走 `src/styles/tokens.css` 的设计 token。
设计基线见 `DESIGN_NOTES.md`：私人阅览室 / 卡片目录，禁紫色渐变，禁玻璃拟态堆叠。

## 3. 系统全景架构图（System Architecture）

```mermaid
flowchart TD
    subgraph Clients["客户端与智能体生态 (Clients & AI Ecosystem)"]
        WebUI["Web 浏览器 (Vue 3 SPA / PWA)"]
        WebMCP["WebMCP 前端上下文<br/>(Chrome document.modelContext)"]
        LocalAgent["本地 IDE 智能体<br/>(Claude / Antigravity / Cursor)"]
        LanBots["局域网应用 / 飞书 Bot / 微服务<br/>(Python / Node.js / Automation)"]
    end

    subgraph Gateway["网关与安全门禁层 (Security & Middleware)"]
        AuthMiddleware["FastAPI 纯 ASGI 安全与鉴权中间件<br/>(AuthAndSecurityMiddleware)"]
        CuratorAuth["馆长口令认证<br/>(AUTH_SECRET / Session Token)"]
        MachineAuth["内网专属机器密钥<br/>(MACHINE_TOKEN)"]
        SandboxGuard["单本沙箱隔离守卫<br/>(Single-Book Sandbox Guard)"]
        GuestDevice["访客设备与 PIN 绑定<br/>(PBKDF2 100k + Anti-Bruteforce)"]
        Hotlink["防盗链、CSRF 与 CORS 守卫<br/>(Sec-Fetch-Site / Origin / CORS)"]
    end

    subgraph AppLayer["FastAPI 领域路由层 (Application Routers)"]
        MCPServer["MCP 服务端路由 (routers/mcp.py)<br/>• 9大核心工具 / 3大资源 / 2大提示词<br/>• SSE / HTTP RPC / Stdio 管道"]
        AuthRouter["认证与通行证 (routers/auth.py)<br/>• 访客簿 / PIN认领 / 单本临时直达"]
        LibraryRouter["书架检索与导入 (routers/library.py)<br/>• 影子索引分页 / 分面聚合 / 排行榜"]
        MediaRouter["媒体流式推流 (routers/media.py)<br/>• WebP内容协商 / 双模封面 / 懒下载"]
        SearchRouter["复合搜索路由 (routers/search.py)<br/>• 识图代理 / 台词全文检索"]
        ChaptersRouter["章节编排 (routers/chapters.py)<br/>• 单话重订与物理裁剪 / 多分组动态重组"]
        LocalRouter["自建工坊 (routers/local_comic.py)"]
    end

    subgraph Domain["领域与存储驱动层 (Domain Storage & Providers)"]
        ComicStore["ComicStore 领域门面<br/>(细粒度文件锁 / 原子写入 / 缓存预取)"]
        Providers["站点适配层 (Providers)<br/>• JMComic (Scramble解密)<br/>• PicAcg (JWT/3-CDN容灾)<br/>• CopyManga (Chrome指纹/AES解密/多分组)<br/>• Local (自建图集/视频拆帧/PDF提取)"]
    end

    subgraph Storage["数据存储与外部索引 (Data Persistence)"]
        subgraph Databases["双轨 SQLite 数据库 (事务物理隔离)"]
            MainDB[("comic_shelf.db<br/>• 藏书影子索引<br/>• 馆长会话 & 访客通行证<br/>• 单本直达临时票据<br/>• 隔离阅读进度 & 收藏")]
            DiagDB[("comic_dialogues.db<br/>• FTS5 Trigram 倒排全文索引<br/>• OCR 识别台词与气泡归一化坐标")]
        end
        ImsearchSidecar["imsearch 识图 Sidecar (:8765)<br/>(ORB 特征点 + 倒排向量索引)"]
        DataDir["本地持久化存储 (backend/data/library/)<br/>• album.json (领域元数据)<br/>• remote.json (永久摄取清单)<br/>• pages/ (已解密成品画页)<br/>• covers/ (大封面与360px缩略图)"]
    end

    WebUI -->|Direct HTTP / SWR| AuthMiddleware
    WebMCP -.->|前端视口控制| WebUI
    LocalAgent -->|Stdio 管道| MCPServer
    LocalAgent -->|SSE /api/mcp/sse| AuthMiddleware
    LanBots -->|JSON-RPC /mcp 或 /api/mcp/rpc| AuthMiddleware

    AuthMiddleware --> CuratorAuth
    AuthMiddleware --> MachineAuth
    AuthMiddleware --> SandboxGuard
    AuthMiddleware --> GuestDevice
    AuthMiddleware --> Hotlink

    CuratorAuth --> AppLayer
    MachineAuth --> AppLayer
    SandboxGuard -->|403 严格阻断越权| AppLayer
    GuestDevice --> AppLayer

    MCPServer --> Domain
    AuthRouter --> Domain
    LibraryRouter --> Domain
    MediaRouter --> Domain
    SearchRouter --> Domain
    ChaptersRouter --> Domain
    LocalRouter --> Domain

    Domain --> ComicStore
    Domain --> Providers
    Providers --> DataDir
    ComicStore --> DataDir

    AppLayer --> Databases
    SearchRouter --> ImsearchSidecar
    MCPServer --> Databases
    MCPServer --> ImsearchSidecar
```

> **多章节模型**：`ComicMeta.pages` 始终是**全书拍平的全局页码表**，每页带
> `chapter` 字段（空串 = 单章节扁平布局）；`ComicMeta.chapters[]` 记录各章节
> id / 序数 / 标题 / 页数 / 起始全局页（`start`）/ 可选分组（`group`）。这样阅读器页码、继续阅读、
> 封面、API 路径都不用为章节拆分端点。
>
> **多分组策略与动态管理（ADR 0029 延展）**：
> 针对同时提供连载正文与单行本等衍生分组的图源（如拷贝漫画），默认策略仅收录连载正文（`default` 分组），
> 避免因单行本与连载 100% 重复导致画页膨胀；`meta.raw` 记录 `available_groups` 与 `selected_groups`。
> 详情页提供单本分组管理接口（`POST /api/library/{source}/{source_id}/groups`），追加分组将增量拉取单话画页并追加至末尾；
> 反选取消分组或前置追加分组导致既有章节页码平移时，严格遵循「事务落盘优先」原则（先写入单调递增的 `raw.groups_revision` 缓存穿透版本并原子落盘新元数据，随后物理删除被剔除章节的画页/缩略图目录及单话封面全尺寸变体，并对保留章节平移后的缩略图执行无碰撞两阶段重命名），
> 并自动取消后台排队任务与同步 FTS 台词索引；定时追更巡检与刷新元数据（`save_fetched(refresh=True)`）严格继承用户保存的 `selected_groups` 与 `groups_revision`。

### 客户端离线缓存与服务端数据边界（正交隔离）

- **端侧 CacheStorage（PWA 离线运行）**：
  - `workbox-precache`：HTML/JS/CSS/WebP 应用外壳预缓存（严格控制在 ~1MB 预算内）；
  - `manga-images-covers-cache`：书架与章节封面 Cache-First（LRU 限制 1000 张 / 30 天，保留 `?w=` 规格与 `?v=` 版本查询串分桶，并通过 `cacheWillUpdate` 拒绝缓存 `X-Paper-Room-Hidden: 1`、`X-Paper-Room-Direct: 1` 与 `no-store` 响应，同时允许鉴权下的非隐藏 `private` 封面离线缓存，并在 `notifySessionReset()` / 登出 / 切入单本直达 / 隐藏藏书时立即清桶杜绝跨身份残留）；
  - 正文画页不入持久 CacheStorage（阅后即走）：非隐藏作品由浏览器原生网络栈按服务端 HTTP `Cache-Control` (30天 immutable) 自动管理内存与磁盘缓存；对访客隐藏作品（`hidden_from_guest=true`）所有媒体与封面统一返回 `Cache-Control: private, no-store` + `X-Paper-Room-Hidden: 1`，杜绝共享浏览器在非 HTTPS 局域网环境下残留隐藏图片；登出接口（`POST /api/auth/logout`）附带 `Clear-Site-Data: "cache"`（HTTPS/localhost 生效）；
  - `illustration-pool-cache`：全站看板角色与加载插画运行时懒加载缓存（30 张上限）；
  - `brand-icons-cache`：随机看板品牌头像（`/brand-icons/*.{webp,png,avif}`）运行时 Cache-First 缓存（16 张 / 30 天上限），离线未命中时经 `handlerDidError`（`ignoreSearch` + `ignoreVary`）回退至预缓存的 `/brand-icon.webp`；
  - **API 离线缓存红线（PITFALLS #14）**：严禁在 Service Worker 中缓存任何 `/api/` 动态端点（防鉴权劫持与脏状态）；动态元数据统一走前端内存 SWR（`useMemoize`）直连后端；
  - **安全红线**：所有针对缓存的查看与清理（`useOfflineStorage`）**100% 局限于端侧浏览器**，零破坏性服务端 API，绝不触碰服务端持久化目录 `backend/data/`。
- **服务端 SPAStaticFiles 部署中间件（PITFALLS #54, #107, #200）**：
  - 对 `/`（Starlette `StaticFiles.get_path()` 规范化为 `"."`，必须显式纳入匹配）、`/index.html`、`/sw.js`、`/registerSW.js`、`/manifest.webmanifest` 强制下发 `Cache-Control: no-cache, no-store, must-revalidate`，配合前端 `src/utils/chunkRecovery.ts`（`vite:preloadError` + `router.onError`）消除跨发版旧分片 404 白屏；
  - 显式注册 `application/manifest+json` 对应 `.webmanifest`；
  - **SPA 客户端路由 404 兜底与异常捕获**：联合捕获 `(HTTPException, StarletteHTTPException)`，对无扩展名的客户端路由（如 `/comic/:source/:id`、`/discovery`）在 404 时稳定回退返回 `index.html`，缺失的静态文件扩展名请求（如 `.js`、`.png`）严格保持 404；
  - **512 KiB 静态分块与精确 GZip `Content-Length`（PITFALLS #202）**：覆写 `file_response` 将 SPA 静态响应 `chunk_size` 设为 `512 * 1024`，使 `64–512 KiB` 的 JS/CSS 核心分片在 `GZipMiddleware` 下单块压缩并保留精确压缩后传输 `Content-Length`（端侧 `useOfflineStorage` 对带 `Content-Encoding` 的响应读取解压后 `blob().size` 以对齐 CacheStorage 物理占用，并配 `estimateEpoch` 代际守卫防并发清理回写），同时 `> 512 KiB` 的 `.wasm`/`.onnx` 大文件仍按 512 KiB 流式发送；
  - **静态目录自愈解析**：通过 `resolve_dist_dir()` 依次探测环境变量、开发根目录 `../../dist`、容器目录 `/app/dist` 与 `./dist`；
  - **反代与边缘约定**：反向代理（NPM）严禁对静态资源勾选 `Cache Assets`，以防覆盖应用层 `no-cache`；Cloudflare WAF 针对 PWA 入口实施 Skip WAF 人机质询放行与 Cache Rules 边缘穿透。

### Provider 扩展点

新增漫画站只做三件事：

1. `backend/app/providers/<site>.py` 继承 `ComicProvider`；
2. 实现：
   - `normalize_id(raw) -> str`
   - `fetch(raw_id) -> FetchedComic`（只拿元数据和页面 URL，不下载图片）
   - `download_page(fetched, remote_page) -> bytes`（返回**成品字节**）
3. 在 `registry.py` 注册。

前端不用改渲染逻辑。

## 4. 关键不变量（改代码前必读）

### 4.1 本地优先与元数据双轨（album.json 与 remote.json）

- **双轨分工不变量**：
  - `album.json`（领域元数据 / Domain Metadata）：面向读者与前端的纯净数据（标题、作者、分话目录、页码、各页宽高与缓存标记 `cached: true`），**绝不包含爬虫下载 URL、Header 或解密参数**，也不承载读者个人状态（喜欢、阅读进度按读者存在 SQLite；`favorite` 字段是历史遗留，详情接口只在副本上按当前读者覆盖，见 PITFALLS #181）。
  - `remote.json`（摄取清单 / Ingestion Manifest）：记录作品初次收录时的原始远端下载凭据（`RemotePage.url`、`headers`、`scramble_id`、`chapter`）及解密版本号 `decode_version`。
- **永久伴生与不可删除不变量（Permanent Ingestion Manifest）**：
  - **下载完成后绝对禁止删除 `remote.json`**：它并非临时下载队列，而是长期核心资产。它是多章节增量追更（ADR 0029）实现旧章节 0 网络开销复用的唯一基准，也是图片就地解密自愈（`_migrate_decode_v2`）与坏页靶向补拉的技术依赖。
  - **重新装订保护隔离**：作品被馆长执行重新装订（`custom_pages=True`）后，`remote.json` 原样冻结作为原始档案，调度层依据旗标自动短路远端追更，绝不物理擦除。
  - **整库数据根本与打包迁移**：`backend/data/` 目录为全站数据资产的根本。无论是备份、归档还是跨服务器迁移，整个 `backend/data/` 目录整体打包压缩转移（含所有图片、`album.json` 与 `remote.json`），绝不为了所谓的“脱敏”剥离损坏数据血缘。
- **命中与缓存规则**：
  - `POST /api/library/import` 先查 `album.json`；命中且元数据完整则 `from_cache=true`，**不请求远端**；若检测到任一章节 `page_count <= 0`（历史残缺档案），自动绕过缓存短路进入定向补抓自愈。
  - 只有显式 `refresh=true` 才全量刷新元数据；远端源落盘统一经 `save_fetched` 校验 `page_count > 0` 且不存在 `0 页` 章节。
  - 图片按需懒下载；`POST .../cache` 才批量缓存。
  - **详情读热路径非阻塞、无锁快路径、有界内存与后台存档低 I/O 契约（PITFALLS #191, #193, #194）**：
    - `load_meta()` / `load_fetched()` / `ensure_page()` 已缓存页命中内存缓存且磁盘单次 `stat()` 一致/非空时均走无文件锁快路径（免抢 `fcntl.flock`）；`_meta_cache`（默认 128）、`_compact_detail_cache`（默认 128，按当前活跃 `_meta_cache` 快照身份复用，所有淘汰/回滚/自动追更归档统一经 `_evict_meta_caches_unlocked` 同步清理）、`_fetched_cache`（默认 32）与 `_cover_meta_cache`（默认 4096）均为有界 LRU，`WeakValueDictionary` 页锁池在空闲后自动回收；`_fetched_cache` 仅随 `remote.json` 变动失效，重绑前在 `_cache_guard` 内校验 `meta` 仍为当前快照；经 `_shared_meta_refs` 追踪的共享/历史 `ComicMeta` 快照严禁原地篡改（增量变更走 O(k) `_copy_meta_with_page_updates`，热路径页号查找走 O(1) `_find_page`）。
    - 书架封面（`cover_file`）与以图搜图隐私过滤（`image_search`）走 `load_cover_meta()` 轻量快路径（`_cover_meta_cache` → `comics_index` 主键校验精确 `mtime`，零 `album.json` 解析、不冲刷 `_meta_cache`，仅缺文件生成或外部改写时回退 `load_meta()`）；发现榜存在性校验（`discovery_ranking`）走单次 SQL `batch_existing_comic_keys`，MCP 批量摘要走 `batch_get_comic_briefs`；存档落盘、宽高回填与 `record_auto_checked` 均同步推进 `comics_index.mtime`，避免重启扫库重解析千页 `album.json`。
    - **详情紧凑编码与热读零扫盘（ADR 0043）**：所有返回 `ComicDetail` 的读写端点与 `POST /api/library/import` 统一输出无损紧凑线缆模型 `CompactComicDetail` / `CompactComicMeta`（与 `ComicMeta` 共享 `_ComicMetaFields` 标量基类防字段漂移，保留全部标量路径确保浏览器扩展兼容、`raw` 仅深拷贝透传 3 个分组键、`chapters` 走紧凑元组、`pages` 走 100% 无损 `ext`/`cached`/`dims` RLE，配合 `response_model_exclude_none=True`）；`store.compact_detail()` 彻底取代旧 `store.detail()`/`ComicDetail` 并消除每请求全量 `model_copy(deep=True)` 与全目录 `os.scandir`（`reconcile_cached_pages`），出口仅隔离可变标量列表与 `copy.deepcopy(raw)`（`chapters_compact`/`pages_compact` 共享只读视图），磁盘对账收口至显式 `cache_all` / `cache_chapter` / `_prefetch_worker`（开启 `verify_existing=True, persist_cached=True` 以落盘已有页并自愈 0 字节残页）与后台宽高回填；`compact_detail()` 直接委托 `schedule_dimension_backfill()` 在后台存档运行中自动避让，存档结束后按需以 `ignore_active_job=True` 补排宽高回填（`lifespan` 关停按序排空 `auto_update` 线程 → `shutdown_jobs()` → `store.shutdown()` 回填执行器 → `shutdown_providers()` 持久抓取池 → `close_all_db_connections()` 线程本地 SQLite 连接池 → 释放 `.writer.lock` 与事件总线）。
    - 后台批量存档（`prefetch` / `prefetch_chapter`）经单任务 FIFO 串行排队（`jobs.start_job`，任务绑定独立 `is_cancelled` 回调防重入误续跑），单任务内部通过 `_run_windowed_pool` 执行有界窗口并发拉取（工作线程数与 `download_gate` 后台预算对齐：`max(1, min(limit - 1, 8))`，提交窗口 `2 × max_workers` 确保取消即时止损），跳过已存在官方封面与已缓存页；可由 `remote.json` 自愈重下的远端原图经同目录原子替换落盘（`fsync=False`，配全链路 `_file_nonempty()` 零字节自愈；`album.json`、`remote.json` 与本地自建/替换画页保持 `fsync=True`），JM 解密在 Linux 优先使用 `/dev/shm` 内存盘避免二次物理写读；`read_image_size` 直接解析内存字节并移出持锁区，批量落盘通过按漫画键共享的 `_batch_states`（`_commit_written_meta`）与封面双规格合并写入（`_save_cover_pair`）将 `album.json` 与 SQLite 进度（`BEGIN IMMEDIATE` + `cached_pages`/`mtime` 单调保护）按 20 页 / 5 秒合并刷盘（瞬态写失败保留缓冲待重试，`finally` 与停机必兜底）；后台存档仅预热封面与章节封面，不再逐页预压 `thumbs/` 页面索引缩略图。
    - `ConcurrencyGate`（`download_gate`）实施前台绝对优先与直通槽预留（`limit >= 2` 时后台最多占 `limit - 1` 槽位），且闸门仅包裹单次远端 HTTP 取图（JM 解密、重试退避与 PicAcg 节流休眠均在闸门外）。
    - 单进程鉴权热路径（馆长会话、访客设备会话、单本直达票据）由单一 `_resolve_user_context(..., cache_only=...)` 与 `resolve_request_auth_async` 驱动，使用 30s 有界内存缓存 + 单调失效代数（防并发吊销期间旧读库快照回填），所有登出/踢设备/停用/删通行证/删书/切库入口同步立即逐出，缓存未命中经 `anyio.to_thread.run_sync` 卸载出事件循环。
    - SQLite 书架摘要（`LibrarySummary`）同步透传 `auto_update_interval_days`，避免详情占位态误显「自动追更中 / 0 页」。
- **时间契约与时序规范（Timezone & Timestamps）**：
  - **全局绝对时序标准**：全站所有 Provider、本地自建导入（`imported_at`）以及瞬态业务榜单缓存（`DiscoveryFeed.updated_at`）必须统一采用 ISO 8601 UTC 格式（`datetime.now(timezone.utc).isoformat()`），严禁使用带空格的本地时间字符串（如 `%Y-%m-%d %H:%M:%S`），确保 SQLite 文本字典序、缓存失效校验与前端 `Date.parse()` 跨时区计算完全一致。
  - **收录恒定性与防重置**：`imported_at` 初次入库确定后永久保持恒定；增量追更、补页、刷新资料或重新装订均严格继承原有时间戳，绝不发生时序漂移。
  - **底层兜底与自愈**：存储层 `save_fetched` 在持久化时对空值执行当前 UTC 时间兜底；扫库 `sync_library_index` 与榜单路由遇到缺失或旧空格格式时，基于文件系统 `mtime` 或 UTC 自动自愈持久化。
  - **前端统一呈现规范**：前端统一从 `@/utils/format.ts` 引入 `formatDateTime` 与 `formatRelativeTime` 进行浏览器本地客户端时区格式化，杜绝端侧私自字符串拼装或裸打印服务端原始时间。
  - **Docker 容器系统时区基准**：Dockerfile 与 docker-compose.yml 显式声明 `TZ: Asia/Shanghai` 并打包 `tzdata`，保证容器内部控制台日志、终端时间与本地直观体验一致。

### 4.2 JM 图片必须解密

JM 原始图是打乱的，**绝不能直接保存下载字节**。

正确路径：

```python
from jmcomic import JmImageTool

num = JmImageTool.get_num_by_url(page.scramble_id, page.url)
JmImageTool.decode_and_save(num, source_image, save_path)
```

现在 `JMProvider.download_page()` 会：
下载 raw bytes → `get_num_by_url()` → `decode_and_save()` → 返回成品 bytes。
`remote.json` 中 `decode_version=2` 表示页面已是成品图。

### 4.3 PicAcg (哔咔) 认证、安全防护与多 CDN 容灾

- **移动端 HMAC 认证签名**：官方移动端 HMAC-SHA256 签名算法（基于 URL、时间戳、nonce 与 API Key 密钥哈希计算 signature 请求头），严禁明文裸请求；
- **凭据隔离与持久化安全**：登录成功后的 JWT 会话以 `0600` 物理权限写入 `backend/data/picacg_session.json`（原子写入防损坏），并在启动与刷新时校验 `cached_email == PICA_EMAIL` 杜绝串号；借助 DCL 双重检查锁杜绝 401 时的雷鸣雪崩（Thundering Herd）并发重登录；
- **连接池复用**：通过 `threading.local()` 维持线程级 Keep-Alive 连接池，规避并发下载时的 TCP 握手开销与套接字耗尽；
- **多 CDN 容灾分流**：画页支持官方多分流轮换（`storage1.bwaa.co`、`storage.wikawika.xyz`、`storage2.bwaa.co`、`storage3.bwaa.co` 及配置的 `PICA_EXTRA_CDN_HOSTS`），`download_page` 自动进行节点探测与故障轮换降级；
- **零信任网络安全防御**：
  1. **SSRF 与 DNS 防重绑定**：严格拦截私有网络、保留 IP、直接 IP 访问，阻断 `*.nip.io` / `*.sslip.io` 及 `.local` / `.internal` 域名，实施官方 CDN 白名单域名后缀校验。哔咔 CDN 平时就用 301 在节点间转发，画页与封面下载统一经 `_get_image` 自行跟随（至多 3 跳），每一跳重新校验协议、端口（仅 80/443）与主机白名单，不交给 curl 自动跟随（PITFALLS #182）；
  2. **代理凭据自动脱敏**：`sanitize_proxy_url` 自动在所有错误信息与调试日志中打码 `user:pass`，防止代理密码泄露到 502 JSON；
  3. **图片魔数强校验**：三家图源共用 `providers/base.py` 的 `is_valid_image`，严格校验 JPEG/PNG/WebP/GIF/AVIF 前导魔数（AVIF 看 `ftyp` 盒品牌列表里是否有 `avif` / `avis`，纯 HEIC 不放行），识别并拦截上游 WAF 返回的伪装 HTML/JSON 报文；
  4. **封面动态收敛**：`cover_count = min(COVER_COUNT, total_page_count)` 防御短篇画卷越界 404；
- **宽容输入清洗**：输入端兼容 24 位 16 进制 ID、`PICA:` 前缀及镜像站分享直链，服务端统一正则归一化为 24 位 ID。

### 4.4 CopyManga (拷贝漫画) 动态密钥提取、AES-128-CBC 解密与反调试规避

- **反调试机制规避**：官方网页端通过 `setInterval(loop, 1)` 注入 `debugger;` 并判定打开 DevTools 耗时超限后强行触发 `about:blank` 跳转；后端直连解析跳过前端执行沙箱，杜绝该反调试干扰；
- **双阶动态密钥与 AES-128-CBC 解密**：
  1. **作品详情与目录 API**：在漫画主页（`/comic/<slug>`）HTML 动态提取 `var ccz = '...'` 与隐藏节点 `<span id="dnt" value="...">`，向 `/comicdetail/<slug>/chapters` 发送携带 `Accept: application/json, text/plain, */*`、`X-Requested-With: XMLHttpRequest` 及 `dnts` 盐值头的请求（规避上游 Django REST Framework 模板回退渲染）；密文由前 16 字节 IV 与后续十六进制密文组成，经 AES-128-CBC（PKCS7，Utf8 Key `ccz`）解密为纯 JSON 分组目录；
  2. **画页清单解密**：在单话页面（`/comic/<slug>/chapter/<id>`）HTML 动态提取 `var cct = '...'` 与 `contentKey = '...'`，同样通过 AES-128-CBC 解密出画页真实 CDN 清单；画页二进制为标准原生 JPEG/WebP，无打乱混淆，`decode_version=2` 成品入库；
- **画页 CDN 集群隔离与零信任防御**：
  - 画页托管在独立对象存储 CDN 集群（如 `*.mangafunb.fun`），与主站 `mangacopy.com` 物理隔离；
  - 传输层强制校验 `http(s)` 协议与 `_validate_download_host`（严格阻断私网 IP、回环、保留地址、直接 IP 访问及 `.nip.io` / `.sslip.io` / `.local` DNS 重绑定利用）；
  - 结合 `is_valid_image` 的二进制魔数（Magic Bytes）强校验与 2 次弱网重试避让，彻底杜绝 WAF 报错页面或空响应污染本地磁盘；
- **多分组多章节连续归整**：自动提取 `default`（连载正文）、`tankobon`（单行本卷）及番外分组，在全书单调拍平模型中连续编排；
- **全站统一网络代理级联（COMIC_SHELF_PROXY）**：
  - 支持新增全局代理 `COMIC_SHELF_PROXY`，优先级：`具体图源代理 (COPY_PROXY / JM_PROXY / PICA_PROXY)` > `全局代理 (COMIC_SHELF_PROXY)` > `系统环境变量 (ALL_PROXY / HTTPS_PROXY / HTTP_PROXY)` > `直连`；
  - 一站式消除各源分散重复配置代理的维护负担。

### 4.5 decode_version 迁移

- `decode_version=1`：旧缓存，页面是未解密 raw 图。
- 读取书架时会自动本地迁移：用已有 raw 文件解密替换，**不重新下载**，
  然后删除旧封面，让封面从成品图重建。
- 不要随便把 `CURRENT_DECODE_VERSION` 改成 2 以上；只有图片管线变更时才加迁移逻辑。

### 存储并发与保存边界

- `backend/server.py` 固定单 API worker；启动时对书库目录加 `library/.writer.lock` 排他锁。漫画锁、缓存和后台任务均为进程内状态，同一书库不支持多个写实例。
- `_lock_for` 在线程重入锁之外，共用 `library/.ocr-locks/` 下本机书籍文件锁，协调存储修改与 OCR 索引提交。
  索引暂存期间不持书籍锁，提交内检查源签名及预期全局索引版本，遇并发新提交失败重试；运行时不得删除锁目录。
  缺失漫画的 `load_meta()` / `load_fetched()` 在加锁前返回；锁文件由程序管理，服务与本机同步使用同一 UID。
- 下载网络 I/O 不持漫画锁；原图提交前重新获取漫画锁，校验目录及远端描述版本，并检查当前画页路径和重新装订保护。不要只校验缓存标记而漏掉图片替换。
- `save_fetched` 在刷新时保留本地隐藏状态，并在保存前把 JSON 备份进 `library/.work/.save-*`；可捕获的失败会回退本次迁移与 JSON。进程中断且残留 `.in-progress` 时，下次启动把上一份 JSON 复制回去，若备份里有装订/暂存建卷前的画页目录也一并还原；恢复失败则启动失败。删除整本先改名进 `library/.work/.deleted-*`。启动只 `iterdir` `.work`，不遍历漫画目录。追加画页不回滚已写入的文件。路径 PDF 首次导入没有旧画页可还原，中断后按首次保存清掉半成品目录。
- 验证对应 `backend/tests/test_storage_metadata.py`、`backend/tests/test_replace_pages.py` 与 `backend/tests/test_server_workers.py`；运维处理见 [部署指南 §11](../../DEPLOYMENT.md#11-本地书库的并发与故障恢复边界)。不引入 WAL 或跨文件事务。

### 4.5 多章节不变量

- **全局页码拍平**：`ComicMeta.pages` 按全书拍平（1..`page_count`），每页带 `chapter`。
  阅读器页码、继续阅读、封面、API 路径都建立在全局页号上，**不要**为章节拆分新的
  page/thumbnail/cover 端点。
- **单章节零迁移**：`PageRecord.chapter` 与 `ComicMeta.chapters` 带默认值；旧 `album.json`
  没有这些字段时按空串/空表处理，存储仍走扁平 `pages/`。多章节才写子目录
  `pages/<chapter>/<file>`。
- **旧多章缓存本地回填（不重新下载）**：曾在某个窗口导入的多章缓存，页面带 `chapter`
  但没有 `ComicMeta.chapters`（只落在 `raw.chapters`）。读取时用 `raw.chapters` 本地重建
  `chapters`（压平标题空白），仅修正内存结果，不为目录重建写回 `album.json`，不请求远端。
- **Provider 边界**：章节概念只存在于 provider 的 `fetch()`（读 `album.episode_list`）；
  storage / API 只认 `Chapter{id,index,title,page_count,start}`，不感知禁漫具体字段。
- **画页物理文件名单源事实（PageRecord.file 契约）**：无论是单章节扁平目录（`pages/<file>`）还是多章节子目录（`pages/<chapter>/<file>`），磁盘上的物理文件名统一以 `PageRecord.file` 为唯一真理（存储解析器强制使用 `Path(page.file).name` 防越权沙箱校验）。多章节内部画页在物理磁盘上是话内局域序号（如 `00001.webp`），而 `page.index` 是全书全局扁平页码（如 `15`），**严禁**在存储路径解析器中依据全局页码合成物理路径（如 `f"{page.index:05d}{ext}"`）。
- **封面归属与全生命周期预热**：封面默认取全局前 `cover_count` 页（或馆长指定的 `cover_indices`）。路径导入创建时允许暂存越界页码（页数当时未知）；`_resolve_cover_page_index` 读取时夹到 `1..page_count`，`update_metadata` 写入时同样纠偏。在导入作品（`import_comic`）、元数据更新（`update_metadata`）、重新装订（`rebind_archive`）与后台异步预热（`prefetch_comic`/`prefetch_chapter`）时，系统均同步预热生成 720px 基准图与 360px 缩略图的双模（WebP + JPEG）物理缓存。封面与画页端点严格遵守 HTTP 状态语义（底层画页缺失、自定义装订缺失或未导入时响应 404 Not Found，严禁误抛 502）。

### 4.6 全源画卷重新装订与复合章节智能分话（ADR 0020）

- **全源画卷重新装订保护（Re-binding Protection）**：支持 JMComic、哔咔及本地自建全源画卷的高清画页替换与增量追加。装订完成后自动打上 `custom_pages: true` 标记。系统构建三层纵深防御：
  1. **前端门禁**：`custom_pages: true` 时自动隐藏「刷新资料」按钮，杜绝误触；
  2. **API 拦截**：`POST /api/library/import` 若传入 `refresh=true` 且目标画卷 `custom_pages=true`，立即拒绝并响应 HTTP 400；
  3. **存储底线**：`save_fetched` 始终强行保留已有的 `custom_pages`、`chapters` 与 `pages`，彻底阻断外部上游刷新冲垮本地画卷。
- **自定义画卷防穿透保护（Zero 502 Cascade）**：重新装订或本地图集的 `remote_pages` 中的 `url` 为空字符串。在画页或封面服务层（`ensure_page` / `page_file`），若磁盘文件因外部原因缺失且 `page.url == ""` 时，存储层立即中断并抛出 `FileNotFoundError`，路由层统一捕获并返回 HTTP 404 Not Found，彻底阻断向下游 Provider 发送空 URL 下载请求导致网络层抛出 `ValueError` 并串联为 502 Bad Gateway 异常。
- **单话靶向替换与缩略图无碰撞重排**：支持单话替换（`chapter_id` 显式指定）、单话追加与单话删除。仅清理目标话自身的缩略图与单话封面全尺寸变体（若替换章节起始页 `start <= 4` 同步清理整本前 4 张封面变体），未变动但发生全局页码平移的后续章节通过两阶段重命名（`_reindex_chapter_thumbs`）就地迁移 `{index:05d}.webp`；分组重组（`update_comic_groups` 持 `_lock_for`）及删章/追加/替换的清理步骤均包裹 `try...finally` 保证 `_commit_written_meta` 必发布，配合严格单调递增时间戳 `_next_monotonic_timestamp` 驱动前端 `?v=` 穿透 `immutable` 缓存。
- **平铺复合文件名自然排序与自动聚类分话**：针对长篇漫画平铺单目录复合文件名（如 `1-1.avif`, `1-2.avif`, `2-1.avif` ...），后端内置自适应聚类正则与自然排序，无需手动建子文件夹，丢入即可自动归整切分为「第 1 话」、「第 2 话」... 并平滑升阶为多章节体系。
- **前置二进制魔数防伪**：服务端采用 `PIL.Image.open().verify()` 前置校验，严格阻断伪装扩展名或损坏二进制注入。

### 4.6 PDF 画卷无损解包与多卷目录合集导入规范 (ADR 0024)

- **无损抽取直出（Direct Stream Extraction）**：底层优先提取 PDF 页面内嵌的 Image XObject 原生二进制流（校验单页内嵌图像 `≤ 50 MiB`、宽高 `≤ 65535px` 及 `Image.MAX_IMAGE_PIXELS` 防解压炸弹），0 重编码、0 像素失真、极速落盘；遇到矢量图层或复杂版面自动降级至 200 DPI 栅格化渲染，并设 3500px 单边尺寸硬上限防超大 MediaBox 内存暴涨。
- **双轨智能分话探测器（Dual-Track Chapter Detector）**：
  - **第一轨（电子书签优先）**：若 PDF 包含大纲目录（`doc.get_toc()`），精准提取章节标题与起始页码；若提取到 $\ge 2$ 章节则立即短路返回，跳过 OCR；
  - **第二轨（OCR 扉页启发式推断）**：若无书签，复用本地轻量 OCR 嗅探纸质目录与各话扉页标志（`第 N 话`、`番外`、`加笔/附录`）；采用步长抽样与最多 40 页候选上限（`MAX_OCR_SCAN_PAGES = 40`），防止击穿 Cloudflare 524 超时；
  - **卷首章节归纳**：正文第 1 话之前的封面与目录页自动收录为「卷首 / 目录」（`c0`），保持正文阅读心流。
- **多卷目录合集批量入库（Multi-Volume Directory Ingest）**：
  - 支持指定包含多卷 PDF（如 `第01卷.pdf` ~ `第07卷.pdf`）的目录一键路径导入；
  - 自动基于自然文件名排序（`_natural_key`）将各卷映射为独立章节，连续编排全书全局页码（$1 \dots N$）并预生成各卷封面；
  - 最佳实践：将系列多卷文件收敛至单目录扁平化命名，规避网盘下载多级嵌套目录字符排序倒置问题。
- **全链路增补与重新装订支持**：追加页面（`append_pages`）与重新装订（`replace_pages`）全面支持 `.pdf` 文件上传与服务端路径，支持单卷/多卷 PDF、章节子目录与平铺复合命名，原生兼容 `server_path` 与 `path` 别名；多章节采用安全 ID 清洗与递增去重，上传文件在解压后、删除前传递真实路径至分话探测器。

### 4.7 画卷生命周期与多粒度自愈删除规范

- **整本漫画彻底删除**（`DELETE /api/library/{source}/{source_id}`）：
  - 物理删除 `backend/data/library/<source>/<source_id>/` 完整目录（页面原图、多级 WebP 封面、360 缩略图、`album.json`）；
  - 级联清除 SQLite 主库 `comics` 索引记录与全文检索 `comic_dialogues.db` 中的台词记录；
  - 广播 SSE `library_changed: delete` 事件，书架与详情页协同移除。
- **单章节删除与页码自愈**（`DELETE /api/library/{source}/{source_id}/chapters/{chapter_id}`）：
  - 物理删除该章节目录 `pages/<chapter_id>/`；
  - **连续单调自愈重排（核心）**：自动重编全书剩余章节的 `start` 与各页全局 `index`，保证全书页码 $1 \dots N$ 严格单调递增，不留断层；
  - 自动重新生成受影响章节的封面与整本封面。
- **临时暂存区物理释放、冷启动清扫与目录切换**：
  - 上传取消或重设时调用 `DELETE /api/library/local/staged-pdf/{staging_token}` 物理删除暂存工作区；
  - 后台常驻 1 小时自动 TTL 清理任务，所有内部解包操作包裹 `try...finally` 保障零孤儿文件泄露；
  - FastAPI 启动 `lifespan` 钩入立即清扫（`_cleanup_staged_pdfs(max_age_seconds=0)`），根治服务异常关机残留；
  - 暂存分步建卷（`create_from_staged_pdf`）采用 `_lock_for` 互斥保护，页面先组装在 `library/.work/.tmp_create_pages-*` 再由 `_replace_live_with_staging` 切到目标目录（旧目录进 `.work/.save-*`），章节起始页严格绑定后端权威单调写入计数器 `chap_start_page = global_idx`。
- **安全拦截守卫**：`MAX_PDF_PAGES = 5000` 拦截解压炸弹；Web 上传 1GB 上限 + 1MB 分块流式落盘防 OOM；密码加密 PDF 友好阻断；slug 碰撞校验返回 409 Conflict。

### 4.8 权限角色、机器令牌与单本沙箱隔离规范（Role Matrix & Sandbox Isolation）

- **四态权限角色模型（Role Matrix）**：
  1. `admin`（馆长）：由 `COMIC_SHELF_SECRET` 鉴权，拥有全库浏览、收录、元数据修改、访客通行证派发与高危物理删除（`DELETE`）等全权权限；
  2. `machine`（机器专属流水线）：由 `MACHINE_TOKEN`（`COMIC_SHELF_MACHINE_TOKEN`）鉴权，遵循**最小特权原则（Least Privilege）**：
     - 精确放行自动化创作端点（`POST /api/library/local/create`）、本地自建源画页追加/替换（`/api/library/local/{id}/upload-pages`、`/replace-pages`，`source != "local"` 返回 403）与台词取料（`/api/search/dialogue-context`）；不可访问 MCP 接口（MCP 仅认请求头中的馆长口令或独立 `COMIC_SHELF_MCP_TOKEN`，拒绝会话 Cookie）；
     - 与访客一样看不到也改不了对访客隐藏的书（读写接口均经 `_require_meta(..., request)` 过滤，隐藏本返回 404）；
     - **严格禁止**执行全库物理删除（`DELETE /api/library/...`）、删除章节、注销访客通行证或注销设备会话，**禁止触发 `/import-path` 与 `/inspect-pdf`**（宿主机任意目录与 PDF 解析导入必须由馆长亲自触发，HTTP 403 阻断）；
     - 支持请求头 `Authorization: Bearer <TOKEN>`、`X-Machine-Token: <TOKEN>` 或 Query 参数 `token=<TOKEN>`；
  3. `guest`（访客）：持有专属通行证并绑定自设 PIN 码的读者，仅限只读已授权藏书；
  4. `unauthorized`：未鉴权或通行证过期，严格阻断（HTTP 401）。
- **凭据爆破计数、受信任代理链剥离、CORS/CSRF 防护与 SSE 隐私隔离（ADR 0044 / ADR 0045）**：`backend/server.py` 显式设 `proxy_headers=False` 并执行非回环免密启动门禁（非回环监听且未配 `COMIC_SHELF_SECRET` 时须显式设 `COMIC_SHELF_ALLOW_NO_AUTH=true` 方可启动）；`_enforce_credential_attempts` / `resolve_request_auth` / `resolve_request_auth_async` 在全站中间件、事件流、`GET /api/auth/status`（携带凭据时；匿名查询仍免计罚返回 200）及 `POST /api/auth/logout?all=1` 执行：先经 `_try_resolve_established_session` 校验已建立的有效随机馆长会话（`cs_curator_*`）或访客设备会话（`device_token`），命中即直接放行而不受共享出口/NAT 下的口令爆破锁牵连；未命中已建立会话且带了无法识别的凭据时计入统一限流键 `normalize_rate_limit_ip(get_client_ip(request))`（IPv4 单地址、公网 IPv6 聚合至 `/64` 前缀防子网轮换绕过），与 `/api/auth/login` 共用计数（60 秒 10 次 → 锁 5 分钟，触线返回 429 + `Retry-After: 300`）。客户端 IP 解析（`get_client_ip`）在开启 `TRUST_FORWARDED_HEADERS=true` 且直连对端命中 `COMIC_SHELF_TRUSTED_PROXIES` 时，对 `X-Forwarded-For` 自右向左逐跳剥离受信任代理（无 `X-Forwarded-For` 或全部为受信跳点时回退采信 `X-Real-IP`）；仅在显式开启 `COMIC_SHELF_TRUST_CLOUDFLARE=true` 且剥离后的最外层入口跳命中 `CLOUDFLARE_NETWORKS` 官方网段（或本机受信 Tunnel）时才采信 `CF-Connecting-IP` 与 `CF-Visitor`。生产态默认严格关闭开发放宽（仅显式 `--reload` 或 `COMIC_SHELF_DEV=true` 才开启开发态，不因缺少 `dist/` 静默降级），默认仅放行显式 `COMIC_SHELF_CORS_ORIGINS`（剔除 `*` 通配符；显式 `COMIC_SHELF_CORS_ALLOW_LAN=true` 或开发态才启用局域网正则）并下发 `Content-Security-Policy` 等基础安全头；开启门禁时 `/docs`、`/redoc`、`/openapi.json` 仅对馆长开放；对仅凭 Cookie 鉴权的写请求（`POST`/`PUT`/`PATCH`/`DELETE`，含免中间件的 `POST /api/auth/logout` 及本机 `vp preview` `:4173` 同源代理）强制执行 `Sec-Fetch-Site`（仅允许 `same-origin`/`none`）与 `Origin`（需匹配 `Host`/受信任 `X-Forwarded-Host` 或显式 `CORS_ORIGINS`/开发模式）CSRF 校验；MCP 接口禁用会话 Cookie 与 `cs_curator_*` 鉴权（仅认显式请求头中的 `COMIC_SHELF_MCP_TOKEN` 或根 `COMIC_SHELF_SECRET`）；数据卷默认保留 `COMIC_SHELF_MIN_FREE_MB=512` 剩余空间熔断水位（低于阈值暂停懒下载与衍生图写入并返回 HTTP `507` 保护同卷 SQLite）。全站中间件、`/api/events/stream` 的 401 响应与未锁定的 `/api/auth/status` 未认证响应均顺手清掉失效的登录 Cookie，所有 `/api/*` 与 `/mcp*` 响应（含 `/api/auth/*`、`/api/events/*`、`/api/mcp/*` 与 `/docs` 的异常响应）未显式设置缓存头时统一兜底 `Cache-Control: no-store`；切换至待认领/待验 PIN 访客证时立即清除旧身份 Cookie，登出、会话淘汰及踢除/停用访客通行证同步断开活跃 SSE 连接，登出附带 `Clear-Site-Data: "cache"`；`check_hotlink_protection` 仅在直连对端受信任且开启 `TRUST_FORWARDED_HEADERS=True` 时采信 `X-Forwarded-Host` 并规范解析 IPv6 主机。事件流拒绝直达票据身份订阅，并对 `hidden_from_guest` 作品的所有事件通过 `broadcast_event(..., curator_only=True)` 仅投递给馆长连接（后台存档与单话存档完成广播前实时重查 `load_cover_meta` 杜绝任务途中切换隐藏导致的快照泄露）；`GET /api/cache/jobs` 对非馆长同步过滤隐藏作品与已删作品任务并对错误详情脱敏，杜绝普通访客借 SSE 或任务轮询旁听隐藏书号与宿主机路径。
- **单本沙箱临时直达通行证（Single-Book Direct Pass & Sandbox Boundary）**：
  - **凭证契约**：上下文标识为 `_uid = f"direct:{source}:{source_id}"`，角色为 `guest`，由 `create_direct_pass` 签发（默认 2 小时有效，最长 7 天）；
  - **沙箱绝对物理隔离**：单本读者被严格约束在指定的单一作品中：
    - 访问书架全库（`GET /api/library`）、全站图源清单（`GET /api/providers`）、以图搜图（`/api/search/image`）、分镜台词检索（`/api/search/dialogue*`）或全貌统计（`/api/library/facets`）立即响应 HTTP 403 阻断；
    - 尝试访问其他作品的元数据、画页或封面立即响应 HTTP 403；单本详情响应（`GET /api/library/{source}/{source_id}`）跳过 `find_comic_mirrors` 并强制置 `detail.mirrors = []`，避免泄露馆内同书名其他作品；
    - 严格只读沙箱：所有写操作（含针对该单本自身的 `PUT /progress` 阅读进度与 `PATCH /favorite` 喜欢标记）均由服务端统一拦截（HTTP 403 只读模式），且标记为 `hidden_from_guest=True` 的隐藏作品拒绝签发与读取（前端翻页进度仅保留于浏览器本地存储，不上报服务端或入队离线同步）；
    - 客户端 WebMCP 上下文全部静默关停，顶栏 `fetchProviders` 静默阻断，杜绝外部 Agent 探测与控制台 403 噪音；
  - **防抓取与票据级令牌桶频控（Per-Ticket Rate Limiting Guard）**：
    - 在全局纯 ASGI 中间件 `AuthAndSecurityMiddleware` 中，针对画页二进制端点（`/file`、`/thumbnail`）实施 180 页/分钟频控；
    - 针对 `direct:` 用户采用票据主键 `rate_key = f"direct_pass:{dp_id}"` 独立限流桶（不受多出口 IP 轮换绕过），杜绝临时直达链接被公开分享到外部社区后恶意爬虫分布式刷取全本画页导致宿主机带宽与磁盘 I/O 耗尽；所有单本直达媒体与封面响应统一附加 `X-Paper-Room-Direct: 1` 与 `Cache-Control: private`，阻止 PWA Workbox 将临时直达封面写入持久化缓存。

### 4.9 官方发现与排行榜模块化架构（Discovery Multi-Source Architecture）

- **多图源分级端点**：`GET /api/discovery/ranking` 端点接收 `source` 与 `timeframe`（`day` / `week` / `month`）；
  - 遵循开闭原则（OCP）：采用统一常量 `SUPPORTED_DISCOVERY_SOURCES = ("jm", "picacg")` 与正则守卫 `DISCOVERY_SOURCE_PATTERN`，便于未来挂载更多外部源；
- **物理隔离存储布局与原子迁移**：
  - 榜单数据按图源与时段分源落盘：`backend/data/discovery/{source}_{timeframe}.json`；
  - **原子迁移与旧缓存自愈**：读取时若分源文件不存在，自动读取遗留单源缓存（`discovery/{timeframe}.json`）并原子落盘为 `jm_{timeframe}.json`，随后安全销毁旧文件；
  - **规范化外链域名自动修复**：加载旧版哔咔发现缓存时，自动将历史移动端外链（`picacomic.com/comic/`）智能替换为标准 Web 阅读器域名（`picawang.com/comic/{source_id}`）；
- **PicAcg 榜单适配**：
  - 适配器调用哔咔 App 原生排行榜 REST 接口（`/comics/leaderboard`）；
  - 携带必要分类过滤参数 `ct=VC`（浏览量榜）以通过哔咔移动端 API 的严格校验；
  - 时段映射契约：`day` 映射为 `H24`（24小时榜）、`week` 映射为 `D7`（7天热门）、`month` 映射为 `D30`（30天热门）；
  - 封面缩略图前缀智能规整（自动嗅探 `static/` 相对路径防 404 挂图）。
- **JMComic 榜单适配与登录态注入**：
  - 调用移动端 REST 接口 `/categories/filter`（`day_ranking`、`week_ranking`、`month_ranking`）；
  - **登录态优先、Zero-Env 接管与双轨自愈**：通过 `_make_api_client()` 自动注入长效缓存的 `AVS` 令牌与 Web Cookies，获取无平台修剪的完整登录版榜单；支持无环境变量时自动接管容器卷已挂载的既有凭据（Zero-Env）；遇认证过期触发非破坏性自愈重登（不提前物理删除缓存，重登成功原子覆写）；若重登失败或未配密码，透明降级为匿名 API 客户端双轨容灾；
  - **端点容灾屏障、作用域安全与缓存防冲刷**：`provider = get_provider(source)` 提升至端点入口外层，根除缓存命中时的 `UnboundLocalError`；若主榜单与回退榜单均返回空或上游崩溃，端点统一抛出 HTTP 502 语义化屏障，杜绝空对象导致 500 级联崩溃；当拉取结果为空且存在有效本地缓存时，自动回退复用旧快照且不冲刷磁盘；
  - **互斥锁重入安全与防惊群精简**：`JMProvider` 采用 `threading.RLock()` 严防冷启动嵌套死锁；结合内存级时间戳 `_last_login_attempt_ts` 实现登录成功与失败统一 15 秒冷却屏障，全面裁撤脱离生产的 `_clear_session_cache` 死代码并剔除双检锁内的二次读盘 I/O；
  - **域名嗅探瘦身与超时预算**：榜单热路径直接复用已缓存或基准域名，剥离阻塞式发布页探测；前端 `discoveryRanking` 配备 60 秒宽松超时预算（`timeoutMs: 60000`）；
  - **历史旧缓存自动自愈**：加载存量缺失 `cover_url` 的磁盘快照时，通过 Provider 的 `format_cover_url()` 统一补全官方封面地址；
  - **直接封面兜底**：端点找不到条目封面记录时，通过 Provider 的 `format_cover_url()` 秒级合成直达地址，消除 404 挂图。
- **方案 A 榜单封面纯内存代理（Scheme A In-Memory Cover Proxying）**：
  - 端点：`GET /api/discovery/cover`（受 `require_curator` 权限保护）；
  - **零磁盘冗余机制（Zero Disk Waste）**：发现页属于高频流转榜单，严禁将未收录的临时条目图片下载落盘。后端采用线程安全的内存 `OrderedDict` 真实 LRU 缓存（上限 100 份、TTL 3600 秒），并配备轻量级在途 Singleflight 并发请求合并，当榜单轮换或自然淘汰时，相关内存随之释放，磁盘保持绝对纯净；
  - **多 CDN 自动容灾与 SSRF 深度防御**：
    - 哔咔：通过 `_get_image` 委托 `providers/base.py` 的 `safe_get_with_redirects` 逐跳校验协议/端口/凭据与白名单主机并在跨源跳转时剥离敏感头，在候选 CDN 节点（`PICA_STORAGE_FALLBACKS`）中依次重试；
    - 禁漫：通过 `download_cover_by_url` 实施严格前置校验（路径限定 `/media/albums/` 与 `/media/photos/`，Host 仅认静态官方 CDN/站点后缀白名单而不盲信 `/setting` 动态注入，禁用重定向跟随 `allow_redirects=False` 防 302 跨域绕过），并在候选 CDN 集群中动态轮换，支持 `_3x4.jpg` 到 `.jpg` 兜底及全量二进制魔数防伪；画页下载（`_do_download`）与域名探测（`resolve_html_domain`，含发布页与候选站）统一经 `providers/base.py` 的 `safe_get_with_redirects` 逐跳校验协议/端口/凭据/公网主机（`_is_safe_remote_domain` 强验 `ip.is_global`，封禁含 CGNAT `100.64.0.0/10` 在内的非公网 IP）并在跨源跳转时剥离敏感头，网页登录（`_login_web`）禁用重定向；收录解析若遇 API 节点返回 0 页自动降级 HTML，双端皆空则拒绝落盘，且异常出口统一经 `_mask_sensitive` 脱敏并以 `from None` 截断原始 `__cause__` 防代理凭据泄漏。

### 4.10 服务端 MCP 架构与传输流控规范（MCP Server & Transport Protocols）

- **三模服务端通信架构**：
  - **SSE 传输（`GET /api/mcp/sse`、`GET /mcp/sse`）**：面向局域网 NAS / 远程 Agent（如 Claude Desktop / Cursor），采用标准 Server-Sent Events 流式握手；
    - **握手 URL 不带凭据**：下发的 `message_endpoint_url` 只含 `session_id`（每连接新发的 128bit 随机值），续话端点凭它认会话、不再验凭据；握手与 `/api/mcp/rpc` 由纯异步 `_require_mcp_auth_async`（热点路径走零 SQLite 缓存，未命中卸载出事件循环）**仅验显式请求头**（`Authorization: Bearer` / `X-Auth-Token`）中的馆长口令或 MCP 子凭据，拒绝浏览器会话 Cookie、查询串凭据与机器密钥，失败统一计入 `normalize_rate_limit_ip` 口令防爆破锁（成功不清零，触达阈值立即返回 HTTP 429 + `Retry-After: 300`；已建立的浏览器 `cs_curator_*` Cookie 会话与访客设备会话因在常规 API 上先经 `_try_resolve_established_session` 放行，不会被同出口 MCP 误配连带锁死）；
    - **并发会话熔断（Connection Throttling）**：内存会话队列设硬上限 `_MAX_MCP_SESSIONS = 50`（单会话队列上限 `_MAX_MCP_QUEUE_SIZE = 32`），超限响应 HTTP 429 Too Many Requests，防止长连接与未消费消息堆积；
  - **消息上行传输（`POST /api/mcp/messages`、`POST /mcp/messages`）**：接收与 SSE 会话绑定的 JSON-RPC 2.0 请求（与直接 RPC 共用 `_read_bounded_mcp_json`：非 `search_by_image` 请求体上限 `256 KiB`，识图请求体流式上限约 `20 MiB`，超限直接返回 HTTP 413）；
  - **无状态直接 RPC（`POST /api/mcp/rpc`、`POST /mcp`）**：面向飞书 Bot Webhook、微服务或单次调用的无状态端点；对 JSON-RPC 通知与纯通知批次返回空响应体 `204 No Content`（`Response(status_code=204)`，避免序列化 `null` 触发 `h11` 协议错误）；工具异常对非 `ValueError` 的内部错误统一脱敏，识图工具与 REST 端点共享全局 2 路并发闸门；
  - **本地 Stdio 管道（`backend/app/mcp_server.py`）**：面向本地 IDE / 命令行 Agent，零网络端口暴露，跨进程管道直连。
- **解耦注册表分发设计（Registry Dispatch Pattern）**：
  - 协议路由与具体工具/资源实现解耦：工具执行由 `TOOL_HANDLERS` 字典映射，资源读取由 `RESOURCE_HANDLERS` 字典映射，杜绝庞大单体 `if/elif` 堆砌；
  - 支持完整的 JSON-RPC 2.0 批量请求数组（Batch Requests）及针对非法入参的标准化错误格式（`-32600 Invalid Request`）：单批请求数量设硬上限 `_MAX_MCP_BATCH_SIZE = 20`（空数组或超过 20 条直接返回 `-32600`），批内并发受 `asyncio.Semaphore(4)`（`_MAX_MCP_BATCH_CONCURRENCY = 4`）约束；
  - **统一频控守卫**：`tools/call`、`resources/read` 与 `prompts/get`（SSE、HTTP RPC 与 Stdio 全传输路径）共享 `check_guest_rate_limit("mcp")` 频控（提示词入参同步裁剪至 `200` 字上限，台词工具复用 `_KEYWORD_SLOTS` / `_SEMANTIC_SLOTS` 并发闸门），超限时 `resources/read` 与 `prompts/get` 返回 JSON-RPC `-32000` 错误。

### 4.11 多章节自动追更巡检不变量（ADR 0029）

- **自动追更准入边界**：仅当藏书满足 `len(chapters) > 1`（多章节作品）且 `source != 'local'`（排除本地自建源）且 `custom_pages == false`（未受重新装订保护）时，才向远端探测；不满足的到期项跳过探测，但照样写入 `last_auto_checked_at`，防止永远占住每轮名额。
- **单线程串行巡检与关停顺序**：受 `COMIC_SHELF_ENABLE_AUTO_UPDATE` 控制（默认开启）；FastAPI `lifespan` 启动单一后台线程 `auto_update_worker`，开机宽限 30 秒后每 2 天（默认 172800 秒，支持 `COMIC_SHELF_AUTO_UPDATE_INTERVAL_SECONDS` 自定义）唤醒扫描一次；到期项（`now - last_auto_checked_at >= 实际周期 * 86400`，默认 15 天，0 为关闭）串行处理，每本之间休眠 3 秒，单轮最多 10 本。增量探测复用 `provider.fetch(..., existing=existing)`，章节未变时不抓画页（JM 只发一个详情请求）。关停时先置位 `stop_event`，再 join 线程，最后才释放书库写锁。
- **60 天休眠退避与静默自愈（Dormancy Backoff）**：仅对系统默认 15 天生效。若作品距最后更新/发布时间（兜底入库时间）已超 60 天，巡检间隔自动平滑退避拉长至 60 天（无谓网络请求骤降 75%）；一旦发现新章节，更新日期自动刷新并立即自愈恢复为 15 天基准周期；若馆长显式自定义了周期（如 7 天或 30 天），馆长意志绝对优先，不触发退避。
- **完结自动识别与 120 天硬关停（Completion Retirement & Dormancy Cutoff）**：仅对系统默认 15 天生效。调度网关（`get_comics_due_for_auto_update`）作为单一判定与关停出口，发现匹配完结特征或停更满 120 天（4 个月）的作品，经由 `ComicStore.retire_auto_update` 在 `_lock_for` 作品锁内原子将其追更周期置零（`auto_update_interval_days = 0`）写盘、逐出 `_meta_cache` / `_fetched_cache` 并同步 SQLite 索引，彻底避免裸写竞态、内存脏读与无谓后台网络开销；存储写入网关（`save_fetched`）作为元数据唯一落盘点，在初次导入或追加新话时单点捍卫完结置零；若馆长显式自定义了周期（如 7 天或 30 天），馆长意志绝对优先，不自动关停亦不退避。
- **全图源非空与无人值守防萎缩不变量（2026-12-06 修订）**：JM / PicAcg / CopyManga 抓取层及 `save_fetched` 严禁将 `0 页` 章节或空书落盘；JM 多章节不再用不稳定的 `album.total_photos` / `detail.page_count` 作废既有章节触发全话重抓，直接复用 `remote.json` 中已有的非空章节并只补抓新增话与残缺（`0 页`）话；PicAcg 增量复用旧章节必须保留既有物理文件名（`cached_p.file`）并按有效页计数。后台无人值守 `auto_update` / `save_auto_update` 强制执行零萎缩硬闸——禁止总页数减少、禁止话数减少、禁止既有非空章节退化为 `0 页`，触线立即中止落盘并保留本地旧档；开机 `sync_library_index` 扫描并告警历史残缺远端本（不主动请求远端）。
- **馆长资料不被覆盖与日期偏序自愈**：只有探测到新章节或新增页才写盘，且只把 `chapters`、`pages`、`page_count` 合并进现有 meta，同时应用**日期时序偏序不变式**（`published_at` 单调不后移 `min()` 且治愈历史哨兵 `"0"`，`updated_at` 单调不前移 `max()`，且始终满足 `published_at <= updated_at`），标题、标签、简介等馆长自定编辑保持原样。合并基底必须是写盘时在作品锁内重读的最新 meta（`ComicStore.save_auto_update`），不能用抓取前的快照：抓取要几秒，期间馆长的编辑不能被旧快照盖掉，期间被删的作品也不能被写回来。无新内容只记录 `last_auto_checked_at`。收录与手动刷新同样写入巡检时间，新收录的作品不会立即到期。
- **阅读状态与缓存自愈**：追更到新章节后，若作品原处于「已读」状态，必须自愈回退为「在读」重新浮现于书架案头；若原处于「全本缓存」状态，自动投递新章节画页离线预缓存任务，否则仅追加元数据。
- **案头未读更新置顶与新话印章（Recent Updates Priority）**：凡此前翻阅过但后来追加了新画页的作品（`ci.page_count > urp.total_pages` 且 `urp.total_pages > 0`），在书架默认 `recent` 排序中赋予 Tier 0 最高置顶优先级，排在案头最前方并按最新更新时间倒序；封面卡片悬挂朱砂印章 `新话 · last_page P / page_count P` 强化视觉感知；读者翻阅新话后，阅读记录自动对齐总页数，无感自愈归位。

### 4.12 WebMCP 批量收录契约与串行防风控规范（ADR 0029）

- **保持 UI 纯粹性**：书架 Web 界面不堆砌复杂的多选复选框，维持阅览室极简心流；批量收录仅作为 `useShelfWebMCP` 的 `shelf_batch_import_comics` 工具面向 AI 智能体开放。
- **单本隔离容错与结构化交付**：支持传入车号数组或多行纯文本输入（自动正则提取有效车号）；逐本串行收录并保持 5 秒安全间隔，执行单例互斥锁快速失败（Fail-Fast）拦截并发，单次最多 50 本；单本遇到 404 或网络波动时隔离捕获并记录至 `failed` 清单，绝不中断其余条目的收录；已存在条目命中本地缓存秒级跳过，不改动其红心与标签；红心或标签没有生效时如实写入该条 `warnings`，汇总 `message` 标明有警告的本数；最终向 Agent 交付 `{ total, succeeded, skipped, failed, results }` 结构化报告。

### 4.13 上架与更新日期时序偏序不变式（ADR 0025 / PITFALLS #151）

- **双轨尽力式探测与首话辅助校准（Best-Effort Dual-Track Retrieval & Episode Calibrated Fallback）**：
  - 禁漫官方 App REST API 仅序列化单个 `addtime` 时间戳，在作品修整后直接覆写为更新日期，导致 `published_at`（上架日期）向后漂移失真；
  - 核心抓取以移动端 REST API 为核心（`_fetch_via_api`）快速解析目录，同时向网页端发起 5 秒超时的尽力式轻量探测（`_try_extract_html_dates`，单源复用静态纯函数 `_extract_html_dates` 预编译正则）；域名解析（`resolve_html_domain`）移除失效短链重定向（`jm365.work`），改由官方长期静态发布页（`jmcomictt.site`）动态提取国际通用网域，并受内容指纹校验（`_is_valid_jm_html_response`）保护以拦截 Nginx 假域名；鉴权层实行移动端 API 与真实网页表单（`_login_web`）双轨登录，注入正牌 Web Session Cookies 穿透受限详情页；遇登录受限且配置账号时自动触发一次会话自愈重试；若网页端因强风控确实无法读取 HTML 双日期，API 模式自动回溯已拉取的首话（Chapter 1）`addtime` 作为首发时间参考（`min(album_addtime, chapter1_addtime)`），攻克受限作品首发日期漂移痛点。
- **时序偏序不变式（Partial Ordering Invariant）**：
  - `published_at` 单调不后移：`pub_date = min(existing, pub_date)`（过滤历史 `"0"` 哨兵值），首发时间永不因源站修整而前推到未来；
  - `updated_at` 单调不前移：`update_date = max(existing, update_date, latest_ep_date)`（过滤历史 `"0"` 哨兵值），更新时间永不发生时序倒退；
  - 偏序强约束：全库任何阶段、任何时刻必须满足 `published_at <= updated_at`。
- **惰性自愈与双层防线（Lazy Healing & Defense-in-Depth）**：
  - 不维护额外的脱机修复脚本；在馆长点击详情页「刷新资料」或后台定时追更发现新章节时，由 Provider 组装层（`_assemble_fetched_comic`）与 Storage 存储层（`save_auto_update`）双层独立捍卫不变式，实现存量异常无感自愈；
  - 前端详情页「刷新资料」按钮通过 Composable 维护 `refreshing` 状态，具备 Loading 转圈与后台缓存互斥禁用，并细粒度感知日期变动（「已同步最新日期与版本」）。

### 4.14 跨源作品查重与规范化标题影子索引（ADR 0031）

- **规范化标题（Normalized Title）与清洗边界**：
  - `backend/app/formatting.py:normalize_title(title)` 纯函数：
    1. 递归剥离最多 3 层成对括号标签：`[...]`、`(...)`、`【...】`、`（...）`、`{...}`、`［...］`、`〔...〕`、`〖...〗`、`〘...〙` 等汉化组、社团、展会、发售载体标记；
    2. 繁简归一化：通过 `to_simplified()` 统一转为简体中文；
    3. 标点与空白清洗：折叠连续全半角空格与特殊分隔标点，小写归一化；
    4. 严格保留卷册标识：主干中的卷号、册号、分部（如 `01`、`Vol.2`、`前篇`、`下`）作为核心标题保留，确保分卷作品误报率为 0；
    5. 纯标签兜底保护：若剥离后主体文字为空（如 `[C100][DL版]`），自动回退使用原始标题（仅做繁简与空白折叠），杜绝空值碰撞。
- **影子索引 B-Tree 加速（idx_comics_index_norm_title）**：
  - 在 SQLite `comics_index` 表建立 `normalized_title TEXT NOT NULL DEFAULT ''` 字段及 B-Tree 索引（`idx_comics_index_norm_title`）；
  - 1w ~ 5w 藏书体量下单次查询索引树深度 $\le 3$，单条比对耗时 **< 0.1ms**，零 I/O 阻塞；
  - `init_db()` 自动增量迁移与存量回填；`upsert_comic_index` 在任何元数据写入时自动调用 `normalize_title` 确保持久化同步。
- **极简方案 3 提交时弱拦截与动态镜像关联**：
  - 零实体冗余表：各图源版本作为物理独立的 `(source, source_id)` 实体共存，保留各自的画质、章节与 `remote.json` 摄取血缘；
  - 零多余抽象接口：不设立独立的探测端点与后台输入轮询；复用 `POST /api/library/import`（响应携带 `cross_matches`），输入框平时静默无感；点击收录时若命中本地缓存（`from_cache=True`）原地弱拦截并直达已有详情页，新书收录若命中异源则弹出琥珀色提示并在详情页顶部呈现异源镜像水墨胶囊条；
- **隐私隔离与越权防御**：
  - `find_comic_mirrors(..., is_curator=...)` 严格区分权限上下文：非馆长时强制注入 `AND hidden_from_guest = 0`，绝对阻断访客通过异源同名作品刺探隐藏藏书。

## 5. 后端文件地图

| 文件                                 | 职责                                                                                                                                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/app/main.py`                | FastAPI 应用入口、纯 ASGI 安全鉴权中间件、`GZipMiddleware(compresslevel=4)`、应用生命周期（含 `shutdown_providers` / `close_all_db_connections`）、SPA 静态文件回落挂载与向前兼容门面 |
| `backend/app/routers/`               | 模块化路由包（`auth.py`, `library.py`, `media.py`, `chapters.py`, `local_comic.py`, `search.py`, `system.py`, `common.py`）                                                           |
| `backend/app/storage/`               | 模块化存储包（Domain Mixin + Facade 模式：`base.py`, `media.py`, `chapters.py`, `local.py`, `prefetch.py`, `utils.py`）                                                               |
| `backend/app/auth.py`                | 鉴权校验、代理 IP/Host 解析、Cookie 会话管理、Cookie CSRF 校验（`check_cookie_csrf`）与 `Sec-Fetch-Site`/Referer 防盗链校验                                                           |
| `backend/app/db/`                    | 模块化数据库子包（`connection.py`, `schema.py`, `passes.py`, `user_state.py`, `index.py`, `dialogues.py`，由 `__init__.py` 汇聚导出维持 100% 兼容，详见 ADR 0032）                    |
| `backend/app/diagnostics.py`         | 入库全链路耗时诊断日志工具，密码/代理凭据自动脱敏与 5MB 滚动轮转（落盘至 `backend/data/import_diagnostic.log`）                                                                       |
| `backend/app/gate.py`                | 运行时下载并发控制闸门（支持环境变量锁定与设置持久化）                                                                                                                                |
| `backend/app/jobs.py`                | 后台异步缓存任务执行器与进度追踪                                                                                                                                                      |
| `backend/app/models.py`              | 通用模型：`ComicMeta`（含 `Chapter`/`chapters`）/ `PageRecord.chapter` / `RemotePage` / `FetchedComic`                                                                                |
| `backend/app/providers/base.py`      | Provider 接口、凭据会话的安全落盘、三家图源共用的图片魔数校验 `is_valid_image`                                                                                                        |
| `backend/app/providers/jm.py`        | JM HTML 元数据、上传者解析、车号规范化（支持 3~10 位数字）、**多章节 episode 逐话拉取**、图片下载 + 解密                                                                              |
| `backend/app/providers/local.py`     | 本地自建、外部白名单目录扫描、视频拆帧与多章节追加、重新装订；`normalize_id` / `generate_id` / `display_id`（ADR 0027）                                                               |
| `backend/app/providers/picacg.py`    | 哔咔 App REST 接口签名（HMAC-SHA256）、车号宽容清洗、多章节分卷映射与 3-CDN 容灾下载                                                                                                  |
| `backend/app/providers/copymanga.py` | 拷贝漫画适配：Chrome TLS 指纹、双阶动态密钥 AES-128-CBC 目录与画页解密、多分组归整与持久化并发抓取池                                                                                  |
| `backend/app/providers/registry.py`  | `{"jm": JMProvider(), "local": LocalProvider(), "picacg": PicacgProvider(), "copymanga": CopyMangaProvider()}` 注册表与 `shutdown_providers()` 统一关停出口                           |
| `backend/app/routers/mcp.py`         | 模型上下文协议（MCP）服务端路由（SSE流式、消息派发、直接RPC、9大工具、3大资源、2大Prompts）                                                                                           |
| `backend/app/mcp_server.py`          | MCP 原生 Stdio 命令行模式运行入口（标准管道集成）                                                                                                                                     |
| `backend/app/imsearch.py`            | 局部特征识图客户端（ORB 特征匹配、健康探测、路径解析）                                                                                                                                |
| `backend/app/ocr/`                   | OCR 文件扫描、保守语料分类、本机索引同步 CLI（`python -m app.ocr.sync`）；不在导入时初始化推理环境                                                                                    |
| `backend/app/config.py`              | 数据目录、访问密钥、防盗链开关、封面尺寸、识图服务地址配置                                                                                                                            |

- `GET /api/mcp/sse` / `GET /mcp/sse`（MCP SSE 握手与实时下行事件流，仅认显式请求头中的馆长口令或独立 `COMIC_SHELF_MCP_TOKEN`，拒绝 Cookie、查询串与机器密钥）
- `POST /api/mcp/messages` / `POST /mcp/messages`（向指定 MCP SSE 会话投递 JSON-RPC 2.0 请求）
- `POST /api/mcp/rpc` / `POST /mcp`（无状态直连 MCP JSON-RPC 2.0 执行端点）
- `POST /api/auth/direct-pass` `{source, source_id, page_index, ttl_seconds}`（签发单本沙箱临时直达阅读票据）
- `GET /api/auth/status`（查询是否开启鉴权及当前登录态）
- `POST /api/auth/login`（验证馆长口令、通行证或单本直达票据并写入 Cookie）
- `POST /api/auth/claim` `{token, username, pin}`（读者首次认领通行证并自设 PIN 码，建立设备会话）
- `POST /api/auth/logout`（清除当前设备登录凭据并注销设备席位）
- `GET /api/settings/download-concurrency` / `PUT /api/settings/download-concurrency`（获取与修改下载并发数）
- `GET /api/settings/guest-privacy` / `PUT /api/settings/guest-privacy`（获取与修改新藏书访客默认隐藏设置）
- `GET /api/events/stream`（单向系统事件流 SSE，广播构建版本、书库变动与任务进度）
- `GET /api/discovery/ranking`（发现页与排行榜数据：周榜/月榜/日榜，支持 `source` 与 `timeframe` 筛选）
- `GET /api/library`（基于 SQLite `comics_index` 影子索引的毫秒级受控分页与多维筛选，参数支持 `page`, `page_size`, `status`, `favorite`, `source`, `q`, `scope`（支持 `all`, `title_id`, `id`, `author`, `tag`，默认 `all` 并按四级相关度分层重排）, `tag`, `tags`, `sort`（默认 `recent` 独幅案头手边书置顶与入库时序排布，响应透出 `read_updated_at`）, `ids`, `offset`；动态 JOIN 各用户独立阅读进度与喜欢）
- `POST /api/library/import` `{id, source, prefetch_covers, prefetch_all, refresh}`（`refresh=true` 走增量，章节未变则复用旧 remote；已重新装订画卷禁止 refresh 覆盖；响应返回 `from_cache` 与 `cross_matches` 支持提交时弱拦截与跨源导流）
- `POST /api/library/local/create`（自建工坊创建本地图集/多章节元数据骨架；未填 `id` 时分配时钟 `source_id`；作为 Paper Studio 外部创作平台 Machine API 规范契约长期保留）
- `POST /api/library/local/create-from-staged-pdf`（从隔离区暂存 PDF 页面原子收录为本地多章节漫画，带章节草案与页码重排）
- `POST /api/library/local/import-path`（扫描服务器本地目录或单个/多卷 PDF 文件秒级收录；未填 `id` 时用路径名作 `source_id`，见 ADR 0027）
- `POST /api/library/local/inspect-pdf`（接收上传 PDF 并在隔离工作区预解包分析，返回双轨探测章节草案与 staging_token）
- `DELETE /api/library/local/staged-pdf/{staging_token}`（物理释放暂存解包隔离区）
- `POST /api/library/{source}/{id}/upload-pages`（支持全源，向指定漫画分批上传图片或 PDF 增量追加画页或创建新章节，兼容 `/local/{id}/upload-pages`）
- `POST /api/library/{source}/{id}/append`（支持全源，从服务器路径增量追加图片或多卷 PDF 页面/新章节，支持平铺复合模式自动切分，支持 `server_path` / `path` 别名兼容，兼容 `/local/{id}/append`）
- `POST /api/library/{source}/{id}/replace-pages`（支持全源，网页端批量上传高清画页或 PDF 重新装订全本或单话，支持平铺复合模式自动切分，原子替换并加盖重新装订保护）
- `POST /api/library/{source}/{id}/replace-path`（支持全源，指定服务器本地图片、目录、多卷/单卷 PDF 或多章节子目录秒级重新装订全本或单话，支持 `server_path` / `path` 别名兼容）
- `PATCH /api/library/{source}/{id}/metadata`（更新标题/作者/标签/叙述/自定义封面页码 `cover_indices`）
- `PATCH /api/library/{source}/{id}/chapters/{chapterId}`（修改单章节名称）
- `DELETE /api/library/{source}/{id}/chapters/{chapterId}`（物理删除单个章节并重排全书全局页码）
- `GET /api/library/{source}/{id}`（详情含 `chapters` 与 `mirrors` 异源镜像清单，受访客隐私保护）
- `GET /api/library/{source}/{id}/pages/{n}/file`（`n` 为全局页号，带防盗链校验，支持 `.{ext}` 静态扩展名别名；中间件按末段首个 `.` 之前判定端点，任意后缀均受防盗链与访客限速约束，见 PITFALLS #186）
- `GET /api/library/{source}/{id}/pages/{n}/thumbnail`（同上，支持 `.{ext}` 别名）
- `GET /api/library/{source}/{id}/covers/{n}/file`（封面取 `cover_indices` 或前 N 页，带防盗链校验，支持 `Accept: image/webp` 内容协商、360 规格 `?w=360` 与 `.{ext}` 别名，带 `Vary: Accept`；资源缺失响应 404，由 `_serve_negotiated_image` 统一服务）
- `GET /api/library/{source}/{id}/chapters/{chapterId}/cover`（章节封面端点，带防盗链校验，支持 WebP 内容协商与 360 规格，支持 `.{ext}` 别名；资源缺失响应 404）
- `GET /api/search/image/status`（以图搜图 Sidecar 服务健康探测，仅暴露 `{"available": bool}`，内置 3s TTL 缓存，不泄露内网地址）
- `POST /api/search/image`（以图搜图，单图上限 15MB，全格式头部校验 `≤ 8192px / 16MP` 防解压炸弹、透明 AVIF 纯白纸底合成转码、全局 ≤2 并发闸门 + 按 IP 令牌桶限频、离线 503 快速失败与句柄闭环；过滤访客不可见藏书）
- `GET /api/search/dialogue?q=`（台词关键词检索，按页聚合，`rank_score` 为调用者可见候选内的归一相关度；`q` ≤200 字，不足 2 字不检索）
- `GET /api/search/dialogue-semantic?q=`（台词语义召回，独立 `similarity`，没走检索时带 `reason`，ADR 0028）
- `GET /api/search/dialogue-context`（按页区间取原始台词物料，仅馆长与机器密钥；机器密钥看不到隐藏本；页跨度 ≤200、行预算 ≤400，撞顶回报 `truncated`）
- `POST /api/search/dialogue-vectors/rebuild`（全库重新编码台词向量，仅馆长）
- `GET /api/search/dialogue-vectors/status`（全库编码完成状态、待建／失败／模型不匹配册数和历史未核验页数，仅馆长；不向访客或机器凭据开放）
- `GET /api/curator/passes`（馆长获取访客名册列表）
- `POST /api/curator/passes` `{username, expires_days, custom_token}`（馆长登记印发专属通行证）
- `PATCH /api/curator/passes/{id}` `{username, is_active, extend_days, reset_token}`（通行证续期、密钥换新、启停）
- `DELETE /api/curator/passes/{id}`（注销指定通行证）
- `DELETE /api/curator/passes/{id}/devices/{device_id}`（馆长精准注销踢除指定访客设备会话）
- `GET /api/library/{source}/{id}/progress`（获取当前用户阅读进度）
- `PUT /api/library/{source}/{id}/progress` `{last_page}`（保存当前用户阅读进度，防抖上报）
- `PATCH /api/library/{source}/{id}/favorite` `{favorite: bool}`（独立用户收藏切换）
- `GET /api/providers`
- `POST /api/library/{source}/{id}/cache`
- `GET /api/library/{source}/{id}/cache/job`（查询当前全本或单话正在运行的后台缓存任务状态）
- `GET /api/library/{source}/{id}/chapters/{chapterId}/cache`（查询单章节离线缓存进度，受 `_require_meta` 隐私保护）
- `POST /api/library/{source}/{id}/chapters/{chapterId}/cache`（触发单章节后台异步离线下载任务）
- `DELETE /api/library/{source}/{id}`

页面 / 封面响应统一经 `_build_media_response` 复用单次 `stat_result` 直建 `FileResponse(stat_result=st)`（`chunk_size = 512 KiB`）并按需惰性计算 `ETag`（仅收到 `If-None-Match` / `If-Modified-Since` 时计算并返回 RFC 9110 `304 Not Modified`）。免密模式下带 `Cache-Control: public, max-age=2592000, immutable`（WebP/JPEG 协商响应为 `31536000` + `Vary: Accept`）；开启鉴权或单本直达的非隐藏作品收紧为 `private, max-age=2592000, immutable`（单本直达同时附加 `X-Paper-Room-Direct: 1`）；对访客隐藏作品统一返回 `private, no-store` + `X-Paper-Room-Hidden: 1`（WebP/JPEG 协商响应另附 `Vary: Accept`，200 与 304 响应保持一致，防止浏览器磁盘缓存与 Workbox 跨身份残留），配合 `_meta_cache` 内存二级缓存与 Fast-Path 直通，实现多章节和二次浏览秒开。

## 6. 以图搜图（imsearch）架构与工作流

- **定位与算法**：基于 OpenCV ORB 局部特征点 + Faiss 倒排索引（`lolishinshi/imsearch`），针对二次元局部截图、表情包、台词框具备极强抗裁剪匹配能力。
- **开源许可证隔离（Sidecar 模式）**：`imsearch` 为 GPL-3.0 许可证，纸间核心为 AGPL-3.0-or-later 许可证（见 ADR 0034）。纸间采用 Docker Sidecar（`:8765` 端口）独立运行 + HTTP API 转发 `backend/app/imsearch.py`，源码零依赖、零编译链接。
- **存储结构**：数据持久化于 `backend/data/imsearch/`：
  - `imsearch.db`：SQLite 数据库，记录图片文件映射、特征向量统计与哈希；
  - `centroids.bin`：512 个 K-Means 视觉词典聚类中心；
  - `invlists.bin`：倒排索引文件，支撑毫秒级向量相似度匹配。
- **索引触发与增量构建机制**：
  - **收录新漫画时**：不实时同步重构索引（避免频繁触发 CPU 密集的特征提取与聚类重训）；
  - **日常增量追加（默认行为，秒级完成）**：运行 `vpr reindex:image`（执行 `scripts/reindex.sh`）。脚本检测到已存在 `centroids.bin` 时，**仅执行 `add`（提取新图特征）+ `build`（追加未索引特征至倒排索引）**，旧特征与聚类模型 100% 保留，零重复计算；
  - **全量重置重训**：仅在显式传入 `--full` 参数（`bash scripts/reindex.sh --full`）或首次初始化时，重新运行 K-Means 训练聚类中心并重构全量倒排索引。

## 7. 存储架构与规模演进分析（千万级性能评估）

### 7.1 当前存储机制（本地优先 + 零依赖）

- **核心书库**：采用 **文件系统分片 + 原子 JSON（`album.json` / `remote.json`）+ 内存二级缓存（`_meta_cache`）**，保持本地优先与自包含，脱离数据库亦可独立迁移与阅读。
- **状态与通行证**：采用 **轻量 SQLite WAL（`comic_shelf.db`）**，通过 `_ConnectionPool` 线程本地长连接池复连（`PRAGMA cache_size = -16000` 16 MiB 页缓存、`mmap_size = 256 MiB`、`temp_store = MEMORY`，同线程嵌套自动隔离短连接 `fresh=True`，异常/损坏连接在 `finally` 中安全剔除防毒化池槽位，支持 `close_all_db_connections()` 跨线程失效关闭），管理动态访客通行证（`guest_passes`）、按用户红心收藏（`user_favorites`）、跨端阅读进度（`user_reading_progress`）以及藏书元数据影子索引（`comics_index`、归一化 `comic_tags` `WITHOUT ROWID` 标签表、重建快照后强制刷新缓存的 `facets` 统计与 `comics_search_fts` Trigram FTS5 书架检索索引），体积小巧（~5MB），备份极速。代码组织遵循 ADR 0032 模块化解耦，由 `backend/app/db/` 子包按领域分别承载。
- **台词全文检索专库**：采用 **独立 SQLite WAL 专库（`comic_dialogues.db`）**（同享 `_ConnectionPool` 线程本地连接池与 PRAGMA 基线），管理 `comic_dialogues_fts`（Trigram FTS5 倒排索引）、伴生 B-Tree 索引表 `comic_dialogue_index`（加速按书删改/按页上下文切片/语料过滤，重建时将 `text_norm IS NULL` 折叠为 `kind = ''` 以便重启精准检出中断半成品行，避免全表扫 FTS 虚表）、语义向量表 `comic_dialogue_vectors`（含 `idx_cdv_dim` 维度覆盖索引免碰大 BLOB）与伴生同步元数据（`comic_ocr_sync_meta`）。与主库实现写事务与存储容量的双重物理隔离，彻底根治万级十万级下批量建索引导致的写锁冲突。由 `backend/app/db/dialogues.py` 独立收敛全部 OCR 清洗、FTS 检索与向量逻辑。
- **识图模块**：采用 **SQLite（`imsearch.db`）+ 二进制倒排索引（`invlists.bin`）**。

### 7.2 性能表现与规模分层评估

- **千本~万本级（1,000 ~ 10,000 本，3.5万 ~ 30万页实测基线）**：
  - **核心书库**：内存占用约 20~80MB，单本详情与图片读取直接走文件系统 O(1) 路径命中，延迟 <5ms；书架列表全内存秒级过滤。
  - **以图搜图**：特征库体积约数百 MB，检索延迟 10~50ms，单机极速运行。
  - **台词全文检索与上下文**（实测真机数据）：
    - **3.5万页（~14万对白气泡）**：FTS5 Trigram MATCH 检索延迟 ~189ms；2 字符短词 LIKE 扫描 ~163ms；单卷故事上下文切片（`get_story_context`，100 页 / 400 气泡）仅 ~47ms；向量常驻内存 ~195MB。
    - **30万页（~120万对白气泡，约 80万条有效向量）**：FTS5 倒排求交检索 200~500ms；2 字符全表短词扫描 ~1.1s（个人阅览室场景完全可用）；故事上下文切片 ~390ms；NumPy 512 维 float32 矩阵点乘仅 **~98ms**，Top-50 argpartition 仅 **~11ms**。
    - **台词向量内存边界**：小库按矩阵与键映射的 32 MiB 估算预算缓存；超预算时每块从 SQLite 读取 1024 条精确召回，不加载全库矩阵。关键词逐页、向量每批 64 条磁盘暂存后发布；大库仍有 CPU 与 I/O 成本，容量估算及分批命令见 `DEPLOYMENT.md` §5.1.3。
    - **未来演进备忘**：当规模进一步突破 50万~100万页时，可平滑引入 `sqlite-vec` 磁盘分页扩展压降内存，以及在向量表中增加 `fts_rowid` 替代二次回表；当前阶段坚持 Python 标准库与 NumPy 原生矩阵运算，避免引入 C 动态扩展编译依赖以保障跨平台（macOS/Alpine/Docker）零摩擦交付。
- **十万本级（100,000 本，数百万页，大型 NAS / 私人资料库）**：
  - **核心书库**：冷启动全量扫描耗时 ~~1-2 秒，内存占用约 300~~600MB；详情与阅读完全不受总书量影响（直接路径查找）。
  - **以图搜图**：SQLite 与倒排索引膨胀至数 GB，内存占用约 1~~2GB，单次检索约 50~~150ms。
  - **台词全文检索**：FTS5 数据库约 3~~5GB，倒排求交检索 20~~60ms；双库物理解耦保证海量 OCR 数据同步期间读者端翻页与喜欢写入零等待（零 `SQLITE_BUSY` 冲突）。
- **千万本级（10,000,000 本，数亿页，超大规模极端场景）**：
  - **文件系统瓶颈**：单一目录（如 `library/jm/`）下数千万个子文件夹会导致 ext4/ZFS 目录项遍历变慢，需引入哈希二级分桶（如 `library/jm/ab/cd/<id>/`）；
  - **元数据检索瓶颈**：全量 JSON 无法全驻留内存（需数以十 GB），必须引入 **嵌入式 B-Tree 索引（SQLite / DuckDB / RocksDB）**，书架列表改为 SQL 分页游标；
  - **以图搜图瓶颈**：单机 SQLite 与单机 Faiss 无法承载数亿特征点，需迁移至分布式向量数据库（如 Milvus / Qdrant）与分布式任务队列。
- **设计定位备忘**：纸间品牌定位为「本地优先的个人漫画收藏夹」（个人阅览室），避免为了千万级泛化爬虫场景过早引入重型数据库抽象，遵循当前极简无依赖的高效设计。

## 8. 后端静态检查与测试

- OCR 输入预算和原图核验集中在 `app/ocr/assets.py`；超过预算、原图变化或缺失时拒绝发布，历史无源状态单独统计。
  HTTP 搜索并发与限频在 `app/ocr/search_limits.py`，继承 `normalize_rate_limit_ip(get_client_ip(request))` 客户端 IP 解析与 IPv6 `/64` 归并；限流 429 同样必须经真实中间件返回 `no-store`。
- `embedding.py` 以完整模型状态绑定会话、维度和签名；每次编码固定该状态，建库每批及查询校验预期签名。
  初始化时观察到模型文件变化不发布状态。存量向量缺少源签名、模型签名或同步元数据时报告 `model_mismatch`，
  保留旧向量与关键词，普通本机同步补建后恢复；没有向量的待建漫画不会阻断已核验向量。
  状态统计和语义查询共用调用方的 SQLite 读快照；模型签名按该次状态复用，避免统计混入另一次模型版本。
- 默认镜像只增加后端源码，模型状态、签名及文件锁依赖标准库；可选推理包不进默认生产依赖，
  测试、文档、模型和书库数据不复制进镜像。镜像、容器可写层与数据卷的体积口径见 `DEPLOYMENT.md` §6。

- 工具链配置集中在仓库根 `pyproject.toml`：依赖（`uv.lock` 全量锁定）、ruff、ty。环境初始化 `vpr setup:py`。
- 改了 Python 先跑 `vpr check:py`：`ruff check`（lint）→ `ruff format --check`（行宽 120）→ `ty check`（类型，只卡 `backend/app/` 与 `backend/server.py`），三者都要 0 诊断。自动修复用 `uv run ruff check --fix && uv run ruff format`。
- 抑制必须点名规则并写明原因：`# noqa: <规则>` / `# ty: ignore[<规则>]`，禁止裸 `# type: ignore`。`BLE001` / `S110` / `S112`（吞异常）目前是暂缓而非豁免，新代码不要再添。
- **控制流扁平化约定**：优先使用前置早返回守卫（early return）、常量查表字典或 `match` 收敛 ≥3–4 个同构分支，避免出现 ≥4 层深嵌套；对 ≤3 个异构条件保持简单直接的 `if/elif`，不引入多余抽象。将 `==` 链改写为字典 `.get()` 查表时，若键来自未经 Pydantic 强校验的 JSON/MCP 入参，必须前置 `isinstance(..., str)` 守卫防 `list`/`dict` 触发 `TypeError: unhashable type`（见 `docs/PITFALLS.md` #190）。
- 导入根只有一个：后端代码与测试一律 `from app.xxx` / `from tests.xxx`（`scripts/` 下的工具用 `from scripts.xxx`），由 `scripts/test_py.sh` 统一设置 `PYTHONPATH`；测试文件里不要再写 `sys.path.insert`，也不要出现 `backend.app.xxx` 这第二个导入根（同一模块会被加载两次，进程内锁与缓存各持一份）。
- 再跑 `vpr test:py`（`scripts/test_py.sh`）：逐文件独立进程运行 `backend/tests/test_*.py` 全部套件，要求全绿。逐进程是有意为之——`app.config` 在 import 期读取环境变量与 dotenv，进程隔离保证用例互不污染。
- **测试不碰正在使用的书库**：脚本给每个测试文件一个一次性工作目录（跑完即删），其中 `data/` 注入为 `COMIC_SHELF_DATA`（从已建表的模板复制），`tmp/` 注入为 `TMPDIR`（测试里 `tempfile.mkdtemp()` 建的目录随之清掉，不在 `/tmp` 里累积）。所以后端测试只通过 `vpr test:py` 跑，不要直接 `python backend/tests/test_x.py`；新用例不得依赖数据目录里的存量内容，需要的本子自己用 `store.save_fetched()` 造（见 `docs/PITFALLS.md` #178）。
- 测试里重定向路径只用显式入口：`db.set_db_path()` / `db.set_dialogue_db_path()` / `db.set_data_dir()`；做故障注入时 patch 定义函数的子模块，不 patch `app.db` 上的转出名（#160）。
- `app.main` / `app.db` / `app.storage` 的 `__all__` 只保留确有外部使用者的名字，不为"以后可能有人用"预留转出；包内代码直接从子模块导入。
- 提交钩子（`vite.config.ts` 的 `staged`）会对暂存的 `.py` 跑 `ruff check --fix` 与 `ruff format`；`ty` 与测试不在钩子里，仍需手动跑。
- 只跑某一个套件：`vpr test:py <文件名关键词>`，如 `vpr test:py auth`。
- 中间件全链路（鉴权、`no-store`、401）由 `backend/tests/test_dialogue_http_stack.py` 这类用例用真 HTTP 请求锁住，改中间件或路由后必须一起过。
