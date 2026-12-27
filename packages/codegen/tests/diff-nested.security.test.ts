import { describe, expect, spyOn, test } from "bun:test";
import { type ApiDiffSide, diffApi } from "../src/diff";
import * as graph from "../src/graph";

// A type that many paths reach is compared once for each type it is compared
// with, so the work of a diff grows with the declarations and not the paths.

type Json = Record<string, unknown>;

/** `size` records, each held twice by the one before, answered by an operation. */
const chain = (size: number, last: Json): Json => ({
	version: 1,
	name: "x",
	records: Object.fromEntries(
		Array.from({ length: size }, (_, at) => [
			`R${at}`,
			{
				fields:
					at === size - 1
						? last
						: { a: `R${at + 1}`, b: { type: `R${at + 1}` } },
			},
		]),
	),
	entities: { Item: { fields: { held: "R0" } } },
	repositories: { Items: { entity: "Item", actions: ["findById"] } },
	useCases: {
		GetItem: {
			generic: "get",
			repository: "Items",
			access: { public: true },
			response: "Item",
		},
	},
	commands: { Catalog: { useCases: { get: "GetItem" } } },
});

/** The same in the form of `describe()`, counting each field that is read. */
function described(size: number, last: string, read: () => void): Json {
	const field = (value: Json): Json =>
		Object.defineProperty({ ...value }, "sensitive", {
			enumerable: false,
			get: () => {
				read();
				return undefined;
			},
		});
	const leaf = (name: string) => field({ kind: "property", name });
	return {
		records: Object.fromEntries(
			Array.from({ length: size }, (_, at) => [
				`R${at}`,
				{
					fields:
						at === size - 1
							? { c: leaf(last) }
							: {
									a: field({ kind: "record", ref: `R${at + 1}` }),
									b: field({ kind: "record", ref: `R${at + 1}` }),
								},
				},
			]),
		),
		useCases: {
			GetItem: {
				name: "GetItem",
				access: { public: true },
				response: { held: field({ kind: "record", ref: "R0" }) },
			},
		},
		commands: { Catalog: { operations: { get: { ref: "GetItem" } } } },
	};
}

const shown = (before: ApiDiffSide, after: ApiDiffSide) =>
	diffApi(before, after).changes.filter(({ name }) => name === "Catalog.get");

const SIZES = [16, 32, 64, 128];

/** Expects the work to at most double, and a little, when the size doubles. */
function expectLinear(work: readonly number[]): void {
	expect(work[0]).toBeGreaterThan(SIZES[0] as number);
	for (const [at, now] of work.entries()) {
		if (at > 0) expect(now / (work[at - 1] as number)).toBeLessThan(2.3);
	}
}

describe("the diff of nested types", () => {
	test("SEC-134: a spec is compared with work that follows its declarations", () => {
		const looked = spyOn(graph, "flagOf");
		try {
			expectLinear(
				SIZES.map((size) => {
					looked.mockClear();
					shown(
						{ value: chain(size, { c: "text" }) },
						{ value: chain(size, { c: "integer" }) },
					);
					return looked.mock.calls.length;
				}),
			);
		} finally {
			looked.mockRestore();
		}
	});

	test("SEC-134: an output of describe() is too", () => {
		expectLinear(
			SIZES.map((size) => {
				let read = 0;
				const count = () => {
					read++;
				};
				const changes = shown(
					{ value: described(size, "text", count) },
					{ value: described(size, "integer", count) },
				);
				expect(changes.length).toBe(size);
				return read;
			}),
		);
	});

	test("SEC-134: what differs is told once, and each other path to it names the first", () => {
		const changes = shown(
			{ value: chain(3, { c: "text" }) },
			{ value: chain(3, { c: "integer" }) },
		);
		expect(changes.map(({ effect, detail }) => `${effect}: ${detail}`)).toEqual(
			[
				'unknown: the shape of "held.a.a.c" changed: text -> integer',
				'unknown: what "held.a.b" shows changed as "held.a.a" did',
				'unknown: what "held.b" shows changed as "held.a" did',
			],
		);
	});

	test("SEC-134: a type that is new, or gone, is walked once", () => {
		const without = chain(64, { c: "text" });
		(without.entities as Json).Item = { fields: { name: "text" } };
		const added = shown(
			{ value: without },
			{ value: chain(64, { c: "text" }) },
		);
		expect(added.length).toBeLessThan(80);
		expect(added.map(({ detail }) => detail).join("\n")).toContain("gained");
		const removed = shown(
			{ value: chain(64, { c: "text" }) },
			{ value: without },
		);
		expect(removed.map(({ detail }) => detail)).toEqual(
			expect.arrayContaining(["the response lost a field"]),
		);
	});

	test("SEC-134: a key masked before is told weaker on every path that shows it", () => {
		const before = chain(3, { c: "text" });
		(before.records as Record<string, Json>).R2 = {
			fields: { c: "text", d: "text" },
			sensitive: ["c"],
		};
		const after = chain(3, { c: "text", d: "text" });
		const weaker = shown({ value: before }, { value: after }).filter(
			({ effect }) => effect === "weaker",
		);
		expect(weaker.map(({ detail }) => detail)).toEqual([
			'the response shows "held.a.a.c", masked before',
			'what "held.a.b" shows changed as "held.a.a" did',
			'what "held.b" shows changed as "held.a" did',
		]);
	});
});
