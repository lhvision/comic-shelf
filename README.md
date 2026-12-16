<div align="center">
  <img src="public/pwa-192x192.png" width="88" height="88" alt="纸间 Paper Room" />
  <h1>纸间 · Paper Room</h1>
  <p><strong>本地优先的个人漫画收藏夹与典藏阅览室</strong></p>
  <p>
    一次收录，元数据与高清画卷永久落盘本机；<br />
    此后浏览、重读、封面与检索均走本地持久化缓存，<strong>零外部网络冗余请求</strong>。
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-c74c35?style=flat-square" alt="AGPL-3.0 License" /></a>
    <img src="https://img.shields.io/badge/Frontend-Vue%203%20%C2%B7%20Vite%2B%20%C2%B7%20TS-2d2a26?style=flat-square" alt="Vue 3 + Vite+ + TypeScript" />
    <img src="https://img.shields.io/badge/Backend-FastAPI%20%C2%B7%20SQLite%20FTS5-2d2a26?style=flat-square" alt="FastAPI + SQLite FTS5" />
    <img src="https://img.shields.io/badge/Browsers-Chromium%20139%2B%20%C2%B7%20Safari%2027.3%2B-57534e?style=flat-square" alt="Chromium 139+ & Safari 27.3+" />
    <a href="https://github.com/lhvision/comic-shelf/releases/latest/download/paper-room-extension.zip"><img src="https://img.shields.io/badge/Chrome_%E6%89%A9%E5%B1%95-%E4%B8%8B%E8%BD%BD%E7%A6%BB%E7%BA%BF%E5%8C%85-c74c35?style=flat-square&logo=googlechrome&logoColor=white" alt="下载 Chrome 扩展离线包" /></a>
  </p>

  <p>
    <a href="#核心特性">核心特性</a> ·
    <a href="#快速部署docker--truenas">快速部署</a> ·
    <a href="#本地开发">本地开发</a> ·
    <a href="#浏览器支持与运行环境">运行环境</a> ·
    <a href="#以图搜图与存储结构">搜图与存储</a> ·
    <a href="#接口与开发文档索引">文档索引</a>
  </p>
</div>

---

## 技术栈一览

| 维度         | 核心选型                                                                                                                             | 职责与说明                                                      |
| :----------- | :----------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------- |
| **前端应用** | `Vite+`（Vite 8 / Rolldown / Vitest 5 / Oxlint / Oxfmt）· `Vue 3` · `TypeScript` · `Vue Router` · `Pinia` · `VueUse` · `UnoCSS`      | 本地优先工作台、阅读器、Web Worker 检索引擎与端侧离线水合       |
| **现代样式** | `@layer` · Nesting · `@function` · `if()` · `progress()` · `oklch()` · `color-mix()` · `corner-shape` · `shape()` · Popover & Anchor | 暖纸墨色设计系统，零冗余运行时 CSS 依赖                         |
| **后端服务** | `FastAPI` · `PyMuPDF` · `Pillow` · `SQLite (FTS5)` · `jmcomic` · `curl_cffi` · `pycryptodome`                                        | 基于 `ComicProvider` 抽象的多源解析、解密还原、封面池与鉴权门禁 |
| **以图搜图** | `imsearch`（独立 Docker Sidecar，OpenCV ORB 局部特征点 + Faiss 倒排索引）                                                            | 毫秒级分镜/表情包/台词截图定位作品与具体物理页码                |

---

## 核心特性

| 能力域                   | 核心亮点                                                                                                                                                                                 |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **多源摄取与无损装订**   | 覆盖禁漫（JMComic）、哔咔（PicAcg）、拷贝（CopyManga）、PDF 无损解包、本地图集/拆帧工坊及 MV3 Chrome 右键扩展；内置跨源查重关联、多章节自动拍平、连载自动追更与全源画卷重装保护。        |
| **沉浸式私人阅览室**     | 支持竖向连续 / 竖翻 / 横翻（左→右、右→左日漫）、1/2/4 页排版、条漫无缝长卷拼接（-1px 亚像素咬合）、双击 2.5× 局部放大平移、本作/全局双轨偏好，以及端侧 WebGPU 清晰度增强与 2× 高清修复。 |
| **以图搜图 & 台词检索**  | 集成 ORB 局部特征以图搜图；独立 `comic_dialogues.db` 承载 FTS5 Trigram 倒排与语义意图找台词，支持 3,881 对简繁归一化、`/` 快捷指令与阅读器台词气泡呼吸高亮直达。                         |
| **离线韧性与智能体中枢** | Zero-DOM 门禁与访客 PIN 认领制；IndexedDB SWR 0ms 冷启动与离线记账同步；万级藏书 Web Worker 卸载 + 60 本安全刹车；三模 MCP Server（9 大工具 + 单本沙箱临时票据）与原生 WebMCP 视口控制。 |

<details>
<summary><strong>📚 多源摄取、跨源查重与装订管线（JM / PicAcg / CopyManga / PDF / 本地工坊 / 浏览器扩展）</strong></summary>

- **禁漫天堂（JMComic）**：支持输入 `JM523607` 或纯数字（3~10 位各时期车号）秒级收录；完整映射作品元数据，并采用 Scramble 向量切片还原算法本地无损解码与缓存。
- **哔咔漫画（PicAcg）**：内置官方移动端 HMAC-SHA256 动态签名与自动 JWT 续期保活；支持 24 位 16 进制 ID 或镜像站分享链接；`waka / waifu / heaven` 3-CDN 容灾自动轮换。
- **拷贝漫画（CopyManga）**：支持主页/分享链接或 Slug 秒级收录；双阶动态密钥提取与 AES-128-CBC 解密（免除前端沙箱与反调试干扰）；自动归整 `default` / `tankobon` / 番外多分组；CDN 二进制魔数防伪防污染。
- **浏览器扩展一键收录（ADR 0033）**：纯原生 Manifest V3（约 64 KB，要求 Chrome/Edge 139+），支持列表封面超链接与详情/阅读页双模右键提取；`documentUrlPatterns` 域名严格隔离，零日常网页污染；源码位于 [`extension/`](extension/)（[扩展指南](extension/README.md) · [下载离线包](https://github.com/lhvision/comic-shelf/releases/latest/download/paper-room-extension.zip)）。
- **来源导航 SSOT 与典藏首屏**：顶栏来源导航与收录工作台解耦，「全部」视图呈现单栏留白典藏首屏与朱砂统计，单源视图专精展示对应收录面板；详情页按需开启「封面立体鉴赏」（`img-auto-parallax` 端侧 WebGPU 景深视差，支持陀螺仪并优雅回退）。
- **本地自建工坊（`/create`）**：支持网页 3 路受限并发上传与服务器白名单目录直扫（`COMIC_SHELF_ALLOWED_DIRS`）；双轨本地标识（ADR 0027）；单话/多章节增量追加；支持在 `EditMetadataModal` 中编辑元数据与自定义 4 张展示封面页码（`cover_indices`）。
- **PDF 无损解包与多卷合订（ADR 0024）**：优先 1:1 提取 PDF 底层 Image XObject 原始图像流，复合矢量版面降级 300 DPI 光栅化；大纲书签 + 轻量 OCR 双轨智能切分目录与正文话数；支持多卷 PDF 目录一键串联成章。
- **跨源查重与异源关联（ADR 0031）**：自动剥离汉化组/社团/展会包围标签并结合简繁归一化建立影子索引，录入时提供直达已有版本或双源并存选项，详情页动态呈现异源镜像胶囊。
- **多章节、连载追更与重装保护（ADR 0020 / ADR 0029）**：详情页按章节目录呈现，点击进入独立章节路由；单话追加新话自动平滑升阶为多章节；后台单 Worker 守护定期追更巡检（默认 15 天未检，严格保留馆长自定义元数据）；支持全源高画质画卷重新装订（三层防御保护 `custom_pages` 不被远端覆写），平铺复合文件名（`1-1.avif`, `2-1.avif`）自动聚类分话，单话/整本删除后全局页码与封面自动自愈。

</details>

<details>
<summary><strong>📖 沉浸阅读器、条漫长卷与端侧 WebGPU 图形增强</strong></summary>

- **三模阅读与多列排版**：支持竖向连续、竖向翻页、横向翻页（左→右 / 右→左日漫），每屏 1 / 2 / 4 页多列排布；横向模式自动将鼠标滚轮映射为横向切页。
- **排版作用域双轨制**：设置面板区分「本作偏好」与「全局默认」，即改即分离并支持一键「恢复跟随全局」。
- **条漫无缝长卷拼接**：彻底移除行内页脚与单页阴影，施加 `-1px` 亚像素微咬合消除高 DPR 缩放漏缝，视口悬浮页标滚动感应淡入淡出，命中 `条漫 / 韩漫 / Webtoon` 标签智能首开。
- **双击放大与自由平移**：桌面与移动端均支持画页定点双击 2.5× 放大与拖动平移，放大态自动锁定手势互斥防误翻页。
- **阅读仪式感与断点保护**：滚动驱动进度条（Scroll Timeline）、独立字符加载插画骨架、自动翻页计时（预设 5/10/15/30s 或 1~300s 自定义）、每作独立记忆阅读位置（在读未完时点「从第 1 页开始」触发防误触二次确认）。
- **端侧图形与 AI 增强**：全本地 WebGPU 画页清晰度增强（回退链 `WebGPU → WebGL2 → 原生 <img>` / RCAS 锐化）与 2× 画页高清修复，0 外部网络依赖。

</details>

<details>
<summary><strong>🔍 以图搜图（ORB + Faiss）与台词全文 / 语义检索体系</strong></summary>

- **局部特征以图搜图**：搜索框集成识图芯片，支持 `Ctrl+V` 粘贴截图、拖拽图片到书架或文件选择；哪怕仅是一小块分镜或表情包也能毫秒级定位藏书与页码，卡片高亮匹配置信度并支持一键直达该页，可与关键词、标签 AND 组合筛选。
- **台词专库垂直解耦（`comic_dialogues.db`）**：将 FTS5 Trigram 倒排索引从主库物理隔离，离线 OCR 批量写入与前台翻页收藏零写锁争抢，彻底杜绝 `SQLITE_BUSY`。
- **FTS5 Trigram + 语义意图双轨检索（ADR 0028）**：免第三方 C 库依赖秒级模糊命中中日文无空格对白（前后端 `< 2` 字符短词防爆守卫）；配合可选轻量向量模型支持「按意思找台词」，字面记错或仅描述情绪场景亦可召回；内置 3,881 对简繁双向归一化词表。
- **快捷指令与气泡呼吸高亮**：搜索栏输入 `/` 唤起指令菜单（`/台词`、`/车号`、`/作者`、`/标签`、`/随机`），激活后呈朱砂印章胶囊；联想浮层实行静默伴生与纯声明式高亮（零 `v-html`），回车/点击携带气泡坐标直达阅读器并浮现 2.2s 暖金朱砂呼吸高亮（每页最多 6 处联动描边）。
- **索引同步命令**：本机可通过 `vpr ocr:sync` 或 `vpr ocr run --sync-local` 同步台词索引；NAS 容器使用 `python -m app.ocr.sync`，算力机可经映射盘提取并写回伴生 `.ocr.json`，操作细则见 [DEPLOYMENT.md §5.1](DEPLOYMENT.md#51-漫画台词全文索引与-ocr-提取流水线scriptsocrsh--scriptssync_ocrpy)。

</details>

<details>
<summary><strong>🛡️ 访问门禁、PWA 离线自愈、性能架构与 MCP / WebMCP 智能体协同</strong></summary>

- **Zero-DOM 门禁与访客通行证（ADR 0011 / ADR 0044）**：`COMIC_SHELF_SECRET` 控制馆长权限，登录采用纯 `HttpOnly` Cookie（前端 `0 localStorage` 凭据）；未鉴权前不挂载应用外壳与任何业务 DOM；支持在「访客簿」签发时效通行证，由读者首次自设 4~6 位 PIN 码（PBKDF2 100,000 轮哈希）确立归属；访客喜欢与进度隔离存储，隐藏作品统一 404 不可见；结合 `Sec-Fetch-Site` 与 `Referer` 防盗链。
- **万级书库分页与 Web Worker 卸载（ADR 0015 / ADR 0018）**：SQLite `comics_index` 影子索引支撑毫秒级切片与聚合统计；$\ge 1000$ 本自动卸载至专用 `libraryFilter.worker.ts` 保持输入法 120 FPS；书架默认 12 本/批（48 张封面图预算），前 60 本视口触底自动展开后触发安全刹车（全量展开上限 240 本），配合「全部 / 在读 / 已读」分段器与卷末归档专匣。
- **PWA 离线自愈与分级缓存（ADR 0005）**：桌面/移动端 Standalone 安装；`comic-shelf-meta` IndexedDB 支撑断网冷启动 0ms 渲染与全链路漫游，断网阅读进度/喜欢变动写入事务队列并于联网后按身份自动同步；Cover 缓存 1,000 张 LRU 上限，正文画页走原生 HTTP immutable 缓存，绝不触碰服务器原图。
- **三模 MCP Server 与原生 WebMCP**：同时提供 SSE（`/api/mcp/sse`）、Direct HTTP RPC（`POST /mcp`）与 Stdio 命令行模式；内置 `search_by_image`、`search_by_dialogue`、`search_by_meaning`、`query_shelf`、`get_comic_detail`、`recommend_unread`、`create_direct_pass`、`get_shelf_stats`、`get_story_context` 9 大工具，支持签发严格只读单本沙箱临时直达链接；前端集成 `useWebMCP` 向 Chrome 原生 `document.modelContext` 注册交互控制。连接模板见 [DEPLOYMENT.md §9](DEPLOYMENT.md#9-mcpmodel-context-protocol智能体配置与连接指南)。

</details>

---

## 快速部署（Docker & TrueNAS）

纸间支持 Docker Compose 一键启动或 TrueNAS Scale / Unraid / 群晖 NAS 部署。API 固定单工作进程启动并对 `library/.writer.lock` 加排他锁，确保同一书库仅由单一写入实例托管（并发与故障恢复边界见 [DEPLOYMENT.md §11](DEPLOYMENT.md#11-本地书库的并发与故障恢复边界)）。

```bash
# 方式 1：双容器完整启动（含以图搜图 Sidecar，需 CPU 支持 AVX2）
docker compose up -d --build

# 方式 2：极简轻量单容器启动（推荐 N5095/N5105/J4105 等低功耗 NAS，跳过搜图避免 132 报错）
docker compose up -d --no-deps --build paper-room

# 常用运维：
# docker compose down                # 停止并移除容器
# docker compose logs -f paper-room  # 查看主服务日志
# 访问地址：http://<服务器IP>:8000
```

| 核心配置项               | 说明与要求                                                                                                                                                                                                                  | 默认与持久化行为                                                     |
| :----------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------- |
| **`COMIC_SHELF_SECRET`** | **非环回监听必配（ADR 0045）**：容器默认监听 `0.0.0.0`，须在 `.env` 或 NAS 环境变量中配置高强度馆长口令；仅在受信任的纯私人内网确实需要免密时，显式设置 `COMIC_SHELF_ALLOW_NO_AUTH=true`，否则容器将 fail-closed 安全退出。 | 可写入持久化目录 `./backend/data/.env`（镜像升级 100% 保留）         |
| **数据卷 `/app/data`**   | 存储持久化生命线：承载全部原图、封面缩略图、SQLite 主库/台词库、搜图索引与 `.env`。                                                                                                                                         | 映射至宿主机目录（默认 `./backend/data`）                            |
| **并发与端口预设**       | 内置 `8000` 端口、3 路防封下载并发、4 路缩略图限流等稳健默认参数，初次部署通常无需修改。                                                                                                                                    | 完整参数字典与反代/NAS 挂载指南见 **[DEPLOYMENT.md](DEPLOYMENT.md)** |

---

## 本地开发

前端工具链统一使用 **Vite+（`vp` / `vpr` / `vpx`）**，后端使用 **`uv`** 管理 Python 3.14 环境。

```bash
# 1. 初始化 Python 后端依赖（按 uv.lock 同步 .venv，切勿裸跑 uv sync）
vpr setup:py

# 2. 安装前端依赖
vp install

# 3.（可选）台词 OCR 算力依赖——仅需运行 scripts/ocr.sh 的机器安装，读者端无需安装
bash scripts/ocr.sh install       # 检测到 NVIDIA GPU 自动建立 .venv-ocr/ 走 GPU 加速；无卡/macOS 走 CPU 线

# 4. 启动完整开发环境（API :8000 + Vite :5173 HTTPS 热重载，已配置 /api 反代）
vpr dev:all

# 或分别启动：
vpr api       # 仅启动 FastAPI 后端（:8000）
vp dev        # 仅启动前端 Vite+（:5173）
```

<details>
<summary><strong>常用工程门禁、测试与构建命令</strong></summary>

| 命令                                                                   | 用途                                                 |
| :--------------------------------------------------------------------- | :--------------------------------------------------- |
| `vp check --deny-warnings`                                             | 格式化 + Oxlint + 类型检查（0 Warning 门禁）         |
| `vpr type-check`                                                       | 执行 `vue-tsc --build`（修改 `.vue` 文件后必跑）     |
| `vpr check:py`                                                         | Python 后端 Ruff 检查、格式校验与 `ty` 类型检查      |
| `vpr test:py`                                                          | 在隔离临时数据目录中运行后端测试（不污染本地书库）   |
| `vp test src/__tests__/<Target>.spec.ts`                               | 运行指定前端单元测试（全量单测使用 `vpr test:unit`） |
| `vp test -c vitest.e2e.config.ts e2e/tests/<file>.spec.ts -t "<用例>"` | 运行单条 Playwright E2E 用例（全量使用 `vpr e2e`）   |
| `vpr reindex:image`                                                    | 增量追加以图搜图索引（自动适配本地或 Docker 容器）   |
| `vpr build`                                                            | 完整前端生产构建（并行类型校验 + Rolldown 打包）     |
| `vpr build:ext`                                                        | 打包 Chrome 扩展离线安装压缩包                       |

</details>

---

## 浏览器支持与运行环境

纸间面向现代浏览器双引擎标准构建（详见 [CSS 技术雷达](docs/CSS_RADAR.md) 与 [JS 技术雷达](docs/JS_RADAR.md)）：

| 浏览器 / 平台                          | 最低版本要求                    | 特性支持说明                                                                                                                |
| :------------------------------------- | :------------------------------ | :-------------------------------------------------------------------------------------------------------------------------- |
| **Chrome / Edge（桌面端）**            | **139+**                        | 完整体验（含核心现代 CSS、Document PiP 桌面悬浮窗、WebMCP 实验特性与 WebGPU 立体鉴赏 / 清晰度增强）                         |
| **Android（Chrome / Edge / WebView）** | **Android 10+** 且内核 **139+** | 完整支持核心排版、阅读器与 PWA；兼容 **Samsung Internet 30+**（Chromium 143，29 及以下不可用）；WebGPU 另需 **Android 12+** |
| **Safari / iOS / iPadOS**              | **27.3+**                       | 完整支持双引擎核心 CSS、阅读器排版与 WebGPU；部分 Chrome 专属能力自动优雅降级                                               |
| **Firefox（桌面端 / Android）**        | **暂不支持**                    | 显式不考虑 Firefox 兼容，部分未就绪 CSS 特性（如 `@function` / `if()`）会导致配色与布局异常                                 |

<details>
<summary><strong>🔒 安全上下文（HTTPS / localhost）与端侧能力降级说明</strong></summary>

常规浏览、收录与阅读在纯内网 HTTP 下即可正常工作；以下能力依赖安全上下文（HTTPS 或 `localhost`），在普通 HTTP 或硬件不支持设备上会自动静默降级：

| 端侧能力                           | 运行与硬件要求                                                                               | 不满足时的自动降级路径                                         |
| :--------------------------------- | :------------------------------------------------------------------------------------------- | :------------------------------------------------------------- |
| **PWA 离线安装与缓存**             | 安全上下文（桌面 / Android / iOS Safari）                                                    | 正常作为在线 Web 应用使用                                      |
| **WebGPU 立体鉴赏与清晰度增强**    | 安全上下文；Android 需 **Android 12+**（Vulkan GPU）；2× 高清修复与立体模型另需 `shader-f16` | 回退至高清静态封面、**WebGL2 → 原生 `<img>`** 或 RCAS 柔和锐化 |
| **桌面悬浮阅览窗（Document PiP）** | 仅桌面端 Chrome / Edge 116+                                                                  | 移动端与 Safari 静默隐藏入口                                   |
| **原生 WebMCP 视口控制**           | 仅桌面端 Chrome / Edge 149+ 实验能力                                                         | 移动端与 Safari 自动空跑零副作用                               |

</details>

---

## 以图搜图与存储结构

纸间对已缓存漫画采用**增量索引机制**：收录与缓存过程不阻塞主线程，可在批量入库后按需更新特征库。

### 触发以图搜图索引（`reindex:image`）

```bash
# 1. Docker Compose 容器内一键触发（最常用）
docker compose exec imsearch sh -c "imsearch add /app/data/library && imsearch build"
docker compose restart imsearch
# 全量重训聚类中心（首次或强制重构时使用）：
# docker compose exec imsearch sh -c "imsearch add /app/data/library && imsearch train -c 512 -i 800 -m 30 && rm -f /root/.config/imsearch/invlists.bin && imsearch build"

# 2. 宿主机一键脚本智能代理（自动探测本地或 Docker 识图容器）
vpr reindex:image                # 日常增量构建（等价于 bash scripts/reindex.sh）
bash scripts/reindex.sh --full   # 全量重训模式

# 3. 分布式高性能识图（低功耗 NAS + 宿主机 / WSL2 挂载目录运行 imsearch）
vpr imsearch start               # 后台启动识图服务 (:8765)
vpr imsearch reindex             # 日常增量追加特征并自动热重载
vpr imsearch train               # 全量重训 512 聚类中心并重建索引
vpr imsearch status              # 查看运行状态（另有 stop / restart / logs）
```

### 存储路径与数据结构

数据目录由 `COMIC_SHELF_DATA` 控制（默认 `backend/data`，Docker 容器内为 `/app/data`）：

```text
$COMIC_SHELF_DATA/
├── comic_shelf.db                         # SQLite 主库：comics_index 影子索引、规范化标题、访客凭据、独立进度与喜欢
├── comic_dialogues.db                     # 台词全文检索专库：FTS5 Trigram 倒排索引与分镜气泡坐标（物理隔离防锁争抢）
├── jm_html_domain.json                    # 禁漫网页域名 6 小时缓存
├── jm_session.json                        # 禁漫 AVS 会话凭据缓存（0o600 私有权限）
├── picacg_session.json                    # 哔咔会话凭据与 JWT 缓存（0o600 私有权限）
├── discovery/                             # 官方榜单分源缓存（{source}_{timeframe}.json，封面纯内存代理）
├── imsearch/                              # 识图特征库（centroids.bin / invlists.bin / imsearch.db）
└── library/
    └── <source>/                          # provider key：jm / picacg / copymanga / local
        └── <source_id>/                   # 车号、ID、Slug 或自建标识（本地印章为 LOC_{source_id}）
            ├── album.json                 # 唯一元数据真理源 + favorite + pages[].cached + chapters[] + cover_indices[]
            ├── remote.json                # 远端 URL + scramble_id + decode_version（追更与解密自愈依据）
            ├── pages/00001.webp           # 单章节：已解密拼合的成品画页
            ├── pages/<chapter>/00001.webp # 多章节：按章节 ID 分落子目录
            ├── covers/001.jpg             # 展示封面（720px 基准 JPEG）
            ├── covers/001_360.webp        # 首屏缩略图（按内容协商与按需生成）
            ├── covers/chapters/<cid>.jpg  # 章节封面池（按需生成，支持 WebP 与 360px 规格）
            ├── thumbs/00001.jpg           # 单章节：360px 索引缩略图
            └── thumbs/<chapter>/00001.jpg # 多章节：分章节 360px 缩略图
```

> **全书拍平约定**：`album.json` 的 `pages[]` 始终为全书拍平后的全局页码表（`1..page_count`），每页记录所属 `chapter`；`chapters[]` 记录各话 ID、标题、页数及起始全局页（`start`）。单章节与多章节数据结构向前兼容，旧缓存零迁移。

---

## 扩展其他漫画站（Provider 体系）

1. 在 `backend/app/providers/` 新建模块并继承 `ComicProvider`；
2. 实现 `normalize_id`、`fetch`（仅抓取元数据与图片 URL，不下载实体画页）与 `download_page`；
3. 在 `backend/app/providers/registry.py` 完成注册。

存储层、缓存管理、REST API、前端封面与阅读器会自动适配新站点，无需修改前端业务渲染代码。

---

## 接口与开发文档索引

| 文档 / 入口                                                                      | 内容与定位                                                                                             |
| :------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------- |
| **交互式 API 文档**                                                              | 服务运行时访问 `/docs`（Swagger UI）或 `/redoc`；默认关闭，设置 `COMIC_SHELF_ENABLE_DOCS=true` 开启    |
| **[DEPLOYMENT.md](DEPLOYMENT.md)**                                               | 生产容器化部署全景：Docker Compose、TrueNAS / Unraid / 群晖配置、环境变量字典、反代调优与 MCP 连接指南 |
| **[DESIGN_NOTES.md](DESIGN_NOTES.md)**                                           | 纸间设计系统规范（Living Design System）：色彩、间距、字阶、交互组件层级与核心设计定律                 |
| **[GLOSSARY.md](GLOSSARY.md)**                                                   | 纸间领域模型与统一术语表（Single Semantic Source）                                                     |
| **[docs/agents/architecture.md](docs/agents/architecture.md)**                   | 后端架构设计、存储模型、Provider 扩展体系、安全门禁与 SSE 单向事件流                                   |
| **[docs/agents/frontend.md](docs/agents/frontend.md)**                           | 前端视图与 Composable 地图、阅读器分页与手势、PWA 离线缓存与性能策略                                   |
| **[docs/CSS_RADAR.md](docs/CSS_RADAR.md)** · **[JS_RADAR.md](docs/JS_RADAR.md)** | 现代 CSS / JS 技术雷达、浏览器基线兼容性快查表与渐进增强实践                                           |
| **[docs/PITFALLS.md](docs/PITFALLS.md)**                                         | 工程踩坑记录与防线索引（按编号或关键词检索）                                                           |
| **[extension/README.md](extension/README.md)**                                   | 纸间 Chrome 浏览器扩展使用、分流域名配置与离线包构建指南                                               |
| **[docs/adr/](docs/adr/)**                                                       | 架构决策记录（Architecture Decision Records）                                                          |

---

## 开源协议与致谢

本项目基于 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 开源（详情参阅 [ADR 0034](docs/adr/0034-relicense-to-agpl-3.md)）。感谢以下优秀的开源项目与社区生态：

- [PyMuPDF](https://github.com/pymupdf/PyMuPDF) (AGPL-3.0) by Artifex — 高性能 PDF 图像流无损解包与版面分析
- [JMComic-Crawler-Python](https://github.com/hect0x7/JMComic-Crawler-Python) (MIT) — 禁漫元数据解析与图片反混淆解密参考
- [PicaComic](https://github.com/wgh136/PicaComic) (MIT) by @wgh136 — 哔咔移动端 REST 接口规范、HMAC-SHA256 签名与分流机制参考
- [curl_cffi](https://github.com/lexiforest/curl_cffi) (MIT) — 现代 TLS 指纹模拟与高性能 HTTP 客户端
- [imsearch](https://github.com/lolishinshi/imsearch) (GPL-3.0) by @aloxaf — 二次元局部特征点图片搜索引擎
- [FastAPI](https://fastapi.tiangolo.com/) & [Uvicorn](https://www.uvicorn.org/) — 高性能 Python 异步后端框架
- [Vue.js](https://vuejs.org/) / [VueUse](https://vueuse.org/) / [Pinia](https://pinia.vuejs.org/) — 优雅轻盈的前端生态
- [img-auto-parallax](https://github.com/antfu/img-auto-parallax) (MIT; bundled depth models Apache-2.0) by @antfu — 端侧 WebGPU 图像景深估计与视差 Web Component
- [Vite+](https://viteplus.dev/) — 现代化统一前端工具链

<br />

<div align="center">
  <sub><strong>版权声明</strong>：请仅缓存你有权保存且用于个人学习备份的内容；切勿公开部署或传播盗版内容。</sub>
</div>
