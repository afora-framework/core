/**
 * The fixed context the server costs an agent: what a client receives from
 * it before writing anything (the tool definitions of `tools/list`, the
 * server `instructions`, and the resources an agent or a harness reads, such
 * as the guide and the catalog), measured through a real client, item by item.
 *
 *   bun scripts/context-budget.ts           # a table
 *   bun scripts/context-budget.ts --json    # the measures as JSON
 *   bun scripts/context-budget.ts --sample  # on SAMPLE_PROJECT, not an empty one
 *
 * Tokens are estimated as characters / 4. With ANTHROPIC_API_KEY set, each
 * item is also counted by the token counting API of Anthropic (JSON Schema
 * tokenizes denser than prose, so the estimate is low for tool definitions);
 * the budgets of tests/context-budget.test.ts use the estimate, which needs
 * no key.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src";

/**
 * One measured item: a tool definition, a resource, the instructions, or
 * (on a sample project) the result of a call an agent makes first, which
 * grows with the project where the rest does not.
 */
export interface ContextItem {
	readonly kind: "tool" | "resource" | "instructions" | "call";
	readonly name: string;
	readonly chars: number;
	/** characters / 4, rounded up. */
	readonly tokens: number;
}

export interface ContextMeasure {
	readonly items: readonly ContextItem[];
	/** Every tool definition, as a client sends them on each request. */
	readonly tools: { readonly chars: number; readonly tokens: number };
	/**
	 * The first call of an agent given the guide and the catalog in its
	 * prompt: the tools, the instructions, the guide and the catalog.
	 */
	readonly firstCall: { readonly chars: number; readonly tokens: number };
	/**
	 * The first call of an agent given only the guide (the catalog read on
	 * demand, by section): the tools, the instructions and the guide.
	 */
	readonly leanCall: { readonly chars: number; readonly tokens: number };
	/** The text of each item, for an exact count. */
	readonly texts: Readonly<Record<string, string>>;
}

export const GUIDE_URI = "afora://spec/guide";
export const CATALOG_URI = "afora://catalog";

const estimate = (chars: number) => Math.ceil(chars / 4);
const keyOf = (item: Pick<ContextItem, "kind" | "name">) =>
	`${item.kind}:${item.name}`;

/** A project to measure: its files, and the packages of this repository it depends on. */
export interface SampleProject {
	readonly files: Readonly<Record<string, string>>;
	/** Package name to its directory under `packages/`: its package.json is installed. */
	readonly packages: Readonly<Record<string, string>>;
}

/**
 * A project that is not empty: a spec, and the packages a real one adds to
 * the catalog (a provider, two sinks, a service with its options schema),
 * found by discovery as an agent's server finds them.
 */
export const SAMPLE_PROJECT: SampleProject = {
	files: {
		"afora.json": JSON.stringify({
			version: 1,
			provider: { use: "drizzle", options: {} },
			entities: {
				User: {
					fields: { name: "text", email: "email" },
					unique: ["email"],
				},
				Post: {
					fields: { title: "text", slug: "slug", authorId: "id" },
				},
			},
			repositories: {
				Users: {
					entity: "User",
					actions: ["findById", "findByEmail", "create"],
				},
				Posts: {
					entity: "Post",
					actions: ["findById", "findBySlug", "findManyByAuthorId", "create"],
				},
			},
		}),
	},
	packages: {
		"@afora/drizzle": "drizzle",
		"@afora/hono": "hono",
		"@afora/ws": "ws",
		"@afora/mail": "mail",
	},
};

const PACKAGES = resolve(import.meta.dir, "../..");

/** The calls measured on a sample project: what an agent reads before it writes. */
const SAMPLE_CALLS: readonly (readonly [string, Record<string, unknown>])[] = [
	["afora_catalog", {}],
	["afora_catalog", { section: "all" }],
	["afora_catalog", { section: "index" }],
	["afora_catalog", { section: "providers" }],
	["afora_catalog", { section: "services" }],
	["afora_spec_read", {}],
	["afora_schema", { kind: "useCase" }],
	["afora_docs", { search: "owner" }],
];

/** The name of a measured call: the tool and its arguments. */
const callName = (name: string, args: Record<string, unknown>) =>
	Object.keys(args).length === 0 ? name : `${name} ${JSON.stringify(args)}`;

/**
 * Writes `sample` into `dir`: its files, and its packages' package.json under
 * node_modules. Those manifests are the live ones of this repository, so a
 * change to the `afora` catalog field of packages/drizzle, hono, ws or mail
 * changes what the sample measures, and can cross the budgets of
 * tests/context-budget.test.ts (SAMPLE_BUDGET): raise them on purpose then.
 */
async function writeSample(dir: string, sample: SampleProject): Promise<void> {
	for (const [path, text] of Object.entries(sample.files)) {
		await mkdir(dirname(join(dir, path)), { recursive: true });
		await writeFile(join(dir, path), text);
	}
	for (const [name, folder] of Object.entries(sample.packages)) {
		const manifest = await readFile(
			join(PACKAGES, folder, "package.json"),
			"utf8",
		);
		await mkdir(join(dir, "node_modules", name), { recursive: true });
		await writeFile(join(dir, "node_modules", name, "package.json"), manifest);
	}
	await writeFile(
		join(dir, "package.json"),
		JSON.stringify({
			name: "sample",
			dependencies: Object.fromEntries(
				Object.keys(sample.packages).map((name) => [name, "*"]),
			),
		}),
	);
}

/**
 * What a client of a server receives, measured: on an empty project, or on
 * `sample` (with discovery on, as an agent's server runs). `app` starts the
 * server as `--app` does, which adds to its instructions.
 */
export async function measureContext(
	sample?: SampleProject,
	options: { readonly app?: string } = {},
): Promise<ContextMeasure> {
	const dir = await mkdtemp(join(tmpdir(), "afora-context-"));
	try {
		if (sample) await writeSample(dir, sample);
		const server = await createServer({
			project: dir,
			discover: sample !== undefined,
			...(options.app === undefined ? {} : { app: options.app }),
		});
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "context-budget", version: "1.0.0" });
		await Promise.all([
			server.connect(serverTransport),
			client.connect(clientTransport),
		]);
		try {
			const texts: Record<string, string> = {};
			const items: ContextItem[] = [];
			const add = (kind: ContextItem["kind"], name: string, text: string) => {
				texts[keyOf({ kind, name })] = text;
				items.push({
					kind,
					name,
					chars: text.length,
					tokens: estimate(text.length),
				});
			};
			const { tools } = await client.listTools();
			for (const tool of tools) {
				// The shape an API request carries: name, description, input schema.
				add(
					"tool",
					tool.name,
					JSON.stringify({
						name: tool.name,
						description: tool.description ?? "",
						input_schema: tool.inputSchema,
					}),
				);
			}
			add("instructions", "instructions", client.getInstructions() ?? "");
			const { resources } = await client.listResources();
			for (const resource of resources) {
				const { contents } = await client.readResource({ uri: resource.uri });
				const text = contents
					.map((content) => ("text" in content ? String(content.text) : ""))
					.join("");
				add("resource", resource.uri, text);
			}
			if (sample) {
				for (const [name, args] of SAMPLE_CALLS) {
					const result = await client.callTool({ name, arguments: args });
					if (result.isError) {
						throw new Error(`${name} failed on the sample project.`);
					}
					const text = (result.content as { type: string; text?: string }[])
						.map((content) => content.text ?? "")
						.join("");
					add("call", callName(name, args), text);
				}
			}
			const sum = (selected: readonly ContextItem[]) => {
				const chars = selected.reduce((total, item) => total + item.chars, 0);
				return { chars, tokens: estimate(chars) };
			};
			const toolItems = items.filter((item) => item.kind === "tool");
			const fixed = items.filter((item) => item.kind !== "call");
			return {
				items,
				tools: sum(toolItems),
				firstCall: sum(
					fixed.filter(
						(item) =>
							item.kind !== "resource" ||
							item.name === GUIDE_URI ||
							item.name === CATALOG_URI,
					),
				),
				leanCall: sum(
					fixed.filter(
						(item) => item.kind !== "resource" || item.name === GUIDE_URI,
					),
				),
				texts,
			};
		} finally {
			await client.close();
			await server.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** The exact count of each item by the Anthropic API, or undefined without a key. */
async function countedByApi(
	measure: ContextMeasure,
): Promise<Record<string, number> | undefined> {
	const key = process.env.ANTHROPIC_API_KEY;
	if (!key) return undefined;
	const model = process.env.CONTEXT_BUDGET_MODEL ?? "claude-sonnet-5-5";
	const count = async (body: object) => {
		const response = await fetch(
			"https://api.anthropic.com/v1/messages/count_tokens",
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-api-key": key,
					"anthropic-version": "2023-06-01",
				},
				body: JSON.stringify({ model, ...body }),
			},
		);
		if (!response.ok) {
			throw new Error(
				`count_tokens answered ${response.status}: ${await response.text()}`,
			);
		}
		return ((await response.json()) as { input_tokens: number }).input_tokens;
	};
	const empty = { messages: [{ role: "user", content: "." }] };
	const base = await count(empty);
	const counts: Record<string, number> = {};
	for (const item of measure.items) {
		const text = measure.texts[keyOf(item)] ?? "";
		if (item.kind === "tool") {
			const tool = JSON.parse(text);
			const withTool = await count({ ...empty, tools: [tool] });
			// A request with tools also carries a fixed tool-use preamble:
			// counted once below, in the total, not in each tool.
			counts[keyOf(item)] = withTool - base;
		} else {
			counts[keyOf(item)] =
				(await count({ messages: [{ role: "user", content: `.${text}` }] })) -
				base;
		}
	}
	const tools = measure.items
		.filter((item) => item.kind === "tool")
		.map((item) => JSON.parse(measure.texts[keyOf(item)] ?? "{}"));
	counts["total:tools"] = (await count({ ...empty, tools })) - base;
	return counts;
}

if (import.meta.main) {
	const measure = await measureContext(
		process.argv.includes("--sample") ? SAMPLE_PROJECT : undefined,
	);
	if (process.argv.includes("--json")) {
		const { texts: _texts, ...rest } = measure;
		console.log(JSON.stringify(rest, null, 2));
	} else {
		const counts = await countedByApi(measure).catch((error) => {
			console.error(`Token counting API skipped: ${error.message}`);
			return undefined;
		});
		const rows = measure.items.map((item) => [
			item.kind,
			item.name,
			String(item.chars),
			String(item.tokens),
			...(counts ? [String(counts[keyOf(item)] ?? "")] : []),
		]);
		rows.push(
			[
				"total",
				"tools",
				String(measure.tools.chars),
				String(measure.tools.tokens),
				...(counts ? [String(counts["total:tools"] ?? "")] : []),
			],
			[
				"total",
				"lean first call (tools + instructions + guide)",
				String(measure.leanCall.chars),
				String(measure.leanCall.tokens),
				...(counts ? [""] : []),
			],
			[
				"total",
				"first call (tools + instructions + guide + catalog)",
				String(measure.firstCall.chars),
				String(measure.firstCall.tokens),
				...(counts ? [""] : []),
			],
		);
		const header = [
			"kind",
			"item",
			"chars",
			"tokens (chars/4)",
			...(counts ? ["tokens (API)"] : []),
		];
		console.log(`| ${header.join(" | ")} |`);
		console.log(`| ${header.map(() => "---").join(" | ")} |`);
		for (const row of rows) console.log(`| ${row.join(" | ")} |`);
		if (!counts) {
			console.log(
				"\nTokens estimated as characters / 4 (set ANTHROPIC_API_KEY for an exact count).",
			);
		}
	}
}
