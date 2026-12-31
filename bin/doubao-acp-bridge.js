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
const args = process.argv.slice(2);

if (args.includes("--version") || args.includes("-v")) {
  const pkg = require("../package.json");
  process.stdout.write(`${pkg.name} ${pkg.version}\n`);
  process.exit(0);
}

if (args.includes("--help") || args.includes("-h")) {
  const pkg = require("../package.json");
  process.stdout.write(
    `${pkg.name} ${pkg.version}\n\n` +
      `Usage:\n` +
      `  doubao-acp-bridge [--client=auto|orca|orca-custom|t3|generic] [options]\n\n` +
      `Options:\n` +
      `  --client=<mode>            Client compatibility profile (default: auto)\n` +
      `  --instructions-file=<path> Standing instructions file (repeatable)\n` +
      `  --model=<id>               Default Doubao model ID\n` +
      `  --effort=<level>           Default reasoning effort level\n` +
      `  -v, --version              Print package version\n` +
      `  -h, --help                 Print this help message\n\n` +
      `Examples:\n` +
      `  npx -y doubao-acp-bridge --client=orca-custom   # Orca v1.4.328+ Custom ACP\n` +
      `  npx -y doubao-acp-bridge --client=t3            # T3 Code Local ACP\n` +
      `  npx -y doubao-acp-bridge --client=generic       # Generic ACP v1 client\n`
  );
  process.exit(0);
}

const { runAcpProxy } = require("../src/doubao-orca-shim.cjs");

runAcpProxy(args);
