#!/usr/bin/env node
// The `create-afora` binary, which `bun create afora` and `npm create afora` run.
import { processIo } from "@afora/cli/ui";
import { run } from "./run";

process.exitCode = await run(process.argv.slice(2), processIo());
