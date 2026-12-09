# ADR 0044 — 纯 HttpOnly Cookie 馆长会话与 MCP 凭据物理隔离

- **日期**：2026-12-09
- **状态**：Accepted
- **关联**：[领域术语](../../GLOSSARY.md)、[ADR 0003](./0003-auth-and-hotlink-protection.md)、[ADR 0006](./0006-curator-guest-passes-and-sqlite-isolation.md)

## 背景与决策

早期会话升级方案在签发高熵随机**馆长会话**令牌（`cs_curator_<hex>`）写入 `HttpOnly; SameSite=Lax` Cookie 的同时，仍在登录响应体中回传该令牌由前端写入 `localStorage`，并在 `/api/auth/status` 中提供“凭 Bearer 头回写缺失 Cookie”的自愈通道；同时 MCP 接口也接受 `cs_curator_*` 令牌鉴权。该设计在页面脚本（含浏览器扩展注入、间接提示词注入或潜在 XSS）与外部智能体边界之间留下了越权通道：任何能读取 `localStorage` 的脚本均可窃取 30 天有效期的 `cs_curator_*` 令牌，甚至借此直接接入 `/api/mcp/*` 读取含**全局隐藏**在内的全库内容。同理，**单本直达链接**兑换后若将临时票据持久化进 `localStorage`，也会扩大端侧凭据暴露面。

为此确立纯 Cookie 会话与智能体凭据隔离契约：

1. **人机浏览器会话纯 `HttpOnly` Cookie 承载（零脚本落地）**：
   - **馆长**通过**馆长密钥**登录（保留 SQLite `curator_sessions` 表、30 天滑动延期、1 小时节流写回、20 会话 LRU 上限、密钥摘要绑定轮换即废与单端/全端主动注销，且注销与淘汰同步断开活跃 SSE 事件流）以及读者通过 `?temp_token=` 兑换**单本直达链接**后，服务端仅通过 `HttpOnly; SameSite=Lax` Cookie 下发会话凭据，响应体一律返回 `token: ""`；
   - Web 前端不再向 `localStorage` 写入或保留任何 `admin` / `direct:` 凭据，启动与登出时主动清扫历史残留，移除基于 `localStorage` Bearer 头的 Cookie 自愈逻辑；
   - **访客通行证**仅在 `guest` 角色下保留端侧 `pass_token` 用于阅读器内一键复制跨设备漫游链接，且**单本直达链接**收敛为严格只读沙箱（禁止写入服务端阅读进度与个人喜欢，进度仅保留于浏览器本地，且一律禁止为**全局隐藏**作品签发或访问直达链接）。
2. **MCP 外部智能体凭据与浏览器会话彻底隔离**：
   - `/api/mcp/*` 启用**门禁**后，仅接受请求头显式携带的 **MCP 子凭据**（`COMIC_SHELF_MCP_TOKEN`）或根**馆长密钥**（`COMIC_SHELF_SECRET`），硬性拒绝一切浏览器 `cs_curator_*` 会话令牌、Cookie 与**机器令牌**；
   - 自动化脚本、CLI 与浏览器扩展（`extension/`）继续通过 `Authorization: Bearer <COMIC_SHELF_SECRET>`（或受限写库场景下的 `COMIC_SHELF_MACHINE_TOKEN`）走无 Cookie 的显式请求头轨道，扩展端对公网域名默认补全 `https://` 并拦截非回环明文 `http://` 下的静默发包。

## Considered Options

- **延续“Cookie + `localStorage` 双写与 `/api/auth/status` 静默自愈”（原 ADR 0037 方案，已废弃）**：原方案旨在应对极少数浏览器单独清理 Cookie 但保留 `localStorage` 的边缘场景；但在现代同源 SPA 与 PWA 架构下，`fetch(..., { credentials: 'same-origin' })` 与原生 `<img src>` 共享同一 `HttpOnly` Cookie 已完全满足媒体推流与 API 鉴权，双写 `localStorage` 让 `HttpOnly` 防护形同虚设，故予以移除。
- **允许浏览器 `cs_curator_*` 会话兼作 MCP 接入凭据（已否决）**：`cs_curator_*` 的生命周期受浏览器滑动续期与 20 设备淘汰控制，并非为长期驻留的外部智能体设计；允许其开启 `/api/mcp/*` 会使窃取到的网页会话直接跨界取得智能体全库检索能力，违反**馆长会话**与**MCP 子凭据**的职责隔离。

## Consequences

- **脚本层零高权凭据**：页面 JS 上下文彻底无法读取**馆长密钥**、`cs_curator_*` 会话令牌或**单本直达链接**票据；`Sec-Fetch-Site` + `Origin` CSRF 校验覆盖全部仅凭 Cookie 鉴权的写请求与登出操作（含本地 `vp preview` 回环调测）。
- **扩展与外部客户端边界清晰**：Web 端不再暴露会话令牌，浏览器扩展（`extension/`）与外部自动化脚本明确使用服务端环境变量凭据，外部 AI 客户端明确使用可独立轮换撤销的 `COMIC_SHELF_MCP_TOKEN`。
