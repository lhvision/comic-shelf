# 纸间 · 未决事项（Handover）

> 只记还没解决、有意延后的事项。已落地的能力看 `docs/adr/`、`docs/agents/` 与 `DEPLOYMENT.md`；踩过的坑看 `docs/PITFALLS.md`。

---

## 议题 A：38 本 legacy 侧车切 v6 —— ✅ 已结案（2026-09-25）

- 43 本 1764 页侧车全部是 `engine_track=v6`；`sync` 后 FTS 10889 行（`dialogue` 10189 / `paratext` 700），语义向量 7426 条。
- 日文（按 JM 标签分，4 本）：气泡置信度中位数 0.64 → **0.97**，低于 0.7 的占比 71.7% → 12.4%，台词里假名占 78.2%；固定种子抽 10 条台词，7 条通顺（重跑前只有 2 条能读）。中文 v6 中位数 0.97，抽 10 条全部通顺。
- 结论：日文差是旧引擎造成的（v3 字符表只有 5 个假名），v6 已经补上，**不上 manga-ocr**。

## 语义检索的性能待办（不是 bug）

语义查询包含问题编码、向量检索和命中原文回表。出现性能瓶颈时，先在目标环境分别测量这些阶段；若瓶颈确在原文回表，可评估在向量表保存 FTS `rowid` 后按主键读取。任何缓存方案都必须遵循现有内存预算，资源边界见 `DEPLOYMENT.md` §5.1.3。

## 凭据与暴露面（原议题 D 还没关的项）

已关的各项及理由见 `DEPLOYMENT.md` §9.5。

- ✅ **MCP 端点仅认显式请求头凭据已落地**（2026-12-07）：`_require_mcp_auth_async` 改为仅调用 `extract_header_token`（`Authorization: Bearer` / `X-Auth-Token`），拒绝浏览器会话 Cookie 与 URL `?token=` 查询串，并在触发 `mcp:<ip>` 阈值当次立即返回 HTTP 429；非 MCP 普通 REST / 媒体端点保留 `?temp_token=` / `?token=` 兼容（uvicorn 访问日志已打码）。
- ✅ **MCP 工具独立频控已落地**（2026-10-01）：在 `execute_tool` 入口调 `abuse.check_guest_rate_limit("mcp")`，直接复用令牌桶（180次/分 + 100突发容量），超限时优雅返回 `isError: True`，防范外部 Agent 并发风暴打满 SQLite 连接池与卡死服务。
- ✅ **is_request_secure 协议头信任收敛**（2026-11-06）：`is_request_secure` 增加 `TRUST_FORWARDED_HEADERS` 校验，未开启代理信任的单机/开发环境不再采信伪造的 `X-Forwarded-Proto`，杜绝 HTTP 下意外下发 `Secure` Cookie 导致写失败。
- ✅ **机器密钥 (MACHINE_TOKEN) 白名单精确收拢**（2026-11-06）：将中间件中的宽泛前缀 `path.startswith("/api/library/local/")` 精确限制为 `/local/create`、`/upload-pages`、`/replace-pages` （OCR HTTP 同步入口已于 2026-11-22 按 ADR 0041 移除），彻底禁止机器密钥调用宿主机目录导入（`/import-path`、`/inspect-pdf`）。
- ✅ **受信任反代右向左剥离、非回环免密启动门禁与 CORS / CSRF 边界收紧**（2026-12-09，[ADR 0045](./adr/0045-trusted-proxy-peeling-and-non-loopback-auth-guard.md)）：`server.py` 设 `proxy_headers=False` 并对非回环空口令实例默认拦截启动（纯内网须显式设 `COMIC_SHELF_ALLOW_NO_AUTH=true`）；`get_client_ip` / `is_request_secure` / `_extract_trusted_forwarded_host` 仅在直连对端命中 `COMIC_SHELF_TRUSTED_PROXIES` 时从右向左逐跳剥离 `X-Forwarded-For`（回退 `X-Real-IP`），并在开启 `COMIC_SHELF_TRUST_CLOUDFLARE=true` 且外层入口跳命中 `CLOUDFLARE_NETWORKS` 官方网段时才采信 `CF-Connecting-IP`；公网 IPv6 统一归并 `/64` 限流前缀，已建立会话优先于 IP 失败锁放行；生产态默认关闭宽泛 LAN CORS 正则并剔除 `*` 通配符，对仅凭 Cookie 鉴权的写请求强制执行 `Sec-Fetch-Site` + `Origin` CSRF 防护。
- ✅ **纯 `HttpOnly` Cookie 馆长/直达会话与 MCP 凭据物理隔离**（2026-12-09，[ADR 0044](./adr/0044-cookie-only-curator-session-and-mcp-isolation.md)）：馆长与单本直达登录响应体返回 `token: ""`，仅通过 `HttpOnly; SameSite=Lax` Cookie 建立会话，前端 `localStorage` 零高权凭据落盘（启动与登出自动清扫历史残留，显式登出同步清除目标用户 IndexedDB 离线元数据并断开活跃 SSE 连接）；`/api/mcp/*` 硬拒绝 `cs_curator_*` 浏览器会话令牌与 Cookie，仅认显式请求头中的 `COMIC_SHELF_MCP_TOKEN` 或根 `COMIC_SHELF_SECRET`。
- ⏳ **有意延后的小项**（都不构成绕过，按需再做）：
  - 关键词检索里，对访客隐藏的书仍会占 200 行候选池的名额，高频句下访客拿到的结果可能少于可见命中总数（只透露"变少了"，错题本 #139）。语义检索已经先过滤再取前 K，没有这个问题；
  - ✅ 事件流与任务查询隐藏本隔离已落地（2026-12-07）：对访客隐藏作品经 `broadcast_event(..., curator_only=True)` 仅投递馆长连接（后台存档完成广播前实时重查 `load_cover_meta`），事件流拒绝单本直达身份订阅且 401 清除失效 Cookie，`GET /api/cache/jobs` 对非馆长同步过滤隐藏作品与已删作品任务；
  - ✅ 凭据非 ASCII 与孤立代理项比对已收口（2026-12-07）：认证链（`auth.py` / `routers/auth.py` / `routers/mcp.py`）与防爆破指纹统一按 UTF-8 `surrogatepass` 定长比对，`/api/auth/login`（含 `/api/auth/claim`）对含孤立 UTF-16 代理项的 JSON 请求直接计失败并返回 `401`/`429`，启动期 `validate_security_config()` 同步阻断三钥冲突并对空 `SECRET` 下的孤立 MCP/Machine 子凭据输出告警；
  - 撤销 `MCP_TOKEN` 不会撤销它已签发的直达票据（最长 7 天，票据不记签发来源）；
  - ✅ `ocr_lines.py` 的 dump 输出已加固（2026-11-22）：随机私有目录、输出路径权限校验、保留图源与章节路径、缓存身份校验及不覆盖的原子发布；
  - ✅ OCR HTTP 通知与 `--token` 已按 ADR 0041 移除，本机提取 / 同步不需要机器令牌；
  - 中间件用前缀 `startswith("/api/mcp")` 放行，将来以此开头的新路由会免中间件鉴权；
  - ✅ `/docs`、`/redoc`、`/openapi.json` 在开启 `COMIC_SHELF_ENABLE_DOCS=true` 且启用门禁时已收紧为仅馆长可访问（2026-12-09）；
  - `mcp.py` 里原有的两处类型警告。

## 其他

- OCR 侧车的 `lang` 写死成 `zh`（`scripts/ocr_worker.py` 写侧车的地方），日文书也标成 zh。等需要按语言分流时再修。
- 界面和代码里与术语表（`GLOSSARY.md`）不一致的地方，这次只改了文档：
  - 心形标记应叫"喜欢"：`FavoriteButton.vue` 的"更新收藏状态失败"，`src/api/client.ts` 与 `src/api/modules/library.ts` 注释里的"收藏状态"，`useShelfWebMCP.ts`、`useComicDetailWebMCP.ts` 里的"红心收藏""已收藏 / 未收藏"。筛选里的"只看喜欢"已经是对的。
  - 下载到服务器应叫"缓存"：`ChapterCard.vue`、`ChapterView.vue` 的"离线缓存本话"，`src/api/modules/cache.ts` 的文件注释。`ComicPageImage.vue` 的"画页未离线缓存"指的是 PWA 本地，这个用法是对的。
  - 访客凭证应叫"访客通行证"：`GateView.vue` 的"读者借书证验证"、`GatePinForm.vue` 的"读者借书证"。
  - 车号：`useDiscoveryWebMCP.ts` 把 `source_id` 叫车号；哔咔在 `src/utils/source.ts` 叫"哔咔 ID"，收录面板里又叫"车号"。
  - 单本直达链接在代码里有两个名字：`direct_passes`（`backend/app/db/schema.py` 建表，`passes.py` 操作）和 `temp_token`（`backend/app/routers/auth.py` 拼直达 URL）。
  - 馆长：`backend/app/auth.py` 里 role 是 `admin`，属于代码标识符，可以不改。
