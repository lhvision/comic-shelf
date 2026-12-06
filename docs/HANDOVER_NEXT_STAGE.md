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

- ⏳ **入站 `?token=` 仍然接受**（`extract_token` 第 4 档，为不支持自定义 Headers 的客户端保留）：uvicorn 日志已打码，但 NPM 等反代的日志照记。要彻底堵掉，得让 MCP 只从请求头取子凭据，代价是只能在 URL 里填凭据的客户端（`DEPLOYMENT.md` §9.2 方式 B）会失效。等确认自用客户端都支持自定义 Headers 再做。
- ✅ **MCP 工具独立频控已落地**（2026-10-01）：在 `execute_tool` 入口调 `abuse.check_guest_rate_limit("mcp")`，直接复用令牌桶（180次/分 + 100突发容量），超限时优雅返回 `isError: True`，防范外部 Agent 并发风暴打满 SQLite 连接池与卡死服务。
- ✅ **is_request_secure 协议头信任收敛**（2026-11-06）：`is_request_secure` 增加 `TRUST_FORWARDED_HEADERS` 校验，未开启代理信任的单机/开发环境不再采信伪造的 `X-Forwarded-Proto`，杜绝 HTTP 下意外下发 `Secure` Cookie 导致写失败。
- ✅ **机器密钥 (MACHINE_TOKEN) 白名单精确收拢**（2026-11-06）：将中间件中的宽泛前缀 `path.startswith("/api/library/local/")` 精确限制为 `/local/create`、`/upload-pages`、`/replace-pages` （OCR HTTP 同步入口已于 2026-11-22 按 ADR 0041 移除），彻底禁止机器密钥调用宿主机目录导入（`/import-path`、`/inspect-pdf`）。
- ⏳ **失败锁记下的 IP 可不可信取决于部署**：`COMIC_SHELF_TRUST_FORWARDED_HEADERS` 默认开，`get_client_ip` 直接信任 `CF-Connecting-IP` / XFF 第一段。经 Cloudflare 且源站不能直连时没问题；源站能直连，这两个头就能伪造，可以每次换 IP 永不触发锁，也可以冒用馆长 IP 把馆长锁在门外。目前只把 `docs/HOMELAB_NETWORKING_GUIDE.md` §6.8 回源印章列为公网部署必配项，默认值不改：改成 false 会让所有走 Cloudflare 的部署都得手动再打开。
- ⏳ **前端把馆长口令存在 localStorage**：`src/api/core/http.ts` 把口令存进 `localStorage`，每个请求都带 `Authorization: Bearer`（后端 `backend/app/auth.py` 的 `extract_token` 第 1 档）。这是一直以来的做法；改口令后前端会反复重放旧值，同一个错误凭据在计数窗口内只计一次，所以不会锁 IP。
- ⏳ **有意延后的小项**（都不构成绕过，按需再做）：
  - 关键词检索里，对访客隐藏的书仍会占 200 行候选池的名额，高频句下访客拿到的结果可能少于可见命中总数（只透露"变少了"，错题本 #139）。语义检索已经先过滤再取前 K，没有这个问题；
  - 事件流对访客仍推带书号的事件（含隐藏本），要过滤得改好几处广播点。payload 保留 `source` / `source_id` 是刻意的：前端任务态（`beginTask` / `endTask` 的缓存与导入自旋）靠它对齐，不能简单粗化，只能按身份过滤；
  - ✅ 凭据非 ASCII 与孤立代理项比对已收口（2026-12-07）：认证链（`auth.py` / `routers/auth.py` / `routers/mcp.py`）与防爆破指纹统一按 UTF-8 `surrogatepass` 定长比对，`/api/auth/login`（含 `/api/auth/claim`）对含孤立 UTF-16 代理项的 JSON 请求直接计失败并返回 `401`/`429`，启动期 `validate_security_config()` 同步阻断三钥冲突并对空 `SECRET` 下的孤立 MCP/Machine 子凭据输出告警；
  - 撤销 `MCP_TOKEN` 不会撤销它已签发的直达票据（最长 7 天，票据不记签发来源）；
  - ✅ `ocr_lines.py` 的 dump 输出已加固（2026-11-22）：随机私有目录、输出路径权限校验、保留图源与章节路径、缓存身份校验及不覆盖的原子发布；
  - ✅ OCR HTTP 通知与 `--token` 已按 ADR 0041 移除，本机提取 / 同步不需要机器令牌；
  - 中间件用前缀 `startswith("/api/mcp")` 放行，将来以此开头的新路由会免中间件鉴权；
  - `/docs`、`/openapi.json` 对公网公开（`COMIC_SHELF_ENABLE_DOCS` 控制）；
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
