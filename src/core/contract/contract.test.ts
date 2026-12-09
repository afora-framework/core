import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	type ContractInput,
	type ContractMethod,
	type ContractPath,
	type ContractResponse,
	commandOf,
	contractOf,
	ExceptionLayers,
	exceptionOf,
	InvalidContractDeclaration,
	InvalidUseCaseDeclaration,
	implementationOf,
	isContract,
	listOf,
	openapi,
	outputOf,
	useCaseOf,
} from "../../index";

const NotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NotFound",
	message: "No such item.",
});
const Item = blueprintOf((ctx) => ({ id: ctx.string, title: ctx.text }));
const settings = {
	name: "GetItem",
	description: "One item.",
	tags: ["items"],
	errors: [NotFound],
	route: { method: "GET", path: "/items/{id}", query: ["full"] },
	blueprint: blueprintOf((ctx) => ({ id: ctx.string, full: ctx.boolean })),
	response: blueprintOf(() => ({ item: Item })),
} as const;
const GetItemContract = contractOf(settings);

const reasonOf = (run: () => unknown): string => {
	try {
		run();
	} catch (error) {
		return (error as { details: { reason: string } }).details.reason;
	}
	throw new Error("did not throw");
};

describe("contractOf", () => {
	test("gives the frozen public part of a use case, the method in lower case", () => {
		expect(isContract(GetItemContract)).toBe(true);
		expect(isContract(settings)).toBe(false);
		// A copy is the inline settings of useCaseOf, not a contract.
		expect(isContract({ ...GetItemContract })).toBe(false);
		expect(Object.isFrozen(GetItemContract)).toBe(true);
		expect(GetItemContract.name).toBe("GetItem");
		expect(GetItemContract.blueprint).toBe(settings.blueprint);
		expect(GetItemContract.response).toBe(settings.response);
		expect(GetItemContract.route).toEqual({
			method: "get",
			path: "/items/{id}",
			query: ["full"],
		});
		expect(GetItemContract.errors).toEqual([NotFound]);
		expect(GetItemContract.tags).toEqual(["items"]);
		expect(GetItemContract.deprecated).toBe(false);
		const Bare = contractOf({
			name: "Bare",
			blueprint: Item,
			response: listOf(Item),
		});
		expect(Bare.route).toBeUndefined();
		expect(Bare.description).toBeUndefined();
	});

	test("types the input, the response, the method and the path", () => {
		type C = typeof GetItemContract;
		expectTypeOf<ContractInput<C>>().toEqualTypeOf<{
			id: string;
			full: boolean;
		}>();
		expectTypeOf<ContractResponse<C>>().toEqualTypeOf<{
			item: { id: string; title: string };
		}>();
		expectTypeOf<ContractMethod<C>>().toEqualTypeOf<"get">();
		expectTypeOf<ContractPath<C>>().toEqualTypeOf<"/items/{id}">();
		const Bare = contractOf({ name: "Bare", blueprint: Item, response: Item });
		expectTypeOf<ContractMethod<typeof Bare>>().toEqualTypeOf<undefined>();
	});

	test("checks what useCaseOf checks", () => {
		const declare = (patch: object) => () =>
			contractOf({ ...settings, ...patch } as never);
		expect(declare({ name: "" })).toThrow(InvalidContractDeclaration);
		expect(declare({ blueprint: {} })).toThrow(InvalidContractDeclaration);
		expect(declare({ response: undefined })).toThrow(
			InvalidContractDeclaration,
		);
		expect(reasonOf(declare({ tags: ["a", "a"] }))).toContain("tags");
		expect(reasonOf(declare({ errors: [Error] }))).toContain("errors");
		expect(reasonOf(declare({ description: 1 }))).toContain("description");
		expect(reasonOf(declare({ deprecated: "yes" }))).toContain("deprecated");
		expect(
			reasonOf(declare({ route: { method: "get", path: "/items/{nope}" } })),
		).toContain('"nope"');
		expect(reasonOf(declare({ dependencies: {} }))).toContain(
			'no setting "dependencies"',
		);
		const error = (() => {
			try {
				declare({ name: "" })();
			} catch (caught) {
				return caught as { layer: string };
			}
		})();
		expect(error?.layer).toBe(ExceptionLayers.UseCase);
	});
});

describe("implementationOf(contract, settings)", () => {
	const items = new Map([["1", { id: "1", title: "First" }]]);

	class FromContract extends implementationOf(GetItemContract) {
		override async execute() {
			const item = items.get(this.input.id);
			if (!item) throw new NotFound({ source: "GetItem" });
			return { item };
		}
	}
	class Inline extends useCaseOf(settings) {
		override async execute() {
			const item = items.get(this.input.id);
			if (!item) throw new NotFound({ source: "GetItem" });
			return { item };
		}
	}

	test("carries what the contract declares, as a use case declared inline", () => {
		for (const key of [
			"useCaseName",
			"blueprint",
			"response",
			"route",
			"description",
			"tags",
			"deprecated",
			"errors",
			"dependencies",
			"context",
			"access",
		] as const) {
			expect(FromContract[key]).toEqual(Inline[key] as never);
		}
		expect(Object.getPrototypeOf(FromContract).name).toBe("GetItem");
	});

	test("runs, is described and documented as the inline one", async () => {
		const value = await FromContract.run({ id: "1", full: true });
		expect(value).toEqual({ item: { id: "1", title: "First" } });
		expectTypeOf(value).toEqualTypeOf<{
			item: { id: string; title: string };
		}>();
		const describe = (UseCase: typeof FromContract | typeof Inline) =>
			applicationOf({
				name: "shop",
				useCases: { GetItem: UseCase },
				exceptions: { NotFound },
			}).describe().useCases;
		expect(describe(FromContract)).toEqual(describe(Inline));
		const document = (UseCase: typeof FromContract | typeof Inline) =>
			outputOf({
				name: "Api",
				commands: [commandOf({ name: "Items", useCases: { get: UseCase } })],
				pipe: [openapi({ info: { title: "Shop", version: "1.0.0" } })],
			}).build();
		expect(document(FromContract)).toEqual(document(Inline));
	});

	test("takes dependencies, context, access and steps", async () => {
		const Echo = contractOf({
			name: "Echo",
			blueprint: blueprintOf((ctx) => ({ text: ctx.text })),
			response: blueprintOf((ctx) => ({ text: ctx.text, by: ctx.text })),
		});
		const Caller = blueprintOf((ctx) => ({ user: ctx.text }));
		class EchoIt extends implementationOf(Echo, {
			dependencies: { GetItem: FromContract },
			context: Caller,
		}) {
			override async execute() {
				return { text: this.input.text, by: this.context.user };
			}
		}
		expect(EchoIt.dependencies).toEqual({ GetItem: FromContract });
		expect(
			await EchoIt.run({ text: "hi" }, { context: { user: "ana" } }),
		).toEqual({ text: "hi", by: "ana" });

		const Stepped = implementationOf(Echo, {
			steps: [{ return: { text: "$input.text", by: "steps" } }],
		});
		expect(await Stepped.run({ text: "yo" })).toEqual({
			text: "yo",
			by: "steps",
		});
	});

	test("refuses settings that repeat the contract, or none", () => {
		const reason = reasonOf(() =>
			implementationOf(GetItemContract, { name: "Other" } as never),
		);
		expect(reason).toContain('"name"');
		expect(() =>
			implementationOf(GetItemContract, { route: {} } as never),
		).toThrow(InvalidUseCaseDeclaration);
		expect(() =>
			implementationOf(GetItemContract, "settings" as never),
		).toThrow(InvalidUseCaseDeclaration);
		expect(() => implementationOf(settings as never)).toThrow(
			InvalidUseCaseDeclaration,
		);
	});
});
