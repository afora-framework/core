import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applicationOf, blueprintOf, inMemoryProvider } from "@afora/core";
import {
	Delivery,
	deliveriesOf,
	formulaEntriesOf,
	memoryQueue,
	queueBackendOf,
} from "@afora/core/experimental";
import { Value } from "typebox/value";
import { Requests } from "../../../src/std/formulas/entries.fixtures";
import {
	type CodegenOptions,
	discoverCatalog,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";

const OPTIONS: CodegenOptions = {
	queues: [
		{
			name: "pigeon",
			module: "@acme/pigeon",
			export: "pigeonQueue",
			capabilities: { maxDelay: 900_000, uniqueKeys: false, ordering: false },
			options: {
				type: "object",
				required: ["loft"],
				additionalProperties: false,
				properties: { loft: { type: "string" } },
			},
		},
	],
};
const BACKEND = { use: "pigeon", options: { loft: "north" } };

/** A spec whose job `mail` waits in `mails`, with `more` over it. */
const specOf = (more: object = {}, step: object = {}): Spec =>
	({
		version: 1,
		name: "office",
		output: { dir: "src" },
		provider: "inMemory",
		delivery: {},
		queues: { mails: { concurrency: 2, backend: BACKEND } },
		jobs: { mail: { run: "Mail", queue: "mails" } },
		useCases: {
			Mail: {
				input: { fields: { to: "string" } },
				response: { fields: {} },
				implementation: { steps: [{ return: {} }] },
			},
			Ask: {
				input: { fields: { to: "string" } },
				response: { fields: {} },
				implementation: {
					steps: [
						{ enqueue: "mail", input: { to: "$input.to" }, ...step },
						{ return: {} },
					],
				},
			},
		},
		...more,
	}) as unknown as Spec;
const issuesOf = (spec: Spec, options = OPTIONS) =>
	validateSpec(spec, {}, options).map(
		({ path, code }) => `${code}@${path.join(".")}`,
	);
const withBackend = (backend: unknown) =>
	specOf({ queues: { mails: { backend } } });

const made: string[] = [];
afterEach(async () => {
	for (const dir of made.splice(0)) await rm(dir, { recursive: true });
});

describe("the backend of a queue in a spec", () => {
	test("is in the schema, and valid with the catalog of its package (#488)", () => {
		expect(issuesOf(specOf())).toEqual([]);
		expect(issuesOf(withBackend({ import: "./queues.ts#mails" }))).toEqual([]);
		expect(Value.Check(specSchema, specOf())).toBe(true);
		expect(
			Value.Check(specSchema, withBackend({ import: "./queues.ts#mails" })),
		).toBe(true);
		expect(Value.Check(specSchema, withBackend("pigeon"))).toBe(false);
	});

	test("a backend, an option or a shape it does not know is an issue at its place (#488)", () => {
		const at = "queues.mails.backend";
		expect(issuesOf(withBackend({ use: "owl" }))).toEqual([
			`unknown_queue_backend@${at}.use`,
		]);
		expect(issuesOf(specOf(), {})).toEqual([`unknown_queue_backend@${at}.use`]);
		expect(issuesOf(withBackend({ use: "pigeon" }))).toEqual([
			`invalid_queue_options@${at}.options.loft`,
		]);
		expect(
			issuesOf(withBackend({ use: "pigeon", options: { loft: 1 } })),
		).toEqual([`invalid_queue_options@${at}.options.loft`]);
		expect(issuesOf(withBackend({ ...BACKEND, secret: "x" }))).toEqual([
			`unknown_key@${at}.secret`,
		]);
		expect(issuesOf(withBackend("pigeon"))).toEqual([`invalid_queue@${at}`]);
		expect(
			issuesOf(
				specOf({ delivery: { queues: { other: { backend: BACKEND } } } }),
			),
		).toEqual(["unknown_key@delivery.queues.other.backend"]);
	});

	test("maxAttempts, lease and backoff are refused in its jobs (#488)", () => {
		const job = {
			run: "Mail",
			queue: "mails",
			maxAttempts: 3,
			lease: { minutes: 1 },
			backoff: { factor: 2 },
		};
		expect(issuesOf(specOf({ jobs: { mail: job } }))).toEqual([
			"queue_backend_limit@jobs.mail.backoff",
			"queue_backend_limit@jobs.mail.lease",
			"queue_backend_limit@jobs.mail.maxAttempts",
		]);
		expect(
			issuesOf(specOf({ jobs: { mail: job }, queues: { mails: {} } })),
		).toEqual([]);
	});

	test("a key or a delay beyond what it can do is refused in a step (#488)", () => {
		const at = "useCases.Ask.implementation.steps.0";
		expect(issuesOf(specOf({}, { key: "$input.to" }))).toEqual([
			`queue_backend_limit@${at}.key`,
		]);
		expect(issuesOf(specOf({}, { delay: { hours: 1 } }))).toEqual([
			`queue_backend_limit@${at}.delay`,
		]);
		expect(issuesOf(specOf({}, { delay: { minutes: 15 } }))).toEqual([]);
	});

	test("two queues are not the same one outside (#488)", () => {
		const two = (other: object) =>
			issuesOf(
				specOf({ queues: { mails: { backend: BACKEND }, more: other } }),
			);
		expect(
			two({
				concurrency: 9,
				backend: { options: { loft: "north" }, use: "pigeon" },
			}),
		).toEqual(["queue_conflict@queues.more"]);
		expect(
			two({ backend: { use: "pigeon", options: { loft: "south" } } }),
		).toEqual([]);
	});

	test("it holds no event, and delivery.queues does not tune it (#488)", () => {
		expect(
			issuesOf(specOf({ queues: { mails: {}, events: { backend: BACKEND } } })),
		).toEqual(["queue_backend_limit@queues.events"]);
		expect(
			issuesOf(specOf({ delivery: { queues: { mails: { concurrency: 2 } } } })),
		).toEqual(["queue_backend_limit@delivery.queues.mails"]);
	});

	test("is generated as a call of its function, and a spec without one as before (#488)", () => {
		const appOf = (spec: Spec) => {
			const file = generate(spec, {}, OPTIONS).find(({ path }) =>
				path.endsWith("application.ts"),
			);
			return file?.contents as string;
		};
		const code = appOf(specOf());
		expect(code).toContain('import { pigeonQueue } from "@acme/pigeon";');
		expect(code).toMatch(
			/mails: \{\s*concurrency: 2,\s*backend: pigeonQueue\(\{ loft: "north" \}\),?\s*\}/,
		);
		expect(appOf(withBackend({ import: "./queues.ts#mails" }))).toContain(
			"backend: mails",
		);
		const plain = appOf(specOf({ queues: { mails: { concurrency: 2 } } }));
		expect(plain).toContain("queues: { mails: { concurrency: 2 } }");
		expect(plain).not.toContain("backend");
	});

	test("comes back from an application as it was written (#488)", () => {
		const appWith = (opaque: boolean) => {
			const Deliveries = deliveriesOf();
			return applicationOf({
				name: "office",
				provider: inMemoryProvider(),
				entities: { Delivery },
				blueprints: { Empty: blueprintOf(() => ({})) },
				repositories: { Deliveries },
				delivery: { repository: Deliveries },
				queues: {
					mails: {
						concurrency: 2,
						backend: queueBackendOf({
							...memoryQueue(),
							name: "pigeon",
							options: { loft: "north" },
							opaque,
						}),
					},
				},
			});
		};
		const { queues } = extractSpec(appWith(false));
		expect(queues).toEqual({ mails: { concurrency: 2, backend: BACKEND } });
		expect(() => extractSpec(appWith(true))).toThrow("queues.mails.backend");
		expect(
			extractSpec(appWith(true), {
				imports: { "queues.mails.backend": "./queues.ts#mails" },
			}).queues,
		).toEqual({
			mails: { concurrency: 2, backend: { import: "./queues.ts#mails" } },
		});
		expect(normalizeSpec(specOf()).queues).toEqual(queues);
	});

	test('is found in the "afora" field of a package, with nothing imported (#488)', async () => {
		const root = await mkdtemp(join(tmpdir(), "afora-j-"));
		made.push(root);
		const install = async (name: string, queues: unknown) => {
			const dir = join(root, "node_modules", name);
			await mkdir(dir, { recursive: true });
			await writeFile(
				join(dir, "package.json"),
				JSON.stringify({ name, afora: { queues } }),
			);
		};
		const [{ module: _, ...entry }] = OPTIONS.queues as never as [
			{ module: string },
		];
		await writeFile(
			join(root, "package.json"),
			JSON.stringify({ dependencies: { pigeon: "1", other: "1" } }),
		);
		await install("pigeon", [entry]);
		const found = await discoverCatalog(root);
		expect(found.issues).toEqual([]);
		expect(found.queues).toEqual([
			{ ...entry, module: "pigeon", package: "pigeon" } as never,
		]);
		expect(issuesOf(specOf(), found)).toEqual([]);
		await install("other", [entry]);
		const both = await discoverCatalog(root);
		expect(both.queues).toEqual([]);
		expect(both.issues[0]?.code).toBe("invalid_queue_catalog");
		expect(both.issues[0]?.message).toContain('"import"');
	});

	test("the catalog of @afora/sqs takes the url of a queue, and no credential (#488)", async () => {
		const { afora } = await Bun.file(
			join(import.meta.dir, "../../sqs/package.json"),
		).json();
		const url = "https://sqs.us-east-1.amazonaws.com/123456789012/mails";
		const sqs = (options: object) =>
			withBackend({ use: "sqs", options: { url, ...options } });
		expect(issuesOf(sqs({}), afora)).toEqual([]);
		expect(issuesOf(sqs({ accessKeyId: "AKID" }), afora)).toEqual([
			"invalid_queue_options@queues.mails.backend.options.accessKeyId",
		]);
		const contents = generate(sqs({}), {}, afora)
			.map((file) => file.contents)
			.join("\n");
		expect(contents).toContain('import { sqsQueue } from "@afora/sqs";');
	});

	test("the job and the subscription of a formula are held to it too (#488)", () => {
		const open = { public: true };
		const formulas = formulaEntriesOf(Requests, {
			module: "../../requests",
			export: "Requests",
		});
		const spec = {
			version: 1,
			name: "desk",
			provider: "inMemory",
			delivery: {},
			queues: { default: { backend: BACKEND } },
			entities: {
				Item: {
					fields: { title: "text" },
					formulas: [{ use: "requestable", attempts: 3 }],
				},
			},
			repositories: { Items: { entity: "Item" } },
			commands: {
				Desk: {
					transaction: true,
					resources: {
						Items: {
							path: "/items",
							actions: ["create"],
							access: { create: open, mark: open, latest: open },
						},
					},
				},
			},
		} as unknown as Spec;
		const options = { ...OPTIONS, formulas };
		const issues = validateSpec(spec, {}, options);
		expect(issues.map(({ code, path }) => `${code}@${path.join(".")}`)).toEqual(
			[
				"queue_backend_limit@entities.Item.formulas",
				"queue_backend_limit@entities.Item.formulas",
			],
		);
		expect(issues[0]?.message).toStartWith(
			'The job "nightly" of the formula "requestable": ',
		);
		expect(issues[1]?.message).toStartWith(
			'The subscription "onRequest" of the formula "requestable": ',
		);
	});
});
