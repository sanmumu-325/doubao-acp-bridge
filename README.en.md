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
  <a href="./README.md">简体中文</a> | <strong>English</strong>
</p>

Zero-dependency bidirectional **ACP v1 JSON-RPC** bridge and CLI adapter to use ByteDance's **Doubao CLI (`@bytedance/doubao-cli`)** inside **StablyAI Orca IDE** — with Native Chat UI, Bots, live model & reasoning effort discovery, 3-tier permissions, Plan mode, tool approval, cross-process session resume, and per-session MCP CLI isolation.

> **Why connect Doubao CLI to Orca?** Besides unlocking **20+ models** (Doubao 2.2, Kimi K3.1, Qwen 4 Max, GLM 5.4, DeepSeek, etc.) natively inside Orca, **`DeepSeek V4.1 Flash (1214)` currently has a limited-time `0.01x` multiplier**, and Doubao subscription's **Small-Usage Free (`小额免费`)** promotion makes everyday coding, Bot checks, and multi-turn orchestration virtually free across small turns *(exact multipliers and promotional periods are subject to ByteDance Doubao's official terms)*.

<p align="center">
  <img src="./docs/demo.png" width="760" alt="Doubao CLI running natively inside Orca IDE with 20+ models and reasoning effort selector" />
</p>

<p align="center">
  <img src="./docs/billing-free.png" width="520" alt="Doubao subscription billing history showing Orca turns waived under the Small-Usage Free promotion" />
</p>

> **Disclaimer**: Independent community project unaffiliated with **ByteDance (Doubao)** or **StablyAI (Orca)**. Does not bypass any authentication or billing controls, and bundles no third-party copyrighted icons (`docs/avatar.jpg` is an AI-generated sample anime avatar).

---

## Why This Exists

StablyAI Orca currently uses a hardcoded built-in agent roster and does not yet support native Doubao CLI (`Unknown TUI agent "doubao"`) or arbitrary user-defined ACP agents.

Recent versions of `@bytedance/doubao-cli` (verified on `2.42.1`) already ship a standard **ACP v1** stdio JSON-RPC server (`doubao --acp`), but its permission config option (`_permissions: ask_always | ask_risky | always_allow`) and `modes` (`plan`) differ slightly from Orca's built-in ACP dialects.

`orca-doubao-bridge` uses Orca's official **Command override** (`agentCmdOverrides`) on an unused built-in ACP slot (`copilot` / GitHub Copilot CLI) and translates JSON-RPC messages cleanly in both directions:

```text
Orca IDE (`copilot` slot)
   │  stdio JSON-RPC 2.0 (ACP v1)
   ▼
bin/doubao-orca-shim(.cmd) ──► src/doubao-orca-shim.cjs
   │  • allow_all (off/auto/on) ◄──► _permissions (ask_always/ask_risky/always_allow)
   │  • mode (#agent/#plan)     ◄──► session/set_mode (default/auto/bypass_permissions/plan)
   │  • model & effort passthrough (all account models & reasoning efforts discovered live)
   │  • Zero workspace pollution (instructions stay in Orca temp dir, no QWEN.md etc.)
   │  • Per-shim Named Pipe / Unix Socket broker + stdio MCP bridge (`orca_cli`)
   │    ──► Isolates per-session Orca CLI identity despite Doubao's singleton service daemon
   ▼
@bytedance/doubao-cli (`doubao --acp` / `doubao`)
```

---

## Feature Matrix

Verified end-to-end on Windows 11 + Orca `1.4.326` + `@bytedance/doubao-cli@2.42.1`:

| Capability | Status | Notes |
|---|---|---|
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

### Setup (Recommended — Zero-Invasive)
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

Set these environment variables in Orca's agent settings for redacted JSONL traffic logs:
- `DOUBAO_ORCA_SHIM_DEBUG=1` (logs to `stderr`)
- `DOUBAO_ORCA_SHIM_LOG=/path/to/shim.log` (appends to file)
- `DOUBAO_CLI_ENTRY=/path/to/@bytedance/doubao-cli/scripts/run.cjs` (manual CLI entry override)

---

## License

[MIT](./LICENSE)
