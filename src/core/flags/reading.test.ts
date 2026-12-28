import { describe, expect, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { commandOf } from "../../std/command";
import { entityOf } from "../../std/entity";
import {
	BooleanProperty,
	StringProperty,
} from "../../std/properties/primitives";
import { testApplicationOf } from "../../testing/application";
import { applicationOf } from "../application/application";
import { operationToolsOf } from "../output/operation-tools";
import { outputOf } from "../output/output";
import { repositoryOf } from "../repository/repository";
import { useCaseOf } from "../use-case/use-case";
import { flagOf } from "./flag";
import { inMemoryFlags, repositoryFlags } from "./providers";
import type { FlagProvider } from "./types/flags.interface";

const NewCheckout = flagOf({
	name: "newCheckout",
	field: BooleanProperty,
	default: false,
});
const Greeting = flagOf({
	name: "greeting",
	field: StringProperty,
	default: "hi",
});

const Empty = blueprintOf(() => ({}));
const Read = blueprintOf((ctx) => ({ on: ctx.boolean, text: ctx.string }));

class Inner extends useCaseOf({
	name: "Inner",
	blueprint: Empty,
	response: Read,
	flags: [NewCheckout, Greeting],
}) {
	async execute() {
		const on: boolean = this.flags.newCheckout;
		const text: string = this.flags.greeting;
		// @ts-expect-error: not a flag it declares
		this.flags.other;
		return { on, text };
	}
}

/** A provider that counts its reads and changes its answer at each. */
function changing(): FlagProvider & { reads: string[] } {
	const reads: string[] = [];
	return {
		reads,
		async rulesOf(name, { tenant }) {
			reads.push(tenant === undefined ? name : `${name}@${tenant}`);
			return name === "newCheckout"
				? { rules: [{ value: reads.length === 1 }] }
				: undefined;
		},
	};
}

const run = (provider: FlagProvider | undefined, UseCase = Inner) =>
	applicationOf({
		name: "flags",
		flags: { newCheckout: NewCheckout, greeting: Greeting },
		...(provider === undefined ? {} : { flagProvider: provider }),
		useCases: { [UseCase.useCaseName]: UseCase } as { Inner: typeof Inner },
	}).useCases.Inner;

describe("this.flags", () => {
	test("is evaluated before execute, typed (#373)", async () => {
		expect(await new Inner({}).execute()).toEqual({ on: false, text: "hi" });
		const flags = inMemoryFlags();
		await flags.save(Greeting, { rules: [{ value: "hello" }] });
		expect(await run(flags).run({})).toEqual({ on: false, text: "hello" });
	});

	test("is the same for the whole call, nested use cases included (#373)", async () => {
		const provider = changing();
		class Outer extends useCaseOf({
			name: "Outer",
			blueprint: Empty,
			response: blueprintOf((ctx) => ({ all: ctx.listOf(ctx.boolean) })),
			dependencies: { first: Inner, second: Inner },
		}) {
			async execute({ first, second } = this.dependencies) {
				return { all: [(await first({})).on, (await second({})).on] };
			}
		}
		const app = applicationOf({
			name: "nested",
			flags: { newCheckout: NewCheckout, greeting: Greeting },
			flagProvider: provider,
			useCases: { Inner, Outer },
		});
		expect(await app.useCases.Outer.run({})).toEqual({ all: [true, true] });
		expect(provider.reads).toEqual(["newCheckout", "greeting"]);
		// The next call reads again.
		expect(await app.useCases.Outer.run({})).toEqual({ all: [false, false] });
	});

	test("evaluates for the caller and the tenant of the output (#373)", async () => {
		const flags = inMemoryFlags();
		await flags.save(NewCheckout, {
			rules: [{ when: { subjects: ["ana"] }, value: true }],
		});
		class Seen extends useCaseOf({
			name: "Seen",
			blueprint: Empty,
			response: Read,
			flags: [NewCheckout],
			context: blueprintOf((ctx) => ({ org: ctx.string })),
			access: { scopes: ["read"], tenant: { context: "org" } },
		}) {
			async execute() {
				return { on: this.flags.newCheckout, text: "" };
			}
		}
		const provider = changing();
		const app = applicationOf({
			name: "caller",
			flags: { newCheckout: NewCheckout },
			flagProvider: provider,
			commands: {
				Things: commandOf({ name: "Things", useCases: { seen: Seen } }),
			},
		});
		const tools = operationToolsOf(
			outputOf({ name: "o", commands: [app.commands.Things] }).operations,
		);
		await tools.call(
			"things_seen",
			{},
			{
				principal: { subject: "ana", scopes: ["read"] },
				context: { org: "acme" },
			},
		);
		expect(provider.reads).toEqual(["newCheckout@acme"]);
	});

	test("a provider that fails leaves the default, with one warn (#373)", async () => {
		const lines: unknown[] = [];
		const app = applicationOf({
			name: "failing",
			flags: { newCheckout: NewCheckout, greeting: Greeting },
			flagProvider: {
				rulesOf: async () => {
					throw new Error("down");
				},
			},
			log: {
				level: "warn",
				providers: [
					{
						write: (line) => {
							lines.push(line);
						},
					},
				],
			},
			useCases: { Inner },
		});
		expect(await app.useCases.Inner.run({})).toEqual({ on: false, text: "hi" });
		expect(JSON.stringify(lines).match(/flag-provider-failed/g)).toHaveLength(
			2,
		);
	});

	test("rules that no longer fit are told once (#373)", async () => {
		const lines: unknown[] = [];
		const app = applicationOf({
			name: "stale",
			flags: { newCheckout: NewCheckout, greeting: Greeting },
			flagProvider: {
				rulesOf: async () => ({ rules: [{ value: 1 as never }] }),
			},
			log: {
				level: "warn",
				providers: [
					{
						write: (line) => {
							lines.push(line);
						},
					},
				],
			},
			useCases: { Inner },
		});
		await app.useCases.Inner.run({});
		await app.useCases.Inner.run({});
		expect(JSON.stringify(lines).match(/flag-rules-refused/g)).toHaveLength(2);
	});

	test("an application registers the flags its use cases read (#373)", () => {
		expect(() =>
			applicationOf({ name: "missing", useCases: { Inner } }),
		).toThrow('flag "newCheckout"');
		expect(() =>
			applicationOf({ name: "wrong", flags: { other: NewCheckout } }),
		).toThrow("flags.other");
		expect(() =>
			useCaseOf({
				name: "Twice",
				blueprint: Empty,
				response: Empty,
				flags: [NewCheckout, NewCheckout],
			}),
		).toThrow("flags");
	});

	test("an extending and a test application inherit them (#373)", async () => {
		const flags = inMemoryFlags();
		await flags.save(NewCheckout, { rules: [{ value: true }] });
		const base = applicationOf({
			name: "base",
			flags: { newCheckout: NewCheckout, greeting: Greeting },
			flagProvider: flags,
			useCases: { Inner },
		});
		const next = applicationOf({ name: "next", extends: [base] });
		expect((await next.useCases.Inner.run({})).on).toBe(true);
		const tested = await testApplicationOf(base);
		expect((await tested.useCases.Inner.run({})).on).toBe(true);
	});

	test("reads a registered repository as the application binds it (#373)", async () => {
		class FlagRules extends entityOf(
			blueprintOf((ctx) => ({ key: ctx.string.with({}), rules: ctx.json })),
			{ name: "FlagRules", unique: ["key"], change: ["rules"] },
		) {}
		const Rules = repositoryOf({
			entity: FlagRules,
			actions: ["findMany", "create", "update"],
		});
		const flags = repositoryFlags(Rules);
		const app = applicationOf({
			name: "stored",
			entities: { FlagRules },
			repositories: { Rules },
			flags: { newCheckout: NewCheckout, greeting: Greeting },
			flagProvider: flags,
			useCases: { Inner },
			provider: (await import("../repository/in-memory")).inMemoryProvider(),
		});
		await repositoryFlags(app.repositories.Rules).save(NewCheckout, {
			rules: [{ value: true }],
		});
		expect((await app.useCases.Inner.run({})).on).toBe(true);
	});

	test("binds a provider of its own to each application, and never the one given (#373)", async () => {
		class FlagRules extends entityOf(
			blueprintOf((ctx) => ({ key: ctx.string.with({}), rules: ctx.json })),
			{ name: "FlagRules", unique: ["key"], change: ["rules"] },
		) {}
		const Rules = repositoryOf({
			entity: FlagRules,
			actions: ["findMany", "create", "update"],
		});
		const given = repositoryFlags(Rules);
		const { inMemoryProvider } = await import("../repository/in-memory");
		const [prod, staging] = ["prod", "staging"].map((name) =>
			applicationOf({
				name,
				entities: { FlagRules },
				repositories: { Rules },
				flags: { newCheckout: NewCheckout, greeting: Greeting },
				flagProvider: given,
				useCases: { Inner },
				provider: inMemoryProvider(),
			}),
		) as unknown as [Stored, Stored];
		await repositoryFlags(staging.repositories.Rules).save(NewCheckout, {
			rules: [{ value: true }],
		});
		expect((await staging.useCases.Inner.run({})).on).toBe(true);
		expect((await prod.useCases.Inner.run({})).on).toBe(false);
		// The one given still has the repository it was made with, which the
		// applications registered: it is not read.
		await expect(given.rulesOf("newCheckout", {})).rejects.toThrow();
	});
});

/** What the test above reads of its applications. */
interface Stored {
	readonly repositories: { readonly Rules: never };
	readonly useCases: {
		readonly Inner: { run(input: object): Promise<{ on: boolean }> };
	};
}

test("describe gives an optional flag with no default value (#373)", () => {
	const note = flagOf({
		name: "note",
		field: blueprintOf((ctx) => ({ value: ctx.optionalOf(ctx.boolean) }))
			.properties.value,
		default: undefined,
		visible: true,
	});
	const app = applicationOf({ name: "noted", flags: { note } });
	expect(app.describe().flags?.note).toMatchObject({ visible: true });
	expect(app.describe().flags?.note).not.toHaveProperty("default");
});

describe("$flags", () => {
	const Shown = blueprintOf((ctx) => ({ on: ctx.boolean }));

	test("reads a flag in a step (#373)", async () => {
		class Step extends useCaseOf({
			name: "Step",
			blueprint: Empty,
			response: Shown,
			flags: [NewCheckout],
			strictSteps: true,
			steps: [{ return: { on: "$flags.newCheckout" } }],
		}) {}
		expect(await new Step({}).execute()).toEqual({ on: false });
		const flags = inMemoryFlags();
		await flags.save(NewCheckout, { rules: [{ value: true }] });
		const app = applicationOf({
			name: "steps",
			flags: { newCheckout: NewCheckout },
			flagProvider: flags,
			useCases: { Step },
		});
		expect(await app.useCases.Step.run({})).toEqual({ on: true });
	});

	test("refuses a flag the use case does not declare (#373)", () => {
		expect(() =>
			useCaseOf({
				name: "Unknown",
				blueprint: Empty,
				response: Shown,
				steps: [{ return: { on: "$flags.newCheckout" } }],
			}),
		).toThrow("flag");
	});
});

test("a use case with flags stays as abstract or concrete as without (#373)", async () => {
	const Stepped = useCaseOf({
		name: "Stepped",
		blueprint: Empty,
		response: blueprintOf((ctx) => ({ on: ctx.boolean })),
		flags: [NewCheckout],
		steps: [{ return: { on: "$flags.newCheckout" } }],
	});
	const Open = useCaseOf({
		name: "Open",
		blueprint: Empty,
		response: Empty,
		flags: [NewCheckout],
	});
	// @ts-expect-error: without steps it is abstract
	const open = () => new Open({});
	const on = (): boolean => new Stepped({}).flags.newCheckout;
	expect([typeof open, typeof on]).toEqual(["function", "function"]);
	expect(await Stepped.run({})).toEqual({ on: false });
});
