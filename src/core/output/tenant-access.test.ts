import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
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
	inMemoryProvider,
	outputOf,
	type Principal,
	propertyOf,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { stepsOf } from "../../steps";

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

describe("one tenant for every use case of a call", () => {
	/** Handling a value again changes it: one leading "t:" goes each time. */
	const Stripped = propertyOf({
		name: "stripped",
		schema: Type.String(),
		preHandle: (value) => value.replace(/^t:/, ""),
	});
	const stripped = () => blueprintOf(() => ({ projectId: Stripped }));
	const text = blueprintOf((ctx) => ({ projectId: ctx.string }));
	const slug = blueprintOf((ctx) => ({ projectId: ctx.slug }));
	const Told = blueprintOf((ctx) => ({ projectId: ctx.optional.string }));
	class Note extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.string })),
	) {}
	// One for each application: binding a repository takes it from the others.
	const notesOf = () =>
		repositoryOf({
			entity: Note,
			actions: ["create"],
			scope: { key: "projectId", context: "projectId" },
		});
	type Declared = typeof text;

	/** Use cases that tell the tenant of the note they create; `ran` lists those that started. */
	const ran: string[] = [];
	const writerOf = (
		name: string,
		context: unknown,
		access?: unknown,
		Notes = notesOf(),
	) =>
		class extends useCaseOf({
			name,
			blueprint: Empty,
			response: Told,
			context: context as Declared,
			dependencies: { notes: Notes },
			...(access === undefined ? {} : { access: access as typeof write }),
		}) {
			override async execute({ notes } = this.dependencies) {
				ran.push(name);
				const { projectId } = await notes.create({ title: "Hi" } as never);
				return { projectId };
			}
		};
	const parentOf = (context: unknown, Child: ReturnType<typeof writerOf>) =>
		class extends useCaseOf({
			name: "Parent",
			blueprint: Empty,
			response: Told,
			context: context as Declared,
			access: write,
			dependencies: { child: Child },
		}) {
			override async execute({ child } = this.dependencies) {
				ran.push("Parent");
				return child({});
			}
		};
	const told = async (
		UseCase: unknown,
		projectId: string,
		held: string,
		{
			context,
			transaction = false,
			bind = (command: never): unknown => command,
		}: {
			context?: unknown;
			transaction?: boolean;
			bind?: (command: never) => unknown;
		} = {},
	) => {
		ran.length = 0;
		const command = bind(
			commandOf({
				name: "C",
				...(context === undefined ? {} : { context }),
				transaction,
				useCases: { op: UseCase },
			} as never) as never,
		);
		const [operation] = outputOf({
			name: "O",
			commands: [command] as never,
		}).operations;
		let value: unknown;
		const result = await outcome(async () => {
			value = await operation?.invoke({}, {
				principal: {
					subject: "ana",
					scopes: [],
					tenants: { [held]: ["entries:write"] },
				},
				context: { projectId },
			} as never);
		});
		return result === "ok"
			? (value as { projectId: string }).projectId
			: result;
	};

	test("the guard handles the value as many times as the run (#363)", async () => {
		const same = stripped();
		const Add = writerOf("Add", same, write);
		// The command declares no context: the use case handles the value once.
		expect(await told(Add, "t:t:a", "t:a")).toBe("t:a");
		expect(await told(Add, "t:t:a", "a")).toBe("Forbidden:scope");
		// The command declares it, the same blueprint or the same property: twice.
		for (const context of [same, stripped()]) {
			expect(await told(Add, "t:t:a", "a", { context })).toBe("a");
			expect(await told(Add, "t:t:a", "t:a", { context })).toBe(
				"Forbidden:scope",
			);
			expect(ran).toEqual([]);
		}
	});

	test("a use case another one calls, whose context gives another tenant, is refused before it runs (#363)", async () => {
		for (const [ofParent, ofChild, sent, held] of [
			[text, slug, "My Site", "My Site"],
			[stripped(), stripped(), "t:t:a", "t:a"],
		] as const) {
			for (const transaction of [false, true]) {
				const Parent = parentOf(ofParent, writerOf("Child", ofChild));
				expect(await told(Parent, sent, held, { transaction })).toBe(
					"Forbidden:tenant",
				);
				expect(ran).toEqual(["Parent"]);
			}
		}
		// The same tenant at every depth.
		const Deep = parentOf(
			slug,
			parentOf(text, writerOf("Child", slug)) as never,
		);
		expect(await told(Deep, "My Site", "my-site")).toBe("my-site");
		const Differs = parentOf(
			text,
			parentOf(text, writerOf("Child", slug)) as never,
		);
		expect(await told(Differs, "My Site", "My Site")).toBe("Forbidden:tenant");
		expect(ran).toEqual(["Parent", "Parent"]);
	});

	test("a child that does not take the tenant is not compared (#363)", async () => {
		const Plain = class extends useCaseOf({
			name: "Plain",
			blueprint: Empty,
			response: Told,
			context: blueprintOf((ctx) => ({ other: ctx.optional.string })),
		}) {
			override async execute() {
				return { projectId: "none" };
			}
		};
		expect(await told(parentOf(text, Plain as never), "a", "a")).toBe("none");
	});

	test("app.with and its replacements keep the tenant that was checked (#363)", async () => {
		for (const [ofParent, held, result] of [
			[slug, "my-site", "my-site"],
			[text, "My Site", "Forbidden:tenant"],
		] as const) {
			const Notes = notesOf();
			const Child = writerOf("Child", slug, undefined, Notes);
			const Parent = parentOf(ofParent, Child);
			const bind = (C: never) =>
				(
					applicationOf({
						name: "App",
						provider: inMemoryProvider(),
						entities: { Note },
						repositories: { Notes },
						useCases: { Parent, Child },
						commands: { C },
					} as never) as unknown as {
						with(options: object): { commands: { C: unknown } };
					}
				).with({ repositories: { Notes: notesOf() } }).commands.C;
			expect(await told(Parent, "My Site", held, { bind })).toBe(result);
		}
	});

	test("in process there is no caller, so nothing was checked to compare with (#363)", async () => {
		const Parent = parentOf(text, writerOf("Child", slug));
		const options = { context: { projectId: "My Site" } };
		expect(await Parent.run({}, options)).toEqual({ projectId: "my-site" });
		const Add = writerOf("Add", slug, write);
		expect(
			await new Add({}, options).execute({ notes: notesOf() } as never),
		).toEqual({ projectId: "my-site" });
	});

	test("without access.tenant nothing is compared (#363)", async () => {
		const Parent = class extends useCaseOf({
			name: "Open",
			blueprint: Empty,
			response: Told,
			context: text,
			access: {},
			dependencies: { child: writerOf("Child", slug) },
		}) {
			override async execute({ child } = this.dependencies) {
				return child({});
			}
		};
		expect(await told(Parent, "My Site", "none")).toBe("my-site");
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

	test("a computed scope is taken, and one in a literal is data (#609)", () => {
		const expr = { concat: ["entries:", "publish"] };
		expect(() => ensures({}, { expr })).not.toThrow();
		expect(() => ensures({}, { literal: "$scope" })).not.toThrow();
		expect(() => ensures({}, { literal: { expr } })).toThrow(/takes a scope/);
	});

	test("asks the same on the step engine (#363)", async () => {
		const steps = stepsOf([
			{ ensure: "holds", value: "entries:publish", error: NotAllowed },
			{ return: {} },
		]);
		const run = callerOf(ensures({ access: write, steps }));
		expect(await run(publisher, { projectId: "a" })).toBe("ok");
		expect(await run(publisher, { projectId: "b" })).toBe("NotAllowed");
		expect(await callerOf(ensures({ steps }))(undefined, {})).toBe(
			"NotAllowed",
		);
	});

	test("asks everywhere without access.tenant, of the caller the output gives (#363)", async () => {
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
