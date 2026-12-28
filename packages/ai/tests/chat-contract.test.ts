import { describe, expect, it, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import { formulaContract } from "@afora/core/testing";
import { ChatFormulas, formulas } from "../src/chat";
import { Thread } from "./chat.fixtures";

const manifest = JSON.parse(
	readFileSync(join(import.meta.dir, "../package.json"), "utf8"),
);
const entries = manifest.afora.formulas;

const provider = inMemoryProvider();
const Threads = repositoryOf({
	entity: Thread,
	provider,
	actions: [
		"findById",
		"findMany",
		"findCursor",
		"create",
		"patchMany",
		"deleteMany",
	],
});

formulaContract({ describe, it, expect }, ChatFormulas, {
	entries,
	cases: {
		conversation: {
			entity: (formulas) =>
				entityOf(
					blueprintOf(() => ({})),
					{ name: "Talk", formulas },
				),
		},
		message: {
			options: { model: "fast" },
			entity: (formulas) =>
				entityOf(
					blueprintOf(() => ({ thread: Thread })),
					{ name: "Entry", formulas },
				),
			repository: (entity) =>
				repositoryOf({
					entity: entity as never,
					provider,
					relations: [Threads],
					actions: ["findMany", "findCursor", "create", "deleteMany"] as never,
				}),
		},
	},
});

test('the "afora" field of package.json has the formulas the package exports (#676)', () => {
	expect(entries).toEqual(JSON.parse(JSON.stringify(formulas)));
});
