# @local/dsh-system-notification — 系统通知

最后实质性修改于Harness版本：0.3.0-rc.5

让 DeepSeek Harness 在 macOS 上发送简单的系统通知，提供一个面向 DSH 插件的开放 API，并把调用方信息只读地展示在设置页。首个版本只支持「自定义标题和文本」的通知；点击通知调用页面 `window.focus()` 尝试激活 DSH 窗口，其余显示与权限由 macOS 接管。

## 使用与效果

安装后在 **设置 → 系统通知** 中有两件事：

- **内置功能**：固定内置的两项功能只能整体启用或停用，默认都启用。
  - 「模型回复全部输出完成时通知」：当一轮模型回复以 `completed` 正常结束时发送通知。子代理（`subagent`）的轮次不发送。
  - 「模型回复因授权/提问暂停时通知」：当工具发起授权请求（`approval/request`）或模型提问（`user-questions/request`）时发送通知。
- **已登记的调用方**：其他 DSH Host 插件通过开放 API 注册时提交的基本信息；此列表只读。

设置写入插件自己的状态文件，不写 profile 的 `cordis.patch.yml`：

```text
$DSH_HOME/dsh-system-notification/state.json
（默认 ~/.dsh/dsh-system-notification/state.json）
```

通知只包含标题和正文；内置通知的正文会带会话标题（如果该会话已有标题）。通知文案按界面语言取中文或英文。本插件不管理 macOS 通知权限、通知中心、提示音或按钮/操作——这些都由系统层负责。

## 开放 API（DSH Host 插件）

Host 插件通过 Cordis 服务 `ctx.systemNotifications` 调用。调用方**必须先注册**，注册时提供以下四项必填基本信息：

| 字段 | 含义 | 上限 |
| --- | --- | --- |
| `id` | 调用方唯一标识（不可含空白） | 160 |
| `displayName` | 显示名 | 120 |
| `version` | 调用方版本 | 64 |
| `description` | 用途说明 | 500 |

这四个字段是调用方**自报**的信息；没有经过认证。设置页按原样只读显示。

```js
// 另一个 Host 插件的 index.js
export const inject = ['systemNotifications']

export function apply(ctx) {
  const caller = ctx.systemNotifications.registerCaller({
    id: '@local/my-plugin',
    displayName: 'My plugin',
    version: '1.0.0',
    description: 'Notifies when a long task has finished.',
  })

  // 插件卸载时撤销登记，并让旧句柄失效。
  ctx.effect(() => () => caller.dispose())

  caller.notify({
    title: 'My plugin',
    body: 'The long task has finished.', // 可选
  })
}
```

`registerCaller(info)` 返回句柄：

- `info`：规范化后的只读调用方信息。
- `notify({ title, body? })`：提交一条通知；`title` 必填、非空，最多 200 字符；`body` 可选，最多 2000 字符。返回 `{ ok: true, recipients }` 或 `{ ok: false, reason: 'no-window' | 'superseded' | 'stopped' }`。`no-window` 表示当前没有已连接的 DSH 桌面页面；本版本不排队补发。
- `dispose()`：注销该登记。同一 `id` 再次注册会替换旧登记，旧句柄随即失效。

登记只存在于当前 Host 进程的生命周期中；调用方插件卸载或 DSH 重启后，需要重新注册。设置页每 2.5 秒刷新一次，所以刚注册的调用方最多几秒后会出现在只读列表中。

## 工作原理

1. Host 半（`index.js`）监听 `session/event` 与两个交互请求事件，按内置功能的启停状态生成请求；公开 API 也在 Host 半。
2. Host 半在 `ctx.webServer` 注册仅 owner 可访问的前缀路由 `/dsh-system-notification/api`：
   - `GET /state`：模块状态与调用方列表；
   - `POST /module`：启停某个固定内置功能（`{ id, enabled }`）；
   - `GET /events`：Server-Sent Events 推送。
3. Client 半（`client.js`）在同一页面的 `dsh-app://app` 源上建立 `EventSource`，收到请求后调用标准 Web Notifications API `new Notification(title, { body })`；`onclick` 调用 `window.focus()`。
4. 设置页在 `settings.section` 中注册，使用 DSH 主题变量，不依赖额外前端库。

没有 Electron 主进程 Notification、没有辅助 App、没有 native addon。Host 插件运行在 Node-mode 子进程，拿不到 Electron 的 `Notification` 模块，所以实际显示点固定在 DSH 桌面渲染页面里。

## 依赖与构建

本插件没有外部运行时依赖，`package.json` 不声明 `dependencies`，因此也没有 `deps.lock.json` / `node_modules/`。Host 只使用 Node builtins 与本包的 `state.js`。

构建脚本与 `local-plugins/build-system/` 的参考副本逐字节同步；`scripts/host-contract.mjs` 和 `scripts/test.mjs` 属于本插件自己的检查：

```bash
npm run build      # 物化依赖 + 校验（本插件无依赖）+ Host 契约探针
npm run verify     # 只做校验，包含单元测试与 Host 契约探针
npm run clean
```

`host-contract` 在哑 Cordis 上下文中挂载真实 Host 半，并驱动状态路由、SSE、两个内置触发路径、启停与调用方注销；`test.mjs` 覆盖校验和状态文件读写。探针都在临时 `DSH_HOME` 下运行，不写真实配置。

## 适用范围与边界

- 仅考虑 **最新版 macOS（本机验证 27.3）+ DSH Desktop 0.3.0-rc.5**；低版本 macOS 与其他平台不在范围。
- 仅“简单通知”：自定义标题和文本；不包含按钮、选单、回复输入框、声音、副标题、图标、分组、历史或通知中心管理。
- 通知只能由存活的 DSH 桌面渲染页面发出。窗口隐藏时进程仍在，通常仍能收到；退出 DSH 后不会发送，也没有后台常驻或补发队列。
- `Notification.permission` 只表示 Electron/Chromium 的页面权限，不等于 macOS 的系统授权。若用户在系统设置中关闭了 DSH 的通知，页面仍可能显示 `granted`，插件也不能可靠读取系统授权或保证首条通知显示。
- 点击通知调用 `window.focus()`；如果系统把应用带到前台但窗口仍隐藏/最小化，最终是否显示窗口取决于 DSH 现有的 activation/window 行为和 macOS 语义。
- 完成通知只匹配 `turn/end` 的 `completed`；用户中止、错误、`max-tokens` 等其它结束原因不通知。子代理的轮次不触发完成通知。等待授权/提问属于所有会话（包括子代理），会通知。
- API 仅对 **DSH Host 插件** 开放，不是外部进程/HTTP 的公共 API，也不是 Client（浏览器）插件服务。Host 半与 Client 半之间内部使用的 owner-only HTTP 路由不属于开放 API。

## 故障排查

- **设置里没有“系统通知”**：确认插件已在 DSH Desktop 中安装并启用；本地 bundle 的 Host 代码修改通常需要重启/重建 Host 后才生效，Client 代码由 DSH 的本地 HMR 更新。
- **功能开启但收不到通知**：确认通知由存活的 DSH Desktop 窗口发出（不要退出应用）；到 **系统设置 → 通知 → DeepSeek Harness** 确认系统允许通知。`Notification.permission` 显示 granted 不能证明系统允许。
- **调用方列表为空**：没有 Host 插件调用 `registerCaller`，或调用方刚注册（设置页最多 2.5 秒刷新）；列表只反映当前 Host 进程内的登记。
- **调用 `notify` 返回 `no-window`**：没有已连接的 DSH 桌面页面（例如 DSH 未运行窗口或页面刚重新加载）。本版本不缓存补发。
- **内置通知没有触发**：检查对应功能在设置页是否启用；完成通知要求 `turn/end.reason.kind === 'completed'`，等待通知由 `approval/request` / `user-questions/request` 触发。如果 `$DSH_HOME/dsh-system-notification/state.json` 无法写入，启停切换会报错。
- **状态文件位置**：`$DSH_HOME/dsh-system-notification/state.json`，默认 `~/.dsh/dsh-system-notification/state.json`。可手工查看或重置；下次启动会校验，非法值回退到默认。

---

## 许可证

MIT License，详见 [LICENSE](./LICENSE)。
