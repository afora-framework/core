import { afterAll, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import {
	compactSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #674: `sse` of `@afora/ws` in the pipe of an output, in afora.json.

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const PACKAGES = resolve(import.meta.dir, "../..");
const OPTIONS = {
	path: "/events",
	topics: ["orders/*"],
	publisher: "live",
	access: { public: true },
	resume: true,
	maxStreamsPerCaller: 3,
};
const spec: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: "main",
	providers: { main: "inMemory" },
	publishers: { live: { import: "../live#live" } },
	delivery: {},
	entities: {
		Order: { fields: { item: "text" }, events: { onCreate: ["placed"] } },
	},
	repositories: { Orders: { entity: "Order", actions: ["create"] } },
	useCases: { Place: { generic: "create", repository: "Orders" } },
	commands: {
		Shop: {
			useCases: { place: "Place" },
			transaction: true,
			events: {
				policy: "outboxEvents",
				options: { publisher: "live", topic: "orders/new" },
			},
		},
	},
	outputs: {
		Api: {
			commands: ["Shop"],
			pipe: [{ transform: "sse", options: OPTIONS }, { sink: "hono" }],
		},
	},
};
const stagesAt = (ws: string, hono: string) =>
	[
		{ name: "sse", module: ws, export: "sse", kind: "transform" },
		{ name: "hono", module: hono, export: "hono", kind: "sink" },
	] as const;

describe("sse in afora.json", () => {
	test("is generated, serves its stream, and is extracted back unchanged (#674)", async () => {
		const published = stagesAt("@afora/ws", "@afora/hono");
		expect(validateSpec(spec, {}, { stages: published })).toEqual([]);
		// The sources of the packages: what they publish, without a build.
		const stages = stagesAt("../stages", "../stages");
		const dir = await makeProject(generate(spec, {}, { stages }), {
			"src/stages.ts": `export { hono } from "${PACKAGES}/hono/src/index";\nexport { sse } from "${PACKAGES}/ws/src/index";\n`,
			"src/live.ts": `import { wsHub } from "${PACKAGES}/ws/src/index";\nexport const live = wsHub();\n`,
		});
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const answer: Response = await App.outputs.Api.build().request(
			"/events?topic=orders/new",
		);
		expect(answer.status).toBe(200);
		expect(answer.headers.get("content-type")).toStartWith("text/event-stream");
		await answer.body?.cancel();

		expect(App.describe().outputs.Api.pipe[0]).toEqual({
			kind: "transform",
			name: "sse",
			options: OPTIONS,
		});
		const extracted = extractSpec(App, {
			imports: { "publishers.live": "../live#live" },
		});
		expect(compactSpec(normalizeSpec(extracted))).toEqual(
			compactSpec(normalizeSpec(spec)),
		);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
	}, 120_000);
});
