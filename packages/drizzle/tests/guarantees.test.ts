import { afterAll, describe, expect, it } from "bun:test";
import { guaranteesContract } from "@afora/core/testing";
import { sqliteStore } from "./guarantees";

// The guarantees on SQLite. On Postgres they run in `guarantees.yml`, with
// `bun run docs:guarantees --all`: see docs/guarantees.md.
const store = sqliteStore();
afterAll(store.close);

guaranteesContract({ describe, it, expect }, store.make);
