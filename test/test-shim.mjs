import { spawn, execFileSync } from "child_process";
import assert from "assert/strict";
import fs from "fs";
import http from "http";
import net from "net";
import os from "os";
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

  // 7. Multi-client flags, detection, initialize v2->v1 normalization & instructions file
  const parsedFlags = shimMod.parseProxyFlags(
    ["--client=t3", "--instructions-file", "RULES.md", "--model", "seed-2-2-preview", "--acp"],
    {}
  );
  assert.equal(parsedFlags.explicitClient, "t3");
  assert.deepEqual(parsedFlags.instructionFiles, ["RULES.md"]);
  assert.deepEqual(parsedFlags.remainingArgs, ["--model", "seed-2-2-preview", "--acp"]);
  assert.deepEqual(
    shimMod.translateAcpArgs(["--client=t3", "--instructions-file=RULES.md", "--model", "m1"]),
    ["--acp", "--model", "m1"]
  );

  assert.equal(shimMod.detectClientModeFromEnv({}), "auto");
  assert.equal(shimMod.detectClientModeFromEnv({ ORCA_AGENT_SESSION_ID: "s1" }), "orca");
  assert.equal(shimMod.detectClientModeFromEnv({ T3CODE_THREAD_ID: "t1" }), "t3");
  assert.equal(shimMod.detectClientModeFromEnv({ T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:9/mcp" }), "t3");

  assert.equal(shimMod.detectClientModeFromInitParams({ clientInfo: { name: "orca" } }), "orca");
  assert.equal(shimMod.detectClientModeFromInitParams({ clientInfo: { name: "t3-code" } }), "t3");
  assert.equal(shimMod.detectClientModeFromInitParams({ info: { name: "t3_code" } }), "t3");
  assert.equal(shimMod.detectClientModeFromInitParams({ clientInfo: { name: "zed" } }), "generic");

  const normInit = shimMod.normalizeInitializeParams({
    protocolVersion: 2,
    info: { name: "t3-code", version: "0.1.18" },
    capabilities: { fs: { readTextFile: true } },
  });
  assert.equal(normInit.protocolVersion, 1);
  assert.equal(normInit.clientInfo.name, "t3-code");
  assert.equal(normInit.clientInfo.version, "0.1.18");
  assert.deepEqual(normInit.clientCapabilities, { fs: { readTextFile: true } });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-bridge-test-"));
  try {
    const instrFile = path.join(tmpDir, "custom.md");
    fs.writeFileSync(instrFile, "---\ntitle: test\n---\nFollow strict rules.\n", "utf8");
    const orcaDir = path.join(tmpDir, "orca-copilot");
    fs.mkdirSync(path.join(orcaDir, ".github", "instructions"), { recursive: true });
    fs.writeFileSync(
      path.join(orcaDir, ".github", "instructions", "orca.instructions.md"),
      "Orca only instructions.",
      "utf8"
    );
    const t3Instr = shimMod.readStandingInstructions("t3", [instrFile], {
      COPILOT_CUSTOM_INSTRUCTIONS_DIRS: orcaDir,
    });
    assert.equal(t3Instr, "Follow strict rules.");
    const orcaInstr = shimMod.readStandingInstructions("orca", [instrFile], {
      COPILOT_CUSTOM_INSTRUCTIONS_DIRS: orcaDir,
    });
    assert.match(orcaInstr, /Orca only instructions\./);
    assert.match(orcaInstr, /Follow strict rules\./);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 8. SSE parsing, MCP routing headers, and Orca 1.4.328+ Custom ACP helpers
  const sseItems = shimMod.parseSsePayloads(
    'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\ndata: [DONE]\n\n'
  );
  assert.equal(sseItems.length, 1);
  assert.equal(sseItems[0].result.ok, true);
  assert.deepEqual(
    shimMod.buildMcpRoutingHeaders({ method: "tools/call", params: { name: "delegate_task" } }),
    { "mcp-method": "tools/call", "mcp-name": "delegate_task" }
  );

  assert.equal(shimMod.parseProxyFlags(["--client=orca-custom"], {}).explicitClient, "orca-custom");
  assert.equal(shimMod.parseProxyFlags(["--client=custom-acp"], {}).explicitClient, "orca-custom");
  assert.equal(shimMod.isOrcaClientMode("orca"), true);
  assert.equal(shimMod.isOrcaClientMode("orca-custom"), true);
  assert.equal(shimMod.isOrcaClientMode("t3"), false);

  const tagged = shimMod.tagDoubaoPermissionsAsMode([
    {
      type: "select",
      id: "_permissions",
      name: "Permissions",
      currentValue: "ask_always",
      options: [{ value: "ask_always", name: "Always ask" }],
    },
    { type: "select", id: "model", name: "Model", category: "model", currentValue: "m1", options: [] },
  ]);
  assert.equal(tagged.find((o) => o.id === "_permissions")?.category, "mode");
  assert.equal(tagged.find((o) => o.id === "model")?.category, "model");

  // 9. Doubao CLI entry & command resolution (bun / pnpm / npm / PATH .exe & .cmd)
  {
    const bunWinEntry =
      "C:\\Users\\alice\\.bun\\install\\global\\node_modules\\@bytedance\\doubao-cli\\scripts\\run.cjs";
    assert.equal(
      shimMod.resolveDoubaoEntry({
        platform: "win32",
        homeDir: "C:\\Users\\alice",
        env: { USERPROFILE: "C:\\Users\\alice", APPDATA: "C:\\Users\\alice\\AppData\\Roaming" },
        execPath: "C:\\Users\\alice\\.bun\\bin\\bun.exe",
        existsSync: (p) => p === bunWinEntry,
      }),
      bunWinEntry
    );

    const customBunEntry =
      "D:\\tools\\bun\\install\\global\\node_modules\\@bytedance\\doubao-cli\\scripts\\run.cjs";
    assert.equal(
      shimMod.resolveDoubaoEntry({
        platform: "win32",
        homeDir: "C:\\Users\\alice",
        env: { USERPROFILE: "C:\\Users\\alice", BUN_INSTALL: "D:\\tools\\bun" },
        execPath: "",
        existsSync: (p) => p === customBunEntry,
      }),
      customBunEntry
    );

    const bunPosixEntry =
      "/home/alice/.bun/install/global/node_modules/@bytedance/doubao-cli/scripts/run.cjs";
    assert.equal(
      shimMod.resolveDoubaoEntry({
        platform: "linux",
        homeDir: "/home/alice",
        env: { HOME: "/home/alice" },
        execPath: "/usr/bin/node",
        existsSync: (p) => p === bunPosixEntry,
      }),
      bunPosixEntry
    );

    const pnpmWinEntry =
      "C:\\Users\\alice\\AppData\\Local\\pnpm\\global\\5\\node_modules\\@bytedance\\doubao-cli\\scripts\\run.cjs";
    assert.equal(
      shimMod.resolveDoubaoEntry({
        platform: "win32",
        homeDir: "C:\\Users\\alice",
        env: { USERPROFILE: "C:\\Users\\alice", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        execPath: "",
        existsSync: (p) => p === pnpmWinEntry,
      }),
      pnpmWinEntry
    );

    // Command fallback on Windows: bun-installed doubao.exe should run directly without shell
    const bunWinExe = "C:\\Users\\alice\\.bun\\bin\\doubao.exe";
    assert.deepEqual(
      shimMod.resolveDoubaoCommand({
        platform: "win32",
        homeDir: "C:\\Users\\alice",
        env: {
          USERPROFILE: "C:\\Users\\alice",
          PATH: "C:\\Windows\\System32;C:\\Users\\alice\\.bun\\bin",
        },
        existsSync: (p) => p === bunWinExe,
      }),
      { command: bunWinExe, shell: false }
    );

    // Command fallback on Windows: npm doubao.cmd should keep shell: true
    const npmWinCmd = "C:\\Users\\alice\\AppData\\Roaming\\npm\\doubao.cmd";
    assert.deepEqual(
      shimMod.resolveDoubaoCommand({
        platform: "win32",
        homeDir: "C:\\Users\\alice",
        env: {
          USERPROFILE: "C:\\Users\\alice",
          APPDATA: "C:\\Users\\alice\\AppData\\Roaming",
          PATH: "C:\\Windows\\System32",
        },
        existsSync: (p) => p === npmWinCmd,
      }),
      { command: npmWinCmd, shell: true }
    );

    // Command fallback on Windows when nothing exists: should fall back to generic "doubao" (not hardcoded doubao.cmd)
    assert.deepEqual(
      shimMod.resolveDoubaoCommand({
        platform: "win32",
        homeDir: "C:\\Users\\alice",
        env: { USERPROFILE: "C:\\Users\\alice", PATH: "C:\\Windows\\System32" },
        existsSync: () => false,
      }),
      { command: "doubao", shell: true }
    );
  }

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

async function runHttpMcpBrokerTests() {
  console.log("\n=== Offline T3 Code / Generic HTTP-to-Stdio MCP Broker Tests ===");
  const httpBridgePath = path.join(REPO_ROOT, "src", "http-mcp-bridge.cjs");

  function startMockHttpMcpServer({ name, expectedAuth, expectedExposure, useSse }) {
    const received = [];
    let deletedSessions = 0;
    const srv = http.createServer((req, res) => {
      if (req.method === "DELETE") {
        if (req.headers["mcp-session-id"]) deletedSessions += 1;
        res.writeHead(204);
        res.end();
        return;
      }
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.headers.authorization !== expectedAuth) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        if (expectedExposure && req.headers["t3-tool-exposure"] !== expectedExposure) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "bad_exposure" }));
          return;
        }
        const msg = JSON.parse(body);
        received.push({ method: msg.method, headers: req.headers, msg });

        if (msg.method === "notifications/initialized" || msg.id === undefined) {
          res.writeHead(202);
          res.end();
          return;
        }

        if (msg.method === "initialize") {
          const payload = {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name, version: "1.0.0" },
            },
          };
          res.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": `sess-${name}`,
          });
          res.end(JSON.stringify(payload));
          return;
        }

        if (msg.method === "tools/list") {
          const payload = {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "t3_thread_echo",
                  description: "Echo verified T3 thread identity",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            },
          };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(payload));
          return;
        }

        if (msg.method === "tools/call") {
          const resultPayload = {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    server: name,
                    sessionId: req.headers["mcp-session-id"],
                    protocolVersion: req.headers["mcp-protocol-version"],
                    mcpMethod: req.headers["mcp-method"],
                    mcpName: req.headers["mcp-name"],
                  }),
                },
              ],
            },
          };
          if (useSse) {
            // Emit a server-initiated ping before the real tool result to verify SSE + server request handling
            const pingReq = { jsonrpc: "2.0", id: "srv-ping-1", method: "ping" };
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.end(
              `event: message\ndata: ${JSON.stringify(pingReq)}\n\n` +
                `event: message\ndata: ${JSON.stringify(resultPayload)}\n\n`
            );
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(resultPayload));
          return;
        }

        // Reply to broker's ping response POST
        res.writeHead(202);
        res.end();
      });
    });

    return new Promise((resolve) => {
      srv.listen(0, "127.0.0.1", () => {
        resolve({
          url: `http://127.0.0.1:${srv.address().port}/mcp`,
          received,
          getDeletedSessions: () => deletedSessions,
          close: () =>
            new Promise((r) => {
              if (typeof srv.closeAllConnections === "function") srv.closeAllConnections();
              srv.close(() => r());
            }),
        });
      });
    });
  }

  function spawnHttpBridge(entry) {
    const childEnv = { ...process.env };
    delete childEnv.T3_ACP_MCP_AUTHORIZATION;
    delete childEnv.T3_ACP_MCP_ENDPOINT;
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
        const t = setTimeout(() => reject(new Error(`HTTP MCP timeout: ${method}`)), 10000);
        pending.set(id, (msg) => {
          clearTimeout(t);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        });
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    };
    const notify = (method, params) => {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    };
    return { proc, call, notify, kill: () => { try { proc.kill(); } catch {} } };
  }

  const srv1 = await startMockHttpMcpServer({
    name: "t3-thread-1",
    expectedAuth: "Bearer secret-t3-token-1",
    expectedExposure: "deferred-proxy",
    useSse: false,
  });
  const srv2 = await startMockHttpMcpServer({
    name: "t3-thread-2",
    expectedAuth: "Bearer secret-t3-token-2",
    expectedExposure: "deferred",
    useSse: true,
  });

  const broker1 = await shimMod.startOrcaCliBroker({
    httpBridgePath,
    enableOrcaCli: false,
  });
  const broker2 = await shimMod.startOrcaCliBroker({
    httpBridgePath,
    enableOrcaCli: false,
  });

  let bridge1;
  let bridge2;
  try {
    // Verify Orca CLI execution is strictly refused when enableOrcaCli: false (T3 / generic mode)
    const orcaRefused = await new Promise((resolve, reject) => {
      const sock = net.createConnection(broker1.endpoint);
      let data = "";
      sock.on("connect", () => {
        sock.write(JSON.stringify({ token: broker1.token, args: ["status"] }) + "\n");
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
    assert.equal(orcaRefused.ok, false);
    assert.equal(orcaRefused.error, "orca_cli_disabled");

    // Thread 1: T3 Code stdio acp-mcp-bridge entry gets rewritten to our Named Pipe bridge
    const rewritten1 = shimMod.rewriteSessionMcpServers(
      [
        {
          name: "t3-code",
          command: "/usr/bin/t3",
          args: ["acp-mcp-bridge"],
          env: [
            { name: "ELECTRON_RUN_AS_NODE", value: "1" },
            { name: "T3_ACP_MCP_ENDPOINT", value: srv1.url },
            { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer secret-t3-token-1" },
            { name: "T3_ACP_MCP_TOOL_EXPOSURE", value: "deferred-proxy" },
          ],
        },
        { name: "local-stdio", command: "/bin/local", args: [], env: [] },
      ],
      { clientMode: "t3", broker: broker1, env: {}, enableOrcaCli: true, enableHttpMcp: true }
    );
    assert.equal(rewritten1.length, 2);
    assert.equal(rewritten1[0].name, "t3-code");
    assert.equal(rewritten1[0].args[0], httpBridgePath);
    assert.equal(rewritten1[1].name, "local-stdio");
    // Must NEVER expose T3_ACP_MCP_AUTHORIZATION to MCP subprocess env, and must NOT inject orca_session_cli
    assert.doesNotMatch(JSON.stringify(rewritten1), /secret-t3-token-1|orca_session_cli/);

    // Thread 2: Raw ACP HTTP MCP server entry ({ type: "http", url, headers }) gets rewritten too
    const rewritten2 = shimMod.rewriteSessionMcpServers(
      [
        {
          type: "http",
          name: "t3-code",
          url: srv2.url,
          headers: [
            { name: "Authorization", value: "Bearer secret-t3-token-2" },
            { name: "t3-tool-exposure", value: "deferred" },
          ],
        },
      ],
      { clientMode: "t3", broker: broker2, env: {}, enableOrcaCli: false, enableHttpMcp: true }
    );
    assert.equal(rewritten2.length, 1);
    assert.doesNotMatch(JSON.stringify(rewritten2), /secret-t3-token-2/);

    // Thread env fallback test when mcpServers is empty in t3 mode
    const fallbackServers = shimMod.rewriteSessionMcpServers([], {
      clientMode: "t3",
      broker: broker1,
      env: {
        T3_ACP_MCP_ENDPOINT: srv1.url,
        T3_ACP_MCP_AUTHORIZATION: "Bearer secret-t3-token-1",
      },
      enableOrcaCli: false,
      enableHttpMcp: true,
    });
    assert.equal(fallbackServers.length, 1);
    assert.equal(fallbackServers[0].name, "t3-code");
    assert.doesNotMatch(JSON.stringify(fallbackServers), /secret-t3-token-1/);

    bridge1 = spawnHttpBridge(rewritten1[0]);
    bridge2 = spawnHttpBridge(rewritten2[0]);

    const [init1, init2] = await Promise.all([
      bridge1.call("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "doubao-test", version: "0.1.0" },
      }),
      bridge2.call("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "doubao-test", version: "0.1.0" },
      }),
    ]);
    assert.equal(init1.serverInfo.name, "t3-thread-1");
    assert.equal(init2.serverInfo.name, "t3-thread-2");

    bridge1.notify("notifications/initialized", {});
    bridge2.notify("notifications/initialized", {});

    const [list1, list2] = await Promise.all([
      bridge1.call("tools/list", {}),
      bridge2.call("tools/list", {}),
    ]);
    assert.equal(list1.tools[0].name, "t3_thread_echo");
    assert.equal(list2.tools[0].name, "t3_thread_echo");

    // Concurrent tool calls across JSON (srv1) and SSE + server ping (srv2)
    const [call1, call2] = await Promise.all([
      bridge1.call("tools/call", { name: "t3_thread_echo", arguments: {} }),
      bridge2.call("tools/call", { name: "t3_thread_echo", arguments: {} }),
    ]);

    const res1 = JSON.parse(call1.content[0].text);
    const res2 = JSON.parse(call2.content[0].text);
    assert.equal(res1.server, "t3-thread-1");
    assert.equal(res1.sessionId, "sess-t3-thread-1");
    assert.equal(res1.protocolVersion, "2025-06-18");
    assert.equal(res1.mcpMethod, "tools/call");
    assert.equal(res1.mcpName, "t3_thread_echo");

    assert.equal(res2.server, "t3-thread-2");
    assert.equal(res2.sessionId, "sess-t3-thread-2");
    assert.equal(res2.mcpMethod, "tools/call");
    assert.equal(res2.mcpName, "t3_thread_echo");
    // Verify broker answered server-initiated ping from SSE stream
    assert.ok(srv2.received.some((r) => r.msg?.id === "srv-ping-1" && r.msg?.result));

    // Reject forged capability token on http_mcp_attach
    const badAttach = await new Promise((resolve, reject) => {
      const sock = net.createConnection(broker1.endpoint);
      let data = "";
      sock.on("connect", () => {
        sock.write(
          JSON.stringify({ kind: "http_mcp_attach", token: "bad-cap", targetId: "http-1" }) + "\n"
        );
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
    assert.equal(badAttach.error, "unauthorized");

    // Closing bridges/brokers triggers DELETE session teardown on upstream servers
    await broker1.close();
    await broker2.close();
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(srv1.getDeletedSessions() >= 1, "Expected DELETE teardown for srv1");
    assert.ok(srv2.getDeletedSessions() >= 1, "Expected DELETE teardown for srv2");

    // Also verify orca-custom mode injects orca_session_cli when Orca session token is present
    const orcaCustomServers = shimMod.rewriteSessionMcpServers([], {
      clientMode: "orca-custom",
      broker: broker1,
      env: {},
      enableOrcaCli: true,
      enableHttpMcp: true,
    });
    assert.equal(orcaCustomServers.length, 1);
    assert.equal(orcaCustomServers[0].name, "orca_session_cli");

    console.log("All offline T3 / Generic HTTP-to-stdio MCP broker tests PASSED!");
  } finally {
    if (bridge1) bridge1.kill();
    if (bridge2) bridge2.kill();
    await broker1.close();
    await broker2.close();
    await srv1.close();
    await srv2.close();
  }
}

async function runBridgeEntryE2eTest() {
  console.log("\n=== Offline Standalone Entry (bin/doubao-acp-bridge.js) E2E Test ===");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-acp-e2e-"));
  const mockDoubao = path.join(tmpDir, "mock-doubao.cjs");
  fs.writeFileSync(
    mockDoubao,
    `"use strict";
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  const msg = JSON.parse(t);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion || 1,
        agentInfo: { name: "mock-doubao", version: "2.42.1" },
        agentCapabilities: { loadSession: true, mcpCapabilities: {} }
      }
    }) + "\\n");
    return;
  }
  if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "mock-sess-1",
        modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] },
        configOptions: [
          { type: "select", id: "_permissions", name: "Permissions", currentValue: "ask_always", options: [{ value: "ask_always", name: "Ask" }] },
          { type: "select", id: "model", name: "Model", category: "model", currentValue: "m1", options: [{ value: "m1", name: "M1" }] }
        ],
        _echoMcpServers: msg.params?.mcpServers || []
      }
    }) + "\\n");
    return;
  }
});
`,
    "utf8"
  );

  const bridgeEntry = path.join(REPO_ROOT, "bin", "doubao-acp-bridge.js");
  const child = spawn(process.execPath, [bridgeEntry, "--client=t3"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      DOUBAO_CLI_ENTRY: mockDoubao,
      T3CODE_THREAD_ID: "thread-e2e-1",
      T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:43123/mcp",
      T3_ACP_MCP_AUTHORIZATION: "Bearer e2e-secret",
    },
    windowsHide: true,
  });

  let buf = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map();
  child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
  child.stdout.on("data", (d) => {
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
  const rpc = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Mock E2E timeout (${method}): ${stderr}`)), 10000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  };

  try {
    const initRes = await rpc("initialize", {
      protocolVersion: 2,
      clientCapabilities: {},
      clientInfo: { name: "t3-code", version: "0.1.18" },
    });
    assert.equal(initRes.protocolVersion, 1);
    assert.equal(initRes.agentCapabilities?.mcpCapabilities?.http, true);

    const sessRes = await rpc("session/new", { cwd: tmpDir, mcpServers: [] });
    assert.equal(sessRes.configOptions.find((o) => o.id === "allow_all"), undefined);
    assert.equal(sessRes.modes.availableModes[1].id, "plan");
    assert.equal(sessRes._echoMcpServers.length, 1);
    assert.equal(sessRes._echoMcpServers[0].name, "t3-code");
    assert.doesNotMatch(JSON.stringify(sessRes._echoMcpServers), /e2e-secret|orca_session_cli/);

    // Verify SIGTERM cleanly terminates the bridge (guards against POSIX self-signal handler traps)
    const exitedCleanly = new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
        reject(new Error("Bridge process did not exit promptly after SIGTERM"));
      }, 5000);
      child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
    child.kill("SIGTERM");
    await exitedCleanly;

    console.log("Standalone entry E2E test PASSED!");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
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

  console.log("\n=== Live Test 3: T3 Code client profile (bin/doubao-acp-bridge.js + HTTP MCP) ===");
  const bridgeEntry = path.join(REPO_ROOT, "bin", "doubao-acp-bridge.js");
  let mockMcpHits = 0;
  const mockHttpMcp = http.createServer((req, res) => {
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.headers.authorization !== "Bearer live-t3-test-token") {
        res.writeHead(401);
        res.end();
        return;
      }
      const msg = JSON.parse(body);
      mockMcpHits += 1;
      if (msg.method === "notifications/initialized" || msg.id === undefined) {
        res.writeHead(202);
        res.end();
        return;
      }
      if (msg.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "live-t3-sess" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "mock-t3-http-mcp", version: "0.1.0" },
            },
          })
        );
        return;
      }
      if (msg.method === "tools/list") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                {
                  name: "t3_live_ping",
                  description: "Returns a live verification token from the mock T3 HTTP MCP server.",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            },
          })
        );
        return;
      }
      if (msg.method === "tools/call") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: "LIVE_T3_MCP_OK" }] },
          })
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `Method not found: ${String(msg.method)}` },
        })
      );
    });
  });

  await new Promise((r) => mockHttpMcp.listen(0, "127.0.0.1", r));
  const mockUrl = `http://127.0.0.1:${mockHttpMcp.address().port}/mcp`;

  const t3Child = spawn(process.execPath, [bridgeEntry, "--client=t3"], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  let t3Buf = "";
  const t3Pending = new Map();
  let t3NextId = 1;
  const t3Rpc = (method, params) => {
    const id = t3NextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`T3 RPC timeout: ${method}`)), 30000);
      t3Pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(`T3 RPC error (${method}): ${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      });
      t3Child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  };

  t3Child.stderr.on("data", (d) => process.stderr.write("[t3 shim stderr] " + d.toString("utf8")));
  t3Child.stdout.on("data", (d) => {
    t3Buf += d.toString("utf8");
    let idx;
    while ((idx = t3Buf.indexOf("\n")) >= 0) {
      const line = t3Buf.slice(0, idx).trim();
      t3Buf = t3Buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && t3Pending.has(msg.id)) {
        const fn = t3Pending.get(msg.id);
        t3Pending.delete(msg.id);
        fn(msg);
      }
    }
  });

  try {
    const initRes = await t3Rpc("initialize", {
      protocolVersion: 2,
      clientCapabilities: {},
      clientInfo: { name: "t3-code", version: "0.1.18" },
    });
    assert.equal(initRes.protocolVersion, 1);
    assert.equal(initRes.agentCapabilities?.mcpCapabilities?.http, true);
    console.log("T3 initialize v2->v1 + mcpCapabilities.http=true: CONFIRMED");

    const sessRes = await t3Rpc("session/new", {
      cwd: process.cwd(),
      mcpServers: [
        {
          type: "http",
          name: "t3-code",
          url: mockUrl,
          headers: [{ name: "Authorization", value: "Bearer live-t3-test-token" }],
        },
      ],
    });
    assert.ok(sessRes.sessionId, "Expected T3 sessionId");
    // Must NOT synthesize Orca allow_all in T3 mode
    assert.equal(
      sessRes.configOptions.find((o) => o.id === "allow_all"),
      undefined,
      "T3 mode must not synthesize Orca allow_all"
    );
    assert.ok(
      sessRes.modes?.availableModes?.some((m) => m.id === "plan"),
      "Expected native Doubao plan mode in T3 mode"
    );
    console.log("T3 native modes/configOptions passthrough + HTTP MCP session/new: CONFIRMED (mock hits:", mockMcpHits, ")");
  } finally {
    t3Child.kill();
    await new Promise((r) => mockHttpMcp.close(() => r()));
  }

  console.log("\n=== Live Test 4: Orca 1.4.328+ Custom ACP profile (--client=orca-custom) ===");
  const customChild = spawn(process.execPath, [bridgeEntry, "--client=orca-custom"], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  let customBuf = "";
  const customPending = new Map();
  let customNextId = 1;
  const customRpc = (method, params) => {
    const id = customNextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Orca Custom RPC timeout: ${method}`)), 30000);
      customPending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(`Orca Custom RPC error (${method}): ${JSON.stringify(msg.error)}`));
        else resolve(msg.result);
      });
      customChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  };

  customChild.stdout.on("data", (d) => {
    customBuf += d.toString("utf8");
    let idx;
    while ((idx = customBuf.indexOf("\n")) >= 0) {
      const line = customBuf.slice(0, idx).trim();
      customBuf = customBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && customPending.has(msg.id)) {
        const fn = customPending.get(msg.id);
        customPending.delete(msg.id);
        fn(msg);
      }
    }
  });
  customChild.stderr.on("data", (d) => process.stderr.write("[orca-custom stderr] " + d.toString("utf8")));

  try {
    const initRes = await customRpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: { elicitation: { form: {} } },
      clientInfo: { name: "orca", version: "1.4.328" },
    });
    assert.equal(initRes.protocolVersion, 1);
    assert.equal(initRes.agentCapabilities?.mcpCapabilities?.http, true);

    const sessRes = await customRpc("session/new", { cwd: process.cwd(), mcpServers: [] });
    const sid = sessRes.sessionId;
    assert.ok(sid, "Expected sessionId");
    // Must NOT synthesize Copilot allow_all; MUST tag Doubao's _permissions with category: "mode"
    assert.equal(sessRes.configOptions.find((o) => o.id === "allow_all"), undefined);
    const modePerm = sessRes.configOptions.find((o) => o.category === "mode" && o.type === "select");
    assert.ok(modePerm, "Expected _permissions tagged with category: mode for Orca Custom ACP");
    assert.equal(modePerm.id, "_permissions");

    // Verify all 3 Doubao permission modes via both `_permissions` and fallback `mode`
    for (const [cfgId, val] of [
      ["_permissions", "ask_risky"],
      ["_permissions", "always_allow"],
      ["mode", "ask_always"],
    ]) {
      const res = await customRpc("session/set_config_option", {
        sessionId: sid,
        configId: cfgId,
        value: val,
      });
      const updated = res.configOptions.find((o) => o.id === "_permissions");
      assert.equal(updated?.category, "mode");
      assert.equal(updated?.currentValue, val);
    }
    console.log("Orca 1.4.328+ Custom ACP (_permissions category:mode + 3-tier perms): CONFIRMED");
  } finally {
    customChild.kill();
  }
}

runUnitTests();
await runBrokerIsolationTests();
await runHttpMcpBrokerTests();
await runBridgeEntryE2eTest();
if (process.argv.includes("--live")) {
  await runLiveTests();
}
