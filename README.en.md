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

Zero-dependency bidirectional **ACP v1 JSON-RPC** bridge and CLI adapter to use ByteDance's **Doubao CLI (`@bytedance/doubao-cli`)** inside **StablyAI Orca IDE** — with Native Chat UI, Bots, live model & reasoning effort discovery, 3-tier permissions, Plan mode, tool approval, and cross-process session resume.

<p align="center">
  <img src="./docs/demo.png" width="760" alt="Doubao CLI running natively inside Orca IDE with 20+ models and reasoning effort selector" />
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
| Multi-agent orchestration (`worker-start`) | 🧪 Unverified | Basic launch works; full concurrent/cancel/retry lifecycle not yet tested |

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

## Debugging

Set these environment variables in Orca's agent settings for redacted JSONL traffic logs:
- `DOUBAO_ORCA_SHIM_DEBUG=1` (logs to `stderr`)
- `DOUBAO_ORCA_SHIM_LOG=/path/to/shim.log` (appends to file)
- `DOUBAO_CLI_ENTRY=/path/to/@bytedance/doubao-cli/scripts/run.cjs` (manual CLI entry override)

---

## License

[MIT](./LICENSE)
