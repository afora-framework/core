import { describe, expect, test } from "bun:test";
import { InvalidPatch, patchSpec, type Spec } from "../src";

const SPEC = {
	version: 1,
	entities: {
		Event: {
			fields: { title: "text", capacity: "integer" },
			change: ["title"],
		},
	},
	repositories: { Events: { entity: "Event", actions: ["create"] } },
} as unknown as Spec;
const patched = (patch: unknown) =>
	patchSpec(SPEC, patch) as unknown as Record<string, Record<string, unknown>>;
const refused = (patch: unknown) => {
	expect(() => patchSpec(SPEC, patch)).toThrow(InvalidPatch);
};

describe("patchSpec", () => {
	test("applies a JSON Patch and leaves the spec it was given (#468)", () => {
		const before = structuredClone(SPEC);
		const after = patched([
			{ op: "test", path: "/version", value: 1 },
			{
				op: "move",
				from: "/entities/Event/fields/capacity",
				path: "/entities/Event/fields/seats",
			},
			{ op: "add", path: "/entities/Event/change/-", value: "seats" },
			{ op: "add", path: "/exceptions/SoldOut", value: { layer: "use-case" } },
			{ op: "copy", from: "/entities/Event", path: "/entities/Show" },
			{ op: "remove", path: "/repositories/Events/actions" },
			{ op: "replace", path: "/repositories/Events/entity", value: "Show" },
		]);
		const event = {
			fields: { title: "text", seats: "integer" },
			change: ["title", "seats"],
		};
		expect(after as unknown).toEqual({
			version: 1,
			entities: { Event: event, Show: event },
			repositories: { Events: { entity: "Show" } },
			exceptions: { SoldOut: { layer: "use-case" } },
		});
		expect(SPEC).toEqual(before);
	});

	test("applies a merge patch: null removes, an object merges, a list replaces (#468)", () => {
		const after = patched({
			entities: {
				Event: { fields: { capacity: null, seats: "integer" }, change: [] },
			},
			repositories: null,
		});
		expect(after as unknown).toEqual({
			version: 1,
			entities: {
				Event: { fields: { title: "text", seats: "integer" }, change: [] },
			},
		});
	});

	test("no path reaches __proto__, constructor or prototype, `from` included (#468)", () => {
		for (const key of ["__proto__", "constructor", "prototype"]) {
			for (const path of [`/${key}/polluted`, `/entities/${key}`, `/${key}`]) {
				for (const op of ["add", "replace", "test"]) {
					refused([{ op, path, value: { polluted: true } }]);
				}
				refused([{ op: "remove", path }]);
				for (const op of ["move", "copy"]) {
					refused([{ op, from: path, path: "/entities/Copy" }]);
					refused([{ op, from: "/entities/Event", path }]);
				}
			}
		}
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	test("no value of a patch holds a key that names a prototype (#468)", () => {
		for (const key of ["__proto__", "constructor", "prototype"]) {
			const value = JSON.parse(`{ "a": [{ "${key}": { "polluted": true } }] }`);
			refused([{ op: "add", path: "/entities/X", value }]);
			refused({ entities: value });
			refused(JSON.parse(`{ "${key}": { "polluted": true } }`));
		}
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	test("the operations, the patch and the spec it gives are bounded (#468)", () => {
		const no = { op: "test", path: "/version", value: 1 };
		expect(() => patchSpec(SPEC, Array(100).fill(no))).not.toThrow();
		refused(Array(101).fill(no));
		refused([{ op: "add", path: "/name", value: "x".repeat(200_001) }]);
		// Each operation doubles the document.
		const started = performance.now();
		refused(
			Array.from({ length: 100 }, (_, at) => ({
				op: "copy",
				from: "",
				path: `/x${at}`,
			})),
		);
		expect(performance.now() - started).toBeLessThan(5_000);
		// Few values, of a long text each: as a value, and as a key.
		const long = "x".repeat(190_000);
		for (const held of [{ title: long }, { [long]: "text" }]) {
			refused([
				{ op: "add", path: "/entities/Long", value: { fields: held } },
				...Array.from({ length: 8 }, (_, at) => ({
					op: "copy",
					from: "/entities",
					path: `/entities/Copy${at}`,
				})),
			]);
		}
		let deep: unknown = "text";
		for (let level = 0; level < 101; level++) deep = { a: deep };
		refused({ entities: deep });
	});

	test("what does not apply says which operation, and nothing is applied (#468)", () => {
		for (const [patch, says] of [
			[
				[{ op: "remove", path: "/entities/Nobody" }],
				'ops[0]: There is no "Nob',
			],
			[[{ op: "add", path: "entities", value: 1 }], "not a JSON Pointer"],
			[[{ op: "frob", path: "/name" }], '"op" is one of'],
			[[{ op: "add", path: "/name" }], 'takes "value"'],
			[[{ op: "copy", path: "/name" }], 'takes "from"'],
			[[{ op: "add", path: 1, value: 1 }], '"path" is a JSON Pointer'],
			[[{ op: "test", path: "/version", value: 2 }], "holds another value"],
			[[{ op: "replace", path: "", value: [] }], "must stay a JSON object"],
			[[null], '"op" is one of'],
			["text", "A patch is a list"],
			[null, "A patch is a list"],
		] as const) {
			expect(() => patchSpec(SPEC, patch)).toThrow(says);
			refused(patch);
		}
	});
});
