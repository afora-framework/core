#!/usr/bin/env node
// The `afora-mcp` binary. The server and its flags live in `./cli`, which
// `@afora/mcp/cli` exports for `afora mcp` (`@afora/cli`) to call.
import { main } from "./cli";

const code = await main(process.argv.slice(2));
if (code !== 0) process.exit(code);
