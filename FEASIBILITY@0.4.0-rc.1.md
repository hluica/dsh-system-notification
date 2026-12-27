# 适配 DSH 0.4.0-rc.1（版本门槛与 Cordis 服务键）

## 2026-12-27 升级适配（v0.1.2）

### 目的与范围

- **问题**：DSH 升级到 `0.4.0-rc.1` 后，本 bundle 因 `engines.dsh: ^0.3.0-rc.5` 不匹配而被 `incompatible-version` 拒绝，无法启用。
- **范围**：版本范围；Host Web 路由注入键；host-contract 断言；注释与 README。通知触发、SSE、状态文件与开放 API 不变。

### 可行性

- 安装的 `@deepseek-ai/dsh` 清单版本为 `0.4.0-rc.1`；《综合更新指南》§5.1 要求迁移 `connection.authentication`，其余章节逐项核对：本插件未使用工作区环境、会话停止、辅助模型、压缩配置、timer、Agent 迁移、会话搜索、Client 组合、PTC 或 Forge 接口。
- 本插件历史会话标题读取使用 `sessionTitle` 与 `ctx.on(..., { prepend: true })`，均不在 0.4 迁移项内。

### 核心进路

- `package.json`：`engines.dsh` 与 `peerDependencies["@deepseek-ai/dsh"]` 改为 `^0.4.0-rc.1`，插件版本提升为 `0.1.2`。
- `index.js`：Host 注入键改为 `connection:authentication`，同步注释。
- `scripts/host-contract.mjs`：Web 注入断言加入新键。
- README：Harness 版本声明与适用范围的 DSH Desktop 版本更新为 `0.4.0-rc.1`。

### 问题与解决办法

- 无行为逻辑差异；探针不检查旧键所以不会因改名失败，已主动补充新键断言防止回归。
- `npm run verify` 全绿（Host 契约探针、观察者与状态文件测试）；验证前清理了系统自动重建的 `.DS_Store`。`plugin_manager.list_bundles` 显示本 bundle 为 `enabled: true` 且无 `error`。
- **运行期验证（2026-12-27 重启后）**：`plugin_manager.list_plugins` 中 `include:dsh-system-notification` 为 `enabled: true`、`fiberPhase: active`、无错误；`list_bundles` 中本 bundle 版本 `0.1.2`、`enabled: true`、`error: null`；`/dsh-system-notification/api/state` 探测返回 `401 unauthorized`；用户确认 UI 无错误。未主动触发系统通知，以免打扰。
