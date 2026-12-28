#!/usr/bin/env node
/**
 * Optional, experimental, reversible, EXACT-BYTE-LENGTH UI patch for Orca
 * (renames the hijacked `copilot` slot to Doubao / 豆包 and replaces its icon).
 *
 * No third-party icons are bundled with this repository:
 * - By default, embeds a minimal original geometric SVG icon.
 * - Optionally pass `--icon <path>` (`.webp` <= 1.2KB, or `.png/.jpg/.ico` auto-scaled via ffmpeg)
 *   to embed your own local avatar image.
 *
 * Why exact byte length matters:
 * Electron's ASAR filesystem reads `stat.size` from `app.asar`'s header even for
 * `unpacked: true` renderer files. Changing an unpacked file's byte length causes
 * Chromium to truncate the ES module (white screen). Preserving exact UTF-8 byte parity
 * avoids touching `app.asar` while keeping module loading intact.
 *
 * Usage:
 *   node scripts/patch-orca-ui.mjs --status
 *   node scripts/patch-orca-ui.mjs --dry-run [--icon <path>] [--name <label>]
 *   node scripts/patch-orca-ui.mjs --apply   [--icon <path>] [--name <label>]
 *   node scripts/patch-orca-ui.mjs --revert
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFileSync } from "child_process";
import os from "os";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const BACKUP_ROOT = path.join(REPO_ROOT, "backups");
const MARKER = "/*DB*/";

// Minimal original geometric SVG icon (rounded sky-blue badge with stylized spark/bean shape)
const DEFAULT_ORIGINAL_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
  `<rect width="32" height="32" rx="8" fill="#3B82F6"/>` +
  `<circle cx="16" cy="14" r="6.5" fill="#FFF"/>` +
  `<circle cx="13.8" cy="13.5" r="1.2" fill="#1E293B"/>` +
  `<circle cx="18.2" cy="13.5" r="1.2" fill="#1E293B"/>` +
  `<path d="M10.5 23.5c1.5-2.6 9.5-2.6 11 0" fill="none" stroke="#EF4444" stroke-width="3" stroke-linecap="round"/>` +
  `</svg>`;

function parseCliFlags(argv) {
  const opts = { cmd: "--status", iconPath: null, nameZh: "豆包", nameEn: "Doubao" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--status" || a === "--dry-run" || a === "--apply" || a === "--revert") {
      opts.cmd = a;
    } else if (a === "--icon" && argv[i + 1]) {
      opts.iconPath = path.resolve(argv[++i]);
    } else if (a.startsWith("--icon=")) {
      opts.iconPath = path.resolve(a.slice("--icon=".length));
    } else if (a === "--name" && argv[i + 1]) {
      const val = argv[++i];
      opts.nameZh = val;
      opts.nameEn = val;
    } else if (a.startsWith("--name=")) {
      const val = a.slice("--name=".length);
      opts.nameZh = val;
      opts.nameEn = val;
    }
  }
  return opts;
}

function resolveOrcaUnpackedOut() {
  if (process.env.ORCA_UNPACKED_OUT) return process.env.ORCA_UNPACKED_OUT;
  if (process.platform === "win32") {
    const root =
      process.env.ORCA_INSTALL_DIR ||
      path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs", "orca");
    return path.join(root, "resources", "app.asar.unpacked", "out");
  }
  if (process.platform === "darwin") {
    const app = process.env.ORCA_INSTALL_DIR || "/Applications/Orca.app";
    return path.join(app, "Contents", "Resources", "app.asar.unpacked", "out");
  }
  const root = process.env.ORCA_INSTALL_DIR || "/opt/Orca";
  return path.join(root, "resources", "app.asar.unpacked", "out");
}

const UNPACKED_OUT = resolveOrcaUnpackedOut();
const ASSETS_DIR = path.join(UNPACKED_OUT, "renderer", "assets");

function sha256(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

function utf8Len(str) {
  return Buffer.byteLength(str, "utf8");
}

function getOrcaVersion() {
  const pkgPath = path.join(UNPACKED_OUT, "package.json");
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`Orca package.json not found at ${pkgPath}. Set ORCA_INSTALL_DIR or ORCA_UNPACKED_OUT.`);
  }
  return JSON.parse(fs.readFileSync(pkgPath, "utf8")).version;
}

function buildIconDataUri(customIconPath) {
  if (!customIconPath) {
    return `data:image/svg+xml;base64,${Buffer.from(DEFAULT_ORIGINAL_SVG, "utf8").toString("base64")}`;
  }
  if (!fs.existsSync(customIconPath)) {
    throw new Error(`Custom icon file not found: ${customIconPath}`);
  }
  const ext = path.extname(customIconPath).toLowerCase();
  const raw = fs.readFileSync(customIconPath);
  if (ext === ".webp" && raw.length <= 1250) {
    return `data:image/webp;base64,${raw.toString("base64")}`;
  }
  if (ext === ".svg" && raw.length <= 1250) {
    return `data:image/svg+xml;base64,${raw.toString("base64")}`;
  }
  // Try converting/resizing via ffmpeg to a compact 40x40 WebP that fits inside Copilot's ~1900B function budget
  const tmpOut = path.join(os.tmpdir(), `orca-doubao-icon-${process.pid}-${Date.now()}.webp`);
  try {
    for (const [size, quality] of [
      [44, 80],
      [36, 72],
      [32, 60],
    ]) {
      execFileSync(
        "ffmpeg",
        ["-y", "-i", customIconPath, "-vf", `scale=${size}:${size}:flags=lanczos`, "-c:v", "libwebp", "-quality", String(quality), tmpOut],
        { stdio: "pipe" }
      );
      const buf = fs.readFileSync(tmpOut);
      if (buf.length <= 1200) {
        return `data:image/webp;base64,${buf.toString("base64")}`;
      }
    }
    throw new Error("Converted WebP still exceeds 1200B budget; supply a simpler image or smaller .webp.");
  } catch (err) {
    if (err.code === "ENOENT") {
      throw new Error(
        `Custom icon (${raw.length}B) exceeds 1250B inline budget and ffmpeg is not installed. ` +
          "Either install ffmpeg or pass a pre-compressed .webp/.svg <= 1250 bytes."
      );
    }
    throw err;
  } finally {
    try {
      fs.unlinkSync(tmpOut);
    } catch {}
  }
}

function findSingleAsset(regex, label, optional = false) {
  const matches = fs.readdirSync(ASSETS_DIR).filter((f) => regex.test(f));
  if (matches.length === 0) {
    if (optional) return null;
    throw new Error(`Could not locate ${label} in ${ASSETS_DIR}`);
  }
  if (matches.length > 1) {
    throw new Error(`Ambiguous ${label} matches (${matches.join(", ")}); aborting safely`);
  }
  return path.join(ASSETS_DIR, matches[0]);
}

function padJsToExactBytes(patched, origBytes, desc) {
  const curBytes = utf8Len(patched);
  const diff = origBytes - curBytes;
  if (diff < 0) {
    throw new Error(`[${desc}] patched size (${curBytes}B) exceeds original (${origBytes}B) by ${-diff}B`);
  }
  if (diff === 0) return patched;
  if (diff >= 6) {
    return patched + "/*" + " ".repeat(diff - 4) + "*/";
  }
  return patched + " ".repeat(diff);
}

function padJsonToExactBytes(patched, origBytes, desc) {
  const curBytes = utf8Len(patched);
  const diff = origBytes - curBytes;
  if (diff < 0) {
    throw new Error(`[${desc}] patched JSON size (${curBytes}B) exceeds original (${origBytes}B) by ${-diff}B`);
  }
  return patched + " ".repeat(diff);
}

function replaceExactOnce(text, regex, replacer, desc) {
  const flags = regex.flags.includes("g") ? regex.flags : regex.flags + "g";
  const globalRe = new RegExp(regex.source, flags);
  const all = [...text.matchAll(globalRe)];
  if (all.length !== 1) {
    throw new Error(`Expected exactly 1 match for [${desc}], found ${all.length}`);
  }
  return text.replace(regex, replacer);
}

function validateJsSyntax(code, virtualName) {
  const tmpFile = path.join(os.tmpdir(), `orca-patch-check-${process.pid}-${Date.now()}.mjs`);
  try {
    fs.writeFileSync(tmpFile, code, "utf8");
    execFileSync(process.execPath, ["--check", tmpFile], { stdio: "pipe" });
  } catch (err) {
    const stderr = err.stderr ? err.stderr.toString("utf8") : err.message;
    throw new Error(`Syntax validation failed for ${virtualName}: ${stderr}`);
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
  }
}

function replaceJsonValueInPlace(origText, keyName, oldVal, newVal) {
  const needle = `"${keyName}":"${oldVal}"`;
  const idx = origText.indexOf(needle);
  if (idx === -1) return { text: origText, changed: false };
  const second = origText.indexOf(needle, idx + needle.length);
  if (second !== -1) {
    throw new Error(`Ambiguous JSON key occurrence for ${needle}`);
  }
  const replacement = `"${keyName}":"${newVal}"`;
  return {
    text: origText.slice(0, idx) + replacement + origText.slice(idx + needle.length),
    changed: true,
  };
}

function buildPatchPlan(opts) {
  const iconDataUri = buildIconDataUri(opts.iconPath);
  const displayEn = opts.nameEn;
  const displayZh = opts.nameZh;
  const productZh = `${displayZh} CLI`;

  const catalogFile = findSingleAsset(/^agent-catalog-[^.]+\.js$/, "agent-catalog-*.js");
  const iconFile = findSingleAsset(/^AgentIcon-[^.]+\.js$/, "AgentIcon-*.js");
  const productNameFile = findSingleAsset(
    /^agent-cli-product-name-[^.]+\.js$/,
    "agent-cli-product-name-*.js",
    true
  );
  const appFile = findSingleAsset(/^App-[^.]+\.js$/, "App-*.js", true);
  const zhFile = findSingleAsset(/^zh-(?!Hant)[^.]+\.json$/, "zh-*.json", true);
  const zhHantFile = findSingleAsset(/^zh-Hant-[^.]+\.json$/, "zh-Hant-*.json", true);

  const plan = [];

  // 1. agent-catalog-*.js (required)
  {
    const orig = fs.readFileSync(catalogFile, "utf8");
    const origBytes = utf8Len(orig);
    const already = orig.includes(MARKER);
    const patched = already
      ? orig
      : padJsToExactBytes(
          replaceExactOnce(
            orig,
            /(\{id:`copilot`,label:\w+\(`auto\.lib\.agent\.catalog\.706b0fe68b`,)`GitHub Copilot`(\),cmd:`copilot`)/,
            `$1${MARKER}\`${displayEn}\`$2`,
            "agent-catalog copilot label"
          ),
          origBytes,
          "agent-catalog"
        );
    plan.push({ file: catalogFile, kind: "js", required: true, already, orig, origBytes, patched });
  }

  // 2. AgentIcon-*.js (required)
  {
    const orig = fs.readFileSync(iconFile, "utf8");
    const origBytes = utf8Len(orig);
    const already = orig.includes(MARKER);
    let patched = orig;
    if (!already) {
      const svgIdx = orig.indexOf("M7.998 15.035c-4.562");
      if (svgIdx === -1) {
        throw new Error("Could not find Copilot SVG path in AgentIcon-*.js");
      }
      const fnStart = orig.lastIndexOf("function ", svgIdx);
      if (fnStart === -1 || svgIdx - fnStart > 300) {
        throw new Error("Could not find enclosing function for Copilot SVG in AgentIcon-*.js");
      }
      const braceOpen = orig.indexOf("{", fnStart);
      let depth = 0;
      let fnEnd = -1;
      for (let i = braceOpen; i < orig.length; i++) {
        if (orig[i] === "{") depth++;
        else if (orig[i] === "}") {
          depth--;
          if (depth === 0) {
            fnEnd = i + 1;
            break;
          }
        }
      }
      if (fnEnd === -1) throw new Error("Unbalanced braces in Copilot icon function");

      const origFn = orig.slice(fnStart, fnEnd);
      const headerMatch = origFn.match(
        /^function (\w+)\((\w+)\)\{let (\w+)=(\w+)\.c\(\d+\),\{size:(\w+),className:(\w+)\}=\2/
      );
      const jsxMatch = origFn.match(/(\w+)\.jsx\(`path`/);
      if (!headerMatch || !jsxMatch) {
        throw new Error("Unexpected Copilot icon function signature in AgentIcon-*.js");
      }
      const [, fnName, argVar, cacheVar, compilerVar, szVar, clsVar] = headerMatch;
      const jsxVar = jsxMatch[1];

      const newFnCore = `function ${fnName}(${argVar}){${MARKER}let ${cacheVar}=${compilerVar}.c(3),{size:${szVar},className:${clsVar}}=${argVar},a=${szVar}===void 0?14:${szVar},o;return ${cacheVar}[0]!==a||${cacheVar}[1]!==${clsVar}?(o=${jsxVar}.jsx(\`img\`,{src:\`${iconDataUri}\`,width:a,height:a,className:${clsVar},alt:\`\`,\"aria-hidden\":!0,style:{borderRadius:3,objectFit:\`cover\`}}),${cacheVar}[0]=a,${cacheVar}[1]=${clsVar},${cacheVar}[2]=o):o=${cacheVar}[2],o}`;

      const fnDiff = utf8Len(origFn) - utf8Len(newFnCore);
      if (fnDiff < 0) {
        throw new Error(
          `Replacement icon function (${utf8Len(newFnCore)}B) exceeds Copilot SVG function (${utf8Len(origFn)}B)`
        );
      }
      const paddedFn =
        fnDiff >= 4
          ? newFnCore.slice(0, -1) + "/*" + " ".repeat(fnDiff - 4) + "*/}"
          : newFnCore.slice(0, -1) + " ".repeat(fnDiff) + "}";

      patched = orig.slice(0, fnStart) + paddedFn + orig.slice(fnEnd);
      if (utf8Len(patched) !== origBytes) {
        throw new Error(`AgentIcon exact-byte parity mismatch: ${utf8Len(patched)} vs ${origBytes}`);
      }
    }
    plan.push({ file: iconFile, kind: "js", required: true, already, orig, origBytes, patched });
  }

  // 3. agent-cli-product-name-*.js (optional)
  if (productNameFile) {
    const orig = fs.readFileSync(productNameFile, "utf8");
    const origBytes = utf8Len(orig);
    const already = orig.includes(MARKER);
    if (already || /copilot:`GitHub Copilot CLI`/.test(orig)) {
      const patched = already
        ? orig
        : padJsToExactBytes(
            replaceExactOnce(
              orig,
              /copilot:`GitHub Copilot CLI`/,
              `copilot:${MARKER}\`${productZh}\``,
              "agent-cli-product-name copilot"
            ),
            origBytes,
            "agent-cli-product-name"
          );
      plan.push({ file: productNameFile, kind: "js", required: false, already, orig, origBytes, patched });
    }
  }

  // 4. App-*.js (optional)
  if (appFile) {
    const orig = fs.readFileSync(appFile, "utf8");
    const origBytes = utf8Len(orig);
    const already = orig.includes(MARKER);
    if (already || /\{id:`copilot`,displayName:`GitHub Copilot`/.test(orig)) {
      const patched = already
        ? orig
        : padJsToExactBytes(
            replaceExactOnce(
              orig,
              /\{id:`copilot`,displayName:`GitHub Copilot`/,
              `{id:\`copilot\`,displayName:${MARKER}\`${displayZh}\``,
              "App copilot displayName"
            ),
            origBytes,
            "App"
          );
      plan.push({ file: appFile, kind: "js", required: false, already, orig, origBytes, patched });
    }
  }

  // 5. zh-*.json & zh-Hant-*.json (optional)
  for (const lf of [zhFile, zhHantFile].filter(Boolean)) {
    const orig = fs.readFileSync(lf, "utf8");
    const origBytes = utf8Len(orig);
    const already = orig.includes(`"706b0fe68b":"${displayZh}"`);
    let patched = orig;
    if (!already) {
      let cur = orig;
      let anyChanged = false;
      for (const [k, oldV, newV] of [
        ["706b0fe68b", "GitHub Copilot", displayZh],
        ["copilotProduct", "GitHub Copilot CLI", productZh],
        ["copilotShortProduct", "Copilot CLI", productZh],
      ]) {
        const res = replaceJsonValueInPlace(cur, k, oldV, newV);
        cur = res.text;
        anyChanged = anyChanged || res.changed;
      }
      if (anyChanged) {
        patched = padJsonToExactBytes(cur, origBytes, path.basename(lf));
      }
    }
    if (already || patched !== orig) {
      plan.push({ file: lf, kind: "json", required: false, already, orig, origBytes, patched });
    }
  }

  return plan;
}

function getBackupDir(version) {
  return path.join(BACKUP_ROOT, version);
}

function cmdStatus(opts) {
  const version = getOrcaVersion();
  const plan = buildPatchPlan(opts);
  const backupDir = getBackupDir(version);
  const manifestPath = path.join(backupDir, "manifest.json");
  console.log(`Orca version: ${version}`);
  console.log(`Unpacked out: ${UNPACKED_OUT}`);
  console.log(`Backup exists: ${fs.existsSync(manifestPath)} (${backupDir})`);
  for (const item of plan) {
    console.log(
      `  - ${path.basename(item.file)}: ${item.already ? "PATCHED" : "ORIGINAL"} (${item.origBytes}B, sha256=${sha256(item.orig).slice(0, 12)})`
    );
  }
}

function cmdDryRun(opts) {
  const version = getOrcaVersion();
  const plan = buildPatchPlan(opts);
  console.log(`[dry-run] Orca version: ${version}`);
  for (const item of plan) {
    if (item.already) {
      console.log(`  [skip] ${path.basename(item.file)} already patched (${item.origBytes}B)`);
      continue;
    }
    const patchedBytes = utf8Len(item.patched);
    if (patchedBytes !== item.origBytes) {
      throw new Error(`Exact byte-length check failed for ${path.basename(item.file)}: ${patchedBytes} !== ${item.origBytes}`);
    }
    if (item.kind === "js") {
      validateJsSyntax(item.patched, path.basename(item.file));
    } else if (item.kind === "json") {
      JSON.parse(item.patched);
    }
    console.log(
      `  [ok] ${path.basename(item.file)} (exact ${patchedBytes}B === ${item.origBytes}B, syntax valid)`
    );
  }
  console.log("[dry-run] All targets matched with EXACT byte-length parity and valid syntax.");
}

function cmdApply(opts) {
  const version = getOrcaVersion();
  const plan = buildPatchPlan(opts);
  const toApply = plan.filter((p) => !p.already);
  if (toApply.length === 0) {
    console.log(`Orca ${version} UI is already patched. Run --revert first if changing icon/name.`);
    return;
  }

  for (const item of toApply) {
    const patchedBytes = utf8Len(item.patched);
    if (patchedBytes !== item.origBytes) {
      throw new Error(`Exact byte-length check failed for ${path.basename(item.file)}: ${patchedBytes} !== ${item.origBytes}`);
    }
    if (item.kind === "js") {
      validateJsSyntax(item.patched, path.basename(item.file));
    } else if (item.kind === "json") {
      JSON.parse(item.patched);
    }
  }

  const backupDir = getBackupDir(version);
  fs.mkdirSync(backupDir, { recursive: true });
  const manifestPath = path.join(backupDir, "manifest.json");
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : { version, createdAt: new Date().toISOString(), files: {} };

  for (const item of toApply) {
    const base = path.basename(item.file);
    if (!manifest.files[base]) {
      const backupFile = path.join(backupDir, base + ".orig");
      fs.writeFileSync(backupFile, item.orig, "utf8");
      manifest.files[base] = {
        targetPath: item.file,
        backupFile,
        origSha256: sha256(item.orig),
        origBytes: item.origBytes,
      };
    }
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  const written = [];
  try {
    for (const item of toApply) {
      const base = path.basename(item.file);
      const tmp = `${item.file}.doubao-patch.tmp`;
      fs.writeFileSync(tmp, item.patched, "utf8");
      fs.renameSync(tmp, item.file);
      manifest.files[base].patchedSha256 = sha256(item.patched);
      written.push(base);
      console.log(`  [patched] ${base} (exact ${item.origBytes}B)`);
    }
    manifest.updatedAt = new Date().toISOString();
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    console.log(`Applied exact-byte-length UI patch for Orca ${version} (${written.length} files).`);
  } catch (err) {
    console.error("Patch write failed, rolling back:", err.message);
    for (const base of written) {
      const entry = manifest.files[base];
      if (entry && fs.existsSync(entry.backupFile)) {
        fs.copyFileSync(entry.backupFile, entry.targetPath);
      }
    }
    throw err;
  }
}

function cmdRevert() {
  const version = getOrcaVersion();
  const backupDir = getBackupDir(version);
  const manifestPath = path.join(backupDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`No backup manifest found for Orca ${version} at ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const [base, entry] of Object.entries(manifest.files)) {
    if (!fs.existsSync(entry.backupFile)) {
      throw new Error(`Missing backup file ${entry.backupFile}`);
    }
    const orig = fs.readFileSync(entry.backupFile, "utf8");
    const actualHash = sha256(orig);
    if (actualHash !== entry.origSha256) {
      throw new Error(`Backup hash mismatch for ${base}; refusing to overwrite`);
    }
    fs.writeFileSync(entry.targetPath, orig, "utf8");
    console.log(`  [reverted] ${base} (sha256 verified)`);
  }
  console.log(`Successfully reverted Orca ${version} UI to original files.`);
}

const opts = parseCliFlags(process.argv.slice(2));
if (opts.cmd === "--status") cmdStatus(opts);
else if (opts.cmd === "--dry-run") cmdDryRun(opts);
else if (opts.cmd === "--apply") cmdApply(opts);
else if (opts.cmd === "--revert") cmdRevert();
else {
  console.error("Usage: node scripts/patch-orca-ui.mjs [--status | --dry-run | --apply | --revert] [--icon <path>] [--name <label>]");
  process.exit(1);
}
