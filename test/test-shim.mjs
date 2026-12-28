import { spawn, execFileSync } from "child_process";
import assert from "assert/strict";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const shimMod = require(path.join(REPO_ROOT, "src", "doubao-orca-shim.cjs"));

const SHIM_BIN =
  process.platform === "win32"
    ? path.join(REPO_ROOT, "bin", "doubao-orca-shim.cmd")
    : path.join(REPO_ROOT, "bin", "doubao-orca-shim");

const MODE_AGENT = shimMod.MODE_AGENT;
const MODE_PLAN = shimMod.MODE_PLAN;

function runUnitTests() {
  console.log("=== Offline Unit Tests ===");

  // 1. CLI flag translation
  assert.deepEqual(
    shimMod.translateCliArgs([
      "--model",
      "seed-2-2-preview",
      "--reasoning-effort",
      "high",
      "--yolo",
      "--silent",
      "--stream",
      "off",
    ]).out,
    ["--model", "seed-2-2-preview", "--effort", "high", "--permission-mode", "always_allow"]
  );
  assert.deepEqual(
    shimMod.translateCliArgs([
      "--prompt",
      "gen commit",
      "--no-custom-instructions",
      "--add-dir",
      "/tmp/extra",
    ]).out,
    ["-p", "gen commit"]
  );
  assert.deepEqual(
    shimMod.translateCliArgs(["--continue", "--session-id", "abc"]).out,
    ["-c", "--resume", "abc"]
  );

  // 2. ACP flag translation
  assert.deepEqual(
    shimMod.translateAcpArgs([
      "--acp",
      "--add-dir",
      "/tmp/extra",
      "--no-auto-update",
      "--reasoning-effort",
      "medium",
      "--model",
      "seed-2-2-preview",
    ]),
    ["--acp", "--effort", "medium", "--model", "seed-2-2-preview"]
  );

  // 3. ConfigOptions mapping (Doubao _permissions -> Orca allow_all + mode)
  const session = { isPlan: false, permOrca: "off", lastRawConfigOptions: [] };
  const mapped = shimMod.buildOrcaConfigOptions(session, [
    {
      type: "select",
      id: "_permissions",
      name: "Permissions",
      currentValue: "ask_risky",
      options: [
        { value: "ask_always", name: "Always ask" },
        { value: "ask_risky", name: "Ask when risky" },
        { value: "always_allow", name: "Allow all" },
      ],
    },
    {
      type: "select",
      id: "model",
      name: "Model",
      category: "model",
      currentValue: "seed-2-2-preview",
      options: [{ value: "seed-2-2-preview", name: "Doubao 2.2 Turbo" }],
    },
  ]);
  assert.equal(mapped.find((o) => o.id === "allow_all")?.currentValue, "auto");
  assert.equal(mapped.find((o) => o.id === "allow_all")?.category, "permissions");
  assert.equal(mapped.find((o) => o.id === "mode")?.currentValue, MODE_AGENT);
  assert.equal(mapped.find((o) => o.id === "model")?.currentValue, "seed-2-2-preview");
  assert.equal(mapped.find((o) => o.id === "_permissions"), undefined);

  // Plan mode should preserve remembered permOrca even if Doubao locks _permissions to ask_always
  session.isPlan = true;
  const inPlan = shimMod.buildOrcaConfigOptions(session, [
    {
      type: "select",
      id: "_permissions",
      name: "Permissions",
      currentValue: "ask_always",
      options: [{ value: "ask_always", name: "Always ask" }],
    },
  ]);
  assert.equal(inPlan.find((o) => o.id === "allow_all")?.currentValue, "auto");
  assert.equal(inPlan.find((o) => o.id === "mode")?.currentValue, MODE_PLAN);

  // 4. Empty tool location sanitizer
  assert.deepEqual(
    shimMod.sanitizeToolUpdate({ toolCallId: "1", locations: [{ path: "" }, { path: "  " }, { path: "a.txt" }] })
      .locations,
    [{ path: "a.txt" }]
  );

  // 5. Log redaction
  const redacted = shimMod.redactForLog({ apiKey: "sk-12345", authToken: "secret-abc", ok: "yes" });
  assert.match(redacted, /\[REDACTED\]/);
  assert.doesNotMatch(redacted, /sk-12345|secret-abc/);

  console.log("All offline unit tests PASSED!");
}

async function runLiveTests() {
  console.log("\n=== Live Test 1: --version (Orca copilot minimumVersions >= 1.0.119) ===");
  const verOut =
    process.platform === "win32"
      ? execFileSync("cmd.exe", ["/c", SHIM_BIN, "--version"], { encoding: "utf8" }).trim()
      : execFileSync(SHIM_BIN, ["--version"], { encoding: "utf8" }).trim();
  console.log("Version output:", verOut);
  assert.match(verOut, /\b\d+\.\d+\.\d+\b/, "Expected semver output from doubao --version");

  console.log("\n=== Live Test 2: Full Orca Copilot ACP lifecycle ===");
  const child =
    process.platform === "win32"
      ? spawn("cmd.exe", ["/c", SHIM_BIN, "--acp", "--add-dir", process.cwd()], {
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawn(SHIM_BIN, ["--acp", "--add-dir", process.cwd()], {
          stdio: ["pipe", "pipe", "pipe"],
        });

  let buf = "";
  const pending = new Map();
  const notifications = [];
  let nextId = 1;

  function rpc(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 25000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(`RPC error (${method}): ${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  child.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const fn = pending.get(msg.id);
        pending.delete(msg.id);
        fn(msg);
      } else if (msg.method) {
        notifications.push(msg);
      }
    }
  });
  child.stderr.on("data", (d) => process.stderr.write("[shim stderr] " + d.toString("utf8")));

  try {
    const initRes = await rpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
      clientInfo: { name: "orca", version: "1.4.326" },
    });
    console.log("initialize OK:", initRes.agentInfo, "protocolVersion:", initRes.protocolVersion);
    assert.equal(initRes.protocolVersion, 1);

    const newRes = await rpc("session/new", { cwd: process.cwd(), mcpServers: [] });
    const sid = newRes.sessionId;
    assert.ok(sid, "Expected sessionId");

    const permOpt = newRes.configOptions.find((o) => o.category === "permissions" && o.id === "allow_all");
    const modeOpt = newRes.configOptions.find((o) => o.category === "mode" && o.id === "mode");
    const modelOpt = newRes.configOptions.find((o) => o.category === "model");
    const effortOpt = newRes.configOptions.find((o) => o.category === "thought_level");

    assert.ok(permOpt, "Missing Copilot permissions configOption");
    assert.deepEqual(permOpt.options.map((o) => o.value), ["off", "auto", "on"]);
    assert.ok(modeOpt, "Missing Copilot mode configOption");
    assert.deepEqual(modeOpt.options.map((o) => o.value), [MODE_AGENT, MODE_PLAN]);
    assert.ok(modelOpt && modelOpt.options.length > 0, "Expected at least 1 model");
    assert.ok(effortOpt && effortOpt.options.length > 0, "Expected effort levels");

    console.log(`session/new OK: ${modelOpt.options.length} models, ${effortOpt.options.length} efforts`);

    for (const target of ["auto", "on", "off"]) {
      const res = await rpc("session/set_config_option", {
        sessionId: sid,
        configId: "allow_all",
        value: target,
      });
      assert.equal(res.configOptions.find((o) => o.id === "allow_all")?.currentValue, target);
      console.log(`Permission -> ${target}: CONFIRMED`);
    }

    const planRes = await rpc("session/set_config_option", {
      sessionId: sid,
      configId: "mode",
      value: MODE_PLAN,
    });
    assert.equal(planRes.configOptions.find((o) => o.id === "mode")?.currentValue, MODE_PLAN);

    const permInPlan = await rpc("session/set_config_option", {
      sessionId: sid,
      configId: "allow_all",
      value: "auto",
    });
    assert.equal(permInPlan.find ? null : permInPlan.configOptions.find((o) => o.id === "allow_all")?.currentValue, "auto");

    const agentRes = await rpc("session/set_config_option", {
      sessionId: sid,
      configId: "mode",
      value: MODE_AGENT,
    });
    assert.equal(agentRes.configOptions.find((o) => o.id === "mode")?.currentValue, MODE_AGENT);
    assert.equal(agentRes.configOptions.find((o) => o.id === "allow_all")?.currentValue, "auto");
    console.log("Plan mode + permission restore: CONFIRMED");

    console.log(`\nALL LIVE TESTS PASSED! Notifications received: ${notifications.length}`);
  } finally {
    child.kill();
  }
}

runUnitTests();
if (process.argv.includes("--live")) {
  await runLiveTests();
}
