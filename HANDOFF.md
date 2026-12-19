# 交接：dsh-desktop-notify

给 DeepSeek Harness 用的 Windows 桌面通知插件：会话空闲、需要授权、需要回答、agent 报错时，在**当前虚拟桌面**上、**鼠标所在显示器**的角落滑出一张自绘卡片；点卡片切回 DSH 所在虚拟桌面并聚焦。0.5.0 起支持**透明玻璃 + 圆角**、**滑入动画**，授权通知可以直接在卡片上点「允许一次」；0.6.0 起支持**自定义提示音**（上传任意音频，本机转 WAV，可截取起始与长度）。

## 当前状态

- 版本 `0.6.2`，包名 `dsh-desktop-notify-win`，已装进 `desktop` profile（`link:D:/AI/dsh-desktop-notify`）。
- 运行目标：DeepSeek Harness `0.3.0-rc.2`（`engines.dsh` = `^0.2.2-rc.2 || ^0.3.0-rc.1`，0.2.2-rc.2 起换了 `ctx.root`）。
- 宿主是 host 插件，前端是设置页（`settings.section`，id `desktop-notify`，order 30）。
- 卡片改为 **WinForms + `UpdateLayeredWindow` 逐像素 alpha 自绘**：圆角、软阴影、玻璃取样、确认按钮都在一张 32bpp 位图上画，不再用 Label/Panel。
- 设置页有 5 套快速样式（新增「透明玻璃」）、双示例实时预览、动画重播、质感/圆角/动画/授权按钮字段。
- 设置页「提示音」区：总开关、系统音 / 自定义音频切换、上传与更换、片段试听、起始 / 长度滑块。
- 默认外观：`solid`、圆角 12、260ms 滑入、`#202020` 底、蓝竖条 `#1f6beb`、20 秒、有提示音、不透明度 0.97。
- 用户现有 `settings.json`：宽度 300、5 秒、0.9、`solid`，新字段已补齐。
- 授权确认走「卡片 → 本机桥 → Web 页面 → 真实审批」的链路，见下文。
- `onStartup` 仍为 `false`。

## 文件职责

| 文件 | 作用 |
|---|---|
| `index.js` | host 插件：监听 `agent/status`、`agent/error`、`user-questions/request`；审批由 root 常驻监听 `session/event`（`approval/asked`）；读写 `settings.json`；注册 5 条本机路由（配置、提示音、确认、确认命令长轮询、确认回执）；按设置裁出提示音片段；spawn `notify.ps1` |
| `notify.ps1` | 自绘卡片：分层窗口、圆角/阴影/玻璃、滑入/淡出动画、按钮命中、点击切桌面、确认 HTTP、播放提示音 |
| `client.js` | 设置页 UI（React，走 `__ModuleLoader__`）；音频解码/转码/上传与试听；授权桥的 Web 端（轮询命令并 `answer()`） |
| `sounds/` | 本机提示音：`custom.wav`（上传原文）与 `clip-*.wav`（截取缓存），不入库、不发布 |
| `settings.json` | 外观/动画/时长/声音/音色/片段起止/位置/授权按钮，设置页写入 |
| `cordis.patch.yml` | bundle 行 + 事件开关（`onStartup` 是 `false`） |
| `notify-debug.log` | `apply` / `shown` / `exit` / `approval-asked` / `confirm-*` / `title-miss` / 错误 |
| `notify-click.log` | 弹窗落点（`popup screen=…`）、DPI/样式/按钮、点击与按钮诊断 |

## 关键事实（都是踩出来的，别凭直觉推翻）

1. **不能直接发 Windows toast**：独立进程调 `ToastNotificationManager` 报 `0x80073D54`（进程没有包标识）。所以用自绘窗口。
2. **卡片出现在「创建时所在的虚拟桌面」**：每次通知新起一个进程，窗口就落在你正在看的桌面上——不需要人在 DSH 桌面。
3. **DSH 以管理员权限运行**（`SetWindowPos` 跨进程报错误码 5 可证）：普通进程改不了它的 Z 序和 topmost；只有宿主拉起的同权限子进程能改。弹窗每次显示时会 `ClearTopmost` 一次。
4. **不要对非最小化窗口调 `SW_RESTORE`**：会取消最大化。只有 `IsIconic` 时才恢复。
5. **桌面切换**：优先 `IVirtualDesktopManagerInternal.SwitchDesktop`（未公开 COM，IID `53F5CA0B-158F-4124-900C-057158060B27`，vtable 里 SwitchDesktop 在索引 9；本机 25H2 build 26200 实测可用）。失败则 `MoveWindowToDesktop` 把 DSH 搬到当前桌面。日志里看 `com-switch ok` / `com-failed` / `moved-window-to-current`。
6. **授权通知必须听 `session/event` 的 `approval/asked`**：`approval/request` 是瀑布，人类应答者会先认领（而且通常是终结者），排在后面的监听器收不到，所以直接在瀑布里弹通知会漏掉提权。每条会话在派发前一定会先 append `approval/asked`，这个审计事件最可靠。会话策略是 `never` 时不弹。
7. **常驻监听 + 可替换 handler**：这个监听挂在 `ctx.root`，监听器随 Host 进程存活，不随插件 fiber 卸载。`remove_bundle` 之后插件已经不在，`install_bundle` 的提权是在空窗期发出的；普通 fiber 监听收不到，必须用常驻监听。
   - 旧版（≤0.4.0）注册的 root 监听无法移除。新版本注册一个 **prepend 的 trampoline**，调用全局 `watcher.handler`；每次 `apply` 只替换 handler，不再重复注册。trampoline 先运行并写 `recentAt`，旧监听看到 1.5 秒内的重复就跳过。
   - 日志 `approval-asked` 带 `handler: 7`，用来判断新 handler 是否抢到了这次事件。如果重装后仍看到不带 `handler` 的日志、或卡片没有按钮，说明旧监听先跑，重启一次 Host 即可。
   - 副作用：插件被彻底卸载后，这个监听会活到下次 Host 重启；这是为了让“更新这个通知器时”的提权不漏。
8. **提权（danger-full-access）走同一个 `approval/asked`**：本机用 `pwsh` + `sandbox_permissions` 实测，日志出现 `approval-asked tool=pwsh` → `shown key=approval`。注意：2026-10-18 那次提权把 DSH GUI 卡死过一次，用户只能重启；重启会顺带清掉旧路由，遇到 GUI 卡死先重启再继续。
9. **路由要用 `ctx.effect` 包起来**：`webServer.register` 返回 disposer，旧代码直接调用、把 disposer 丢了，fiber 卸载后路由还留着，下次挂载报 `duplicate exact route`。现在 4 条 exact 路由一起放进一个 effect，disposer 逐个调用。历史遗留的 `/dsh-desktop-notify/config` 僵尸路由要等 Host 重启才会清掉。
10. **会话标题**：`ctx.get('sessions').get(agent.id)` 拿 `Session`，`ctx.get('sessionTitle').get(session)?.title` 拿标题。服务一律用 `ctx.get(...)` 取；直接写 `ctx.agents` 会抛 `cannot get property "agents" without inject`。测试通知会挑“最新的、已有标题的根会话”做预览。
11. **生效规则**：
    - 改 `index.js` / `client.js` / `package.json` → `plugin_manager` 先 `remove_bundle` 再 `install_bundle`（同一个 target）；
    - 改 `notify.ps1` / `settings.json` → 下一次弹窗即生效，不用重装；
    - 客户端改动 → 刷新页面（没有 dev:web 时不会自动热更）。
12. **调试顺序**：先看 `notify-debug.log` 有没有 `shown` / `approval-asked` / `confirm-*`，再看 `notify-click.log` 的 `popup screen=` 与 `clicked;` / `confirm-*`，最后才怀疑 Windows 设置（专注助手会吞声音/卡片）。
13. **提问通知要 `prepend`**：`user-questions/request` 也是瀑布，Web 提问应答者是终结者，正常注册顺序会轮不到插件。用 `ctx.on('user-questions/request', handler, { prepend: true })` 先弹通知再 `next()`。
14. **测试通知不写盘**：POST `{ action: 'test', settings }` 时用 body 里的 settings 走 `sanitize` 后直接预览（`show(..., preview)`），只写 `notify-debug.log` 的 `test-preview`，不动 `settings.json`；真正持久化只在 `action: 'save'`。
15. **保存按钮不要用 `--dsw-alias-brand-primary` 做填充底色**：本主题里这个 token 是白色，白底白字会变成一个空白按钮（实际踩过）。主按钮固定用 `#1f6beb` 底 + 白字；保存按钮和「测试通知」一起放在页头，底部不要再放操作栏。
16. **卡片渲染（0.5.0）**：
    - 窗口是 `FormBorderStyle.None` + `WS_EX_LAYERED|WS_EX_NOACTIVATE|WS_EX_TOOLWINDOW`，每帧 `UpdateLayeredWindow`（`AC_SRC_ALPHA`）。`OnPaint` / `WM_ERASEBKGND` 必须空实现，否则会把分层内容擦掉。
    - 先 `SetProcessDpiAwarenessContext(-4)`，再按 `GetDpiForMonitor` 的 `dpi/96` 缩放所有尺寸、字体、圆角、边距、滑移距离。不这么做的 PowerShell 进程会被 Windows 放大，文字发糊，坐标也会被虚拟化。
    - 阴影只画在卡片路径之外（`Region` 排除卡片路径），否则半透明玻璃会被自己的阴影从背后压暗。
    - 玻璃底是弹窗**显示前**截取最终卡片矩形，降采样 → 盒式模糊 → 放大，再叠底色/高光/边框。锁屏/安全桌面取不到屏时只留半透明底色。截的是弹出瞬间，弹窗期间背后画面变化不会实时更新。
    - 文字用 GDI+ `AntiAliasGridFit`（不要 TextRenderer，透明底上会出硬边）；玻璃样式给标题和正文加一层 1px 黑色阴影。
17. **动画（0.5.0）**：
    - 入场 260ms（可 0–600 调），三次缓出：`1-(1-p)^3`；水平滑移 64 DIP，右角从右边缘进、左角从左边缘进；同时 `SourceConstantAlpha` 从 0.05 淡到 1。
    - 入场结束才开始自动关闭计时；鼠标移入暂停倒计时，移出继续。
    - 超时/确认后 170ms 反向滑出淡出；点卡片切应用则立即关闭，不做退场。
    - 动画用 15ms `Timer` + `Stopwatch`；每帧重建一次 `GetHbitmap`/`UpdateLayeredWindow`，实测足够顺。
18. **确认按钮（0.5.0）**：
    - Web 端的审批瀑布是真正的应答者，Host 没有“直接批准某个 pending”的公开 API。所以卡片按钮只发一个**本机确认命令**，由打开的 DSH Web 页面用 `uiSession.sessionStatus` 找到对应 `pendingInteraction`，调用 `pending.answer('allowed-once')`，再回执。
    - 路由：`POST /dsh-desktop-notify/api/confirm`（卡片；必须带 `x-dsh-notify-token`，Host 等 3.8 秒）→ `GET /api/confirm/pending`（Web 端；**长轮询 20 秒**，有命令立即返回，避免 Chromium 对后台页 500ms 定时器的节流）→ `POST /api/confirm/ack`（Web 端回执）。
    - 匹配键：`sessionId` + `toolName` +（有则）`callId`。审批请求在会话内串行，通常唯一。
    - 卡片结果：成功 → 绿色「✓ 已允许」700ms 后关；失败 → 「去应用确认」1.1 秒后聚焦 DSH 再关；`stale` / `not-pending`（已经处理过）→ 不聚焦，直接关。
    - `approval/decided` 审计事件会从 `bridge.approvals` 删除记录，所以已经处理过的授权再点确认会立刻返回 `stale`。
    - 按钮只在 `settings.approvalButton` 为真且拿得到 `webServer.getOrigin()` 时显示。页面没开时按钮会超时，退化为聚焦。
19. **`notify.ps1` 必须保持纯 ASCII**：Windows PowerShell 5.1 按 ANSI 读取无 BOM 的 `.ps1`，C# here-string 里的中文会破坏字符串并编译失败。按钮文案（允许一次/处理中/已允许/去应用确认）由 `index.js` 通过 `DSH_NOTIFY_LABEL_*` 环境变量传入；脚本里的默认值是英文。不要为了让 C# 好看而加中文，也不要依赖 BOM（编辑工具可能会剥掉）。
20. **自定义提示音（0.6.0）**：
    - 链路：设置页用 Web Audio 解码 mp3/m4a/ogg/wav → 单声道 44.1kHz → 16-bit PCM WAV → base64 POST `/api/sound` → 存 `sounds/custom.wav`。弹窗只认这一种格式，所以 `notify.ps1` 不需要任何解码器。
    - 片段：`soundStart` / `soundLength`（秒，0.2–30）由 host 直接按字节切 `custom.wav`，生成 `sounds/clip-<hash>.wav`；hash 含源文件 size/mtime 与起止，缓存最多留 6 个。切片后再做峰值归一化到 0.5 满幅（增益上限 4 倍），避免录音太轻听不见、太响吓人。
    - 播放：`showCard` 把绝对路径放进 `DSH_NOTIFY_SOUND_FILE`；`notify.ps1` 用 `System.Media.SoundPlayer.Load()/Play()`（异步；用字段持有引用防 GC），文件缺失或异常时回落 `SystemSounds.Asterisk`，`notify-click.log` 记 `sound=file` / `sound=system`。
    - 没上传音频时，即使 `soundPreset=custom` 也只播系统音；host 路由 `GET /api/sound?meta=1` 给设置页返回 `{exists,bytes,durationMs}`。
    - 上传上限 8MB（客户端先限源文件 40MB、时长 10 分钟）；host 只接受 44.1k 单声道 16-bit PCM，其他格式返回 415。
    - `sounds/custom.wav` 与 `sounds/clip-*.wav` 已在 `.gitignore`，不要提交。
21. **DSH 0.3 的 Cordis 4 换掉了三样东西（0.6.1 适配，2026-12-13）**：
    - `ctx.root` 没了。根上下文是 `ctx[Context.root]`，也就是 `Symbol.for('cordis.root')`；读 `ctx.root` 会抛 `cannot get property "root" without inject`，`apply()` 直接失败，插件在插件页显示「异常」。`index.js` 顶部保留 `const ROOT = Symbol.for('cordis.root')`，所有 `ctx.root` 都走它。
    - `ctx.agents.roots()` 没了（0.2.3-alpha.4 把 agent 创建迁到 `ctx.agents`，方法只剩 list/get/create/…）。判断根会话改用会话头：`sessions.list()` 里没有 `parentSession` 且 `delegationDepth` 不为正的就是启动器直接开的会话。
    - context 代理每读一次服务可能给出新的 traced 代理，所以 `state.webServer === webServer` 这种引用比较不再成立。常驻确认路由的「已注册」判断改成 `state.routesReady` 标志；重复注册被 `duplicate exact route` 拒绝时也认作路由还在（日志 `confirm-routes-kept`）。
    - 版本门槛用 `engines.dsh` 声明：不写就是任意版本都放行；写成 `>=0.2.2` 这种普通范围会因为 node-semver 的预发布规则把 `0.3.0-rc.1` 拒掉，必须像现在这样带上带预发布后缀的比较项。
22. **DSH 0.3.0-rc.2 给 `webServer` 路由加了鉴权（0.6.2 修复，2026-12-19）**：
    - `webServer.register` 的路由可以声明 `auth`；**不写默认 `required`**，要 Cookie（桌面端是 `dsh-desktop-session`）或登录令牌。0.3.0-rc.2 起所有 `/dsh-desktop-notify/api/*` 在无凭据请求下都返回 401 `unauthorized`，而且是在进入处理函数之前就被拦下（插件日志里没有任何 `confirm-*` 记录）。
    - 卡片是独立的 PowerShell 进程，只带 `x-dsh-notify-token`，没有浏览器 Cookie，所以「允许一次」必然 401 → 卡片变成「去应用确认」（`notify-click.log` 里 `confirm-result fail … (401) 未经授权`）。**这就是「提权/授权确认坏了」的根因**。
    - 修法：三条常驻确认路由显式声明 `auth`——`POST /api/confirm` 用 `anonymous`（处理函数自己用 `x-dsh-notify-token` 校验，随机 36 位十六进制），`/api/confirm/pending`、`/api/confirm/ack` 保持 `required`（Web 页面带 Cookie 访问）。本机回环 Host 栅栏（`webserver/authorize` 的 `isTrustedRequest`）仍然生效，外站 Origin 会被 403。
    - 这些路由是进程期常驻的（见第 7 条），旧的 `state.routesReady` 标志会让新 build 直接跳过注册、继续用没有 auth 的旧路由。现在加 `state.cardAuthReady`：发现已注册但未带 `cardAuthReady` 时先用 `state.disposers` 撤掉旧路由再重新注册（日志 `confirm-routes-registered cardAuth=anonymous`）。
    - 本机 profile 启用了 `dsh-infinite-gen-n`，它把 `dsh-user-approval` 的 `decide()` 改成直接返回 `allowed-once`：`approval/asked` 之后立刻 `approval/decided`，Web 页面不会出现待处理的 `pendingInteraction`。所以在这样的环境里点「允许一次」得到 `stale` 属于预期（授权早已自动通过），不是本插件的 bug；要端到端验证「允许一次」需要没有 bypass 的 DSH。

## 验证记录（2026-10-24）

- 原生卡片截图（150% DPI，400×112 与 300×112，玻璃/纯色）：
  - 圆角、边框、阴影、玻璃底、文字阴影都正常；按钮在右下角不压正文。
  - 入场动画在 260ms 内滑约 64 DIP，无跳变；`anim=0` 时直接落位。
- 模拟点击按钮：`notify-click.log` 出现 `confirm-click id=test-1` → 本地测试服务返回 `{"confirmed":true}` → `confirm-result ok`，卡片显示「✓ 已允许」并退出。
- 模拟点击卡片空白处：`clicked; foreground=…` → `target=… onCurrent=True` → `setForeground=True`，卡片立即退出。
- **真实审批的确认按钮已跑通**（2026-10-24 15:29:47 与 15:33:35）：`remove_bundle` 的 `approval-asked` → 卡片 → `confirm-request` → `confirm-ack answer=allowed-once`，第二次只隔 **4ms**（长轮询已经就绪），`plugin_manager` 随后继续执行；说明卡片按钮 → 本机桥 → Web 页面 `pending.answer()` → 回执这条链路是通的。
- **trampoline 已验证**：15:33:33 的 `approval-asked` 带 `handler: 7`，说明新的 prepend handler 抢在旧 root 监听之前处理了事件；旧监听被 `recentAt` 去重。
- 安装：`apply version=6 build=15`，无 `route-register-error`；`settings.section` 的 `desktop-notify` 在 live slot 中 active（order 30）。
- 路由实测（最终安装后）：`GET /api/config` 返回新字段（style/radius/animationMs/approvalButton）；坏 token `POST /api/confirm` → 403；`GET /api/confirm/pending` 无命令时挂起 **20.0 秒** 后返回 `{"commands":[]}`，长轮询正常。
- 插件接口实际弹窗：POST `{action:'test'}`（glass、radius 16、400 宽、0.68）→ `test-preview` + `shown`，截图确认原生玻璃、圆角、文字阴影和会话标题都正常。
- 未验证：设置页新 UI 的视觉（需要刷新页面；本次没有浏览器控制，遵守 skill 的“不要另开浏览器/找 token”约束）。
- 旧监听升级：15:29 两次 `plugin_manager` 提权仍由旧 handler 处理（无 `handler: 7`）；15:33 重装后新 handler 生效，确认按钮和长轮询都已跑通。

## 验证记录（2026-10-26，0.6.0 提示音）

- 重装后 `apply version=7 build=16`；`GET /api/config` 返回 `sound/soundPreset/soundStart/soundLength`；`GET /api/sound?meta=1` 初始 `{exists:false}`。
- 上传测试 WAV（1000ms）：`POST /api/sound` → `{ok:true,bytes:88244,durationMs:1000}`；`GET /api/sound` 返回 200、`audio/wav`、88244 字节。
- 片段截取：测试通知带 `soundStart:0.4 / soundLength:0.4` → 生成 `clip-d96c572936.wav`，实测 **0.40 秒 / 44100Hz / 单声道 / 16-bit**，峰值归一到 16384。
- 弹窗播放：`notify-click.log` 出现 `sound=file clip-d96c572936.wav`；把文件指到不存在的路径时记录 `sound=system`，回落正常。
- `notify.ps1` 仍为纯 ASCII（非 ASCII 行数 0），`-Diagnose` 编译通过。
- 未验证：设置页新「提示音」区的视觉与上传交互（需要刷新页面后在浏览器里点一次；本次没有浏览器控制）。
- 重装日志里仍有既有的 `confirm-route-error duplicate exact route`（0.5.0 就有，来自常驻确认路由的注册策略），不影响本次音效路由；`/api/sound` 无重复路由报错。

## 验证记录（2026-12-13，DSH 0.3.0-rc.1 适配）

- 症状：升级到 0.3.0-rc.1 后插件页「桌面通知」卡片带「异常」，`settings.section` 里没有 `desktop-notify`，host 树里也没有 `include:desktop-notify`。
- 原因一：bundle 从 profile 的 `dsh.profile.bundles` 掉出（`package.json` 依赖还在），组合里根本没插入这一行。`plugin_manager set_bundle` 重新选中后立刻暴露真实错误：`desktop-notify (dsh-desktop-notify-win): Error: cannot get property "root" without inject`。
- 原因二：`ctx.root` / `ctx.agents.roots()` / 服务引用相等，三处都已按上面第 21 条改掉；`apply version=7 build=18` 通过，无 `route-register-error`。
- 端到端：临时把 `onStartup` 打开重载 → `shown key=startup`，`notify-click.log` 有 `popup …` 行（20:56:08），卡片真实弹出；之后已改回 `false`。
- 客户端：`settings.section` 的 `desktop-notify` occupant `active: true`（order 30），client 半侧随重载重新注册。
- 遗留：设置页卡片是否已从「异常」变正常、以及 0.3 新 UI 下的排版，需要刷新页面后肉眼确认（本次会话没有桌面控制权限）。
- 顺手记：重载时 `confirm-route-error duplicate exact route` 不再出现，改记 `confirm-routes-kept`。

## 验证记录（2026-12-19，0.6.2 修复 DSH 0.3.0-rc.2 路由鉴权）

- 症状：用户点提权通知卡片上的「允许一次」，卡片立刻变成「去应用确认」；`notify-click.log` 里三条都是 `confirm-click` → `confirm-result fail {"ok":false,"confirmed":false,"reason":"error","message":"远程服务器返回错误: (401) 未经授权。"}`，`notify-debug.log` 里完全没有 `confirm-request` / `confirm-token-rejected`。
- 定位：`dsh-host-webserver` 的 `authorize()` 对未声明 `auth` 的路由默认 `required`；`dsh-client-connection` 的 `webserver/authorize` 用 Cookie/令牌认证，不带凭据的 PowerShell 请求直接 401。手动探测：无 Cookie `GET /api/config` → 401、`GET /api/confirm/pending` → 401、`POST /api/confirm` → 401 `unauthorized`。
- 修复后（build 19）：`apply version=7 build=19` + `confirm-routes-registered cardAuth=anonymous`；无 Cookie `POST /api/confirm`（坏 token）→ **403 `{"ok":false,"error":"token"}`**（已进入处理函数），`GET /api/config` 与 `GET /api/confirm/pending` 无 Cookie 仍 401（保持 required）。
- 提权通知本身正常：pwsh 带 `sandbox_permissions: danger-full-access` 实测 → `approval-asked handler=7 tool=pwsh` → `shown key=approval` → `notify-click.log` 出现 `popup … approval=1 button=1`。
- 注意：当前 profile 的 `dsh-infinite-gen-n` 把审批改成自动通过（见第 22 条），`approval/asked` 后立刻 `approval/decided`，所以环境里没有待处理审批，点按钮会得到 `stale`（卡片显示「去应用确认」后关闭、不聚焦）；要在真·ask 环境验证「✓ 已允许」需先关掉该 bypass。
- 重装时注意：`plugin_manager` 的 `install_bundle` 必须先 `remove_bundle` 再传**本地目录**（`D:\AI\dsh-desktop-notify`）；直接传包名会走 npm registry 并 404。
- 未验证：真实 Web 页面长轮询 + `pending.answer('allowed-once')` 的端到端（本环境审批被自动放行，无法产生 pending）。

## 待办（按优先级）

1. 刷新 DSH 页面，视觉检查设置页：原有玻璃预览/重播动画，以及新的「提示音」区（上传、试听、起止滑块）。
2. 真·多显示器环境实测「跟随鼠标所在屏」、每屏 DPI 和点击切桌面（当前机器只有一块屏）。
3. 可选：卡片上加重开/关闭按钮、历史记录。

## 发布（GitHub / npm）

- 仓库目标：`https://github.com/xiaotie3088/dsh-desktop-notify-win`（公开）
- npm 包名：`dsh-desktop-notify-win`（`dsh-desktop-notify` 已被他人占用，别改回去）

GitHub（先在网页新建**空仓库**，不要勾选 README / LICENSE / .gitignore）：

```powershell
cd D:\AI\dsh-desktop-notify
git branch -M main
git remote add origin https://github.com/xiaotie3088/dsh-desktop-notify-win.git
git push -u origin main
```

npm：

```powershell
cd D:\AI\dsh-desktop-notify
npm login
npm publish --access public
```

发布后，DSH「添加插件」里直接填 `dsh-desktop-notify-win` 即可按包名安装；只推 GitHub 的话就填仓库地址。

> 本次会话的沙箱网络访问不了 GitHub（TLS/证书被挡），`git push` 与 `npm login` 需要在普通 PowerShell 窗口里执行。

## 新会话开场白（直接粘贴）

```
继续 D:\AI\dsh-desktop-notify 这个 DSH 通知插件。先读 HANDOFF.md、README.md 和 AGENTS.md。
0.6.0 已有透明玻璃+圆角、滑入动画、授权卡片「允许一次」、自定义提示音（上传 + 起止截取）。先刷新页面确认设置页的「提示音」区，再测一次真实审批的确认按钮。
改完按 HANDOFF 里的生效规则重新挂载并验证，验证结果贴日志。
```
