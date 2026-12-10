#!/usr/bin/env node
// The `afora-codegen` binary. Its commands live in `./main`, which
// `@afora/codegen/cli` exports for `afora` (`@afora/cli`) to call.
import { main } from "./main";

process.exitCode = await main(process.argv.slice(2));
