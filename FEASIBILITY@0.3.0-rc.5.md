# 系统通知（dsh-system-notification）

## 2026-12-24 立项前可行性调研：不借助辅助 App 的系统通知

### 目的与范围

- **背景**：本项目将开发 DSH 插件 `dsh-system-notification`，使 DSH 能通过系统通知接口发送通知。
- **本轮任务**：在不借助辅助 App 桥接、不改 DSH 安装包的前提下，调查能否利用 DSH app 自身已有的能力实现；据此决定是否进入开发。
- **环境与范围**：仅针对最新版 macOS（本机实测 `macOS 27.3`，build `26C62`）和当前 DSH Desktop `0.3.0-rc.5`。不评估低版本 macOS 与其他操作系统，也不以 DSH Web 在第三方浏览器中的通知作为交付路径。
- **轮次边界**：处于阶段一，只做调查与方案，不写插件实现代码、不安装插件、不重启 DSH。为取得运行证据，在本会话已运行的 DSH Desktop 中打开了自带的开发者工具（验证后已关闭），并在其页面控制台发过一条测试通知。

### 可行性

**结论：可行。** DSH Desktop 的主窗口是 Electron `BrowserWindow`，页面在 `dsh-app://app` 这个安全上下文里可以直接调用标准 **Web Notifications API**。在 Electron 44 的 macOS 实现中，该路径与主进程的 `Notification` 共用同一个 `NotificationPresenterMac`，最终交给 `UNUserNotificationCenter`，通知归属就是 DSH.app 自身（bundle identifier `com.deepseek.dsh`）。因此不需要辅助 App、原生扩展（native addon）或修改 DSH 安装包；只需要插件提供 Client 端（渲染页面）并在那里发起通知。Host 端插件不能直接调用 Electron API，只能负责接收请求并把请求交给 Client 端。

支持依据如下。

1. **当前安装满足 Electron 在 macOS 上发送通知的前提。**

   - `Runtime.getVersion` 返回 `0.3.0-rc.5`；本机 `sw_vers` 为 `macOS 27.3 (26C62)`。
   - Info.plist 中 `CFBundleIdentifier = com.deepseek.dsh`，版本 `0.3.0-rc.5`；Electron Framework 的 `CFBundleVersion` 为 `44.11.5`。
   - `codesign -dv --verbose=4` 显示 `Authority=Developer ID Application: Hangzhou DeepSeek Artificial Intelligence Co., Ltd (NAN929V4UM)`、`Notarization Ticket=stapled`、已启用 hardened runtime。
   - Electron 42 起，macOS 通知从已弃用的 `NSUserNotification` 迁移到 `UNNotification`；新 API 要求应用代码签名（[Electron 42 发布说明](https://www.electronjs.org/blog/electron-42-0)）。DSH.app 是 Developer ID 签名且已公证，满足该要求。

2. **DSH 渲染进程确实是安全上下文，并有通知权限。**

   - `app.asar/lib/main.js` 的 `createWindow` 使用 `BrowserWindow`，`webPreferences` 为 `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`。主窗口加载 `dsh-app://app/`；`protocol.registerSchemesAsPrivileged` 为该 scheme 打开了 `standard`、`secure`、`supportFetchAPI` 等特权，`protocol.handle` 把 app 请求转发给 Host。
   - 同文件的 `installMicrophonePermissions(session.defaultSession, ...)` 只对 `media` 做限制：其余权限在 `setPermissionCheckHandler` 直接返回 `true`，在 `setPermissionRequestHandler` 直接 `callback(true)`。因此 `notifications` 权限在 Electron/Chromium 层被放行，不会弹应用内的权限请求。
   - 在本会话的 `dsh-app://app` 页面控制台实测：`typeof Notification === "function"`、`Notification.permission === "granted"`、`isSecureContext === true`、origin 为 `dsh-app://app`。

3. **Electron 的渲染进程通知路径可用，且确实走系统通知中心。**

   - Electron 文档明确支持在渲染进程使用 Web Notifications API（[Notifications 教程](https://www.electronjs.org/docs/latest/tutorial/notifications)）。
   - 对照 Electron `v44.11.5` 源码：`shell/browser/notifications/platform_notification_service.cc` 的 `DisplayNotification` 经 `browser_client_->GetNotificationPresenter()`、`WebNotificationAllowed` 后调用 `notification->Show(options)`；macOS 的 `notification_presenter_mac.mm` 在构造 `NotificationPresenterMac` 时调用 `[UNUserNotificationCenter currentNotificationCenter] requestAuthorizationWithOptions:(Alert | Sound | Badge)`；`notification_center_delegate.mm` 的 `willPresentNotification` 返回 List、Banner、Sound；`cocoa_notification.mm` 用 `addNotificationRequest` 提交，成功后 `NotificationDisplayed`，`platform_notification_service.cc` 的 `NotificationDelegateImpl::NotificationDisplayed` 再向渲染进程派发 show 事件。
   - 运行实测：在 DSH Desktop 的页面控制台执行
     `new Notification('DSH 系统通知可行性验证', { body: '来自 DSH 渲染进程的测试通知', tag: 'dsh-notif-probe-…' })`，对象创建成功，其 `onshow` 回调输出了 `DSH_NOTIF_EVENT show dsh-notif-probe-…`。随后查询系统通知数据：`~/Library/Group Containers/group.com.apple.usernoted/db2/db` 的 `app` 表新增 `100 | com.deepseek.dsh`，`record` 表有 1 条 `app_id = 100` 的记录且 `delivered_date` 与创建时间吻合；`~/Library/Group Containers/group.com.apple.usernoted/Library/Preferences/group.com.apple.usernoted.plist` 的 `apps` 中出现 `bundle-id = com.deepseek.dsh`、`path = /Applications/DeepSeek Harness.app`、`auth = 7`（公开对照资料把 `auth = 7` 解释为已开启）。
   - 测试后已对通知对象调用 `close()` 进行清理（系统 `delivered` 表仍保留该条记录）。本次没有抓到可见横幅的画面（数据库 `record.presented` 为 `0`），没有点击通知验证 `click` / 窗口聚焦行为，也没有在“系统设置 → 通知”界面里核对显示样式；这些属于尚未完成的运行验证，见「问题与解决办法」。

4. **Host 插件不能直接使用 Electron 的 `Notification`，所以发送点必须是渲染进程。**

   - `main.js` 的 `DesktopHost.start` 用 `child_process.spawn` 启动 `@deepseek-ai/dsh-desktop-host/lib/index.js`，并通过 `desktopNodeEnvironment` 传入 `ELECTRON_RUN_AS_NODE=1`；也就是 Host（包含所有 Host 插件）运行在 Electron 的 Node mode 子进程里，而不是主进程。用相同环境执行 `require('electron')` 得到 `Cannot find module 'electron'`。
   - DSH.app 主进程确实导入了 Electron 的 `Notification`（`main.js` 顶部 import），但只用于强制更新提示（`Notification.isSupported()` → `new Notification({ title, body })` → `show()`）。`preload-app.cjs` 暴露的 `dshDesktop` 等桥接对象里没有通知相关成员；Host 到桌面主进程也没有供普通插件调用的通用通知 IPC。要在 Host 直接调用 `Notification` 就得改 DSH 壳层契约，这不属于插件自身的能力。
   - 对官方 `@deepseek-ai` 包做有界源码检索，没有发现产品代码调用 `new Notification(...)` / `Notification.requestPermission()`；`dsh-client-ui-account-notifications` 是账号公告在页面内的卡片，不是系统通知。因此这是需要插件新增的能力，而不是打开一个现成开关。

5. **有现成的插件接入点可以把 Host 请求交给 Client 端。**

   - 本机已有本地插件 `dsh-custom-css` 采用的做法可直接参照：Host 用 `ctx.inject(['webServer', 'connection', ...])`、`ctx.webServer.register({ kind: 'prefix', path, handler })` 注册仅 owner 可访问的 HTTP 路由；Client 用同源 `fetch(API_PREFIX)` 访问。DSH 的 `dsh-app://app` protocol handler 会把非静态资源请求转发到 Host，因此同源 Client 请求能到达插件路由。本插件可在该路由上用 SSE（或长轮询）把 Host 的“发通知”请求推给 Client。
   - Host 工具可按 `defineTool`（`@deepseek-ai/dsh-tools`）+ `ctx.tools.register` 的模式注册；Client 的 `dsh.client` 模块加载在页面里，`apply(ctx)` 中能够直接访问 `window.Notification`。
   - DSH 还有官方的 Host→Client 流式 Remote（`@Remote({ mode: 'stream' })`，经 `/api/remote.mux`）；但文档说明 Client 只能使用 `api-remotes` 在构建时显式选入的 Remote 贡献，适合已有业务包而不适合在本轮直接落地的本地 bundle，v1 不选它。
   - macOS 上关闭 DSH 主窗口时，`main.js` 的 `close` 处理器会 `preventDefault()` 并 `hideMainWindow(window)`；`window-all-closed` 仅非 darwin 退出。因此窗口隐藏时渲染进程仍在，理论上仍能发通知。应用退出、渲染进程崩溃或重新加载后就没有可用的页面，发送能力也就不存在。

### 核心进路

**建议进入阶段二，先做只支持 DSH Desktop + macOS 27 的最小版本：Host 工具发起请求，Client 在渲染进程用 Web Notifications 展示；不引入辅助 App，不改 DSH 壳层。**

1. **Host 半（`index.js`）**
   - 用 `@deepseek-ai/dsh-tools` 的 `defineTool` 经 `ctx.tools.register` 注册一个 Agent 工具，参数拟为 `{ title: string, body?: string, silent?: boolean }`，限制标题/正文长度并去掉控制字符。
   - 工具不直接“发送”，而是把请求交给插件自己的分发器：带 request id、短 TTL，等待当前已连接的桌面页面确认收到。没有 Client 连接或页面不在 `dsh-app:` 时返回明确失败原因。
   - 在 `ctx.inject(['webServer', 'connection', ...])` 中注册 owner-only 的 prefix 路由；按 `dsh-custom-css` 的 `admitOwner` 思路只允许 owner principal。SSE 或长轮询在这里承载 Host→Client 的推送与 ACK；SSE 是否会被路由/转发层缓冲，实施时实测，必要时退化为长轮询。
2. **Client 半（`client.js`，`dsh.client: { platform: 'web', immediately: true }`）**
   - 在 `apply(ctx)` 中订阅上述同源推送，并检测 `location.protocol === 'dsh-app:'`、`isSecureContext`、`typeof Notification === 'function'`；不满足时不启用并给可诊断日志，不把普通浏览器的通知当成 DSH 通知。
   - 收到请求后调用 `new Notification(title, { body, silent, tag: requestId })`，持有对象引用直到 close；绑定 `onclick`（先尝试 `window.focus()`，后续再验证按会话跳转）。UI 上不要求为了发送通知而挂载可见节点。
   - 增加一个设置处的“发送测试通知”入口与说明文字（例如 macOS 系统设置 → 通知 → DeepSeek Harness），让用户能触发首次系统注册并自行检查权限。不要把 `Notification.permission === "granted"` 当成 macOS 系统授权的证据（见下）。
3. **备选对比**
   - **DSH 主进程的 Electron `Notification`**：同属 DSH.app，但普通 Host 插件拿不到主进程 API，需要 DSH 上游新增桥接。当前不需要，不改。
   - **`osascript -e 'display notification …'`**：不需要额外 App，但它不是 DSH app 自身的通知路径，归属与图标通常是脚本宿主而不是 DSH；不满足目标，也绕开了“利用 DSH app 自身能力”，不选。
   - **打包 native addon / 辅助 App 桥接**：不等于使用 DSH 已有能力，还增加签名、二进制架构和更新维护成本；不在本次范围，不选。
   - **Typert Remote 流式调用**：官方 Host→Client 通道，但需要 Remote 生成产物并被 Client assembly 选入；对于本轮本地插件比已有 `webServer` 路由更重，v1 不选。
   - **只由 Client 监听已有会话状态（不做工具）**：可以实现“完成时提醒”一类固定触发，但不是通用的“发送通知”能力；不选为 v1 基线。

### 问题与解决办法

- **`Notification.permission` 不等于 macOS 的系统授权状态。** 主窗口所在的默认 session 的权限处理器固定放行非 `media` 权限，所以即使 macOS 里关闭了 DSH 的通知，渲染进程的 `Notification.permission` 仍会是 `granted`。应对：UI/工具结果只说“已交给页面/已构造通知”，不要声称“系统已展示”；提供测试入口，并在文案中引导用户到“系统设置 → 通知 → DeepSeek Harness”。（Electron 主进程有 `Notification.getHistory()`，但当前插件拿不到主进程；不依赖它。）
- **首次授权是异步的，且失败不会以渲染端的 `error` 事件可靠暴露。** `NotificationPresenterMac` 只在第一次创建通知时调用 `requestAuthorizationWithOptions`，随即提交该通知；如果授权状态尚未确定或刚被拒绝，首条可能被丢弃。源码中 `platform_notification_service.cc` 的页面通知 delegate 实现了 Displayed、Click、Closed，但没有把 `NotificationFailed` 转成页面事件。应对：用“发送测试通知”让用户主动触发/重试，首次之后按实际结果提示；不能保证首条必达。本次测试首条 `onshow` 已触发且系统 `auth=7`，但这只覆盖当前这台机器的当前状态。
- **Host→Client 没有现成的通用推送。** 采用插件自己的 owner-only 路由（SSE 或长轮询）时，要处理重连（Client 有 `connection/reset` 事件）、请求去重和 ACK；无 Client 在线时让工具明确失败，而不是假装已发送。路由处理要限制 body 大小和发送频率，并确认只接受 owner。引用 DSH 内部的 `dsh-app://app` origin 与 session 权限行为时，要在支持声明中固定 DSH 版本，并在 DSH/Electron 升级后重新核对。
- **通知内容可能暴露隐私、也可能被滥用为打扰。** title/body 会显示在通知中心和锁屏；v1 只接受短文本、提供 silent 选项并限制频率，不默认把完整会话内容写进通知。通知请求作为 Agent 工具仍受 DSH 工具权限控制。
- **生命周期边界。** 通知只能由存活的 DSH 桌面渲染进程发出：窗口隐藏（macOS 上会保留进程）还可以发，退出应用后就不行；没有后台常驻进程或定时唤醒，不能承诺应用未运行时通知。此点与“不借助辅助 App”的限制直接相关，需在 README 写明。
- **未完成的运行验证。** 可见横幅/通知中心呈现、点击回调与聚焦、多通知和 `tag` 替换、窗口隐藏时发送、系统设置中撤销权限后再发、普通浏览器 profile 下不启用，这些留待阶段二用实际插件逐项验证。调研测试已使 DSH 在 macOS 通知设置中注册（`auth=7`），这是本次调查留下的环境副作用；测试后已调用 `close()`，但系统 `delivered` 记录仍在。

## 2026-12-24 通用通知基础设施扩展调研：交互能力、开放 API 与功能模块

### 目的与范围

- **新增定位**：本插件是 DSH 与系统通知之间的**通用基础设施**，而不是一次性发送通知的窄接口。它要提供开放 API，覆盖自定义标题和文本、带按钮或选单的交互通知、内容自定义等场景；提供模块式功能管理；调用方注册 API 时须提交基本信息，并以只读方式展示；也可以编写挂载在本插件上、可管理的功能模块。
- **本轮任务**：按上述定位补充调查需要的信息与可落点，补写文档；**不进入阶段二**、不写实现代码。
- **沿用边界**：macOS 27（本机 `27.3`，build `26C62`）、DSH Desktop `0.3.0-rc.5`、Electron `44.11.5`；不借助独立辅助 App 桥接、不改 DSH 安装包。新增的“插件自带 native addon”候选是否满足“利用 DSH app 自身能力”，是下面需要用户裁定的边界问题。

### 可行性

**结论：前一轮的“渲染进程 Web Notification”结论仍然成立，但它只够承载简单通知，不足以支撑按钮/选单等交互能力；覆盖新定位需要先在主进程通知桥接、插件自带 native addon、或缩小能力范围三者之间作选择。开放 API、调用方登记、设置页与模块挂载在 DSH 中都有对应机制，但契约尚未确定。**

1. **标准 Web Notification 路径的能力上限决定了它只能做简单层。**

   - Electron `platform_notification_service.cc` 的 `DisplayNotification` 只把 Blink 通知数据的 title、body、tag、icon、silent 以及 requireInteraction 映射到 Electron `NotificationOptions`；没有传 `actions`、`hasReply`、`subtitle`、`sound`、`groupId` 等。它还会把 `has_reply` 固定为 false。因此，渲染进程能可靠覆盖的是标题/正文、icon、silent、tag 以及 show/click/close 事件；不能做系统级按钮、回复输入框、自定义声音、副标题或显式分组。
   - 上一轮提到的 `requireInteraction` 只映射为 `timeoutType = 'never'`；Electron 文档把 `timeoutType` 标为 Windows/Linux，`cocoa_notification.mm` 也不读取它。因此 macOS 上不能把它当作“常驻通知”的保证。
   - Web Notification 的 `actions` 不是 Electron 的受支持路径（Electron 的平台服务不会转发）；即使 Chromium 侧能构造，不能在 macOS DSH 渲染进程中依赖。
   - 因此渲染端方案可作为无原生依赖的**简单通知降级层**，不能冒充完整交互层。

2. **Electron 主进程的 `Notification` 提供了更多交互字段，但有明确平台边界。**

   - Electron `v44.11.5` 的 `Notification` 构造参数中，macOS 相关项包括 `title`、`subtitle`、`body`、`silent`、`icon`、`hasReply`、`replyPlaceholder`、`sound`、`actions`、`closeButtonText`、`id`、`groupId`；事件包括 `show`、`click`、`close`、`reply`、`action`、`failed`；还有 `Notification.getHistory()`、`Notification.remove(id)`、`Notification.removeGroup(groupId)`、`Notification.removeAll()` 等仅主进程可用的 macOS 能力。这些可支撑通知历史、清除、分组、回复和按钮回调。
   - `actions` 是 `NotificationAction[]`，`type` 可为 `button` 或 `selection`。`selection`（带 `items` 的下拉选单、`selectionIndex`）**仅 Windows**；Electron 文档明确 macOS 的 `button` 支持为「只有第一个作为主按钮，其余作为 hover 时显示的附加操作」，并注明与 `hasReply` 存在互斥限制（超出第一个的 action 会被忽略）。Apple UserNotifications SDK（本机 SDK 27.3）也只有 `UNNotificationAction` 和 `UNTextInputNotificationAction`，没有“带任意选项列表的下拉框”这种 action 类。若“选单”指系统通知内的下拉选择，则 macOS 没有该能力；可行的替代是按场景使用多个按钮 action、回复输入框，或点击通知后在 DSH 页面内展示选择界面。
   - **按钮能否出现还有打包前提。** Electron 44 文档要求 macOS 应用已签名，且 `Info.plist` 含 `NSUserNotificationAlertStyle = alert`。实测 DSH.app 的 `Info.plist` 没有任何通知相关键；用 native 探针读到的 `UNNotificationSettings` 为 `authorizationStatus=2`（authorized）、`alertStyle=1`（banner）、`alertSetting=2`、`soundSetting=2`、`badgeSetting=2`、`notificationCenterSetting=2`、`lockScreenSetting=2`、`criticalAlertSetting=0`。因此按当前打包不能假定附加按钮可见；可能需要 DSH 上游修改 Info.plist、或用户在系统设置中把 DSH 通知样式改为“提醒”，并在 macOS 27 上实测。这一项是按钮类需求的关键风险，不是单靠插件代码能解决的。
   - “自定义内容”也受系统框架限制：可定制的仍是标题、副标题、正文、icon/附件、声音、分组、action 文本与回复占位文本等字段；不能插入任意 HTML、任意控件或自定义视图。Electron 的 macOS 实现把 `icon` 作为 `UNNotificationAttachment` 处理；`userInfo`、`interruptionLevel`、`relevanceScore`、`filterCriteria` 等 `UNNotificationContent` 能力没有出现在 Electron 的公开选项中。

3. **主进程 `Notification` 仍然到不了普通插件，已确认两种继续路线。**

   - 沿用上一轮的证据：Host 运行在 `ELECTRON_RUN_AS_NODE=1` 子进程；DSH 的 preload 暴露的是 fileActions/browser/fileDrag/deviceInfo/keyboard/shortcuts/textures/updates 等特定对象，没有通知或通用 IPC 转发；主进程通知仅用于强制更新。**因此当前版本没有任何插件可用的官方主进程通知桥。**
   - **路线 A：DSH 壳层提供通知桥接**（preload 或 Host API）。这与 DSH 现有的主进程 `Notification` 及 `UNUserNotificationCenter` 授权流程一致，最能满足“用 DSH app 自身能力”的口径；但需要 DSH 上游改动，已安装的 `0.3.0-rc.5` 没有该能力，本轮无法在插件内完成。
   - **路线 B：插件在 Host 子进程里加载自带的 N-API addon，直接调用 `UserNotifications`。** 本轮用与 Host 相同的 `ELECTRON_RUN_AS_NODE=1` 启动方式和本机 DSH 可执行文件做了外部探针（临时 addon 已清理）：`NSBundle.mainBundle` 的 bundle id 是 `com.deepseek.dsh`、bundle path 是 `/Applications/DeepSeek Harness.app`、可执行文件在 DSH.app 内；`UNUserNotificationCenter.currentNotificationCenter` 可访问；`addNotificationRequest` 返回成功，`getDeliveredNotifications` 能看到探针通知，macOS `usernoted` 数据也出现新的 delivered 记录，之后用同一 API 移除成功。**这说明在 Host Node-mode 子进程里，插件自带的 native addon 能沿用 DSH.app 的身份发送原生通知，不需要另建辅助 App 或第二个 bundle id。**
   - 路线 B 尚未验证：带 `UNNotificationCategory` 的按钮 action、`hasReply`、点击/action/reply 的 delegate 回调是否能在 Host 子进程收到（DSH 主进程在第一次用 Electron `Notification` 时已经为该 bundle 设置了一个 `UNUserNotificationCenter` delegate）、与 Electron 主进程原有 category 的生命周期是否冲突、alertStyle=banner 下按钮是否显示、以及 addon 的架构/构建/签名维护成本。它调的是系统 UserNotifications API，不是 Electron 的 `Notification` 模块；是否仍属于“利用 DSH app 自身提供的功能”，以及是否接受插件分发 `.node` 二进制，需用户明确。
   - **不选路线**：`osascript`/外部 CLI 等仍会把归属放到脚本宿主并绕开 DSH 身份；独立 helper App 违反“无辅助 App”约束。上一轮已排除。

4. **开放 API、调用方登记与功能模块，在 DSH 插件机制里有落点。**

   - **服务暴露**：DSH 的 Host 插件可以用 Cordis `ctx.provide(name, value)` 或 `Service` 子类把能力挂到 `ctx` 上，其他插件通过 `inject`/`ctx.get` 消费；服务随提供者卸载而撤销（dsh-doc 的 `framework/service` 文档）。Client 插件同样能在浏览器 Cordis 上发布服务，内置包里已有 `ctx.provide('accountUi', ...)`, `ctx.provide('contextMenus', ...)` 等先例。因此“开放 API”可做成 Host 服务、Client 服务，或两者各一层；**需先确定调用方是谁**（只限其他 DSH 插件，还是也包括外部进程/HTTP）。若包含外部调用，现有 `webServer` 可提供 owner-only HTTP 路由，但会额外扩大安全面，不能默默默认。
   - **模块挂载**：Cordis 的 `ctx.plugin(plugin, ...args)` 可在当前上下文挂载一个函数/类/`{apply}` 插件并取得 fiber，父插件卸载时一并 dispose（dsh-doc `cordis-api/registry`）。这可以作为“挂载在本插件上的功能模块”的运行时基础：模块注册元数据、挂到子 context、停用时 dispose。还需确定模块来源与身份：随包自带、用户放置的 JS、还是独立的 DSH 插件/包；以及模块的元数据、配置 schema、启停与更新规则。若模块本身就是 DSH 顶层插件，则已有 Plugin Manager 可管理，但那就不是“挂载在本插件上”的独立概念。
   - **管理界面**：实测客户端槽位 `settings.section` 存在（`id`/`order`/`label` 注册，owner props 含 `close`），本地插件 `dsh-chat-mode` 已用它放独立设置页；`settings.general.group.notifications.item` 也存在，是“通用 → 通知”分组中的设置行（该分组在无贡献时隐藏）。建议用 `settings.section` 做调用方登记表、模块启停/配置、权限说明和测试通知入口；只读的调用方信息只渲染文本/属性列表，不提供编辑控件。
   - **持久化**：Host 服务 `storageDomain` 可打开声明式域（域/表 schema、KV 读写、单开约束），`settings`/`Config` 可承载用户可调配置；本地插件也有把状态写到 `$DSH_HOME/<plugin>/` 下 JSON 文件的先例（如 `dsh-chat-mode`、`dsh-custom-css`）。调用方/模块登记与启停状态若要在重启后保留，需要选一种持久化方式并处理 schema 版本、原子更新和无效记录；不要让 UI 直接改 `cordis.patch.yml` 来代表模块开关。
   - **调用方身份的限制**：Cordis 服务调用本身不带“已认证的调用方身份”。因此注册时提供的名称、版本、描述都是**调用方自报**，UI 的“只读”不等于“已验证”。可以做的是：要求唯一 `id`、校验/限长、把注册的生命周期绑到调用方效果上、在界面注明“由调用方提供”。建议最小必填字段为 `id`、`displayName`、`version`、`description`，可选 `homepage`/`icon`；字段集合和是否持久化仍需用户确认。
   - 交互事件如果要回到调用方，需要定义跨进程路由：若走渲染端，点击事件在页面，Host 调用方要经插件路由回传；若走主进程/原生层，`action`/`reply`/`click` 回调需从通知层进入本插件，再派发给已注册调用方。这个事件契约、同步/异步结果以及失败语义需要在实施前定好。

### 核心进路

**建议暂不以“渲染进程 Web Notification”进入阶段二：它能实现简单通知，但不能实现这次新增的按钮/选单类目标。先就下面两个关键决定取得用户确认，再进入阶段二。**

1. 若必须保留“不碰 DSH 壳层、仅插件”的限制，并且要真实的按钮/回复交互，**唯一已看到技术可能性的路线是 Host 内 native addon（路线 B）**；先做一个最小原型验证 action/reply delegate 与按钮可见性，再定产品 API。该路线的“是否算 DSH app 自身能力”需要事先确认。
2. 若可以改 DSH 上游，则优先请求主进程通知桥接（路线 A）；本插件只做通用服务、注册表、模块管理和设置页，这是长期最稳的边界。
3. 若两条都不可行，则本插件只能承诺简单通知层（标题/正文、silent、tag、click），并把“按钮/选单/回复/分组”等从新定位中移出，或在点击后改用 DSH 页面内交互。

**无论选哪条，插件自身建议的架构如下（仅为阶段一方案，不含实现）：**

- **Host API**：以 Cordis 服务对外提供 `registerCaller(info)` / 对应句柄上的 `notify(...)` 一类接口；注册校验唯一 id、返回句柄、释放时注销。`notify` 的能力按后端分层声明（例如简单层 vs 交互层），不接受当前后端不支持的字段而不报错。
- **安全与管理状态**：调用方登记表、模块注册表、启停/配置由 Host 持久化；Client 管理页经 owner-only 路由读取/修改，调用方基本信息只读展示。对“状态”保留来源标记（自报、未验证）。
- **模块机制**：以 Cordis `ctx.plugin` 为挂载/卸载基础，用元数据描述模块（id、标题、版本、说明、是否需要用户配置），以独立配置/持久化记录启停；先限定模块来源，避免无故引入任意代码加载面。
- **Client 层**：`settings.section` 管理页 + 可选的 `settings.general.group.notifications.item` 行；展示系统通知权限/样式提示、发送测试通知、已交付/操作能力差异，而不是受 `Notification.permission` 误导。若需要 Client 调用 API，再用 Client 服务开放一个命名空间。
- **权限与隐私**：通知正文可能出现在锁屏和通知中心；模块和调用方都可以请求发送，因此需要频率限制、长度限制、是否允许敏感正文的设置，以及只对 owner 暴露的管理路由。

### 问题与解决办法

**需要用户确认的产品/边界信息（会直接改变方案）：**

1. **“按钮或选单”是否包含系统通知里带任意选项的选单？** macOS 27 的 UserNotifications SDK 与 Electron 44 都没有这种可选列表控件；若指的是按钮、回复输入框或 hover 显示的附加操作，则主进程/原生路线可覆盖，但需处理上面的 Info.plist/样式前提。
2. **是否接受插件自带 native addon？** 它不是独立 App，不需要第二个 bundle id，且本轮探针已验证可沿用 `com.deepseek.dsh` 身份；但它直接调用 UserNotifications、不是 Electron 的 `Notification`，是否满足“利用 DSH app 自身提供的功能”需要明确。若不接受，是否接受改为请 DSH 上游新增主进程通知桥接？
3. **“开放 API”面向谁？** 仅其他 Host 插件、也包括 Client 插件、还是 DSH 之外的本地进程/HTTP？前者用 Cordis 服务即可，后者需要额外的认证、授权和审计设计。
4. **“功能模块”的定义与来源？** 是本插件内置模块、用户放入的文件、还是独立 DSH 插件包；由谁安装和更新；启停状态是否要跨重启保留；“挂载在插件上”希望达到什么级别的隔离。
5. **调用方信息最小必需字段是什么？** 建议 `id`、`displayName`、`version`、`description`，其余可选；确认是否需要图标、主页、来源类型、安装位置等。
6. **第一版哪些场景是必须项？** 按钮、回复、分组/历史/清除、声音、图片、常驻、点击后打开会话等的优先级不同，决定是分层落地还是等待上游桥接。

**仍需技术验证的信息：**

- route B 的 `UNNotificationCategory` action/reply 是否能在 Host 子进程里被 delegate 收到；点击 “action” 后是否会把 DSH 带到前台；`setNotificationCategories` 与 Electron 主进程的 category 管理是否冲突。在未证实前不能声称“按钮可用”。
- 在 DSH 当前 `alertStyle=banner`、Info.plist 无 `NSUserNotificationAlertStyle` 情况下，按钮/hover 操作是否真的出现，以及用户把通知样式改为 Alerts 后是否可用（Electron 文档的要求与社区现象有差异，需要 macOS 27 实测）。
- native addon 在真实 Host 插件中的加载路径、架构（arm64/x64）与打包验证；DSH 的 hardened runtime 已关闭 library validation，因此本轮从 `/tmp` 加载探针成功，但实际插件的构建链、安装与更新、卸载清理尚未验证。
- Web Notification 方案始终只能做简单层；不准备把“在页面里点通知再用弹层选菜单”伪装成系统通知内的按钮/选单能力。若采用这种回退，需在文档与 API 中明确说明。
- 历史/移除/分组管理依赖主进程或 native 层；渲染端没有这些接口。若做“通知中心管理”UI，需先有对应桥接/native 层，并考虑与 DSH 自己的强制更新通知共存。
- 调用方登记/模块配置的持久化位置（`storageDomain` 还是插件自有文件）、schema 演进、模块卸载后的资源清理与权限回收，需先定型再写实现。

## 2026-12-24 首个可用版本实施记录（v0.1.0）

### 目的与范围

- **用户决定**：通知缩到简单通知（自定义标题和文本，点击只要激活 DSH 窗口）；开放 API 只面向 DSH 插件；功能模块只允许启停**固定内置**功能，初步为「模型回复全部输出完成时通知」「模型回复因授权/提问等功能暂停时通知」；插件只负责“何时发送何种内容”，其他由系统层接管。
- **本轮**：进入阶段二，实现并安装 `0.1.0` 首个可用版本。仅支持 DSH Desktop `0.3.0-rc.5` + macOS 27；暂不发布到远端。

### 可行性

- 沿用前两轮证据：DSH Desktop 渲染进程在 `dsh-app://app` 安全上下文里可使用 Web Notifications API，DSH 的默认 session 放行 `notifications` 权限；通知归属 `com.deepseek.dsh`。Host 插件不能直接访问 Electron `Notification`，因此实际发送点固定在 Client 渲染页面。
- 既有 DSH 扩展点足以承载本版本：Cordis Host 服务（`ctx.provide`）让其他 Host 插件注入 `ctx.systemNotifications`；`session/event` 的 `turn/end` 可判断回复完成；`approval/request` 与 `user-questions/request` 可判断等待授权/提问；`settings.section` 可容纳设置页；`ctx.webServer.register` + `ctx.connection` 可提供 owner-only 路由和 SSE。
- 关键实现约束来自上游行为：
  - 两个交互请求是 waterfall，DSH UI 的 answerer 是可能直接 claim、不调用 `next()` 的监听者；本插件因此用 `ctx.on(..., { prepend: true })` 先观察，再原样返回 `next()`，不拥有决策。
  - 完成通知以 `turn/end.reason.kind === 'completed'` 为准，排除 subagent 会话；错误/中止/`max-tokens` 不发送。
  - API 调用方身份只能自报：`registerCaller` 必填 `id`/`displayName`/`version`/`description`，设置页只读展示；Cordis 调用不提供可信调用方身份。
  - 没有 page 订阅者时 `notify` 返回 `no-window`，本版本不缓存补发。

### 核心进路

- **实际方案**：全部为 Host 插件服务 + Client Web Notification，不引入 native addon 或 Electron 主进程改动。
  - `index.js`：暴露 `ctx.systemNotifications.registerCaller(info)`，返回 `{ info, notify({title, body?}), dispose() }`；`notify` 只接受简单标题/正文（标题必填 ≤200，正文可选 ≤2000）。`notify` 结果区分 `ok`、`no-window`、`superseded`、`stopped`。
  - Host 路由 `/dsh-system-notification/api`：`GET /state`、`POST /module`（只接受两个固定 id）、`GET /events`（SSE）。全部经 `ctx.webServer` + `ctx.connection` 的 owner 校验；非 owner 返回 403。
  - `client.js`：`EventSource` 接收 `type: 'show'` 请求，调用 `new Notification(title, { body })`；`onclick` 调用 `window.focus()`。内置通知以结构化 `kind` + 会话标题发送，由 Client 侧按 `ctx.locale` 生成中/英文文案；自定义 API 通知直接用调用方提供的文本。
  - `settings.section` 设置页：两项固定内置功能的开关、只读调用方列表；`settings.section.icon` 提供铃铛图标。未引入自定义“模块注册 API”，也不能编辑内置功能定义。
  - `state.js`：只持久化模块启停到 `$DSH_HOME/dsh-system-notification/state.json`，校验字段、原子写入；默认两项均启用。
- **和阶段一方案的差异**：
  - 没有实现 Host 工具或通用“开放 HTTP API”；API 确定为 **Host 插件服务**。Client 插件 API、外部进程 API 不在一版范围。
  - 不处理通知权限/提示音/样式/点击后的会话跳转；仅调用 `window.focus()`。通知权限、展示与系统设置由 macOS/DSH 接管。
  - 没有采用此前讨论的 native addon 或 DSH 上游桥接路线，因为用户最终把范围缩到简单通知。
  - 内置通知文案由 Client 的界面语言决定，而非 Host 端写死中文。

### 问题与解决办法

- **如何看到 waterfall 上的交互请求**：直接使用 `ctx.on('approval/request')` 或 `ctx.on('user-questions/request')` 会在 DSH UI answerer 之后注册；UI 若 claim 就不会调用 `next()`，观察者将收不到。改用 `{ prepend: true }` 前置观察并在每次调用中无副作用地 `return next()`；Host 契约探针断言了 `prepend` 以及 `next` 的返回值原样传递。
- **怎样定义“回复全部输出完成”**：选 `session/event` 的 `turn/end && reason.kind === 'completed'`，而不是 `agent/status` 的 idle（后者也会在失败、取消后出现）。排除 `header.origin === 'subagent'` 或 `delegationDepth > 0` 的委派会话，避免子任务完成刷屏。
- **如何通知 Host 插件调用方**：最终没有提供 `storageDomain`/HTTP 的公共接口，而是用 Cordis 服务的 `registerCaller` 句柄；`dispose` / 重新登记处理 HMR 和身份更新。设置页每 2.5 秒拉取 `GET /state`，调用方登记只活在当前 Host 生命周期内。
- **状态和 UI**：README 记录 API 与边界；设置页按本地插件风格只使用 DSH 主题 token，不依赖 `dsh-client-ui-primitives`。设置页的开关写入状态文件并即时影响 Host 监听器（监听器每次事件时读取当前模块状态）。
- **运行验证**：
  - `npm run build` 全部通过（含 Host 契约检查与 8 项单元检查）：状态路由、SSE 帧、两种内置触发、启停持久化、未知模块/非 owner 拒绝、调用方注销。`state.js` 的异常文件回退也覆盖。
  - `plugin_manager.install_bundle` 返回 `application: applied`，`list_plugins` 中该插件 `fiberPhase: active`；`Slots.listSubTree('settings.section')` 显示 `dsh-system-notification` occupant `active: true`，并实际打开设置页确认了文案、开关、调用方空态。
  - 通过设置页切换「回复完成」开关：UI 与 `state.json` 同步从 `true` 变 `false`，再切回 `true` 恢复原状。
  - 临时 Host 探针插件调用 `ctx.systemNotifications.registerCaller` 与 `notify({title, body})`：得到 `{ok:true, recipients:1}`；macOS `usernoted` 的 DSH record 从 2 条增至 3 条（新记录时间吻合），设置页读到只读调用方信息；移除探针后调用方从设置页消失。探针和 `/tmp` 中相关文件已清理。
  - 用 `setTimeout(() => window.focus(), ...)` 在 Safari 为前台时后台运行于 DSH 页面；计时器因后台节流被延迟，但最终将 DSH 带到前台（`lsappinfo` 确认）。没有人工点击真实系统通知验证 `onclick` 的具体时序。
  - 未做：真实一轮模型回复结束/真实审批/提问事件的端到端触发（由 Host 契约探针直接驱动监听器验证逻辑，未在 UI 里故意触发审批或提问）；真实点击系统通知；窗口隐藏/最小化时点击后的窗口显示；系统权限撤销状态。
  - 安装后已关闭测试打开的设置页和开发者工具；系统通知设置中的 DSH 登记仍保留（上一轮调研副作用）。

## 2026-12-25 设置页内置功能样式对齐内置设置项（v0.1.1）

### 目的与范围

- 按用户要求对设置页的内置功能区做 **UI 样式优化**，字体层级、卡片、行分隔与开关组件参照 DSH 内置设置项；不改通知触发、Host API、状态文件格式或功能语义。
- 同时让「已登记的调用方」区域沿用同一套设置页样式，保持页面字体、卡片与行间距一致。

### 可行性

- 读取了 DSH 内置设置的真实源样式，作为本次对齐基准：
  - `dsh-client-ui-settings-general/src/client/GeneralSection.module.css`：页面标题 `18px/28px`、字重 500；分组标题 `13px/22px`、字重 500；卡片 `padding: 0 16px`、`0.5px` 边框、`var(--dsw-radius-xl)`、`var(--dsw-alias-settings-card-fill)`。
  - `dsh-client-ui-settings-general/src/client/DeveloperToolsRow.module.css`：设置行为 `padding: 16px 0`、`border-bottom: 0.5px solid var(--dsw-alias-border-l2)`；标题 `14px/20px`；说明 `margin-top: 4px`、`12px/18px`、`label-secondary`。
  - `dsh-client-ui-primitives/src/client/Switch.tsx` / `Switch.module.css`：36×20 轨道、2px 内边距、16px 圆形 thumb；关闭轨道 `border-l3`、开启 `brand-primary`；thumb 关闭用 `--dsw-alias-switch-thumb`，开启用 `--dsw-alias-label-primary-foreground`；焦点环使用 `--dsw-focus-ring-*` token。
- 继续遵守 dsh-doc 的 Client 插件实践：不 require `dsh-client-ui-primitives`，而是复制同样的标记、token 与交互（保留 `role="switch"`、`aria-checked`、`aria-label`、disabled 与焦点环）。

### 核心进路

- `client.js` 的 `STYLE_TEXT` 改为内置设置页的字号/行高/字重、`settings-card-*` 卡片 token、行分隔与内边距；页面结构改成「页头 + 分组标题 + 卡片 + 设置行」，分组内可带说明文字。
- 内置功能开关改为内置 `Switch` 的结构：按钮内放一个 `.dsn-switch-thumb` span，由 CSS 状态决定位置与颜色；可访问名回到功能标题本身，状态仍由 `aria-checked` 表达。
- 调用方列表也使用相同的卡片、行分隔、14px/20px 名称、12px/18px 次要信息与说明。
- 不修改 CSS 之外的行为；`package.json` 版本由 `0.1.0` 升至 `0.1.1`（UI 样式变化），README 的 Harness 版本声明保持 `0.3.0-rc.5`。

### 问题与解决办法

- 优化后的 Client 代码由 DSH 的 Client HMR 直接送到已打开页面，无需重启 Host；在 DSH 设置中实际打开「系统通知」页并与「通用设置」页对照，页面标题、分组标题、卡片、设置行与开关的字号/间距/圆角层级一致。
- UI 改造后重新用页面开关切到关闭再切回启用，确认 `aria-checked` 与 Host 状态仍联动，恢复两项启用。
- `npm run verify` 全部通过；`git diff --check` 无空白问题。改样式期间出现并已删除 macOS sidecar（`.DS_Store`），提交前工作区只保留 `client.js`、`package.json` 与本 FEASIBILITY 记录的预期变更。
- 未对窄窗口/移动宽度做专门适配回归；页面宽度与内置设置页一致使用 100% 可伸缩布局，不新增固定宽度。
