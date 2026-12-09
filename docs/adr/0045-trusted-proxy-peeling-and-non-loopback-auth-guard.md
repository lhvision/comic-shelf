# ADR 0045 — 受信任反代右向左剥离边界与非回环免密启动门禁

- **日期**：2026-12-09
- **状态**：Accepted
- **关联**：[领域术语](../../GLOSSARY.md)、[ADR 0003](./0003-auth-and-hotlink-protection.md)、[ADR 0008](./0008-guest-abuse-prevention-rate-limiting-and-cooling-lock.md)、[ADR 0036](./0036-environment-cascade-and-compose-decoupling.md)

## 背景与问题

在脱离 Cloudflare 边缘防护的通用开源部署场景（公网 VPS 直跑 Docker Compose、FRP / Tailscale Funnel / 国内 CDN 转本地 Nginx 的多级反代、宝塔/群晖仅传 `X-Real-IP` 的极简反代、以及分流 DNS 下的家庭内网混合接入）中，原有网络信任假设暴露了三项结构性风险：

1. **非回环零密钥静默裸奔**：Docker Compose 默认映射 `0.0.0.0:8000`（在 Linux VPS 上会通过 `DOCKER` iptables DNAT 绕过宿主机 `ufw` 防火墙），且 `.env` 为可选；若站长漏填 `COMIC_SHELF_SECRET`，实例不告警即以全员**馆长**权限对外暴露。
2. **无对端校验与单跳 `X-Forwarded-For` 假设**：仅凭布尔开关无条件读取转发头或固定取 `X-Forwarded-For` 末项，在源站端口可被直连时允许攻击者伪造任意来源 IP 绕过登录/PIN 失败锁与限流；而在二级以上反代链（如 `FRP / CDN -> 本地 Nginx -> :8000`）或仅传 `X-Real-IP` 的网关下，又会把所有外部读者折叠为同一个反代节点 IP，触发 10 次试错即全站锁死的反向拒绝服务（且当时 IP 失败锁先于已建立会话校验，会连带锁死在读**馆长**与**访客**）。此外，分流 DNS 下的局域网豁免分支若未剥离 `CF-Connecting-IP`，内网对端仍可在开启 `TRUST_CLOUDFLARE` 时伪造公网身份。
3. **缺少边缘限体与缓存护栏**：无 Cloudflare 100 MB 请求体上限与边缘媒体缓存兜底时，未设流式字节门禁的请求体或无剩余空间保底的懒加载落盘可能耗尽容器内存或填满与 `comic_shelf.db` 共卷的**书库数据**目录，导致**馆长**无法新建登录会话。

## 核心决策

1. **受信任反代（`COMIC_SHELF_TRUSTED_PROXIES`）单一权威与右向左剥离**：
   - 显式关闭 Uvicorn 内置 `ProxyHeadersMiddleware`（`proxy_headers=False`），确保应用层拿到的底层对端地址与协议不被前置偷偷改写；
   - 新增 `COMIC_SHELF_TRUSTED_PROXIES`（默认 `127.0.0.1,::1,172.16.0.0/12`，覆盖本机反代与同机 Docker 网桥；自动解包 IPv4-mapped IPv6 并规范化地址）。仅当 `COMIC_SHELF_TRUST_FORWARDED_HEADERS=true` **且**直连对端位于**受信任反代**网段内时，才按全部 `X-Forwarded-For` 头从右向左逐跳剥离位于**受信任反代**内的中介节点，取首个边界外地址作为真实客户端 IP（无 `X-Forwarded-For` 时回退校验 `X-Real-IP`）；直连对端不在边界内时忽略一切转发头；
   - `X-Forwarded-Proto` 与 `X-Forwarded-Host` 同步受同一边界约束并取剥离跳对应值；`COMIC_SHELF_TRUST_CLOUDFLARE=true` 仅在剥离后的入口跳属于 Cloudflare 官方 IPv4/IPv6 网段（或显式受信的本机/容器 Tunnel 入口，绝不含普通局域网终端）时才采信 `CF-Connecting-IP` 与 `CF-Visitor`；
   - 公网 IPv6 在限流、SSE 连接配额与失败锁记账时统一归并至 `/64` 前缀，且有效已登录会话（`cs_curator_*` 或合法设备会话）先于 IP 登录失败锁放行，彻底消除共享出口下的误伤锁死。
2. **非回环空密钥启动门禁（`COMIC_SHELF_ALLOW_NO_AUTH` 显式放行）**：
   - 当监听地址为非回环网卡（非 `127.0.0.1` / `::1` / `localhost`）且未配置 `COMIC_SHELF_SECRET` 时，服务默认拒绝启动并给出中文指引；
   - 纯家庭局域网确需免密运行时，须显式设置 `COMIC_SHELF_ALLOW_NO_AUTH=true`（启动输出告警横幅）；本机回环（`vpr api` 与默认收敛至回环的 `vp dev`）保持零配置即开即用。
3. **应用层自包含流式限体与数据卷剩余空间熔断（`COMIC_SHELF_MIN_FREE_MB`）**：
   - 在最外层 ASGI 入口对所有路由（含公开登录/认领与以图搜图表单）按路由分级实施流式字节上限与读体超时；
   - 默认保留 `COMIC_SHELF_MIN_FREE_MB=512` 数据卷剩余空间水位线，低于阈值时暂停懒下载与衍生图落盘并返回 HTTP `507`，保障同卷 SQLite 核心状态库始终可写、**馆长**随时可登录排障；服务器本地路径导入（`import-path`）收敛为仅允许显式声明的 `COMIC_SHELF_ALLOWED_DIRS`。

## Considered Options

- **将 `docker-compose.yml` 端口固定改为 `127.0.0.1:8000:8000` 以替代启动门禁（已否决）**：这会直接切断群晖 / TrueNAS / Unraid 用户通过 `http://<NAS内网IP>:8000` 局域网直连的标准路径；保留 `8000:8000` 搭配“非回环必设 `COMIC_SHELF_SECRET` 或显式开启 `COMIC_SHELF_ALLOW_NO_AUTH=true`”既堵住了公网 VPS 漏配裸奔，又保留了家庭 NAS 单行开关免密直连体验。
- **保留单跳 `xff_parts[-1]` 并要求多级反代用户在每层网关手工覆写头部（已否决）**：FRP、Tailscale Funnel、CDN 回源叠本地 Nginx/Caddy 是自托管最常见的非 Cloudflare 拓扑，标准代理行为均为追加 `X-Forwarded-For`；由应用层按 `COMIC_SHELF_TRUSTED_PROXIES` 右向左剥离是唯一无需魔改上游网关即可防伪造且防折叠的做法。

## Consequences

- **脱离 Cloudflare 亦默认安全**：公网 VPS 裸跑 `docker compose up -d` 漏设密码即刻阻断；直连源站无法伪造 `X-Forwarded-*` 或 `CF-Connecting-IP`；二级反代只需将上游网关网段加入 `COMIC_SHELF_TRUSTED_PROXIES` 即可精准识别访客 IP。
- **家庭 NAS 升级提示**：此前未配置 `COMIC_SHELF_SECRET` 的非回环容器实例升级后，需在 `.env` 中设置 `COMIC_SHELF_SECRET`（推荐）或显式添加 `COMIC_SHELF_ALLOW_NO_AUTH=true`；使用服务器本地路径直扫（`import-path`）时需显式配置 `COMIC_SHELF_ALLOWED_DIRS`。
