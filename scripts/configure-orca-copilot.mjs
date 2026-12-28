#!/usr/bin/env node
/**
 * Optional helper to configure `agentCmdOverrides.copilot` in Orca's local-default
 * `profile-state.db` while Orca Desktop is closed.
 *
 * Alternative (recommended, no DB access needed):
 *   Open Orca -> Settings -> Agents -> GitHub Copilot CLI -> Command,
 *   and paste the path to `bin/doubao-orca-shim.cmd` (Windows) or `bin/doubao-orca-shim` (macOS/Linux).
 *
 * Requires Node.js >= 22.5 (for built-in `node:sqlite`).
 *
 * Usage:
 *   node scripts/configure-orca-copilot.mjs --show
 *   node scripts/configure-orca-copilot.mjs --set
 *   node scripts/configure-orca-copilot.mjs --clear
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import os from "os";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function resolveProfileDbPath() {
  if (process.env.ORCA_PROFILE_DB) return process.env.ORCA_PROFILE_DB;
  const home = os.homedir();
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    return path.join(appData, "orca", "profiles", "local-default", "profile-state.db");
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "orca", "profiles", "local-default", "profile-state.db");
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  return path.join(xdg, "orca", "profiles", "local-default", "profile-state.db");
}

function resolveShimExecutable() {
  return process.platform === "win32"
    ? path.join(REPO_ROOT, "bin", "doubao-orca-shim.cmd")
    : path.join(REPO_ROOT, "bin", "doubao-orca-shim");
}

const DB_PATH = resolveProfileDbPath();
const SHIM_CMD = resolveShimExecutable();
const BACKUP_DIR = path.join(REPO_ROOT, "backups", "profile-state");

async function loadSqlite() {
  try {
    const mod = await import("node:sqlite");
    return mod.DatabaseSync;
  } catch {
    throw new Error(
      "This helper requires Node.js >= 22.5 (built-in node:sqlite). " +
        `Alternatively, paste "${SHIM_CMD}" directly into Orca -> Settings -> Agents -> GitHub Copilot CLI -> Command.`
    );
  }
}

function isOrcaDesktopRunning() {
  try {
    if (process.platform === "win32") {
      const out = execFileSync(
        "pwsh",
        [
          "-NoProfile",
          "-Command",
          "Get-Process -Name 'Orca' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*\\Programs\\orca\\Orca.exe' } | Select-Object -ExpandProperty Id",
        ],
        { encoding: "utf8" }
      ).trim();
      return out.length > 0;
    }
    const out = execFileSync("pgrep", ["-x", "Orca"], { encoding: "utf8" }).trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

function sha256(str) {
  return crypto.createHash("sha256").update(str, "utf8").digest("hex");
}

async function cmdShow() {
  if (!fs.existsSync(DB_PATH)) {
    throw new Error(`Orca profile-state.db not found at ${DB_PATH}`);
  }
  const DatabaseSync = await loadSqlite();
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const row = db
    .prepare("SELECT revision, updated_at, content_hash, payload FROM profile_state_documents WHERE domain = 'settings'")
    .get();
  db.close();
  const s = JSON.parse(row.payload);
  console.log({
    dbPath: DB_PATH,
    shimPath: SHIM_CMD,
    revision: row.revision,
    agentCmdOverrides: s.agentCmdOverrides,
    disabledTuiAgents: s.disabledTuiAgents,
    hashOk: sha256(row.payload) === row.content_hash,
  });
}

async function cmdUpdate(mode) {
  if (!fs.existsSync(DB_PATH)) {
    throw new Error(`Orca profile-state.db not found at ${DB_PATH}`);
  }
  if (isOrcaDesktopRunning()) {
    throw new Error("Orca desktop process is still running! Close Orca cleanly before updating profile-state.db.");
  }

  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(BACKUP_DIR, `profile-state.${stamp}.db`);
  fs.copyFileSync(DB_PATH, backupPath);
  console.log(`Backed up profile-state.db -> ${backupPath}`);

  const DatabaseSync = await loadSqlite();
  const db = new DatabaseSync(DB_PATH);
  try {
    const row = db
      .prepare("SELECT domain_version, revision, payload, content_hash FROM profile_state_documents WHERE domain = 'settings'")
      .get();
    if (!row) throw new Error("settings row not found in profile_state_documents");

    const settings = JSON.parse(row.payload);
    const overrides = { ...(settings.agentCmdOverrides || {}) };
    if (mode === "set") {
      overrides.copilot = SHIM_CMD;
      if (Array.isArray(settings.disabledTuiAgents)) {
        settings.disabledTuiAgents = settings.disabledTuiAgents.filter((a) => a !== "copilot");
      }
    } else {
      delete overrides.copilot;
    }
    settings.agentCmdOverrides = overrides;

    const nextPayload = JSON.stringify(settings);
    const nextHash = sha256(nextPayload);
    const metaRow = db.prepare("SELECT value FROM profile_state_meta WHERE key = 'revision'").get();
    const curMetaRev = Number(metaRow?.value || row.revision || 0);
    const nextRev = Math.max(curMetaRev, Number(row.revision || 0)) + 1;
    const now = Date.now();

    db.exec("BEGIN IMMEDIATE");
    db.prepare(
      "UPDATE profile_state_documents SET payload = ?, revision = ?, updated_at = ?, content_hash = ? WHERE domain = 'settings'"
    ).run(nextPayload, nextRev, now, nextHash);
    if (metaRow) {
      db.prepare("UPDATE profile_state_meta SET value = ? WHERE key = 'revision'").run(String(nextRev));
    }
    db.exec("COMMIT");
    console.log(
      `Updated settings (revision ${row.revision} -> ${nextRev}), agentCmdOverrides.copilot = ${overrides.copilot ?? "(removed)"}`
    );
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw err;
  } finally {
    db.close();
  }
}

const arg = process.argv[2] || "--show";
if (arg === "--show") await cmdShow();
else if (arg === "--set") await cmdUpdate("set");
else if (arg === "--clear") await cmdUpdate("clear");
else {
  console.error("Usage: node scripts/configure-orca-copilot.mjs [--show | --set | --clear]");
  process.exit(1);
}
