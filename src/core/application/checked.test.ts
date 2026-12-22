import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import {
	Access,
	applicationOf,
	blueprintOf,
	clearableOf,
	Email,
	ExceptionLayers,
	entityOf,
	enumOf,
	exceptionOf,
	fileOf,
	Integer,
	InvalidApplicationDeclaration,
	inMemoryProvider,
	listOf,
	moneyOf,
	optionalOf,
	propertyOf,
	Route,
	recordOf,
	repositoryOf,
	StringProperty,
	Url,
	useCaseOf,
	useCasePluginOf,
	variantOf,
} from "../../index";
import { checkedUseCase } from "./checked";

// biome-ignore lint/suspicious/noExplicitAny: declarations written by hand in many shapes
type Any = any;

const Missing = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Missing",
	message: "Missing.",
});
const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Refused",
	message: "Refused.",
});
const settings = () => ({
	name: "ListKeys",
	blueprint: blueprintOf((ctx) => ({
		page: ctx.integer({ min: 1 }),
		label: optionalOf(ctx.string),
	})),
	response: blueprintOf((ctx) => ({ total: ctx.integer })),
	context: blueprintOf((ctx) => ({ workspaceId: ctx.string })),
	errors: [Missing, Refused],
	route: { method: "get" as const, path: "/keys" },
	access: {
		scopes: ["workspace:admin", "keys:read"],
		context: { workspaceId: "claims.workspaceId" as const },
	},
});
/** A class declared by hand with the settings of the base, but for `changes`. */
const written = (changes: Record<string, unknown> = {}): Any =>
	class extends (useCaseOf({ ...settings(), ...changes } as Any) as Any) {
		async execute() {
			return { total: 0 };
		}
	};
const ListKeysBase = useCaseOf(settings());

/** The keys a class is refused for; none when it passes. */
function refused(UseCase: Any, Base: Any = ListKeysBase): string[] {
	try {
		expect(checkedUseCase(UseCase, Base)).toBe(UseCase);
		return [];
	} catch (error) {
		expect(error).toBeInstanceOf(InvalidApplicationDeclaration);
		return (error as { details: { keys: string[] } }).details.keys;
	}
}

/** Whether two inputs are taken as the same. */
function sameInput(left: Record<string, Any>, right: Record<string, Any>) {
	const of = (fields: Record<string, Any>) =>
		useCaseOf({
			name: "Take",
			blueprint: blueprintOf(() => fields),
			response: blueprintOf(() => ({})),
			steps: [{ return: {} }],
		});
	return refused(of(left), of(right)).length === 0;
}

describe("checkedUseCase", () => {
	test("another route and access are refused, and the message names both (#603)", () => {
		const ListKeys = written({
			route: { method: "get", path: "/other" },
			access: { context: { workspaceId: "claims.workspaceId" } },
		});
		expect(() => checkedUseCase(ListKeys, ListKeysBase)).toThrow(
			'The class of use case "ListKeys" does not declare the same route and access as its spec.',
		);
		expect(refused(ListKeys)).toEqual(["route", "access"]);
	});

	test("each key is compared (#603)", () => {
		expect(refused(written({ route: undefined }))).toEqual(["route"]);
		expect(refused(written({ access: undefined }))).toEqual(["access"]);
		expect(
			refused(
				written({
					blueprint: blueprintOf((ctx) => ({ page: ctx.integer })),
				}),
			),
		).toEqual(["input"]);
		expect(
			refused(
				written({ response: blueprintOf((ctx) => ({ total: ctx.string })) }),
			),
		).toEqual(["response"]);
		expect(
			refused(
				written({
					context: blueprintOf((ctx) => ({
						workspaceId: ctx.string,
						userId: ctx.string,
					})),
				}),
			),
		).toEqual(["context"]);
		expect(refused(written({ errors: [Missing] }))).toEqual(["errors"]);
	});

	test("a class that extends the base passes, unless it overrides a key (#603)", () => {
		class ListKeys extends ListKeysBase {
			override async execute() {
				return { total: 0 };
			}
		}
		expect(refused(ListKeys)).toEqual([]);
		class Open extends ListKeys {
			static override readonly access = { public: true as const };
		}
		expect(refused(Open)).toEqual(["access"]);
	});

	test("a decorator that repeats the declaration passes, one that adds to it does not (#603)", () => {
		@Route("GET", "/keys")
		@Access(settings().access)
		class Repeated extends ListKeysBase {
			override async execute() {
				return { total: 0 };
			}
		}
		expect(refused(Repeated)).toEqual([]);

		const { route: _route, ...bare } = settings();
		const Bare = useCaseOf(bare);
		@Route("GET", "/keys")
		class Added extends Bare {
			override async execute() {
				return { total: 0 };
			}
		}
		expect(refused(Added, Bare)).toEqual(["route"]);
	});

	test("a declaration written again passes, whatever its order and its defaults (#603)", () => {
		expect(refused(written())).toEqual([]);
		expect(
			refused(
				written({
					errors: [Refused, Missing],
					route: { path: "/keys", method: "GET", status: 200, query: [] },
					access: {
						context: { workspaceId: "claims.workspaceId" },
						scopes: ["keys:read", "workspace:admin"],
					},
				}),
			),
		).toEqual([]);
	});

	test("no access, any caller and anyone are three declarations (#603)", () => {
		const of = (access: unknown) => written({ access });
		expect(refused(of(undefined), of({}))).toEqual(["access"]);
		expect(refused(of({}), of({ public: true }))).toEqual(["access"]);
		expect(refused(of({}), of({ scopes: [], context: {} }))).toEqual([]);
	});

	test("a class made by a plugin passes when it matches (#603)", () => {
		const Key = entityOf(blueprintOf((ctx) => ({ label: ctx.string })));
		const Keys = repositoryOf({
			entity: Key,
			actions: ["findMany", "create"],
			provider: inMemoryProvider(),
		});
		const plugin = useCasePluginOf("counted", {
			compile: (_target, options) => ({
				...settings(),
				...options,
				dependencies: { keys: Keys },
				steps: [{ return: { total: 0 } }],
			}),
		});
		expect(refused(plugin.make(Keys, {} as Any))).toEqual([]);
		expect(
			refused(
				plugin.make(Keys, { route: { method: "get", path: "/all" } } as Any),
			),
		).toEqual(["route"]);
	});

	test("what is not a use case is left for the application to refuse (#603)", () => {
		const useCases = { ListKeys: checkedUseCase({} as Any, ListKeysBase) };
		expect(() => applicationOf({ name: "keys", useCases })).toThrow(
			"useCases.ListKeys is not a use case",
		);
	});

	test("two properties are the same when they take and give the same (#603)", () => {
		const short = () => StringProperty.with({ max: 80 });
		expect(
			sameInput(
				{ a: short() },
				{ a: StringProperty.with({ max: 80, description: "Short." }) },
			),
		).toBe(true);
		expect(sameInput({ a: short() }, { a: optionalOf(short()) })).toBe(false);
		expect(sameInput({ a: short() }, { a: StringProperty })).toBe(false);
		expect(
			sameInput(
				{ a: enumOf(["x", "y"]) },
				{ a: enumOf(["y", "x"], { name: "axis" }) },
			),
		).toBe(true);
		expect(sameInput({ a: enumOf(["x"]) }, { a: enumOf(["x", "y"]) })).toBe(
			false,
		);
		const secret = propertyOf({
			name: "string",
			schema: Type.String(),
			sensitive: true,
		});
		expect(sameInput({ a: secret }, { a: StringProperty })).toBe(false);
		// A key called as an annotation is a key.
		const json = (inner: Any) =>
			propertyOf({
				name: "json",
				schema: Type.Object({ description: inner }),
			});
		expect(
			sameInput({ a: json(Type.String()) }, { a: json(Type.Number()) }),
		).toBe(false);
	});

	test("two properties with other code, or that a schema does not tell apart, differ (#603)", () => {
		const loose = propertyOf({
			name: "email",
			schema: Type.String({ format: "email", maxLength: 254 }),
		});
		expect(sameInput({ a: loose }, { a: Email })).toBe(false);
		expect(
			sameInput({ a: Email.with({ max: 80 }) }, { a: Email.with({ max: 80 }) }),
		).toBe(true);
		expect(
			sameInput(
				{ a: Url.with({ protocols: ["https:"] }) },
				{ a: Url.with({ protocols: ["http:"] }) },
			),
		).toBe(false);
		const brl = () => moneyOf({ currency: "BRL" });
		expect(sameInput({ a: brl() }, { a: brl() })).toBe(true);
		expect(sameInput({ a: brl() }, { a: moneyOf({ currency: "USD" }) })).toBe(
			false,
		);
		expect(
			sameInput({ a: fileOf({ maxBytes: 1 }) }, { a: fileOf({ maxBytes: 2 }) }),
		).toBe(false);
		const held = (schema: Type.TSchema) => propertyOf({ name: "held", schema });
		const even = Type.Refine(Type.String(), (value) => value.length % 2 === 0);
		const any = Type.Refine(Type.String(), () => true);
		expect(sameInput({ a: held(even) }, { a: held(even) })).toBe(true);
		expect(sameInput({ a: held(even) }, { a: held(any) })).toBe(false);
	});

	test("lists, blueprints and variants are compared inside, records by class (#603)", () => {
		const point = (Property: Any) =>
			blueprintOf(() => ({ x: Property, y: Integer }));
		expect(sameInput({ a: point(Integer) }, { a: point(Integer) })).toBe(true);
		expect(sameInput({ a: point(Integer) }, { a: point(StringProperty) })).toBe(
			false,
		);
		const list = (options?: Any) => listOf(point(Integer), options);
		expect(sameInput({ a: list() }, { a: list({ minItems: 0 }) })).toBe(true);
		expect(sameInput({ a: list() }, { a: list({ maxItems: 5 }) })).toBe(false);
		expect(sameInput({ a: list() }, { a: point(Integer) })).toBe(false);
		const shape = (Property: Any) =>
			variantOf("kind", { point: point(Property) });
		expect(sameInput({ a: shape(Integer) }, { a: shape(Integer) })).toBe(true);
		expect(sameInput({ a: shape(Integer) }, { a: shape(StringProperty) })).toBe(
			false,
		);
		class Address extends recordOf(point(Integer)) {}
		class Other extends recordOf(point(Integer)) {}
		expect(sameInput({ a: Address }, { a: Address })).toBe(true);
		expect(sameInput({ a: Address }, { a: optionalOf(Address) })).toBe(false);
		expect(sameInput({ a: Address }, { a: Other })).toBe(false);
	});

	test("a field that null clears is not an optional one, of any kind (#418)", () => {
		class Address extends recordOf(blueprintOf(() => ({ x: Integer }))) {}
		const fields: Any[] = [
			StringProperty,
			Address,
			listOf(StringProperty),
			blueprintOf(() => ({ x: Integer })),
			variantOf("kind", { point: blueprintOf(() => ({ x: Integer })) }),
		];
		for (const field of fields) {
			const [clearable, optional] = [clearableOf(field), optionalOf(field)];
			expect(sameInput({ a: clearable }, { a: optional })).toBe(false);
			expect(sameInput({ a: optional }, { a: clearable })).toBe(false);
			expect(sameInput({ a: clearable }, { a: clearableOf(field) })).toBe(true);
		}
		const max = (size: number) =>
			clearableOf(StringProperty.with({ max: size }) as Any);
		expect(sameInput({ a: max(5) }, { a: max(5) })).toBe(true);
		expect(sameInput({ a: max(5) }, { a: max(6) })).toBe(false);
	});

	test("a key that a record marks as sensitive is not one it does not (#603)", () => {
		const fields = () => blueprintOf((ctx) => ({ total: ctx.string }));
		class Shown extends recordOf(fields()) {}
		class Hidden extends recordOf(fields(), { sensitive: ["total"] }) {}
		const giving = (response: Any) => written({ response });
		const hidden = () => giving(Hidden.blueprint);
		expect(refused(giving(Shown.blueprint), hidden())).toEqual(["response"]);
		expect(refused(hidden(), giving(fields()))).toEqual(["response"]);
		expect(refused(hidden(), hidden())).toEqual([]);
		expect(refused(giving(Shown.blueprint), giving(fields()))).toEqual([]);
		// At any depth.
		expect(sameInput({ a: Hidden.blueprint }, { a: fields() })).toBe(false);
	});

	test("a bigint in a schema is compared by its value (#603)", () => {
		const held = (maximum: bigint) =>
			propertyOf({ name: "held", schema: Type.BigInt({ maximum }) });
		expect(sameInput({ a: held(5n) }, { a: held(5n) })).toBe(true);
		expect(sameInput({ a: held(5n) }, { a: held(6n) })).toBe(false);
	});

	test("a regular expression in a schema is compared by its source and flags (#603)", () => {
		const held = (pattern: RegExp) =>
			propertyOf({ name: "held", schema: Type.String({ pattern }) });
		expect(sameInput({ a: held(/^a/) }, { a: held(/^a/) })).toBe(true);
		expect(sameInput({ a: held(/^a/) }, { a: held(/^b/) })).toBe(false);
		expect(sameInput({ a: held(/^a/) }, { a: held(/^a/i) })).toBe(false);
	});

	test("a list response is compared as a list (#603)", () => {
		const item = () => blueprintOf((ctx) => ({ label: ctx.string }));
		const Listed = written({ response: listOf(item()) });
		expect(refused(written({ response: listOf(item()) }), Listed)).toEqual([]);
		expect(refused(written({ response: item() }), Listed)).toEqual([
			"response",
		]);
	});
});
