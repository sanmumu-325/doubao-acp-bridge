<p align="center">
  <img src="./docs/avatar.jpg" width="112" height="112" alt="orca-doubao-bridge avatar" style="border-radius: 24px;" />
</p>

<h1 align="center">orca-doubao-bridge</h1>

<p align="center">
  <a href="https://github.com/sanmumu-325/orca-doubao-bridge/actions/workflows/ci.yml"><img src="https://github.com/sanmumu-325/orca-doubao-bridge/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D18-339933.svg" alt="Node.js >= 18" /></a>
  <a href="https://agentclientprotocol.com/"><img src="https://img.shields.io/badge/Protocol-ACP%20v1-6366f1.svg" alt="Protocol: ACP v1" /></a>
</p>

<p align="center">
  <strong>简体中文</strong> | <a href="./README.en.md">English</a>
</p>

将字节跳动 **豆包 CLI（`@bytedance/doubao-cli`）** 以 **原生 Chat（ACP v1）+ 终端 CLI** 方式接入 **StablyAI Orca IDE** 的零依赖双向协议代理。

> 解决在 Orca 中使用豆包 CLI 时遇到的 `Unknown TUI agent "doubao"`、无法进入原生 Chat / Bot 界面、无法拉取模型与推理强度（`effort`）、权限模式与 Plan 模式不兼容以及多会话 `orca` CLI 身份串台等问题。（注：Orca 上游正在 `#90052` 中推进自定义 ACP/CLI 智能体，在正式版发布前或需要协议转译时可直接用本桥接层。）

> **模型与成本亮点**：接入后可在 Orca 中直接调用豆包 CLI 账号下的 **20+ 款模型**（豆包 2.2 / Kimi K3.1 / Qwen 4 Max / GLM 5.4 / DeepSeek 等）。目前 **`DeepSeek V4.1 Flash`（`1214`）有限时 `0.01x` 超低倍率**，配合豆包订阅的 **「小额免费」** 活动与赠送额度，日常代码辅助、Bot 巡检与多轮协作的单次消耗极低，大量小额调用直接显示免费*（具体倍率与活动有效期以豆包官方页面为准）*。

<p align="center">
  <img src="./docs/demo.png" width="760" alt="Orca IDE 中原生选择豆包 CLI、20+ 模型与推理强度效果截图" />
</p>

<p align="center">
  <img src="./docs/billing-free.png" width="520" alt="豆包订阅中 Orca 实际调用命中「小额免费」记录截图" />
</p>

> **免责声明**：本项目为独立社区适配工具，与 **ByteDance（字节跳动 / 豆包）** 及 **StablyAI（Orca）** 官方无任何隶属关系。本项目不绕过任何登录鉴权或付费机制，仓库中仅包含 AI 生成的示例二次元头像（`docs/avatar.jpg`），不附带第三方官方版权图标。

---

## 为什么需要这个桥接层？

目前 Orca IDE 的内置智能体清单为硬编码列表，尚未原生支持豆包 CLI，也暂不支持在 UI 中自由注册自定义 ACP 智能体。  
而新版 `@bytedance/doubao-cli`（已验证 `2.42.1`）已经原生提供标准 **ACP v1 JSON-RPC** 服务（`doubao --acp`），只是权限字段与模式协议和 Orca 的内置槽位略有差异。

本项目通过 Orca 官方提供的 **Command override**（命令覆盖），复用一个未安装的内置 ACP 槽位（**`GitHub Copilot CLI` / `copilot`**），在 Orca 与 `doubao --acp` 之间插入一层零依赖的 Node.js JSON-RPC 双向代理：

```text
Orca IDE (copilot 槽位)
   │  stdio JSON-RPC 2.0 (ACP v1)
   ▼
bin/doubao-orca-shim(.cmd) ──► src/doubao-orca-shim.cjs
   │  • allow_all (off/auto/on) ◄──► _permissions (ask_always/ask_risky/always_allow)
   │  • mode (#agent/#plan)     ◄──► session/set_mode (default/auto/bypass_permissions/plan)
   │  • model & effort 透传（支持全量模型与推理强度发现）
   │  • 仅在 session/new 首轮按需注入临时指令，零 Git 工作区脏文件
   │  • Per-Shim Named Pipe / Unix Socket Broker + stdio MCP Bridge（orca_cli）
   │    ──► 解决多会话共享 doubao.exe --type=service 导致的 Orca 身份串台
   ▼
@bytedance/doubao-cli (doubao --acp / doubao)
```

---

## 功能支持现状

在 Windows 11 + Orca `1.4.326` + `@bytedance/doubao-cli@2.42.1` 实机验收结果：

| 能力 | 状态 | 说明 |
|---|---|---|
| 原生 Chat 流式对话（多轮） | ✅ 已实测 | 支持 `orca agent launch / send / read` 及桌面端原生聊天 |
| 自动发现账号模型与推理强度 | ✅ 已实测 | 通过 ACP `session/new` 自动拉出全部可用模型与 `effort` 档位 |
| 三档权限切换（Ask / Auto / Full Access） | ✅ 已实测 | 双向映射至豆包 `ask_always / ask_risky / always_allow` |
| 原生 Plan 模式 | ✅ 已实测 | 切换 Plan 及退出后自动恢复原权限级别 |
| 工具调用与权限审批弹窗 | ✅ 已实测 | 读文件、写文件、PowerShell 命令及 `session/request_permission` |
| 跨进程会话恢复（`session/list` + `session/load`） | ✅ 已实测 | 重启进程后可通过 UUID 恢复历史与上下文 |
| 零工作区污染 | ✅ 已实测 | 借用 `copilot` 槽位，指令走 Orca 临时目录，不往仓库写 `QWEN.md` 等文件 |
| 终端 CLI / Source Control AI | ✅ 已实现 | 自动转译 `--reasoning-effort`、`--yolo`、`--prompt`、`--continue` 等参数 |
| UI 名称/图标改回“豆包” | ⚠️ 可选补丁 | 默认界面显示为 `GitHub Copilot`；可选使用 `scripts/patch-orca-ui.mjs`（见下文） |
| 终端模式 `-i <prompt>` 初始提示 | ⚠️ 单次执行 | 映射为 `doubao -p <prompt>`（执行后退出）；无初始提示时正常进入 TUI |
| 多智能体编排 / Bot 群聊互调 `orca` CLI | ✅ 已实测（MCP Broker） | `v0.2.0` 新增每会话独立 Named Pipe / Unix Socket Broker + `orca_cli` stdio MCP 工具，已在 Orca 桌面端双豆包并发双向 `send`/`reply` 实测通过、零 `consumer_fenced`（若模型偶尔误用内置 Shell 仍受上游单例守护进程限制，见下文） |

---

## 前置条件

1. 已安装 **Node.js >= 18**（如需使用可选的数据库自动配置脚本 `configure-orca-copilot.mjs`，需 **Node.js >= 22.5**）。
2. 已安装并登录 **豆包 CLI**：
   ```bash
   npm install -g @bytedance/doubao-cli
   doubao login
   doubao --version
   ```
3. 已安装 **Orca IDE**，且本机**未同时使用**原版 GitHub Copilot CLI（此方案会占用 `copilot` 槽位）。

---

## 快速开始（推荐：零侵入配置）

1. 克隆或下载本仓库到本地任意固定路径（建议路径不含空格），先跑一次测试确认环境正常：
   ```bash
   npm test
   npm run test:live
   ```
2. 打开 Orca **Settings → Agents**。
3. 在未安装列表中找到 **GitHub Copilot CLI** 并点击展开。
4. 在 **Command** 输入框中填入本仓库启动入口的绝对路径：
   - **Windows**：`<你的路径>\orca-doubao-bridge\bin\doubao-orca-shim.cmd`
   - **macOS / Linux**：`<你的路径>/orca-doubao-bridge/bin/doubao-orca-shim`（请先执行 `chmod +x bin/doubao-orca-shim`）
5. 保存后点击 **Re-detect**（重新检测），即可在 Orca 智能体列表中启用。

### 方式 B：用脚本自动写入 Orca 配置（可选，需先关闭 Orca 桌面端）
```bash
# 查看当前配置
npm run config:show

# 自动备份 profile-state.db 并写入 agentCmdOverrides.copilot
npm run config:set

# 一键撤回
npm run config:clear
```

---

## 可选实验功能：修改 Orca 界面显示名与图标

默认情况下，借壳后 Orca 界面中仍会显示 `GitHub Copilot` 名称和图标。如果你希望界面显示为 **豆包** 和自定义图标，可使用 [scripts/patch-orca-ui.mjs](scripts/patch-orca-ui.mjs)：

> **注意与原理说明**：
> - 该脚本属于 **非官方实验补丁**，仅修改 Orca `app.asar.unpacked/out/renderer/assets/` 下的解包渲染文件，不修改 `app.asar` 与主程序签名。
> - Electron 加载 `unpacked` 渲染模块时仍按 `app.asar` 文件头记录的原始字节长度截断读取，因此本脚本强制保证 **修改前后 UTF-8 字节长度 100% 严格相等**，并在写入前执行 `node --check` 语法校验与 SHA-256 原始文件备份。
> - **每次 Orca 自动更新都会覆盖补丁**，更新后需要重新执行 `--apply`。
> - 本仓库**不附带任何官方版权图标**；默认使用内置原创极简几何 SVG，你也可以用 `--icon` 指定自己本地的图片文件（`.webp` / `.svg` ≤ 1.2KB，或安装 `ffmpeg` 后自动压缩任意 `.png` / `.jpg` / `.ico`）。

```bash
# 1. 先预检（不改动任何文件）
npm run ui:dry-run

# 2. 关闭 Orca 后应用补丁（使用默认原创 SVG 图标）
npm run ui:apply

# 或使用仓库自带的二次元头像（docs/avatar.jpg）或你自己的本地图片（需本机有 ffmpeg 自动缩放，或直接提供 <=1.2KB 的 .webp/.svg）
node scripts/patch-orca-ui.mjs --apply --icon docs/avatar.jpg --name 豆包

# 3. 随时校验 SHA-256 一键无损还原
npm run ui:revert

# 4. 查看状态
npm run ui:status
```

---

## 多智能体编排与 Bot 群聊隔离机制（`v0.2.0` Per-Shim MCP Broker）

### 为什么需要专门隔离？
在实测 `@bytedance/doubao-cli@2.42.1` 时发现：`doubao --acp` 不支持 ACP `terminal/*` 客户端终端委托，所有内置 Shell 命令均托管给一个按当前 Windows 用户 SID 绑定的全局单例后台进程 `doubao.exe --type=service`（命名管道 `\\.\pipe\doubao-cli-control-v1-<SID>-js-service`），不会把每个 ACP 会话的 `ORCA_AGENT_SESSION_TOOL_TOKEN` 透传给子 Shell。

如果直接用内置 Shell 执行 `orca orchestration reply / send`，第二个豆包会话会被识别成第一个拉起守护进程的会话，触发 `consumer_fenced` / `bot_reply_not_yours`，或把回信路由到错误聊天；首个会话关闭后还会触发 `session_tool_caller_ended`。

### `v0.2.0` 的合规解法（不绕过 Orca 鉴权）
1. **Per-Shim 隔离 Broker**：当检测到运行在 Orca 会话环境中时，每个 `doubao-orca-shim.cjs` 实例启动专属本地 IPC Broker（Windows 使用命名管道 `\\.\pipe\orca-doubao-broker-<pid>-<rand>`，macOS/Linux 使用 `0600` 权限 Unix Socket），并生成 256-bit 随机 capability token；shim 退出即关闭管道并作废 token。
2. **Stdio MCP Bridge 自动注入**：在 `session/new` 与 `session/load` 中自动向 `mcpServers` 注入轻量级 stdio MCP 服务 `src/orca-mcp-bridge.cjs`（仅在 `env` 中传管道路径与随机 capability token，**绝不向 MCP 子进程暴露 `ORCA_AGENT_SESSION_TOOL_TOKEN`**）。
3. **原生身份执行**：豆包调用 MCP 工具 `orca_cli` → bridge 通过命名管道回连到**创建它的那个 shim** → 由该 shim 在自身真实的 Orca 进程环境里直接启动原生 `orca` 可执行文件（Windows 优先使用 `orca.exe` 而非 `orca.cmd`，避免 `cmd.exe` 对多行消息体报错）→ 完整保留 Orca 会话鉴权与围栏检查。
4. **实机验证结果**：已在 Orca `1.4.326` 中同时开启两个并发豆包会话（共享同一个 `doubao.exe --type=service`），完成 `S1 → orca orchestration send → 自动唤醒 S2 → orca orchestration reply → S1 收到回信` 全链路双向闭环，零 `consumer_fenced`。

### 客观边界说明
- `orca_cli` 依赖模型优先选用 MCP 工具而非内置 Shell（shim 已通过工具描述、首轮规则与 Agent Mail 提示大幅提高命中率，实机双会话均一次命中；但理论上仍无法在协议层物理拦截模型偶尔直接调用内置 Shell）。
- 彻底消除内置 Shell 的共享环境问题，仍需字节上游 `doubao-cli` 实现 ACP `terminal/*` 客户端委托或按请求透传 ACP 会话环境变量。
- 如需手动开关该特性，可使用环境变量 `DOUBAO_ORCA_DISABLE_MCP_BRIDGE=1`（关闭）或 `DOUBAO_ORCA_ENABLE_MCP_BRIDGE=1`（强制开启）。

---

## 调试与排障

在 Orca **Settings → Agents → 环境变量** 中为该智能体添加以下变量即可开启脱敏 JSONL 通信日志（自动过滤 `token / secret / cookie / apiKey` 并截断超长文本）：

- `DOUBAO_ORCA_SHIM_DEBUG=1`：输出到 `stderr`
- `DOUBAO_ORCA_SHIM_LOG=/path/to/shim.log`：追加写入指定日志文件
- `DOUBAO_CLI_ENTRY=/path/to/@bytedance/doubao-cli/scripts/run.cjs`：手动指定豆包 CLI 入口路径（当自动探测找不到时使用）

---

## 目录结构

```text
orca-doubao-bridge/
├── bin/
│   ├── doubao-orca-shim          # macOS / Linux 启动入口
│   └── doubao-orca-shim.cmd      # Windows 启动入口
├── src/
│   ├── doubao-orca-shim.cjs      # ACP v1 双向代理、CLI 转译 & Per-Shim IPC Broker
│   └── orca-mcp-bridge.cjs       # 按会话注入的 stdio MCP Bridge（orca_cli 工具）
├── scripts/
│   ├── configure-orca-copilot.mjs # 可选：离线写入 Orca profile-state.db
│   └── patch-orca-ui.mjs          # 可选：等字节长度 UI 改名改图标补丁（带备份回滚）
├── test/
│   └── test-shim.mjs             # 离线单元测试 & --live 真机 ACP 回归测试
├── .gitignore
├── LICENSE
└── package.json
```

---

## License

[MIT](./LICENSE)
