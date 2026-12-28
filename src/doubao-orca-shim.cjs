#!/usr/bin/env node
"use strict";

/**
 * orca-doubao-bridge — Bidirectional ACP v1 proxy & CLI adapter
 *
 * Bridges StablyAI Orca IDE's built-in `copilot` agent slot (`agentCmdOverrides.copilot`)
 * to ByteDance's Doubao CLI (`@bytedance/doubao-cli`, native ACP v1 JSON-RPC).
 *
 * Environment variables:
 *   DOUBAO_CLI_ENTRY        Optional absolute path to @bytedance/doubao-cli/scripts/run.cjs
 *   DOUBAO_ORCA_SHIM_DEBUG  Set to "1" or "true" to emit redacted JSON-RPC debug logs to stderr
 *   DOUBAO_ORCA_SHIM_LOG    Optional file path to append redacted JSON-RPC debug logs
 */

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MODE_AGENT = "https://agentclientprotocol.com/protocol/session-modes#agent";
const MODE_PLAN = "https://agentclientprotocol.com/protocol/session-modes#plan";

const ORCA_PERM_TO_DOUBAO_PERM = {
  off: "ask_always",
  auto: "ask_risky",
  on: "always_allow",
};

const DOUBAO_PERM_TO_ORCA_PERM = {
  ask_always: "off",
  ask_risky: "auto",
  always_allow: "on",
};

const ORCA_PERM_TO_DOUBAO_MODE = {
  off: "default",
  auto: "auto",
  on: "bypass_permissions",
};

const DOUBAO_MODE_TO_ORCA_PERM = {
  default: "off",
  auto: "auto",
  bypass_permissions: "on",
};

const DEBUG_ENABLED =
  process.env.DOUBAO_ORCA_SHIM_DEBUG === "1" ||
  process.env.DOUBAO_ORCA_SHIM_DEBUG === "true";
const DEBUG_LOG_PATH = process.env.DOUBAO_ORCA_SHIM_LOG || "";

function redactForLog(obj) {
  try {
    const raw = JSON.stringify(obj, (key, val) => {
      if (typeof val === "string") {
        if (/token|secret|cookie|authorization|password|api[_-]?key/i.test(key)) {
          return "[REDACTED]";
        }
        if (val.length > 240) {
          return val.slice(0, 240) + `...(${val.length} chars)`;
        }
      }
      return val;
    });
    return raw.length > 1200 ? raw.slice(0, 1200) + "...(truncated)" : raw;
  } catch {
    return "[unserializable]";
  }
}

function debugLog(tag, payload) {
  if (!DEBUG_ENABLED && !DEBUG_LOG_PATH) return;
  const line = `${new Date().toISOString()} [${tag}] ${redactForLog(payload)}\n`;
  if (DEBUG_LOG_PATH) {
    try {
      fs.appendFileSync(DEBUG_LOG_PATH, line, "utf8");
    } catch {
      // Ignore logging failures
    }
  } else {
    try {
      process.stderr.write(line);
    } catch {
      // Ignore stderr failures
    }
  }
}

function resolveDoubaoEntry() {
  const candidates = [];
  if (process.env.DOUBAO_CLI_ENTRY) {
    candidates.push(process.env.DOUBAO_CLI_ENTRY);
  }
  if (process.platform === "win32") {
    if (process.env.APPDATA) {
      candidates.push(
        path.join(
          process.env.APPDATA,
          "npm",
          "node_modules",
          "@bytedance",
          "doubao-cli",
          "scripts",
          "run.cjs"
        )
      );
    }
    const home = process.env.USERPROFILE || os.homedir();
    if (home) {
      candidates.push(
        path.join(
          home,
          "AppData",
          "Roaming",
          "npm",
          "node_modules",
          "@bytedance",
          "doubao-cli",
          "scripts",
          "run.cjs"
        )
      );
    }
  }
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function spawnDoubao(args, options = {}) {
  const entry = resolveDoubaoEntry();
  if (entry) {
    return spawn(process.execPath, [entry, ...args], {
      ...options,
      windowsHide: true,
    });
  }
  const cmd = process.platform === "win32" ? "doubao.cmd" : "doubao";
  return spawn(cmd, args, {
    ...options,
    shell: process.platform === "win32",
    windowsHide: true,
  });
}

function readCopilotInstructions() {
  const dirs = process.env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS;
  if (!dirs) return null;
  const parts = [];
  for (const rawDir of dirs.split(",").map((s) => s.trim()).filter(Boolean)) {
    const file = path.join(rawDir, ".github", "instructions", "orca.instructions.md");
    try {
      if (!fs.existsSync(file)) continue;
      let text = fs.readFileSync(file, "utf8").trim();
      if (text.startsWith("---")) {
        const endIdx = text.indexOf("\n---", 3);
        if (endIdx !== -1) {
          text = text.slice(endIdx + 4).trim();
        }
      }
      if (text) parts.push(text);
    } catch {
      // Ignore unreadable temporary instruction files
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : null;
}

function buildOrcaConfigOptions(session, rawConfigOptions) {
  const source = Array.isArray(rawConfigOptions)
    ? rawConfigOptions
    : session.lastRawConfigOptions || [];

  const permOpt = source.find((o) => o && o.id === "_permissions");
  if (permOpt && !session.isPlan) {
    const mapped = DOUBAO_PERM_TO_ORCA_PERM[permOpt.currentValue];
    if (mapped) session.permOrca = mapped;
  }

  const out = [];

  out.push({
    type: "select",
    id: "allow_all",
    name: "Permissions",
    category: "permissions",
    description: permOpt?.description || "Tool approval mode",
    currentValue: session.permOrca,
    options: [
      { value: "off", name: "Always ask" },
      {
        value: "auto",
        name: "Ask when risky",
        description:
          "Bash commands and supported file edits ask when runtime permission checks require confirmation.",
      },
      { value: "on", name: "Allow all" },
    ],
  });

  out.push({
    type: "select",
    id: "mode",
    name: "Mode",
    category: "mode",
    currentValue: session.isPlan ? MODE_PLAN : MODE_AGENT,
    options: [
      { value: MODE_AGENT, name: "Agent" },
      { value: MODE_PLAN, name: "Plan" },
    ],
  });

  for (const opt of source) {
    if (!opt || opt.id === "_permissions" || opt.id === "allow_all" || opt.id === "mode") {
      continue;
    }
    out.push(opt);
  }

  return out;
}

function buildOrcaModes(session) {
  return {
    currentModeId: session.isPlan ? MODE_PLAN : MODE_AGENT,
    availableModes: [
      { id: MODE_AGENT, name: "Agent" },
      { id: MODE_PLAN, name: "Plan" },
    ],
  };
}

function sanitizeToolUpdate(update) {
  if (!update || typeof update !== "object") return update;
  if (Array.isArray(update.locations)) {
    const cleaned = update.locations.filter(
      (loc) => loc && typeof loc.path === "string" && loc.path.trim() !== ""
    );
    if (cleaned.length !== update.locations.length) {
      return { ...update, locations: cleaned };
    }
  }
  return update;
}

function translateAcpArgs(rawArgs) {
  const doubaoArgs = ["--acp"];
  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (a === "--acp") continue;
    if (a === "--add-dir") {
      i++;
      continue;
    }
    if (a.startsWith("--add-dir=")) continue;
    if (
      a === "--no-auto-update" ||
      a === "--no-experimental" ||
      a === "--sandbox" ||
      a === "--allow-all" ||
      a === "--allow-all-tools"
    ) {
      continue;
    }
    if (
      a === "--model" ||
      a === "--effort" ||
      a === "-C" ||
      a === "--skill-dir" ||
      a === "--permission-mode"
    ) {
      doubaoArgs.push(a);
      if (i + 1 < rawArgs.length) doubaoArgs.push(rawArgs[++i]);
      continue;
    }
    if (a === "--reasoning-effort") {
      doubaoArgs.push("--effort");
      if (i + 1 < rawArgs.length) doubaoArgs.push(rawArgs[++i]);
      continue;
    }
    if (a.startsWith("--reasoning-effort=")) {
      doubaoArgs.push("--effort=" + a.slice("--reasoning-effort=".length));
      continue;
    }
  }
  return doubaoArgs;
}

function runAcpProxy(rawArgs) {
  const doubaoArgs = translateAcpArgs(rawArgs);
  debugLog("spawn-acp", { rawArgs, doubaoArgs });

  const child = spawnDoubao(doubaoArgs, {
    stdio: ["pipe", "pipe", "inherit"],
    env: process.env,
  });

  const sessions = new Map();
  const pending = new Map();

  function getSession(sessionId) {
    let s = sessions.get(sessionId);
    if (!s) {
      s = {
        id: sessionId,
        isPlan: false,
        permOrca: "off",
        lastRawConfigOptions: [],
        // Only session/new enables standing instruction injection;
        // loaded/unknown sessions default to already-injected to prevent duplicate prepending across restarts.
        instructionsInjected: true,
      };
      sessions.set(sessionId, s);
    }
    return s;
  }

  function writeToOrca(obj) {
    debugLog("shim->orca", obj);
    try {
      process.stdout.write(JSON.stringify(obj) + "\n");
    } catch {
      // stdout closed
    }
  }

  function writeToDoubao(obj) {
    debugLog("shim->doubao", obj);
    try {
      child.stdin.write(JSON.stringify(obj) + "\n");
    } catch {
      // child closed
    }
  }

  function handleOrcaMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    debugLog("orca->shim", msg);

    if (msg.method === undefined) {
      writeToDoubao(msg);
      return;
    }

    const method = msg.method;
    const params = msg.params || {};
    const idKey = msg.id !== undefined ? String(msg.id) : null;

    if (method === "session/new" || method === "session/load") {
      if (idKey !== null) {
        pending.set(idKey, {
          kind: "session_open",
          isNew: method === "session/new",
          origId: msg.id,
          sessionId: params.sessionId || null,
        });
      }
      writeToDoubao(msg);
      return;
    }

    if (method === "session/set_config_option") {
      const sid = params.sessionId;
      const session = getSession(sid);
      const configId = params.configId;
      const value = params.value;

      if (configId === "allow_all") {
        const doubaoPerm = ORCA_PERM_TO_DOUBAO_PERM[value];
        if (!doubaoPerm) {
          writeToOrca({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32602, message: `Unsupported permission mode: ${value}` },
          });
          return;
        }
        session.permOrca = value;

        // Doubao locks _permissions to ask_always while in Plan mode.
        // Remember desired permission locally and restore it on exiting Plan mode.
        if (session.isPlan) {
          const configOptions = buildOrcaConfigOptions(session);
          writeToOrca({ jsonrpc: "2.0", id: msg.id, result: { configOptions } });
          return;
        }

        if (idKey !== null) {
          pending.set(idKey, {
            kind: "set_perm",
            origId: msg.id,
            sessionId: sid,
            wantedOrcaPerm: value,
          });
        }
        writeToDoubao({
          jsonrpc: "2.0",
          id: msg.id,
          method: "session/set_config_option",
          params: {
            ...params,
            configId: "_permissions",
            value: doubaoPerm,
          },
        });
        return;
      }

      if (configId === "mode") {
        const wantPlan = value === MODE_PLAN || value === "plan";
        const doubaoMode = wantPlan
          ? "plan"
          : ORCA_PERM_TO_DOUBAO_MODE[session.permOrca] || "default";

        if (idKey !== null) {
          pending.set(idKey, {
            kind: "set_mode_via_config",
            origId: msg.id,
            sessionId: sid,
            wantPlan,
          });
        }
        writeToDoubao({
          jsonrpc: "2.0",
          id: msg.id,
          method: "session/set_mode",
          params: {
            sessionId: sid,
            modeId: doubaoMode,
          },
        });
        return;
      }

      if (idKey !== null) {
        pending.set(idKey, { kind: "set_config_passthrough", origId: msg.id, sessionId: sid });
      }
      writeToDoubao(msg);
      return;
    }

    if (method === "session/set_mode") {
      const sid = params.sessionId;
      const session = getSession(sid);
      const wantPlan = params.modeId === MODE_PLAN || params.modeId === "plan";
      const doubaoMode = wantPlan
        ? "plan"
        : ORCA_PERM_TO_DOUBAO_MODE[session.permOrca] || "default";
      if (idKey !== null) {
        pending.set(idKey, { kind: "set_mode_direct", origId: msg.id, sessionId: sid, wantPlan });
      }
      writeToDoubao({
        ...msg,
        params: { ...params, modeId: doubaoMode },
      });
      return;
    }

    if (method === "session/set_model") {
      const sid = params.sessionId;
      if (idKey !== null) {
        pending.set(idKey, { kind: "set_model_compat", origId: msg.id, sessionId: sid });
      }
      writeToDoubao({
        jsonrpc: "2.0",
        id: msg.id,
        method: "session/set_config_option",
        params: {
          sessionId: sid,
          configId: "model",
          value: params.modelId,
        },
      });
      return;
    }

    if (method === "session/prompt") {
      const sid = params.sessionId;
      const session = getSession(sid);
      if (!session.instructionsInjected && Array.isArray(params.prompt)) {
        session.instructionsInjected = true;
        const standingInstructions = readCopilotInstructions();
        if (standingInstructions) {
          const cloned = {
            ...msg,
            params: {
              ...params,
              prompt: [
                { type: "text", text: `[Workspace instructions]\n${standingInstructions}\n` },
                ...params.prompt,
              ],
            },
          };
          writeToDoubao(cloned);
          return;
        }
      }
      writeToDoubao(msg);
      return;
    }

    writeToDoubao(msg);
  }

  function handleDoubaoMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    debugLog("doubao->shim", msg);

    if (msg.method === undefined && msg.id !== undefined) {
      const idKey = String(msg.id);
      const req = pending.get(idKey);
      if (req) {
        pending.delete(idKey);

        if (msg.error) {
          writeToOrca(msg);
          return;
        }

        if (req.kind === "session_open") {
          const result = msg.result || {};
          const sid = result.sessionId || req.sessionId;
          const session = getSession(sid);
          session.instructionsInjected = !req.isNew;

          if (result.modes?.currentModeId === "plan") {
            session.isPlan = true;
          } else {
            session.isPlan = false;
            const mapped = DOUBAO_MODE_TO_ORCA_PERM[result.modes?.currentModeId];
            if (mapped) session.permOrca = mapped;
          }
          if (Array.isArray(result.configOptions)) {
            session.lastRawConfigOptions = result.configOptions;
          }
          const rewritten = {
            ...result,
            modes: buildOrcaModes(session),
            configOptions: buildOrcaConfigOptions(session, result.configOptions),
          };
          writeToOrca({ ...msg, result: rewritten });
          return;
        }

        if (req.kind === "set_perm" || req.kind === "set_config_passthrough") {
          const session = getSession(req.sessionId);
          const result = msg.result || {};
          if (Array.isArray(result.configOptions)) {
            session.lastRawConfigOptions = result.configOptions;
          }
          if (req.kind === "set_perm") {
            session.permOrca = req.wantedOrcaPerm;
          }
          writeToOrca({
            ...msg,
            result: {
              ...result,
              configOptions: buildOrcaConfigOptions(session, result.configOptions),
            },
          });
          return;
        }

        if (req.kind === "set_mode_via_config") {
          const session = getSession(req.sessionId);
          session.isPlan = req.wantPlan;
          const configOptions = buildOrcaConfigOptions(session);
          writeToOrca({
            jsonrpc: "2.0",
            id: req.origId,
            result: { configOptions },
          });
          return;
        }

        if (req.kind === "set_mode_direct") {
          const session = getSession(req.sessionId);
          session.isPlan = req.wantPlan;
          writeToOrca({ ...msg, result: msg.result || {} });
          return;
        }

        if (req.kind === "set_model_compat") {
          const session = getSession(req.sessionId);
          if (Array.isArray(msg.result?.configOptions)) {
            session.lastRawConfigOptions = msg.result.configOptions;
          }
          writeToOrca({ jsonrpc: "2.0", id: req.origId, result: {} });
          return;
        }
      }

      writeToOrca(msg);
      return;
    }

    if (msg.method === "session/update" && msg.params?.update) {
      const sid = msg.params.sessionId;
      const session = getSession(sid);
      const update = msg.params.update;

      if (update.sessionUpdate === "current_mode_update") {
        if (update.currentModeId === "plan") {
          session.isPlan = true;
        } else {
          session.isPlan = false;
          const mapped = DOUBAO_MODE_TO_ORCA_PERM[update.currentModeId];
          if (mapped) session.permOrca = mapped;
        }
        writeToOrca({
          ...msg,
          params: {
            ...msg.params,
            update: {
              ...update,
              currentModeId: session.isPlan ? MODE_PLAN : MODE_AGENT,
            },
          },
        });
        return;
      }

      if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
        session.lastRawConfigOptions = update.configOptions;
        writeToOrca({
          ...msg,
          params: {
            ...msg.params,
            update: {
              ...update,
              configOptions: buildOrcaConfigOptions(session, update.configOptions),
            },
          },
        });
        return;
      }

      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        const sanitized = sanitizeToolUpdate(update);
        if (sanitized !== update) {
          writeToOrca({
            ...msg,
            params: { ...msg.params, update: sanitized },
          });
          return;
        }
      }
    }

    writeToOrca(msg);
  }

  let inBuf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    inBuf += chunk;
    let idx;
    while ((idx = inBuf.indexOf("\n")) >= 0) {
      const line = inBuf.slice(0, idx).trim();
      inBuf = inBuf.slice(idx + 1);
      if (!line) continue;
      try {
        handleOrcaMessage(JSON.parse(line));
      } catch {
        // Ignore malformed lines
      }
    }
  });
  process.stdin.on("end", () => {
    try {
      child.stdin.end();
    } catch {}
  });

  let outBuf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    outBuf += chunk;
    let idx;
    while ((idx = outBuf.indexOf("\n")) >= 0) {
      const line = outBuf.slice(0, idx).trim();
      outBuf = outBuf.slice(idx + 1);
      if (!line) continue;
      try {
        handleDoubaoMessage(JSON.parse(line));
      } catch {
        // Ignore non-JSON lines
      }
    }
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });

  child.on("error", (err) => {
    process.stderr.write(`[orca-doubao-bridge] failed to spawn doubao: ${err.message}\n`);
    process.exit(1);
  });

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      try {
        child.kill(sig);
      } catch {}
    });
  }
}

function translateCliArgs(rawArgs) {
  const out = [];
  let hasPromptMode = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];

    if (a === "--prompt" || a === "-p") {
      hasPromptMode = true;
      out.push("-p");
      if (i + 1 < rawArgs.length) out.push(rawArgs[++i]);
      continue;
    }
    if (a.startsWith("--prompt=")) {
      hasPromptMode = true;
      out.push("-p", a.slice("--prompt=".length));
      continue;
    }

    // Copilot -i / --interactive maps to one-shot -p (Doubao TUI has no interactive initial-prompt flag)
    if (a === "-i" || a === "--interactive") {
      hasPromptMode = true;
      out.push("-p");
      if (i + 1 < rawArgs.length) out.push(rawArgs[++i]);
      continue;
    }
    if (a.startsWith("--interactive=")) {
      hasPromptMode = true;
      out.push("-p", a.slice("--interactive=".length));
      continue;
    }

    if (a === "--reasoning-effort") {
      out.push("--effort");
      if (i + 1 < rawArgs.length) out.push(rawArgs[++i]);
      continue;
    }
    if (a.startsWith("--reasoning-effort=")) {
      out.push("--effort=" + a.slice("--reasoning-effort=".length));
      continue;
    }

    if (a === "--yolo" || a === "--allow-all" || a === "--allow-all-tools") {
      out.push("--permission-mode", "always_allow");
      continue;
    }

    if (a === "--continue") {
      out.push("-c");
      continue;
    }
    if (a === "--session-id" || a === "-r") {
      out.push("--resume");
      if (i + 1 < rawArgs.length) out.push(rawArgs[++i]);
      continue;
    }

    if (
      a === "--silent" ||
      a === "--no-custom-instructions" ||
      a === "--disable-builtin-mcps" ||
      a === "--no-auto-update" ||
      a === "--no-experimental" ||
      a === "--no-ask-user"
    ) {
      continue;
    }
    if (a === "--stream" || a === "--add-dir" || a === "--config-dir") {
      i++;
      continue;
    }
    if (a.startsWith("--stream=") || a.startsWith("--add-dir=") || a.startsWith("--config-dir=")) {
      continue;
    }

    out.push(a);
  }

  return { out, hasPromptMode };
}

function main() {
  const args = process.argv.slice(2);

  if (args.includes("--acp")) {
    runAcpProxy(args);
    return;
  }

  const { out } = translateCliArgs(args);
  debugLog("spawn-cli", { rawArgs: args, out });
  const child = spawnDoubao(out, {
    stdio: "inherit",
    env: process.env,
  });

  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });

  child.on("error", (err) => {
    process.stderr.write(`[orca-doubao-bridge] failed to spawn doubao: ${err.message}\n`);
    process.exit(1);
  });
}

if (require.main === module) {
  main();
} else {
  module.exports = {
    translateCliArgs,
    translateAcpArgs,
    buildOrcaConfigOptions,
    buildOrcaModes,
    sanitizeToolUpdate,
    redactForLog,
    MODE_AGENT,
    MODE_PLAN,
  };
}
