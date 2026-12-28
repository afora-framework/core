/** `vectorStoreContract` for `node --test`; `node.test.ts` bundles and runs it. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { vectorStoreContract } from "../../rag/src/testing";
import { sqliteVectorStore } from "../src/index";

const folder = mkdtempSync(join(tmpdir(), "afora-vector-node-"));
after(() => rmSync(folder, { recursive: true, force: true }));

let stores = 0;
const expect = (actual: unknown) => ({
	toBe: (expected: unknown) => assert.strictEqual(actual, expected),
	toEqual: (expected: unknown) => assert.deepStrictEqual(actual, expected),
});

vectorStoreContract(
	{ describe, it, expect } as never,
	() => sqliteVectorStore({ path: join(folder, `${++stores}.db`) }),
	{ name: "sqliteVectorStore on Node" },
);
