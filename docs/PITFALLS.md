# 错题本与避坑红线（Pitfalls Ledger）

> 纸间核心避坑速查表。按编号或关键词查，不必通读；重构或引入技术时定位对应条目，严禁踩踏红线。

---

### 1. 后端依赖清理与全局权限断层

- **墓碑**：已由 test:py 全链路测试守卫取代，不再单独维护。

### 2. JM 漫画下架 404 容错拦截

- **症状**：输入已下架的 JM 车号时，页面抛出正则匹配异常报 500。
- **根因**：原站重定向至错误页（如 `/error/album_missing`），后端未作下架重定向特征前置嗅探即直接正则提取 HTML。
- **红线**：严禁未经验证对远端 HTML 直接正则提取；必须前置嗅探下架错误页特征并转换为 HTTP 404 友好提示。

### 3. 多章节全局页码单调递增

- **症状**：自建漫画追加画页后翻页跳页、阅读乱序。
- **根因**：局部追加数据仅在章节内局部自增，破坏了全书平铺页码的全局单调递增（Monotonicity）不变量。
- **红线**：多章节漫画追加或重排画页时，必须全量触发全书 `rebuilt_pages` 重排，保持 `ch.start` 与 `page.index` 严格从 1 单调递增，见 AGENTS 不变量 3。

### 4. 服务端路径导入沙箱隔离

- **症状**：服务端路径导入可探测或扫描敏感系统目录（如 `/etc/`、`/root/`）。
- **根因**：直接透传用户物理路径给文件遍历/读取，未做沙箱白名单约束。
- **红线**：严禁未受限的用户输入物理路径直接参与文件 I/O；必须经 `_is_path_allowed()` 白名单校验，严格受限于 `DATA_DIR`、项目根目录与 `ALLOWED_DIRS` 沙箱。

### 5. Vue 3 响应式解包与顶层解构

- **症状**：模板渲染 Composable 变量时显示 `[object Object]` 或失去响应性。
- **根因**：Vue 3 模板自动 unwrap 仅对 `<script setup>` 顶层变量生效，嵌套对象内部 Ref 不自动解包。
- **红线**：严禁向模板传递未在顶层解构的 Composable 包装对象；Composable 返回的 Ref 必须在 `<script setup>` 顶层解构，只解构实际用到的项，见 AGENTS 不变量 4。

### 6. View Transitions 边界与阅读器防抢占

- **症状**：读者在阅读器内快速连续翻页或切话时白屏崩溃（AbortError）。
- **根因**：浏览器全局快照排他，旧 View Transition 尚未决时触发新快照会被底层主动 abort 击穿。
- **红线**：严禁在阅读器内部翻页或切话时调用 `document.startViewTransition`；View Transitions 仅用于跨页面跳转且必须 catch 兜底，页面内过渡用 `<Transition>`，见 AGENTS 不变量 7。

### 7. 硬件图层裁剪（contain: paint 陷阱）

- **症状**：书架卡片 Hover 向上浮动、叠牌倾斜或投影弥散时被容器边界强行裁切，Tooltip 锚定异常或滚动条抖动。
- **根因**：`contain: paint` 或 `content-visibility: auto` 会强行裁切所有超出容器 padding-box 的像素。
- **红线**：严禁在包含 Hover 浮动、叠牌倾斜或弥散投影的卡片上设置 `contain: paint` 或 `content-visibility: auto`；改用 `contain: layout style` 并依托三层防御架构，见 ADR 0018。

### 8. useMemoize 失败缓存残留与参数签名

- **症状**：切页取消请求后再次点击条目，重试永远命中历史异常（如永久报 AbortError）。
- **根因**：VueUse `useMemoize` 默认将 rejected promise 保存在内存池中，导致下游重试持续命中异常结果。
- **红线**：严禁在异步 memoize 函数发生 Promise reject 时残留缓存，必须在 catch 中调用 `.delete(key)` 逐出失败记录，且包装函数必须显式声明完整参数签名。

### 9. 书架切页回源骨架屏闪烁（SWR 保持）

- **症状**：从详情页或阅读器返回书架时，卡片瞬间消失并闪现骨架屏。
- **根因**：切页时无条件重置 `loading = true` 触发 DOM 销毁重绘，破坏了已有数据的视觉连续性。
- **红线**：内存已有书架数据时严禁将 `loading` 置为 true 触发骨架屏；必须采用 SWR 保持旧视图并在后台静默回源更新。

### 10. UI 变体与 Composable 类型契约一致性

- **症状**：调用组件变体（如 `variant="solid"`）导致样式失效或编译报错。
- **根因**：组件 Props 与底层状态机 TS 联合类型脱节，使用了未声明的别名或弃用字段。
- **红线**：严禁在组件调用处书写未在 Props 与 Composable 类型中定义的别名；新增变体必须在组件 Prop 与 Composable TypeScript 联合类型中保持 1:1 严格声明。

### 11. 零伪图标字符与单源字典收敛

- **症状**：图标在不同操作系统字重/基线错位，读屏器将 `'×'` 误读为“乘号”导致无障碍体验崩溃。
- **根因**：在模板中直接使用 Unicode 字符（`'✕'`、`'⋯'`）或散写内联 `<svg>` 代替受控图标。
- **红线**：模板严禁使用文本伪字符或散写内联 `<svg>`；所有图标必须收敛至 `src/components/icons/`（`IconXxx` / `<AppIcon>`），见 AGENTS 不变量 6。

### 12. 零宿主机本地绝对路径（Zero Local Path Leakage）

- **症状**：文档、配置或代码中遗留 `file:///home/...` 等开发者私有绝对路径，他人 clone 或部署时失效泄露。
- **根因**：将宿主机私有文件路径未经相对化直接落盘到受控资产中。
- **红线**：仓库内受控代码与文档严禁写入宿主机绝对路径（含 `file://`）；跨文件引用统一使用相对路径，见 AGENTS 不变量 8。

### 13. 详情页骨架屏与共享封面形变预热

- **症状**：从书架点击卡片进入详情页时闪现全屏灰块骨架屏，共享封面过渡形变（`comic-cover-active`）断裂。
- **根因**：在跨页动画关键帧尚未就绪时全屏切换占位，切断了 View Transition 的图层追踪连续性。
- **红线**：详情接口返回前严禁全屏呈现纯灰骨架屏；必须利用书架已有的 `LibrarySummary` 优先渲染 Hero 头部承接共享封面形变，并搭配 `@pointerenter.once` 意图预热。

### 14. PWA 鉴权端点与离线缓存隔离（API Metadata Cache Ban & IndexedDB User Isolation）

- **症状**：弱网或反代下命中未授权缓存导致馆长权限丢失，或访客意外读取到馆长私密藏书；iOS 添加到主屏幕图标变截图。
- **根因**：Service Worker 错误缓存了状态敏感型 `/api/*` 端点；iOS PWA 缺失标准 180px PNG 根文件。
- **红线**：Service Worker 严禁缓存任何 `/api/` 端点，动态数据离线化必须收敛于受控 IndexedDB 并按 `userId` 分区隔离；必须提供标准 180×180 `apple-touch-icon.png`，见 ADR 0005。

### 15. 后台轮询容错与熔断隔离

- **症状**：后端停机、重启或 401 时，前端定时器高频死循环重试，引发客户端自挂式请求风暴甚至被 WAF 封锁。
- **根因**：未对网络或鉴权报错设置熔断保护，多处轮询实例并发失控。
- **红线**：后台轮询遇到网络异常或 401 报错时严禁盲目静默重试，catch 中必须立即调用 `poll.pause()` 熔断；跨路由轮询必须使用 `createGlobalState` 单例化管理。

### 16. CDN 静态路由别名与穿透防线

- **症状**：公网访问静态媒体跨洋加载缓慢卡顿数十秒，边缘 CDN 强缓存不命中。
- **根因**：静态图片请求采用无扩展名的裸 API 路径（如 `/file`、`/thumbnail`），被 CDN 默认视为动态不可缓存内容。
- **红线**：静态图片与缩略图严禁仅提供裸 API 路由；必须提供带 `.webp` / `.jpg` 扩展名的路由别名并在 CDN 配置静态缓存规则。

### 17. 容器探针日志静音（Noise Suppression）

- **症状**：Kubernetes / TrueNAS 容器控制台每隔几秒狂刷 `/api/health` 200 OK，淹没真实业务异常与审计日志。
- **根因**：高频探活请求走默认 access log 管道输出，缺乏噪声过滤中间件。
- **红线**：严禁心跳探活的 200 流水打满 Uvicorn 控制台；必须通过 `QuietAccessLogFilter` 静音探活日志，并支持 `COMIC_SHELF_ACCESS_LOG=false` 配置彻底消除刷屏。

### 18. SQLite 静态请求写放大与 WAL 单写者锁竞争（Write Amplification in Read Hotpaths）

- **症状**：访客并发阅读预加载图片时，多线程排队争抢 SQLite 写锁触发 `busy_timeout` 与图片加载顿挫。
- **根因**：只读静态资源请求中同步执行数据库写事务（如高频更新 `last_active_at`），击穿 WAL 单写者吞吐上限。
- **红线**：严禁在静态资源读取或高频只读请求路径中无条件同步写数据库；活跃时间等审计字段必须在内存中基于时间与 IP 漂移实施阈值防抖（如 >60s 才落盘一次）。

### 19. 批量并发静态资源误触发令牌桶限流（Rate Limiting False Positives on Bulk Views）

- **症状**：访客进入书架时封面大面积裂图（报 429），管理端名册被误打上“〔 ⚠️ 速率受限 〕”标记。
- **根因**：将针对单连续翻页流的令牌桶限流直接套用于聚合首屏并发请求（50+ 张封面瞬间耗尽 45 突发配额）。
- **红线**：严禁将首屏聚合资源（如书架封面）与单流正文阅读翻页限流绑定在同一突发桶中；正文大图严格限流，聚合视图必须独立解耦或单设预算。

### 20. Check-Then-Act (TOCTOU) 并发穿透配额上限（Deferred Transaction Race Condition）

- **症状**：同一通行证并发多设备登入时，绑定设备总数突破 `max_devices` 配额上限，逃逸淘汰策略与熔断。
- **根因**：SQLite 默认延迟事务（DEFERRED）先查后插未互斥排他，并发线程同时读到未满额状态后双双插入。
- **红线**：并发配额守卫严禁依赖无锁 `SELECT` 做前置断言；进入临界区必须开启 `BEGIN IMMEDIATE` 排他事务或进程互斥锁，确保“查-汰-插”严格原子化。

### 21. 移动端折叠动效与隐藏表单的键盘焦点穿透（A11y Focus Leakage in Collapsible Components）

- **症状**：移动端折叠面板收起后，按 Tab 键光标仍能跳入折叠不可见的输入框中，引发视口异常滚动与失焦。
- **根因**：纯 CSS 高度动画（如 `grid-template-rows: 0fr`）仅在渲染层收缩，内部交互元素仍留在可访问性与 Tab 导航树中。
- **红线**：严禁仅依赖 `height: 0`、`overflow: clip` 或 `opacity: 0` 实现组件折叠；折叠态必须搭配 `visibility: hidden` 与延时过渡，确保收起后彻底剥离 Tab 焦点流。

### 22. 多数据源表单上下文隔离与非相关设置污染（Contextual Settings Leaks Across Import Sources）

- **症状**：切换到「本地自建 / 拆帧」导入时，界面仍暴露「同时缓存全部页面」与「下载并发数」等远端专属选项。
- **根因**：未按数据源 Provider 隔离表单上下文，将远端特定网络选项平铺在通用导入面板中。
- **红线**：跨数据源导入面板严禁暴露非当前 Provider 的配置项；网络并发与预拉取选项必须严格限定在远端 Provider（如 `activeTab === 'jm'`）作用域内。

### 23. 组件拆分真空与 Composable 无脑全量解构（Doc Vacuum & Indiscriminate Destructuring）

- **症状**：组件与 Hook 缺失文档契约致维护黑盒化；解构大量未使用的 Ref 引发 TS6133 警告与模板漏绑。
- **根因**：拆分代码时只做物理搬移而缺失 TSDoc 契约，并在消费层无脑全量解构 Composable 返回值。
- **红线**：严禁裸写无注释的新建/重构 Composable 与组件；消费层必须按需精准解构实际使用的 Ref 与函数，见 AGENTS 不变量 4。

### 24. ARIA 角色属性与无障碍名称规范（ARIA Roles & Accessible Names Mismatch）

- **症状**：读屏器导航识别混乱，Lighthouse / Axe-core 审计抛出 ARIA 角色不匹配或缺少可访问名称错误。
- **根因**：在非交互 `<div>` 挂载 `aria-expanded` / `aria-controls`；进度条角色（`role="progressbar"`）缺失 `aria-label`。
- **红线**：严禁在 generic `<div>` / `<span>` 上挂载控件状态属性，严禁进度条缺失可访问名称；控件状态必须收敛至真实 `<button>`，进度条必须配置 `:aria-label="label"`。

### 25. 静态传输未压缩与初始关键请求链预热污染（Render-Blocking CSS & Eager Prefetch Contamination）

- **症状**：首屏 LCP 与 FCP 严重降速，静态 CSS 未压缩传输且加载瀑布流混入未来视图样式。
- **根因**：FastAPI 未挂载 GZip 压缩中间件；在当前组件 `onMounted` 中同步 `import()` 目标路由 chunk 污染关键请求链。
- **红线**：服务端必须开启 `GZipMiddleware(minimum_size=1000)`；严禁在 `onMounted` 同步预取未来路由，路由预热必须走 `requestIdleCallback` 闲时或意图悬停触发。

### 26. 移动端阅读器高度塌陷与替换元素内生尺寸坍塌（CSS Flex/Grid Basis Collapse & Replaced Element Intrinsic Sizing）

- **症状**：移动端条漫或画页高度塌陷为 28px × 40px 的微缩邮票，悬浮折叠控件遮挡画面。
- **根因**：移动端在 `height: auto` 弹性父级下给 `<img>` 设百分比高度导致 flex-basis 解析为 0；条漫流与分页模式样式混杂。
- **红线**：移动端弹性父级下严禁给替换元素设百分比高度，严禁在阅读器放置遮挡正文的悬浮控件；连续滚动流使用自然流（`width: 100%; height: auto`），工具栏由轻触驱动。

### 27. CSS ScrollTimeline 坐标镜像反转与主线程重排抖动（RTL Scroll Coordinates Inversion & Layout Thrashing in Dual-Track Scroll Architecture）

- **症状**：日漫 RTL 模式下 CSS 进度条从 100% 倒退至 0%；快速滑动时高频读取 DOM 导致严重掉帧卡顿。
- **根因**：RTL 模式下 `scrollLeft` 物理坐标反转却复用了 LTR 关键帧；JS 滚动监听密集读取 `offsetLeft` 触发 Layout Thrashing。
- **红线**：RTL 模式严禁直接复用 LTR 进度条关键帧（必须做镜像反转与 `transform-origin: 100% 50%`）；JS 滚动轨必须通过 `requestAnimationFrame` 调度节流并由 `onScopeDispose` 清理。

### 28. 视口挂载与初次定位时序脱节导致阅读进度重置（DOM Mount Timing & Initial Positioning Failure Under v-if="loading"）

- **症状**：读者点击特定页码进入阅读器时，页面瞬间被重置到第 1 页并冲刷覆盖已有历史记录。
- **根因**：Composable 在 `loading=false` 之前触发 `onLoaded`，受 `v-if="!loading"` 影响此时 DOM 容器尚未挂载，瞬时定位静默失败并以 0 偏移触发滚动保存。
- **红线**：严禁在数据加载 Composable 中将 `loading = false` 延迟到依赖 DOM 的 `onLoaded` 之后；必须恪守“数据就绪 → 解除 loading → 触发 onLoaded/nextTick 瞬时定位”单向流水线。

### 29. PWA Prompt 模式装订更新死锁与 Service Worker controlling 事件缺失兜底（PWA Prompt Mode Update Deadlock & Missing Fallback Reload）

- **症状**：点击 PWA 更新横幅的「立即装订」后，按钮陷入无限旋转动画死锁，页面不刷新。
- **根因**：底层依赖未设超时的 SW `controlling` 事件，在边缘生命周期或缓存状态下事件未触发且业务层缺失超时熔断。
- **红线**：严禁将更新刷新完全押宝于无超时的第三方 SW 事件；必须绑定 `controllerchange` 监听派发 `SKIP_WAITING`，并设立 1.2s 兜底定时器（Fallback Reload）强制重载。

### 30. 后台缓存长任务与前台进度时序竞态（High-Water Mark & Live Cache Lock Race Condition）

- **症状**：预缓存任务完成时，卡片进度条从 100% 突跳回 4% 或归零，几百毫秒后才恢复。
- **根因**：后台任务结束时先解封了实时状态锁，而全量快照尚未回源更新落地，视图瞬间回退到旧快照。
- **红线**：后台任务从运行列表消失时严禁立即释放前端实时缓存锁；必须先执行 `loadItems(true)` 同步权威快照再解封，轮询中引入 `Math.max(cached, prevMax)` 高水位单调递增防护。

### 31. Uvicorn StatReload 全仓扫描假死与轮询无锁导致浏览器 Socket 连接池耗尽（Uvicorn StatReload Scan Deadlock & Browser 6-Socket Starvation）

- **症状**：开发服务频繁卡死不热更；网络面板接口全部挂起为 `(待处理)`，后续全站请求彻底瘫痪。
- **根因**：Uvicorn 裸跑 `StatReload` 扫描 30,000+ 文件致 CPU 跑满；前端轮询定时器无重入锁，请求堆积耗尽浏览器单域名 6 个 Socket 连接池且原生 `fetch` 无超时。
- **红线**：Uvicorn 严禁裸跑全仓 StatReload（必须配置 `watchfiles` 与排除目录）；前端异步轮询必须挂载 `isPolling` 互斥锁与 `AbortController`，全局请求统一封装 15s 超时控制。

### 32. 盒模型伪元素导致浮层误触滚动条与尖角装饰裁切（Pseudo-Element Scrollbar Leakage & Arrow Clipping）

- **症状**：气泡浮层仅 1~2 行短文本却常驻垂直滚动条，外部指示小三角箭头被截断消失。
- **根因**：指示三角与安全桥等绝对定位伪元素产生盒外溢出，根容器声明 `overflow-y: auto` 导致误判溢出并裁切几何装饰。
- **红线**：严禁在包含外置伪元素（小三角/安全桥）的浮层根容器直接设置 `overflow: auto`；根容器必须保持 `overflow: visible; padding: 0`，滚动与内边距下沉至内层 `.tooltip__content`。

### 33. CSS Anchor 碰撞翻转与静态类名脱节导致指示箭头指错方向（Anchor Inline-Flip & Desynced Arrow Alignment）

- **症状**：在屏幕边缘悬停时，浮层因空间不足翻转至对侧，但指示小三角仍停在原侧导致指错目标。
- **根因**：CSS Anchor Positioning 触发 `flip-inline` 翻转时，Vue 模板静态绑定 `props.align`，使得小三角样式与底层实际物理对齐脱节。
- **红线**：严禁为支持 CSS Anchor 自动翻转的浮层小三角绑定静态对齐类名；必须通过动态状态监听或纯 CSS 锚定属性感知翻转，保持箭头对齐几何自洽。

### 34. 路由历史栈污染与子视图层级回退混淆（Up Navigation vs History Back Loop）

- **症状**：在漫画子视图（章节/阅读器）点击返回父详情后，再点返回书库又弹回子视图，陷入回退死循环。
- **根因**：向上层级返回误用 `router.push` 累加历史栈条目，导致浏览器历史栈与逻辑层级树倒置。
- **红线**：层级向上返回严禁盲目 `router.push` 累加历史；子详情返回父详情依据 `history.state.back` 感知出栈或 replace 兜底，沉浸阅读退出统一 replace，父级返回需带下级路由防卫。

### 35. 长篇未缓存作品的无休止轮询空转（Job-driven Polling Guard）

- **症状**：打开数千页未缓存漫画详情页，无任何下载任务时浏览器仍每秒轮询 `/cache` 跑满 CPU。
- **根因**：将 `cached < total` 单纯作为轮询触发条件，缺乏后台活跃任务检测。
- **红线**：严禁仅凭页码未满开启无休止自动轮询；轮询必须严格由活跃任务（`job.running === true`）驱动，无任务时立即暂停，见 ADR 0010。

### 36. 盲从 IDE 警告双写未熟 CSS 属性与前缀级联倒置（Vendor-Prefix False Alarms & Cascade Inversion）

- **症状**：标准属性被遗留前缀语法反向覆盖，移动端产生滚动兼容怪异问题。
- **根因**：盲从 IDE 提示双写未 Baseline 的标准属性（如 `line-clamp`），或在 CSS 规则块中将标准属性写在 `-webkit-` 前缀之前。
- **红线**：严禁盲从 IDE 提示提前双写未成熟标准属性；多浏览器前缀必须严格恪守“前缀在前、标准在后”级联顺序，文本截断收敛至 `<AppTextClamp>`。

### 37. 单话离线画页缓存误标与非连续页码污染（Chapter-Scoped Cache Page Index Pollution）

- **症状**：缓存第 3 话时，第 1 话画页角标虚假亮起，第 3 话进度纹丝不动。
- **根因**：单话缓存误复用全书从第 1 页开始的全局阈值 `p.index <= progress.cached` 计算就地状态。
- **红线**：单话按需缓存严禁使用全局页码阈值更新状态；必须识别 `job.chapter_id` 并限定在该话物理页码区间（`p.chapter === ch.id`）精确标记，任务完成触发静默对账。

### 38. 误将跨路由持久状态置于 `<script setup>` 实例闭包内（`<script setup>` State Persistence Trap）

- **症状**：离开页面（如进入单话或阅读器）再返回时，详情页折叠计数和滚动位置被重置归零。
- **根因**：将跨路由需要记忆的状态声明在 `<script setup>` 顶层变量中，路由切换销毁组件实例导致状态丢失。
- **红线**：严禁在 `<script setup>` 实例闭包内声明需要跨路由存活的持久状态；跨路由/跨实例状态必须提升至独立的 Composable / Store 模块顶层单例。

### 39. 原生 `<dialog>` 顶层浮层陷阱与 CSS 覆盖（Top Layer & User-Agent Stylesheet Collision）

- **症状**：弹窗默认关闭状态下被全屏透明遮罩拦截全部鼠标点击，交互瘫痪；弹窗关闭时生硬黑屏闪烁。
- **根因**：移除了 `v-if="open"` 导致未打开的 dialog 被 CSS 类赋予 `display: grid`；`dialog::backdrop` 作为独立 Top Layer 盒脱离 Vue 过渡动画。
- **红线**：原生 `<dialog>` 模态窗必须配合 `<dialog v-if="open">` 保持物理隔离与 `<Teleport to="body">`；`::backdrop` 保持透明，视觉遮罩交由内部元素配合 `<Transition>` 过渡。

### 40. HTML Invoker Commands API 与 Click 冒泡的双重触发冲突（Invoker Commands & Bubble Race）

- **症状**：点击带有 `commandfor` 的按钮时弹窗闪退或无反应；点击关闭按钮直接掐断离场过渡。
- **根因**：浏览器原生派发 `CommandEvent` 的同时 `click` 事件向上冒泡，外层 `@click` 重复执行 `toggle()` 造成状态二次翻转；原生关闭直接抹去 `open` 破坏 Vue Transition。
- **红线**：带有 `commandfor` 的触发器严禁外层 click 重复执行手写 toggle；`<dialog>` 的 `@command` 事件必须调用 `preventDefault()` 接管关闭，由响应式变量驱动过渡离场。

### 41. PWA 预缓存动态多媒体资产泄漏与虚拟模块隔离（Precache Media Bloat & Virtual Module Isolation）

- **症状**：PWA App Shell 静态预缓存从 ~900KB 暴涨至近 10MB，首屏网络严重受阻且浪费流量。
- **根因**：使用 `import.meta.glob('/public/...')` 扫描 public 动态多媒体（动图/大插画），被 VitePWA Workbox 探测为工程依赖并纳入核心预缓存清单。
- **红线**：严禁对 `public/` 下的大体积多媒体或动态插画使用 `import.meta.glob`；必须通过虚拟模块输出纯文本路径数组，静态预缓存排除动态媒体，改为运行时按需 CacheFirst 缓存。

### 42. iOS WebKit 针对 Web App Manifest 凭据限制（iOS PWA Manifest Credential Drop）

- **症状**：iOS Safari 点击「添加到主屏幕」不识别 PWA，仅生成普通网页快捷方式且无法以独立 Standalone 模式启动。
- **根因**：在 Manifest 链接上配置了 `crossorigin="use-credentials"`，iOS WebKit 判定需同源凭据而直接静默丢弃该 Manifest 响应。
- **红线**：无跨域认证诉求的 Web App Manifest 严禁配置 `useCredentials: true`；保持公开无凭据获取，并在 viewport 补充 `viewport-fit=cover` 适配安全边距。

### 43. Service Worker 活跃连接阻断与浏览器缓存重置竞态（SW Active Connection & Storage Teardown Race）

- **症状**：点击“清空离线缓存”后操作无限挂起或界面看似没被清空。
- **根因**：运行中的 SW 或并发请求持有 open 连接导致 `indexedDB.deleteDatabase()` 永久 blocked；注销 SW 后未刷新页面导致挂载的图片重新触发缓存写入。
- **红线**：重置环境严禁直接裸调整库删除；局部清理清空目标 objectStore，全局重置需解绑注销 SW、清理 CacheStorage 并设立 600ms 定时器强制 `window.location.reload()` 斩断幽灵线程。

### 44. Vite 虚拟模块在 load() 钩子误调 this.addWatchFile 触发目录导入解析崩溃（Vite Virtual Module addWatchFile Directory Panic）

- **症状**：Vite 开发服务器启动或编译时崩溃，报 `Failed to resolve import ".../public" from virtual module`。
- **根因**：在虚拟模块的 `load()` 钩子中对目录调用 `this.addWatchFile(dir)`，Vite 的 import-analysis 插件将其推入依赖并错误尝试将其作为 JS 模块解析。
- **红线**：严禁在 Vite 插件 `load()` 或 `transform()` 钩子中对目录或静态资源调用 `this.addWatchFile()`；目录或非模块文件的变更监听必须收敛到 `configureServer` 利用 `server.watcher` 处理。

### 45. 现代异步 API 认知误区与宏任务错误逃逸（Promise.try & Promise.withResolvers Invariants）

- **症状**：宏任务异常未被捕获击穿主事件循环；超时竞态定时器未被回收导致内存泄漏与无意义唤醒。
- **根因**：误以为 `Promise.try` 能捕获脱离执行栈的宏任务（`setTimeout`）抛错；误以为 `Promise.withResolvers` settle 后不需要清理竞争定时器。
- **红线**：严禁在未包裹 Promise 的宏任务中依赖 `Promise.try` 兜底；配合 `Promise.withResolvers` 的超时定时器在 settled 时必须显式 `clearTimeout`，严禁在生产引入 TC39 Stage 1-2 非标转译。

### 46. 现代 AbortSignal 认知误区与不可撤销定时器隐患（AbortSignal.timeout vs Managed AbortController）

- **症状**：高频搜索或切页时事件循环堆积大量未触发的悬空定时器，阻碍垃圾回收并引起连接竞争。
- **根因**：`AbortSignal.timeout()` 不提供提前取消机制，即便请求毫秒级完成，底层系统定时器仍会挂满设定时长；向 `AbortSignal.any()` 传入非 Signal 对象抛出 TypeError。
- **红线**：高频并发短生命周期 RPC 严禁裸用 `AbortSignal.timeout()`；必须采用受控的 `AbortController` + `setTimeout` 并在 `finally` 显式清除定时器，给 `AbortSignal.any` 传参前需做类型校验。

### 47. 前端 CacheStorage 存储配额“逆向减法归因”与首部抽样偏差陷阱（CacheStorage Subtraction Attribution & Head Sampling Bias）

- **症状**：缓存统计页面误报“纸间核心资产”膨胀至数十兆，画页缓存体积被严重低估 50+ MB。
- **根因**：从固定前 40 项小缩略图顺序抽样估算全量画页产生严重偏差；用全库总占用减去抽样画页逆向推导核心资产，导致剩余画页占用全被误算给 App Shell。
- **红线**：严禁使用 `total - sampled` 逆向推算核心资产，严禁在异质媒体缓存上使用顺序头部抽样；必须直接度量 `workbox-precache` 真实 App Shell 体积，逆向推导画页并纳管所有 Runtime 媒体桶。

### 48. 长列表与画卷收折中的“无限滚动失控”与“遮罩幽灵焦点”陷阱（Runaway Infinite Scroll & Ghost Focus Anti-Pattern）

- **症状**：长列表快速滚动时瞬间挂载数百个 DOM 节点导致掉帧卡死；遮罩盖住末尾卡片导致键盘与读屏器聚焦到不可见链接。
- **根因**：无节制挂载 `useIntersectionObserver` 贪婪追加；试图用纯 CSS 遮罩伪造收折而未真正剥离 DOM 与焦点流。
- **红线**：长列表严禁无脑挂载长距离无限滚动哨兵，严禁在功能性卡片上覆盖半透明遮罩产生幽灵焦点；必须实行受控虚拟分批切片（JS 控 DOM），溢出提示使用独立尾格并提供平滑滚顶收起出口。

### 49. View Transition 异步更新回调跳过引发的 Promise 永久悬空挂起陷阱（ViewTransition Update Callback Skip & Hanging Promise）

- **症状**：后台标签页或频繁切换路由时，页面导航被永久卡死，外部 `await` 永远无法完成。
- **根因**：后台非激活或过渡被抢占时，浏览器直接让 View Transition 报错并跳过执行传入的 `updateCallback`，导致依赖其触发的外部 Promise 永久处于 Pending 状态。
- **红线**：严禁假设 `document.startViewTransition(cb)` 的回调必然会执行；必须在 `updateCallbackDone` 与 `finished` 的 catch 阶段设置兜底拦截，未执行时立即降级执行状态更新并兑现 Promise。

### 50. 阅读器末页完结标记在同路由组件复用下的状态泄漏陷阱（Reader End-of-Book State Leak on Route Component Reuse）

- **症状**：连续阅读时，读完第二部作品后滑动至末页，完结标记不再触发，无法自动沉底归档。
- **根因**：同路由切书时 Vue 原地复用组件实例，末页防抖标记 `hasTriggeredCompleted` 留在闭包中永久为 true，未被销毁重置。
- **红线**：严禁在依赖局部一次性状态的视图组件中忽略 `:key` 隔离；滚动视口内末页卡片必须绑定 `:key="`${source}/${sourceId}`"` 强制切书时重置生命周期。

### 51. 阅览室沉浸式暗室背景与浅色全局控件的对比度碰撞陷阱（Reader Dark Room & Light Global Controls Contrast Collision）

- **症状**：阅读器暗室中幽灵按钮如同隐形，深色文字叠在纯黑背景上无法看清操作。
- **根因**：固定纯黑背景（`#0d0e0c`）的阅读器直接复用了继承浅色主题的前景文字（`--ink-0`），对比度击穿 WCAG 4.5:1 底线。
- **红线**：暗室环境严禁直接复用全局浅色前景变量与按钮样式；文字必须统一使用 `--reader-ink`，底板边框采用 `--reader-surface-strong`，按钮显式声明 `:focus-visible` 焦点环。

### 52. 多行文本截断在首屏批量挂载下的强制同步重排死锁（Forced Reflow & Layout Thrashing in Clamped Lists）

- **症状**：书架批量挂载卡片时主线程阻塞数十毫秒，首屏渲染严重掉帧（DevTools 红色长任务警告）。
- **根因**：组件在 `onMounted` / `nextTick` 中密集同步读取被 `line-clamp` 截断元素的 `scrollHeight` 与 `clientHeight` 触发 Forced Reflow。
- **红线**：严禁在组件初始化生命周期同步读取 DOM 几何排版属性提前探测截断；排版测量必须严格推迟至读者意图交互时刻（JIT 纯按需测量），生命周期内禁止全局 ResizeObserver 轮询。

### 53. 动态图片转码中的惊群效应与 HTTP 内容协商缓存污染陷阱（Thundering Herd & HTTP Content Negotiation Poisoning in Dynamic Image Transcoding）

- **症状**：并发请求同一图片时 CPU 和 I/O 尖峰；不支持 WebP 的客户端从共享代理/CDN 拿到无法解码的损坏图片；资源缺失误报 502。
- **根因**：锁外并发执行 Pillow 转码引发惊群；透明内容协商响应缺少 `Vary: Accept` 导致 CDN 缓存单一副本；源文件不存在粗暴映射为 502。
- **红线**：动态转码必须采用 Double-Checked Locking 互斥收敛，内容协商响应必须带 `Vary: Accept`，源文件缺失必须精准返回 404，见 ADR 0012。

### 54. 反向代理资产强缓存覆盖与 Cloudflare 边缘 Service Worker 换届死锁陷阱（Reverse Proxy Cache Assets & Edge SW Stale Deadlock）

- **症状**：反代开启 Cache Assets 或 Cloudflare 缓存带 TTL 的 sw.js/manifest，导致客户端长期获取旧版 SW，内嵌预缓存资源 404 且新旧版本换届死锁。
- **根因**：反向代理全局强缓存覆盖了应用层 no-cache 标头；Cloudflare Bot 挑战未豁免 PWA 入口导致后台静默 fetch 报 403。
- **红线**：严禁在反代网关全局开启 Cache Assets；SW/Manifest 必须由应用层直发 no-cache；Cloudflare 必须配置 Bypass Cache 与 WAF 白名单放行 /sw.js 与 /manifest.webmanifest，避免后台静默拉取被 403 阻断。

### 55. Cloudflare 免费版 Vary 忽略与边缘缓存越权穿透陷阱（Cloudflare Free Vary Ignored & Edge Cache Auth Bypass）

- **症状**：客户端发了 WebP 请求仍收到旧 JPEG 格式；外部未登录访客直接敲入图片 URL 可绕过鉴权直接命中 CDN 边缘缓存获取私有图片。
- **根因**：Cloudflare Free 边缘忽略 `Vary: Accept`；边缘缓存配置后未对未授权请求实施边缘前置阻断，完全绕过源站鉴权。
- **红线**：严禁依赖 Vary: Accept 做公共 CDN 透明格式协商（前端需使用显式 `.webp` 后缀）；CDN Anycast 边缘必须配置 WAF 鉴权门禁（无凭证 Cookie 直接 403），见 ADR 0012。

### 56. Cloudflare Under Attack 常态化质询与 WAF 鉴权门禁逻辑反转陷阱（Cloudflare IUAM Challenge & WAF Auth Gate Inversion）

- **症状**：已登录合法读者在后台非交互 fetch 时频繁遭遇 403 Forbidden 瘫痪；或配置 WAF 规则后反向阻断已登录用户。
- **根因**：常态开启 Under Attack 模式导致后台无 UI 的 fetch 无法通过 JS 质询；图形化配置 WAF 门禁时漏配逻辑非（`not`）造成条件反转。
- **红线**：严禁常态开启 Under Attack 模式；若需高防必须配置已登录读者凭证豁免规则（Skip 安全级别）；媒体 WAF 门禁表达式必须核对逻辑非（`not (cookie contains ...)`），质询期延长至 1 个月。

### 57. Nginx 反代网关源站 IP 白名单与 Real-IP 变量覆盖误杀陷阱（Nginx Real-IP Overwrite & Origin Access Control Trap）

- **症状**：在 Nginx 配置了 Cloudflare IP 白名单后，全站所有合法正常读者均被全量阻断为 403 Forbidden。
- **根因**：配置 `real_ip_header CF-Connecting-IP` 后，`$remote_addr` 被重写为客户端真实公网 IP，白名单拿着客户端 IP 比对 Cloudflare 网段必然失败。
- **红线**：启用 Real-IP 穿透的网关严禁使用基于 `$remote_addr` 的 `allow/deny` 指令限制 CDN 回源；必须改用 Cloudflare Transform Rules 注入私有通信密钥（`X-Origin-Secret`），网关核验标头准入。

### 58. 微件胶囊散落手写与无障碍按压态断层（Universal Chip & Polymorphic ARIA Trap）

- **症状**：标签胶囊内边距字阶视觉漂移，读屏器无法感知开关按压状态，点击删除按钮误触发卡片跳转。
- **根因**：在各组件中手动散写 `<button class="chip">` 或 `<span class="tag-chip">`，漏标 `:aria-pressed` 且未拦截删除事件冒泡。
- **红线**：严禁在业务组件散落手写原生 chip/tag 胶囊；统一使用多态组件 `AppChip`，展示场景自适应输出 `<span>`，交互场景输出带焦点环与 `:aria-pressed` 的 `<button>`，删除内建冒泡拦截。

### 59. 代理穿透与出站下载下的 SSRF 预解析与 GFW 超时死锁陷阱（Proxy-Aware SSRF & GFW DNS Deadlock）

- **症状**：配置了上游代理下载外部漫画时，每个页面卡死 80+ 秒系统 DNS 超时，工作池彻底瘫痪。
- **根因**：出站请求为了防 SSRF 在本地同步调用 `socket.getaddrinfo`，在大陆境内网络受 DNS 污染阻塞，破坏了代理端远端解析机制。
- **红线**：在依赖上游网络代理的场景下严禁在本地同步执行 `socket.getaddrinfo()` 预探测；改用字面量 IP 私网过滤 + 官方 CDN 根域白名单后缀校验 + 内网镜像显式声明防护。

### 60. 上游拦截响应伪装合法图片与文件魔数防御陷阱（Upstream WAF Disguise & Magic Bytes Trap）

- **症状**：下载的画页在阅读器中裂图，以图搜图或 Pillow 提取特征时抛出 `UnidentifiedImageError` 引发批处理崩溃。
- **根因**：仅凭 HTTP 200 和 `len >= 100` 判断图片成功，上游 WAF 返回的人机验证 HTML 或 JSON 报文被直接命名为 `.jpg` 落盘。
- **红线**：严禁仅凭响应长度或 HTTP 状态假定图像合法直接落盘；写入磁盘前必须严格检查二进制文件前导魔数（Magic Bytes：JPEG/PNG/WebP/GIF/AVIF），不符立即故障转移或报错回滚。

### 61. 短篇画卷封面越界与动态收敛陷阱（Dynamic Cover Count Convergence Trap）

- **症状**：收录 1~2 页短篇漫画时，控制台持续爆出第 3、4 张封面 404/500 报错与破图。
- **根因**：Provider 盲目将固定常量 `COVER_COUNT=4` 写入元数据，请求封面时索引越界超出实际总画页数。
- **红线**：严禁在 Provider 中为 `ComicMeta.cover_count` 直接赋予未经边界收敛的全局常量；必须动态收敛为 `cover_count = min(COVER_COUNT, total_page_count) if total_page_count else COVER_COUNT`。

### 62. 哔咔移动端 REST 接口 Query 参数签名遗漏与假成功静默截断陷阱（PicAcg HMAC Query Stripping & Silent Truncation Trap）

- **症状**：哔咔分卷与画页列表在第一页被误判为空并截断，导致全书 `page_count: 0`、`chapters: []` 坏档且无法预缓存封面。
- **根因**：哔咔 REST API HMAC 签名强制要求相对 URI 保留 Query 字符串，剥离后服务端静默返回 200 无 data 假成功。
- **红线**：计算哔咔 HMAC 签名严禁剥离 Query 字符串；导入时校验 `page_count > 0`，遇坏档穿透缓存触发回源重拉自愈，见 ADR 0013。

### 63. 章节子路由缓存脱节与缩略图静默落盘感知失效（Chapter Subroute Cache Disconnect & Thumbnail-Implied Page Caching Trap）

- **症状**：章节子路由中缩略图已渲染但徽标卡在“待缓存”，单话缓存结束后状态不自动收敛。
- **根因**：缩略图暗中落盘未向上通知；`api.detail` 命中 `useMemoize` 陈旧缓存；子路由误用全书轮询而非单话轮询。
- **红线**：严禁在章节子路由调用全书缓存轮询；缩略图加载感知需向上冒泡更新内存状态；单话缓存完成后必须通过 `bypassCache` 穿透并逐出 `memoizedDetail`。

### 64. 3D 变换下卡片视口投影尺寸缩放与 Scroll-Snap 吸附回弹陷阱 (3D Transform Bounding Box & Scroll-Snap Spring-back Trap)

- **症状**：带有 3D 旋转透视的轮播图中，点击翻页卡片未切换，连续点击才跳动，出现回弹假死。
- **根因**：使用 `getBoundingClientRect().width` 读取首张卡片时获取到的是透视压缩后的投影宽度，计算的步长小于相邻卡片间距，位移未能跨过 CSS scroll-snap 吸附中位线被强行回弹。
- **红线**：严禁在带有 CSS 3D 变换的轮播项上使用 `getBoundingClientRect()` 计算滚动步长；必须基于不受变换影响的排版属性（`offsetLeft + offsetWidth / 2`）结合原生 `scrollIntoView({ inline: 'center' })` 定位。

### 65. 详情页返回参数丢弃与折叠批次基线污染陷阱 (Router Query Stripping & Pagination Baseline Pollution Trap)

- **症状**：详情页返回书架时分馆与搜索参数全部丢失，滚动位置重置；折叠面板“收整”按钮失效或无法收回初始 12 条。
- **根因**：返回按钮硬编码无参 `router.replace({ name: 'library' })`；将列表恢复条数（如 24）直接赋给 `initialStep` 污染了基础收整基线。
- **红线**：详情页返回按钮严禁硬编码无参 replace，优先检测 `history.state?.back` 调用 `router.back()`；`usePaginationFold` 必须将挂载初态切片与折叠收起基线彻底解耦。

### 66. 常驻 SSE 长连接挂起与挂机任务被 `useIdle` 误切断陷阱 (Persistent SSE Idle Hanging & Premature Idle Teardown Trap)

- **症状**：网络面板持续挂起 pending 长连接；挂机长耗时下载（>10 分钟）因无操作被 `useIdle` 意外掐断导致丢失事件。
- **根因**：全站默认常驻 `/api/events/stream`；未将连接生命周期与后台任务状态解耦，被前端空闲检测误切断。
- **红线**：严禁前端默认常开 SSE 长连接；长连接必须由后台活跃任务按需拉起并于任务归零后 5 秒防抖熔断，严禁使用盲目超时的 `useIdle`，见 ADR 0009。

### 67. 标签托盘高度重排冲击波与卡片常驻合成图层踩踏陷阱（Tag Tray Reflow Blast Radius & Resident VT Layer Trap）

- **症状**：展开次级标签筛选时卡片连续位移穿过吸顶毛玻璃与水印背景，引发 GPU 合成雪崩与严重掉帧假死。
- **根因**：流式布局中使用 CSS 高度过渡动效推挤海量复杂卡片，导致逐帧强制重排与全屏滤镜重绘。
- **红线**：严禁在海量卡片主干流中使用高度过渡展开次级标签；标签收纳统一收敛为基于 Popover API + Anchor Positioning 的顶层气泡浮层（`AppPopover`），吸顶栏增加 `isolation: isolate`。

### 68. 条漫切片腰斩与阅读器行内装订页脚冲突（Inlined Page Footer vs Webtoon Slices）

- **症状**：连续切片条漫在画面中间被插入页脚外边距与单页投影腰斩切断；视网膜屏接缝处漏出 0.5px 微缝。
- **根因**：对无缝条漫套用了传统分页漫画的行内页脚和单页尺寸规则；非首图未作亚像素微咬合。
- **红线**：连续条漫模式严禁插入占文档流高度的行内页脚、投影或外边距；状态机必须锁定单列全宽并移除行内页脚，改用悬浮胶囊指示，非首图施加 `margin-top: -1px` 消除接缝。

### 69. 单本作品偏好反向污染全局基线与无界字典膨胀陷阱（Per-Comic Preference Bleed & LocalStorage Bloat Trap）

- **症状**：打开单本条漫自适应设置后，后续打开的所有普通日漫都被强制变异为条漫模式；切换作品遗留上一本排版脏状态。
- **根因**：单本独立偏好写回了全局默认持久化配置；切书时未以全局基线重置共享响应式单例；存储字典未设容量上限。
- **红线**：严禁在活跃作品上下文内修改全局默认持久化存储；切换作品必须以全局配置为真理源重置单例，单本覆盖字典配置 `MAX_OVERRIDES = 100` 实施 LRU 淘汰并保持双轨可见。

### 70. 万级分页偏移跳跃、以图搜图历史断层与全量展开虚假触底陷阱 (Paginated Library Offset-Mismatch, Visual Search Amnesia & Pseudo-Unfold Trap)

- **症状**：展开全部时中间藏书被跳过；以图搜图命中历史藏书却被前端过滤显示“暂无匹配”；完成条与折叠卡矛盾并发渲染甚至 OOM 崩溃。
- **根因**：分页仅靠 `(page - 1) * page_size` 计算致基数跳跃；前端内存仅有首屏无法承接服务端向量检索结果；展开数量基于推测导致提前归零且无显存上限。
- **红线**：严禁流式追加仅靠 `page * page_size` 计算偏移（需解耦显式 `offset`）；向量搜图必须直通服务端定向检索；展开全部必须设置安全上限（如 240 本）并基于实际 DOM 长度计算剩余。

### 71. 同路由 Query 强制滚顶与流式分页失步假死陷阱 (Same-Path Scroll Reset & Frozen Stream Append Trap)

- **症状**：书架切换分类胶囊或筛选时视口被暴力拉回顶部；流式追加第 2 页后 DOM 展现卡在第 24 本不加载新卡片。
- **根因**：Vue Router `scrollBehavior` 对非后退导航默认 `{ top: 0 }`；`watch(items)` 未识别增量追加主动顺延 `visibleCount`。
- **红线**：同路由仅 query/hash 变更时必须阻止滚顶（`if (to.path === from.path) return false`）；数据源增量扩展时必须识别并自适应展开新切片。

### 72. DOM 属性子串匹配误伤与 iOS PWA 桌面图标漂移陷阱 (Attribute Substring Selector Collisions & Apple Touch Icon Mutation Trap)

- **症状**：iOS 添加到主屏幕图标随刷新随机变化为看板娘，甚至桌面图标变白块或退化为网页截图。
- **根因**：使用 `link[rel*='icon']` 模糊子串选择器更新 Favicon 时，误伤并动态覆写了 iOS 专用的 `<link rel="apple-touch-icon">`。
- **红线**：严禁使用 `link[rel*='icon']` 模糊子串选择器；动态 Favicon 严格限定为 `link[rel='icon']:not([sizes]), link[rel='shortcut icon']`，`apple-touch-icon.png` 必须保持绝对静态与 PNG 规范。

### 73. 局部状态隔离引起的全局基线死锁与不透明选择反模式（Isolated Override Deadlock & Opaque Scope Anti-Pattern）

- **症状**：阅读器内修改设置永远只作用于单本作品，全局默认基线变成不可见、不可修改的死锁黑盒，存量脏配置无法自愈。
- **根因**：为防止污染全局而将设置面板入口单向降级为单本覆盖，缺失全局修改入口。
- **红线**：严禁在未提供全局配置入口的情况下将设置单向降级为作品专属覆盖；面板必须采用「本作偏好 / 全局默认」双轨制透明公开，支持即改即分离与存量基线自愈。

### 74. 页面导航挂起死锁与执行上下文销毁竞争陷阱 (Navigation Deadlock & Context Race Trap)

- **症状**：自动化驱动本地 SPA 页面跳转时工具调用挂起死锁，直至协议超时（180s）才中断。
- **根因**：页面导航工具底层在 SPA 上下文急剧销毁与重建时等待 DOM 稳定与 load 事件，在 PWA/HMR 环境下极易陷入死锁。
- **红线**：严禁对本地带 PWA/HMR 的 SPA 页面直接调用自带 DOM 观察等待的页面导航工具；改用脚本执行工具驱动 `window.location.href` 原生跳转，页面就绪后再触发性能追踪。

### 75. View Transitions 跨页前进推进时，Vue Router 的 scrollToPosition 诱发全量 DOM 强制同步重排（View Transitions Forward Nav & Vue Router scrollToPosition Forced Reflow）

- **症状**：从书架点击漫画进入详情页时产生 130~210ms 严重顿挫与掉帧。
- **根因**：Blink 准备截取 `::view-transition-new(root)` 快照时，Vue Router 后置微任务触发 `scrollToPosition` 迫使 Blink 对整棵新 DOM 树执行 Forced Reflow。
- **红线**：跨页前进推进严禁在后置微任务中触发滚动重置；必须在过渡捕获间隙瞬时重置视口（`window.scrollTo({ top: 0, behavior: 'instant' })`），`scrollBehavior` 检测标记直接返回 false 短路。

### 76. Vue <TransitionGroup> 的 FLIP 算法与内部 Render 测量在多节点列表重排时引发连环 Forced Reflow

- **症状**：书架加载 48~~120 本漫画后切换分类/筛选条件，主线程出现 30~~168ms 的 Forced Reflow 阻塞，高刷屏连环掉帧。
- **根因**：Vue `<TransitionGroupImpl>` 渲染时无条件遍历所有子节点调用 `getBoundingClientRect` 测算 FLIP 位置，大量节点离场时密集调用 `getComputedStyle` 查询过渡时长，交错触发 Layout Thrashing。详见 [ADR 0014](docs/adr/0014-view-transitions-boundaries-and-shelf-flip-decoupling.md)。
- **红线**：长列表或动态卡片网格（`comic-grid`、`page-grid`、`chapter-grid`）严禁使用 `<TransitionGroup>`；一律回归原生 `<div>` 配合 CSS `@starting-style` 由 GPU 合成器接管入场，由 `scripts/detect-perf.mjs` 门禁规则拦截。

### 77. 多态按钮覆盖 role="button" 引发的无障碍与 Space 键滚动冲突，及微型哨兵污染弹性布局间距陷阱

- **症状**：多态跳转链接被读屏器误报为按钮且按空格无法跳转反而引发页面滚动；Flex 工具栏边界对齐因滚动检测哨兵被推开 16px；阅读偏好设置刷新后静默丢失。
- **根因**：底层跳转链接强加 `role="button"` 破坏原生链接语义且不响应 Space 键；Flex 容器在 1px 哨兵与首尾元素间自动注入 `gap`；单本覆盖与全局基准双轨持久化漏序列化 `autoTurn` 等子字段。
- **红线**：跨页导航的 `<RouterLink>`/`<a>` 严禁赋 `role="button"`；滚动检测哨兵必须用负边距（`calc(-1 * var(--space-4) - 1px)`）完全抵消 Flex gap；单本覆盖与全局基线字段在序列化与互斥锁上必须保持 100% 结构对称。

### 78. HTML-in-Canvas 列表卡片反模式

- **墓碑**：HTML-in-Canvas 列表已删除，由标准 DOM 列表与 canvasProbe 取代。

### 79. SQLite FTS5 台词全文检索幽灵索引、访客隐藏漫画泄漏与多章节页码偏移陷阱

- **症状**：搜出已删除/更新漫画的失效台词；访客意外搜出未公开或隐藏藏书的对白；点击搜索结果跳转阅读器时分卷画页页码错位。
- **根因**：删书或重订时未原子清理 `comic_dialogues_fts`；访客过滤条件在未入库索引（`ci.source IS NULL`）时被 `COALESCE` 误判为公开；分卷 OCR 伴生文件的章内相对页码未折算为全书全局页码。详见 [ADR 0017](docs/adr/0017-comic-dialogue-fts-and-bubble-overlay.md)。
- **红线**：删除/重订漫画必须级联清理 FTS 虚拟表；访客过滤必须双重断言 `ci.source IS NOT NULL AND hidden_from_guest = 0`；多章节台词页码必须由 `sync_comic_dialogues` 读取 `album.json` 映射为全书单调递增全局页号（`1..page_count`）。

### 80. 漫画画页气泡高亮定位的 Letterbox 黑边漂移、Flex 高度传递失效与坐标自适应归一化陷阱

- **症状**：翻页模式下分镜气泡高亮框相对画面下坠 25%~30% 或受黑边影响偏移；慢网下底图未加载完呼吸动画提前播完；顶部边缘气泡徽标被视口截断。
- **根因**：高亮层挂在含 Letterbox 的外层容器，且嵌套 frame 未设明确高/宽高比导致 `img` 的 `max-height: 100%` 退化溢出；在 `!imageReady` 时提前触发呼吸动画；OCR 坐标系存在 0..1000/0..100 标度混杂或未防溢出。详见 [ADR 0017](docs/adr/0017-comic-dialogue-fts-and-bubble-overlay.md)。
- **红线**：高亮覆盖层严禁挂在含黑边的自适应容器上，画页容器必须锁定图片真实宽高比（`:style="{ aspectRatio: naturalRatio }"`）；底图就绪（`imageReady`）前严禁激活呼吸脉冲动效；坐标必须经 `parseBubbleBox` 归一化钳位 [0, 1]，边缘提示徽标自适应翻转方向。

### 81. 前台搜索栏双重意图冲突、破坏性空状态劫持与 Combobox 视口盲航陷阱

- **症状**：在书架搜索书名时突然弹出台词无结果空状态浮层遮挡卡片；键盘上下键选择联想项超出可视区时无法跟随滚动；高亮片段存在 XSS 注入风险。
- **根因**：台词后台自动检索返回 0 条时无差别展开浮层；联想列表滚动容器未联动 `scrollIntoView`；后端 FTS5 `<mark>` 高亮标签若使用 `v-html` 渲染存在注入漏洞。
- **红线**：后台自动防抖检索 0 结果时必须保持静默隐藏，仅用户主动按 `ArrowDown` 才展开空状态；键盘焦点移动必须联动 `scrollIntoView` 确保视口可见；渲染搜索高亮片段严禁裸用 `v-html`，必须通过纯函数解析为 Token 声明式渲染。

### 82. SQLite FTS5 Trigram 短词全表扫描锁死、单库 WAL 写锁争抢与命令前缀输入流解耦陷阱

- **症状**：输入 1~2 字短词检索台词导致 SQLite CPU 100% 挂起数秒甚至死锁；后台批量同步 OCR 台词时前台读者翻页打点与收藏频繁报 `SQLITE_BUSY`；书架搜台词导致卡片网格被清空。
- **根因**：FTS5 trigram 索引要求 $\ge 3$ 字符，短词查询被底层强制降级为逐行 `LIKE '%query%'` 全表扫描；台词倒排索引与用户业务主库混用，单库 WAL 写锁被后台写入独占；搜索框未区分书名过滤与台词全文检索。
- **红线**：前后端严禁放行 `< 2` 字符穿透至 FTS5 引擎（短路拦截返回空，2 字短词走有界 `fetch_limit`）；台词倒排索引必须物理隔离为独立的 `comic_dialogues.db` 专库；台词检索必须通过命令胶囊（如 `/台词`）与书架本地过滤严格解耦。

### 83. 阅读器无条件挂载分镜覆盖层导致长篇画卷性能退化与气泡 URL 状态残留陷阱

- **症状**：长篇漫画（100~200+ 页）在非台词搜索进入时连续滚动/切页卡顿；台词跳转进入后翻阅多页，复制 URL 分享或刷新仍残留旧页气泡高亮。
- **根因**：`ReaderViewport.vue` 在遍历画页循环中无条件实例化 `<ReaderBubbleOverlay>` 产生海量 VNode 与响应式开销；翻页或呼吸动画结束后未清理 URL 查询参数。
- **红线**：覆盖层必须在模板中以 `v-if="targetBubble && targetBubble.page === page"` 精确短路挂载；气泡呼吸高亮结束（2.8s）或翻离当前画页后必须调用 `dismissBubble()` 并通过 `router.replace` 擦除 `bubble_box`/`bubble_text` 参数。

### 84. 进度条四舍五入虚假满额、浮点噪点污染与单页重试缺失陷阱

- **症状**：界面显示进度 100% 但卡在 207/208 页且按钮仍为可点击的“缓存全部”；DOM 内联样式中充斥 16 位高精浮点噪点；单页网络抖动导致整本预取异常中断。
- **根因**：`Math.round` 在 99.5% 时进位成 100% 造成终态认知撕裂；未对浮点计算做精度截断；后端下载循环对单页网络异常直接跳过退出且无瞬态重试。
- **红线**：未完成状态严禁四舍五入到 100%（`current < total` 时用 `Math.min(99, Math.floor(...))` 封顶 99%）；内联样式浮点数必须通过 `truncateProgressFloat` 保留 4 位小数；预缓存循环必须包含就地退避重试（300ms）与漏页通知。

### 85. 条漫连续模式终页高度不足致物理触底失效、流卷停靠态竞态循环与动晕症陷阱

- **症状**：条漫模式下滚动完全触底但页码永远卡在倒数第二页（如 160/161），且无法触发章末卡片与下一话跳转。
- **根因**：最后一页物理高度小于视口高度时，容器滚动触底后末页顶边仍处于视口中下部，仅依赖 `offsetTop - scrollTop` 绝对距离判定导致算法始终误判倒数第二页为最近页。
- **红线**：连续滚动模式严禁仅依赖页面顶边到视口顶端的绝对距离判定当前页，当 `position >= max - 24` 时必须确定性夹紧至 `lastGroupIndex`；非边界采用视口上方 40% 有效阅读线几何相交探测；自动翻页严禁在条漫（竖向连续）模式下启用。

### 86. 超长单本主滚动容器全量 offsetTop 重排风暴致 Chrome 崩溃与 iPad WebKit 惯性动量锁死

- **症状**：900+ 页拆帧漫滚动时 Chrome 崩溃或 CPU 100% 假死；iPadOS Safari 触控滑屏惯性动量瞬间锁死且滚动条闪烁。
- **根因**：高频 `handleScroll` 中通过 `querySelectorAll` 遍历全部 DOM 节点密集读取 `offsetTop`/`offsetHeight` 引发 Forced Reflow；iPad 合成器线程与主线程几何失步触发 WebKit 保护性终止动量。
- **红线**：滚动事件中严禁对全部画页 DOM 执行全量 `querySelectorAll` 线性测量；超长图集严禁盲目移除 `content-visibility: auto`；必须采用局部邻域探测（当前页 $\pm 2$ 页）结合二分查找收敛（$O(1) \sim O(\log N)$）。

### 87. 海量藏书与长篇画卷前端高频计算反模式（O(N) 遍历、比较器内 new Date 与击键全量小写字符串风暴）

- **症状**：千页单本切页卡顿；书架按收录时间排序时严重 GC 掉帧；搜索框打字输入卡顿吞字；日漫 RTL 模式拖动滚动条跳往相反章节。
- **根因**：页码换算使用 $O(N)$ 循环遍历二维数组；`sort` 比较器内部反复构造 `new Date()` 解析字符串；过滤时每击键一次对每本书的所有属性做 `.toLowerCase()` 产生海量临时字符串；滚动定位插值未考虑 RTL 物理倒序。
- **红线**：单调页码映射必须采用数学封闭解 $\lfloor (\text{page} - \text{first}) / \text{ppv} \rfloor$ 计算；排序前必须单遍提取时间戳数值，中文排序复用单例 `Intl.Collator`；击键过滤必须使用 WeakMap 缓存全文本；RTL 模式横向滚动必须使用 `1 - position / max` 插值。

### 88. 缓存对账与轮询接口高频同步 I/O 导致磁盘争抢陷阱

- **症状**：前端高频轮询 `/cache` 进度接口导致服务器磁盘 I/O 100% 跑满，并发下载时发生文件截断或元数据竞争错乱。
- **根因**：轮询热路径中无条件执行全量磁盘对账，在循环内部逐页调用 `os.path.exists()` 产生上千次系统调用；对账修改直接无锁写回 `album.json`。
- **红线**：轮询查询接口必须为纯内存只读快照，严禁触发同步落盘写入；对账必须用单次 `os.scandir` 收集已有文件名后做内存 Set 判定；更新缓存标记必须在持有漫画锁下局部合并，与画页物理迁移和派生生成解耦。

### 89. 翻页模式大跨度跳转阈值与正反候选页探测陷阱

- **症状**：高分屏或双页拼卷模式下正常单屏翻页发生卡顿掉帧，快速连续翻页时视口定位回退卡顿。
- **根因**：大跨度跳转门禁硬编码绝对像素（600px）导致正常双页翻页被误判为手动拖拽跳转；快速翻页候选邻域仅限 $\pm 1$ 组导致探测频繁脱靶回退到二分查找。
- **红线**：大跨度跳转门禁严禁使用固定像素阈值，必须采用动态视口相对阈值（`pageSize * 0.5`）；局部邻域探测必须使用 $\pm 2$ 双向候选集（`[cur, cur+1, cur-1, cur+2, cur-2]`）覆盖跨组快速翻页。

### 90. 万级藏书客户端多维搜索与主线程 CPU 掉帧陷阱（Web Worker 卸载、极简 ID 传递与三层防御）

- **症状**：书架藏书量达万级时，在搜索框打字输入卡顿、光标停滞、输入法吞字。
- **根因**：万级图书过滤与排序在主线程全量运算（20~50ms）；若将完整对象全量传给 Web Worker，浏览器的 `structuredClone` 序列化开销抵消卸载收益。
- **红线**：Web Worker 通信严禁双向全量传输重型业务对象数组（通信协议仅传轻量参数与 `string[]` ID 列表）；DOM 渲染必须由 `usePaginationFold` 受控折叠（默认 12 张卡片，软封顶 120 张）；书架卡片严禁使用 `content-visibility: auto` 以免隐式激活 `contain: paint` 裁切悬浮阴影。

### 91. Composable 传参膨胀与跨层对象聚合反模式

- **症状**：调用高阶编排 Composable 时入参列表长达数十行，参数极易错位导致类型漂移与隐蔽 Bug，组件脚本突破 150 行。
- **根因**：将所有子状态机无脑扁平解构为数十个平铺离散的 Ref 和回调，破坏了领域聚合边界与代码可维护性。
- **红线**：封装高阶 Composable 严禁设计接收 10 个以上平铺离散参数的巨型签名；高阶调度器必须接收子状态机命名对象聚合包（如 `{ settings, bubble, data, paging, chrome }`）并在函数体内部就地解构。

### 92. Vue 模板增量 TS 检查与 Composable 解构漏绑陷阱

- **症状**：`vp check` 报通过但运行白屏或报 `TS2339`/`TS2551` 属性不存在，模板绑定的响应式变量静默失效。
- **根因**：`vp check` 仅校验脚本内部类型，无法深入检测 `.vue` 模板 `<template>` 内部表达式；逻辑从组件抽取到 Composable 时漏在 setup 顶层解构模板引用的属性。
- **红线**：任何涉及 `.vue` 文件的变更交付前必须运行 `vpr type-check`（基于 `vue-tsc --build` 增量验证）；Composable 返回值必须声明清晰契约并在 `<script setup>` 顶层精准解构模板绑定的 Ref。

### 93. 轮询状态提前覆写与任务终止反馈静默吞没陷阱

- **症状**：后台长任务（如画页预缓存）结束时，精心设计的完成 Toast 提示或回调完全未弹出，静默终止。
- **根因**：轮询回调顶部过早将服务端 `job.running` 赋值覆盖本地响应式状态 `caching.value`，后续判断 `wasCaching` 时已是覆写后的 `false`，导致终态分支永远不可达。
- **红线**：严禁在判断任务终态前提前将服务端 `job.running` 赋值给记录本地状态的 Ref；必须先捕获状态快照（`const wasCaching = caching.value`）或通过显式状态机事件驱动终态反馈。

### 94. 组合式函数双向依赖与临时 Ref 拆分身份陷阱

- **症状**：组件初始化时报 TDZ 引用错误；状态双写竞态导致数据不一致；`<script setup>` 代码行数膨胀突破 150 行。
- **根因**：Composable 之间循环依赖，在视图层创建临时中间 Ref 并通过 `watch` 反向同步，使单一实体分裂为两个 Ref 镜像（Split Identity）。
- **红线**：严禁在 `<script setup>` 中为了避让组合式函数初始化次序创建桥接用中间 Ref 与双向 watch；数据源必须按拓扑序初始化并通过原生 Ref 单向传递，相互依赖的回调采用延迟局部委托函数挂接。

### 95. 复合画卷重新装订与缩略图粗暴失效陷阱

- **症状**：单话重新装订导致整本数十个章节的缩略图全部失效需重新生成；远端刷新将手工装订补录的画页全量覆盖破坏。
- **根因**：单话替换粗暴清空整本 `thumbs_dir`；带 `custom_pages: true` 的漫画缺少远端刷新阻断门禁；多章节复合命名未聚类导致章节丢失。详见 [ADR 0020](docs/adr/0020-hybrid-chapter-re-binding-and-pattern-grouping.md)。
- **红线**：单话装订严禁无差别清空整本缩略图/封面，仅清理目标话目录下的 WebP 缩略图；严禁远端 Provider 刷新覆盖带 `custom_pages: true` 的漫画（API 路由 400 阻断并前端隐匿按钮）；复合分话必须使用正则聚类与单调重排。

### 96. CSS 变量虚假防御与属性过渡反模式陷阱

- **症状**：渐变背景 hover 时产生生硬闪烁与无谓重排；Token 调整时组件颜色未同步；打包体积因重复 keyframes 膨胀并伴随命名污染。
- **根因**：组件内手写硬编码 Fallback（如 `var(--accent, #b34a36)`）掩盖变量拼写错误；渐变属于 `<image>` 无法被传统 `transition: background` 平滑插值；散落组件重复手写 `@keyframes spin`/`shimmer` 基础动画。详见 [ADR 0021](docs/adr/0021-css-governance-modern-properties-and-tokens.md)。
- **红线**：组件内严禁手写静态 Hex/像素 Fallback，全站除 `tokens.css` 外 0 Hex 残留；渐变过渡必须通过 `@property` 注册类型化自定义属性，纯色背景明确用 `transition: background-color`；通用基础动画必须收敛至全局 `main.css`，严禁在业务组件中重复手写 `@keyframes`。

### 97. Vue 3.6 Vapor Mode 虚树假设与私有原语反模式陷阱

- **症状**：启用 Vapor 模式后抛出 `TypeError: Cannot read properties of undefined` 白屏崩溃，或嵌套 RouterLink 时单测报 `shapeFlag` 错误。
- **根因**：Vapor 模式直接编译为原生 DOM 与微粒 Effect，根本不存在 VNode 树（`instance.vnode` 为 `undefined`）；高密度叶子节点滥用 VDOM 容器 `<RouterLink>` 破坏微粒直驱红利。详见 [ADR 0023](docs/adr/0023-vue-3-6-vapor-mode-local-probe-and-progressive-enhancement.md)。
- **红线**：Vapor 组件内严禁读取 `getCurrentInstance()?.vnode` 或使用 `<style>` 内部的 `v-bind()`；高密度叶子组件严禁滥用 `<RouterLink>`（改用原生 `<a>` 配合 `router.push()` 渐进路由）；严禁在 `vite.config.ts` 全局开启 Vapor，必须以 `<template vapor>` 在叶子组件局部探针推进。

### 98. Vue 3.6 RC 与 Vitest 双包危害与实例割裂陷阱

- **症状**：Vitest 单测报 `TypeError: Cannot read properties of null (reading 'vapor')` 或路径别名解析失败。
- **根因**：`@vue/runtime-vapor` 仅发布 ESM 产物，Vitest 在 Node 环境默认以 CJS 加载 `@vue/test-utils`，导致多实例上下文割裂（`currentInstance` 恒为 `null`）；pnpm 严格依赖拓扑下相对路径别名失效。
- **红线**：严禁在 `vitest.config.ts` 中单独将 `vue` 别名指向独立单文件或硬编码相对物理路径；严禁在子模块中硬编码散落的 RC 小版本；必须通过 `createRequire` 全链路解析 ESM Bundler 单例，并通过 pnpm Catalog 统一锁定版本。

### 99. 全局按键切话监听穿透、macOS 历史导航抢占与伪存活 Ref 声明陷阱

- **症状**：Mac 用户按 `Cmd+[` 返回上一页时被误截获为切话且路由栈撕裂；弹窗打开时按键导致背景切话；长按连发卡死导航队列；代码中充斥 `void dropZoneRef` 伪存活代码。
- **根因**：`keydown` 监听未过滤 `metaKey`/`ctrlKey`/`altKey` 修饰键；未检测活动模态层与 `e.repeat`；旧式 Composable 无法穿透模板 ref 导致平息 linter 警告时产生胶水代码。
- **红线**：单键快捷键严禁遗漏修饰键拦截与活动模态层（`dialog[open]`）过滤，切话需 `preventDefault()`；严禁在组件中写 `void <ref>` 伪占位或单节点 `:ref="(el) => ..."` 胶水；DOM 容器统一使用 Vue 3.5 `useTemplateRef` 声明注入，函数 Ref 仅限 `v-for` 字典寻址。

### 100. 本地路径导入与长耗时 RPC 一刀切短超时引发的时序撕裂与 I/O 阻塞陷阱

- **症状**：本地大量图片导入时前端 15s 精准报错超时，但后台却默默入库成功，刷新后漫画已存在；导入期间 NAS 磁盘 I/O 狂飙数分钟。
- **根因**：全站一刀切 15s 超时无法承载重型磁盘 I/O；同卷文件导入使用 `shutil.copy2` 产生全量冗余物理拷贝；同步导入请求中同步逐章生成多话封面阻塞 HTTP 响应。
- **红线**：严禁对重型导入任务施加 15s 短超时（必须放宽至 60s~120s 分级超时）；同卷文件导入严禁全量物理复制（优先 `os.link` 硬链接，跨卷 `EXDEV` 回退复制）；严禁在主导入请求中同步生成全量多章节封面，多话封面交由后台异步转码。

### 101. 单测全量 Mock 模块导出缺失与 Pinia 上下文隔离陷阱

- **症状**：单测抛出 `No "createRouter" export is defined on the "vue-router" mock` 或 `getActivePinia() was called but there was no active Pinia` 导致套件崩溃。
- **根因**：`vi.mock` 使用简单对象替换彻底覆写了第三方库原生导出；测试依赖 Store 的 Composable 时未激活 Pinia 实例。
- **红线**：第三方核心模块的 `vi.mock` 必须采用 `async (importOriginal) => ({ ...await importOriginal(), ... })` 保全底层导出；涉及 Store/Composable 测试必须在 `beforeEach` 中调用 `setActivePinia(createPinia())` 建立沙箱隔离。

### 102. 源代码内嵌巨型多字节字符字面量致 IDE/LSP 卡死与静态数据解耦陷阱

- **症状**：开发者在 VS Code/Cursor 中打开代码文件时编辑器卡死假死，Pyright/Tree-sitter 耗尽 CPU；轻量测试导入模块变慢。
- **根因**：Python/TS 源文件中直接内嵌数千字超长单行字符串字面量（如 3881 对简繁映射表），冲垮语法高亮与 AST 分析；模块顶层即时构建重型映射表。
- **红线**：严禁在源代码文件中直接内嵌数千字符以上的静态数据字典或超长字符字面量；静态映射必须物理解耦为独立的二进制/压缩伴生文件（如 `zh_tables.dat`），并通过双重检查锁与线程安全单例惰性加载。

### 103. 模块拆分动态反射、Mixin MRO 遮蔽与非原子性写入时序陷阱

- **症状**：单测单独运行时单例方法静默失败；多继承子类调用具体实现时抛出 `NotImplementedError`；画页替换写盘失败后旧台词索引被永久误删无法恢复；公网直连时安全限流被伪造 IP 绕过。
- **根因**：重构拆分后使用 `sys.modules.get` 动态反射主应用符号破坏类型追踪；`ComicStoreBase` 桩方法在 MRO 顺序中排在 Mixin 之前导致实际实现被遮蔽；写入前提前执行索引清理破坏 Crash-Safe 事务；无条件信任 `X-Forwarded-For`。
- **红线**：严禁在生产代码中使用 `sys.modules.get` 动态反射（必须显式导入与直接调用服务）；多继承顺序必须为 `class ComicStore(*Mixins, ComicStoreBase)`；必须遵循先写盘成功再原子清理关联索引（Write-Then-Delete）；直连或未配置受信任反代时严禁信任外部转发标头。

### 104. CSS Token 标尺断层、Undefined 变量静默回退与层叠上下文遮挡反模式

- **症状**：搜索下拉选单或自动补全浮层被下方的卡片封面硬生生切断遮挡。
- **根因**：浮层声明了未在 `tokens.css` 中定义的 `--z-dropdown`，浏览器静默回退为 `z-index: auto`；书架头部后方的卡片因 `contain` 与 `transform` 形成独立层叠上下文，DOM 顺序在后直接绘制覆盖在前方元素之上。
- **红线**：严禁在组件中使用未在 `tokens.css` 注册的伪 CSS Token（Z-Index 标尺必须全局统筹注册）；承载绝对定位下拉浮层的父容器必须显式提升层叠上下文（`position: relative; z-index: var(--z-dropdown)`）。

### 107. Starlette StaticFiles 与 FastAPI HTTPException 继承断层导致 SPA Fallback 穿透失灵

- **症状**：真机 Docker / NAS 部署环境下刷新前端路由（如 `/discovery`）直接返回 JSON 404 错误，而单测全绿。
- **根因**：FastAPI 的 `HTTPException` 是 Starlette `HTTPException` 的子类，Starlette 的 `StaticFiles` 抛出的是父类，自定义 SPA 静态处理只捕获子类导致 404 异常逃逸；单测私造 Mock 类未走真实生产 ASGI 挂载实例。
- **红线**：继承/扩展 `StaticFiles` 必须联合捕获 `(HTTPException, StarletteHTTPException)`；单测必须直接引入生产 ASGI 实例（`from app.main import app`）进行端到端检验；静态目录解析必须提供环境变量与候选链自愈解析。

### 108. 存储拆分重构中画页物理路径与全局页码合成脱靶致 502 穿透陷阱

- **症状**：多章节漫画第 2 话以后的画页和缩略图大面积报 502 Bad Gateway；本地重新装订的漫画缓存标记被反向刷为 False。
- **根因**：拆分存储层时错误使用全局递增页码 `f"{index:05d}{ext}"` 动态合成文件名，破坏了 `page.file` 单一事实源；文件找不到回退到远端下载，而本地自建漫画 URL 为空引发异常，路由未细化错误直接包装成 502。
- **红线**：寻址画页物理路径严禁通过 `index` 猜测合成，必须无条件读取 `page.file`；`ensure_page` 中画页 `not page.url` 时严禁调用远端下载（直接抛 FileNotFoundError 并由路由转 404）；元数据缓存校验必须基于纠偏后的单一真实路径。

### 109. 超长画卷离屏毛玻璃与无限动画引发合成雪崩及翻页页码自激震荡陷阱

- **症状**：千页单本滚动时高刷屏严重掉帧、移动端显存崩溃；条漫点击翻页时页码来回抽搐跳动；平滑滚动途中页码不断闪烁回弹。
- **根因**：离屏占位组件堆砌 `backdrop-filter: blur` 与无限循环 CSS 动画引发 GPU 合成雪崩；粗暴卸载式虚拟滚动导致未知高度条漫 `scrollHeight` 突变且破坏气泡覆盖层（`ReaderBubbleOverlay`）挂载；程序化跳转期间滚动事件监听器被动触发反向覆盖当前页。
- **红线**：离屏占位骨架严禁使用 `backdrop-filter` 与无限循环动画，改用纯 CSS 静默暗色纸质背景并懒加载；严禁对长卷引入破坏 DOM 锚点的激进卸载式虚拟列表（采用 `useReaderHydration` 迟滞注水保留 DOM 外壳）；程序化跳转（`scrollToGroup`）必须挂载静音互斥锁阻断页码反向覆盖。

### 110. 阅读器胶片预览轨局部切片全局索引脱靶与浏览器修饰键穿透陷阱

- **症状**：多章节漫画第 2 话以后的胶片预览轨缩略图全量瘫痪为空白纸框；按 `Ctrl+S`/`Ctrl+T` 触发系统快捷键时被阅读器错误拦截触发全屏或跳页；日漫 RTL 模式无法居中。
- **根因**：局部过滤切片的缩略图列表将全局 `group.index` 传入基于局部窗口运行的 `isGroupHydrated` 导致越界判定脱靶；全局快捷键未校验修饰键；RTL 滚动容器坐标系为负值，正值绝对定位被归零截断。
- **红线**：滑动注水窗口校验严禁传入全局分组索引，必须传入局部循环索引 `gIdx`；快捷键监听器顶层严禁遗漏 `ctrlKey || metaKey || altKey` 修饰键前置阻断；RTL 容器滚动定位必须采用物理中心相对差值（`rail.scrollBy({ left: delta })`）。

### 111. 矮切片阅读线穿透反噬、离屏伪 100dvh 崩塌与异步撑高重排自激翻页风暴

- **症状**：16:9 拆帧漫或矮切片滚动时在当前页正中央被误判为已读完并强行跳到下一组；向上滚动时滚动条剧烈跳变并反弹回后方页码；点击 HUD 上一屏按钮视口被强行弹回。
- **根因**：滚动探测硬编码视口高度 40% 阅读线，矮切片高度小于偏置导致阅读线穿透到下一页；连续长卷误用 `contain-intrinsic-block-size: 100dvh`，离屏占位与真实矮画面尺寸倒挂 600px+ 导致布局巨幅塌陷；HUD 点击处于视口外未重置初始微调锚点。
- **红线**：连续长卷严禁使用超越画页高度的固定视口偏置（阅读线取 `Math.min(0.4 * clientHeight, 0.5 * pageHeight)`）；连续模式画页严禁使用 `content-visibility: auto` 与 100dvh 内在尺寸；所有 HUD 交互必须触发 `onUserInteract` 并在 4 秒超时后彻底自毁初始锚点。

### 112. 领域断言契约错位、跨层反向类型依赖与工具投机性泛化陷阱

- **症状**：漫画通用多章判定传入标准领域对象时静默返回 false；底层 Worker 编译报循环依赖与类型导入错误；组件中散落重复的手写类型判断。
- **根因**：领域守卫凭空假设结构，未兼容书架摘要（`chapter_titles`）与漫画详情（`meta.chapters`）字段差异；底层纯算法模块反向依赖上层 Composable 类型；缺少单一出口的工具库治理。
- **红线**：通用断言工具必须严格根据 `src/types/index.ts` 契约做多态解包；`src/utils/` 底层纯函数严禁反向导入上层 `composables` 或 `views` 的符号与类型；全站数值与类型守卫必须收敛至 `@/utils/is` 与 `@/utils/math`，拔除冗余中转导出。

### 113. 网盘层级倒置、PDF 多卷归并断层与画卷删除全链路自愈陷阱

- **症状**：网盘多级目录导入导致番外被排在正篇卷册之前；删除中间章节导致全书页码断层且阅读器报错；千页 PDF 扫描分话触发 Cloudflare 524 超时。
- **根因**：递归扫描字符自然排序导致前缀错乱；删话未重排剩余章节的 `start` 与全局页码；合订本 PDF 无目录时无界逐页运行 OCR 耗时数分钟击穿网关超时；追加/替换时将散图目录当作 PDF 路径传给探测器。详见 [ADR 0024](docs/adr/0024-pdf-comic-ingest-and-dual-track-chapter-splitting.md)。
- **红线**：合订本导入推荐单目录扁平化多卷命名；章节删除后必须压实全局单调连续页码表（1..N）；无书签 PDF 探测章节严禁全量逐页 OCR，必须限制采样步长与最大扫描页数（`MAX_OCR_SCAN_PAGES = 40`，标明为 `pdf.py:273` 的局部变量）并在提取到目录时短路早退；后端章节起始页必须由权威指针 `chap_start_page = global_idx` 强制兜底。

### 115. Vue 3 模板引用隐式解绑、双轨双向状态脱节与大体量对象深度代理风暴

- **症状**：重构重命名导致模板 DOM 引用断联失效；受控弹窗父子状态脱节且组件散落 `@update:xxx` 胶水代码；大体量藏书列表初始化卡顿与 GC 掉帧。
- **根因**：旧式 `ref(null)` 字符串耦合易脱节；手写 props/emit 双轨状态与本地镜像脱节；将成百上千本漫画对象放入深层 `ref()` 导致成千上万个 Proxy 实例引发代理风暴；组件未回收定时器与常驻全局监听。
- **红线**：模板 DOM 引用严禁使用旧式 `ref(null)`（统一收敛为 `useTemplateRef`）；父子双向状态严禁手写 `@update:xxx` 胶水与 `internalOpen` 镜像（统一使用 `defineModel`）；书架全量 items 与阅读器 detail 数据集严禁使用深层 `ref()`（必须使用 `shallowRef`）；组件卸载必须依托 `useTimeoutFn` 与 `onWatcherCleanup` 实现休眠期 0 监听。

### 116. 单子元素下 space-between 空间坍塌与本地车号 LOC_loc_ 叠字口吃

- **症状**：自建漫画卡片底部缓存进度条因缺失浏览量突兀靠左对齐，书架排版撕裂；自建车号显示为丑陋的 `LOC_loc_2026...` 双重前缀。
- **根因**：Flexbox 单子项下 `justify-content: space-between` 规范退化为 `flex-start`；自建生成 `source_id` 已带 `loc_`，前端格式化印章时又拼接一层 `LOC_`。
- **红线**：子元素数量动态变化的 Flex 容器中锚定右侧项严禁依赖默认对齐（必须显式赋予 `.card-progress { margin-left: auto; }`）；自建漫画 `source_id` 严禁内置 `loc_` 前缀，印章统一为 `LOC_{source_id}`（上传走时钟，路径导入走文件夹名，详见 ADR 0027）。

### 117. 外部创作平台 API 契约与本地分卷暂存流水线解耦、URL 响应式污染与深层直达失衡

- **症状**：外部平台自动化入库接口被误删报错；书架筛选打字或切标签时触发 `NavigationCancelled` 异常且历史栈抖动卡顿；原生 Popover 进场动画缺失生硬跳变。
- **根因**：将外部创作者平台（Paper Studio）的 Machine API（`POST /create`）与内部暂存 PDF 管道混淆；书架筛选响应式循环中高频调用 `router.replace` 污染历史栈；原生 Top Layer 浮层只声明 `allow-discrete` 未配置 `@starting-style`。
- **红线**：严禁废弃外部平台 Machine API 契约 `POST /api/library/local/create`；书架筛选严禁在输入循环中高频调 `router.replace`（内存为 SSOT，仅挂载时单向恢复，分享走显式复制直达链接）；原生 Top Layer 离散过渡必须显式声明 `@starting-style`。

### 118. 多图源鉴权凭据落盘 TOCTOU 权限真空、SSRF 端口/畸形 IP 绕过、并发重登惊群与 CDN 候选池兜底反向放行

- **症状**：敏感 Token 在 NAS 上以 0644 暴露；SSRF 白名单被 `evil.com:80@127.0.0.1` 绕过；会话过期并发预取触发官方验证码或 IP 封禁；日志泄漏明文密码。
- **根因**：写文件后异步调用 `chmod` 存在 TOCTOU 窗口；域名校验前先剥离端口导致 `@` 凭据注入穿透，未阻断点分十进制变形；并发重登缺少锁内时间戳复检；CDN 降级池在全被拦截后兜底放行原始恶意域名。详见 [ADR 0025](docs/adr/0025-jmcomic-auth-proxy-decoupling-and-multi-cdn.md)。
- **红线**：敏感凭据持久化严禁先写后 `chmod`（必须在基类通过 `os.open(..., 0o600)` 原子创建并替换）；SSRF 校验必须先阻断 `/?#@%` 再剥离端口并校验合法主机名；并发重登入锁后必须做 15s 冷却复检；容灾候选池全灭时严禁兜底放行未经检验的域名；日志严禁记录明文密码与代理凭据。

### 119. 禁漫 AVS 会话与网页客户端分流错配导致假下架，以及操作级 RPC 污染全局状态引发 Toast 双重弹窗

- **症状**：禁漫受限漫画已登录仍被 302 拦截判定为下架死锁；单次导入/编辑失败在右下角同时弹出两条一模一样的错误 Toast。
- **根因**：移动端登录产出 `AVS` Token，后端却写死用不认 AVS 且需验证码的 HTML 客户端拉取；操作级 RPC 失败向全局 `store.error` 写入局部错误触发全局 watch 弹窗，同时局部 catch 又显式弹窗，且 `useToast` 缺少短时去重。详见 [ADR 0025](docs/adr/0025-jmcomic-auth-proxy-decoupling-and-multi-cdn.md)。
- **红线**：第三方图源拉取必须 API 客户端优先（识别 AVS、免验证码）并以 HTML 为容灾降级；操作级 RPC 异常严禁写入全局 `store.error`（仅局部捕获展示）；`useToast` 必须以 1.5s 窗口对同一 `(text, tone)` 实施幂等去重并刷新定时器。

### 120. 图像分析中未统一色彩空间导致调色板与非标准格式极值误判

- **症状**：PDF 空白衬页与单色黑白页被误判为非单色内容未被过滤，或不同颜色被误判为单色。
- **根因**：直接对 PIL `Image` 对象调用 `getextrema()` 时未统一色彩模式，在调色板（`mode="P"`）或 CMYK 下返回的是调色板索引极值而非真实 RGB 发光像素值。
- **红线**：严禁在未规范化色彩空间前对图像的 `getextrema()` 结果直接做明暗或均一性判定；基于像素极值的算法必须前置执行 `im.convert("RGB")` 标准化为 24 位 RGB 后再分析。

### 121. 单测黑盒契约与测试生命周期隔离

- **症状**：组件代码重构内部状态时单测发生假阳性崩溃；测试用例偶发超时（Flakiness）或因全局 Fake Timers 未清理污染后续套件。
- **根因**：单测通过 `wrapper.vm.*` 直接访问组件私有状态破坏黑盒原则；测试中使用真实延时宏任务 `setTimeout` 或裸调 `vi.useFakeTimers()` 在断言失败后未执行恢复。
- **红线**：单测严禁访问私有 `wrapper.vm.*`（坚持以公开 DOM、ARIA、Props 与 Emits 为断言依据）；严禁在单测中使用真实 `setTimeout`；假时钟与 Mock 必须在 `beforeEach`/`afterEach` 中严格对称管理（`afterEach` 必调 `vi.useRealTimers()` 与 `vi.restoreAllMocks()`）。

### 122. 局域网纯 HTTP 访问缺少安全上下文导致 WebMCP / document.modelContext 无法注册与失效

- **症状**：本地开发时 WebMCP 工具注册正常，但通过局域网 IP（`192.168.x.x`）纯 HTTP 访问时 `document.modelContext` 为 `undefined` 且工具无法注册。
- **根因**：Chromium 规范将 WebMCP 列为高权限特性，强制要求安全上下文（`isSecureContext === true`）；`localhost` 天然受信任，但局域网纯 HTTP 被判定为不安全环境直接隐藏该 API。
- **红线**：严禁在局域网纯 HTTP 环境误判 `document.modelContext` 缺失为打包 Bug；前端必须保留 `?.` 可选链防御；局域网调试通过 `chrome://flags/#unsafely-treat-insecure-origin-as-secure` 放行，生产部署必须挂载 SSL 证书推进全站 HTTPS。

### 123. 路由过渡前置滚顶污染 HTML5 历史快照导致书架返回归零

- **症状**：在漫画详情页点击“返回书架”或浏览器后退时，书架滚动条总是回到最顶部，丢失先前的浏览位置。
- **根因**：在路由跳转尚未完成离开前（如 `beforeResolve` 或点击时）过早调用 `window.scrollTo(0, 0)`，污染了当前页在 `window.history.state` 中的滚动快照；Vue Router 接收到错误的 `{ top: 0 }`。
- **红线**：严禁在路由跳转离开前裸调 `window.scrollTo(0, 0)`；路由滚顶必须交由 `router.options.scrollBehavior` 调度；书架核心视图必须由单例状态机（`useShelfState().shelfScrollY`）记录真实位置并在返回时最高优先级复原。

### 124. SegmentedTabs 双向绑定与 `@change` 守卫冲突导致 Tab 切换被吞

- **症状**：点击 SegmentedTabs 选项有高亮切换动画，但完全不触发数据加载与网络请求。
- **根因**：子组件通过 `defineModel` 在点击时先执行了 `modelValue.value = key`，父组件在 `@change` 回调中若包含 `if (source.value === key) return` 防重复守卫，判定恒为 true 导致数据加载被静默拦截。
- **红线**：严禁在消费 `defineModel` 组件 `@change` 事件的处理函数中编写 `if (state.value === val) return` 防重复守卫；防重仅校验请求并发状态（`loading`/`refreshing`），切换源时主动重置过期 `feed`。

### 125. 外部 Provider 榜单接口隐式必填参数遗漏

- **症状**：哔咔排行榜拉取报错 HTTP 502 Bad Gateway，或缩略图拼接出 `static/static/` 导致 404 挂图。
- **根因**：哔咔官方排行榜接口必须携带类别参数 `ct`（如 `VC`），仅传时间跨度 `tt` 触发上游 400 校验错误；缩略图路径前缀存在已带与未带 `static/` 两种格式。
- **红线**：调用外部非公开反代 API 严禁仅凭直觉传参，必须严格核对抓包协议与必填参数（哔咔榜单固定附带 `ct="VC"`）；图源缩略图路径拼接前必须校验 `thumb_path.startswith("static/")` 做前缀规范化。

### 126. 外部图源 Web 阅读器与 API 移动端域名分流漂移陷阱

- **症状**：点击“原站预览”跳转哔咔漫画时浏览器报错无法解析或证书脱靶；历史缓存中留存失效的旧域名。
- **根因**：哔咔官方域名 `picacomic.com` 仅用于移动端 API，面向 Web 浏览器的镜像域名为 `picawang.com`；外部链接散落组件各处且历史缓存未自愈。
- **红线**：严禁将用于移动端 API 签名的网关域名直接作为前端浏览器外链；全站外部跳转链接必须在 `src/utils/source.ts` 中单源收敛；存储层加载榜单缓存时必须自动检测旧域名并纠偏原子回写。

### 127. 榜单高频轮替临时图片落盘引发孤儿碎片与磁盘膨胀

- **症状**：发现页浏览排行榜后大量临时封面残留在 NAS 磁盘上无法回收，或前端直连远端图片触发防盗链与 CORS 挂图。
- **根因**：发现页排行榜为 12 小时高频轮替数据，为全量未收录作品自动下载封面会导致无主孤儿文件与上游 CDN 限流封禁；直接访问远端图片缺少 Referer 伪装。
- **红线**：严禁将发现页排行榜未收录作品的临时封面写入 `backend/data/` 物理磁盘；排行榜封面必须按需查看，后端设立上限 100 张、TTL 1 小时的纯内存 LRU 代理端点（`GET /api/discovery/cover`），出期自然逐出，磁盘 0 残留。

### 128. FastAPI Query 参数直接在单测调用时的对象类型断层

- **症状**：单测直接调用 FastAPI 路由函数时抛出 `AttributeError: 'Query' object has no attribute 'strip'` 崩溃。
- **根因**：在单测中直接调用路由函数且未传递某个 Query 参数时，形参不会自动解析为 `None`，而是拿到函数签名上的默认值对象 `fastapi.params.Query` 实例。
- **红线**：可调用的路由函数内部严禁对可选 Query 参数直接调用字符串方法；参数签名推荐写为 `param: str | None = None`，或在函数体内使用 `param.strip() if isinstance(param, str) else ""` 安全防御。

### 129. 漫画移除影子索引遗漏与全链路级联清理缺陷

- **症状**：书架删除漫画后刷新列表该书重新浮现，必须点两次才彻底删掉；在途下载任务使已删漫画复活；离线模式下又把已删漫画逆向注水到书架。
- **根因**：删除接口仅删物理文件与台词，遗漏了 SQLite `comics_index` 影子索引的注销；在途下载任务未熔断并在 `finally` 阶段重建了索引；前端 IndexedDB 离线快照未同步清理。
- **红线**：严禁在移除作品时仅执行物理文件删除；必须通过 `purge_comic_db_records` 原子级联清理影子索引、台词 FTS、进度、喜欢与单本通行证；删书前必须调用 `cancel_job` 熔断后台任务，前端必须同步清理 IndexedDB 离线快照。

### 130. 通用服务端 MCP 工具过度暴露与概率性越权反模式

- **症状**：大模型在长对话、间接提示词注入或歧义讨论下误调写工具，导致私有书库被意外写入、全本缓存耗尽带宽或藏书被删。
- **根因**：大模型行为具备概率性，服务端 MCP 暴露了添加入库、全本缓存、删除等非幂等重型写工具，且通用 MCP 管道无法区分具体人类说话人。
- **红线**：通用服务端 MCP（`/mcp/sse`）严禁注册任何具有破坏性、非幂等或高消耗的写工具（必须坚守纯只读与沙箱外链签发定位）；外部 Bot 机器人若需支持推书入库，必须由 Bot 代码在调用前执行确定性身份校验（`sender_id === CURATOR_ID`）再调后端 REST API。

### 131. 临时通行证会话 Cookie TTL 错配与边缘 CDN 越权穿透陷阱

- **症状**：单本临时通行证（如 2 小时）在服务端数据库过期删除后，访客仍能持续通过浏览器读取 Cloudflare 边缘缓存的漫画画页。
- **根因**：后端设置鉴权 Cookie 时硬编码默认 30 天 `max_age`；Cloudflare WAF 只要放行有效 Cookie，Anycast 边缘节点就直接从 Edge 缓存返回图片，根本不回源校验 Token。
- **红线**：临时通行证与有时效读者证严禁写入固定 30 天 `max_age` 的会话 Cookie（必须与服务端 Token TTL 动态对齐自毁）；严禁假设服务端单方删除 Token 即可防住边缘 CDN 缓存；前端换取 Cookie 后必须用 `replaceState` 剥离 URL 携带的临时 token。

### 132. 组合式函数多态返回类型逃逸与空对象样板代码陷阱

- **症状**：Composable 在早退分支使用 `as any` 导致调用方丢失 TypeScript 自动补全与类型检查，或手写冗长平铺的 `undefined` 字段字典。
- **根因**：为了平息 TypeScript 返回类型不匹配报错而粗暴逃逸，或者手工维护所有工具属性的空对象字面量造成样板代码膨胀。
- **红线**：Composable 早退分支严禁使用 `as any` 逃逸，亦不可手写全量 `xxx: undefined` 假对象字典；必须基于映射类型定义通用泛型（如 `WebMCPComposableReturn<K>`），使早退分支能单行 `return { isSupported: ref(false) }` 且类型安全。

### 133. 非 DOM 响应式变量的匈牙利命名误导与缝合别名反模式

- **症状**：纯数字页码变量被命名为 `progressEl` 引起类型与理解误导；重构后函数内部写 `const lastReadPage = progressEl` 产生冗余影子别名。
- **根因**：错误将用于指代真实 DOM 节点的 `*El` 匈牙利后缀用于非 DOM 变量；重构时为了避免破坏下游调用而在函数体内部做影子赋值缝合。
- **红线**：严禁给任何非 DOM 变量（数值、字符串、布尔）添加 `*El` 后缀；严禁在函数作用域内书写同名影子桥接别名；内部变量直接采用正统语义名，仅在 Composable 导出边界挂载 `@deprecated` 兼容属性。

### 134. tempfile.mkstemp 0600 权限锁死与 NAS 跨卷原子写入陷阱

- **症状**：Docker 容器写入 NAS 挂载卷后 Windows/普通用户报 `Permission denied`（`-?????????` 乱码）；文件替换时报 `EXDEV: Invalid cross-device link`。
- **根因**：`tempfile.mkstemp` 底层强制 0600 权限；临时文件写在系统的 `/tmp` 目录而目标位于 NAS 挂载点，跨物理设备导致 `os.replace` 丧失原子性并抛出 EXDEV。
- **红线**：多端/NAS 共享持久化存储严禁使用 `tempfile.mkstemp`；用于原子替换的临时文件严禁写在不同挂载卷下（必须在目标文件同目录下创建隐藏临时文件，继承宿主 umask，`fsync` 刷盘后同卷 `os.replace`）。

### 135. 路径导入封面选择器被未知页数锁成 1/1/1/1

- **症状**：自建工坊切到“服务器目录导入”时，封面页码无法填写真实画页（如 25），输入后被自动强制纠偏打成 1/1/1/1。
- **根因**：前端将“暂存张数尚未读取”误当成“整本书只有 1 页”，默认给 `CoverIndicesPicker` 设置了 `maxPage: 1` 注入 HTML `max=1`，失焦纠偏强制打死。
- **红线**：严禁将上传暂存文件的 `|| 1` 回退值用于封顶路径导入；`CoverIndicesPicker` 省略 prop 时必须表示未知页数（`maxPage: null`，不封顶），仅已知页数时才施加封顶；越界页码创建时原样写入，读取时由后端夹取。

### 136. 常驻 --reload 开发服务在保存瞬间对真库执行破坏性迁移

- **症状**：保存 `backend/app/db/`（特别是 `schema.py`）的瞬间，真实数据库 `comic_dialogues.db` 的派生台词索引当场清零，且单测全绿无法发现。
- **根因**：`backend/server.py --reload` 在保存文件瞬间热重载触发 `init_db()`，未做列集合包含判定直接执行 DROP TABLE 重建但未带自动回填；单测全部在 temp 隔离目录运行掩盖了开发库故障。
- **红线**：修改台词 schema 与迁移逻辑前必须确认无 `--reload` 服务在跑；严禁将派生索引 `comic_dialogues_fts` 当作有状态原件；迁移判据必须写成列集合包含判断（缺列才重建），且重建必须自带 `backfill_dialogue_index` 自动回填与核验三连。

### 137. OCR 算力机 GPU 的三段静默失效链

- **症状**：台词 OCR 安装了 GPU 依赖但速度依然是 CPU 慢速（掉速 4 倍），且没有任何报错。
- **根因**：CPU 与 GPU 版 onnxruntime wheel 共用同一目录，后装覆盖导致 `CUDAExecutionProvider` 虽列出但建会话静默退回 CPU；缺失 CUDA/cuDNN 的动态库未加入 `LD_LIBRARY_PATH` 时静默回落；WSL2 下 `nvidia-smi` 路径未探测导致误判为纯 CPU。
- **红线**：严禁拿 `get_available_providers()` 当作 GPU 生效依据，必须真建会话看 `get_providers()[0]`；同一环境严禁 CPU 与 GPU 版 onnxruntime 并存（GPU 安装前必须整目录删除原包）；GPU 缺失或回落 CPU 必须显式打出原因并由 `build_engine(True)` 抛错阻断，带卡机器严禁将 CPU 设为默认算力线。

### 138. `git clean -xdf` 会把整个书库连同派生索引一起删掉

- **症状**：运行常规清理命令后，书库所有原图、`album.json`、OCR 伴生文件及数据库全部消失被删库。
- **根因**：`.gitignore` 忽略了 `backend/data/**`，而 `git clean -x` 语义是连带被 ignored 的文件一起删除。
- **红线**：全仓库严禁运行 `git clean -x*`（清理未跟踪文件只能用不带 `-x` 的 `git clean -df`）；清理构建产物必须点名删除（`rm -rf dist .venv-ocr`）；牢守核心不变量 1，严禁以任何方式删除 `backend/data/` 目录。

### 139. 台词索引的两处"静默不一致"：写删键分叉与计数随身份变

- **症状**：传入脏 ID 时台词能定位读取但删书后留下永久孤儿台词；同一本书同一页在访客与馆长界面显示的命中气泡数不一致。
- **根因**：定位目录用清洗后的安全名，而写库与删除用调用方原始 ID 或目录名导致键分叉；候选池 `fetch_limit` 原按身份分档，导致池内截断的 `bubble_count` 随身份变化。
- **红线**：同一张表的定位、写入与删除必须共用唯一定位函数 `_dialogue_key()`；命中数与统计字段严禁依赖访问者身份分档（`fetch_limit` 统一为 `min(max(limit*5, 50), 200)`）；评分标尺 `visible_scores` 仅取当前身份可见行以防泄露隐藏藏书。

### 140. 只删包目录不卸发行版：pip 报"已满足"，留下 import 即失败的空壳环境

- **症状**：安装脚本一路跑通，但运行时报 `ModuleNotFoundError: No module named 'onnxruntime'`，而 `pip list` 明明显示包已安装。
- **根因**：脚本仅删除了包目录，但下划线命名的 `onnxruntime_gpu-*.dist-info` 元数据仍残留，导致 pip 误判为已满足安装条件而跳过文件写入。
- **红线**：清理共用包目录必须遵循先 `pip uninstall -y` 彻底卸载、再物理清理残留目录、最后全新安装的完整链路；安装后必须执行真机 `import` 验证物理路径；跨版本清理 glob 必须同时匹配连字符 `-` 与下划线 `_`。
- **后续（2026-11-21）**：`ocr.sh install` 已改为 uv 按 `uv.lock` 安装（见 #183），上面这条手工清理链路随之删除。CPU 与 GPU 两个 wheel 共用包目录的事实没变，现在靠三件事防住：两个依赖组声明互斥、GPU 环境用 `--only-group` 精确同步、每次同步都重装 `onnxruntime-gpu`。旧脚本在 `.venv-ocr` 里手写过一份 `onnxruntime-*.dist-info`（没有 `RECORD`），uv 卸不掉它，所以用旧脚本建的环境要先删目录再 `install`。

### 141. 一行噪声替整页定性：已单独丢弃的行不该有页级判据的权力

- **症状**：剧情漫画正文尾页完全搜不到台词，真库实测 60 页/119 行被误杀。
- **根因**：页级副文本分类判据包含 `_is_noise_line`，而噪声行自身已被丢弃不入库，却因单行水印/页码噪声将整页正常对白全部判为不可检索的副文本。
- **红线**：两级判据中，第二级页级定性的证据集合必须先按第一级单行过滤结果剔除，被丢弃的行严禁参与页级判定；判据改动后只需通过 `scripts/sync_ocr.py --force` 重新灌库即可秒级生效。

### 142. 相对间距 + 传递闭包 = 整页糊成一个气泡：链条式误并

- **症状**：对白、拟声词与单字噪声被合并为一个巨大气泡覆盖 50% 页面积，阅读器高亮遮住半页画面。
- **根因**：聚类算法采用相对自身尺寸的间距判据，且并查集计算传递闭包，导致大框连大框、横排连竖排在画面中拐角接力链条式误并。
- **红线**：聚类必须施加三道硬否决闸：同向（横/竖）才许同组、笔画粗细比 $\le 2$ 阻断拟声词与大标题、合并后分量外接框面积 $\le 20\%$；聚类调优必须基于原始行 dump 离线快速秒级评估，严禁重跑 GPU 推理。

### 143. 把"大图降采样"当免费提速杠杆：默认早降过了，再降就掉台词

- **症状**：降低 OCR 图像尺寸试图提速时整句日文台词丢失或乱码；端到端字数差异掩盖单句漏识。
- **根因**：RapidOCR 预处理默认已将长边降采样至 2000，进一步降低尺寸会直接导致细小文字特征丢失；90% 以上耗时在 ONNX GPU kernel 内部，换用语言无法解决文本分组后处理缺陷。
- **红线**：明确记录“已结案、别再提”三条禁令：① 否决大图降采样（默认已压至 2000，再降提速无收益且掉字，配置保持默认）；② 否决换用 Rust OCR（已重测确认 Python/ONNX 足以支撑性能，且跨进程通信开销得不偿失）；③ 否决两步式文字行重切分；验证模型质量必须逐串 diff 而非只看聚合字数。

### 144. 裸 MagicMock 当 Request：`state` 的自动属性让鉴权用例全绿却什么都没验

- **症状**：鉴权逻辑修改后单测全绿，真机部署却在事件流接口当场报 401 鉴权失败。
- **根因**：`get_user_context` 优先读取 `request.state.user_context`，而裸 `MagicMock()` 自动为任何属性返回 Mock 对象，导致代码走入意外分支，实际上根本未经过鉴权校验。
- **红线**：单测请求替身严禁使用裸 `MagicMock()`（必须挂载普通属性对象 `req.state = type("State", (), {})()`）；新加鉴权判据后必须做故意改坏的变异验证；鉴权出口测试优先使用 `TestClient` 走真 ASGI 栈（无限流握手改用直接 await handler）。

### 145. 常驻 `--reload` 把半截迁移灌进真库：新列全 NULL，而 `sync_meta` 认定它已经同步好了

- **症状**：台词检索接口整体返回空，但数据库总行数正常、元数据完整，真库 8095 行新列全为 NULL。
- **根因**：开发时常驻 `--reload` 服务，修改代码保存瞬间服务重启，用旧的 INSERT 往新加列的表中回填导致新列全为空，随后写入 `last_synced_mtime` 误将半成品索引认证为已同步。
- **红线**：给派生表加列时严禁在 `--reload` 常驻时分步保存（先改写入侧再改 schema，必要时停掉 reload）；迁移后必须严格校验新列非空（`WHERE <col> IS NULL` 为 0）；出问题必须调用 `db.backfill_dialogue_index(force=True)` 绕开增量元数据强制重灌，严禁手删数据库文件。

### 146. FTS5 trigram 的两条硬边界：两字查询没有 token，`bm25()` 不认别名

- **症状**：两字高频词在 FTS5 中检索一律返回 0 行，或排序报错崩溃。
- **根因**：SQLite FTS5 trigram 分词只产出 $\ge 3$ 字符 token，两字词无论如何改写均无法命中倒排索引；`bm25()` 函数入参只识别完整虚拟表名，传入 SQL 别名会抛错。
- **红线**：两字短词查询严禁试图通过通配符改写走 MATCH（必须走带限制的 LIKE 扫描并按 `词频 ÷ 长度` 排序）；`bm25()` 必须使用完整表名 `bm25(comic_dialogues_fts)`；相关度归一化必须在本次候选池内取 min/max，严禁写死满分常数。

### 147. 长耗时计算或物理 I/O 霸占 SQLite 事务：并发线程与跨进程写锁饿死下游

- **症状**：同步 OCR 伴生台词或后台清扫时，并发的另一路台词写入（同步、清扫）等写锁超过 `busy_timeout`（5 秒）报 `sqlite3.OperationalError: database is locked`（注：台词库开着 WAL，全文检索等只读查询不受写锁影响；阅读进度与红心位于主库 `comic_shelf.db`，与 `dialogues.db` 独立互不影响）。
- **根因**：在 `with get_dialogue_db() as conn:` 事务上下文期间执行 CPU 密集的 ONNX 向量推理（`embedding.encode_documents`）或耗时的文件系统孤儿扫描（`is_dir()` 探测），一旦事务进入写入阶段便会霸占台词库写锁并饿死并发写入线程。
- **红线**：严禁在 SQLite 事务上下文内部执行耗时超过 5ms 的 CPU 密集计算（如神经网络推理、特征编码）或物理文件系统 I/O 遍历；必须采用「读出数据 → 退出事务 → 纯内存计算/磁盘检测 → 开启事务批量写入」三段式架构，事务内只留纯 SQL 执行。

### 148. 无界内存防爆破追踪与 Vue Router 数组查询参数穿透

- **症状**：后台常驻服务在遭遇扫描器海量随机凭据探测后内存持续缓慢泄漏；阅读器在某些外部重定向附带重复 query key 时气泡高亮全部失效。
- **根因**：防爆破记录（`_login_failed_history` / `_login_failed_creds`）只在失败时追加但未设常态化 TTL 批量驱逐，过期键无限驻留内存；Vue Router 解析 `?bubble=1&bubble=2` 时将值解析为数组，而清洗函数假定只接收纯字符串，导致类型断言失败整条丢弃。
- **红线**：所有基于内存字典的限流/防爆破容器必须内置带容量触发的 TTL 惰性清扫（`_prune_stale_login_tracking`）；前端解析 URL 查询参数（如 `parseBubbleBox`）必须前置考虑数组入参（`Array.isArray(raw) ? raw[0] : raw`），确保参数容错性。

### 149. WebMCP inputSchema 滥用 `oneOf` 多态联合：Chrome DevTools 检查面板输入控件直接报废无法输入

- **症状**：在 Chrome DevTools 的 WebMCP / Model Context 调试面板中测试工具（如 `shelf_batch_import_comics`）时，参数输入框（如 `items`）无法渲染、不可聚焦输入或直接报错，导致调试者完全无法从浏览器 DevTools 中测试该工具。
- **根因**：Chrome DevTools 对注入到 `document.modelContext` 的 JSON Schema 解析器不支持复杂的 `oneOf` / `anyOf` 多态类型（例如 `oneOf: [{ type: 'string' }, { type: 'array' }]`），遇到多态 Schema 时表单自动生成器崩溃或将字段视作不支持的复合对象而置灰/静默忽略。
- **红线**：面向浏览器 `useWebMCP` / `document.modelContext` 注册的工具，参数 `inputSchema` 必须保持基础扁平标量（如纯 `type: 'string'`），严禁使用 `oneOf`；如需同时支持数组与分隔文本，一律将 Schema 声明为 `type: 'string'`，在 `execute(args)` 执行层内部自行 `Array.isArray(raw) ? ... : String(raw).split(...)` 兼容，兼顾 DevTools UI 渲染与程序化调用的双向兼容。

### 150. 长耗时业务 RPC 漏配超时：默认 15s 硬熔断击穿多章节远端目录拉取

- **症状**：收录 20~50 话以上的多章节漫画时，前端固定在 15 秒报 `TimeoutError: 请求超时，请重试`，而此时服务端后端其实还在正常逐话拉取远端目录清单，导致用户误判为失败并重复提交。
- **根因**：基础 HTTP 传输层（`src/api/core/http.ts`）为防连接池悬空默认设置了 15 秒短超时守护；普通短命 RPC 毫秒级返回不受影响，但远端收录（`POST /api/library/import`）需在请求线程内向图源逐话拉取各章节画页列表（受代理往返与防风控节流影响往往需要 30~90s），前端 `importComic` 未显式覆盖 `timeoutMs`，被 15s 兜底提前斩断。
- **红线**：所有涉及批量外部 I/O 或多章节目录解析的业务 RPC 必须显式声明分级长超时（如 `importComic` 配 `180000` / 3分钟，`importLocalPath` 配 `120000` / 2分钟）；严禁在未评估业务执行窗口的情况下让长事务接口裸落到 15s 全局默认值。

### 151. jmcomic API 适配层日期硬编码与 addtime 篡改漂移：追更、排序与首发时间失真

- **症状**：通过 JM API 客户端（`_fetch_via_api`）收录的漫画，`published_at` 与 `updated_at` 一旦被上游作者/管理员编辑或更新，官方 API `/album` 的 `addtime` 会直接被改写为最后修改日期，导致单本漫画的 `published_at`（上架日期）向后漂移变更为更新日期，首发时间失真，藏书按上架时间排序错乱。
- **根因**：① 上游第三方库 `jmcomic` 的 `JmApiAdaptTool.post_adapt_album` 内部硬编码赋 `'0'`，丢弃了官方 API 返回的 `addtime`；② 禁漫 App REST API 自身数据模型缺陷，未独立提供 `created_at`，仅序列化单个 `addtime` 并在编辑时覆写；但禁漫网页端 HTML 仍清晰保留两项独立标签：`上架日期 : YYYY-MM-DD` 与 `更新日期 : YYYY-MM-DD`。
- **红线**：
  1. **双轨结合、真实 Web 登录、假域名指纹拦截与首话兜底**：
     - 以 API 客户端为核心快速解析目录与章节，同时尽力式向网页端发起轻量探测（`_try_extract_html_dates`，单源复用静态纯函数 `_extract_html_dates`）；
     - 域名解析（`resolve_html_domain`）移除失效的短链重定向（`jm365.work`）与废弃死域名（`comic18j-rita.cc`、`18comic.org`），改由官方长期静态发布页（`jmcomictt.site`）动态提取国际通用网域，并强制实行内容指纹校验（`_is_valid_jm_html_response`），彻底拦截 Nginx 默认欢迎页假站污染；
     - 登录鉴权实行 API + Web 双轨持久化：不仅拉取移动端 API 的 AVS token，更通过真实 Web 表单协议向网页端发起异步登录（`_login_web`），取得正牌 Web Session Cookies 并注入 HTML 客户端，彻底攻克受限作品假 404“登入看看”拦截墙；
     - 页面判定杜绝评论区“聊天前請先登入唷”误判，优先提取已渲染的双日期；若因极端风控无法读取 HTML，API 模式自动回溯已拉取的首话（Chapter 1）`addtime` 作为首发时间参考（`min(album_addtime, chapter1_addtime)`），构筑多重安全防线；
  2. **时序偏序不变式**：严格恪守 `GLOSSARY.md` 领域定义：
     - `published_at` 单调不后移：`pub_date = min(existing.meta.published_at, pub_date)`，历史首发日期永不前推到未来；
     - `updated_at` 单调不前移：`update_date = max(existing.meta.updated_at, update_date, latest_ep_date)`，更新日期永不倒退；
     - 偏序强约束：任何时刻均满足 `published_at <= updated_at`；
  3. **单元测试网络隔离**：离线单测 `setUp` 中除 `_make_api_client` 外必须默认 patch `_try_extract_html_dates` 返回 `("", "")`，严禁单测离线执行时意外向远端发起真实 HTML 请求导致网络阻塞；
  4. **惰性自愈自理**：依托增量收录、定时追更或用户点击详情页「刷新资料」时自动触发惰性自愈（Lazy Healing），由核心抓取流水线无感修正已有日期，无需额外维护脱机修复脚本；
  5. **详情页交互感知与防重入**：详情页「刷新资料」按钮必须通过 Composable 维护 `refreshing` 状态，绑定 `:loading` 并与后台缓存互斥禁用，文案动态切换为「刷新中…」；刷新完成后比对新旧日期，变动时精准反馈「已同步最新日期与版本」，杜绝静默假死感。

### 152. PWA 安装事件阻止与控制台标准审计日志误判：`beforeinstallpromptevent.preventDefault()` 与 `<meta name="mobile-web-app-capable">`

- **症状**：前端启动或 DevTools 控制台输出 `<meta name="apple-mobile-web-app-capable" content="yes"> is deprecated. Please include <meta name="mobile-web-app-capable" content="yes">` 警告，以及 `Banner not shown: beforeinstallpromptevent.preventDefault() called. The page must call beforeinstallpromptevent.prompt() to show the banner.` 信息提示，易被误判为 PWA 运行故障。
- **根因**：① 现代 Chromium 建议声明标准属性 `<meta name="mobile-web-app-capable" content="yes" />`；② 纸间在 `usePwaInstall.ts` 中依据 ADR 0005 拦截了 `beforeinstallprompt` 浏览器默认横幅以支持应用内非侵入式安装 UI，Chromium 依照规范打印确认该拦截已生效。

### 153. 拷贝漫画（CopyManga）接入避坑：DevTools 反调试死循环、Django REST 请求头陷阱与 CDN 域名隔离

- **症状**：
  1. 浏览器人工打开或无头浏览器尝试访问拷贝漫画页面时，控制台疯狂陷入 `debugger` 断点，单步跳出超过 50ms 页面立即被重定向至 `about:blank` 无法分析；
  2. 后端直接请求 `/comicdetail/{slug}/chapters` 接口时，返回一整张完整的包含页头页尾的 HTML 页面，导致 JSON 解析器抛出 `json.decoder.JSONDecodeError` 崩溃；
  3. 画页下载时如果白名单限制为 `.mangacopy.com`，所有画页均被当作非法域名阻断拦截，下载成功率为 0。
- **根因**：
  1. 拷贝漫画前端网页部署了高频 `setInterval(loop, 1)` 定时器动态注入 `debugger;`，利用时间差检测开发者控制台是否开启并暴力阻断逆向；
  2. 上游章节列表接口基于 Django REST Framework 构建，未携带专属 AJAX 头时会触发 DRF 的浏览型 API（Browsable API）模板回退渲染为 HTML 网页，而非直接下发纯 JSON；
  3. 拷贝漫画网站与原画存储实行完全的物理域名隔离：页面与 API 交互在 `mangacopy.com`，所有漫画画页实际托管在独立高防对象存储 CDN 集群 `*.mangafunb.fun`（如 `sx.mangafunb.fun`）。
- **红线**：
  1. **TLS 指纹模拟脱机解析**：严禁在后端拉起浏览器或执行前端 JavaScript 沙箱；统一使用 `curl_cffi` 模拟 Chrome 124 握手指纹（JA3/JA4），走纯原生 HTTP 请求提取 HTML 中的 `var ccz`、`dnt`、`var cct` 和 `contentKey` 密钥参数，天然绕过前端一切反调试；
  2. **DRF 契约请求头规范**：请求 `/comicdetail/{slug}/chapters` 时必须显式声明请求头 `Accept: application/json, text/plain, */*` 与 `X-Requested-With: XMLHttpRequest`，且必须携带 `dnts: <dnt>` 盐值头，强制上游返回纯 JSON 格式的加密数据；
  3. **AES-128-CBC 动态 IV 解包**：解密密文由前 16 字节 IV 与后续 Hex 密文拼合而成，必须按 `iv = cipher[:16].encode("utf-8")` 与 `ciphertext = bytes.fromhex(cipher[16:])` 解析，采用 PKCS7 反填充；严禁使用硬编码 IV；
  4. **CDN 动态放行与底层 SSRF 双重防护**：严禁将画页 CDN 域名硬编码仅限主站域名；必须以动态解密的 CDN 结果为准，并在传输层严格执行通用 SSRF 拦截（阻断私网 IP、回环地址、多播、直接 IP 访问与 `.nip.io` / `.sslip.io` / `.local` DNS 重绑定利用）并结合 Magic Bytes 二进制魔数校验拦截伪装 HTML 报错页。

### 154. 拷贝漫画（CopyManga）元数据与多分组避坑：SEO 推广词误读、上架日期缺失与单行本重复卷膨胀

- **症状**：
  1. 漫画收录后被错误标记上海贼王、FGO、进击的巨人等无关热搜词，导致分类筛选和标签分布严重失真；
  2. 漫画详情页显示的上架日期与最后更新日期强行相同，造成日期语义混淆；
  3. 一本 84 话的连载漫画（如《想要成为影之实力者》），收录后章节数膨胀到 108 话、4875 页，包含 15 卷与连载 100% 重复的单行本，导致下载流量与本地磁盘空间成倍浪费。
- **根因**：
  1. 页面 `<meta itemprop="keywords">` 存的是站点层面的全站引流推广热词，而非作品自身题材；作品真实题材存放在 `.comicParticulars-tag a` 中；
  2. 拷贝漫画网站本身没有上架日期字段，只有「最後更新」日期。若将 `updated_at` 硬塞给 `published_at` 会产生数据失真；
  3. 拷贝漫画 API 的 `groups` 字典中同时提供了 `default`（连载正文）与 `tankobon`（单行本）。单行本是已出版卷的打包翻印，内容与正文 100% 重叠。
- **红线**：
  1. **题材与元数据精准提取**：废弃 `keywords` meta 标签；精准从 `.comicParticulars-tag a` 提取真实题材（如 `#轻小说` `#奇幻`），热度映射至 `views`，上架日期 `published_at` 明确留空；
  2. **默认仅收录连载正文（`default` 分组）**：初次收录时仅选取连载正文，章节与画页数精准减半；
  3. **单本详情页设置下沉**：不污染主收录界面，在详情页「更多 ⋯」菜单提供「章节分组管理」，支持按需勾选单行本等衍生分组；取消勾选已有分组时，必须弹出危险二次确认并物理彻底删除对应画页目录释放磁盘；
  4. **自动追更范围继承**：自动追更巡检服务严格遵循本地保存的 `selected_groups`，严禁在后台巡检时越权塞入未勾选的衍生分组。

### 155. SSRF 302 跳转盲区防范与 FastAPI response_model 参数注入冲突

- **症状**：
  1. 画页下载时虽然对初始目标域名做了解析和白名单校验，但在面对 302/301 重定向时，若依赖 HTTP 客户端自动跟随（`allow_redirects=True`），探测内网的 GET 请求依然会被发出；
  2. 在已有 `response_model` 的 FastAPI 路由签名中随意声明可选依赖（如 `request: Request | None = None`），服务启动时直接崩溃报 `FastAPIError: Invalid args for response field!`；
  3. 章节多分组变更在单话保留或组别缩减时，若以旧全书章节对象为差集基准，会因单话未列入 `chapters` 导致 `shutil.rmtree` 误删物理有效目录。
- **根因**：
  1. 现代 HTTP 库（如 `curl_cffi` / `requests`）在 `allow_redirects=True` 时由底层网络栈全自动处理跳转。在应用层检查返回的 `resp.url` 之前，发往内网目标（如 `http://127.0.0.1:8080/cmd` 或云元数据）的流量已实际打通，后置阻断无法挽回请求已执行的破坏；
  2. FastAPI 依赖注入解析器在函数参数带有默认值 `None` 且缺少 `Depends(...)` 时，会试图将其作为 Pydantic 字段纳入响应/请求体解析，与现有 `response_model` 类型反射产生剧烈冲突；
  3. 单话漫画由多组变为单组仅剩 1 话时，`chapters` 字段按约定可能为空或单条，需以 `meta.pages` 的真实所属章节为权威比对差集。
- **红线**：
  1. **禁止盲目跟随 302 跳转（Pre-request SSRF Defense）**：画页下载必须显式配置 `allow_redirects=False`，手动拦截 3xx 重定向状态码，并在向下一跳发出任何网络请求**之前**强校验协议、端口与域名白名单，阻断任何跨协议、内网 IP 或非常规端口跳板；
  2. **避免在 response_model 路由中混入弱类型 Request 注入**：鉴权优先依托全局安全中间件拦截；路由参数中需要 `Request` 对象时必须显式声明类型 `request: Request` 且不加默认值，禁止写 `request: Request | None = None`；
  3. **基于真实页面归属实施目录物理裁剪**：章节分组裁剪计算 `removed_cids` 时，以 `p.chapter for p in meta.pages if p.chapter` 为权威真理源，只有全书完全脱钩的章节目录才允许执行物理清理。

### 156. 收录时间（imported_at）缺失与格式混排导致案头藏书沉底

- **症状**：
  1. 拷贝漫画（CopyManga）或哔咔（PicAcg）收录入库后，在首页默认的「最近收录」排序中无法出现在顶部，反而沉底到第 3 页甚至最后；
  2. 本地自建漫画与远端图源同天收录时，时序发生错位颠倒；
  3. 历史存量数据或通过物理拷贝进入书库的目录，因缺少入库时间戳被一直压制在已有藏书末尾。
- **根因**：
  1. 部分图源 Provider 在实例化 `ComicMeta` 时漏传 `imported_at`，导致默认落盘为空字符串 `""`；在 SQLite 文本降序排序中任何正常时间字符串均大于 `""`，前端 `Date.parse("")` 亦回退为 0，导致新书被永远排到最后；
  2. 本地自建源历史代码采用 `YYYY-MM-DD HH:MM:SS`（空格分隔、本地时区），而远端源采用 `YYYY-MM-DDTHH:MM:SSZ`（ISO 8601 UTC）。在 SQLite 字典序比较中，ASCII `'T'`（84）大于 `' '`（32），造成同天时间戳无法按绝对时序比较；
  3. 物理拷贝外部目录到书库缺少全局 inotify 监听，且扫库时若对 `imported_at == ""` 无自愈逻辑，会导致存量脏数据永远无法浮出水面。
- **红线**：
  1. **全站统一 ISO 8601 UTC 规范**：全站所有图源 Provider 及本地自建导入必须统一生成 `datetime.now(timezone.utc).isoformat()` 格式的时间戳，严禁写入带空格的非标准时间；
  2. **存储落盘层单一真理防线**：`store.save_fetched` 在持久化落盘时对 `imported_at` 实施强制兜底，若为空自动填补当前 UTC 时间，严禁将空时间戳持久化进 `album.json`；
  3. **基于文件系统 mtime 的优雅自愈**：`sync_library_index` 扫库或 `load_meta` 读取时，若发现条目缺失 `imported_at` 或包含空格，必须基于真实文件系统 `mtime` 转换为 ISO 8601 UTC 自动自愈修复并回写持久化；
  4. **追更与装订恒定性保护**：刷新资料、自动追更或重新装订时，严格继承原有 `imported_at`，保持藏书在案头书架的初次纳馆历史时序。

### 157. 未截断长 URL 导致移动端 CSS Grid Min-Content 膨胀撑爆布局

- **症状**：
  1. 漫画详情页「叙述」包含未打断长 URL（如 melonbooks、dlsite 等外链）时，移动端整张卡片横向被撑爆至 400px+，右侧作者名、卡片阴影边框、顶栏导航被挤出屏幕，页面产生横向滚动；
  2. 极窄屏幕（<= 390px）下属性网格右侧文本被挤压断裂。
- **根因**：
  1. CSS Grid / Flexbox 子元素默认 `min-width: auto`，即尺寸不得小于内部最小内容宽度（`min-content`）；
  2. 叙述段落仅设置了 `white-space: pre-line`，缺失 `overflow-wrap: anywhere` 和 `word-break: break-word`。默认情况下浏览器不会在一个连续无空格的 URL 中断行，导致该段落的 `min-content` 高达 400px+；
  3. `1fr` 在未声明 `minmax(0, 1fr)` 时等价于 `minmax(auto, 1fr)`，允许子元素的 `min-content` 逐级向外层穿透并撑大整个卡片网格轨道。
- **红线**：
  1. **描述与富文本容器强制任意断行**：凡包含外链、长单词或用户自定义排版的容器（特别是带有 `white-space: pre-line` 的描述块），必须强制设置 `overflow-wrap: anywhere; word-break: break-word;` 以及 `min-width: 0; max-width: 100%;`；
  2. **Grid / Flex 轨道零下限声明**：移动端 Grid 轨道与卡片内层列必须显式声明 `minmax(0, 1fr)` 代替裸写 `1fr`，阻断不可分割内容向外膨胀破坏移动端视口。

### 158. 沉浸式阅读器跨话切换视口时序撕裂与虚拟注水黑屏死锁

- **症状**：
  1. 竖向连续条漫无缝滚动（`vertical-continuous` + `seamless: true`）模式下，读者点击「进入下一话」时偶现全屏纯黑或大面积黑留白（未注水占位纸印盒），向下滚动一段距离后又突然恢复正常；
  2. 切换时偶现看似不生效，需退出阅读器重新进入才恢复；
  3. 偶现第一话与第二话内容堆叠错位；
  4. 高频快速连击多次「进入下一话」或长按键盘 `N` 键时，上述症状极易恶化并大概率复现。
- **根因**：
  1. 上一话读完处于滚动容器底端（数万像素），平滑滚顶（`smooth`）与跨话微任务产生了漫长滑行与动画排队滞后；
  2. `scrollToGroup` 中无条件向所有滚动行为挂载了 `scrollend` 监听；在 `instant` 瞬态滚动重置时，浏览器立即触发 `scrollend` 并提前解除了 `isProgrammaticScrolling` 静音锁。容器排版与视口尚未完全稳定，被动滚动监听 `handleScroll` 嗅探到物理底端（`position >= max - 24`），误将 `currentGroupIndex` 篡改为新话末尾索引；虚拟注水视窗随之锁死在末尾，新话前部（0~15 组）画页全部判定为离屏并降级为纯黑占位盒 `.quiescent-paper`；
  3. 分屏 DOM 容器原声明为 `:key="group.index"`（0, 1, 2...），跨话切换时 Vue 原地复用 `<section>` DOM 节点，叠加 Chromium 默认的 `overflow-anchor: auto` 异步尺寸补偿，造成新老章节在同一瞬间视觉堆叠；
  4. 多章节漫画若无 `?chapter=` 作用域参数，全书页码被拍平在同一无缝卷轴中，缺乏章节物理边界；连续点击缺乏跨话并发互斥锁（In-flight Mutex）。
- **红线**：
  1. **跨话视口重置完全瞬态化（Instant Reset）**：跨章节跳转（`goNextChapter` / `goPrevChapter` / `onSelectChapter`）必须强制声明 `behavior: 'instant'`，严禁使用 `smooth` 平滑滑行跨越数万像素；
  2. **滚动结束监听严格隔离**：`scrollToGroup` 仅在 `effectiveBehavior === 'smooth'` 时监听 `scrollend`，严禁在 `instant` 或 `auto` 模式下挂载 `scrollend` 提前泄露解除静音锁；
  3. **切话防抖互斥状态机（Chapter Transition Mutex）**：引入 `isSwitchingChapter`（280ms 自动释放）；在底层 `setScope()`、行内切话按钮（`:disabled="isSwitchingChapter"`）、跨话横幅（`ReaderChapterBanners`）、键盘全量导航键（Arrow/Page/Home/End）与 `N/P` 键分发、触控事件（拦截 `unlockProgrammaticScroll` 提前解除）、滚轮 `onWheel` 以及路由监听器中统一加锁拦截重入；`handleScroll` 必须受 `(isProgrammaticScrolling || isSwitchingChapter)` 双锁拦截；
  4. **分章物理 DOM 隔离与防锚定**：分屏容器必须声明 `:key="`${scopeId || 'all'}-${group.index}`"`，切话强制全量重挂载 DOM，严禁跨章节原地复用；`.reader-scroll` 样式必须显式声明 `overflow-anchor: none;`，彻底禁用异步撑高时的视口自激跳动；
  5. **单话作用域规范化（Scoped Chapter Canonicalization）**：多章节漫画（`chapters.length > 1`）开卷若无 `?chapter=` 查询参数，必须在 `useReaderData.loadDetail` 中基于当前阅读进度单向对齐补齐 `?chapter=chX`，永远杜绝千页大合集无边界混拼。

### 159. 超长车号印章与阅读标签同层堆叠及 Flex Item 默认尺寸撑爆详情卡片

- **症状**：
  1. 书架卡片在未读或在读状态下，超长车号（如 `COPY_xiangyaochengweiyingzhishilizhe`）向左穿透封面边界；当作品处于在读状态时，左下角阅读进度（`5P / 2846P`）与右下角车号印章在同底边物理重叠，互相压盖遮挡；
  2. 详情页顶栏包含超长车号时，车号徽标冲破卡片右边界，横向撑爆整个详情卡片，并将同行的「追更中」/「重新装订」状态徽标挤落到下一行。
- **根因**：
  1. 卡片端车号印章缺失 `max-width` 与 `text-overflow: ellipsis` 约束；阅读印章与车号印章同置于底部边缘，未在垂直维度上错开；
  2. 详情页顶栏父级 Flex 容器设置了 `flex-wrap: wrap` 且父级容器缺失 `min-width: 0`；车号包含 `white-space: nowrap`，在 `min-width: auto` 的 Flex 子项中其最小内容尺寸（`min-content`）等于全文本宽度，破坏了外层容器约束；同时车号占满宽度导致状态徽标折行；
  3. 单纯依赖未全量落地的 `@supports (text-fit: shrink)` 前瞻渐进增强分支企图自动缩减字号，而未在基线层声明坚固的 `min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis;`，导致在尚未实装该草案的浏览器中彻底失去防线。
- **红线**：
  1. **印章多极错位排版**：卡片封面浮层标签必须避免同边堆叠，阅读印章置于右上角（与左上角收藏按钮相对称），车号印章置于右下角，且两端标签必须严格声明 `max-width` 与 `overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`；
  2. **Flex 头部同行保底与弹性压缩**：顶栏徽章同行容器严禁依赖 `flex-wrap: wrap`；固定状态徽标（追更中/重新装订）必须显式声明 `flex-shrink: 0`，动态可变长文本徽标（车号）必须声明 `flex: 0 1 auto; min-width: 0; max-width: 100%; text-overflow: ellipsis`，并在父级声明 `min-width: 0`，绝不撑破外层布局；
  3. **前瞻渐进增强必须有坚固的基线层兜底**：使用 `@supports (text-fit: shrink)`（见 `DESIGN_NOTES.md` §30 / `docs/CSS_RADAR.md` §4.6）等现代前瞻特性时，必须始终在基线规则中声明完备的 `overflow: hidden; text-overflow: ellipsis; min-width: 0`，严禁让未实装特性裸奔充当唯一防线。

### 160. 数据库子包模块化与动态路径只读隔离（PEP 562 属性陷阱）

- **症状**：测试或脚本中尝试通过 `app.db._DB_PATH = mock_path` 篡改数据库路径时，实际底层 SQLite 连接（`connection._DB_PATH`）未改变，导致测试操作真实数据库或产生静默数据污染。
- **根因**：巨型 `db.py` 拆解为 `backend/app/db/` 子包后，路径状态住在 `db/connection.py` 的模块全局里；直接对包模块属性赋值只会写入包自身的 `__dict__`，底层连接读不到。曾经用 PEP 562 `__getattr__` 与 `sys.modules.get` 反射去"兼容"这种赋值，结果是又一条 #103 的红线违规，均已删除。
- **红线**：严禁对 `app.db` 的模块属性赋值来重定向路径；数据库走 `db.set_db_path()` / `db.set_dialogue_db_path()`，数据目录（台词伴生文件所在）走 `db.set_data_dir()`，读取走对应的 `get_*()`。要替换包内函数做故障注入时，patch **定义它的子模块**（如 `app.db.index._compute_library_facets`），不要 patch `app.db` 上的转出名。

### 161. 全书尾页护栏与平台中文水印误杀防线（水印不能替整页定性）

- **症状**：拷贝漫画、禁漫天堂等全页带有“拷贝漫画”或“禁漫天堂”水印的漫画，全书大结局最后几页的正常剧情台词在搜索中搜不到，被全部识别为副文本（`paratext`）。
- **根因**：尾页护栏（`credit_page`）判定时，直接在 `norm_page_texts` 上匹配了 `_PARATEXT_RE`；而平台水印词属于外来水印，若未将其从尾页定性依据中剥离，整页正文台词会被这一行水印“定性”为副文本。

### 162. 手势状态机中滑动手势污染双击候选与非 Primary 指针穿透

- **症状**：移动端快速滑动翻阅漫画时偶发误触局部放大；桌面端点击鼠标右键呼出上下文菜单或多指触控捏合时画面跳跃或意外缩放。
- **根因**：
  1. `PointerEvent` 监听器未对 `(event.button ?? 0) === 0` 与 `isPrimary !== false` 设卡，桌面端右键/中键及触屏次触控点（Secondary Pointer）会向状态机输入伪坐标；
  2. 双触（Double-tap）检测仅以 `pointerup` 终点距离判定 `dist < 28px`，未核验单次手势自身的起点到终点位移；若用户滑动翻阅后手指松开点恰好与上次轻触相近，滑动即被误计为第二次 tap 触发放大。
- **红线**：自定义 Pointer 手势与双触判定中：
  1. 必须始终前置校验 `(event.button ?? 0) === 0` 与 `event.pointerType !== 'touch' || event.isPrimary`；
  2. 记录候选 tap 时必须前置校验单次触碰位移（位移 `> 12px` 即标记为滑动手势并丢弃 tap 候选）；

### 163. 多 Cache 桶度量与单一配额脱节及 iOS PWA 线程休眠淘汰滞后防线

- **症状**：线上或移动端经过多天使用后，离线存储面板显示形如 `4170 / 3,000 张上限`，进度条 100% 满格赤红警示，文案出现「4170 张已读页面与封面 · 保留最新 3,000 页面」自相矛盾且数字持续超出上限。
- **根因**：
  1. **度量口径与配额脱节**：VitePWA 将离线图片物理拆分为 `manga-images-cache`（正文画页，配额 3,000）与 `manga-images-covers-cache`（书架与章节封面，配额 1,000），全站图片物理总上限为 4,000 张。前端 `useOfflineStorage` 在统计时遍历累加了两桶的条目，却将合计数除以了仅针对画页的 `MANGA_IMAGE_MAX_BUDGET = 3000`，导致两桶填满时分子必然奔向 4,000 造成假性爆表；
  2. **iOS Standalone PWA 线程极速休眠**：iOS WebKit 在用户切后台、锁屏或翻页间歇会激进地挂起甚至终止 Service Worker 线程，导致 Workbox `ExpirationPlugin` 的后台异步 `expireEntries()` 事务未及落地即被截断，累积出 ~170 张游离超额。
- **演进（2026-10 ADR 0005 补充决议）**：
  鉴于漫画画页具备天然的「阅后即走」特性，且服务端具备长期 HTTP `immutable` 缓存（依靠浏览器原生 Disk Cache 即足以保障翻页回看与短途重试），系统已正式从 Service Worker 中废弃持久正文画页桶 `manga-images-cache`，全站离线图片预算彻底收敛为主书库封面桶 `manga-images-covers-cache`（1,000 张上限）。前端启动时对存量设备的旧正文桶执行一次性静默自愈删除，彻底消除了 3,000 张画页引发的 iOS 休眠淘汰滞后与端侧复杂自愈修剪负担。

### 164. Chrome 扩展右键图源探测中的分卷 ID 穿透与 ISOLATED 执行域变量不可见陷阱

- **症状**：在禁漫单话阅读页或章节链接右键收录时，服务端偶发返回 404 / 502 报错；在单话阅读页读取 `window.series_id` 始终为 `undefined`；选项页输入包含通配符的自定义域名后右键菜单完全消失。
- **根因**：
  1. **分卷 ID 与相册 ID 语义脱节**：禁漫图源单话阅读页 `/photo/<id>` 中的 ID 是分卷/章节 ID，后端收录仅认相册 ID（`album_id`）；若未加区分直接将 `photo_id` 提取提交，会导致服务端查询相册失败；
  2. **Chrome MV3 隔离执行域（ISOLATED world）不可见性**：`chrome.scripting.executeScript` 默认运行在独立沙箱中，无法直接访问宿主页面的 `window` 全局变量（如 `window.series_id`），直接读取将返回 `undefined`；
  3. **Match Pattern 语法严格性**：`chrome.contextMenus.create` 的 `documentUrlPatterns` 包含任何一个非法匹配规则（例如带重复通配符 `*://*.*.domain/*` 或对 IPv4 地址加通配符 `*://*.127.0.0.1/*`）时，Chromium 会抛出未捕获的运行时异常并导致菜单创建整体失败。
- **红线**：
  1. 浏览器扩展必须严格在客户端校验图源 ID 语义，禁漫仅允许提交相册 ID（`/album/`）；无法解析单话对应相册时必须显式拦截并给予告警，严禁无效 ID 穿透至服务端；
  2. 在 Chrome `ISOLATED world` 下探测页面信息时，通过遍历 `<script>` 标签文本与 `<a href>` 严格正则匹配，不依赖页面全局变量；

### 165. 禁漫排行榜匿名修剪、空封面及 15 秒前端超时致使发现页失效断点

- **症状**：进入发现页切换到禁漫排行榜时长时间转圈并弹窗报错 502/超时；成功拉出列表后卡片全部无封面；榜单作品内容与网页端登录后的热门排行严重不符。
- **根因**：
  1. **前端默认超时过紧**：`src/api/modules/discovery.ts` 未传 `timeoutMs`，继承全局默认 15 秒，跨境外网与代理域名握手耗时极易超标触发前端中断；
  2. **后端同步嗅探重定向**：`fetch_ranking` 同步调用 `resolve_html_domain()` 嗅探静态发布页，冷启动耗时增加 10+ 秒；
  3. **禁漫平台匿名内容修剪**：禁漫 API `/categories/filter` 对未登录用户过滤修剪热门作品，需注入已登录的 `AVS` 令牌与 Web Cookies 才能获取真实全量热门；
  4. **封面字段缺失与代理空白**：上游 API 响应不带封面图片，`JMProvider` 未注入 `cover_url` 且未实现 `download_cover_by_url`。
- **红线**：
  1. 发现页榜单请求 `discoveryRanking` 必须显式声明宽松超时预算（`timeoutMs: 60000`）；
  2. 榜单热路径严禁执行耗时的动态域名嗅探（优先复用已缓存或官方基准域名）；
  3. 禁漫 `fetch_ranking` 必须通过 `_make_api_client()` 注入真实登录会话，并在异常时自愈重登；
  4. 禁漫封面统一注入 `https://cdn-msp.../media/albums/{aid}_3x4.jpg`，并通过 `download_cover_by_url` 施加严格 SSRF 白名单校验（官方 CDN 及合法路径、禁用跟随重定向 `allow_redirects=False`）与二进制魔数防伪，配合 Scheme A 纯内存 `OrderedDict` LRU 与 Singleflight 并发合并代理。

### 166. 禁漫会话时钟假死、无环境凭据孤立与发现榜单 500 级联崩溃断点

- **症状**：进入发现页拉取榜单时服务直接报 500 错误；容器卷中挂载了 `jm_session.json`，但受限禁漫漫画完全无法收录，且该文件始终停留在上个月从未刷新。
- **根因**：
  1. **路由层缺失 502 错误拦截导致空指针解引用**：`discovery_ranking` 删除了 `else: raise HTTPException`，缓存为空且拉取失败时 `feed is None`，触发 `AttributeError: 'NoneType' object has no attribute 'items'` (HTTP 500)；
  2. **变量作用域局限在缓存缺失分支导致命中时报 UnboundLocalError**：`provider = get_provider(source)` 被包裹在 `if feed is None:` 内，导致命中 12h 缓存时跳过赋值，后续调用 `hasattr(provider, ...)` 抛出 `UnboundLocalError` (HTTP 500)；
  3. **会话时钟硬编码 7 天 TTL 误杀有效凭据**：禁漫 AVS 与 Cookies 往往长效有效，但代码按 7 天抛弃，而在容器或网络限制下重新登录失败，陷入老凭据被无视、新凭据无法获取的僵死状态；且 `_clear_session_cache` 提前物理删除文件存在洗盘风险；
  4. **容器环境账号密码未配时拒绝接管已有凭据**：`docker-compose.yml` 未配 `JM_USERNAME` 时，`_load_session_cache` 与 `_get_valid_cookies` 直接拒绝加载已挂载的 `jm_session.json`；
  5. **受限车号异常向 HTML 盲目降级**：API 报 `MissingAlbumPhotoException` 时被误当常规异常降级到 HTML，撞上网页端图形验证码（CAPTCHA）直接被拒；
  6. **不可重入互斥锁与并发惊群击穿**：`JMProvider` 使用 `threading.Lock()` 在冷启动时（无域名缓存）调用链嵌套获取同一把锁造成自身死锁；重登失败时缺乏时间戳冷却导致并发排队线程连续超时堆叠；
  7. **空榜单冲刷覆盖有效本地快照**：上游因偶发抖动返回空列表 `[]` 时，直接保存导致覆盖原本有效的 12h 榜单快照。
- **红线**：
  1. 发现榜单路由严禁发生 `feed is None` 的空指针解引用与变量作用域穿透，必须捕获上游异常并转为规范 502 错误，榜单拉取实施登录态到匿名客户端的双轨自动降级；
  2. 榜单空数据严禁覆写冲刷已有有效缓存快照（`not items and cached_feed` 时自动回退旧快照）；
  3. 会话凭据管理践行乐观长效复用与非破坏性原子自愈，移除硬编码 TTL，未配置账号密码但存在挂载 session 文件时必须无缝接管，裁撤无用死代码与二次读盘；
  4. 图源内部互斥锁必须采用 `threading.RLock()` 严防嵌套死锁，登录失败必须与成功同享 15 秒内存冷却（防并发惊群击穿）；
  5. 受限车号 API 失败必须显式拦截并友好报错，严禁向必然遭遇图形验证码拦截的 HTML 端盲目降级。

### 167. 发现榜单裸本地时间字符串导致跨时区与 Docker 部署时序撕裂

- **症状**：Docker 部署后进入发现页，榜单显示「更新于 2026-10-17 08:48:31」，而用户本地实际时间为 16:48:31，时间整整慢了 8 小时。
- **根因**：
  1. **容器默认时区缺失**：Docker 基础镜像 `python:3.12-slim` 默认运行在 UTC 时区，且未安装 `tzdata` 及注入 `TZ` 环境变量；
  2. **服务端裸时间字符串**：`discovery_ranking` 路由生成缓存时间时采用裸 `datetime.now().strftime("%Y-%m-%d %H:%M:%S")`，剥离了所有时区偏移量，返回给前端的是一个无时区信息的 Naive 字符串；
  3. **前端直出未本地化**：前端模板原样插值 `更新于 {{ feed.updated_at }}`，未进行 `Date` 解析和客户端本地时区换算；
  4. **缓存校验时区歧义**：原先使用 `datetime.strptime(cached_feed.updated_at, "%Y-%m-%d %H:%M:%S")` 计算 `feed_dt.timestamp()`，在不同时区机器迁移时产生计算偏差。
- **红线**：
  1. **全站状态与缓存统一 ISO 8601 UTC**：所有对外接口和持久化元数据（含 `DiscoveryFeed.updated_at`）统一生成 `datetime.now(timezone.utc).isoformat()`，严禁向前端返回不带时区偏移的裸时间；
  2. **端服时区彻底解耦**：前端统一使用 `@/utils/format.ts` 的 `formatRelativeTime` 与 `formatDateTime` 按照用户浏览器所在本地时区呈现（如显示为人性化相对时间 `更新于 刚刚` / `更新于 5 分钟前`，浮层提示本地绝对时间）；
  3. **容器基准声明**：Dockerfile Stage 2 必须内置 `tzdata` 并声明 `ENV TZ=Asia/Shanghai`，`docker-compose.yml` 默认挂载 `TZ: Asia/Shanghai` 环境变量。

### 168. 依赖未锁顶致使上游发布大版本绑入 AI 全家桶击穿生产镜像体积

- **症状**：未修改任何后端大模块代码的情况下重新构建 Docker 镜像，镜像体积从正常的 276.76 MiB 突增至 481.19 MiB（净增 +204.43 MiB，膨胀 73.9%）。
- **根因**：
  1. **上游大版本发布未隔离**：PyPI 于 2026-10-19 突发释出 `pymupdf 2.0`。该版本为支持 RAG/LLM 布局解构，无条件绑定引入了 `onnxruntime`、`numpy`、`networkx`、`pymupdf-layout`、`pymupdf4llm` 等 AI 依赖；
  2. **宽松依赖区间缺少主版本上限**：`backend/requirements.txt` 原书写为 `pymupdf>=1.24.0`，在未锁顶的状态下，构建时 pip 自动解析并拉取了 2.0 及其全部重量级传递依赖；
  3. **击穿算存分离架构不变量**：按 ADR 0024 与 DEPLOYMENT.md 规约，核心镜像严禁默认捆绑 `onnxruntime`（避免轻量 NAS 承载无谓体积）。纸间仅需 PDF 光栅流与目录树无损提取，与 2.0 的 RAG/LLM 属性毫无交集。
- **红线**：
  1. **生产镜像体积预算守卫**：纸间生产核心镜像严格遵守 **SLO ≤ 300 MiB** 底线；
  2. **核心依赖全量锁定与缓存隔离**：`pyproject.toml` 的运行时直接依赖严禁使用无封顶的 `>=` 声明，一律精准版本锁定（`==`）；传递依赖由 `uv.lock` 全量锁死并提交入库，Docker 构建必须走 `uv sync --locked`（锁文件与 `pyproject.toml` 不一致即构建失败），升级依赖只能经 `uv lock` 显式进行；构建必须依托 BuildKit 缓存挂载（`--mount=type=cache,target=/root/.cache/uv`）实现宿主机缓存与镜像分层物理隔离，坚决防范上游大版本发布向核心镜像隐式注入重型依赖。

### 169. 变动类 Modal 异步处理中未锁定防逃逸致使操作被截断或心智失步

- **症状**：在重新装订画页、追加章节、编辑元数据等长时间或破坏性接口处理期间，点击弹窗遮罩、按 ESC 或点取消，弹窗立即消失，甚至触发客户端 abort，而服务端依然在后台落盘写入，造成状态与界面脱节或请求半途断流。
- **根因**：业务 Modal 未接驳底层 `Modal.vue` 的 `preventClose` 机制，业务 footer 取消按钮未绑定 `:disabled="loading"`，并在取消回调中盲目调用 `abort()`。
- **红线**：所有包含异步变更的弹窗必须传入 `:prevent-close="isSubmitting"`，取消与次要操作按钮必须绑定 `:disabled="isSubmitting"`，取消回调必须前置校验 `if (isSubmitting) return`，确保变更任务不可逃逸且状态明确。

### 170. 客户端冷启动水合路由参数引发状态变更监听导致持久化偏好被洗劫归零

- **症状**：读者在书架选定特定的排序模式（如按页数/按热度）、阅读状态筛选（如在读未完结）或只看喜欢，同时停留于某一漫画源分区。彻底杀后台后通过 PWA 图标冷启动，先前持久化记忆的排序模式和筛选规则瞬间全部丢失，直接回退为默认的初态（全部/最近收录/无过滤）。
- **根因**：
  1. **路由水合与交互切源耦合**：冷启动时 URL 无 query 参数，挂载时视图执行 `router.replace({ query: { source: persistedSource } })` 恢复分区，引发 `activeSource` 计算属性从 `""` 变更至目标源；
  2. **分区变更侦听盲目触发重置**：`watch(activeSource)` 在设计上旨在让用户主动点击顶栏 Tab 切分区时归初搜索与筛选态，却未识别冷启动挂载水合场景，将初始化路由补全误判为用户主动切源并调用 `resetAllShelfState()`，瞬间抹除了刚刚从 LocalStorage 载入的全部持久化偏好。
- **红线**：
  1. **冷启动水合与主动交互解耦**：所有依托 URL 同步的持久化状态在初始化补齐参数（如 `router.replace` 单向水合）时，必须设立瞬态标志或比对守卫（`isHydratingSource`），严格禁止误触发交互级全量重置；
  2. **偏好落盘单向驱动**：避免在响应式变量重置流程中手动覆写已经受 `watch` 监听的落盘存储对象，依靠响应式单向流保持持久化数据源纯净；
  3. **会话多租户严格双向归一化**：在读会话接续时必须双向比对 `sessionUid !== currentUid`，且账号切换/登出时必须主动从端侧擦除活跃会话，防止脏数据跨身份复活。

### 171. 会话冷启动身份水合踩踏擦除与在读时序置顶时间戳丢失

- **症状**：移动端（如 iOS Safari / PWA）直接退出后重新打开无法直达阅读器，甚至会话被莫名清空；读者刚刚翻阅过的在读藏书回到书架后未能如期排在案头最前方。
- **根因**：
  1. **视口模式排他过严**：`tryResumeSession` 强行限制 `isStandaloneViewport()`，普通移动端浏览器访问被误拒；
  2. **身份初始水合误判擦除**：冷启动挂载时 `userId` 初始为 `""`，待 `/api/auth/status` 异步返回后变为 `"curator"`，被 `watch(userId)` 误识别为账号切换并执行了 `clearSession()`，端侧会话被瞬间擦除；同时挂载时未归一化比对导致 `"curator"` 与缺省 `"default"` 被视作跨租户而拦截；
  3. **乐观更新缺失时间戳**：`setReadingProgressLocal` 仅更新了 `last_page`，未更新 `read_updated_at`，内存条目按在读时序排序时差值恒为 0，只能回退至入库时间 `imported_at`；
  4. **直接退出导致防抖请求丢失**：翻页上报带有 800ms 防抖，读者直接划掉后台时未接驳 `pagehide` 强制 `flush()`。
- **红线**：
  1. **开关主导恢复契约**：接续阅读由全局设置项 `resumeOnLaunch` 驱动，对移动端与 PWA 平等开放；
  2. **解耦初始化水合与主动登出**：身份侦听严格限制为 `if (oldUid && oldUid !== newUid) clearSession()`，杜绝从初态空值水合时的误擦；
  3. **馆长身份双向安全归一**：`normalizeSessionUid` 统一映射空值、`default` 与 `curator`，严防跨账号泄漏的同时避免单人模式自锁；
  4. **时序状态全链路同源**：本地乐观更新必须同步打上秒级 `read_updated_at`，且防抖落盘必须在 `pagehide` / `beforeunload` 与作用域销毁时强制 `flush()`。

### 172. 跨本实例复用残留页码踩踏与 Math.max 进度防回退重读死锁

- **症状**：在阅读器内快速从一部漫画切换至另一部漫画时，新漫画开卷被上一部漫画的残留页码意外覆盖；读者想要从第 1 页从头重读整本漫画时，每次打开漫画都被云端旧进度强制弹回末尾，无法从头开始。
- **根因**：
  1. **切本时激进持久化**：`useReaderSync` 曾侦听 `watch([source, sourceId])` 切源事件并在内部激进上报，由于此时 `currentPage` 尚未被新漫画数据重置，上一部作品的残余页码被当作新作品的初始阅读进度踩踏写入；
  2. **单向递增防回退副作用**：`useLastRead` 曾采用 `Math.max(storage.value, prog.last_page)` 粗暴防止服务端进度落后，导致进度只能增加不能减少，将「读者有意从头重读（回到第 1 页）」误判为「本地数据陈旧并强制回滚至高页码」。
- **红线**：
  1. **切本与卸载解耦上报**：图源与 ID 切换时仅负责调用 `clearActiveComic()` 清理激活漫画配置，严禁利用残余 `currentPage` 跨本落盘，翻页上报仅由 `watch(currentPage)` 独立安全驱动；
  2. **LWW 时间戳取代单调递增**：端侧与服务端双向对齐必须采用基于最后写入优先（LWW）的时间戳比对（`serverTime > localTime`），读者最新翻阅即为单一真理源，本地时间戳晚于云端时坚守端侧真实意图并触发补报，全面支持「从头阅读」。

### 173. 阅读器分话页数混淆全书总页数致翻页自动失活与服务端遗漏阅读时间戳

- **症状**：移动端（如 iOS PWA）阅读多章节长篇漫画时，首次进入直接杀后台可以恢复，但只要读者有任何翻页操作或等待详情载入后，再次杀后台重新打开必定无法恢复并跌落回书架；同时书架「最近收录」排序混乱，最新翻阅的漫画未能置顶。
- **根因**：
  1. **局部章节页数冒充全书总页数**：`ReaderView` 的 `recordSession` 误将单话页数 `readerPaging.total` 当作全书总页数 `totalPages` 传入，而 `currentPage` 却按架构不变量使用全局拍平页码（如第 697 页），导致 `page >= totalPages`（`697 >= 20`）在翻页后恒成立，会话被误判为「全本完读」而将 `active` 设为 `false`；
  2. **后端响应模型截断时间戳**：后端 SQLite 影子索引虽然查出 `read_updated_at`，但在 Pydantic 模型 `LibrarySummary` 与路由转换 `_row_to_library_summary` 中遗漏声明该字段，导致前端拿到的 `read_updated_at` 恒为 `undefined`，多本在读漫画无法比对时间戳并错误回退到入库时间。
- **红线**：
  1. **全书页码与局部页码严格解耦**：会话完结判定与阅读断点记录必须严格绑定 `detail.value.meta.page_count`（全书拍平总页数），严禁拿单话分片长度 `total` 与全局页码比较；
  2. **时序字段端到端闭环**：后端数据库、Pydantic 数据模型、路由转换层与前端类型定义必须端到端完整贯通 `read_updated_at`；
  3. **独幅在读手边书与最近收录和谐共存**：书架默认排序仅将最后翻阅的那 1 部在读作品（`read_updated_at` 峰值）置顶于首位，其余藏书严格按入库时间 `imported_at DESC` 排布，绝不可让陈旧未读完漫画成批阻挡新入库作品。

### 174. 画页放大粗暴施加 CSS scale 致使 GPU 纹理拉伸模糊与原生视口缩放体验落差

- **症状**：读者双击放大画页（2.5x）以查阅对白小字或精微线稿时，画面显著发虚变糊，即使原图为 2000px 视网膜画卷也无法展现细节，与手机端原生双指缩放的锐利画质存在巨大落差。
- **根因**：浏览器排版按 1x 排版尺寸将 `<img>` 栅格化为 GPU 纹理，若直接对其父容器施加 `transform: scale(2.5)`，GPU 合成器仅对该低分纹理执行双线性插值拉伸（Bilinear Blit），而不会从已解码的高分位图重新采样；同时若使用容器百分比（`calc(100% * 2.5)`）作为尺寸回退，更会破坏漫画长宽比并导致对白气泡覆盖层偏位。
- **红线**：
  1. **动静分相栅格化规约**：严禁直接通过 CSS `scale(...)` 放大画页图片层；必须采用动静分相栅格化（Render Scale Separation - ADR 0038），在单页沙箱内提升真实渲染物理尺寸（`--zoomed-width: w * scale`、`--zoomed-height: h * scale`），强制浏览器按 1:1 物理像素重新栅格化，平移全程由 GPU `translate3d` 硬件加速接管；
  2. **绝对物理像素锁定**：尺寸变量回退严禁使用父容器百分比（`calc(100% * 2.5)`），必须在状态机层基于测量尺寸（或兜底基准尺寸）输出绝对像素值，维持画面严格宽高比，保护气泡覆盖层几何对齐；
  3. **沙箱即时释放**：还原画页（Reset Zoom）必须即刻释放高清图层与沙箱尺寸，防止条漫瀑布流长卷内存膨胀。

### 175. PWA 阅读会话恢复盲信单机 LocalStorage 致多端时序脱节与幽灵会话穿透

- **症状**：读者在设备 A（手机 PWA）看漫画到第 10 页直接退出，随后在设备 B（平板/电脑）读至第 45 页（甚至已读完全本）；当回到设备 A 冷启动打开 PWA 时，系统错误跳回旧的第 10 页；若在设备 B 上删除了该漫画，设备 A 冷启动还会强行进入已删除的作品导致报错。
- **根因**：
  1. **单机 LocalStorage 成为信息孤岛**：冷启动接续函数 `tryResumeSession` 仅读取了当前设备本地存储，未向服务端校验真实阅读进度（`GET /api/library/{source}/{source_id}/progress`），跨端进度差无法感知；
  2. **异常捕获粗暴降级未区分 404**：捕获异常时未过滤 HTTP 业务状态码，将作品被删除或权限收回（404/401/403）误判为普通弱网离线，盲目直插已失效的幽灵会话。
- **红线**：
  1. **冷启动快速对齐权威真理源**：在读会话恢复必须通过快速超时探针（600ms）优先拉取服务端进度并对齐页码，异端完读自动完结，离线/超时平滑降级使用本地存储兜底（ADR 0039）；
  2. **404/401/403 幽灵会话物理清理**：服务端明确返回 404/401/403 时必须坚决执行 `clearSession()` 彻底清除本地残留，停留在书架，严禁当作离线兜底恢复。

### 176. Manifest V3 Service Worker 异步丢 Promise 导致后台过早休眠截断网络请求

- **症状**：Chrome 插件在收录网络稍慢或大册书籍时，后台收录请求偶发性无声无息中断，既无成功通知也无失败提示，且工具栏图标的临时徽标（`'...'` 或 `'✓'`）可能长期冻结在图标上。
- **根因**：
  1. **丢弃异步 Promise 触发过早休眠**：在 Manifest V3 Service Worker 中，`chrome.action.onClicked` 或 `contextMenus.onClicked` 事件监听器内部使用了 `void asyncFn()`。Chrome 在事件回调同步执行结束且无待决 Promise 时，误判当前任务已彻底完成，随即启动空闲休眠回收，杀死正在进行的 fetch 网络连接与闭包内的 `setTimeout` 定时器；
  2. **无状态 SW 中依赖 `setTimeout` 导致徽标清除丢失**：SW 随用随销，在进程休眠后定时器丢失，状态图章永久粘滞。
- **红线**：
  1. **异步事件监听必须 await 完整透传**：MV3 Service Worker 的事件监听器若涉及异步操作，必须将异步处理链完整的 Promise（通过 `await` 或 `return`）透传给监听器回调以维持 SW 生命周期；
  2. **瞬态状态防丢与冷启动复位**：凡涉及延迟徽标或状态复位，必须具备防休眠与冷启动时主动复位（`chrome.runtime.onStartup` 清空残留 badge），避免陈旧图章误导用户。

### 177. 复合 3D 透视卡片生搬 Stretched Link 致层叠上下文拦截与交互瘫痪

- **症状**：为了消除 HTML5 规范中 `<a>` 嵌套 `<button>` 的理论警告，将藏书卡片重构为 Stretched Link 规范（`.card-link::after` 铺满整卡），导致悬停态下收藏红心按钮与以图搜图徽章被点击拦截直接跳转详情页、卡片标题半粗体字重被冲刷为细体，View Transition 跨页封面捕获偶发失焦。
- **根因**：
  1. **3D 透视/变换强制切分层叠上下文（Stacking Context）**：封面容器 `.cover-deck` 悬停时激活 `perspective: 60rem`，根据 W3C Transforms 规范强制创建独立的局部层叠上下文。其内部声明高 `z-index` 的按钮无法突破局部作用域，必然被宿主容器 `z-index: 1` 的 Stretched Link 伪元素绝对遮盖；
  2. **盲目搬用平面卡片规范引发过度工程化**：原设计基于 Vue `<RouterLink>` 配合 `@click.stop.prevent` 阻止冒泡，跨端表现极其健壮。强行引入 Stretched Link 逼迫增加额外容器与 `pointer-events: none/auto` 补丁，得不偿失。
- **红线**：
  1. **动效卡片严禁硬套 Stretched Link 伪元素**：凡含有 3D `perspective`、`transform` 或多书叶展开的复合卡片，杜绝采用外层伪元素大面积铺满；
  2. **冒泡防御优先于结构过度重构**：保持卡片主体语义清晰，次级交互控件通过 `@click.stop.prevent` 原生阻断冒泡，简单可靠优先，杜绝为了教条式校验牺牲交互体验。

### 178. 后端测试直写真实书库：数据目录在 import 期定型，测试却没有重定向

- **症状**：跑一轮 `vpr test:py`，真实书库 `backend/data/` 下的 `comic_shelf.db`、`settings.json`、`import_diagnostic.log` 被改写，`library/local/` 里多出一本 `mcp_test_comic`；个别用例只有在真实库已建好表时才通过，换台干净机器就失败。
- **根因**：`app.config` 在 import 期读取 `COMIC_SHELF_DATA` 并就地 `mkdir`，路由层的 `store` 单例随之绑定真实目录。用例只用 `set_db_path()` 换了数据库文件，凡是经 `store`、设置、诊断日志落盘的路径仍指向真实书库——与核心不变量 1 直接冲突。
- **红线**：
  1. **后端测试只通过 `vpr test:py` 运行**。`scripts/test_py.sh` 为每个测试文件建一个一次性工作目录，跑完即删：`data/` 注入为 `COMIC_SHELF_DATA`（从已 `init_db()` 的模板目录复制），`tmp/` 注入为 `TMPDIR`。直接 `python backend/tests/test_x.py` 会绕过这层隔离。
  2. 新用例不得假设数据目录里有任何存量内容；需要的表、文件、本子自己建。依赖某本"真书"的断言在隔离后只会被静默跳过（`test_imsearch` 的可见性过滤曾因此不再运行），等于没有这条用例。
  3. 测试里 `tempfile.mkdtemp()` 建的目录不必逐个补清理：`TMPDIR` 已指进一次性工作目录。不要绕开它把路径写死成 `/tmp/...`，这台开发机的 `/tmp` 是内存盘，残留占的是内存。
  4. 临时目录必须带上已建好的库结构：只换目录不建表时，用例仍会通过，但走的是"索引刷新失败被 `except` 吞掉"的降级路径——绿灯不等于测到了。

### 179. 格式化器跟随 `requires-python` 改写语法，悄悄抬高解释器硬下限

- **症状**：`pyproject.toml` 声明 `requires-python = ">=3.14"` 后跑一次 `ruff format`，14 处 `except (A, B):` 被改写为 3.14 才合法的无括号写法；AST 完全等价，评审和测试都看不出差别，但 3.13 及以下的解释器 import 后端即 `SyntaxError`。算力机上旧 Python 的 `ocr_worker.py --sync-local` 因此每一本都同步失败，又被逐本 `except Exception` 吞成一行警告。
- **根因**：ruff 的目标版本默认取自 `requires-python`，格式化与 `UP` 规则会主动采用该版本的新语法；"声明基线"因此等同于"放弃更低版本"，而不只是一句文档。
- **红线**：
  1. 后端的 Python **3.14 是硬下限**，Docker 基础镜像、`.venv`、`.venv-ocr` 与一切会 import 后端的脚本必须同版本；调低基线前先改 `requires-python` 并重新格式化。
  2. 跨进程调用后端的脚本要在入口显式校验解释器版本并直接退出，不得依赖下游 `except Exception` 的兜底把"环境不对"降级成逐条警告。

### 180. uv 迁移的两个默认行为：锁定模式不许换源、精确同步会卸载手动追加的包

- **症状**：(a) 构建时用 `UV_DEFAULT_INDEX` 把索引临时指向国内镜像，`uv sync --locked` 报锁文件需要更新并退出；(b) 跑一次裸 `uv sync` 或 `uv remove <pkg>` 后，`.venv` 里按 DEPLOYMENT §5.1.2 手动 `pip install` 的 onnxruntime / tokenizers 消失，语义检索静默降级。
- **根因**：(a) `uv.lock` 把每个包的来源索引一并锁定，安装期换源即视为锁文件不一致；(b) `uv sync` 默认精确同步，会移除锁文件之外的一切包，而 `uv run` / `uv add` 不会。
- **红线**：
  1. 镜像源写在 `pyproject.toml` 的 `[[tool.uv.index]]` 里并随锁文件提交（与 `.npmrc` 同一做法），不在构建命令或环境变量里临时指定。
  2. 本地同步一律 `vpr setup:py`（`uv sync --inexact`）；增删依赖用 `uv add <pkg>` / `uv remove --no-sync <pkg>` 后再 `vpr setup:py`；Dockerfile 的安装层同样带 `--inexact`。
  3. 测试在模块级 import 的包必须进 `[dependency-groups].dev`：缺一个，`set -e` 的 `test_py.sh` 就在那个文件处中断，后面的测试文件全部不执行。

### 181. 把读者个人状态写到共享元数据缓存上：取消的喜欢在重启后复活

- **症状**：馆长取消某本的喜欢，重启服务后它又回到"只看喜欢"里；有访客时，访客点的喜欢也可能变成馆长的。
- **根因**：三环相扣。(a) `store.load_meta()` 返回的是 `_meta_cache` 里全体读者共享的同一个对象，详情接口却直接在它上面写 `meta.favorite = 当前读者是否喜欢`；(b) 之后任何一次元数据保存（改标签、追更）都会把这个值连同整份 meta 落进 `album.json`；(c) 启动时的"旧喜欢迁移"在馆长喜欢为空时把所有 `favorite: true` 的本子导回馆长名下。
- **红线**：
  1. `load_meta()` / `load_fetched()` 的返回值按只读对待；要按请求改字段，先 `model_copy()`，改副本。
  2. 读者个人状态（喜欢、阅读进度）只存 SQLite 并按 `user_id` 隔离，不写进 `album.json`；`ComicMeta.favorite` 只是历史字段，响应里的值一律来自数据库。
  3. 一次性数据迁移上线并跑过之后要删掉，不要留成每次启动都执行的常驻逻辑：条件一旦再次成立（这里是"馆长喜欢为空"），它就会把旧数据重新灌回来。代价是从未用带迁移的版本启动过的老库，`album.json` 里的旧喜欢不会再进数据库，需要手动重新点一次。
  4. 修的时候别只改查看接口：改资料、改章节名、增删画页这些接口同样返回 `ComicDetail`，其中章节改名的响应会被前端直接当成新详情。它们统一经 `routers/common.py` 的 `_detail_for_reader()` 填喜欢；漏掉的话，喜欢的本子改完章节名红心就灭了，刷新才恢复。

### 182. 下载图片时的重定向：自动跟随是 SSRF，一禁了之又会把封面静默弄丢

- **症状**：(a) 哔咔画页下载只校验了初始主机，请求却交给 curl 自动跟随重定向，白名单内的主机（或明文链路上的中间人）回一个 302 就能让服务端去请求内网地址；(b) 同文件的封面下载为堵这个口子直接 `allow_redirects=False`，而哔咔官方封面平时就是 `storage1` 301 到 `img.picacomic.com`，2026-11-19 实测 `download_cover()` 对库里现有的哔咔本返回 `None`，被 `if official_cover_bytes:` 静默降级成"拿第 1 页当封面"（`cover_indices` 是 `[1, 1, 2, …]`，于是封面流头两张会是同一页）。
- **根因**：把"重定向"当成只有开和关两档。对主机白名单来说，校验必须落在每一跳上；而上游 CDN 把重定向当作日常分流手段时，关掉它等于关掉功能。
- **红线**：
  1. 向外部主机取图一律 `allow_redirects=False`，自己读 `Location` 逐跳跟随（上限 3 跳），每一跳重新校验协议、端口与主机白名单后再发请求。参考 `picacg.py` 的 `_get_image` 与 `copymanga.py` 的 `download_page`。
  2. 改网络层防线后要对着真实上游跑一次，不能只看单测：单测里的 mock 永远回 200，测不出"上游平时会 301"。
  3. 可选能力失败后的静默降级（这里是官方封面）要留一行 `warning` 级日志，否则功能坏了一个月也没人知道。

### 183. OCR 批处理"跑完了"不等于"做完了"：失败被记成零、过滤条件写错变成不过滤

- **症状**：(a) 单页推理失败被记成"新提取 1 页、0 条对白"，通知 NAS 入库失败只打一行字，整批照样报"批处理完成"并返回 0，无人值守时（密钥写错、NAS 不在线）跑完才发现索引是空的；(b) `--page abc` 解析成空集，空集又被当成"没给过滤条件"，带 `--force` 就是全库重提；(c) 图源写死成 `jm / local / picacg`，后接入的 copymanga 批量跑永远扫不到，而入库脚本按目录遍历，两边对不上；(d) `--limit 10` 先截前 10 本再判断跳过，反复执行看的永远是同一批已完成的本；(e) `--sync-local` 配 `--data-dir` 时侧车写进指定目录，索引却同步到后端默认书库，还报回那边的旧计数。
- **根因**：把"没有结果"和"失败"、"没给条件"和"条件无效"混成同一个值（0、空集、`None`）；同一份事实（图源清单、数据目录）在几个脚本里各写一遍。
- **红线**：
  1. 批处理的失败必须单独计数并进退出码：提取失败的页不留伴生文件（下次自然重试），索引没更新成功的本在结尾点名，任一失败退出码非 0。指定同步目标时，伴生文件增量命中也必须幂等同步（含 `--image`），否则通知失败后重跑会跳过入库却返回成功。
  2. 过滤参数解析不了就在参数解析阶段报错退出，不许退化成"不过滤"。`--source` / `--id` 必须是非空单个目录名；显式数据目录或非空 `COMIC_SHELF_DATA` 无效时直接拒绝，不许自动换库；选本校验先于引擎预热与写库。
  3. 图源以 `library/` 下的实际目录为准，脚本里不维护清单；数据目录与文件清单共用 `app.ocr.files`，图片格式复用现有 Pillow；不初始化 OCR 引擎或后端。
  4. 脚本要在进程里导入后端时，先把 `COMIC_SHELF_DATA` 指到目标目录再导入（后端在 import 期定数据目录），由应用解释器在开跑前验证并用 `init_dialogue_db()` 初始化独立台词库；GPU 环境 `.venv-ocr` 只做识别；目标库尚未建表或不可写时，不能提取完整批才发现入库失败。
  5. OCR 依赖走 `pyproject.toml` 的 `ocr` / `ocr-gpu` 依赖组，直接依赖精确锁定、传递依赖由 `uv.lock` 锁死：伴生文件只记 `engine_track`，版本漂移后同一张画页会识别出不同的字却带着同一个标记。两个组互斥（`[tool.uv] conflicts`），且都不是默认组——它们是算力机上的离线工具，不许进生产镜像（#168）。升级其中任何一个包后，要拿库内已有的伴生文件重跑对比。
  6. GPU 安装前解析环境真实路径，再用 `-ef` 比较它与应用环境的目录身份（包括挂载别名）：只补绝对前缀、去尾斜杠挡不住 `..` 或符号链接别名，`--only-group ocr-gpu` 的精确同步会把应用环境里的后端依赖卸掉。
  7. `--limit` 只计成功产出新页的本，全页失败的本不占名额，否则重复分批会一直停在坏页上。每本每轮最多尝试一次，失败仍汇总并返回非零；这是产出册数上限，失败较多时实际尝试册数会更多。
  8. 两条 OCR 线共用的直接依赖必须精确锁定到同一版本，用例直接比较两组的共用包版本；不要禁止整个通用锁文件有重名包，其他依赖可以为平台或 Python 版本合法分叉。
  9. OCR HTTP 同步接口及 URL / 令牌逻辑已移除（ADR 0041）。`ocr.sh run --sync-local` 先提取再用应用环境幂等同步，增量命中也执行，任一步失败保留非零退出码；映射盘只读画页、写伴生资产，SQLite WAL 索引仅在所属机器本地同步。
  10. 普通目录扫描跳过隐藏项与符号链接，不推断作品身份；同主体文件名输出冲突先拒绝。伴生临时文件须唯一且独占创建，遵循宿主 umask，原子替换并在异常时清理；强制重提失败不能覆盖旧有效结果。
  11. 定制镜像加 OCR 组时必须同时补 OpenCV 的系统动态库，并在构建时真正初始化 RapidOCR 验证；体积成本按整条依赖链估算，不能只算 rapidocr 自身的约 33 MB（完整步骤见 DEPLOYMENT.md §5.1.1）。
  12. 台词索引不能只看最大的 OCR 修改时间：删除部分侧车、只改 `album.json` 页码、复制保留旧时间均可能漏检。增量使用文件清单和文件状态签名，旧缓存缺签名时按本重新同步一次；读取前逐层禁止符号链接，输入在解析期间变化则不提交索引。
  13. OCR 识别必须绑定源图状态：推理期间换图不发布，结果记录源图大小与修改时间。伴生合法性须检查气泡文字、四个有限坐标及顺序，不能只看 `engine` 与数组字段。识别、预览和原始行 dump 共用首帧解码 / EXIF 方位处理。
  14. 图片后缀不能在脚本里另列一份窄清单；从 Pillow 可读光栅格式登记表获取，实际文件格式也验证，拒绝伪装成图片的 EPS 等文档。GIF / 多页 TIFF 的首帧策略写清楚，不按后缀承诺不存在的解码能力。
  15. 调试 dump 同样要有输出边界：默认目录随机且私有，显式目录及父路径不得由其他用户控制；文件名保留图源与相对目录，已有结果须校验对应图片和结构，原子发布不得覆盖并发结果或跟随链接。

### 184. iOS WebKit 触控超拉切话残留惯性/橡皮筋回弹覆写 scrollTo 导致落地跳页

- **症状**：在 iOS Safari / PWA 竖向阅读中触发边界超拉跨话时，从当前话尾页继续上拉切到下一话，落地后却直接跳到下一话的最后一页；反过来从当前话首页下拉切到上一话，落地后却停在上一话的第一页。问题在桌面浏览器和单测中难以复现。
- **根因**：
  1. `touchend` 触发 `goNextChapter()` / `goPrevChapter()` 时，iOS WebKit（UIProcess 独立滚动线程）的原生惯性滑行与橡皮筋回弹动画仍附着在同一 `.reader-scroll` 容器上，`scrollTo(..., 'instant')` 会在随后数帧被 WebKit 回弹/惯性位置覆写（保留旧话高 `scrollTop` 贴底或回弹到 `0` 贴顶）；
  2. `isSwitchingChapter` 互斥锁仅持续 280ms，短于 `lockProgrammaticScroll(480)`；期间残留事件或 `recalibrateTargetOffset` 调用的 `lockProgrammaticScroll(320)` 会提前结束或缩短程序化静音锁，使 `handleScroll()` 按未归位滚动偏移误判当前页码；
  3. `goPrevChapter()` 切回上一话末页前已置 `userInteracted = true` 且 `watch(scopeId)` 清空了锚点，导致上方未加载画页异步解码撑高时不再校准位置。
- **红线**：
  1. **切话瞬间两帧冻结截断惯性（含后台兜底）**：`setScope` 必须临时记录并覆盖 `overflow: hidden; scroll-snap-type: none` 两帧（并配 `120ms` 定时器兜底，防止后台/被遮挡标签页 `rAF` 挂起锁死），迫使 WebKit 中止惯性/回弹后恢复原内联样式并经 `scrollContainerToGroup` 即时重落位；
  2. **锁定单调性与 480ms 落地稳定窗**：`lockProgrammaticScroll` 严禁缩短已激活的更长锁定窗口；切话需同步维持 `isChapterSettling`（480ms）阻断 `unlockProgrammaticScroll` 提前解锁；
  3. **切话统一收口、重锚定与起点冷却**：`setScope` 统一收口 `goToPage(page, 'instant')`，切话入口禁止前置误调 `onUserInteract()`；`watch(scopeId)` 在新章节首帧重置 `userInteracted = false` 与 `targetAnchorPage`（若由 `setScope` 触发则跳过重复 `scrollToGroup`），`onViewportTouchStart` 在切话及冷却期内忽略触控起点采样。

### 185. 移动端书架卡片首击被吞（点两下才进详情）：touchstart 注入 DOM 与无守卫 `:hover` 触发 WebKit 双击判定

- **症状**：在手机（尤其是 iOS Safari / WebKit PWA）轻触首页 `ComicCard`，第一下只见卡片略微抬起或毫无跳转反应，必须再点第二下才能进入详情页；桌面端单测与鼠标点击完全无法复现。
- **根因**：
  1. **WebKit 悬停启发式吞掉首个 `click`**：`ComicCard.vue` 原在 `@touchstart.passive.once` 中直接调用 `loadDeck()`，在手指按下瞬间向 `<RouterLink>` 内部的 `.deck-leaf` 同步挂载 3 个 `<img>` 节点；WebKit 检测到触控点击前链路在链接内部发生了可见 DOM / `:hover` 样式变化，会将其判定为“首次轻触仅展示悬停态”，直接拦截本次 `click` 导航；
  2. **卡片内 Tooltip 与无 `@media (hover: hover)` 守卫**：标题/作者的 `AppTextClamp` 在触屏未禁用 Tooltip，`AppTooltip.vue` 与 `ComicCard.vue` 的 `:hover` 规则也缺少 `@media (hover: hover)` 隔离，导致移动端轻触后先触发伪悬停或挂起气泡。
- **红线**：
  1. **触控链路严禁同步改变 `<RouterLink>` 内部 DOM**：`ComicCard.vue` 不再监听 `touchstart`，统一由 `pointerenter` 收口——任意 `pointerType` 都只做去重的纯网络预取 `prefetchRoute()`，`loadDeck()` 仅在 `event.pointerType === 'mouse'` 或非触屏 `focusin` 时触发；触屏能力探测走全局共享的 `useTouchDevice()`（`createSharedComposable`），禁止每张卡片各自 `useMediaQuery`；
  2. **卡片级 `:hover` 与气泡必须按输入能力隔离**：`ComicCard.vue` 与 `AppTooltip.vue` 的悬停样式收敛进 `@media (hover: hover)`，键盘聚焦使用 `.comic-card:has(:focus-visible)`（不用泛化 `:focus-within`，触屏点按不匹配 `:focus-visible`，而键盘聚焦卡内收藏按钮仍保留抬起反馈），并在触控设备下禁用卡片内 `AppTextClamp` Tooltip。

### 186. 图片端点任意后缀别名绕过防盗链与访客翻页限速

- **症状**：访客把画页地址从 `.../pages/1/file.webp` 改成 `file.avif`、`file.x` 或 `file.webp.x`，仍能正常取图，且不再受 180 页/分钟限速约束；跨站引用同样不再被 403 拦截。
- **根因**：路由 `file.{ext}` / `thumbnail.{ext}` / `cover.{ext}` 的 `{ext}` 接受任意值，而 `auth_and_security_middleware` 只剥离 `webp/jpg/jpeg/png` 四种后缀再判断路径是否以 `/file`、`/thumbnail`、`/cover` 结尾；白名单外的后缀使判定落空，请求跳过防盗链与访客限速（鉴权与单本沙箱不受影响）。
- **红线**：
  1. 中间件对路径末段取首个 `.` 之前的部分判定端点类型，禁止再用后缀白名单；与路由通配度保持一致，而不是和前端当前使用的后缀保持一致；
  2. 新增带 `{ext}` 的二进制端点时，`backend/tests/test_auth.py` 的防盗链与访客限速用例须同时覆盖白名单外后缀与双后缀变体。

---

## 🚦 交付门禁

详见 [AGENTS.md](../AGENTS.md) 交付门禁与各模块专属文档。
