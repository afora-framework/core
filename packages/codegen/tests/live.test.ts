import { afterAll, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	generateClient,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #369: `live` of a use case in afora.json.

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const PACKAGES = resolve(import.meta.dir, "../..");
// biome-ignore lint/suspicious/noExplicitAny: a spec that each case changes
type Any = any;

const spec: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: "main",
	providers: { main: "inMemory" },
	publishers: { live: { import: "../live#live" } },
	entities: {
		Order: { fields: { item: "text" }, events: { onCreate: ["placed"] } },
	},
	repositories: {
		Orders: {
			entity: "Order",
			actions: ["create", "findById", "findPage"],
			scans: "allow",
		},
	},
	useCases: {
		Place: { generic: "create", repository: "Orders" },
		ListOrders: {
			generic: "list",
			repository: "Orders",
			route: { method: "get", path: "/orders" },
			access: { public: true },
		},
		GetOrder: {
			generic: "get",
			repository: "Orders",
			route: { method: "get", path: "/orders/{id}" },
			access: { public: true },
			live: { topics: ["orders/{input.id}/placed"] },
		},
		Show: {
			input: { fields: { id: "text", note: "text?" } },
			response: { fields: { id: "text" } },
			route: { method: "get", path: "/shown/{id}" },
			access: { public: true },
			live: { topics: ["orders/{input.id}/placed", "shop"] },
			implementation: { steps: [{ return: { id: "$input.id" } }] },
		},
	},
	commands: {
		Shop: {
			useCases: {
				place: "Place",
				list: "ListOrders",
				get: "GetOrder",
				show: "Show",
			},
			events: {
				policy: "publishEvents",
				options: { publisher: "live", topic: "orders/{id}/{event}" },
			},
		},
		Desk: {
			useCases: { place: "Place" },
			events: {
				policy: "publishEvents",
				options: { publisher: "live", topic: "shop" },
			},
		},
	},
	outputs: {
		Api: {
			commands: ["Shop"],
			pipe: [
				{
					transform: "sse",
					options: {
						path: "/events",
						topics: [],
						publisher: "live",
						access: { public: true },
						live: true,
					},
				},
				{ sink: "hono" },
			],
		},
	},
};
const stagesAt = (ws: string, hono: string) =>
	[
		{ name: "sse", module: ws, export: "sse", kind: "transform" },
		{ name: "hono", module: hono, export: "hono", kind: "sink" },
	] as const;
const stages = stagesAt("@afora/ws", "@afora/hono");

/** The issues of the spec with `change` made to it. */
const issuesOf = (change: (spec: Any) => void) => {
	const changed = structuredClone(spec);
	change(changed);
	return validateSpec(changed, {}, { stages }).map(
		({ path, message }) => `${path.join(".")}: ${message}`,
	);
};

describe("live in afora.json", () => {
	test("is in the schema, generated, described and extracted back unchanged (#369)", async () => {
		expect(Value.Check(specSchema, spec)).toBe(true);
		expect(validateSpec(spec, {}, { stages })).toEqual([]);
		const local = stagesAt("../stages", "../stages");
		const dir = await makeProject(generate(spec, {}, { stages: local }), {
			"src/stages.ts": `export { hono } from "${PACKAGES}/hono/src/index";\nexport { sse } from "${PACKAGES}/ws/src/index";\n`,
			"src/live.ts": `import { wsHub } from "${PACKAGES}/ws/src/index";\nexport const live = wsHub();\n`,
		});
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { useCases } = App.describe();
		expect(useCases.Show.live).toEqual({
			topics: ["orders/{input.id}/placed", "shop"],
		});
		expect(useCases.GetOrder.live).toEqual({
			topics: ["orders/{input.id}/placed"],
		});
		// A list cannot follow the topic of each order: the other one is derived.
		expect(useCases.ListOrders.live).toEqual({
			topics: ["shop"],
			derived: true,
		});
		const extracted = extractSpec(App, {
			imports: { "publishers.live": "../live#live" },
		});
		expect(normalizeSpec(extracted).useCases).toEqual(
			normalizeSpec(spec).useCases,
		);
		await run(dir, "bun", "check");
	}, 60_000);

	test("a topic that no command publishes is an issue (#369)", () => {
		const topicsOf = (...topics: string[]) =>
			issuesOf(({ useCases }) => {
				useCases.Show.live.topics = topics;
			});
		expect(topicsOf("tasks")).toEqual([
			'useCases.Show.live.topics.0: No command publishes to "tasks": give one the events "publishEvents" or "outboxEvents" with that topic.',
		]);
		expect(
			topicsOf("orders/{input.id}/placed", "shop/{input.id}"),
		).toHaveLength(1);
		expect(topicsOf("orders/1/placed", "orders/2/{input.id}")).toEqual([]);
		// With no command that publishes, none does.
		expect(
			issuesOf(({ commands }) => {
				for (const command of Object.values<Any>(commands)) {
					delete command.events;
				}
			}).filter((text) => text.includes("No command publishes")),
		).toHaveLength(3);
		// Code may publish to any.
		expect(
			issuesOf(({ commands, useCases }) => {
				useCases.Show.live.topics = ["tasks"];
				commands.Desk.events = { import: "./events.ts#dispatch" };
			}),
		).toEqual([]);
	});

	test("what cannot be followed is an issue (#369)", () => {
		const cases: [(show: Any) => void, string][] = [
			[(show) => (show.live = {}), '"live" is {'],
			[(show) => (show.live = { topics: [] }), '"live" is {'],
			[(show) => (show.live.topics = ["orders/*"]), "no pattern"],
			[(show) => (show.live.topics = ["orders/{id}"]), "no pattern"],
			[(show) => (show.live.topics = ["shop", "shop"]), "twice"],
			[(show) => (show.live.topics = ["orders/{input.x}/placed"]), "scalar"],
			[(show) => (show.live.topics = ["orders/{input.note}/placed"]), "absent"],
			[(show) => (show.route.method = "post"), "only reads"],
			[(show) => (show.route.headers = { note: "x-note" }), "URL"],
			[(show) => (show.input.fields.note = "password?"), "sensitive"],
		];
		for (const [change, text] of cases) {
			const found = issuesOf(({ useCases }) => change(useCases.Show));
			expect(found.join("\n")).toContain(text);
			expect(found.join("\n")).toContain("useCases.Show.live");
		}
	});

	test("the client takes a link, only when a contract is live (#369)", async () => {
		const { files } = generateClient(spec, {}, { stages });
		const [contracts, client] = files.map(({ contents }) => contents);
		expect(contracts).toContain(
			'live: { topics: ["orders/{input.id}/placed", "shop"] }',
		);
		expect(client).toContain("readonly live?: LiveLink;");
		const dir = await makeProject(files, {
			"src/use.ts":
				'import { client } from "./client/client";\nexport const read = async (options: Parameters<typeof client>[0]) => {\n\tfor await (const { id } of client(options).Show.live({ id: "1" })) return id satisfies string;\n};\n',
		});
		projects.push(dir);
		await run(dir, "bun", "check");
		const plain = structuredClone(spec) as Any;
		delete plain.useCases.Show.live;
		expect(
			generateClient(plain, {}, { stages })
				.files.map(({ contents }) => contents)
				.join(),
		).not.toContain("ive");
	}, 60_000);
});
