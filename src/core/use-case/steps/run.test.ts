import { describe, expect, test } from "bun:test";
import { blueprintOf, listOf, recordOf } from "../../../index";
import {
	invalidStep,
	RUNNERS,
	sample,
	seedUser,
	usersRepository,
} from "./steps.fixtures";

describe.each(RUNNERS)("run, on %s", (_, { stepsCase }) => {
	test("awaits fn with the resolved args, then the context and dependencies", async () => {
		const seen: unknown[][] = [];
		const Case = stepsCase({
			context: blueprintOf((ctx) => ({ tenant: ctx.string })),
			response: blueprintOf((ctx) => ({ out: ctx.string })),
			steps: [
				{
					run: "shout",
					fn: async (...args: unknown[]) => {
						seen.push(args);
						return String(args[0]).toUpperCase();
					},
					args: ["$input.name", { n: 1 }],
					as: "loud",
				},
				{ return: { out: "$loud" } },
			],
		});
		expect(
			await new Case(sample, { context: { tenant: "acme" } }).execute(),
		).toEqual({ out: "ANA" });
		expect(seen).toEqual([
			["Ana", { n: 1 }, { context: { tenant: "acme" }, dependencies: {} }],
		]);
	});

	test("fn gets the dependencies of the call, overrides included", async () => {
		const Users = usersRepository();
		await seedUser(Users);
		const Case = stepsCase({
			dependencies: { users: Users },
			response: blueprintOf((ctx) => ({ taken: ctx.boolean })),
			steps: [
				{
					run: "check",
					fn: async (
						email: string,
						{ dependencies }: { dependencies: { users: typeof Users } },
					) => (await dependencies.users.findByEmail(email)) !== undefined,
					args: ["$input.email"],
					as: "taken",
				},
				{ return: { taken: "$taken" } },
			],
		});
		expect(await new Case(sample).execute()).toEqual({ taken: true });
		expect(
			await new Case(sample).execute({
				users: { findByEmail: async () => undefined },
			}),
		).toEqual({ taken: false });
	});

	test("a subclass that declares its own steps runs them, and the base keeps its own (#362)", async () => {
		const Base = stepsCase({
			response: blueprintOf((ctx) => ({ out: ctx.string })),
			steps: [{ return: { out: "base" } }],
		});
		class Inherits extends Base {}
		class Replaces extends Base {
			static steps = [{ return: { out: "subclass" } }];
		}
		expect(await new Base(sample).execute()).toEqual({ out: "base" });
		expect(await new Inherits(sample).execute()).toEqual({ out: "base" });
		expect(await new Replaces(sample).execute()).toEqual({ out: "subclass" });
	});

	test("without a context fn gets an undefined one", async () => {
		let received: unknown = "unset";
		const Case = stepsCase({
			steps: [
				{
					run: "peek",
					fn: (options: { context: unknown }) => {
						received = options.context;
					},
				},
				{ return: {} },
			],
		});
		await new Case(sample).execute();
		expect(received).toBeUndefined();
	});

	test("errors of fn propagate with the use case frame", async () => {
		const Case = stepsCase({
			steps: [
				{
					run: "boom",
					fn: () => {
						throw new Error("boom");
					},
				},
				{ return: {} },
			],
		});
		const error = await new Case(sample).execute().catch((e) => e);
		expect(error.message).toBe("boom");
		expect(error.layer).toBe("use-case");
		expect(error.source).toBe("Case");
	});

	test("declaration rules", () => {
		const fn = () => 1;
		const declare = (...steps: object[]) =>
			invalidStep(() => stepsCase({ steps: [...steps, { return: {} }] }));
		expect(declare({ run: "a", fn }, { run: "a", fn })).toMatchObject({
			index: 1,
			code: "invalid_step_name",
		});
		expect(declare({ run: "1a", fn }).code).toBe("invalid_step_name");
		expect(declare({ run: "a" }).code).toBe("invalid_step");
		expect(declare({ run: "a", fn: "x" }).code).toBe("invalid_step");
	});
});

describe.each(RUNNERS)("run.params, on %s", (_, { stepsCase }) => {
	const Params = blueprintOf((ctx) => ({
		email: ctx.email,
		times: ctx.number,
	}));

	test("fn gets the args as the keys of params handled them", async () => {
		const seen: unknown[] = [];
		const Case = stepsCase({
			blueprint: blueprintOf((ctx) => ({ raw: ctx.string, n: ctx.number })),
			steps: [
				{
					run: "record",
					fn: (email: string, times: number) => {
						seen.push(email, times);
					},
					args: ["$input.raw", "$input.n"],
					params: Params,
				},
				{ return: {} },
			],
		});
		await new Case({ raw: "  ANA@Example.com ", n: 2 }).execute();
		expect(seen).toEqual(["ana@example.com", 2]);
	});

	test("an arg params rejects is an InvalidUseCaseStep with its issues, and fn does not run", async () => {
		let ran = false;
		const Case = stepsCase({
			blueprint: blueprintOf((ctx) => ({ raw: ctx.string })),
			steps: [
				{
					run: "record",
					fn: () => {
						ran = true;
					},
					args: ["$input.raw", "$input.raw"],
					params: Params,
				},
				{ return: {} },
			],
		});
		const error = await new Case({ raw: "nope" }).execute().catch((e) => e);
		expect(ran).toBe(false);
		expect(error.name).toBe("InvalidUseCaseStep");
		expect(error.details).toMatchObject({ index: 0, code: "invalid_args" });
		expect(error.message).toStartWith('Invalid step 0: the argument "email" ');
		expect(error.message).toEndWith("(and 1 more).");
		expect(
			error.details.issues.map((issue: { path: unknown }) => issue.path),
		).toEqual([["email"], ["times"]]);
	});

	test("a reference to a list of the wrong length fails while the steps run", async () => {
		const Case = stepsCase({
			blueprint: blueprintOf((ctx) => ({ tags: ctx.listOf(ctx.string) })),
			steps: [
				{ run: "record", fn: () => 1, args: "$input.tags", params: Params },
				{ return: {} },
			],
		});
		const error = await new Case({ tags: ["a"] }).execute().catch((e) => e);
		expect(error.details).toMatchObject({ code: "invalid_args" });
		expect(error.message).toContain("declares 2 parameter(s), args gave 1");
	});

	test("declaration rules", () => {
		const fn = () => 1;
		const declare = (step: object) =>
			invalidStep(() => stepsCase({ steps: [step, { return: {} }] }));
		expect(declare({ run: "a", fn, params: { email: "x" } }).code).toBe(
			"invalid_step",
		);
		expect(
			declare({ run: "a", fn, args: ["$input.email"], params: Params }),
		).toMatchObject({ index: 0, code: "invalid_args" });
		expect(declare({ run: "a", fn, params: Params }).code).toBe("invalid_args");
	});
});

describe.each(RUNNERS)("run.returns, on %s", (_, { stepsCase }) => {
	const Total = blueprintOf((ctx) => ({
		email: ctx.email,
		count: ctx.integer,
	}));
	const { word } = blueprintOf((ctx) => ({
		word: ctx.optional.string,
	})).properties;
	const giving = (returns: unknown, value: unknown, response: string) =>
		new (stepsCase({
			response: blueprintOf((ctx) => ({ got: ctx.json })),
			steps: [
				{ run: "give", fn: async () => value, returns, as: "r" },
				{ return: { got: response } },
			],
		}))(sample).execute();

	test("the result is what returns made of it (#295)", async () => {
		const given = { email: " ANA@Example.com ", count: 2 };
		const handled = { email: "ana@example.com", count: 2 };
		expect(await giving(Total, given, "$r")).toEqual({ got: handled });
		expect(await giving(listOf(Total), [given], "$r.0")).toEqual({
			got: handled,
		});
		expect(await giving(word, "a", "$r")).toEqual({ got: "a" });
		expect(await giving(word, undefined, "$input")).toBeDefined();
		class Line extends recordOf(Total) {}
		const { line } = blueprintOf((ctx) => ({
			line: ctx.optionalOf(Line),
		})).properties;
		expect(await giving(line, new Line(given), "$r.email")).toEqual({
			got: handled.email,
		});
		expect(await giving(line, undefined, "$input")).toBeDefined();
		expect(await giving(undefined, given, "$r")).toEqual({ got: given });
	});

	test("a result returns rejects is an InvalidUseCaseStep with its issues (#295)", async () => {
		const error = await giving(
			Total,
			{ email: "nope", count: 0.5 },
			"$r",
		).catch((e) => e);
		expect(error.name).toBe("InvalidUseCaseStep");
		expect(error.details).toMatchObject({ index: 0, code: "invalid_result" });
		expect(error.message).toStartWith('Invalid step 0: the result "email" ');
		expect(error.message).toEndWith("(and 1 more).");
		expect(error.message).not.toContain("nope");
		expect(
			error.details.issues.map((issue: { path: unknown }) => issue.path),
		).toEqual([["email"], ["count"]]);
		const missing = await giving(Total, undefined, "$r").catch((e) => e);
		expect(missing.details.code).toBe("invalid_result");
	});

	test("returns must be a field, at declaration (#295)", () => {
		const step = { run: "a", fn: () => 1, returns: { email: "x" } };
		expect(
			invalidStep(() => stepsCase({ steps: [step, { return: {} }] })),
		).toMatchObject({ index: 0, code: "invalid_step" });
	});
});
