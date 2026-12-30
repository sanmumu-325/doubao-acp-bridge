#!/usr/bin/env node

/**
 * doubao-acp-bridge — Client-agnostic standalone Node.js ACP v1 entry point
 *
 * Ideal for ACP clients that invoke an executable + literal arguments directly
 * without a shell wrapper (e.g. T3 Code, Zed, or Orca Custom ACP):
 *
 *   commandPath: "node"
 *   commandArgs: ["/abs/path/to/bin/doubao-acp-bridge.js"]
 *
 * Optional flags:
 *   --client=auto|orca|orca-custom|t3|generic   Client compatibility profile (default: auto)
 *   --instructions-file=<path>                  Optional standing instructions file (repeatable)
 *   --model=<id>, --effort=<level>, -C <dir>, --skill-dir <dir>, --permission-mode <mode>
 */

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { runAcpProxy } = require("../src/doubao-orca-shim.cjs");

runAcpProxy(process.argv.slice(2));
