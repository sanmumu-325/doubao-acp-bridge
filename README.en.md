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
  <a href="./README.md">简体中文</a> | <strong>English</strong>
</p>

Zero-dependency bidirectional **ACP v1 JSON-RPC** bridge and HTTP-to-stdio MCP broker to use ByteDance's **Doubao CLI (`@bytedance/doubao-cli`)** inside **StablyAI Orca IDE**, **T3 Code**, and generic **ACP clients** — with Native Chat UI, Bots, live model & reasoning effort discovery, 3-tier permissions, Plan mode, tool approval, cross-process session resume, and per-session MCP isolation.

> **Why connect Doubao CLI to Orca?** Besides unlocking **20+ models** (Doubao 2.2, Kimi K3.1, Qwen 4 Max, GLM 5.4, DeepSeek, etc.) natively inside Orca, **`DeepSeek V4.1 Flash (1214)` currently has a limited-time `0.01x` multiplier**, and Doubao subscription's **Small-Usage Free (`小额免费`)** promotion makes everyday coding, Bot checks, and multi-turn orchestration virtually free across small turns *(exact multipliers and promotional periods are subject to ByteDance Doubao's official terms)*.

<p align="center">
  <img src="https://raw.githubusercontent.com/sanmumu-325/doubao-acp-bridge/main/docs/demo.png" width="760" alt="Doubao CLI running natively inside Orca IDE with 20+ models and reasoning effort selector" />
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/sanmumu-325/doubao-acp-bridge/main/docs/billing-free.png" width="520" alt="Doubao subscription billing history showing Orca turns waived under the Small-Usage Free promotion" />
</p>

> **Disclaimer**: Independent community project unaffiliated with **ByteDance (Doubao)** or **StablyAI (Orca)**. Does not bypass any authentication or billing controls, and bundles no third-party copyrighted icons (`docs/avatar.jpg` is an AI-generated sample anime avatar).

---

## Why This Exists

Even with **StablyAI Orca `v1.4.328+`** adding native Custom ACP (`#90052`), pointing Orca directly at `doubao --acp` still hits three real-world blockers:
1. **`-32602` on 3-tier permissions**: Orca Custom ACP resolves `permissionModes` by looking for `category: "mode"` (falling back to `configId: "mode"`), whereas `@bytedance/doubao-cli@2.42.1` advertises `_permissions` with **no `category` field**.
2. **Multi-Bot / multi-session `consumer_fenced` collisions**: Doubao CLI's built-in shell executes inside a single global per-user daemon (`doubao.exe --type=service`) that freezes the first session's `ORCA_AGENT_SESSION_TOOL_TOKEN`.
3. **Broken HTTP MCP**: Doubao CLI only supports stdio MCP servers, and on Windows `doubao_mcp_helper.exe` blocks loopback TCP (`127.0.0.1`) from MCP subprocesses.

`doubao-acp-bridge` is a zero-dependency Node.js ACP v1 adapter + per-shim IPC broker supporting three client modes:
- **`--client=orca-custom` (Recommended for Orca `v1.4.328+` Custom ACP)**: Native name & custom icon (survives updates), 3-tier permissions (`ask_always` / `ask_risky` / `always_allow`), per-session `orca_cli` MCP isolation, and HTTP-to-stdio MCP bridging.
- **`--client=orca` (Orca `<= 1.4.327` or legacy `copilot` slot)**: Full Plan mode toggle + zero workspace `AGENTS.md` writes via `agentCmdOverrides.copilot`.
- **`--client=t3` / `--client=generic`**: For T3 Code, Zed, and generic ACP clients — explicit ACP v1 negotiation + Named Pipe / Unix Socket HTTP-to-stdio MCP broker.

```text
Orca IDE (Custom ACP / `copilot` slot) · T3 Code · Generic ACP Client
   │  stdio JSON-RPC 2.0 (ACP v1)
   ▼
bin/doubao-acp-bridge.js  /  bin/doubao-orca-shim(.cmd)
   └──► src/doubao-orca-shim.cjs
         • orca-custom : tags `_permissions` with category:"mode" + `orca_cli` broker + HTTP MCP bridge
         • orca        : allow_all/mode(#agent/#plan) mapping + temp-dir instructions + `orca_cli` broker
         • t3/generic  : explicit ACP v1 negotiation + Named Pipe/Unix Socket HTTP-to-stdio MCP bridge
   ▼
@bytedance/doubao-cli (`doubao --acp` / `doubao`)
```

---

## Feature Matrix

Verified end-to-end on Windows 11 + Orca `1.4.326`–`1.4.328` + `@bytedance/doubao-cli@2.42.1`:

| Capability | Status | Notes |
|---|---|---|
| Orca `copilot` slot integration (Recommended today) | ✅ Verified | Full Bot/launcher 20+ model list & effort slider, native Plan mode, 3-tier permissions, zero `AGENTS.md` writes, and `orca_cli` multi-Bot isolation |
| Orca `v1.4.328+` Native Custom ACP (`--client=orca-custom`) | ⚠️ Verified (Orca UI limits) | Zero slot hijack / zero UI patching, native name & avatar, 3-tier permissions without `-32602`, `orca_cli` isolation; **however Orca `1.4.328`'s Bot/launch picker does not yet show a model/effort list for Custom ACP agents** (must switch inside chat), lacks a Plan toggle, and writes `AGENTS.md` |
| Native Chat streaming (multi-turn) | ✅ Verified | Works in Orca Desktop Chat UI and `orca agent launch / send / read` |
| Automatic model & effort discovery | ✅ Verified | Discovers all models and reasoning effort levels via ACP `session/new` |
| Permissions (Ask / Auto / Full Access) | ✅ Verified | 1:1 bidirectional mapping to `ask_always / ask_risky / always_allow` |
| Native Plan mode | ✅ Verified | Toggles `plan` mode and restores previous permission mode on exit |
| Tool calls & permission approval dialogs | ✅ Verified | File read, file write, shell commands, and `session/request_permission` |
| Cross-process session resume | ✅ Verified | `session/list` + `session/load` with UUID restores history and context |
| Zero Git workspace pollution | ✅ Verified | Uses `copilot` temp-dir instructions; never writes files into your repo |
| Terminal CLI & Source Control AI | ✅ Implemented | Translates `--reasoning-effort`, `--yolo`, `--prompt`, `--continue`, etc. |
| Rename UI label & icon to Doubao | ⚠️ Optional patch | Default UI shows `GitHub Copilot`; optional exact-byte-length patch included |
| Terminal `-i <prompt>` initial prompt | ⚠️ One-shot | Maps to `doubao -p <prompt>`; bare launch enters interactive TUI |
| Multi-agent orchestration / Bot `orca` CLI calls | ✅ Verified (MCP broker) | `v0.2.0` injects a per-shim Named Pipe / Unix Socket broker + `orca_cli` stdio MCP tool; verified end-to-end across 2 concurrent Orca Doubao sessions (`send` → auto-wake → `reply`) with zero `consumer_fenced` (built-in shell fallback still subject to upstream singleton daemon; see below) |
| T3 Code & generic ACP clients | 🧪 Implemented (`v0.3.0`) | Standalone Node entry `bin/doubao-acp-bridge.js`, `--client=t3\|generic\|orca`, explicit ACP v1 negotiation, and Named Pipe / Unix Socket HTTP-to-stdio MCP bridging (verified via live dual-thread `doubao --acp` JSON/SSE `tools/call` regression; live T3 Code UI feedback welcome in `#1`) |

---

## Quick Start

### Prerequisites
- **Node.js >= 18** (`>= 22.5` if using the optional `configure-orca-copilot.mjs` DB helper)
- Installed & logged-in Doubao CLI:
  ```bash
  npm install -g @bytedance/doubao-cli
  doubao login
  doubao --version
  ```
- Orca IDE installed (and you are not actively using GitHub Copilot CLI in Orca)

### Choosing an Orca Setup (`v1.4.328` Comparison)

| Feature | Option A: `copilot` slot (Best UX today) | Option B: Orca `v1.4.328+` Custom ACP |
|---|---|---|
| Pick from 20+ models & reasoning effort in Bot / launch picker | ✅ Full rail tab + model list + slider | ❌ Orca `1.4.328` renders only a single bottom row (no pre-launch model picker) |
| Native Plan mode toggle | ✅ Supported | ❌ Not yet exposed in `1.4.328` |
| Zero Git workspace writes | ✅ Temp-dir instructions | ⚠️ Writes `<!-- orca:begin -->` to `AGENTS.md` |
| 3-tier permissions (Ask / Auto / Full Access) | ✅ Supported | ✅ Supported via `--client=orca-custom` (raw `doubao --acp` fails `-32602`) |
| Multi-Bot `orca_cli` isolation | ✅ Supported | ✅ Supported |
| Native name/icon surviving updates | ⚠️ Optional `patch-orca-ui.mjs` (verified on `1.4.328`) | ✅ Native, survives all updates |

### Option A (Recommended Today): `copilot` Slot Command Override
**Fastest (global npm install, no clone needed):**
```bash
npm install -g doubao-acp-bridge
```
Then open Orca **Settings → Agents → GitHub Copilot CLI**, set **Command** to `doubao-orca-shim` (or its absolute path from `where doubao-orca-shim` / `which doubao-orca-shim`), save, and click **Re-detect**.

**Or from a local clone:**
1. Clone this repository to a stable local folder (avoid spaces in path) and verify:
   ```bash
   npm test
   npm run test:live
   ```
2. Open Orca **Settings → Agents** → expand **GitHub Copilot CLI**.
3. Set **Command** to the absolute path of the bridge launcher:
   - **Windows**: `<repo>\bin\doubao-orca-shim.cmd`
   - **macOS / Linux**: `<repo>/bin/doubao-orca-shim` (run `chmod +x bin/doubao-orca-shim` first)
4. Save and click **Re-detect**.

### Option B: Orca `v1.4.328+` Native Custom ACP (No Slot Hijack / No UI Patch)
Open Orca **Settings → Agents → Add agent → Chat (ACP)**:
- **Name**: `Doubao` (or `豆包`) / **ID**: `doubao`
- **Command & Args** (choose one):
  - **Zero-clone (`npx`)**: Command `npx`, Args `-y doubao-acp-bridge --client=orca-custom` (or `npm i -g doubao-acp-bridge` then Command `doubao-acp-bridge`, Args `--client=orca-custom`)
  - **From local clone**: Command `node`, Args (⚠️ **Use forward slashes `/` on Windows** — Orca's args parser treats unquoted backslashes `\` as escapes):
    ```text
    C:/path/to/doubao-acp-bridge/bin/doubao-acp-bridge.js --client=orca-custom
    ```
- **Advanced → Icon URL** *(optional)*: `https://raw.githubusercontent.com/sanmumu-325/doubao-acp-bridge/main/docs/avatar.jpg`
- **Advanced → Login command** *(optional)*: `doubao login`
- **Advanced → Permission modes** (enables all 3 tiers natively without `-32602`):
  - Ask: `ask_always`
  - Auto: `ask_risky`
  - Full access: `always_allow`
- Click **Test connection** and save.

---

## Using with T3 Code & Generic ACP Clients (`v0.3.0`)

For ACP clients that invoke an executable + literal argument array directly without shell expansion (such as [T3 Code](https://github.com/pingdotgg/t3code), Zed, or Orca Custom ACP), use the standalone Node entry **`bin/doubao-acp-bridge.js`** (no `.cmd` wrapper and no need to occupy Orca's `copilot` slot):

### T3 Code Setup
In T3 Code, open **Settings → Providers → Add provider → Set up manually → Run a local command**:
- **Zero-clone (`npx`)**:
  - **Command**: `npx` (or install globally with `npm i -g doubao-acp-bridge` and set Command to `doubao-acp-bridge`)
  - **Arguments** (one per line):
    ```text
    -y
    doubao-acp-bridge
    --client=t3
    ```
- **Or from a local clone**:
  - **Command**: `node` (or absolute path to `node.exe`)
  - **Arguments** (one per line):
    ```text
    C:\path\to\doubao-acp-bridge\bin\doubao-acp-bridge.js
    --client=t3
    ```
  *(`--client=t3` is also auto-detected from `T3CODE_THREAD_ID` / `T3_ACP_MCP_ENDPOINT` or `initialize.clientInfo.name`; use `--client=generic` for other ACP clients, and optionally `--instructions-file <path>` for standing instructions.)*

### What `v0.3.0` Handles for T3 Code / Generic Clients
- **No Orca-specific option synthesis**: In `t3` / `generic` mode, skips Orca's synthetic `allow_all` and `#agent/#plan` URLs, skips `orca_cli` injection, and passes through Doubao's native `modes` (including `plan`, matching T3 Code's Plan/Build toggle) and `configOptions`.
- **Explicit ACP v1 negotiation**: Normalizes ACP v2 preview `initialize` requests to `protocolVersion: 1` (ensuring a non-empty `clientInfo.name`) and advertises `mcpCapabilities.http: true`.
- **Named Pipe / Unix Socket HTTP-to-stdio MCP broker (`src/http-mcp-bridge.cjs`)**:
  - Doubao CLI only accepts stdio MCP servers, and on Windows `doubao_mcp_helper.exe` blocks loopback TCP (`127.0.0.1`), which breaks direct stdio-to-HTTP bridges like T3's `acp-mcp-bridge`.
  - `v0.3.0` intercepts both raw ACP `{ type: "http", url, headers }` entries and T3 Code's `acp-mcp-bridge` stdio entries (carrying `T3_ACP_MCP_ENDPOINT` / `T3_ACP_MCP_AUTHORIZATION` / `T3_ACP_MCP_TOOL_EXPOSURE`), routing them through the owning shim's Named Pipe / Unix Socket broker. The shim parent performs the Streamable HTTP requests (`application/json`, `text/event-stream` SSE, server-initiated `ping`, `t3-tool-exposure`, `server/discover` fallback, and `DELETE` teardown) **without ever exposing auth tokens to MCP subprocesses**.
- **Concurrency boundary**: Per-thread MCP tools (`t3-code` and routed HTTP MCP servers) are strictly isolated per shim (verified live across 2 concurrent `doubao --acp` sessions). Shell commands executed inside Doubao's built-in shell that inspect `T3CODE_THREAD_ID` / `T3_ACP_MCP_CALL` remain subject to Doubao's upstream singleton `doubao.exe --type=service` daemon.

### Optional: Experimental UI Rename & Icon Patch
If you want Orca's UI to display **Doubao** and a custom icon instead of `GitHub Copilot`:
- Preserves **exact UTF-8 byte-length parity** on unpacked renderer assets (required because Electron reads `stat.size` from `app.asar`'s header even for `unpacked: true` files; changing size causes module truncation).
- Validates patched JS syntax with `node --check` and creates SHA-256 verified backups in `backups/<version>/`.
- Uses a minimal original built-in SVG by default; pass `--icon <local-image>` to embed your own avatar (`.webp`/`.svg` ≤ 1.2KB, or any `.png`/`.jpg`/`.ico` auto-resized via `ffmpeg`).
- Re-run `--apply` after Orca auto-updates.

```bash
npm run ui:dry-run
npm run ui:apply
# Or with the bundled anime avatar (docs/avatar.jpg) or your own local image:
node scripts/patch-orca-ui.mjs --apply --icon docs/avatar.jpg --name Doubao
# Revert cleanly anytime:
npm run ui:revert
```

---

## Multi-Agent Orchestration & Bot Isolation (`v0.2.0` Per-Shim MCP Broker)

### Background
`@bytedance/doubao-cli@2.42.1` does not implement ACP `terminal/*` client delegation. All built-in shell commands execute inside a single global per-user daemon (`doubao.exe --type=service`, bound on Windows to `\\.\pipe\doubao-cli-control-v1-<USER_SID>-js-service`), which inherits only the first launching session's `ORCA_AGENT_SESSION_TOOL_TOKEN`. Calling `orca orchestration reply / send` from the built-in shell in a second Doubao chat therefore fails with `consumer_fenced` / `bot_reply_not_yours` (or `session_tool_caller_ended` once the first session closes).

### How `v0.2.0` Solves It (Without Bypassing Orca Auth)
1. **Per-Shim IPC Broker**: Inside an Orca session, each `doubao-orca-shim.cjs` starts an isolated local IPC broker (Windows Named Pipe `\\.\pipe\orca-doubao-broker-<pid>-<rand>`, or `0600` Unix Domain Socket on macOS/Linux — TCP loopback is intentionally avoided because `doubao_mcp_helper.exe` blocks loopback TCP) protected by a 256-bit random capability token. Closing the shim immediately closes the pipe and invalidates the token.
2. **Per-Session Stdio MCP Bridge**: `session/new` and `session/load` automatically inject `src/orca-mcp-bridge.cjs` into `mcpServers`. Only the broker endpoint and random capability token are passed in `env` — **`ORCA_AGENT_SESSION_TOOL_TOKEN` is never exposed to the MCP subprocess**.
3. **Authentic Execution**: When Doubao invokes the `orca_cli` MCP tool, the bridge calls back into its owning `doubao-orca-shim.cjs`, which spawns the native `orca` executable (`orca.exe` on Windows, avoiding `orca.cmd`'s newline/body limitations) inside that shim's genuine Orca session environment — preserving 100% of Orca's caller fencing and Bot permissions.
4. **Live Verification**: Verified end-to-end on Orca `1.4.326` with two concurrent Doubao sessions sharing a single `doubao.exe --type=service`: `Session 1` → `orca_cli` (`orchestration send`) → Orca auto-wakes `Session 2` → `Session 2` → `orca_cli` (`orchestration reply`) → `Session 1` receives reply, zero `consumer_fenced`.

### Remaining Caveat
- Tool selection is guided by tool description, initial session rule, and Agent Mail notes (100% hit rate in live dual-session tests), though the shim cannot physically block the model from occasionally choosing Doubao's built-in shell tool.
- Full native elimination of the shared-daemon shell issue still depends on upstream ByteDance `doubao-cli` implementing ACP `terminal/*` delegation or per-request ACP env propagation.
- Override flags: `DOUBAO_ORCA_DISABLE_MCP_BRIDGE=1` (disable) or `DOUBAO_ORCA_ENABLE_MCP_BRIDGE=1` (force enable outside Orca).

---

## Debugging

Set these environment variables in your client's agent settings for redacted JSONL traffic logs or overrides:
- `DOUBAO_ORCA_SHIM_DEBUG=1` (logs to `stderr`)
- `DOUBAO_ORCA_SHIM_LOG=/path/to/shim.log` (appends to file)
- `DOUBAO_BRIDGE_CLIENT=auto|orca|orca-custom|t3|generic` (client profile override; same as `--client=...`)
- `DOUBAO_BRIDGE_INSTRUCTIONS_FILE=/path/to/rules.md` (optional standing instructions file; same as `--instructions-file`)
- `DOUBAO_BRIDGE_DISABLE_HTTP_MCP=1` (disable HTTP-to-stdio MCP bridging)
- `DOUBAO_CLI_ENTRY=/path/to/@bytedance/doubao-cli/scripts/run.cjs` (manual CLI entry override)

---

## License

[MIT](./LICENSE)
