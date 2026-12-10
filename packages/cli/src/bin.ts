#!/usr/bin/env node
// The `afora` binary. `afora mcp` keeps the process alive while its server
// runs on stdio, so only a failure ends it, as `afora-mcp` does.
import { run } from "./run";

const argv = process.argv.slice(2);
const code = await run(argv);
if (argv[0] === "mcp" && code !== 0) process.exit(code);
process.exitCode = code;
