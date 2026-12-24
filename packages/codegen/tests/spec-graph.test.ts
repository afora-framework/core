import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import {
	type CodegenOptions,
	deriveSpec,
	findNode,
	loadSpec,
	type ResolvedSpec,
	type Spec,
	sliceOf,
	specGraphOf,
	specOfNodes,
	validateSpec,
} from "../src";

// Some validate each recorded spec once per declaration.
setDefaultTimeout(60_000);

const root = join(import.meta.dir, "../../..");
type Json = Record<string, unknown>;
type Extended = Readonly<Record<string, ResolvedSpec>>;

const catalogs = ["hono", "drizzle", "ws", "mail", "mcp", "elysia"].map(
	(name) =>
		JSON.parse(
			readFileSync(join(root, "packages", name, "package.json"), "utf8"),
		).afora ?? {},
);
const options: CodegenOptions = {
	providers: catalogs.flatMap(({ providers }) => providers ?? []),
	stages: catalogs.flatMap(({ stages }) => stages ?? []),
	services: catalogs.flatMap(({ services }) => services ?? []),
};

/** One of everything a spec has had since 27.2: jobs, queues, schedules, subscriptions, services, environments and providers. */
const EVERYTHING = {
	version: 1,
	provider: "main",
	providers: { main: "inMemory", audit: "inMemory" },
	publishers: { realtime: { import: "./realtime.ts#hub" } },
	services: { mailer: { import: "./mailer.ts#mailer" } },
	delivery: {},
	idempotency: { provider: "main" },
	queues: { mail: { concurrency: 2 } },
	jobs: { sendReceipt: { run: "SendReceipt", queue: "mail" } },
	schedules: {
		nightly: { job: "sendReceipt", cron: "0 3 * * *", input: { orderId: "1" } },
	},
	subscriptions: {
		onPlaced: {
			on: "Order.placed",
			run: "Mail.send",
			input: { orderId: "$event.id" },
		},
	},
	properties: { Amount: { base: "integer", with: { min: 1 } } },
	blueprints: { Line: { fields: { amount: "Amount" } } },
	environments: { Settings: { fields: { region: "text" } } },
	exceptions: { Closed: { layer: "use-case", status: 409 } },
	entities: {
		Customer: { fields: { email: "email" } },
		Order: {
			fields: { customer: "Customer", lines: "Line[]", total: "Amount" },
			events: { onCreate: "placed" },
		},
		Entry: { fields: { text: "text" } },
	},
	repositories: {
		Customers: { entity: "Customer" },
		Orders: { entity: "Order", environments: ["Settings"] },
		Entries: { entity: "Entry", provider: "audit" },
	},
	useCases: {
		CreateCustomer: { generic: "create", repository: "Customers" },
		CreateEntry: { generic: "create", repository: "Entries" },
		PlaceOrder: {
			generic: "create",
			repository: "Orders",
			idempotent: true,
			options: { errors: { notFound: "Closed" } },
		},
		SendReceipt: {
			input: { fields: { orderId: "string" } },
			response: { fields: { orderId: "string" } },
			dependencies: { mailer: "mailer", settings: "Settings" },
			implementation: { import: "../handlers/send.ts#SendReceipt" },
		},
		Remind: {
			input: { fields: { orderId: "string" } },
			response: { fields: { orderId: "string" } },
			implementation: {
				steps: [
					{ enqueue: "sendReceipt", input: { orderId: "$input.orderId" } },
					{ return: { orderId: "$input.orderId" } },
				],
			},
		},
	},
	commands: {
		Shop: {
			useCases: {
				customer: "CreateCustomer",
				place: "PlaceOrder",
				remind: "Remind",
			},
			transaction: true,
			events: {
				policy: "publishEvents",
				options: { publisher: "realtime", topic: "orders" },
			},
		},
		Audit: { useCases: { entry: "CreateEntry" } },
		Mail: { useCases: { send: "SendReceipt" } },
	},
	outputs: { Api: { commands: ["Shop"], pipe: [{ sink: "openapi" }] } },
};

/** The specs in the repository: the recorded runs, the examples and those of the benchmarks and the conformance suite. */
const paths = ["examples", "bench", "tests/conformance"]
	.flatMap((dir) => [...new Glob(`${dir}/**/*afora.json`).scanSync(root)])
	.filter((path) => !path.includes("node_modules"))
	.sort();
const recorded = (
	await Promise.all(
		paths.map(async (path) => {
			const { spec, extended } = await loadSpec(join(root, path), options);
			return { path, spec: spec as unknown as Json, extended };
		}),
	)
).filter(
	({ spec, extended }) => validateSpec(spec, extended, options).length === 0,
);
const samples: { path: string; spec: Json; extended: Extended }[] = [
	{ path: "one of everything", spec: EVERYTHING, extended: {} },
	...recorded,
];

const COLLECTIONS = [
	"properties",
	"blueprints",
	"records",
	"entities",
	"views",
	"environments",
	"repositories",
	"exceptions",
	"useCases",
	"commands",
	"outputs",
];
const NAMED = [
	"providers",
	"publishers",
	"services",
	"remotes",
	"queues",
	"jobs",
	"schedules",
	"subscriptions",
	"teams",
];
const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Each entry of `spec` that is a node: its id and where it is. */
const entriesOf = (spec: Json) =>
	[...COLLECTIONS, ...NAMED].flatMap((key) =>
		Object.keys(isObject(spec[key]) ? (spec[key] as Json) : {}).map((name) => ({
			id: COLLECTIONS.includes(key) ? name : `${key}.${name}`,
			key,
			name,
		})),
	);

describe("specGraphOf", () => {
	test("reads the recorded runs of beta.4, beta.5 and rc.1 and the examples (#475)", () => {
		expect(recorded.length).toBeGreaterThan(50);
		expect(validateSpec(EVERYTHING, {}, options)).toEqual([]);
	});

	test("every declaration is a node (#475)", () => {
		for (const { path, spec, extended } of samples) {
			const graph = specGraphOf(spec, extended, options);
			const missing = entriesOf(spec).filter(({ id }) => !graph.has(id));
			expect({ path, missing }).toEqual({ path, missing: [] });
		}
	});

	test("every reference validateSpec resolves is an edge (#475)", () => {
		// Without a declaration, what names it is an issue: each new one is at a
		// node with an edge to it.
		for (const { path, spec, extended } of samples) {
			const { spec: complete } = deriveSpec(
				spec as unknown as Spec,
				extended,
				options,
			);
			const whole = complete as unknown as Json;
			const graph = specGraphOf(spec, extended, options);
			for (const { id, key, name } of entriesOf(whole)) {
				const { [name]: _, ...rest } = whole[key] as Json;
				const without = { ...whole, [key]: rest };
				const lacking = validateSpec(without, extended, options)
					.filter(({ code }) => /^(unknown|missing|unresolved)_/.test(code))
					.map((issue) => {
						const [at, named] = issue.path.map(String);
						return COLLECTIONS.includes(at as string)
							? named
							: NAMED.includes(at as string)
								? `${at}.${named}`
								: at;
					})
					.filter((from) => from !== undefined && from !== id)
					.filter((from) => {
						return !graph.get(from as string)?.references.includes(id);
					});
				expect({ path, id, lacking }).toEqual({ path, id, lacking: [] });
			}
		}
	});

	test("the edges of each kind of declaration (#475)", () => {
		const graph = specGraphOf(EVERYTHING, {}, options);
		const edges = (id: string) => [...(graph.get(id)?.references ?? [])].sort();
		expect({
			Amount: edges("Amount"),
			Line: edges("Line"),
			Order: edges("Order"),
			Orders: edges("Orders"),
			Entries: edges("Entries"),
			PlaceOrder: edges("PlaceOrder"),
			SendReceipt: edges("SendReceipt"),
			Remind: edges("Remind"),
			Shop: edges("Shop"),
			Api: edges("Api"),
			job: edges("jobs.sendReceipt"),
			queue: edges("queues.mail"),
			schedule: edges("schedules.nightly"),
			subscription: edges("subscriptions.onPlaced"),
			delivery: edges("delivery"),
			idempotency: edges("idempotency"),
			provider: edges("provider"),
		}).toEqual({
			Amount: [],
			Line: ["Amount"],
			Order: ["Amount", "Customer", "Line"],
			Orders: ["Customers", "Order", "Settings", "provider"],
			Entries: ["Entry", "providers.audit"],
			PlaceOrder: ["Closed", "Orders", "idempotency"],
			SendReceipt: ["Settings", "services.mailer"],
			Remind: ["jobs.sendReceipt"],
			Shop: ["CreateCustomer", "PlaceOrder", "Remind", "publishers.realtime"],
			Api: ["Closed", "Shop"],
			job: ["SendReceipt", "delivery", "queues.mail"],
			queue: ["delivery"],
			schedule: ["jobs.sendReceipt"],
			subscription: ["Mail", "Order", "SendReceipt", "delivery"],
			delivery: ["provider"],
			idempotency: ["providers.main"],
			provider: ["providers.main"],
		});
	});

	test("what runs an operation has an edge to the command and to the use case (#475)", () => {
		const graph = specGraphOf(
			{
				...EVERYTHING,
				jobs: { sendReceipt: { run: "Mail.send", queue: "mail" } },
			},
			{},
			options,
		);
		for (const id of ["jobs.sendReceipt", "subscriptions.onPlaced"]) {
			expect(graph.get(id)?.references).toContain("Mail");
			expect(graph.get(id)?.references).toContain("SendReceipt");
		}
	});

	test("an inherited declaration is a node that says where it comes from (#475)", () => {
		const base = {
			version: 1,
			name: "library",
			entities: { Author: { fields: { name: "text" } } },
		} as unknown as Spec;
		const spec = {
			version: 1,
			extends: ["../library"],
			entities: { Book: { fields: { author: "Author" } } },
		};
		const graph = specGraphOf(spec, { "../library": { spec: base } });
		const { nodes } = sliceOf(graph, "Book");
		expect(nodes.map(({ id, inherited }) => [id, inherited])).toEqual([
			["Book", undefined],
			["Author", "library"],
		]);
		expect(specOfNodes(nodes)).toEqual({
			spec: { entities: { Book: { fields: { author: "Author" } } } },
			inherited: { entities: { Author: { fields: { name: "text" } } } },
		} as never);
	});

	test("an invalid spec gives the nodes it can, and never throws (#475)", () => {
		for (const spec of [
			null,
			[],
			{ entities: [] },
			{ entities: { A: null, B: { fields: 1 } }, jobs: { a: 1 } },
			{
				useCases: { X: { implementation: { steps: [1, null] } } },
				outputs: { O: { pipe: 3, statuses: [] } },
				commands: { __proto__: null, C: { useCases: [1], events: 2 } },
				subscriptions: { s: { on: 1, run: {} } },
			},
		]) {
			expect(() => specGraphOf(spec)).not.toThrow();
		}
	});
});

test("a spec nested deeper than the stack gives an empty graph, and validateSpec an issue (#468)", () => {
	let field: unknown = "text";
	for (let level = 0; level < 10_000; level++) field = { fields: { a: field } };
	const spec = { version: 1, blueprints: { B: { fields: { a: field } } } };
	expect(specGraphOf(spec).size).toBe(0);
	expect(validateSpec(spec).map(({ code }) => code)).toEqual([
		"internal_error",
	]);
});

describe("sliceOf", () => {
	test("a slice of any node, put back into an empty spec with its references, validates (#475)", () => {
		for (const { path, spec, extended } of samples) {
			const graph = specGraphOf(spec, extended, options);
			for (const id of graph.keys()) {
				const slice = sliceOf(graph, id);
				const needed = slice.names.flatMap(
					(name) => sliceOf(graph, name, { depth: Infinity }).nodes,
				);
				const { spec: part } = specOfNodes([...slice.nodes, ...needed]);
				const issues = validateSpec(
					{
						version: 1,
						...(spec.extends ? { extends: spec.extends } : {}),
						...part,
					},
					extended,
					options,
				);
				expect({ path, id, issues }).toEqual({ path, id, issues: [] });
			}
		}
	});

	test("gives the node, what it refers to, and only the names one step further (#475)", () => {
		const graph = specGraphOf(EVERYTHING, {}, options);
		const ids = (depth?: number) => {
			const slice = sliceOf(graph, "Shop", { depth });
			return [slice.nodes.length, slice.names.length];
		};
		const none = sliceOf(graph, "Remind", { depth: 0 });
		expect(none.nodes.map(({ id }) => id)).toEqual(["Remind"]);
		expect(none.names).toEqual(["jobs.sendReceipt"]);
		const one = sliceOf(graph, "Remind");
		expect(one.nodes.map(({ id }) => id)).toEqual([
			"Remind",
			"jobs.sendReceipt",
		]);
		expect([...one.names].sort()).toEqual([
			"SendReceipt",
			"delivery",
			"queues.mail",
		]);
		expect(ids(Infinity)[1]).toBe(0);
		expect(sliceOf(graph, "Nobody")).toEqual({ nodes: [], names: [] });
	});
});

describe("findNode", () => {
	const graph = specGraphOf(EVERYTHING, {}, options);
	test("takes an id, the end of one or a path (#475)", () => {
		expect(findNode(graph, "Order").ids).toEqual(["Order"]);
		expect(findNode(graph, "entities.Order").ids).toEqual(["Order"]);
		expect(findNode(graph, "sendReceipt").ids).toEqual(["jobs.sendReceipt"]);
		expect(findNode(graph, "commands.Order").ids).toEqual([]);
	});
	test("an unknown name gives those it was likely meant to be (#475)", () => {
		expect(findNode(graph, "Ordr")).toEqual({
			ids: [],
			suggestions: ["Order", "Orders"],
		});
		expect(findNode(graph, "Zebra")).toEqual({ ids: [], suggestions: [] });
	});
});
