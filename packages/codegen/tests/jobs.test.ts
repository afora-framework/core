import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	compactSpec,
	deriveSpec,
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

/** `Place` enqueues by a step, `Remind` in code; `SendReceipt` reads its delivery. */
const shop: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: "inMemory",
	delivery: {},
	queues: { emails: { concurrency: 2 }, slow: {} },
	jobs: {
		chargeOrder: {
			run: "Billing.charge",
			context: { actor: "system", orderId: "$input.orderId" },
		},
		sendReceipt: {
			run: "SendReceipt",
			queue: "emails",
			maxAttempts: 3,
			lease: { minutes: 2, seconds: 30 },
			backoff: { first: { seconds: 30 }, factor: 2, max: { hours: 1 } },
		},
	},
	entities: {
		Mark: { fields: { order: "string", by: "string", attempt: "integer" } },
	},
	repositories: {
		Marks: { entity: "Mark", actions: ["create", "findMany"] },
	},
	exceptions: { NotAJob: { layer: "use-case" } },
	useCases: {
		Charge: {
			input: { fields: { orderId: "string" } },
			response: { fields: {} },
			context: { fields: { actor: "string", orderId: "string" } },
			dependencies: { marks: "Marks" },
			errors: ["NotAJob"],
			implementation: {
				steps: [
					{
						ensure: "exists",
						value: "$delivery.attempt",
						error: "NotAJob",
					},
					{
						create: "marks",
						value: {
							order: "$context.orderId",
							by: "$context.actor",
							attempt: "$delivery.attempt",
						},
					},
					{ return: {} },
				],
			},
		},
		Place: {
			input: { fields: { orderId: "string" } },
			response: { fields: { job: "string", stored: "boolean" } },
			implementation: {
				steps: [
					{
						enqueue: "chargeOrder",
						input: { orderId: "$input.orderId" },
						delay: { minutes: 5 },
						key: "$input.orderId",
						as: "job",
					},
					{ return: { job: "$job.id", stored: "$job.stored" } },
				],
			},
		},
		Remind: {
			input: { fields: { orderId: "string" } },
			response: { fields: {} },
			dependencies: { receipts: "jobs.sendReceipt" },
			implementation: { import: "../remind#Remind" },
		},
		SendReceipt: {
			input: { fields: { orderId: "string" } },
			response: { fields: {} },
			dependencies: { delivery: "CurrentDelivery", marks: "Marks" },
			implementation: { import: "../send-receipt#SendReceipt" },
		},
	},
	commands: {
		Billing: {
			context: { fields: { actor: "string", orderId: "string" } },
			useCases: { charge: "Charge" },
			transaction: true,
		},
		Shop: {
			useCases: { place: "Place", remind: "Remind" },
			transaction: true,
		},
	},
};
const HAND = {
	"src/remind.ts": `import { RemindBase } from "./domain/remind.use-case";

export class Remind extends RemindBase {
	override async execute({ receipts } = this.dependencies) {
		await receipts.enqueue({ orderId: this.input.orderId });
		return {};
	}
}
`,
	"src/send-receipt.ts": `import { SendReceiptBase } from "./domain/send-receipt.use-case";
import { Mark } from "./domain/entities";

export class SendReceipt extends SendReceiptBase {
	override async execute({ delivery, marks } = this.dependencies) {
		await marks.create(
			new Mark({
				order: this.input.orderId,
				by: "receipt",
				attempt: delivery?.attempt ?? 0,
			}),
		);
		return {};
	}
}
`,
};
const IMPORTS = {
	"useCases.Remind": "../remind#Remind",
	"useCases.SendReceipt": "../send-receipt#SendReceipt",
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Any = any;
const edit = (change: (copy: Any) => void): Spec => {
	const copy = JSON.parse(JSON.stringify(shop));
	change(copy);
	return copy;
};
const codes = (spec: unknown, extended = {}) =>
	validateSpec(spec, extended).map((i) => `${i.code}@${i.path.join(".")}`);
const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));
const fileOf = (spec: Spec, name: string) =>
	generate(spec).find((file) => file.path.endsWith(name))?.contents as string;

describe("jobs: validation", () => {
	test("the fixture is valid and fits the schema (#486)", () => {
		expect(validateSpec(shop)).toEqual([]);
		expect(Value.Check(specSchema, shop)).toBe(true);
		for (const change of [
			(c: Any) => (c.jobs.sendReceipt.lease = {}),
			(c: Any) => (c.jobs.sendReceipt.nope = 1),
			(c: Any) => (c.queues.emails.concurrency = 0),
			(c: Any) => delete c.useCases.Place.implementation.steps[0].input,
		]) {
			expect(Value.Check(specSchema, edit(change))).toBe(false);
		}
	});

	const PLACE = "useCases.Place.implementation.steps.0";
	const table: [string, (copy: Any) => void, string][] = [
		[
			"a queue that is not declared",
			(c) => (c.jobs.sendReceipt.queue = "email"),
			"unknown_queue@jobs.sendReceipt.queue",
		],
		[
			"a use case that is not there",
			(c) => (c.jobs.sendReceipt.run = "Nope"),
			"unknown_use_case@jobs.sendReceipt.run",
		],
		[
			"an operation that is not there",
			(c) => (c.jobs.chargeOrder.run = "Billing.nope"),
			"unknown_use_case@jobs.chargeOrder.run",
		],
		[
			"a contract",
			(c) => {
				delete c.useCases.SendReceipt.implementation;
				delete c.useCases.SendReceipt.dependencies;
			},
			"contract_only@jobs.sendReceipt.run",
		],
		[
			"a sensitive input",
			(c) => (c.useCases.SendReceipt.input.fields.secret = "password"),
			"sensitive_job_input@jobs.sendReceipt.run",
		],
		[
			"a sensitive input below another key",
			(c) =>
				(c.useCases.SendReceipt.input.fields.login = {
					fields: { secret: "password" },
					optional: true,
				}),
			"sensitive_job_input@jobs.sendReceipt.run",
		],
		[
			"a required context key with a default nobody gives (#554)",
			(c) => {
				c.commands.Billing.context.fields.locale = {
					type: "string",
					with: { default: "en" },
				};
			},
			"missing_job_context@jobs.chargeOrder.context",
		],
		[
			"a required context key nobody gives",
			(c) => delete c.jobs.chargeOrder.context.actor,
			"missing_job_context@jobs.chargeOrder.context",
		],
		[
			"a context key of the use case the command does not declare (#486)",
			(c) => {
				delete c.commands.Billing.context.fields.actor;
				delete c.jobs.chargeOrder.context.actor;
			},
			"missing_job_context@jobs.chargeOrder.context",
		],
		[
			"a context key that is not declared",
			(c) => (c.jobs.chargeOrder.context.role = "admin"),
			"unknown_key@jobs.chargeOrder.context.role",
		],
		[
			"a context reference to a key the input does not have",
			(c) => (c.jobs.chargeOrder.context.orderId = "$input.order"),
			"unknown_key@jobs.chargeOrder.context.orderId",
		],
		[
			"a context reference that is not to a key of the input",
			(c) => (c.jobs.chargeOrder.context.orderId = "$context.actor"),
			"invalid_reference@jobs.chargeOrder.context.orderId",
		],
		[
			"a context reference below a key of the input",
			(c) => (c.jobs.chargeOrder.context.orderId = "$input.orderId.id"),
			"invalid_reference@jobs.chargeOrder.context.orderId",
		],
		[
			"a context text that starts with $ and is no reference",
			(c) => (c.jobs.chargeOrder.context.orderId = "$5"),
			"invalid_reference@jobs.chargeOrder.context.orderId",
		],
		[
			"a context reference to an optional key",
			(c) =>
				(c.useCases.Charge.input.fields.orderId = {
					type: "string",
					optional: true,
				}),
			"invalid_job@jobs.chargeOrder.context.orderId",
		],
		[
			"an enqueue input without a required key",
			(c) => (c.useCases.Place.implementation.steps[0].input = {}),
			`invalid_step@${PLACE}.input`,
		],
		[
			"a literal enqueue input without a required key",
			(c) => (c.useCases.Place.implementation.steps[0].input = { literal: {} }),
			`invalid_step@${PLACE}.input`,
		],
		[
			"an enqueue input that is not an object",
			(c) => (c.useCases.Place.implementation.steps[0].input = "order"),
			`invalid_step@${PLACE}.input`,
		],
		[
			"a literal key that is empty",
			(c) => (c.useCases.Place.implementation.steps[0].key = ""),
			`invalid_step@${PLACE}.key`,
		],
		[
			"a literal key that is not a text",
			(c) => (c.useCases.Place.implementation.steps[0].key = { literal: 1 }),
			`invalid_step@${PLACE}.key`,
		],
		[
			"a date with no offset",
			(c) => {
				delete c.useCases.Place.implementation.steps[0].delay;
				c.useCases.Place.implementation.steps[0].at = "2027-01-01T09:00:00";
			},
			`invalid_step@${PLACE}.at`,
		],
		[
			"a day that does not exist",
			(c) => {
				delete c.useCases.Place.implementation.steps[0].delay;
				c.useCases.Place.implementation.steps[0].at = "2027-02-30T00:00:00Z";
			},
			`invalid_step@${PLACE}.at`,
		],
		[
			"a text that is not a date",
			(c) => {
				delete c.useCases.Place.implementation.steps[0].delay;
				c.useCases.Place.implementation.steps[0].at = "tomorrow";
			},
			`invalid_step@${PLACE}.at`,
		],
		[
			"a context nothing uses",
			(c) => (c.jobs.sendReceipt.context = { actor: "x" }),
			"invalid_job@jobs.sendReceipt.context",
		],
		[
			"a lease that is not a duration",
			(c) => (c.jobs.sendReceipt.lease = { weeks: 1 }),
			"invalid_job@jobs.sendReceipt.lease",
		],
		[
			"a lease longer than 100 years (#486)",
			(c) => (c.jobs.sendReceipt.lease = { days: 36_501 }),
			"invalid_job@jobs.sendReceipt.lease",
		],
		[
			"a backoff longer than 100 years (#486)",
			(c) => (c.jobs.sendReceipt.backoff.max = { days: 36_501 }),
			"invalid_job@jobs.sendReceipt.backoff.max",
		],
		[
			"a factor under 1",
			(c) => (c.jobs.sendReceipt.backoff.factor = 0.5),
			"invalid_job@jobs.sendReceipt.backoff.factor",
		],
		[
			"no attempts",
			(c) => (c.jobs.sendReceipt.maxAttempts = 0),
			"invalid_job@jobs.sendReceipt.maxAttempts",
		],
		[
			"an unknown key",
			(c) => (c.jobs.sendReceipt.retries = 3),
			"unknown_key@jobs.sendReceipt.retries",
		],
		[
			"a name that is not an identifier",
			(c) => (c.jobs["send-it"] = { run: "SendReceipt" }),
			"invalid_name@jobs.send-it",
		],
		[
			"the name schedules use",
			(c) => (c.jobs.schedule = { run: "SendReceipt" }),
			"invalid_name@jobs.schedule",
		],
		[
			"a concurrency that is not a whole number",
			(c) => (c.queues.emails.concurrency = 1.5),
			"invalid_queue@queues.emails.concurrency",
		],
		[
			"a queue that says two things",
			(c) => (c.delivery.queues = { emails: { concurrency: 9 } }),
			"queue_conflict@queues.emails",
		],
		[
			"a step for a job that is not there",
			(c) => (c.useCases.Place.implementation.steps[0].enqueue = "charge"),
			`unknown_job@${PLACE}.enqueue`,
		],
		[
			"a step with a key the job does not take",
			(c) => (c.useCases.Place.implementation.steps[0].input.total = 1),
			`unknown_key@${PLACE}.input`,
		],
		[
			"a step with a delay and a date",
			(c) =>
				(c.useCases.Place.implementation.steps[0].at = "2027-01-01T00:00:00Z"),
			`invalid_step@${PLACE}.at`,
		],
		[
			"a step with a delay of no unit",
			(c) => (c.useCases.Place.implementation.steps[0].delay = { weeks: 1 }),
			`invalid_step@${PLACE}.delay`,
		],
		[
			"a reference $delivery does not have",
			(c) =>
				(c.useCases.Charge.implementation.steps[1].value.attempt =
					"$delivery.queue"),
			"unknown_key@useCases.Charge.implementation.steps.1.value.attempt",
		],
		[
			"a dependency on a job that is not there",
			(c) => (c.useCases.Remind.dependencies.receipts = "jobs.sendReceit"),
			"unknown_dependency@useCases.Remind.dependencies.receipts",
		],
		[
			"a transaction over another provider than the one of delivery",
			(c) => {
				c.providers = { jobs: "inMemory" };
				c.delivery.provider = "jobs";
				c.useCases.Place.dependencies = { marks: "Marks" };
			},
			"invalid_delivery@delivery",
		],
	];
	for (const [name, change, code] of table) {
		test(`refuses ${name} (#486)`, () => {
			expect(codes(edit(change))).toEqual([code]);
		});
	}

	test("jobs and queues need a delivery, its own or inherited (#486)", () => {
		const bare: Any = edit((c) => delete c.delivery);
		expect(codes(bare)).toEqual([
			"missing_delivery@jobs",
			"missing_delivery@queues",
		]);
		const base: Spec = {
			version: 1,
			name: "base",
			delivery: {},
			queues: { mail: {} },
		};
		bare.extends = ["../base"];
		bare.jobs.sendReceipt.queue = "mail";
		expect(codes(bare, { "../base": { spec: base } })).toEqual([]);
	});

	test("a job of an extended spec is in scope, and its name is taken (#486)", () => {
		const base = edit((c) => {
			c.name = "base";
			delete c.useCases.Place;
			delete c.useCases.Remind;
			delete c.commands.Shop;
		});
		const app: Any = {
			version: 1,
			name: "app",
			extends: ["../base"],
			useCases: { Place: shop.useCases?.Place },
		};
		const extended = { "../base": { spec: base } };
		expect(codes(app, extended)).toEqual([]);
		app.jobs = { sendReceipt: { run: "SendReceipt" } };
		expect(codes(app, extended)).toEqual(["job_conflict@jobs.sendReceipt"]);
	});

	test("takes what may be right: references, escapes and a real date (#486)", () => {
		const spec = edit((c) => {
			c.jobs.chargeOrder.context.actor = { literal: "$5" };
			const [step] = c.useCases.Place.implementation.steps;
			delete step.delay;
			step.at = "2028-02-29T09:00:00+02:00";
			step.key = { literal: "$one" };
			step.input = { literal: { orderId: "$one" } };
		});
		expect(codes(spec)).toEqual([]);
		const given = edit((c) => {
			const [step] = c.useCases.Place.implementation.steps;
			delete step.delay;
			step.at = "$input.orderId";
			step.input = "$input";
		});
		expect(codes(given)).toEqual([]);
	});

	test("a use case cannot depend on a job that leads back to it, but a step may enqueue itself (#486)", () => {
		const looped = edit((c) => {
			c.useCases.SendReceipt.dependencies.again = "jobs.sendReceipt";
		});
		expect(codes(looped)).toContain("cycle@useCases.SendReceipt");
		const again = edit((c) => {
			c.jobs.place = { run: "Place" };
			c.useCases.Place.implementation.steps[0].enqueue = "place";
		});
		expect(codes(again)).toEqual([]);
	});

	test("a step may still bind the name delivery, and a service the name CurrentDelivery (#486)", () => {
		const spec = edit((c) => {
			c.useCases.Place.implementation.steps[0].as = "delivery";
			c.useCases.Place.implementation.steps[1].return = {
				job: "$delivery.id",
				stored: "$delivery.stored",
			};
			c.services = { CurrentDelivery: { import: "../own#current" } };
		});
		expect(codes(spec)).toEqual([]);
		expect(fileOf(spec, "send-receipt.use-case.ts")).toContain(
			'("CurrentDelivery")',
		);
	});
});

describe("jobs: derivation", () => {
	test("a use case only a job runs is not served (#486)", () => {
		const { spec, notes } = deriveSpec(
			edit((c) => {
				c.jobs = { sendReceipt: { run: "SendReceipt" } };
				delete c.commands;
				delete c.useCases.Place;
				c.outputs = { Api: { pipe: [] } };
			}),
		);
		const served = Object.values(spec.commands ?? {}).flatMap((command) =>
			Object.values(command.useCases),
		);
		expect(served).not.toContain("SendReceipt");
		expect(served).toContain("Remind");
		expect(notes).toContainEqual(
			expect.objectContaining({
				code: "internal_use_case",
				path: ["useCases", "SendReceipt"],
			}),
		);
	});

	test("is not told as left out when every output lists its commands (#486)", () => {
		const { notes } = deriveSpec(
			edit((c) => {
				c.jobs = { sendReceipt: { run: "SendReceipt" } };
				delete c.useCases.Place;
				c.commands = { Reminders: { useCases: { remind: "Remind" } } };
				c.outputs = { Api: { commands: ["Reminders"], pipe: [] } };
			}),
		);
		const left = notes.filter(({ code }) => code === "use_case_not_served");
		expect(left.map(({ path }) => path.join("."))).not.toContain(
			"useCases.SendReceipt",
		);
	});
});

describe("jobs: generation", () => {
	test("the application, the step and the dependencies (#486)", () => {
		const app = fileOf(shop, "application.ts");
		expect(app).toContain("queues: { emails: { concurrency: 2 }, slow: {} }");
		expect(app).toContain("run: SendReceipt");
		expect(app).toContain('run: "Billing.charge"');
		expect(fileOf(shop, "remind.use-case.ts")).toContain(
			'jobOf("sendReceipt", SendReceipt)',
		);
		expect(fileOf(shop, "send-receipt.use-case.ts")).toContain(
			'import { CurrentDelivery } from "@afora/core/experimental";',
		);
		expect(fileOf(shop, "use-cases.ts")).toContain('enqueue: "chargeOrder"');
	});

	test("JSON -> generate -> compile -> run -> extract is equal (#486)", async () => {
		const dir = await makeProject(generate(shop), HAND);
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
		const first = await App.commands.Shop.run("place", { orderId: "a" });
		expect(first.stored).toBe(true);
		expect(await App.commands.Shop.run("place", { orderId: "a" })).toEqual({
			job: first.job,
			stored: false,
		});
		await App.commands.Shop.run("remind", { orderId: "b" });
		await App.jobs.chargeOrder.enqueue({ orderId: "c" });
		expect((await App.deliveries.drain()).done).toBe(2);
		const marks = await App.repositories.Marks.findMany();
		expect(
			marks.map((mark: Any) => [mark.order, mark.by, mark.attempt]).sort(),
		).toEqual([
			["b", "receipt", 1],
			["c", "system", 1],
		]);

		const extracted = extractSpec(App, { imports: IMPORTS });
		expect(canonical(extracted)).toEqual(canonical(shop));
	}, 180_000);

	test("the canonical form has names and units in order, and no empty collection (#486)", () => {
		const spec = normalizeSpec(
			edit((c) => {
				c.queues = { b: {}, a: {}, emails: {} };
				c.jobs.sendReceipt.lease = { seconds: 30, minutes: 2 };
			}),
		);
		expect(Object.keys(spec.queues ?? {})).toEqual(["a", "b", "emails"]);
		expect(Object.keys(spec.jobs?.sendReceipt?.lease ?? {})).toEqual([
			"minutes",
			"seconds",
		]);
		const empty = normalizeSpec({
			version: 1,
			name: "x",
			queues: {},
			jobs: {},
		});
		expect(empty).not.toHaveProperty("queues");
		expect(empty).not.toHaveProperty("jobs");
	});
});
