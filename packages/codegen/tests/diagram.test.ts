import { afterAll, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Window } from "happy-dom";
import {
	type DiagramFormat,
	type DiagramView,
	diagramOf,
	generate,
	loadSpec,
	type Spec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// Mermaid sanitizes labels with DOMPurify, which needs a DOM.
const window = new Window();
Object.assign(globalThis, { window, document: window.document });
const { default: mermaid } = await import("mermaid");

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const BLOG = resolve(import.meta.dir, "../../../examples/blog/afora.json");
const HONO = [
	{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
] as const;

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const VIEWS: readonly DiagramView[] = ["entities", "operations", "events"];
const FORMATS: readonly DiagramFormat[] = ["mermaid", "plantuml"];

/** Posts publishes its events to the realtime hub; Drafts only some of them to a queue. */
const live: Spec = {
	version: 1,
	name: "live",
	provider: "inMemory",
	publishers: {
		realtime: { import: "../realtime#hub" },
		queue: { import: "../realtime#queue" },
	},
	entities: {
		Post: {
			fields: { title: "text" },
			events: {
				onCreate: [
					"published",
					{ name: "audited", handler: { import: "../realtime#onAudited" } },
				],
			},
		},
	},
	repositories: {
		PostStore: { entity: "Post", actions: ["findById", "create"] },
	},
	useCases: {
		Write: {
			input: { fields: { title: "text" } },
			response: { fields: { post: "Post" } },
			dependencies: { posts: "PostStore" },
			implementation: {
				steps: [
					{ build: "Post", values: { title: "$input.title" }, as: "post" },
					{ create: "posts", value: "$post", as: "saved" },
					{ return: { post: "$saved" } },
				],
			},
		},
	},
	commands: {
		Posts: {
			useCases: { write: "Write" },
			events: {
				policy: "publishEvents",
				options: { publisher: "realtime", topic: "posts/{id}" },
			},
		},
		Drafts: {
			useCases: { write: "Write" },
			events: {
				policy: "publishEvents",
				options: { publisher: "queue", topic: "drafts", events: ["audited"] },
			},
		},
	},
};

type GraphEdge = string;
interface ParsedGraph {
	readonly nodes: readonly string[];
	readonly edges: readonly GraphEdge[];
}

const edge = (from: string, to: string, label = "") =>
	`${from} -> ${to} [${label}]`;

/** The nodes and edges of a Mermaid diagram this module writes. */
function mermaidGraph(text: string): ParsedGraph {
	const nodes: string[] = [];
	const edges: string[] = [];
	const decode = (label: string) =>
		label
			.replaceAll("#quot;", "'")
			.replaceAll("#lt;", "<")
			.replaceAll("#gt;", ">")
			.replaceAll("#35;", "#");
	for (const line of text.split("\n").slice(1)) {
		const er = line.match(/^\t(\w+) (\S+--\S+) (\w+) : "(.*)"$/);
		const flow = line.match(/^\t(\w+) (?:-->|-\.->)(?:\|"(.*)"\|)? (\w+)$/);
		const node = line.match(/^\t(\w+)(?: \{|[[({>]|$)/);
		if (er)
			edges.push(edge(er[1] as string, er[3] as string, decode(er[4] ?? "")));
		else if (flow) {
			edges.push(
				edge(flow[1] as string, flow[3] as string, decode(flow[2] ?? "")),
			);
		} else if (node) nodes.push(node[1] as string);
	}
	return { nodes: nodes.sort(), edges: edges.sort() };
}

/** The nodes and edges of a PlantUML diagram this module writes. */
function plantUmlGraph(text: string): ParsedGraph {
	const nodes: string[] = [];
	const edges: string[] = [];
	for (const line of text.split("\n")) {
		const node = line.match(/^\w+ "[^"]*" as (\w+)/);
		const link = line.match(/^(\w+) (\S+) (\w+)(?: : (.*))?$/);
		if (node) nodes.push(node[1] as string);
		else if (link && /--|\.\./.test(link[2] as string)) {
			edges.push(edge(link[1] as string, link[3] as string, link[4] ?? ""));
		}
	}
	return { nodes: nodes.sort(), edges: edges.sort() };
}

async function blog() {
	const { spec, extended } = await loadSpec(BLOG);
	return { spec, extended };
}

describe("diagramOf (#308)", () => {
	test("examples/blog: each view in each format matches its snapshot (#308)", async () => {
		const { spec, extended } = await blog();
		for (const view of VIEWS) {
			for (const format of FORMATS) {
				expect(diagramOf(spec, { view, format, extended })).toMatchSnapshot(
					`${view} ${format}`,
				);
			}
		}
	});

	test("the Mermaid output parses with the Mermaid parser (#308)", async () => {
		const { spec, extended } = await blog();
		for (const source of [spec, live]) {
			for (const view of VIEWS) {
				const text = diagramOf(source, { view, extended });
				const parsed = await mermaid.parse(text);
				expect(parsed).toMatchObject({
					diagramType: view === "entities" ? "er" : "flowchart-v2",
				});
			}
		}
	});

	test("the PlantUML output is framed and has the nodes and edges of the Mermaid one (#308)", async () => {
		const { spec, extended } = await blog();
		for (const source of [spec, live]) {
			for (const view of VIEWS) {
				const plant = diagramOf(source, { view, format: "plantuml", extended });
				expect(plant.startsWith("@startuml\n")).toBe(true);
				expect(plant.endsWith("@enduml\n")).toBe(true);
				const fromMermaid = mermaidGraph(diagramOf(source, { view, extended }));
				expect(plantUmlGraph(plant)).toEqual(fromMermaid);
				if (view !== "events" || source === live) {
					expect(fromMermaid.nodes.length).toBeGreaterThan(0);
				}
			}
		}
	});

	test("the events view links entity events, the commands that run them and their publishers (#308)", () => {
		const graph = mermaidGraph(diagramOf(live, { view: "events" }));
		expect(graph.edges).toEqual(
			[
				edge("entity_Post", "event_Post_published", "onCreate"),
				edge("entity_Post", "event_Post_audited", "onCreate"),
				edge("event_Post_published", "command_Posts", "publishEvents"),
				edge("event_Post_audited", "command_Posts", "publishEvents"),
				edge("event_Post_audited", "command_Drafts", "publishEvents"),
				edge("command_Posts", "publisher_realtime", "posts/{id}"),
				edge("command_Drafts", "publisher_queue", "drafts"),
			].sort(),
		);
	});

	test("a sensitive field shows no value or example; a spec without events gives an empty, valid events diagram (#308)", async () => {
		const spec: Spec = {
			version: 1,
			entities: {
				Account: {
					fields: {
						handle: { type: "string", with: { examples: ["ana-handle"] } },
						pin: {
							type: "string",
							with: { examples: ["0000-secret-example"], default: "pin-default-value" },
						},
					},
					sensitive: ["pin"],
					unique: ["handle"],
				},
			},
		};
		for (const format of FORMATS) {
			const text = diagramOf(spec, { format });
			expect(text).toContain("pin");
			expect(text).toContain("sensitive");
			expect(text).not.toContain("0000-secret-example");
			expect(text).not.toContain("pin-default-value");
			expect(text).not.toContain("ana-handle");
		}
		expect(diagramOf(spec)).toContain('string pin "sensitive"');
		expect(diagramOf(spec)).toContain("string handle UK");

		const events = diagramOf(spec, { view: "events" });
		expect(events).toBe("flowchart LR\n");
		expect(await mermaid.parse(events)).toMatchObject({
			diagramType: "flowchart-v2",
		});
		expect(diagramOf(spec, { view: "events", format: "plantuml" })).toBe(
			"@startuml\nleft to right direction\n@enduml\n",
		);
	});

	test("an unknown view or format throws (#308)", () => {
		expect(() => diagramOf(live, { view: "tables" as DiagramView })).toThrow(
			/view/,
		);
		expect(() => diagramOf(live, { format: "dot" as DiagramFormat })).toThrow(
			/format/,
		);
	});
});

describe("afora-codegen diagram (#308)", () => {
	test("diagram afora.json and diagram src/app.ts#App of the application generated from it are identical (#308)", async () => {
		const { spec } = await blog();
		// The blog, with providers and a sink this package can load.
		const local = JSON.parse(JSON.stringify(spec));
		delete local.$schema;
		local.providers = { database: { use: "inMemory" } };
		local.outputs.Api.pipe = [
			{ sink: "openapi", options: { info: { title: "Blog", version: "1" } } },
		];
		const dir = await makeProject(generate(local, {}), {
			"afora.json": JSON.stringify(local, null, "\t"),
		});
		projects.push(dir);
		for (const view of VIEWS) {
			for (const format of FORMATS) {
				const flags = ["--view", view, "--format", format];
				const fromSpec = await run(
					dir,
					"bun",
					CLI,
					"diagram",
					"afora.json",
					...flags,
				);
				const fromApp = await run(
					dir,
					"bun",
					CLI,
					"diagram",
					"src/domain/application.ts#App",
					...flags,
				);
				expect(fromSpec.code).toBe(0);
				expect(fromApp.code).toBe(0);
				expect(fromApp.output).toBe(fromSpec.output);
				// The blog itself draws the same, its sink and provider aside.
				const { spec: original, extended } = await blog();
				expect(fromSpec.output).toBe(
					diagramOf(original, { view, format, extended }),
				);
			}
		}
	}, 60_000);

	test("--out writes the file; the exit codes follow docs/cli.md (#308)", async () => {
		const dir = await makeProject([], {
			"afora.json": JSON.stringify(live),
			"bad.json": JSON.stringify({
				version: 1,
				entities: { X: { fields: { a: "nope" } } },
			}),
			"blog.json": JSON.stringify((await blog()).spec),
		});
		projects.push(dir);
		const written = await run(
			dir,
			"bun",
			CLI,
			"diagram",
			"--view",
			"events",
			"--out",
			"events.mmd",
		);
		expect(written.code).toBe(0);
		expect(await Bun.file(join(dir, "events.mmd")).text()).toBe(
			diagramOf(live, { view: "events" }),
		);

		const view = await run(dir, "bun", CLI, "diagram", "--view", "tables");
		expect(view.code).toBe(2);
		expect(view.output).toContain('Unknown view "tables"');
		const format = await run(dir, "bun", CLI, "diagram", "--format", "dot");
		expect(format.code).toBe(2);
		expect(format.output).toContain('Unknown format "dot"');

		const invalid = await run(dir, "bun", CLI, "diagram", "bad.json");
		expect(invalid.code).toBe(1);
		expect(invalid.output).toContain("[unknown_type]");

		// A stage of an external catalog is checked as `check` checks it.
		const unknownStage = await run(dir, "bun", CLI, "diagram", "blog.json");
		expect(unknownStage.code).toBe(1);
		expect(unknownStage.output).toContain("[unknown_stage]");
		await writeFile(
			join(dir, "stages.ts"),
			`export const stages = ${JSON.stringify(HONO)};\n`,
		);
		const withStages = await run(
			dir,
			"bun",
			CLI,
			"diagram",
			"blog.json",
			"--stages",
			"./stages.ts",
		);
		expect(withStages.code).toBe(0);
		expect(withStages.output).toContain("erDiagram");
	}, 60_000);
});
