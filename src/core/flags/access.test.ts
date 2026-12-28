import { describe, expect, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { commandOf } from "../../std/command";
import {
	BooleanProperty,
	StringProperty,
} from "../../std/properties/primitives";
import { applicationOf } from "../application/application";
import { sameAccess } from "../application/checked";
import { openapi } from "../output/openapi-sink";
import { operationToolsOf } from "../output/operation-tools";
import { outputOf } from "../output/output";
import { accessDeclarationOf } from "../use-case/access";
import { accessChangesOf } from "../use-case/access-change";
import { useCaseOf } from "../use-case/use-case";
import { flagOf } from "./flag";
import { inMemoryFlags } from "./providers";

const Empty = blueprintOf(() => ({}));
const Seen = blueprintOf((ctx) => ({ on: ctx.boolean }));
const beta = flagOf({ name: "beta", field: BooleanProperty, default: false });
const theme = flagOf({ name: "theme", field: StringProperty, default: "a" });

const operations = (UseCase: unknown) =>
	outputOf({
		name: "o",
		commands: [
			commandOf({ name: "Things", useCases: { run: UseCase as never } }),
		],
	}).operations;

describe("access.flag", () => {
	test("goes with the rest, and with public (#373)", () => {
		const input = Empty as never;
		expect(accessDeclarationOf({ flag: "beta" }, input)).toEqual({
			flag: "beta",
		});
		expect(accessDeclarationOf({ public: true, flag: "beta" }, input)).toEqual({
			public: true,
			flag: "beta",
		});
		expect(accessDeclarationOf({ flag: 1 }, input)).toContain("access.flag");
		expect(accessDeclarationOf({ public: true, scopes: [] }, input)).toContain(
			"access.public",
		);
	});

	test("names a boolean flag of the application (#373)", () => {
		const use = (flag: string) =>
			useCaseOf({
				name: "Use",
				blueprint: Empty,
				response: Seen,
				access: { flag },
				steps: [{ return: { on: true } }],
			});
		for (const flag of ["beta", "theme"]) {
			expect(() =>
				applicationOf({
					name: flag,
					flags: { theme },
					useCases: { Use: use(flag) },
				}),
			).toThrow("access.flag");
		}
		expect(() =>
			useCaseOf({
				name: "Typed",
				blueprint: Empty,
				response: Empty,
				flags: [theme],
				access: { flag: "theme" },
			}),
		).toThrow("boolean");
	});

	test("closes an operation whose flag nothing declares (#373)", async () => {
		const Lost = useCaseOf({
			name: "Lost",
			blueprint: Empty,
			response: Seen,
			access: { public: true, flag: "beta" },
			steps: [{ return: { on: true } }],
		});
		const tools = operationToolsOf(operations(Lost as never));
		expect(
			await tools.call("things_run", {}, { principal: null }),
		).toMatchObject({
			problem: { title: "FlagUnavailable", status: 503 },
		});
	});

	test("closes on rules that are there and cannot be read, not on none (#373)", async () => {
		const open = flagOf({
			name: "beta",
			field: BooleanProperty,
			default: true,
		});
		class Open extends useCaseOf({
			name: "Open",
			blueprint: Empty,
			response: Seen,
			flags: [open],
			access: { public: true, flag: "beta" },
			steps: [{ return: { on: "$flags.beta" } }],
		}) {}
		class Plain extends useCaseOf({
			name: "Plain",
			blueprint: Empty,
			response: Seen,
			flags: [open],
			steps: [{ return: { on: "$flags.beta" } }],
		}) {}
		const answerOf = async (rules: unknown, UseCase: typeof Open) => {
			const app = applicationOf({
				name: "read",
				flags: { beta: open },
				flagProvider: { rulesOf: async () => rules as never },
				commands: {
					Things: commandOf({
						name: "Things",
						useCases: { run: UseCase as never },
					}),
				},
			});
			const tools = operationToolsOf(
				outputOf({ name: "o", commands: [app.commands.Things as never] })
					.operations,
			);
			return tools.call("things_run", {}, { principal: null });
		};
		const unreadable = [
			null,
			'{"rules":[{"value":false}]}',
			{ rules: [{ when: { regions: ["br"] }, value: false }] },
			{ rules: [{ value: "no" }] },
		];
		for (const rules of unreadable) {
			expect(await answerOf(rules, Open)).toMatchObject({
				problem: { title: "FlagUnavailable", status: 503 },
			});
			// Outside access it is the default.
			expect(await answerOf(rules, Plain as never)).toEqual({
				value: { on: true },
			});
		}
		expect(await answerOf(undefined, Open)).toEqual({ value: { on: true } });
	});

	test("gives the use case the value the gate read (#373)", async () => {
		let reads = 0;
		const Once = useCaseOf({
			name: "Once",
			blueprint: Empty,
			response: Seen,
			flags: [beta],
			access: { public: true, flag: "beta" },
			steps: [{ return: { on: "$flags.beta" } }],
		});
		const app = applicationOf({
			name: "once",
			flags: { beta },
			flagProvider: {
				rulesOf: async () => ({ rules: [{ value: ++reads === 1 }] }),
			},
			commands: {
				Things: commandOf({ name: "Things", useCases: { run: Once } }),
			},
		});
		const tools = operationToolsOf(
			outputOf({ name: "o", commands: [app.commands.Things] }).operations,
		);
		expect(await tools.call("things_run", {}, { principal: null })).toEqual({
			value: { on: true },
		});
		expect(reads).toBe(1);
		// A call made in process is trusted, as for any access.
		expect(await app.commands.Things.run("run", {})).toEqual({ on: false });
	});

	test("reads the tenant as the use case gets it (#373)", async () => {
		const flags = inMemoryFlags();
		await flags.save(beta, {
			rules: [{ when: { tenants: ["acme"] }, value: false }, { value: true }],
		});
		const Scoped = useCaseOf({
			name: "Scoped",
			blueprint: Empty,
			response: Seen,
			context: blueprintOf((ctx) => ({ org: ctx.slug })),
			access: { scopes: ["read"], tenant: { context: "org" }, flag: "beta" },
			steps: [{ return: { on: true } }],
		});
		const app = applicationOf({
			name: "tenants",
			flags: { beta },
			flagProvider: flags,
			commands: {
				Things: commandOf({ name: "Things", useCases: { run: Scoped } }),
			},
		});
		const tools = operationToolsOf(
			outputOf({ name: "o", commands: [app.commands.Things] }).operations,
		);
		const call = (org: string) =>
			tools.call(
				"things_run",
				{},
				{ principal: { subject: "ana", scopes: ["read"] }, context: { org } },
			);
		expect(await call("other")).toEqual({ value: { on: true } });
		for (const org of ["acme", "ACME"]) {
			expect(await call(org)).toMatchObject({ problem: { status: 403 } });
		}
	});

	test("is documented without its name, and compared (#373)", () => {
		const Open = useCaseOf({
			name: "Open",
			blueprint: Empty,
			response: Seen,
			route: { method: "get", path: "/open" },
			access: { public: true, flag: "beta" },
			steps: [{ return: { on: true } }],
		});
		const document = JSON.stringify(
			outputOf({
				name: "o",
				commands: [commandOf({ name: "Things", useCases: { run: Open } })],
				pipe: [openapi({ info: { title: "o", version: "1" } } as never)],
			}).build(),
		);
		expect(document).toContain('"403"');
		expect(document).toContain('"503"');
		expect(document).not.toContain("beta");
		expect(sameAccess({ public: true, flag: "beta" }, { public: true })).toBe(
			false,
		);
		for (const [before, after] of [
			[{ public: true, flag: "beta" }, { public: true }],
			[{ scopes: ["a"], flag: "beta" }, { scopes: ["a"] }],
		]) {
			expect(accessChangesOf(before, after)).toEqual([
				{ effect: "weaker", detail: 'lost the flag requirement "beta"' },
			]);
			expect(accessChangesOf(after, before)).toEqual([
				{ effect: "stronger", detail: 'gained the flag requirement "beta"' },
			]);
		}
	});
});
