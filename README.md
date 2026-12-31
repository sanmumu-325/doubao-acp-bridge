<p align="center">
  <img src="https://raw.githubusercontent.com/sanmumu-325/doubao-acp-bridge/main/docs/avatar.jpg" width="112" height="112" alt="doubao-acp-bridge avatar" style="border-radius: 24px;" />
</p>

<h1 align="center">doubao-acp-bridge</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/doubao-acp-bridge"><img src="https://img.shields.io/npm/v/doubao-acp-bridge.svg" alt="npm version" /></a>
  <a href="https://github.com/sanmumu-325/doubao-acp-bridge/actions/workflows/ci.yml"><img src="https://github.com/sanmumu-325/doubao-acp-bridge/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D18-339933.svg" alt="Node.js >= 18" /></a>
  <a href="https://agentclientprotocol.com/"><img src="https://img.shields.io/badge/Protocol-ACP%20v1-6366f1.svg" alt="Protocol: ACP v1" /></a>
</p>

<p align="center">
  <strong>简体中文</strong> | <a href="./README.en.md">English</a>
</p>

将字节跳动 **豆包 CLI（`@bytedance/doubao-cli`）** 以 **原生 Chat（ACP v1）+ 终端 CLI** 方式接入 **StablyAI Orca IDE**、**T3 Code** 及任意 **通用 ACP 客户端** 的零依赖双向协议代理。

> 解决在 Orca（原生 Custom ACP `v1.4.328+` 及旧版 `copilot` 槽位）、T3 Code 等客户端中接入豆包 CLI 时遇到的 `_permissions` 缺少 `category` 导致 `-32602` 报错、多会话 `orca` CLI 身份串台（`consumer_fenced`）、以及 Windows 下 `doubao_mcp_helper.exe` 拦截本地 HTTP MCP 的问题。

> **模型与成本亮点**：接入后可在 Orca 中直接调用豆包 CLI 账号下的 **20+ 款模型**（豆包 2.2 / Kimi K3.1 / Qwen 4 Max / GLM 5.4 / DeepSeek 等）。目前 **`DeepSeek V4.1 Flash`（`1214`）有限时 `0.01x` 超低倍率**，配合豆包订阅的 **「小额免费」** 活动与赠送额度，日常代码辅助、Bot 巡检与多轮协作的单次消耗极低，大量小额调用直接显示免费*（具体倍率与活动有效期以豆包官方页面为准）*。

<p align="center">
  <img src="https://raw.githubusercontent.com/sanmumu-325/doubao-acp-bridge/main/docs/demo.png" width="760" alt="Orca IDE 中原生选择豆包 CLI、20+ 模型与推理强度效果截图" />
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/sanmumu-325/doubao-acp-bridge/main/docs/billing-free.png" width="520" alt="豆包订阅中 Orca 实际调用命中「小额免费」记录截图" />
</p>

> **免责声明**：本项目为独立社区适配工具，与 **ByteDance（字节跳动 / 豆包）** 及 **StablyAI（Orca）** 官方无任何隶属关系。本项目不绕过任何登录鉴权或付费机制，仓库中仅包含 AI 生成的示例二次元头像（`docs/avatar.jpg`），不附带第三方官方版权图标。

---

## 为什么需要这个桥接层？

即便是 **Orca `v1.4.328+`** 已原生上线 Custom ACP（`#90052`），直接裸连 `doubao --acp` 依然会遇到三个硬坑：
1. **三档权限报 `-32602`**：Orca Custom ACP 默认只匹配 `category: "mode"` 或回退 `configId: "mode"`，而 `@bytedance/doubao-cli@2.42.1` 返回的 `_permissions` 没有 `category` 字段，导致配置 `auto`（`ask_risky`）等三档权限直接报错。
2. **多 Bot / 多会话并发 `orca` CLI 串台（`consumer_fenced`）**：豆包 CLI 的内置 Shell 全部托管给按 Windows 用户 SID 绑定的全局单例守护进程 `doubao.exe --type=service`，不透传单会话 `ORCA_AGENT_SESSION_TOOL_TOKEN`。
3. **HTTP MCP 不可用**：豆包 CLI 仅支持 stdio MCP，且 Windows 下 `doubao_mcp_helper.exe` 会阻断子进程直连 `127.0.0.1` TCP。

本桥接层提供零第三方依赖的 Node.js 协议适配与每进程独立 IPC Broker，同时覆盖三种客户端形态：
- **`--client=orca-custom`（推荐，Orca `v1.4.328+` 原生 Custom ACP）**：零借壳、零改包、原生名字与头像、原生三档权限、多 Bot `orca_cli` 隔离、HTTP MCP 转译。
- **`--client=orca`（兼容 Orca `<= 1.4.327` 或需要原生 Plan 按钮与零 `AGENTS.md` 写入）**：通过 `copilot` 槽位命令覆盖运行。
- **`--client=t3` / `--client=generic`**：面向 T3 Code、Zed 等通用 ACP 客户端，提供 ACP v2→v1 协商与 Named Pipe / Unix Socket HTTP-to-stdio MCP 桥。

```text
Orca IDE (Custom ACP / copilot 槽位) · T3 Code · Generic ACP Client
   │  stdio JSON-RPC 2.0 (ACP v1)
   ▼
bin/doubao-acp-bridge.js  /  bin/doubao-orca-shim(.cmd)
   └──► src/doubao-orca-shim.cjs
         • orca-custom : 为 _permissions 补 category:"mode" + orca_cli 隔离 + HTTP MCP 桥
         • orca        : allow_all/mode(#agent/#plan) 双向映射 + 零工作区污染 + orca_cli 隔离
         • t3/generic  : ACP v1 显式协商 + Named Pipe/Unix Socket HTTP-to-stdio MCP 桥
   ▼
@bytedance/doubao-cli (doubao --acp / doubao)
```

---

## 功能支持现状

在 Windows 11 + Orca `1.4.326`～`1.4.328` + `@bytedance/doubao-cli@2.42.1` 实机验收结果：

| 能力 | 状态 | 说明 |
|---|---|---|
| Orca `copilot` 槽位全功能接入（推荐） | ✅ 已实测 | 支持 Bot/启动器内提前选 **20+ 模型 + 推理强度滑块**、原生 **Plan 模式**、三档权限、零 `AGENTS.md` 写入、多 Bot `orca_cli` 隔离 |
| Orca `v1.4.328+` 原生 Custom ACP（`--client=orca-custom`） | ⚠️ 已实测（受 Orca 限制） | 无需借壳/改包、原生名字与头像、三档权限不报 `-32602`、支持 `orca_cli` 隔离；**但 Orca `1.4.328` 的 Bot/启动器前端暂不支持为 Custom ACP 提前选模型与推理强度**（需进聊天后切）、暂无原生 Plan 按钮且会写 `AGENTS.md` |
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
| T3 Code & 通用 ACP 客户端支持 | 🧪 已实现（`v0.3.0`） | 新增纯 Node 入口 `bin/doubao-acp-bridge.js`、`--client=t3\|generic\|orca`、显式 ACP v1 协商、以及基于 Named Pipe / Unix Socket 的 HTTP-to-stdio MCP 桥（已通过双并发 `doubao --acp` HTTP/SSE `tools/call` 真机回归，欢迎在 T3 Code UI 中反馈） |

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

## 快速开始

### 两种 Orca 接入方式怎么选？（`v1.4.328` 实机对比）

| 对比项 | 方案 A：`copilot` 槽位（目前日常体验最佳） | 方案 B：Orca `v1.4.328+` 原生 Custom ACP |
|---|---|---|
| 新建 Bot / 启动器里提前选 20+ 模型与推理强度 | ✅ 完整支持（左侧标签 + 模型列表 + 滑块） | ❌ Orca `1.4.328` 前端仅显示单个按钮，暂不可提前挑模型（需进会话后再切） |
| 原生 Plan 模式按钮 | ✅ 支持 | ❌ Orca `1.4.328` 暂未开放 |
| 工作区零污染（不写 `AGENTS.md`） | ✅ 指令走临时目录 | ⚠️ 会在工作区写入 `<!-- orca:begin -->` 到 `AGENTS.md` |
| 三档权限（Ask / Auto / Full Access） | ✅ 支持 | ✅ 经 `--client=orca-custom` 支持（裸连会报 `-32602`） |
| 多 Bot / 多会话 `orca_cli` 并发隔离 | ✅ 支持 | ✅ 支持 |
| 原生名称与图标、升级不掉 | ⚠️ 默认显示 Copilot，可选运行 `patch-orca-ui.mjs`（实测 `1.4.328` 可用） | ✅ 原生支持，升级永不覆盖 |

### 方案 A（推荐，完整体验）：Orca `copilot` 槽位命令覆盖

**方式一（最简，npm 全局安装，无需克隆仓库）**：
```bash
npm install -g doubao-acp-bridge
```
然后在 Orca **Settings → Agents → GitHub Copilot CLI → Command** 中直接填 `doubao-orca-shim`（或填 `where doubao-orca-shim` / `which doubao-orca-shim` 查到的绝对路径），保存后点 **Re-detect** 即可。

**方式二（从源码仓库运行）**：
1. 克隆仓库到固定路径并验证：
   ```bash
   git clone https://github.com/sanmumu-325/doubao-acp-bridge.git
   cd doubao-acp-bridge
   npm test
   npm run test:live
   ```
2. 打开 Orca **Settings → Agents**，在未安装列表中找到 **GitHub Copilot CLI** 并展开。
3. 在 **Command** 输入框中填入本仓库启动入口的绝对路径：
   - **Windows**：`<你的路径>\doubao-acp-bridge\bin\doubao-orca-shim.cmd`
   - **macOS / Linux**：`<你的路径>/doubao-acp-bridge/bin/doubao-orca-shim`（请先执行 `chmod +x bin/doubao-orca-shim`）
4. 保存后点击 **Re-detect**（重新检测），即可在聊天和 Bot 中选到全部 20+ 模型、推理强度和 Plan 模式。

### 方案 B：Orca `v1.4.328+` 原生 Custom ACP（免改包、不占 Copilot 槽位）

如果你本机正在使用原版 GitHub Copilot CLI，或不希望在更新后重跑 UI 补丁，打开 Orca **设置 → 智能体 → 添加自定义智能体 → 聊天界面 (ACP)**：
- **名称**：`豆包`（或 `Doubao`） / **ID**：`doubao`
- **命令 & 参数**（二选一）：
  - **最简（免克隆，直接 `npx`）**：命令填 `npx`，参数填 `-y doubao-acp-bridge --client=orca-custom`（或先 `npm i -g doubao-acp-bridge`，命令填 `doubao-acp-bridge`，参数填 `--client=orca-custom`）
  - **本地源码**：命令填 `node`，参数填（⚠️ **Windows 请务必使用正斜杠 `/`**，因为 Orca 参数框会把未加引号的反斜杠 `\` 当转义符吃掉）：
    ```text
    C:/path/to/doubao-acp-bridge/bin/doubao-acp-bridge.js --client=orca-custom
    ```
- **高级选项 → 图标 URL**（可选）：
  `https://raw.githubusercontent.com/sanmumu-325/doubao-acp-bridge/main/docs/avatar.jpg`
- **高级选项 → 登录命令**（可选）：`doubao login`
- **高级选项 → 由智能体执行的 ACP 权限模式 ID**（开启三档权限，避免 `-32602`）：
  - 请求批准：`ask_always`
  - 接受编辑：留空
  - 替我批准：`ask_risky`
  - 完全访问：`always_allow`
- 点 **测试连接** 通过后点 **添加智能体** 即可。

#### 用脚本自动写入 `copilot` 槽位配置（可选，需先关闭 Orca 桌面端）
```bash
# 查看当前配置
npm run config:show

# 自动备份 profile-state.db 并写入 agentCmdOverrides.copilot
npm run config:set

# 一键撤回
npm run config:clear
```

---

## 在 T3 Code 及其他通用 ACP 客户端中使用（`v0.3.0`）

针对直接拉起可执行文件 + 逐行字面参数、不经 shell 展开的客户端（如 [T3 Code](https://github.com/pingdotgg/t3code)、Zed 或 Orca Custom ACP），本仓库提供客户端无关的纯 Node 入口 **`bin/doubao-acp-bridge.js`**（无需 `.cmd` 包装、无需占用 Orca 的 `copilot` 槽位）：

### 1. 在 T3 Code UI 中配置
打开 **Settings → Providers → Add provider → Set up manually → Run a local command**：
- **方式一（最简，免克隆仓库）**：
  - **Command**：`npx`（或先 `npm i -g doubao-acp-bridge` 后直接填 `doubao-acp-bridge`）
  - **Arguments（逐行填写）**：
    ```text
    -y
    doubao-acp-bridge
    --client=t3
    ```
- **方式二（本地克隆源码）**：
  - **Command**：`node`（或 Node.js 绝对路径，如 `C:\Program Files\nodejs\node.exe`）
  - **Arguments（逐行填写）**：
    ```text
    C:\path\to\doubao-acp-bridge\bin\doubao-acp-bridge.js
    --client=t3
    ```
  *(不传 `--client=t3` 也会通过 `T3CODE_THREAD_ID` / `T3_ACP_MCP_ENDPOINT` 或 `initialize.clientInfo.name` 自动识别为 `t3` 模式；其他 ACP 客户端可传 `--client=generic`，还可通过 `--instructions-file <路径>` 附加常驻指令文件。)*

参考 `providerInstances` 配置形状（以 T3 Code 实际设置字段为准）：
```jsonc
// ~/.t3/userdata/settings.json
{
  "providerInstances": {
    "doubao": {
      "driver": "acpRegistry",
      "displayName": "豆包 CLI",
      "enabled": true,
      "config": {
        "source": "local",
        "commandPath": "node",
        "commandArgs": [
          "C:\\path\\to\\doubao-acp-bridge\\bin\\doubao-acp-bridge.js",
          "--client=t3"
        ]
      }
    }
  }
}
```

### 2. `v0.3.0` 在 T3 Code / 通用模式下的核心适配
- **跳过 Orca 专属改写**：不合成 Orca 的 `allow_all` 与 `#agent/#plan` URL，不注入 `orca_cli` 工具和 Orca 提示规则，直接透传豆包原生 `modes`（含 `plan`，天然匹配 T3 Code 的 Plan/Build 切换）与 `configOptions`。
- **显式 ACP v1 协商**：当客户端优先发 `protocolVersion: 2`（如 T3 Code）或缺少 `clientInfo.name` 时，自动规整为 ACP v1 并向客户端声明 `mcpCapabilities.http: true`。
- **通用 HTTP-to-stdio MCP 桥（经 Named Pipe / Unix Socket Broker）**：
  - 豆包 CLI 只接受 stdio MCP（拒绝 HTTP/SSE），且在 Windows 下 `doubao_mcp_helper.exe` 会阻止子进程直连 `127.0.0.1` TCP（导致 T3 自带的 `acp-mcp-bridge` 子进程也会连接失败）。
  - `v0.3.0` 会自动拦截 `session/new` / `session/load` 中的 **原始 HTTP MCP 服务** 以及 **T3 Code 的 `acp-mcp-bridge` 条目**（含 `T3_ACP_MCP_ENDPOINT` / `T3_ACP_MCP_AUTHORIZATION` / `T3_ACP_MCP_TOOL_EXPOSURE`），将其重写为经本地 Named Pipe / Unix Socket 回连当前 shim 主进程的 `src/http-mcp-bridge.cjs`：由 shim 主进程代发 Streamable HTTP（支持 JSON、SSE `text/event-stream`、服务端 `ping`、`t3-tool-exposure`、`server/discover` 兼容回退及会话关闭 `DELETE`），**绝不把授权头暴露给 MCP 子进程**。
- **并发隔离边界（客观说明）**：经由 MCP 桥转发的 `t3-code` 及用户 HTTP MCP 工具均按线程完全隔离（已通过双并发 `doubao --acp` 实机 JSON/SSE `tools/call` 回归）；但若模型通过豆包内置 Shell 命令直接读取进程环境里的 `T3CODE_THREAD_ID` / `T3_ACP_MCP_CALL`，仍受限于豆包上游单例 `doubao.exe --type=service` 守护进程。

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
- `DOUBAO_BRIDGE_CLIENT=auto|orca|orca-custom|t3|generic`：强制指定客户端模式（等价于 `--client=...`）
- `DOUBAO_BRIDGE_INSTRUCTIONS_FILE=/path/to/rules.md`：附加常驻指令文件（等价于 `--instructions-file`）
- `DOUBAO_BRIDGE_DISABLE_HTTP_MCP=1`：关闭 HTTP-to-stdio MCP 桥
- `DOUBAO_CLI_ENTRY=/path/to/@bytedance/doubao-cli/scripts/run.cjs`：手动指定豆包 CLI 入口路径（当自动探测找不到时使用）

---

## 目录结构

```text
doubao-acp-bridge/
├── bin/
│   ├── doubao-acp-bridge.js      # 客户端无关的纯 Node.js ACP v1 入口（推荐 T3 Code / 通用客户端）
│   ├── doubao-orca-shim          # macOS / Linux 启动入口（兼容 Orca CLI + ACP）
│   └── doubao-orca-shim.cmd      # Windows 启动入口（兼容 Orca CLI + ACP）
├── src/
│   ├── doubao-orca-shim.cjs      # ACP v1 双向代理、多客户端分支 & Per-Shim IPC Broker
│   ├── orca-mcp-bridge.cjs       # Orca 专属 stdio MCP Bridge（orca_cli 工具）
│   └── http-mcp-bridge.cjs       # 通用 HTTP-to-stdio MCP Bridge（经 Named Pipe / Unix Socket）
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
