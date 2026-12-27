import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	compactSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { BIOME, makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const site: Spec = {
	version: 1,
	name: "site",
	output: { dir: "src/domain" },
	provider: "inMemory",
	delivery: {},
	jobs: { cleanup: { run: "Cleanup" }, sync: { run: "Sync" } },
	schedules: {
		nightly: { job: "cleanup", cron: "0 3 * * *", input: { days: 30 } },
		poll: { job: "sync", every: { minutes: 5 } },
	},
	entities: { Mark: { fields: { days: "integer" } } },
	repositories: {
		Marks: { entity: "Mark", actions: ["create", "findMany"] },
	},
	useCases: {
		Cleanup: {
			input: { fields: { days: "integer" } },
			response: { fields: {} },
			dependencies: { marks: "Marks" },
			implementation: {
				steps: [
					{ create: "marks", value: { days: "$input.days" } },
					{ return: {} },
				],
			},
		},
		Sync: {
			input: { fields: {} },
			response: { fields: {} },
			implementation: { steps: [{ return: {} }] },
		},
	},
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Any = any;
const edit = (change: (copy: Any) => void): Spec => {
	const copy = JSON.parse(JSON.stringify(site));
	change(copy);
	return copy;
};
const codes = (spec: unknown, extended = {}) =>
	validateSpec(spec, extended).map((i) => `${i.code}@${i.path.join(".")}`);

describe("schedules: validation", () => {
	test("the fixture is valid and fits the schema (#198)", () => {
		expect(validateSpec(site)).toEqual([]);
		expect(Value.Check(specSchema, site)).toBe(true);
		for (const change of [
			(c: Any) => (c.schedules.poll.every = {}),
			(c: Any) => (c.schedules.poll.zone = "UTC"),
			(c: Any) => delete c.schedules.poll.job,
		]) {
			expect(Value.Check(specSchema, edit(change))).toBe(false);
		}
	});

	const table: [string, (copy: Any) => void, string][] = [
		[
			"a job that is not there",
			(c) => (c.schedules.poll.job = "synk"),
			"unknown_job@schedules.poll.job",
		],
		[
			"neither every nor cron",
			(c) => delete c.schedules.poll.every,
			"invalid_schedule@schedules.poll",
		],
		[
			"both every and cron",
			(c) => (c.schedules.poll.cron = "* * * * *"),
			"invalid_schedule@schedules.poll",
		],
		[
			"a cron that never happens",
			(c) => (c.schedules.nightly.cron = "0 0 30 2 *"),
			"invalid_schedule@schedules.nightly.cron",
		],
		[
			"an every under a minute",
			(c) => (c.schedules.poll.every = { seconds: 10 }),
			"invalid_schedule@schedules.poll.every",
		],
		[
			"an input key the job does not take",
			(c) => (c.schedules.nightly.input.day = 1),
			"unknown_key@schedules.nightly.input.day",
		],
		[
			"a required input key with a default nobody gives (#554)",
			(c) => {
				c.useCases[c.jobs[c.schedules.nightly.job].run].input.fields.kind = {
					enum: ["full", "partial"],
					default: "full",
				};
			},
			"missing_schedule_input@schedules.nightly.input",
		],
		[
			"a required input key nobody gives",
			(c) => delete c.schedules.nightly.input,
			"missing_schedule_input@schedules.nightly.input",
		],
		[
			"an input that is not values by key",
			(c) => (c.schedules.nightly.input = [1]),
			"invalid_schedule@schedules.nightly.input",
		],
		[
			"an unknown key",
			(c) => (c.schedules.poll.jitter = 1),
			"unknown_key@schedules.poll.jitter",
		],
		[
			"a name that is not an identifier",
			(c) => (c.schedules["each-day"] = c.schedules.poll),
			"invalid_name@schedules.each-day",
		],
		[
			"schedules that are not by name",
			(c) => (c.schedules = []),
			"invalid_schedule@schedules",
		],
	];
	for (const [name, change, code] of table) {
		test(`refuses ${name} (#198)`, () => {
			expect(codes(edit(change))).toEqual([code]);
		});
	}

	test("schedules an inherited job, and no two have one name (#198)", () => {
		const app: Any = {
			version: 1,
			name: "app",
			extends: ["../site"],
			schedules: { hourly: { job: "sync", every: { hours: 1 } } },
		};
		const extended: Any = { "../site": { spec: site } };
		expect(codes(app, extended)).toEqual([]);
		app.schedules.poll = { job: "sync", every: { hours: 1 } };
		expect(codes(app, extended)).toEqual(["schedule_conflict@schedules.poll"]);
	});
});

describe("schedules: generation", () => {
	test("JSON -> generate -> compile -> run -> extract is equal (#198)", async () => {
		const dir = await makeProject(generate(site), {});
		projects.push(dir);
		await Bun.write(
			join(dir, "biome.json"),
			JSON.stringify({
				formatter: { indentStyle: "tab" },
				javascript: { formatter: { quoteStyle: "double" } },
				linter: { rules: { preset: "recommended" } },
				assist: { actions: { source: { organizeImports: "on" } } },
			}),
		);
		const [biome, tsc] = await Promise.all([
			run(dir, BIOME, "check", `--config-path=${dir}`, join(dir, "src/domain")),
			run(dir, "bunx", "tsc", "--noEmit", "-p", dir),
		]);
		expect(tsc.output).toBe("");
		expect(biome.output).not.toContain("error");
		expect(biome.code).toBe(0);

		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		expect((await App.schedules.nightly.run()).stored).toBe(true);
		await App.deliveries.drain();
		const marks = await App.repositories.Marks.findMany();
		expect(marks[0].days).toBe(30);

		const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));
		expect(canonical(extractSpec(App))).toEqual(canonical(site));
	}, 180_000);

	test("the canonical form has names and units in order, and no empty collection (#198)", () => {
		const { schedules } = normalizeSpec(
			edit((c) => {
				c.schedules = {
					b: { every: { seconds: 30, minutes: 2 }, job: "sync" },
					a: { cron: "0 3 * * *", job: "sync" },
				};
			}),
		);
		expect(JSON.stringify(schedules)).toBe(
			'{"a":{"job":"sync","cron":"0 3 * * *"},"b":{"job":"sync","every":{"minutes":2,"seconds":30}}}',
		);
		expect(
			normalizeSpec({ version: 1, name: "x", schedules: {} }),
		).not.toHaveProperty("schedules");
	});
});
