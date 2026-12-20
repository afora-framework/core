import { describe, expect, test } from "bun:test";
import {
	Access,
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	InvalidOutputStage,
	InvalidUseCaseDeclaration,
	outputOf,
	type Principal,
	repositoryOf,
	useCaseOf,
} from "../../index";

const Empty = blueprintOf(() => ({}));
const NotAllowed = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NotAllowed",
	message: "Not allowed.",
});
const Context = blueprintOf((ctx) => ({ projectId: ctx.optional.string }));
const write = {
	scopes: ["entries:write"],
	tenant: { context: "projectId" },
} as const;

/** The name of what `run` rejects with and its reason, or `"ok"`. */
const outcome = async (run: () => Promise<unknown>) => {
	try {
		await run();
		return "ok";
	} catch (error) {
		const { name, details } = error as {
			name: string;
			details?: { reason?: string };
		};
		return details?.reason === undefined ? name : `${name}:${details.reason}`;
	}
};

class Write extends useCaseOf({
	name: "Write",
	blueprint: Empty,
	response: Empty,
	context: Context,
	access: write,
}) {
	override async execute() {
		return {};
	}
}
const callerOf =
	(UseCase: unknown, context?: unknown) =>
	(principal: unknown, given: unknown) => {
		const command = commandOf({
			name: "C",
			...(context === undefined ? {} : { context }),
			useCases: { op: UseCase },
		} as never);
		const [operation] = outputOf({
			name: "O",
			commands: [command] as never,
		}).operations;
		return outcome(
			async () =>
				operation?.invoke({}, { principal, context: given } as never) as never,
		);
	};
const call = callerOf(Write);
const editor: Principal = {
	subject: "ana",
	scopes: [],
	tenants: { a: ["entries:write"], b: ["entries:read"] },
};
const admin: Principal = { subject: "root", scopes: ["entries:write"] };

describe("access checked per tenant", () => {
	test("the same caller is allowed in one tenant and refused in another (#363)", async () => {
		expect(await call(editor, { projectId: "a" })).toBe("ok");
		expect(await call(editor, { projectId: "b" })).toBe("Forbidden:scope");
		expect(await call(editor, { projectId: "c" })).toBe("Forbidden:scope");
		expect(await call(undefined, { projectId: "a" })).toBe("Unauthenticated");
	});

	test("scopes held everywhere apply in every tenant, and add to those of the tenant (#363)", async () => {
		expect(await call(admin, { projectId: "a" })).toBe("ok");
		expect(await call(admin, { projectId: "new" })).toBe("ok");
		const both = callerOf(
			class extends useCaseOf({
				name: "Both",
				blueprint: Empty,
				response: Empty,
				context: Context,
				access: { ...write, scopes: ["entries:read", "entries:write"] },
			}) {
				override async execute() {
					return {};
				}
			},
		);
		const mixed = { ...editor, scopes: ["entries:read"] };
		expect(await both(mixed, { projectId: "a" })).toBe("ok");
		expect(await both(editor, { projectId: "a" })).toBe("Forbidden:scope");
	});

	test("a call that names no tenant is refused, whatever the caller holds (#363)", async () => {
		for (const principal of [editor, admin]) {
			for (const context of [undefined, null, {}, { projectId: "" }]) {
				expect(await call(principal, context)).toBe("Forbidden:tenant");
			}
			expect(await call(principal, { projectId: { a: 1 } })).toBe(
				"Forbidden:tenant",
			);
		}
	});

	test("a tenant is looked up among the own keys of tenants (#363)", async () => {
		for (const projectId of ["__proto__", "constructor", "toString"]) {
			expect(await call(editor, { projectId })).toBe("Forbidden:scope");
		}
		const inherited = {
			...editor,
			tenants: Object.create({ a: ["entries:write"] }),
		};
		expect(await call(inherited, { projectId: "a" })).toBe("Forbidden:scope");
	});

	test("tenants of another shape hold nothing (#363)", async () => {
		for (const tenants of [
			null,
			"a",
			[["entries:write"]],
			{ a: "entries:write", 0: "entries:write" },
			new Map([["a", ["entries:write"]]]),
		]) {
			for (const projectId of ["a", "0"]) {
				expect(await call({ ...editor, tenants }, { projectId })).toBe(
					"Forbidden:scope",
				);
			}
		}
	});

	test("the tenant access.context fills is the one checked, not what was sent (#363)", async () => {
		const filled = callerOf(
			class extends useCaseOf({
				name: "Filled",
				blueprint: Empty,
				response: Empty,
				context: Context,
				access: { ...write, context: { projectId: "claims.project" } },
			}) {
				override async execute() {
					return {};
				}
			},
		);
		const of = (project: string) => ({ ...editor, claims: { project } });
		expect(await filled(of("a"), { projectId: "b" })).toBe("ok");
		expect(await filled(of("b"), { projectId: "a" })).toBe("Forbidden:scope");
		expect(await filled(editor, { projectId: "a" })).toBe("Forbidden:tenant");
	});

	test("a number names the tenant of its text (#363)", async () => {
		const numbered = callerOf(
			class extends useCaseOf({
				name: "Numbered",
				blueprint: Empty,
				response: Empty,
				context: blueprintOf((ctx) => ({ projectId: ctx.integer })),
				access: write,
			}) {
				override async execute() {
					return {};
				}
			},
		);
		const of7 = { ...editor, tenants: { 7: ["entries:write"] } };
		expect(await numbered(of7, { projectId: 7 })).toBe("ok");
		expect(await numbered(of7, { projectId: 8 })).toBe("Forbidden:scope");
	});

	test("the key must be in the context of the operation, or InvalidOutputStage (#363)", () => {
		class Undeclared extends useCaseOf({
			name: "Undeclared",
			blueprint: Empty,
			response: Empty,
			access: write,
		}) {
			override async execute() {
				return {};
			}
		}
		const command = commandOf({ name: "C", useCases: { op: Undeclared } });
		expect(() => outputOf({ name: "O", commands: [command] })).toThrow(
			InvalidOutputStage,
		);
	});

	test("the declaration is frozen, described, and refused without scopes (#363)", () => {
		expect(Write.access).toEqual(write);
		expect(Object.isFrozen((Write.access as typeof write).tenant)).toBe(true);
		const App = applicationOf({ name: "App", useCases: { Write } });
		expect(App.describe().useCases.Write?.access).toEqual(write);

		const declare = (access: unknown) => () =>
			useCaseOf({
				name: "Bad",
				blueprint: Empty,
				response: Empty,
				context: Context,
				access,
			} as never);
		for (const access of [
			{ tenant: { context: "projectId" } },
			{ scopes: [], tenant: { context: "projectId" } },
			{ scopes: ["x"], tenant: "projectId" },
			{ scopes: ["x"], tenant: {} },
			{ scopes: ["x"], tenant: { context: "" } },
			{ scopes: ["x"], tenant: { context: "projectId", input: "id" } },
			{ public: true, tenant: { context: "projectId" } },
		]) {
			expect(declare(access)).toThrow(InvalidUseCaseDeclaration);
		}
	});
});

describe("the tenant checked is the tenant of the data", () => {
	class Entry extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.string })),
	) {}
	const Response = blueprintOf((ctx) => ({ projectId: ctx.string }));
	const entries = () =>
		repositoryOf({
			entity: Entry,
			actions: ["create"],
			scope: { key: "projectId", context: "projectId" },
		});
	const made = async (
		ofUseCase: unknown,
		ofCommand: unknown,
		projectId: string,
	) => {
		@Access(write)
		class Add extends useCaseOf({
			name: "Add",
			blueprint: Empty,
			response: Response,
			context: ofUseCase as typeof Context,
			dependencies: { entries: entries() },
		} as never) {
			async execute({ entries: own }: never | Record<string, never>) {
				const { create } = own as unknown as {
					create(value: unknown): Promise<{ projectId: string }>;
				};
				const entry = await create({ title: "Hi" });
				return { projectId: entry.projectId };
			}
		}
		const command = commandOf({
			name: "C",
			...(ofCommand === undefined ? {} : { context: ofCommand }),
			useCases: { add: Add },
		} as never);
		const [operation] = outputOf({
			name: "O",
			commands: [command] as never,
		}).operations;
		return (await operation?.invoke({}, {
			principal: { ...editor, tenants: { "my-site": ["entries:write"] } },
			context: { projectId },
		} as never)) as { projectId: string };
	};
	const slug = blueprintOf((ctx) => ({ projectId: ctx.slug }));
	const text = blueprintOf((ctx) => ({ projectId: ctx.string }));

	test("a value the context normalizes is compared as the repository gets it (#363)", async () => {
		for (const [ofUseCase, ofCommand] of [
			[slug, undefined],
			[slug, text],
			[text, slug],
		]) {
			expect(await made(ofUseCase, ofCommand, "My Site")).toEqual({
				projectId: "my-site",
			});
		}
		expect(await outcome(() => made(text, undefined, "My Site"))).toBe(
			"Forbidden:scope",
		);
		expect(await outcome(() => made(text, text, "My Site"))).toBe(
			"Forbidden:scope",
		);
	});
});

describe('ensure "holds"', () => {
	const ensures = (
		settings: Record<string, unknown> = {},
		value: unknown = "entries:publish",
	) =>
		useCaseOf({
			name: "Publish",
			blueprint: Empty,
			response: Empty,
			context: blueprintOf((ctx) => ({
				projectId: ctx.optional.string,
				needs: ctx.optional.string,
			})),
			errors: [NotAllowed],
			steps: [
				{ ensure: "holds", value, error: NotAllowed },
				{ return: {} },
			] as never,
			...settings,
		} as never) as unknown as new (
			input: unknown,
			options?: unknown,
		) => { execute(): Promise<unknown> };
	const publisher: Principal = {
		subject: "ana",
		scopes: ["entries:everywhere"],
		tenants: {
			a: ["entries:write", "entries:publish"],
			b: ["entries:write"],
		},
	};

	test("asks in the tenant of the call when access declares one (#363)", async () => {
		const run = callerOf(ensures({ access: write }));
		expect(await run(publisher, { projectId: "a" })).toBe("ok");
		expect(await run(publisher, { projectId: "b" })).toBe("NotAllowed");
	});

	test("asks everywhere without access.tenant, with any access or none (#363)", async () => {
		for (const [settings, anonymous] of [
			[{}, "NotAllowed"],
			[{ access: {} }, "Unauthenticated"],
			[{ access: { public: true } }, "NotAllowed"],
		] as const) {
			const run = callerOf(ensures(settings));
			expect(await run(publisher, { projectId: "a" })).toBe("NotAllowed");
			expect(
				await run(
					{ ...publisher, scopes: ["entries:publish"] },
					{ projectId: "b" },
				),
			).toBe("ok");
			expect(await run(undefined, {})).toBe(anonymous);
		}
	});

	test("value may be a reference, and one that is no text fails (#363)", async () => {
		const run = callerOf(ensures({ access: write }, "$context.needs"));
		const at = (needs?: string) => ({ projectId: "a", needs });
		expect(await run(publisher, at("entries:publish"))).toBe("ok");
		expect(await run(publisher, at("entries:everywhere"))).toBe("ok");
		expect(await run(publisher, at("entries:delete"))).toBe("NotAllowed");
		expect(await run(publisher, at())).toBe("NotAllowed");
	});

	test("fails without a caller: in process, by command.run and by new (#363)", async () => {
		const Publish = ensures();
		const command = commandOf({
			name: "C",
			useCases: { op: Publish },
		} as never) as { run(...args: unknown[]): Promise<unknown> };
		expect(await outcome(() => command.run("op", {}, { context: {} }))).toBe(
			"NotAllowed",
		);
		expect(
			await outcome(() =>
				command.run("op", {}, {
					context: {},
					principal: { subject: "x", scopes: ["entries:publish"] },
				} as never),
			),
		).toBe("NotAllowed");
		expect(
			await outcome(() => new Publish({}, { context: {} } as never).execute()),
		).toBe("NotAllowed");
	});

	test("a use case another one calls asks for the same caller, by its own access (#363)", async () => {
		const parentOf = (Child: unknown) =>
			callerOf(
				class extends useCaseOf({
					name: "Parent",
					blueprint: Empty,
					response: Empty,
					context: Context,
					access: write,
					dependencies: { child: Child as typeof Write },
					steps: [{ call: "child", input: {} }, { return: {} }],
				}) {},
			);
		const scoped = parentOf(ensures({ access: write }));
		expect(await scoped(publisher, { projectId: "a" })).toBe("ok");
		expect(await scoped(publisher, { projectId: "b" })).toBe("NotAllowed");
		const global = parentOf(ensures());
		expect(await global(publisher, { projectId: "a" })).toBe("NotAllowed");
	});

	test("the declaration refuses what cannot be a scope, an other, and an unreadable tenant (#363)", () => {
		const codeOf = (declare: () => unknown) => {
			try {
				declare();
			} catch (error) {
				return (error as { details: { code: string } }).details.code;
			}
			return "ok";
		};
		expect(codeOf(() => ensures())).toBe("ok");
		expect(codeOf(() => ensures({}, { literal: "$odd" }))).toBe("ok");
		for (const value of ["", 1, null, ["a"], { literal: 1 }, { a: "b" }]) {
			expect(codeOf(() => ensures({}, value))).toBe("invalid_step");
		}
		expect(
			codeOf(() =>
				ensures({
					steps: [
						{ ensure: "holds", value: "x", other: "y", error: NotAllowed },
						{ return: {} },
					],
				}),
			),
		).toBe("invalid_step");
		expect(codeOf(() => ensures({ access: write, context: undefined }))).toBe(
			"unknown_key",
		);
	});

	test("describe() gives the step as data (#363)", () => {
		const Publish = ensures();
		const App = applicationOf({
			name: "App",
			useCases: { Publish },
			exceptions: { NotAllowed },
		} as never);
		const described = JSON.stringify(App.describe());
		expect(described).toContain(
			'{"ensure":"holds","value":"entries:publish","error":"NotAllowed"}',
		);
	});

	test("strictSteps types value as a text in scope (#363)", () => {
		const settings = {
			name: "Strict",
			blueprint: blueprintOf((ctx) => ({ scope: ctx.string, n: ctx.integer })),
			response: Empty,
			errors: [NotAllowed],
			strictSteps: true,
		} as const;
		useCaseOf({
			...settings,
			steps: [
				{ ensure: "holds", value: "entries:publish", error: NotAllowed },
				{ ensure: "holds", value: "$input.scope", error: NotAllowed },
				{ return: {} },
			],
		});
		useCaseOf({
			...settings,
			steps: [
				// @ts-expect-error a number is not a scope
				{ ensure: "holds", value: "$input.n", error: NotAllowed },
				{ return: {} },
			],
		});
		expect(() =>
			useCaseOf({
				...settings,
				steps: [
					// @ts-expect-error a number is not a scope
					{ ensure: "holds", value: 1, error: NotAllowed },
					{ return: {} },
				],
			}),
		).toThrow();
	});
});
