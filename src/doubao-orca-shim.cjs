#!/usr/bin/env node
"use strict";

/**
 * doubao-acp-bridge — Bidirectional ACP v1 proxy, CLI adapter & MCP broker
 *
 * Bridges ByteDance's Doubao CLI (`@bytedance/doubao-cli`, native ACP v1 JSON-RPC)
 * to StablyAI Orca IDE (Custom ACP / `copilot` slot), T3 Code, and generic ACP clients.
 *
 * Environment variables:
 *   DOUBAO_CLI_ENTRY               Optional absolute path to @bytedance/doubao-cli/scripts/run.cjs
 *   DOUBAO_BRIDGE_CLIENT           Optional client profile: "auto" (default), "orca", "orca-custom", "t3", or "generic"
 *   DOUBAO_BRIDGE_INSTRUCTIONS_FILE Optional path to a standing workspace instructions file
 *   DOUBAO_BRIDGE_DISABLE_HTTP_MCP Set to "1" to disable Named Pipe / Unix Socket HTTP-to-stdio MCP bridging
 *   DOUBAO_ORCA_SHIM_DEBUG         Set to "1" or "true" to emit redacted JSON-RPC debug logs to stderr
 *   DOUBAO_ORCA_SHIM_LOG           Optional file path to append redacted JSON-RPC debug logs
 *   DOUBAO_ORCA_DISABLE_MCP_BRIDGE Set to "1" to disable the per-session Orca CLI stdio MCP broker
 *   DOUBAO_ORCA_ENABLE_MCP_BRIDGE  Set to "1" to force-enable the Orca CLI broker even outside an Orca session
 */

const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");
const net = require("net");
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
    const raw = JSON.stringify(obj, function (key, val) {
      if (
        key === "value" &&
        typeof val === "string" &&
        this &&
        typeof this.name === "string" &&
        /token|secret|cookie|authorization|password|api[_-]?key/i.test(this.name)
      ) {
        return "[REDACTED]";
      }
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

function resolveDoubaoEntry(opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const pathMod = platform === "win32" ? path.win32 : path.posix;
  const exists = opts.existsSync || fs.existsSync;
  const home =
    opts.homeDir !== undefined
      ? opts.homeDir
      : platform === "win32"
        ? env.USERPROFILE || os.homedir() || env.HOME || ""
        : env.HOME || os.homedir() || "";
  const execPath = opts.execPath !== undefined ? opts.execPath : process.execPath;

  const entryInNodeModules = (nmDir) =>
    pathMod.join(nmDir, "@bytedance", "doubao-cli", "scripts", "run.cjs");

  const candidates = [];
  if (env.DOUBAO_CLI_ENTRY) {
    candidates.push(env.DOUBAO_CLI_ENTRY);
  }

  if (platform === "win32") {
    if (env.APPDATA) {
      candidates.push(entryInNodeModules(pathMod.join(env.APPDATA, "npm", "node_modules")));
    }
    if (home) {
      candidates.push(
        entryInNodeModules(pathMod.join(home, "AppData", "Roaming", "npm", "node_modules"))
      );
    }
    if (env.NPM_CONFIG_PREFIX) {
      candidates.push(entryInNodeModules(pathMod.join(env.NPM_CONFIG_PREFIX, "node_modules")));
    }
    if (env.BUN_INSTALL) {
      candidates.push(
        entryInNodeModules(pathMod.join(env.BUN_INSTALL, "install", "global", "node_modules"))
      );
    }
    if (home) {
      candidates.push(
        entryInNodeModules(pathMod.join(home, ".bun", "install", "global", "node_modules"))
      );
    }
    if (env.PNPM_HOME) {
      candidates.push(
        entryInNodeModules(pathMod.join(env.PNPM_HOME, "global", "5", "node_modules"))
      );
    }
    if (env.LOCALAPPDATA) {
      candidates.push(
        entryInNodeModules(pathMod.join(env.LOCALAPPDATA, "pnpm", "global", "5", "node_modules"))
      );
    }
    if (home) {
      candidates.push(
        entryInNodeModules(
          pathMod.join(home, "AppData", "Local", "pnpm", "global", "5", "node_modules")
        )
      );
    }
    if (execPath) {
      candidates.push(entryInNodeModules(pathMod.join(pathMod.dirname(execPath), "node_modules")));
    }
  } else {
    if (env.NPM_CONFIG_PREFIX) {
      candidates.push(
        entryInNodeModules(pathMod.join(env.NPM_CONFIG_PREFIX, "lib", "node_modules"))
      );
    }
    if (env.BUN_INSTALL) {
      candidates.push(
        entryInNodeModules(pathMod.join(env.BUN_INSTALL, "install", "global", "node_modules"))
      );
    }
    if (home) {
      candidates.push(
        entryInNodeModules(pathMod.join(home, ".bun", "install", "global", "node_modules"))
      );
    }
    if (env.PNPM_HOME) {
      candidates.push(
        entryInNodeModules(pathMod.join(env.PNPM_HOME, "global", "5", "node_modules"))
      );
    }
    if (execPath) {
      candidates.push(
        entryInNodeModules(pathMod.join(pathMod.dirname(execPath), "..", "lib", "node_modules"))
      );
    }
  }

  const seen = new Set();
  for (const p of candidates) {
    if (!p || seen.has(p)) continue;
    seen.add(p);
    if (exists(p)) return p;
  }
  return null;
}

function resolveDoubaoCommand(opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const pathMod = platform === "win32" ? path.win32 : path.posix;
  const delim = platform === "win32" ? ";" : ":";
  const exists = opts.existsSync || fs.existsSync;
  const home =
    opts.homeDir !== undefined
      ? opts.homeDir
      : platform === "win32"
        ? env.USERPROFILE || os.homedir() || env.HOME || ""
        : env.HOME || os.homedir() || "";

  const rawPath = env.PATH || env.Path || "";
  const dirs = [];
  for (const seg of rawPath.split(delim)) {
    const cleaned = seg.trim().replace(/^"(.*)"$/, "$1");
    if (cleaned) dirs.push(cleaned);
  }
  if (env.BUN_INSTALL) dirs.push(pathMod.join(env.BUN_INSTALL, "bin"));
  if (home) dirs.push(pathMod.join(home, ".bun", "bin"));
  if (platform === "win32") {
    if (env.APPDATA) dirs.push(pathMod.join(env.APPDATA, "npm"));
    if (env.PNPM_HOME) dirs.push(env.PNPM_HOME);
    if (env.LOCALAPPDATA) dirs.push(pathMod.join(env.LOCALAPPDATA, "pnpm"));
    if (home) dirs.push(pathMod.join(home, ".local", "bin"));
  } else {
    if (env.PNPM_HOME) dirs.push(env.PNPM_HOME);
    if (home) dirs.push(pathMod.join(home, ".local", "bin"));
  }

  const names = platform === "win32" ? ["doubao.exe", "doubao.cmd", "doubao.bat"] : ["doubao"];
  const seenDirs = new Set();
  for (const dir of dirs) {
    const key = platform === "win32" ? dir.toLowerCase() : dir;
    if (!dir || seenDirs.has(key)) continue;
    seenDirs.add(key);
    for (const name of names) {
      const candidate = pathMod.join(dir, name);
      if (exists(candidate)) {
        const needsShell = platform === "win32" && /\.(cmd|bat)$/i.test(name);
        return { command: candidate, shell: needsShell };
      }
    }
  }

  return {
    command: "doubao",
    shell: platform === "win32",
  };
}

function spawnDoubao(args, options = {}) {
  const env = options.env || process.env;
  const entry = resolveDoubaoEntry({ env });
  if (entry) {
    return spawn(process.execPath, [entry, ...args], {
      ...options,
      windowsHide: true,
    });
  }
  const { command, shell } = resolveDoubaoCommand({ env });
  return spawn(command, args, {
    ...options,
    shell,
    windowsHide: true,
  });
}

function stripYamlFrontmatter(text) {
  let out = String(text || "").trim();
  if (out.startsWith("---")) {
    const endIdx = out.indexOf("\n---", 3);
    if (endIdx !== -1) {
      out = out.slice(endIdx + 4).trim();
    }
  }
  return out;
}

function readInstructionsFiles(filePaths) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return null;
  const parts = [];
  for (const rawPath of filePaths) {
    if (typeof rawPath !== "string" || !rawPath.trim()) continue;
    const resolved = path.resolve(rawPath.trim());
    try {
      if (!fs.existsSync(resolved)) continue;
      const text = stripYamlFrontmatter(fs.readFileSync(resolved, "utf8"));
      if (text) parts.push(text);
    } catch {
      // Ignore unreadable instruction files
    }
  }
  return parts.length > 0 ? parts.join("\n\n") : null;
}

function readCopilotInstructions(env = process.env) {
  const dirs = env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS;
  if (!dirs) return null;
  const files = dirs
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((rawDir) => path.join(rawDir, ".github", "instructions", "orca.instructions.md"));
  return readInstructionsFiles(files);
}

function readStandingInstructions(clientMode, instructionFiles = [], env = process.env) {
  const parts = [];
  if (clientMode === "orca") {
    const orcaInstr = readCopilotInstructions(env);
    if (orcaInstr) parts.push(orcaInstr);
  }
  const explicitPaths = Array.isArray(instructionFiles) ? instructionFiles.slice() : [];
  if (typeof env.DOUBAO_BRIDGE_INSTRUCTIONS_FILE === "string" && env.DOUBAO_BRIDGE_INSTRUCTIONS_FILE.trim()) {
    explicitPaths.push(env.DOUBAO_BRIDGE_INSTRUCTIONS_FILE.trim());
  }
  const extraInstr = readInstructionsFiles(explicitPaths);
  if (extraInstr) parts.push(extraInstr);
  return parts.length > 0 ? parts.join("\n\n") : null;
}

const VALID_CLIENT_MODES = new Set(["auto", "orca", "orca-custom", "t3", "generic"]);

function normalizeClientMode(raw) {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "t3code" || lower === "t3-code" || lower === "t3_code") return "t3";
  if (
    lower === "orca_custom" ||
    lower === "orcacustom" ||
    lower === "orca-custom-acp" ||
    lower === "custom-acp"
  ) {
    return "orca-custom";
  }
  return VALID_CLIENT_MODES.has(lower) ? lower : null;
}

function isOrcaClientMode(mode) {
  return mode === "orca" || mode === "orca-custom";
}

function tagDoubaoPermissionsAsMode(rawConfigOptions) {
  if (!Array.isArray(rawConfigOptions)) return rawConfigOptions;
  let changed = false;
  const mapped = rawConfigOptions.map((opt) => {
    if (
      opt &&
      typeof opt === "object" &&
      opt.id === "_permissions" &&
      opt.type === "select" &&
      !opt.category
    ) {
      changed = true;
      return { ...opt, category: "mode" };
    }
    return opt;
  });
  return changed ? mapped : rawConfigOptions;
}

function parseProxyFlags(rawArgs = [], env = process.env) {
  let explicitClient = normalizeClientMode(env.DOUBAO_BRIDGE_CLIENT);
  const instructionFiles = [];
  const remainingArgs = [];

  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (a === "--client") {
      if (i + 1 < rawArgs.length) {
        const parsed = normalizeClientMode(rawArgs[++i]);
        if (parsed) explicitClient = parsed;
      }
      continue;
    }
    if (a.startsWith("--client=")) {
      const parsed = normalizeClientMode(a.slice("--client=".length));
      if (parsed) explicitClient = parsed;
      continue;
    }
    if (a === "--instructions-file") {
      if (i + 1 < rawArgs.length) instructionFiles.push(rawArgs[++i]);
      continue;
    }
    if (a.startsWith("--instructions-file=")) {
      instructionFiles.push(a.slice("--instructions-file=".length));
      continue;
    }
    remainingArgs.push(a);
  }

  return {
    explicitClient: explicitClient || "auto",
    instructionFiles,
    remainingArgs,
  };
}

function detectClientModeFromEnv(env = process.env) {
  if (
    (env.ORCA_AGENT_SESSION_TOOL_TOKEN && env.ORCA_AGENT_SESSION_TOOL_TOKEN.trim()) ||
    (env.ORCA_AGENT_SESSION_ID && env.ORCA_AGENT_SESSION_ID.trim()) ||
    (env.ORCA_CLI_COMMAND && env.ORCA_CLI_COMMAND.trim()) ||
    (env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS && env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS.trim())
  ) {
    return "orca";
  }
  if (
    (env.T3CODE_THREAD_ID && env.T3CODE_THREAD_ID.trim()) ||
    (env.T3_ACP_MCP_ENDPOINT && env.T3_ACP_MCP_ENDPOINT.trim()) ||
    (env.T3_ACP_MCP_AUTHORIZATION && env.T3_ACP_MCP_AUTHORIZATION.trim())
  ) {
    return "t3";
  }
  return "auto";
}

function detectClientModeFromInitParams(params) {
  const name = String(params?.clientInfo?.name || params?.info?.name || "").trim();
  if (/orca/i.test(name)) return "orca";
  if (/t3[\s_-]?code|t3code/i.test(name)) return "t3";
  return "generic";
}

function normalizeInitializeParams(params) {
  const out = params && typeof params === "object" ? { ...params } : {};
  // Doubao CLI 2.42.1 implements ACP v1; normalize preview/higher versions explicitly to v1
  if (typeof out.protocolVersion !== "number" || out.protocolVersion > 1 || out.protocolVersion < 1) {
    out.protocolVersion = 1;
  }
  const existingName =
    typeof out.clientInfo?.name === "string" && out.clientInfo.name.trim()
      ? out.clientInfo.name.trim()
      : typeof out.info?.name === "string" && out.info.name.trim()
        ? out.info.name.trim()
        : "";
  if (!out.clientInfo || !existingName) {
    out.clientInfo = {
      ...(out.clientInfo && typeof out.clientInfo === "object" ? out.clientInfo : {}),
      name: existingName || "acp-client",
      version:
        (typeof out.clientInfo?.version === "string" && out.clientInfo.version) ||
        (typeof out.info?.version === "string" && out.info.version) ||
        "0.0.0",
    };
  }
  if (!out.clientCapabilities && out.capabilities && typeof out.capabilities === "object") {
    out.clientCapabilities = out.capabilities;
  }
  return out;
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
  const { remainingArgs } = parseProxyFlags(rawArgs, {});
  const doubaoArgs = ["--acp"];
  for (let i = 0; i < remainingArgs.length; i++) {
    const a = remainingArgs[i];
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
      if (i + 1 < remainingArgs.length) doubaoArgs.push(remainingArgs[++i]);
      continue;
    }
    if (a === "--reasoning-effort") {
      doubaoArgs.push("--effort");
      if (i + 1 < remainingArgs.length) doubaoArgs.push(remainingArgs[++i]);
      continue;
    }
    if (a.startsWith("--reasoning-effort=")) {
      doubaoArgs.push("--effort=" + a.slice("--reasoning-effort=".length));
      continue;
    }
  }
  return doubaoArgs;
}

const ORCA_CLI_TOOL_RULE =
  "[Orca CLI tool rule]\n" +
  "When running any `orca` CLI command (such as `orca orchestration ...`, `orca bot ...`, `orca agent ...`), " +
  "you MUST call the MCP tool `orca_cli` with an `args` array (e.g. `[\"orchestration\", \"reply\", \"--id\", \"...\", \"--body\", \"...\"]`) " +
  "instead of the built-in shell tool, so Orca authenticates this exact session.";

const ORCA_CLI_MAIL_NOTE =
  "[Orca CLI note: Execute any `orca ...` command via the MCP tool `orca_cli` (passing `args` as an array) instead of the built-in shell so this exact Orca session identity is used.]\n";

function shouldEnableOrcaCliBridge(env = process.env) {
  if (
    env.DOUBAO_ORCA_DISABLE_MCP_BRIDGE === "1" ||
    env.DOUBAO_ORCA_DISABLE_MCP_BRIDGE === "true"
  ) {
    return false;
  }
  if (
    env.DOUBAO_ORCA_ENABLE_MCP_BRIDGE === "1" ||
    env.DOUBAO_ORCA_ENABLE_MCP_BRIDGE === "true"
  ) {
    return true;
  }
  return Boolean(
    (env.ORCA_AGENT_SESSION_TOOL_TOKEN && env.ORCA_AGENT_SESSION_TOOL_TOKEN.trim()) ||
      (env.ORCA_AGENT_SESSION_ID && env.ORCA_AGENT_SESSION_ID.trim()) ||
      (env.ORCA_CLI_COMMAND && env.ORCA_CLI_COMMAND.trim())
  );
}

function resolveOrcaCliExecutable(env = process.env) {
  const configured = typeof env.ORCA_CLI_COMMAND === "string" ? env.ORCA_CLI_COMMAND.trim() : "";
  if (configured) {
    const unquoted = configured.replace(/^"(.*)"$/, "$1").trim();
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(unquoted)) {
      const exeSibling = unquoted.replace(/\.(cmd|bat)$/i, ".exe");
      if (fs.existsSync(exeSibling)) return exeSibling;
    }
    return unquoted;
  }
  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const installedExe = path.join(localAppData, "Programs", "orca", "resources", "bin", "orca.exe");
    if (fs.existsSync(installedExe)) return installedExe;
    return "orca.exe";
  }
  return "orca";
}

function normalizeOrcaCliArgs(rawArgs) {
  if (!Array.isArray(rawArgs) || rawArgs.length === 0) {
    return { ok: false, error: "args must be a non-empty array of strings" };
  }
  if (rawArgs.length > 128) {
    return { ok: false, error: "too many arguments (max 128)" };
  }
  let totalLen = 0;
  for (const item of rawArgs) {
    if (typeof item !== "string") {
      return { ok: false, error: "every argument must be a string" };
    }
    totalLen += item.length;
    if (totalLen > 262144) {
      return { ok: false, error: "arguments exceed 256 KiB size limit" };
    }
  }
  let args = rawArgs.slice();
  if (args.length > 1 && /^(?:orca|orca\.exe|orca\.cmd|orca-ide)$/i.test(args[0].trim())) {
    args = args.slice(1);
  }
  return { ok: true, args };
}

function promptNeedsOrcaCliNote(promptBlocks) {
  if (!Array.isArray(promptBlocks)) return false;
  for (const block of promptBlocks) {
    if (!block || block.type !== "text" || typeof block.text !== "string") continue;
    if (
      block.text.includes("[Agent mail.") ||
      block.text.includes("[Reply: orca ") ||
      /\borca\s+(?:orchestration|bot)\b/.test(block.text)
    ) {
      return true;
    }
  }
  return false;
}

function injectOrcaMcpServer(existingServers, brokerEntry) {
  const list = Array.isArray(existingServers) ? existingServers.slice() : [];
  if (!brokerEntry) return list;
  const usedNames = new Set(
    list.map((s) => (s && typeof s.name === "string" ? s.name : "")).filter(Boolean)
  );
  let name = brokerEntry.name || "orca_session_cli";
  let suffix = 2;
  while (usedNames.has(name)) {
    name = `${brokerEntry.name || "orca_session_cli"}_${suffix++}`;
  }
  list.push({ ...brokerEntry, name });
  return list;
}

function verifyCapabilityToken(expected, received) {
  if (typeof expected !== "string" || typeof received !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(received, "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function shouldEnableHttpMcpBridge(env = process.env) {
  if (
    env.DOUBAO_BRIDGE_DISABLE_HTTP_MCP === "1" ||
    env.DOUBAO_BRIDGE_DISABLE_HTTP_MCP === "true"
  ) {
    return false;
  }
  return true;
}

const T3_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";

function envArrayToMap(envList) {
  const map = new Map();
  if (!Array.isArray(envList)) return map;
  for (const entry of envList) {
    if (entry && typeof entry.name === "string" && typeof entry.value === "string") {
      map.set(entry.name, entry.value);
    }
  }
  return map;
}

function normalizeHttpHeaders(rawHeaders) {
  const headers = {};
  if (Array.isArray(rawHeaders)) {
    for (const h of rawHeaders) {
      if (h && typeof h.name === "string" && typeof h.value === "string" && h.name.trim()) {
        headers[h.name.trim()] = h.value;
      }
    }
  } else if (rawHeaders && typeof rawHeaders === "object") {
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (typeof v === "string" && k.trim()) {
        headers[k.trim()] = v;
      }
    }
  }
  return headers;
}

function extractBridgeableHttpMcpSpec(server) {
  if (!server || typeof server !== "object") return null;

  // Case 1: Raw ACP HTTP MCP server ({ type: "http", name, url, headers })
  if (
    (server.type === "http" || (typeof server.url === "string" && !server.command)) &&
    typeof server.url === "string" &&
    /^https?:\/\//i.test(server.url.trim())
  ) {
    return {
      name: typeof server.name === "string" && server.name.trim() ? server.name.trim() : "http_mcp",
      url: server.url.trim(),
      headers: normalizeHttpHeaders(server.headers),
      source: "acp_http",
    };
  }

  // Case 2: T3 Code acp-mcp-bridge stdio entry carrying T3_ACP_MCP_ENDPOINT in env
  // Re-routed through our per-shim Named Pipe / Unix Socket broker so:
  // (a) Doubao's doubao_mcp_helper.exe Windows loopback TCP block cannot break T3 MCP calls;
  // (b) T3_ACP_MCP_AUTHORIZATION never enters Doubao's shared MCP helper subprocess env.
  const envMap = envArrayToMap(server.env);
  const t3Endpoint = (envMap.get("T3_ACP_MCP_ENDPOINT") || "").trim();
  if (t3Endpoint && /^https?:\/\//i.test(t3Endpoint)) {
    const headers = {};
    const auth = envMap.get("T3_ACP_MCP_AUTHORIZATION");
    if (auth) headers.authorization = auth;
    const exposure = envMap.get("T3_ACP_MCP_TOOL_EXPOSURE");
    if (exposure) headers[T3_TOOL_EXPOSURE_HEADER] = exposure;
    return {
      name: typeof server.name === "string" && server.name.trim() ? server.name.trim() : "t3-code",
      url: t3Endpoint,
      headers,
      source: "t3_stdio_bridge",
    };
  }

  return null;
}

function buildMcpRoutingHeaders(envelope) {
  if (!envelope || typeof envelope !== "object" || typeof envelope.method !== "string") {
    return {};
  }
  const method = envelope.method;
  const params = envelope.params;
  const target =
    params && typeof params === "object"
      ? params[method === "resources/read" ? "uri" : "name"]
      : undefined;
  const named = method === "tools/call" || method === "prompts/get" || method === "resources/read";
  if (named && typeof target === "string") {
    const asciiSafe =
      /^[\x20-\x7e]*$/.test(target) &&
      target.trim() === target &&
      !(target.startsWith("=?base64?") && target.endsWith("?="));
    const encoded = asciiSafe
      ? target
      : `=?base64?${Buffer.from(target, "utf8").toString("base64")}?=`;
    return { "mcp-method": method, "mcp-name": encoded };
  }
  return { "mcp-method": method };
}

function extractMcpProtocolVersionClaim(envelope) {
  const meta = envelope?.params?._meta;
  const claimed =
    meta && typeof meta === "object" ? meta["io.modelcontextprotocol/protocolVersion"] : undefined;
  return typeof claimed === "string" && claimed.length > 0 ? claimed : null;
}

function extractMcpProtocolVersionResult(payload) {
  const pv = payload?.result?.protocolVersion;
  return typeof pv === "string" && pv.length > 0 ? pv : null;
}

function parseSsePayloads(sseText) {
  const payloads = [];
  const blocks = String(sseText || "").split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (dataLines.length === 0) continue;
    const raw = dataLines.join("\n").trim();
    if (!raw || raw === "[DONE]") continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) payloads.push(...parsed);
      else payloads.push(parsed);
    } catch {
      // Ignore non-JSON SSE keepalives
    }
  }
  return payloads;
}

function sendHttpRequest(urlString, { method, headers, body, timeoutMs = 60000 }) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlString);
    } catch (err) {
      reject(new Error(`Invalid HTTP MCP URL: ${err.message}`));
      return;
    }
    const transport = parsedUrl.protocol === "https:" ? https : http;
    const reqHeaders = { ...headers };
    if (body !== undefined && body !== null) {
      reqHeaders["content-length"] = Buffer.byteLength(body, "utf8");
    }

    const req = transport.request(
      {
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80),
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        const MAX_BODY = 8 * 1024 * 1024;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total <= MAX_BODY) chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`HTTP MCP request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    if (body !== undefined && body !== null) {
      req.write(body, "utf8");
    }
    req.end();
  });
}

function rewriteSessionMcpServers(rawServers, { clientMode, broker, env = process.env, enableOrcaCli = false, enableHttpMcp = true }) {
  const input = Array.isArray(rawServers) ? rawServers : [];
  const out = [];
  let hasT3Target = false;

  for (const server of input) {
    if (!server || typeof server !== "object") continue;
    if (enableHttpMcp && broker) {
      const httpSpec = extractBridgeableHttpMcpSpec(server);
      if (httpSpec) {
        if (httpSpec.source === "t3_stdio_bridge" || httpSpec.name === "t3-code") {
          hasT3Target = true;
        }
        const registered = broker.registerHttpMcpTarget(httpSpec.url, httpSpec.headers);
        out.push(registered.buildMcpServerEntry(httpSpec.name));
        continue;
      }
    }
    out.push(server);
  }

  // Fallback for T3 Code or manual tests when T3_ACP_MCP_ENDPOINT is provided in process.env
  // without an explicit mcpServers entry in session/new.
  if (clientMode === "t3" && enableHttpMcp && broker && !hasT3Target) {
    const envEndpoint = (env.T3_ACP_MCP_ENDPOINT || "").trim();
    if (envEndpoint && /^https?:\/\//i.test(envEndpoint)) {
      const headers = {};
      if (env.T3_ACP_MCP_AUTHORIZATION) headers.authorization = env.T3_ACP_MCP_AUTHORIZATION;
      if (env.T3_ACP_MCP_TOOL_EXPOSURE) headers[T3_TOOL_EXPOSURE_HEADER] = env.T3_ACP_MCP_TOOL_EXPOSURE;
      const registered = broker.registerHttpMcpTarget(envEndpoint, headers);
      out.push(registered.buildMcpServerEntry("t3-code"));
    }
  }

  // Inject Orca CLI stdio bridge ONLY in Orca modes (`orca` or `orca-custom`) when enabled
  if (isOrcaClientMode(clientMode) && enableOrcaCli && broker) {
    return injectOrcaMcpServer(out, broker.buildMcpServerEntry());
  }

  return out;
}

function startOrcaCliBroker(options = {}) {
  const env = options.env || process.env;
  const getDefaultCwd = options.getDefaultCwd || (() => process.cwd());
  const bridgePath = options.bridgePath || path.join(__dirname, "orca-mcp-bridge.cjs");
  const httpBridgePath = options.httpBridgePath || path.join(__dirname, "http-mcp-bridge.cjs");
  const orcaExecutable = options.orcaExecutable || resolveOrcaCliExecutable(env);
  const executeCommand = options.executeCommand || null;
  const isOrcaCliAllowed =
    typeof options.isOrcaCliAllowed === "function"
      ? options.isOrcaCliAllowed
      : () => options.enableOrcaCli !== false;
  const httpRequester = options.httpRequest || sendHttpRequest;

  const capabilityToken = crypto.randomBytes(32).toString("hex");
  const suffix = `${process.pid}-${crypto.randomBytes(8).toString("hex")}`;
  const endpoint =
    process.platform === "win32"
      ? `\\\\.\\pipe\\orca-doubao-broker-${suffix}`
      : path.join(os.tmpdir(), `orca-doubao-broker-${suffix}.sock`);

  const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
  const MAX_OUTPUT_BYTES = 1024 * 1024;
  const activeSockets = new Set();
  const activeChildren = new Set();
  const httpTargets = new Map();
  const httpSessions = new Set();
  let nextHttpTargetId = 1;
  let closed = false;

  function registerHttpMcpTarget(url, headers = {}) {
    const normalizedHeaders = normalizeHttpHeaders(headers);
    const targetId = `http-${nextHttpTargetId++}`;
    httpTargets.set(targetId, { url, headers: normalizedHeaders });
    return {
      targetId,
      buildMcpServerEntry(name = "http_mcp") {
        return {
          name,
          command: process.execPath,
          args: [httpBridgePath],
          env: [
            { name: "DOUBAO_BRIDGE_ENDPOINT", value: endpoint },
            { name: "DOUBAO_BRIDGE_TOKEN", value: capabilityToken },
            { name: "DOUBAO_BRIDGE_TARGET", value: targetId },
          ],
        };
      },
    };
  }

  function runOrca(args, cwd, timeoutMs) {
    if (executeCommand) {
      return Promise.resolve(executeCommand({ executable: orcaExecutable, args, cwd, env, timeoutMs }));
    }
    return new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let stdoutTruncated = false;
      let stderrTruncated = false;
      let timedOut = false;
      let settled = false;

      const useCmdWrapper =
        process.platform === "win32" && /\.(cmd|bat)$/i.test(orcaExecutable);
      const spawnBin = useCmdWrapper ? "cmd.exe" : orcaExecutable;
      const spawnArgs = useCmdWrapper ? ["/d", "/s", "/c", orcaExecutable, ...args] : args;

      let child;
      try {
        child = spawn(spawnBin, spawnArgs, {
          cwd,
          env,
          shell: false,
          windowsHide: true,
        });
      } catch (err) {
        resolve({ ok: false, exitCode: 1, stdout: "", stderr: "", error: err.message });
        return;
      }

      activeChildren.add(child);
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill();
        } catch {}
      }, timeoutMs);

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        activeChildren.delete(child);
        resolve(result);
      };

      child.stdout.on("data", (chunk) => {
        if (stdoutTruncated) return;
        const text = chunk.toString("utf8");
        if (Buffer.byteLength(stdout, "utf8") + Buffer.byteLength(text, "utf8") > MAX_OUTPUT_BYTES) {
          stdoutTruncated = true;
          stdout += "\n...[stdout truncated at 1 MiB]";
        } else {
          stdout += text;
        }
      });

      child.stderr.on("data", (chunk) => {
        if (stderrTruncated) return;
        const text = chunk.toString("utf8");
        if (Buffer.byteLength(stderr, "utf8") + Buffer.byteLength(text, "utf8") > MAX_OUTPUT_BYTES) {
          stderrTruncated = true;
          stderr += "\n...[stderr truncated at 1 MiB]";
        } else {
          stderr += text;
        }
      });

      child.on("error", (err) => {
        finish({
          ok: false,
          exitCode: 1,
          stdout,
          stderr,
          error: `Failed to spawn ${orcaExecutable}: ${err.message}`,
          timedOut,
        });
      });

      child.on("close", (code, signal) => {
        finish({
          ok: !timedOut && code === 0,
          exitCode: typeof code === "number" ? code : 1,
          signal: signal || undefined,
          stdout,
          stderr,
          timedOut,
        });
      });
    });
  }

  function attachHttpMcpSocket(sock, target) {
    const state = {
      sessionId: null,
      protocolVersion: null,
      generation: 0,
      terminated: false,
    };
    httpSessions.add(state);

    const writePipe = (frame) => {
      if (closed || sock.destroyed) return;
      try {
        sock.write(JSON.stringify(frame) + "\n");
      } catch {}
    };

    const buildHeaders = (extra = {}) => {
      const merged = {
        accept: "application/json, text/event-stream",
        ...target.headers,
        ...extra,
      };
      if (state.sessionId) merged["mcp-session-id"] = state.sessionId;
      if (state.protocolVersion && !merged["mcp-protocol-version"]) {
        merged["mcp-protocol-version"] = state.protocolVersion;
      }
      return merged;
    };

    const terminateUpstream = () => {
      if (state.terminated) return;
      state.terminated = true;
      httpSessions.delete(state);
      if (!state.sessionId) return;
      const sid = state.sessionId;
      state.sessionId = null;
      httpRequester(target.url, {
        method: "DELETE",
        headers: {
          accept: "application/json, text/event-stream",
          ...target.headers,
          "mcp-session-id": sid,
          ...(state.protocolVersion ? { "mcp-protocol-version": state.protocolVersion } : {}),
        },
        timeoutMs: 5000,
      }).catch(() => {});
    };

    state.terminate = terminateUpstream;

    const postEnvelope = async (line, envelope) => {
      if (envelope?.method === "initialize" || envelope?.method === "server/discover") {
        state.generation += 1;
        state.sessionId = null;
        state.protocolVersion = null;
      }
      const reqGeneration = state.generation;
      const reqProtocolVersion = extractMcpProtocolVersionClaim(envelope) || state.protocolVersion;
      const headers = buildHeaders({
        "content-type": "application/json",
        ...(reqProtocolVersion ? { "mcp-protocol-version": reqProtocolVersion } : {}),
        ...buildMcpRoutingHeaders(envelope),
      });

      let res;
      try {
        res = await httpRequester(target.url, {
          method: "POST",
          headers,
          body: line,
        });
      } catch (err) {
        if (envelope && envelope.id !== undefined) {
          writePipe({
            kind: "mcp_out",
            message: {
              jsonrpc: "2.0",
              id: envelope.id,
              error: { code: -32603, message: `HTTP MCP transport error: ${err.message || err}` },
            },
          });
        }
        return;
      }

      const respSid = res.headers?.["mcp-session-id"];
      if (reqGeneration === state.generation && typeof respSid === "string" && respSid) {
        state.sessionId = respSid;
      }

      if (res.statusCode >= 400) {
        if (envelope && envelope.id !== undefined) {
          // Older MCP HTTP servers that do not support MCP 2026-07-28 `server/discover`
          // may answer HTTP 400/404/405/501 before `initialize`; return JSON-RPC -32601
          // so Doubao's rmcp client falls back cleanly to standard `initialize`.
          const isUnsupportedDiscover =
            envelope.method === "server/discover" &&
            (res.statusCode === 400 ||
              res.statusCode === 404 ||
              res.statusCode === 405 ||
              res.statusCode === 501);
          writePipe({
            kind: "mcp_out",
            message: {
              jsonrpc: "2.0",
              id: envelope.id,
              error: isUnsupportedDiscover
                ? { code: -32601, message: "Method not found: server/discover" }
                : {
                    code: -32603,
                    message: `Upstream MCP endpoint responded with HTTP ${res.statusCode}.`,
                  },
            },
          });
        }
        return;
      }

      if (res.statusCode === 202 || res.statusCode === 204 || !res.body || !res.body.trim()) {
        return;
      }

      const contentType = String(res.headers?.["content-type"] || "").toLowerCase();
      let payloads = [];
      if (contentType.includes("text/event-stream")) {
        payloads = parseSsePayloads(res.body);
      } else {
        try {
          const parsed = JSON.parse(res.body);
          payloads = Array.isArray(parsed) ? parsed : [parsed];
        } catch {
          if (envelope && envelope.id !== undefined) {
            writePipe({
              kind: "mcp_out",
              message: {
                jsonrpc: "2.0",
                id: envelope.id,
                error: { code: -32603, message: "Invalid JSON returned by upstream MCP endpoint." },
              },
            });
          }
          return;
        }
      }

      for (const payload of payloads) {
        if (!payload || typeof payload !== "object") continue;
        // Handle server-initiated JSON-RPC requests (e.g. ping) without leaking to stdio client
        if (payload.id !== undefined && typeof payload.method === "string") {
          const reply =
            payload.method === "ping"
              ? { jsonrpc: "2.0", id: payload.id, result: {} }
              : {
                  jsonrpc: "2.0",
                  id: payload.id,
                  error: { code: -32601, message: "Method not found" },
                };
          await postEnvelope(JSON.stringify(reply), reply);
          continue;
        }
        if (reqGeneration === state.generation) {
          const pv = extractMcpProtocolVersionResult(payload);
          if (pv) state.protocolVersion = pv;
        }
        writePipe({ kind: "mcp_out", message: payload });
      }
    };

    sock.on("close", terminateUpstream);
    sock.on("error", terminateUpstream);

    return {
      handleFrame(frame) {
        if (closed || state.terminated) return;
        if (frame?.kind !== "http_mcp_send" || typeof frame.line !== "string") return;
        let envelope = null;
        try {
          envelope = JSON.parse(frame.line);
        } catch {
          return;
        }
        postEnvelope(frame.line, envelope).catch(() => {});
      },
    };
  }

  const server = net.createServer((sock) => {
    activeSockets.add(sock);
    sock.on("close", () => activeSockets.delete(sock));
    sock.on("error", () => activeSockets.delete(sock));

    let buf = "";
    let mode = "init"; // "init" | "done" | "http_mcp"
    let httpHandler = null;

    const replyAndClose = (payload) => {
      mode = "done";
      try {
        sock.end(JSON.stringify(payload) + "\n");
      } catch {}
    };

    sock.on("data", (chunk) => {
      if (mode === "done") return;
      buf += chunk.toString("utf8");
      if (Buffer.byteLength(buf, "utf8") > MAX_REQUEST_BYTES) {
        replyAndClose({ ok: false, error: "request too large" });
        return;
      }

      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;

        if (closed) {
          replyAndClose({ ok: false, error: "broker_closed" });
          return;
        }

        let req;
        try {
          req = JSON.parse(line);
        } catch {
          if (mode === "init") replyAndClose({ ok: false, error: "invalid_json" });
          return;
        }

        if (mode === "http_mcp") {
          httpHandler.handleFrame(req);
          continue;
        }

        // First frame on any connection must carry a valid capability token
        if (!verifyCapabilityToken(capabilityToken, req?.token)) {
          debugLog("broker-reject", { reason: "unauthorized" });
          replyAndClose({ ok: false, error: "unauthorized" });
          return;
        }

        // Mode A: Persistent HTTP-to-stdio MCP relay
        if (req.kind === "http_mcp_attach") {
          const target = typeof req.targetId === "string" ? httpTargets.get(req.targetId) : null;
          if (!target) {
            replyAndClose({ kind: "error", error: "unknown_target" });
            return;
          }
          mode = "http_mcp";
          httpHandler = attachHttpMcpSocket(sock, target);
          debugLog("broker-http-mcp-attach", { targetId: req.targetId, url: target.url });
          continue;
        }

        // Mode B: One-shot Orca CLI execution (restricted to Orca mode)
        mode = "done";
        if (!isOrcaCliAllowed()) {
          debugLog("broker-reject", { reason: "orca_cli_disabled" });
          replyAndClose({ ok: false, error: "orca_cli_disabled" });
          return;
        }

        const norm = normalizeOrcaCliArgs(req.args);
        if (!norm.ok) {
          replyAndClose({ ok: false, error: norm.error });
          return;
        }

        const requestedCwd = typeof req.cwd === "string" ? req.cwd.trim() : "";
        const fallbackCwd = getDefaultCwd() || process.cwd();
        const cwd =
          requestedCwd && fs.existsSync(requestedCwd)
            ? requestedCwd
            : fs.existsSync(fallbackCwd)
              ? fallbackCwd
              : process.cwd();
        const timeoutMs = Math.min(Math.max(Number(req.timeoutMs) || 60000, 1000), 120000);

        debugLog("broker-exec", { args: norm.args, cwd, timeoutMs });
        runOrca(norm.args, cwd, timeoutMs).then((res) => {
          debugLog("broker-result", { ok: res.ok, exitCode: res.exitCode, timedOut: res.timedOut });
          replyAndClose(res);
        });
        return;
      }
    });
  });

  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    for (const s of Array.from(httpSessions)) {
      try {
        s.terminate();
      } catch {}
    }
    httpSessions.clear();
    httpTargets.clear();
    for (const child of activeChildren) {
      try {
        child.kill();
      } catch {}
    }
    activeChildren.clear();
    for (const sock of activeSockets) {
      try {
        sock.destroy();
      } catch {}
    }
    activeSockets.clear();
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(endpoint);
      } catch {}
    }
    return new Promise((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.removeListener("error", reject);
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(endpoint, 0o600);
        } catch {}
      }
      resolve({
        endpoint,
        token: capabilityToken,
        bridgePath,
        httpBridgePath,
        orcaExecutable,
        registerHttpMcpTarget,
        close,
        buildMcpServerEntry() {
          return {
            name: "orca_session_cli",
            command: process.execPath,
            args: [bridgePath],
            env: [
              { name: "ORCA_BRIDGE_ENDPOINT", value: endpoint },
              { name: "ORCA_BRIDGE_TOKEN", value: capabilityToken },
            ],
          };
        },
      });
    });
  });
}

function runAcpProxy(rawArgs) {
  const { explicitClient, instructionFiles, remainingArgs } = parseProxyFlags(rawArgs, process.env);
  let clientMode = explicitClient !== "auto" ? explicitClient : detectClientModeFromEnv(process.env);
  let negotiatedProtocolVersion = 1;

  const doubaoArgs = translateAcpArgs(remainingArgs);
  debugLog("spawn-acp", { rawArgs, clientMode, instructionFiles, doubaoArgs });

  const child = spawnDoubao(doubaoArgs, {
    stdio: ["pipe", "pipe", "inherit"],
    env: process.env,
  });

  const sessions = new Map();
  const pending = new Map();
  let defaultCwd = process.cwd();
  let broker = null;
  let brokerReady = true;
  const queuedLines = [];

  const orcaBridgePath = path.join(__dirname, "orca-mcp-bridge.cjs");
  const httpBridgePath = path.join(__dirname, "http-mcp-bridge.cjs");
  const orcaCliEnabled = shouldEnableOrcaCliBridge(process.env) && fs.existsSync(orcaBridgePath);
  const httpMcpEnabled = shouldEnableHttpMcpBridge(process.env) && fs.existsSync(httpBridgePath);

  function getEffectiveClientMode() {
    return clientMode === "auto" ? "generic" : clientMode;
  }

  function isOrcaDialectActive() {
    return getEffectiveClientMode() === "orca" && negotiatedProtocolVersion === 1;
  }

  function isOrcaCustomDialectActive() {
    return getEffectiveClientMode() === "orca-custom" && negotiatedProtocolVersion === 1;
  }

  function isOrcaCliBridgeActive() {
    return isOrcaClientMode(getEffectiveClientMode()) && orcaCliEnabled && Boolean(broker);
  }

  if (orcaCliEnabled || httpMcpEnabled) {
    brokerReady = false;
    startOrcaCliBroker({
      env: process.env,
      getDefaultCwd: () => defaultCwd,
      bridgePath: orcaBridgePath,
      httpBridgePath,
      isOrcaCliAllowed: () => isOrcaClientMode(getEffectiveClientMode()) && orcaCliEnabled,
    })
      .then((started) => {
        broker = started;
        brokerReady = true;
        debugLog("broker-started", {
          endpoint: started.endpoint,
          orcaCliEnabled,
          httpMcpEnabled,
          orcaExecutable: started.orcaExecutable,
        });
        drainQueuedLines();
      })
      .catch((err) => {
        brokerReady = true;
        debugLog("broker-start-failed", { error: err?.message || String(err) });
        drainQueuedLines();
      });
  }

  function cleanupBroker() {
    if (broker) {
      const b = broker;
      broker = null;
      b.close().catch(() => {});
    }
  }

  function drainQueuedLines() {
    while (queuedLines.length > 0) {
      const line = queuedLines.shift();
      try {
        handleClientMessage(JSON.parse(line));
      } catch {
        // Ignore malformed lines
      }
    }
  }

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

  function writeToClient(obj) {
    debugLog("shim->client", obj);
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

  function handleClientMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    debugLog("client->shim", msg);

    if (msg.method === undefined) {
      writeToDoubao(msg);
      return;
    }

    const method = msg.method;
    const params = msg.params || {};
    const idKey = msg.id !== undefined ? String(msg.id) : null;

    if (method === "initialize") {
      if (clientMode === "auto") {
        clientMode = detectClientModeFromInitParams(params);
        debugLog("client-mode-detected", { clientMode });
      }
      const normalizedParams = normalizeInitializeParams(params);
      if (idKey !== null) {
        pending.set(idKey, { kind: "initialize", origId: msg.id });
      }
      writeToDoubao({ ...msg, params: normalizedParams });
      return;
    }

    if (method === "session/new" || method === "session/load") {
      if (typeof params.cwd === "string" && params.cwd.trim()) {
        defaultCwd = params.cwd.trim();
      }
      if (idKey !== null) {
        pending.set(idKey, {
          kind: "session_open",
          isNew: method === "session/new",
          origId: msg.id,
          sessionId: params.sessionId || null,
        });
      }
      if (broker) {
        const nextServers = rewriteSessionMcpServers(params.mcpServers, {
          clientMode: getEffectiveClientMode(),
          broker,
          env: process.env,
          enableOrcaCli: orcaCliEnabled,
          enableHttpMcp: httpMcpEnabled,
        });
        writeToDoubao({
          ...msg,
          params: {
            ...params,
            mcpServers: nextServers,
          },
        });
        return;
      }
      writeToDoubao(msg);
      return;
    }

    if (method === "session/set_config_option") {
      const sid = params.sessionId;
      const session = getSession(sid);
      const configId = params.configId;
      const value = params.value;

      if (isOrcaDialectActive() && configId === "allow_all") {
        const doubaoPerm = ORCA_PERM_TO_DOUBAO_PERM[value];
        if (!doubaoPerm) {
          writeToClient({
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
          writeToClient({ jsonrpc: "2.0", id: msg.id, result: { configOptions } });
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

      if (isOrcaDialectActive() && configId === "mode") {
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

      if (isOrcaCustomDialectActive()) {
        if (idKey !== null) {
          pending.set(idKey, { kind: "set_config_orca_custom", origId: msg.id, sessionId: sid });
        }
        // Orca 1.4.328+ Custom ACP selects configOptions with category === "mode" (finding `_permissions`),
        // or falls back to configId: "mode". Rewrite fallback "mode" with Doubao perm values to "_permissions".
        if (configId === "mode" && typeof value === "string" && value in DOUBAO_PERM_TO_ORCA_PERM) {
          writeToDoubao({
            ...msg,
            params: { ...params, configId: "_permissions" },
          });
          return;
        }
        writeToDoubao(msg);
        return;
      }

      if (isOrcaDialectActive() && idKey !== null) {
        pending.set(idKey, { kind: "set_config_passthrough", origId: msg.id, sessionId: sid });
      }
      writeToDoubao(msg);
      return;
    }

    if (method === "session/set_mode") {
      if (isOrcaDialectActive()) {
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
      writeToDoubao(msg);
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
      if (Array.isArray(params.prompt)) {
        const prefixes = [];
        const suffixes = [];
        const orcaCliActive = isOrcaCliBridgeActive();
        if (!session.instructionsInjected) {
          session.instructionsInjected = true;
          const standingInstructions = readStandingInstructions(
            getEffectiveClientMode(),
            instructionFiles,
            process.env
          );
          if (standingInstructions) {
            prefixes.push(`[Workspace instructions]\n${standingInstructions}\n`);
          }
          if (orcaCliActive) {
            suffixes.push(`\n${ORCA_CLI_TOOL_RULE}`);
          }
        } else if (orcaCliActive && promptNeedsOrcaCliNote(params.prompt)) {
          suffixes.push(`\n${ORCA_CLI_MAIL_NOTE.trimEnd()}`);
        }

        if (prefixes.length > 0 || suffixes.length > 0) {
          const nextPrompt = [
            ...(prefixes.length > 0 ? [{ type: "text", text: prefixes.join("\n") }] : []),
            ...params.prompt,
            ...(suffixes.length > 0 ? [{ type: "text", text: suffixes.join("\n") }] : []),
          ];
          const cloned = {
            ...msg,
            params: {
              ...params,
              prompt: nextPrompt,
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
          writeToClient(msg);
          return;
        }

        if (req.kind === "initialize") {
          const result = msg.result || {};
          if (typeof result.protocolVersion === "number") {
            negotiatedProtocolVersion = result.protocolVersion;
          }
          if (getEffectiveClientMode() !== "orca" && httpMcpEnabled && broker) {
            const agentCaps =
              result.agentCapabilities && typeof result.agentCapabilities === "object"
                ? result.agentCapabilities
                : {};
            const mcpCaps =
              agentCaps.mcpCapabilities && typeof agentCaps.mcpCapabilities === "object"
                ? agentCaps.mcpCapabilities
                : {};
            writeToClient({
              ...msg,
              result: {
                ...result,
                agentCapabilities: {
                  ...agentCaps,
                  mcpCapabilities: {
                    ...mcpCaps,
                    http: true,
                  },
                },
              },
            });
            return;
          }
          writeToClient(msg);
          return;
        }

        if (req.kind === "session_open") {
          const result = msg.result || {};
          const sid = result.sessionId || req.sessionId;
          const session = getSession(sid);
          session.instructionsInjected = !req.isNew;

          if (isOrcaCustomDialectActive()) {
            const tagged = tagDoubaoPermissionsAsMode(result.configOptions);
            if (tagged !== result.configOptions) {
              writeToClient({ ...msg, result: { ...result, configOptions: tagged } });
              return;
            }
            writeToClient(msg);
            return;
          }

          if (!isOrcaDialectActive()) {
            writeToClient(msg);
            return;
          }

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
          writeToClient({ ...msg, result: rewritten });
          return;
        }

        if (req.kind === "set_config_orca_custom") {
          const result = msg.result || {};
          const tagged = tagDoubaoPermissionsAsMode(result.configOptions);
          if (tagged !== result.configOptions) {
            writeToClient({ ...msg, result: { ...result, configOptions: tagged } });
            return;
          }
          writeToClient(msg);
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
          writeToClient({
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
          writeToClient({
            jsonrpc: "2.0",
            id: req.origId,
            result: { configOptions },
          });
          return;
        }

        if (req.kind === "set_mode_direct") {
          const session = getSession(req.sessionId);
          session.isPlan = req.wantPlan;
          writeToClient({ ...msg, result: msg.result || {} });
          return;
        }

        if (req.kind === "set_model_compat") {
          const session = getSession(req.sessionId);
          if (Array.isArray(msg.result?.configOptions)) {
            session.lastRawConfigOptions = msg.result.configOptions;
          }
          writeToClient({ jsonrpc: "2.0", id: req.origId, result: {} });
          return;
        }
      }

      writeToClient(msg);
      return;
    }

    if (msg.method === "session/update" && msg.params?.update) {
      const sid = msg.params.sessionId;
      const session = getSession(sid);
      const update = msg.params.update;

      if (isOrcaDialectActive() && update.sessionUpdate === "current_mode_update") {
        if (update.currentModeId === "plan") {
          session.isPlan = true;
        } else {
          session.isPlan = false;
          const mapped = DOUBAO_MODE_TO_ORCA_PERM[update.currentModeId];
          if (mapped) session.permOrca = mapped;
        }
        writeToClient({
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

      if (
        isOrcaCustomDialectActive() &&
        update.sessionUpdate === "config_option_update" &&
        Array.isArray(update.configOptions)
      ) {
        const tagged = tagDoubaoPermissionsAsMode(update.configOptions);
        if (tagged !== update.configOptions) {
          writeToClient({
            ...msg,
            params: {
              ...msg.params,
              update: { ...update, configOptions: tagged },
            },
          });
          return;
        }
      }

      if (
        isOrcaDialectActive() &&
        update.sessionUpdate === "config_option_update" &&
        Array.isArray(update.configOptions)
      ) {
        session.lastRawConfigOptions = update.configOptions;
        writeToClient({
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
          writeToClient({
            ...msg,
            params: { ...msg.params, update: sanitized },
          });
          return;
        }
      }
    }

    writeToClient(msg);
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
      if (!brokerReady) {
        queuedLines.push(line);
        continue;
      }
      try {
        handleClientMessage(JSON.parse(line));
      } catch {
        // Ignore malformed lines
      }
    }
  });
  process.stdin.on("end", () => {
    cleanupBroker();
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

  let shuttingDown = false;

  child.on("exit", (code, signal) => {
    cleanupBroker();
    if (signal) {
      // Remove our own handler before re-raising so POSIX SIGTERM/SIGINT does not self-trap
      process.removeAllListeners(signal);
      try {
        process.kill(process.pid, signal);
      } catch {}
      process.exit(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1);
    } else {
      process.exit(code ?? 0);
    }
  });

  child.on("error", (err) => {
    cleanupBroker();
    process.stderr.write(`[doubao-acp-bridge] failed to spawn doubao: ${err.message}\n`);
    process.exit(1);
  });

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      cleanupBroker();
      try {
        process.stdin.pause();
      } catch {}
      if (shuttingDown) {
        process.removeAllListeners(sig);
        try {
          process.kill(process.pid, sig);
        } catch {}
        process.exit(sig === "SIGINT" ? 130 : 143);
      }
      shuttingDown = true;
      try {
        child.kill(sig);
      } catch {}
      setTimeout(() => {
        process.exit(sig === "SIGINT" ? 130 : 143);
      }, 1500).unref();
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
    if (signal) {
      process.removeAllListeners(signal);
      try {
        process.kill(process.pid, signal);
      } catch {}
      process.exit(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1);
    } else {
      process.exit(code ?? 0);
    }
  });

  child.on("error", (err) => {
    process.stderr.write(`[doubao-acp-bridge] failed to spawn doubao: ${err.message}\n`);
    process.exit(1);
  });
}

if (require.main === module) {
  main();
} else {
  module.exports = {
    runAcpProxy,
    resolveDoubaoEntry,
    resolveDoubaoCommand,
    translateCliArgs,
    translateAcpArgs,
    parseProxyFlags,
    detectClientModeFromEnv,
    detectClientModeFromInitParams,
    normalizeInitializeParams,
    readStandingInstructions,
    tagDoubaoPermissionsAsMode,
    isOrcaClientMode,
    buildOrcaConfigOptions,
    buildOrcaModes,
    sanitizeToolUpdate,
    redactForLog,
    shouldEnableOrcaCliBridge,
    shouldEnableHttpMcpBridge,
    resolveOrcaCliExecutable,
    normalizeOrcaCliArgs,
    promptNeedsOrcaCliNote,
    injectOrcaMcpServer,
    extractBridgeableHttpMcpSpec,
    rewriteSessionMcpServers,
    parseSsePayloads,
    buildMcpRoutingHeaders,
    verifyCapabilityToken,
    startOrcaCliBroker,
    MODE_AGENT,
    MODE_PLAN,
  };
}
