#!/usr/bin/env node
"use strict";

/**
 * orca-mcp-bridge — Per-session stdio MCP server for orca-doubao-bridge
 *
 * Spawned by Doubao CLI's MCP helper via ACP `session/new` / `session/load`
 * `mcpServers`. Receives ONLY an ephemeral broker IPC endpoint and random
 * capability token (never Orca's session tool token). Forwards `orca_cli` tool
 * calls back to the owning `doubao-orca-shim.cjs` process, which executes the
 * native `orca` CLI inside that exact Orca session's genuine environment.
 */

const net = require("node:net");
const readline = require("node:readline");

const ENDPOINT = process.env.ORCA_BRIDGE_ENDPOINT || "";
const TOKEN = process.env.ORCA_BRIDGE_TOKEN || "";

const TOOL_DEF = {
  name: "orca_cli",
  description:
    "Execute an Orca CLI command (e.g. `orca orchestration reply/send/ask/check/inbox/worker-start`, `orca bot ...`, `orca agent ...`, `orca status`) authenticated as THIS exact Orca chat/bot session. CRITICAL: Inside Orca, ALWAYS use this MCP tool instead of the built-in shell/terminal for any `orca` command. Doubao's built-in shell runs inside a shared background service daemon whose Orca session token may belong to a different chat and fail with `consumer_fenced` or `session_tool_caller_ended`.",
  inputSchema: {
    type: "object",
    properties: {
      args: {
        type: "array",
        items: { type: "string" },
        description:
          'Argument array passed directly to the `orca` executable without shell quoting (omit the leading `orca` binary name), e.g. ["orchestration", "reply", "--id", "msg_123", "--body", "Done"].',
      },
      cwd: {
        type: "string",
        description:
          "Optional working directory for the command. Defaults to the current session workspace.",
      },
      timeoutMs: {
        type: "integer",
        description: "Optional timeout in milliseconds (default 60000, max 120000).",
      },
    },
    required: ["args"],
    additionalProperties: false,
  },
};

function sendRpc(msg) {
  try {
    process.stdout.write(JSON.stringify(msg) + "\n");
  } catch {
    // stdout closed
  }
}

function callBroker(payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!ENDPOINT || !TOKEN) {
      reject(new Error("ORCA_BRIDGE_ENDPOINT or ORCA_BRIDGE_TOKEN is missing."));
      return;
    }

    const sock = net.createConnection(ENDPOINT);
    let settled = false;
    let buf = "";

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        sock.destroy();
      } catch {}
      reject(new Error(`Timed out waiting for Orca session CLI broker (${timeoutMs}ms).`));
    }, Math.min(Math.max(Number(timeoutMs) || 60000, 1000), 120000) + 5000);

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };

    sock.on("connect", () => {
      try {
        sock.write(JSON.stringify({ token: TOKEN, ...payload }) + "\n");
      } catch (err) {
        finish(err);
      }
    });

    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        try {
          sock.end();
        } catch {}
        try {
          finish(null, JSON.parse(line));
        } catch (err) {
          finish(new Error(`Invalid JSON response from Orca broker: ${err.message}`));
        }
      }
    });

    sock.on("error", (err) => {
      finish(
        new Error(
          `Failed to connect to Orca session CLI broker (${err.code || err.message}). The owning Orca chat may have closed or restarted.`
        )
      );
    });

    sock.on("end", () => {
      if (settled) return;
      const line = buf.trim();
      if (!line) {
        finish(new Error("Orca session CLI broker closed without responding."));
        return;
      }
      try {
        finish(null, JSON.parse(line));
      } catch (err) {
        finish(new Error(`Invalid JSON response from Orca broker: ${err.message}`));
      }
    });
  });
}

function formatToolResponse(resp) {
  const parts = [];
  if (resp.error) {
    parts.push(`error: ${resp.error}`);
  }
  if (resp.timedOut) {
    parts.push("status: timed out");
  }
  if (typeof resp.exitCode === "number" && resp.exitCode !== 0) {
    parts.push(`exitCode: ${resp.exitCode}`);
  }
  if (resp.stdout) {
    parts.push(resp.stdout.trimEnd());
  }
  if (resp.stderr) {
    parts.push(resp.stdout ? `[stderr]\n${resp.stderr.trimEnd()}` : resp.stderr.trimEnd());
  }
  const text = parts.filter(Boolean).join("\n") || "(no output)";
  return {
    content: [{ type: "text", text }],
    isError: !resp.ok || (typeof resp.exitCode === "number" && resp.exitCode !== 0),
  };
}

async function handleRequest(req) {
  if (!req || typeof req !== "object") return;
  const { id, method, params } = req;

  if (method === "initialize") {
    const protocolVersion =
      typeof params?.protocolVersion === "string" && params.protocolVersion.trim()
        ? params.protocolVersion
        : "2024-11-05";
    sendRpc({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "orca-mcp-bridge", version: "0.2.0" },
      },
    });
    return;
  }

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }

  if (method === "ping") {
    if (id !== undefined) sendRpc({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "resources/list") {
    if (id !== undefined) sendRpc({ jsonrpc: "2.0", id, result: { resources: [] } });
    return;
  }

  if (method === "prompts/list") {
    if (id !== undefined) sendRpc({ jsonrpc: "2.0", id, result: { prompts: [] } });
    return;
  }

  if (method === "tools/list") {
    if (id !== undefined) sendRpc({ jsonrpc: "2.0", id, result: { tools: [TOOL_DEF] } });
    return;
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    if (toolName !== TOOL_DEF.name) {
      sendRpc({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: `Unknown tool: ${String(toolName)}` }],
        },
      });
      return;
    }

    const toolArgs = params?.arguments || {};
    const args = toolArgs.args;
    if (!Array.isArray(args) || args.length === 0 || !args.every((a) => typeof a === "string")) {
      sendRpc({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: 'Invalid arguments: `args` must be a non-empty array of strings, e.g. ["orchestration", "reply", "--id", "msg_123", "--body", "..."].',
            },
          ],
        },
      });
      return;
    }

    try {
      const resp = await callBroker(
        {
          args,
          cwd: typeof toolArgs.cwd === "string" ? toolArgs.cwd : undefined,
          timeoutMs: typeof toolArgs.timeoutMs === "number" ? toolArgs.timeoutMs : undefined,
        },
        toolArgs.timeoutMs
      );
      sendRpc({
        jsonrpc: "2.0",
        id,
        result: formatToolResponse(resp),
      });
    } catch (err) {
      sendRpc({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: String(err.message || err) }],
        },
      });
    }
    return;
  }

  if (id !== undefined) {
    sendRpc({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${String(method)}` },
    });
  }
}

if (require.main === module) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return;
    }
    handleRequest(req).catch((err) => {
      if (req && req.id !== undefined) {
        sendRpc({
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32603, message: String(err?.message || err) },
        });
      }
    });
  });
}

module.exports = { TOOL_DEF, formatToolResponse };
