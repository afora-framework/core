import { afterEach, describe, expect, test } from "bun:test";
import { Type } from "typebox";
import {
	blueprintOf,
	jsonOf,
	listOf,
	propertyOf,
	ReservedBlueprintKey,
	recordOf,
} from "../../index";
import { setSpecializedParse } from "./parse";

const polluted = Object.prototype as unknown as Record<string, unknown>;
const pollutedArray = Array.prototype as unknown as Record<string, unknown>;

afterEach(() => {
	delete polluted.role;
	delete polluted.name;
	delete polluted.zip;
	delete polluted.kind;
	delete pollutedArray[0];
});

/** Runs `check` with the specialized paths of the parse on, then off. */
function bothPaths(check: () => void): void {
	check();
	const was = setSpecializedParse(false);
	try {
		check();
	} finally {
		setSpecializedParse(was);
	}
}

/** The value of a parse result, or `undefined` when it has issues. */
function parsedValue<Value>(
	result: { readonly value?: Value } | object,
): Value | undefined {
	return (result as { readonly value?: Value }).value;
}

describe("SEC-14: values of object-typed properties", () => {
	const Settings = jsonOf({
		schema: Type.Object(
			{
				role: Type.Union([Type.Literal("user"), Type.Literal("guest")]),
				tags: Type.Optional(Type.Array(Type.String())),
			},
			{ additionalProperties: false },
		),
	});
	class Account extends recordOf(
		blueprintOf((ctx) => ({
			name: ctx.text,
			settings: Settings,
			data: ctx.optional.json,
		})),
	) {}

	test("SEC-14: a record keeps a frozen copy, not the caller's object", () => {
		const input = {
			name: "n",
			settings: { role: "user" as const, tags: ["a"] },
			data: { nested: { list: [1, { deep: true }] } },
		};
		const account = new Account(input);
		expect(account.settings).not.toBe(input.settings);
		expect(Object.isFrozen(account.settings)).toBe(true);
		expect(Object.isFrozen(account.settings.tags)).toBe(true);
		expect(Object.isFrozen(account.data)).toBe(true);
		const data = account.data as { nested: { list: unknown[] } };
		expect(Object.isFrozen(data.nested.list[1])).toBe(true);

		(input.settings as { role: string }).role = "admin";
		input.settings.tags.push("b");
		(input.data.nested.list[1] as { deep: boolean }).deep = false;
		expect(account.settings).toEqual({ role: "user", tags: ["a"] });
		expect(account.toJSON().settings).toEqual({ role: "user", tags: ["a"] });
		expect(data.nested.list[1]).toEqual({ deep: true });
		expect(() => {
			(account.settings as { role: string }).role = "admin";
		}).toThrow();
	});

	test("SEC-14: through every path of the parse", () => {
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				const settings = { role: "guest" as const };
				const account = parsedValue(Account.safeParse({ name: "n", settings }));
				expect(account?.settings).not.toBe(settings);
				expect(Object.isFrozen(account?.settings)).toBe(true);
			}
		});
	});

	test("SEC-14: a blueprint hands back the caller's value, unfrozen", () => {
		const shape = blueprintOf((ctx) => ({ data: ctx.json }));
		const data = { a: 1 };
		const parsed = parsedValue(shape.safeParse({ data })) as { data: unknown };
		expect(parsed.data).toBe(data);
		expect(Object.isFrozen(data)).toBe(false);
	});
});

describe("SEC-15: inherited values", () => {
	const Address = blueprintOf((ctx) => ({
		city: ctx.text,
		zip: ctx.optionalOf(ctx.text),
	}));
	class User extends recordOf(
		blueprintOf((ctx) => ({
			name: ctx.text,
			role: ctx.optionalOf(ctx.text),
			address: Address,
			tags: ctx.list.text,
		})),
	) {}
	const base = () => ({ name: "a", address: { city: "x" }, tags: [] });

	test("SEC-15: a polluted Object.prototype does not fill an optional key", () => {
		polluted.role = "admin";
		polluted.zip = "polluted";
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				const user = new User(base());
				expect(user.role).toBeUndefined();
				expect(Object.hasOwn(user.address, "zip")).toBe(false);
				expect(user.toJSON()).toEqual({
					name: "a",
					address: { city: "x" },
					tags: [],
				});
			}
		});
	});

	test("SEC-15: a polluted Object.prototype does not fill a required key", () => {
		polluted.name = "admin";
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				const { name: _name, ...rest } = base();
				const result = User.safeParse(rest);
				expect(result.issues?.map((issue) => issue.path)).toEqual([["name"]]);
			}
		});
	});

	test("SEC-15: the whole check of a blueprint of properties", () => {
		const Flat = blueprintOf((ctx) => ({
			name: ctx.string,
			role: ctx.optional.string,
		}));
		polluted.role = "admin";
		polluted.name = "admin";
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				expect(parsedValue(Flat.safeParse({ name: "a" }))).toEqual({
					name: "a",
				});
				expect(Flat.safeParse({}).issues?.[0]?.path).toEqual(["name"]);
			}
		});
	});

	test("SEC-15: a polluted Array.prototype does not fill a hole of a list", () => {
		pollutedArray[0] = "polluted";
		bothPaths(() => {
			// biome-ignore lint/suspicious/noSparseArray: the hole is the test
			const result = User.safeParse({ ...base(), tags: [, "b"] });
			expect(result.issues?.[0]?.path).toEqual(["tags", 0]);
		});
	});

	test("SEC-15: a polluted Object.prototype does not choose a variant", () => {
		const Shape = blueprintOf((ctx) => ({
			shape: ctx.variantOf("kind", {
				circle: blueprintOf((c) => ({ r: c.number })),
			}),
		}));
		polluted.kind = "circle";
		bothPaths(() => {
			expect(Shape.safeParse({ shape: { r: 1 } }).issues?.[0]?.path).toEqual([
				"shape",
				"kind",
			]);
		});
	});

	test("SEC-15: a key named after a built-in member is absent when not own", () => {
		const Shape = blueprintOf((ctx) => ({
			toString: ctx.optional.string,
			valueOf: ctx.optional.string,
		}));
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				const empty: unknown = parsedValue(Shape.safeParse({}));
				expect(empty).toEqual({});
				const own: unknown = parsedValue(Shape.safeParse({ toString: "a" }));
				expect(own).toEqual({ toString: "a" });
			}
		});
	});

	test("SEC-15: own values equal to the inherited ones are kept", () => {
		polluted.role = "admin";
		bothPaths(() => {
			const user = new User({ ...base(), role: "admin" });
			expect(user.role).toBe("admin");
		});
	});

	test("SEC-15: a class instance with prototype getters is still accepted", () => {
		class Input {
			get name() {
				return "g";
			}
			get role() {
				return "editor";
			}
			address = { city: "x" };
			tags = [];
		}
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				const user = new User(new Input() as never);
				expect(user.name).toBe("g");
				expect(user.role).toBe("editor");
			}
		});
		const Flat = blueprintOf((ctx) => ({ name: ctx.string }));
		class Named {
			get name() {
				return "n";
			}
		}
		for (let index = 0; index < 20; index++) {
			expect(parsedValue(Flat.safeParse(new Named()))).toEqual({ name: "n" });
		}
	});
});

describe("SEC-16: prototype keys of a blueprint", () => {
	test("SEC-16: __proto__, constructor and prototype are reserved", () => {
		const Inner = blueprintOf((ctx) => ({
			isAdmin: ctx.optionalOf(ctx.boolean),
		}));
		for (const key of ["__proto__", "constructor", "prototype"]) {
			expect(() =>
				// biome-ignore lint/suspicious/noExplicitAny: a key the types reject
				blueprintOf((ctx: any) => ({ [key]: Inner, name: ctx.text })),
			).toThrow(ReservedBlueprintKey);
			expect(() =>
				// biome-ignore lint/suspicious/noExplicitAny: a key the types reject
				blueprintOf((ctx: any) => ({ [key]: ctx.text })),
			).toThrow(ReservedBlueprintKey);
		}
		const Named = blueprintOf((ctx) => ({ name: ctx.text }));
		// biome-ignore lint/suspicious/noExplicitAny: a key the types reject
		const Proto = { ["__proto__"]: Inner } as any;
		expect(() =>
			Named.join(
				// biome-ignore lint/suspicious/noExplicitAny: forged to skip the declaration check
				{ ...Named, properties: Proto } as any,
			),
		).toThrow(ReservedBlueprintKey);
	});

	test("SEC-16: an input __proto__ key never sets the prototype", () => {
		const Shape = blueprintOf((ctx) => ({ name: ctx.text }));
		const result = Shape.safeParse(
			JSON.parse('{"__proto__":{"isAdmin":true},"name":"x"}'),
		);
		expect(result.issues?.[0]?.code).toBe("undeclared_key");
	});
});

describe("SEC-27: values too deep for a recursive schema", () => {
	const Node = Type.Cyclic(
		{ Node: Type.Object({ children: Type.Array(Type.Ref("Node")) }) },
		"Node",
	);
	const Tree = propertyOf({ name: "tree", schema: Node });
	const Menu = blueprintOf((ctx) => ({ title: ctx.string, tree: Tree }));
	const deep = (depth: number): unknown =>
		JSON.parse(
			`${'{"children":['.repeat(depth)}{"children":[]}${"]}".repeat(depth)}`,
		);

	test("SEC-27: safeParse and ~standard.validate give issues, after many parses too", async () => {
		const body = { title: "m", tree: deep(50000) };
		const first = Menu.safeParse(body);
		expect(first.issues?.[0]?.path).toEqual(["tree"]);
		for (let index = 0; index < 20; index++) {
			expect(
				Menu.safeParse({ title: "m", tree: { children: [] } }).issues,
			).toBeUndefined();
		}
		const later = Menu.safeParse(body);
		expect(later.issues?.[0]?.path).toEqual(["tree"]);
		const validated = await Menu["~standard"].validate(body);
		expect(
			(validated as { readonly issues?: readonly unknown[] }).issues?.length,
		).toBeGreaterThan(0);
		expect(
			Menu.safeParse({ title: "m", tree: deep(10) }).issues,
		).toBeUndefined();
	});
});

describe("SEC-50: a parse collects a bounded number of issues", () => {
	const MAX = 100;
	const Tags = blueprintOf((ctx) => ({ tags: listOf(ctx.string) }));
	const many = { tags: Array.from({ length: 20_000 }, () => 0) };

	test("SEC-50: safeParse gives the first issues of a long invalid list", () => {
		bothPaths(() => {
			const result = Tags.safeParse(many);
			expect(result.issues).toHaveLength(MAX);
			expect(result.issues?.[0]?.path).toEqual(["tags", 0]);
			expect(result.issues?.at(-1)?.path).toEqual(["tags", MAX - 1]);
		});
	});

	test("SEC-50: ~standard.validate and a record give the same bound", async () => {
		const result = await Tags["~standard"].validate(many);
		expect("issues" in result && result.issues).toHaveLength(MAX);
		class Tagged extends recordOf(Tags) {}
		expect(Tagged.safeParse(many).issues).toHaveLength(MAX);
	});

	test("SEC-50: undeclared keys are bounded too", () => {
		bothPaths(() => {
			const value: Record<string, unknown> = { tags: [] };
			for (let index = 0; index < 20_000; index++) value[`k${index}`] = 0;
			expect(Tags.safeParse(value).issues).toHaveLength(MAX);
		});
	});

	test("SEC-50: a value with fewer issues keeps every one", () => {
		bothPaths(() => {
			const result = Tags.safeParse({ tags: [0, "a", 1, 2] });
			expect(result.issues?.map((issue) => issue.path)).toEqual([
				["tags", 0],
				["tags", 2],
				["tags", 3],
			]);
		});
	});
});

describe("SEC-52: depth of the values a record keeps", () => {
	const Meta = propertyOf({ name: "meta", schema: Type.Unknown() });
	const Plain = recordOf(
		blueprintOf((ctx) => ({ title: ctx.string, meta: Meta })),
		{ change: ["meta"] },
	);
	const Secret = recordOf(
		blueprintOf((ctx) => ({ title: ctx.string, meta: Meta })),
		{ sensitive: ["meta"] },
	);
	const deep = (depth: number): unknown =>
		JSON.parse("[".repeat(depth) + "]".repeat(depth));

	test("SEC-52: a value nested deeper than 1000 is an issue at the key, on every path", () => {
		bothPaths(() => {
			for (const Record of [Plain, Secret]) {
				for (let index = 0; index < 20; index++) {
					for (const depth of [1001, 5000, 50000]) {
						const started = performance.now();
						const issue = Record.safeParse({ title: "t", meta: deep(depth) })
							.issues?.[0];
						expect(performance.now() - started).toBeLessThan(100);
						expect(issue?.message).toBe("is nested too deeply");
						expect(issue?.path).toEqual(["meta"]);
					}
					expect(
						Record.safeParse({ title: "t", meta: { a: [1] } }).issues,
					).toBeUndefined();
				}
			}
		});
		const kept = new Plain({ title: "t", meta: [] });
		expect(() => kept.change.meta(deep(5000))).toThrow("is nested too deeply");
		expect(() => new Plain({ title: "t", meta: deep(5000) })).toThrow(
			"is nested too deeply",
		);
	});

	test("SEC-52: a value at the limit is kept and can be output", () => {
		for (const Record of [Plain, Secret]) {
			const result = Record.safeParse({ title: "t", meta: deep(1000) });
			const value = parsedValue<{ toJSON(): unknown }>(result);
			if (!value) throw new Error("expected the value to be kept");
			expect(() => value.toJSON()).not.toThrow();
			expect(() => JSON.stringify(value)).not.toThrow();
		}
	});

	test("SEC-52: a sensitive key masks a deep object of any kind without throwing", () => {
		class Box {
			constructor(readonly inner: unknown) {}
		}
		let box: unknown = 1;
		for (let index = 0; index < 50000; index++) box = new Box(box);
		const result = Secret.safeParse({ title: "t", meta: box });
		const value = parsedValue<{ toJSON(): { meta: unknown } }>(result);
		if (!value) throw new Error("expected the value to be kept");
		expect(() => JSON.stringify(value.toJSON())).not.toThrow();
	});
});

describe("the prototype defense at depth and in variants (#169)", () => {
	// Six levels, each with a handler (`ctx.text` trims), so the general path;
	// the leaf has only properties, so the specialized and whole paths.
	const Leaf = blueprintOf((ctx) => ({
		count: ctx.integer,
		role: ctx.optionalOf(ctx.string),
		toString: ctx.optional.string,
	}));
	type Level = { name: unknown; child?: Level; [key: string]: unknown };
	// biome-ignore lint/suspicious/noExplicitAny: each level has its own type
	let Deep: any = blueprintOf((ctx) => ({
		name: ctx.text,
		role: ctx.optionalOf(ctx.string),
		leaf: Leaf,
	}));
	for (let depth = 1; depth < 6; depth++) {
		const child = Deep;
		Deep = blueprintOf((ctx) => ({
			name: ctx.text,
			kind: ctx.optionalOf(ctx.string),
			child,
		}));
	}
	const Event = blueprintOf((ctx) => ({
		events: ctx.listOf(
			ctx.variantOf("type", {
				click: blueprintOf((c) => ({
					x: c.integer,
					role: c.optionalOf(c.string),
				})),
				view: blueprintOf((c) => ({
					url: c.text,
					valueOf: c.optional.string,
					zip: c.optionalOf(c.string),
				})),
			}),
		),
	}));

	/** A valid value of `Deep`, made by `object` (`{}` or `Object.create(null)`). */
	const deepValue = (object: () => Level = () => ({}) as Level): Level => {
		const leaf = Object.assign(object(), { count: 1 });
		let level: Level = Object.assign(object(), { name: " l6 ", leaf });
		for (let depth = 1; depth < 6; depth++) {
			level = Object.assign(object(), {
				name: ` l${6 - depth} `,
				child: level,
			});
		}
		return level;
	};
	/** The value at `depth` (0 is the root) of a value of `Deep`. */
	const at = (value: Level, depth: number): Level => {
		let level = value;
		for (let index = 0; index < depth; index++) level = level.child as Level;
		return level;
	};
	const events = () => ({
		events: [
			{ type: "click", x: 1 },
			{ type: "view", url: " u " },
		],
	});

	/** Parses enough values for every path to be made (`COMPILE_AFTER` and more). */
	const warm = () => {
		for (let index = 0; index < 20; index++) {
			expect(Deep.safeParse(deepValue()).issues).toBeUndefined();
			expect(Event.safeParse(events()).issues).toBeUndefined();
			expect(Leaf.safeParse({ count: 1 }).issues).toBeUndefined();
		}
	};

	test("a key added to Object.prototype after many parses fills nothing, at any depth (#169)", () => {
		bothPaths(() => {
			warm();
			polluted.role = "admin";
			polluted.kind = "polluted";
			polluted.zip = "polluted";
			polluted.name = "admin";
			try {
				for (let index = 0; index < 20; index++) {
					const parsed = parsedValue<Level>(Deep.safeParse(deepValue()));
					expect(parsed).toBeDefined();
					for (let depth = 0; depth < 6; depth++) {
						expect(Object.hasOwn(at(parsed as Level, depth), "kind")).toBe(
							false,
						);
					}
					const last = at(parsed as Level, 5);
					expect(Object.hasOwn(last, "role")).toBe(false);
					expect(Object.hasOwn(last.leaf as object, "role")).toBe(false);
					expect(Leaf.safeParse({ count: 1 }).issues).toBeUndefined();
					expect(
						Object.hasOwn(
							parsedValue<object>(Leaf.safeParse({ count: 1 })) as object,
							"role",
						),
					).toBe(false);

					// A required key the input lacks, at depth 3.
					const missing = deepValue();
					delete (at(missing, 3) as { name?: unknown }).name;
					expect(
						Deep.safeParse(missing).issues?.map(
							(issue: { path: unknown }) => issue.path,
						),
					).toEqual([["child", "child", "child", "name"]]);

					// In a variant, in a list.
					const parsedEvents = parsedValue<{ events: object[] }>(
						Event.safeParse(events()),
					);
					expect(parsedEvents).toEqual({
						events: [
							{ type: "click", x: 1 },
							{ type: "view", url: "u" },
						],
					});
				}
			} finally {
				delete polluted.role;
				delete polluted.kind;
				delete polluted.zip;
				delete polluted.name;
			}
			// Once clean again, own values are read as before.
			const own = deepValue();
			at(own, 5).role = "editor";
			expect(at(parsedValue<Level>(Deep.safeParse(own)) as Level, 5).role).toBe(
				"editor",
			);
		});
	});

	test("own values equal to the polluted ones are kept, at depth and in variants (#169)", () => {
		polluted.role = "admin";
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				const value = deepValue();
				at(value, 5).role = "admin";
				(at(value, 5).leaf as Level).role = "admin";
				const parsed = parsedValue<Level>(Deep.safeParse(value)) as Level;
				expect(at(parsed, 5).role).toBe("admin");
				expect((at(parsed, 5).leaf as Level).role).toBe("admin");
				expect(
					Event.safeParse({ events: [{ type: "click", x: 1, role: "admin" }] }),
				).toEqual({
					value: { events: [{ type: "click", x: 1, role: "admin" }] },
				});
			}
		});
	});

	test("a key named after a built-in member is absent unless own, at depth and in variants (#169)", () => {
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				const parsed = parsedValue<Level>(Deep.safeParse(deepValue())) as Level;
				expect(Object.hasOwn(at(parsed, 5).leaf as object, "toString")).toBe(
					false,
				);
				const own = deepValue();
				(at(own, 5).leaf as Level).toString = "own" as never;
				expect(
					(
						at(parsedValue<Level>(Deep.safeParse(own)) as Level, 5)
							.leaf as Record<string, unknown>
					).toString as unknown,
				).toBe("own");
				expect(parsedValue<unknown>(Event.safeParse(events()))).toEqual({
					events: [
						{ type: "click", x: 1 },
						{ type: "view", url: "u" },
					],
				});
				expect(
					parsedValue(
						Event.safeParse({
							events: [{ type: "view", url: "u", valueOf: "own" }],
						}),
					),
				).toEqual({ events: [{ type: "view", url: "u", valueOf: "own" }] });
			}
		});
	});

	test("objects without a prototype are read as plain ones, at depth (#169)", () => {
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				expect(Deep.safeParse(deepValue(() => Object.create(null)))).toEqual(
					Deep.safeParse(deepValue()),
				);
				const event = Object.assign(Object.create(null), {
					type: "click",
					x: 1,
				});
				expect(parsedValue(Event.safeParse({ events: [event] }))).toEqual({
					events: [{ type: "click", x: 1 }],
				});
			}
		});
	});

	test("__proto__ and constructor keys of the input are undeclared, at depth and in variants (#169)", () => {
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				for (const key of ["__proto__", "constructor"]) {
					const value = JSON.parse(JSON.stringify(deepValue()));
					Object.defineProperty(at(value, 4), key, {
						value: { isAdmin: true },
						enumerable: true,
						writable: true,
						configurable: true,
					});
					const result = Deep.safeParse(value);
					expect(
						result.issues?.map((issue: { code: string; path: unknown }) => [
							issue.code,
							issue.path,
						]),
					).toEqual([
						["undeclared_key", ["child", "child", "child", "child", key]],
					]);

					const event = JSON.parse(
						`{"type":"click","x":1,${JSON.stringify(key)}:{"isAdmin":true}}`,
					);
					expect(
						Event.safeParse({ events: [event] }).issues?.map(
							(issue) => issue.path,
						),
					).toEqual([["events", 0, key]]);
					const leaf = JSON.parse(
						`{"count":1,${JSON.stringify(key)}:{"isAdmin":true}}`,
					);
					expect(Leaf.safeParse(leaf).issues?.[0]?.path).toEqual([key]);
				}
				expect(({} as { isAdmin?: unknown }).isAdmin).toBeUndefined();
			}
		});
	});

	test("a collection sent to the general path once warm reads keys as before, with records and lists (#169)", () => {
		class Person extends recordOf(
			blueprintOf((ctx) => ({
				name: ctx.text,
				role: ctx.optionalOf(ctx.string),
			})),
		) {}
		// A record and a list among its fields: neither a whole check nor
		// parsers, so the general path only once warm.
		const Holder = blueprintOf((ctx) => ({
			kind: ctx.optionalOf(ctx.string),
			person: Person,
			leaves: listOf(Leaf),
			toString: ctx.optional.string,
		}));
		const valid = () => ({ person: { name: " p " }, leaves: [{ count: 1 }] });
		const pathsOf = (result: object) =>
			(
				result as { issues?: { code: string; path: readonly unknown[] }[] }
			).issues?.map((issue) => [issue.code, [...issue.path]]);
		class Getter {
			get kind() {
				return "got";
			}
		}
		for (let index = 0; index < 20; index++) {
			expect(Holder.safeParse(valid()).issues).toBeUndefined();
		}
		bothPaths(() => {
			for (let index = 0; index < 20; index++) {
				// A value from another prototype than Object.prototype is the input's own.
				const inherited = Object.assign(
					Object.create({ kind: "inh" }),
					valid(),
				);
				expect(
					parsedValue<{ kind?: string }>(Holder.safeParse(inherited))?.kind,
				).toBe("inh");
				const getter = Object.assign(new Getter(), valid());
				expect(
					parsedValue<{ kind?: string }>(Holder.safeParse(getter))?.kind,
				).toBe("got");
				// A built-in member name is absent unless own.
				const parsed = parsedValue<object>(Holder.safeParse(valid())) as object;
				expect(Object.hasOwn(parsed, "toString")).toBe(false);
				expect(Object.keys(parsed)).toEqual(["person", "leaves"]);
				// Unknown keys first, then each field, in order.
				expect(
					pathsOf(Holder.safeParse({ extra: 1, leaves: [{}, { count: "1" }] })),
				).toEqual([
					["undeclared_key", ["extra"]],
					["required", ["person"]],
					["required", ["leaves", 0, "count"]],
					["invalid_value", ["leaves", 1, "count"]],
				]);

				polluted.kind = "polluted";
				polluted.role = "admin";
				polluted.name = "admin";
				try {
					const clean = parsedValue<{ person: Person }>(
						Holder.safeParse(valid()),
					) as { person: Person };
					expect(Object.hasOwn(clean, "kind")).toBe(false);
					expect(clean.person.toJSON()).toEqual({ name: "p" });
					expect(pathsOf(Holder.safeParse({ person: {}, leaves: [] }))).toEqual(
						[["required", ["person", "name"]]],
					);
					expect(
						pathsOf(
							Holder.safeParse(
								Object.assign(Object.create(null), { leaves: [] }),
							),
						),
					).toEqual([["required", ["person"]]]);
				} finally {
					delete polluted.kind;
					delete polluted.role;
					delete polluted.name;
				}
			}
		});
	});
});
