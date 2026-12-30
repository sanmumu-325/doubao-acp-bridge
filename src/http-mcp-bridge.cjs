#!/usr/bin/env node
"use strict";

/**
 * http-mcp-bridge — Per-session stdio MCP proxy over Named Pipe / Unix Socket
 *
 * Spawned by Doubao CLI's MCP helper (`doubao_mcp_helper.exe`) via ACP
 * `session/new` / `session/load` `mcpServers`. Receives ONLY an ephemeral
 * broker IPC endpoint, a 256-bit random capability token, and an opaque
 * target ID — never upstream Authorization headers or bearer tokens.
 *
 * Why a broker relay instead of direct loopback HTTP fetch:
 * 1. On Windows, `doubao_mcp_helper.exe` blocks loopback TCP (`127.0.0.1`)
 *    connections from MCP subprocesses (`connect UNKNOWN`), while Windows
 *    Named Pipes (`\\.\pipe\...`) connect reliably.
 * 2. Keeping upstream HTTP credentials inside the owning shim parent process
 *    prevents leaking per-thread/per-session auth tokens into Doubao's shared
 *    MCP helper environment.
 */

const net = require("node:net");
const readline = require("node:readline");

const ENDPOINT = process.env.DOUBAO_BRIDGE_ENDPOINT || "";
const TOKEN = process.env.DOUBAO_BRIDGE_TOKEN || "";
const TARGET = process.env.DOUBAO_BRIDGE_TARGET || "";

function writeStdout(msg) {
  try {
    process.stdout.write(JSON.stringify(msg) + "\n");
  } catch {
    // stdout closed
  }
}

function sendJsonRpcError(id, message, code = -32603) {
  if (id === undefined) return;
  writeStdout({
    jsonrpc: "2.0",
    id,
    error: { code, message },
  });
}

function startBridge() {
  let socket = null;
  let connected = false;
  let closed = false;
  let pipeBuf = "";
  const pendingOutbound = [];

  function failAll(reason) {
    while (pendingOutbound.length > 0) {
      const item = pendingOutbound.shift();
      if (item && item.id !== undefined) {
        sendJsonRpcError(item.id, reason);
      }
    }
  }

  function flushOutbound() {
    if (!connected || !socket || socket.destroyed) return;
    while (pendingOutbound.length > 0) {
      const item = pendingOutbound.shift();
      try {
        socket.write(JSON.stringify({ kind: "http_mcp_send", line: item.line }) + "\n");
      } catch (err) {
        if (item.id !== undefined) {
          sendJsonRpcError(item.id, `Broker write failed: ${err.message}`);
        }
      }
    }
  }

  if (ENDPOINT && TOKEN && TARGET) {
    socket = net.createConnection(ENDPOINT);
    socket.setEncoding("utf8");

    socket.on("connect", () => {
      connected = true;
      try {
        socket.write(
          JSON.stringify({
            kind: "http_mcp_attach",
            token: TOKEN,
            targetId: TARGET,
          }) + "\n"
        );
      } catch (err) {
        failAll(`Failed to authenticate with MCP broker: ${err.message}`);
        return;
      }
      flushOutbound();
    });

    socket.on("data", (chunk) => {
      pipeBuf += chunk;
      let nl;
      while ((nl = pipeBuf.indexOf("\n")) !== -1) {
        const raw = pipeBuf.slice(0, nl).trim();
        pipeBuf = pipeBuf.slice(nl + 1);
        if (!raw) continue;
        let frame;
        try {
          frame = JSON.parse(raw);
        } catch {
          continue;
        }
        if (frame.kind === "mcp_out" && frame.message !== undefined) {
          writeStdout(frame.message);
        } else if (frame.kind === "error" && frame.error) {
          failAll(`MCP broker error: ${frame.error}`);
        }
      }
    });

    socket.on("error", (err) => {
      connected = false;
      failAll(`Failed to connect to MCP broker (${err.code || err.message}).`);
    });

    socket.on("close", () => {
      connected = false;
      if (!closed) {
        failAll("MCP broker connection closed.");
      }
    });
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed = null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    const reqId = parsed && typeof parsed === "object" ? parsed.id : undefined;

    if (!ENDPOINT || !TOKEN || !TARGET) {
      sendJsonRpcError(
        reqId,
        "DOUBAO_BRIDGE_ENDPOINT, DOUBAO_BRIDGE_TOKEN, or DOUBAO_BRIDGE_TARGET is missing."
      );
      return;
    }
    if (!socket || socket.destroyed) {
      sendJsonRpcError(reqId, "MCP broker is unavailable (owning session may have ended).");
      return;
    }

    if (connected) {
      try {
        socket.write(JSON.stringify({ kind: "http_mcp_send", line: trimmed }) + "\n");
      } catch (err) {
        sendJsonRpcError(reqId, `Failed to forward MCP message: ${err.message}`);
      }
    } else {
      pendingOutbound.push({ line: trimmed, id: reqId });
    }
  });

  rl.on("close", () => {
    closed = true;
    try {
      if (socket && !socket.destroyed) socket.end();
    } catch {}
  });
}

if (require.main === module) {
  startBridge();
}

module.exports = { startBridge };
