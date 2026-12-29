import { spawn, execFileSync } from "child_process";
import assert from "assert/strict";
import net from "net";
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

  // 5. Log redaction (including MCP env {name, value} pairs)
  const redacted = shimMod.redactForLog({
    apiKey: "sk-12345",
    authToken: "secret-abc",
    env: [{ name: "ORCA_BRIDGE_TOKEN", value: "cap-xyz-999" }],
    ok: "yes",
  });
  assert.match(redacted, /\[REDACTED\]/);
  assert.doesNotMatch(redacted, /sk-12345|secret-abc|cap-xyz-999/);

  // 6. Orca CLI MCP bridge helpers
  assert.equal(shimMod.shouldEnableOrcaCliBridge({}), false);
  assert.equal(
    shimMod.shouldEnableOrcaCliBridge({ ORCA_AGENT_SESSION_TOOL_TOKEN: "tok" }),
    true
  );
  assert.equal(
    shimMod.shouldEnableOrcaCliBridge({
      ORCA_AGENT_SESSION_TOOL_TOKEN: "tok",
      DOUBAO_ORCA_DISABLE_MCP_BRIDGE: "1",
    }),
    false
  );
  assert.equal(
    shimMod.shouldEnableOrcaCliBridge({ DOUBAO_ORCA_ENABLE_MCP_BRIDGE: "1" }),
    true
  );

  assert.deepEqual(
    shimMod.normalizeOrcaCliArgs(["orca", "orchestration", "reply", "--id", "msg_1"]),
    { ok: true, args: ["orchestration", "reply", "--id", "msg_1"] }
  );
  assert.equal(shimMod.normalizeOrcaCliArgs([]).ok, false);
  assert.equal(shimMod.normalizeOrcaCliArgs([123]).ok, false);

  assert.equal(
    shimMod.promptNeedsOrcaCliNote([{ type: "text", text: "Fix the bug in app.js" }]),
    false
  );
  assert.equal(
    shimMod.promptNeedsOrcaCliNote([
      { type: "text", text: "[Reply: orca orchestration reply --id msg_1 --body '...']" },
    ]),
    true
  );

  const mergedServers = shimMod.injectOrcaMcpServer(
    [{ name: "orca_session_cli", command: "/bin/existing", args: [], env: [] }],
    {
      name: "orca_session_cli",
      command: process.execPath,
      args: ["/path/to/bridge.cjs"],
      env: [{ name: "ORCA_BRIDGE_TOKEN", value: "cap" }],
    }
  );
  assert.equal(mergedServers.length, 2);
  assert.equal(mergedServers[0].name, "orca_session_cli");
  assert.equal(mergedServers[1].name, "orca_session_cli_2");

  console.log("All offline unit tests PASSED!");
}

async function runBrokerIsolationTests() {
  console.log("\n=== Offline Broker + Stdio MCP Bridge Isolation Tests ===");
  const bridgePath = path.join(REPO_ROOT, "src", "orca-mcp-bridge.cjs");

  const brokerA = await shimMod.startOrcaCliBroker({
    env: { ...process.env, ORCA_AGENT_SESSION_TOOL_TOKEN: "secret-orca-tok-A" },
    bridgePath,
    executeCommand: ({ args, env, cwd }) => ({
      ok: true,
      exitCode: 0,
      stdout: JSON.stringify({
        owner: "A",
        seenOrcaToken: env.ORCA_AGENT_SESSION_TOOL_TOKEN,
        args,
        cwd,
      }),
      stderr: "",
    }),
  });

  const brokerB = await shimMod.startOrcaCliBroker({
    env: { ...process.env, ORCA_AGENT_SESSION_TOOL_TOKEN: "secret-orca-tok-B" },
    bridgePath,
    executeCommand: ({ args, env, cwd }) => ({
      ok: true,
      exitCode: 0,
      stdout: JSON.stringify({
        owner: "B",
        seenOrcaToken: env.ORCA_AGENT_SESSION_TOOL_TOKEN,
        args,
        cwd,
      }),
      stderr: "",
    }),
  });

  // Verify Orca's tool token is NEVER placed in mcpServers[].env
  const entryA = brokerA.buildMcpServerEntry();
  const entryB = brokerB.buildMcpServerEntry();
  assert.doesNotMatch(JSON.stringify(entryA), /secret-orca-tok-A/);
  assert.doesNotMatch(JSON.stringify(entryB), /secret-orca-tok-B/);

  function spawnMcpBridge(entry) {
    const childEnv = { ...process.env };
    delete childEnv.ORCA_AGENT_SESSION_TOOL_TOKEN;
    for (const kv of entry.env) childEnv[kv.name] = kv.value;
    const proc = spawn(entry.command, entry.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: childEnv,
      windowsHide: true,
    });
    let buf = "";
    let nextId = 1;
    const pending = new Map();
    proc.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          const fn = pending.get(msg.id);
          pending.delete(msg.id);
          fn(msg);
        }
      }
    });
    const call = (method, params) => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 10000);
        pending.set(id, (msg) => {
          clearTimeout(t);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        });
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    };
    return { proc, call, kill: () => { try { proc.kill(); } catch {} } };
  }

  const bridgeA = spawnMcpBridge(entryA);
  const bridgeB = spawnMcpBridge(entryB);

  try {
    const [initA, initB] = await Promise.all([
      bridgeA.call("initialize", { protocolVersion: "2024-11-05" }),
      bridgeB.call("initialize", { protocolVersion: "2024-11-05" }),
    ]);
    assert.equal(initA.serverInfo.name, "orca-mcp-bridge");
    assert.equal(initB.serverInfo.name, "orca-mcp-bridge");

    const listA = await bridgeA.call("tools/list", {});
    assert.equal(listA.tools.length, 1);
    assert.equal(listA.tools[0].name, "orca_cli");

    // Concurrent calls through both bridges must hit their own brokers
    const [callA, callB] = await Promise.all([
      bridgeA.call("tools/call", {
        name: "orca_cli",
        arguments: { args: ["orchestration", "reply", "--id", "msg_A", "--body", "hi A"] },
      }),
      bridgeB.call("tools/call", {
        name: "orca_cli",
        arguments: { args: ["orca", "orchestration", "reply", "--id", "msg_B", "--body", "hi B"] },
      }),
    ]);

    assert.equal(callA.isError, false);
    assert.equal(callB.isError, false);
    const parsedA = JSON.parse(callA.content[0].text);
    const parsedB = JSON.parse(callB.content[0].text);
    assert.equal(parsedA.owner, "A");
    assert.equal(parsedA.seenOrcaToken, "secret-orca-tok-A");
    assert.deepEqual(parsedA.args, ["orchestration", "reply", "--id", "msg_A", "--body", "hi A"]);
    assert.equal(parsedB.owner, "B");
    assert.equal(parsedB.seenOrcaToken, "secret-orca-tok-B");
    assert.deepEqual(parsedB.args, ["orchestration", "reply", "--id", "msg_B", "--body", "hi B"]);

    // Reject forged/wrong capability token directly against broker A
    const badResp = await new Promise((resolve, reject) => {
      const sock = net.createConnection(brokerA.endpoint);
      let data = "";
      sock.on("connect", () => {
        sock.write(JSON.stringify({ token: "wrong-token", args: ["status"] }) + "\n");
      });
      sock.on("data", (c) => {
        data += c.toString("utf8");
        const nl = data.indexOf("\n");
        if (nl !== -1) {
          sock.end();
          resolve(JSON.parse(data.slice(0, nl)));
        }
      });
      sock.on("error", reject);
    });
    assert.equal(badResp.ok, false);
    assert.equal(badResp.error, "unauthorized");

    // Closing broker A must invalidate bridge A while keeping bridge B alive
    await brokerA.close();
    const afterCloseA = await bridgeA.call("tools/call", {
      name: "orca_cli",
      arguments: { args: ["status"] },
    });
    assert.equal(afterCloseA.isError, true);

    const stillAliveB = await bridgeB.call("tools/call", {
      name: "orca_cli",
      arguments: { args: ["status"] },
    });
    assert.equal(stillAliveB.isError, false);
    assert.equal(JSON.parse(stillAliveB.content[0].text).owner, "B");

    console.log("All offline broker + MCP isolation tests PASSED!");
  } finally {
    bridgeA.kill();
    bridgeB.kill();
    await brokerA.close();
    await brokerB.close();
  }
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
await runBrokerIsolationTests();
if (process.argv.includes("--live")) {
  await runLiveTests();
}
