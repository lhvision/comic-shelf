# ADR 0043 — 作品详情紧凑线缆编码与读热路径零扫盘契约

- **日期**：2026-12-08
- **状态**：Accepted
- **关联**：[领域术语](../../GLOSSARY.md)、[ADR 0005](./0005-pwa-and-client-offline-storage.md)、[ADR 0010](./0010-chapter-caching-and-long-index-virtualization.md)、[ADR 0015](./0015-paginated-library-sqlite-shadow-index-and-stream-fold.md)

## 背景与实测瓶颈

面对 3.3 万页级超长连载作品（约 300–1,000 话），原有的 `GET /api/library/{source}/{source_id}` 与返回 `ComicDetail` / `ImportResult` 的读写接口将服务端持久化模型 `album.json`（**作品画卷清单** `ComicMeta`）原样下发，暴露出三类瓶颈：

1. **线缆与端侧存储膨胀**：3.3 万页 `ComicDetail` 原始 JSON 约 **3.1–4.3 MB**（GZip level 4 后仍达 **178–260 KB**），其中 `meta.pages[]` 占 95–97%（`index`、`chapter` 均可由顺序与 `chapters[]` 推导，`file` 前端从未读取），`meta.raw` 还携带图源内部凭据与 JM 重复的 `chapters` 副本；IndexedDB（`offlineDb.ts`）每次落盘与 5 分钟 LRU 续期还会对 3.3 万个 JS 对象执行 `structuredClone`。
2. **后端读热路径 CPU 与目录扫盘**：每次热路径 `store.detail()` 均对全部 33,000 个 `PageRecord` 执行 `model_copy(deep=True)`（实测 **150–226 ms**）；且只要作品未 100% 存档且 `pages/` 目录存在，每次读详情（含书架卡片 90ms 悬停预取）都会触发 `reconcile_cached_pages(backfill_dims=False)` 遍历全书画页并对每个章节子目录执行 `os.scandir`（千话可达 **1,000 次系统调用 / 80–150 ms+**），且因 `persist_cached=False` 下次请求原样重扫，违背“减少扫盘、精确存取”的系统原则。
3. **最小改动诉求**：前端已有大量业务视图、Composable 与单测依赖标准 `ComicDetail.meta.pages` 契约，且全站仅有详情页、章节页、阅读器及离线缓存消费该接口，浏览器扩展（`extension/`）仅读取 `POST /api/library/import` 的 `result.from_cache` 与 `result.meta.source_id`。

## 核心决策

1. **无损紧凑 JSON 线缆编码（零新依赖，全部 `ComicDetail` 读写与 `POST /import` 统一采用）**
   - 服务端磁盘持久化格式 `album.json` 与 `remote.json` **完全不变**；
   - HTTP 响应改用 `CompactComicDetail` / `CompactComicMeta`（与 `ComicMeta` 共享 `_ComicMetaFields` 标量基类防止字段漂移，配合 `response_model_exclude_none=True`）：
     - 全部标量字段（含 `source`、`source_id`、`display_id`、`title`、`page_count` 等）原位保留，确保浏览器扩展 100% 零改动兼容；
     - `raw` 在线缆上仅深拷贝透传前端实际读取的 3 个分组字段（`available_groups`、`selected_groups`、`groups_revision`）；
     - `chapters` 编码为紧凑元组数组 `chapters_compact: [id, index, title, page_count, start, group?]`；
     - `pages` 省略冗余的 `index`/`chapter`/`file`，编码为 **100% 无损**的 `pages_compact`：`n`、`ext` RLE、`cached` 0-based 闭区间、`dims` RLE（`number` 表示连续缺失宽高页数，`[w, h]` 表示单页独立尺寸，`[w, h, count]` 表示连续同尺寸页），并在非规范页号或异常章节归属时自动附带 `indices` / `chapter_rle` 兜底，保证缺宽高、同宽高与逐页异构宽高作品 100% 保真还原。
2. **后端读热路径零深拷贝、零扫盘与快照级紧凑载荷缓存**
   - 移除旧 `ComicDetail` 与 `store.detail()`（消除每请求全量 `model_copy(deep=True)` 与全目录 `reconcile_cached_pages()` 扫盘），统一收口至 `store.compact_detail()`；
   - 磁盘对账严格收口至已有显式触发点（`cache_all`、`cache_chapter`、`_prefetch_worker`、`schedule_dimension_backfill` 与刷新资料链路），`compact_detail()` 仅基于内存元数据直接委托 `schedule_dimension_backfill()`（内置后台任务避让与 60s 冷却节流）；
   - 在 `ComicStoreBase` 维护与 `_meta_cache` 等容的 `_compact_detail_cache`，仅按当前活跃 `_meta_cache` 快照身份（`cur[1] is meta`）命中复用，所有淘汰/回滚/归档入口统一经 `_evict_meta_caches_unlocked()` 同步清理；出口处经 `_clone_compact_meta_isolated()` 隔离可变标量列表与 `copy.deepcopy(raw)`（`chapters_compact` / `pages_compact` 有意共享只读引用），并由 `_detail_for_reader()` 注入读者隔离的 `favorite` 与 `mirrors`。
3. **前端单一出口透明还原与 IndexedDB 同步压实**
   - 新增 `src/utils/compactDetail.ts`，在 `src/api/core/http.ts`、`src/api/modules/library.ts`、`src/api/modules/workshop.ts` 出口处透明解码为标准 `ComicDetail` / `ImportResult`，并对 `MAX_DECODABLE_PAGES` 上限与畸形 `chapters_compact` / `cached` / `dims` 实施有限数与类型守卫，全站业务视图、Composable 与现有组件单测零改动；
   - `src/utils/offlineDb.ts` 写入前压实、读取与 LRU 续期时按需解码/自压实，并在异步 `onsuccess` 回调内经 `safeDecodeDetail()` 隔离单条损坏记录异常（防止 Promise 挂起或阻断离线书架水合），向下兼容浏览器中既有未压缩旧记录（免升 `DB_VERSION`、零离线数据丢失）。

## Considered Options

- **仅替换为 Protobuf / MessagePack / CBOR**：后端已启用 `GZipMiddleware(level=4)`，保持相同 33,000 对象结构仅换二进制序列化在压缩后仍需 ~150–210 KB（仅省 10–30%），同时引入编解码依赖且无法消除后端 `deep_copy` + `os.scandir` 瓶颈与 IndexedDB 克隆开销，因此否决。
- **彻底拆分 `pages[]` 为按话/区间端点（约 15–16 业务文件 + ~10 单测）及进一步分页 `chapters[]`（总计 ~22–25 文件）**：可彻底消除前端 33k 内存对象，并突破千话随机 128-bit UUID 章节的 16 KB 信息熵下限与全本存档 33k 异构高度条漫的 ~50–65 KB 尺寸熵下限；但本阶段改动面显著大于紧凑编码方案，保留作为未来遇到更大规模连载时的平滑演进路径（与本次紧凑编码互不冲突）。

## Consequences

- **实测收益（3.3 万页作品）**：原始 JSON 从 **3.1–4.3 MB → 4–65 KB**（缩 **65×–790×**），GZip 从 **178–232 KB → 1.2–32 KB**（缩 **7×–150×**）；后端热路径耗时从 **~350–450 ms → < 1 ms**（提速 **数百倍**）；IndexedDB 持久化体积与克隆耗时同步缩小两个数量级。
- **运维边界**：若在应用外绕过纸间直接向 `backend/data/library/<source>/<source_id>/pages/` 手动拷入或删除图片，打开详情页不会自动扫盘感知，需触发一次存档任务或刷新资料完成对账自愈。
