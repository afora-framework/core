import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { patchSpec } from "@afora/codegen";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpSession } from "../scripts/mcp.ts";

/**
 * The `contract` context (--context contract, #467): the agent compiles the
 * route table of the brief with afora_from_contract and writes the draft.
 */

/** The route table of a brief, as an agent copies it; the whole text when it has none. */
export function tableOf(brief: string): string {
	const rows = brief.split("\n").filter((line) => line.startsWith("|"));
	return rows.length > 0 ? rows.join("\n") : brief;
}

/** The arguments of the afora_spec_upsert that writes a draft, its open questions answered with `answers`, else their first option. */
export function upsertOfDraft(
	result: string,
	answers: Readonly<Record<string, string>> = {},
): Record<string, unknown> {
	const { draft, questions = [] } = JSON.parse(result) as {
		draft: string;
		questions?: { id: string; default?: string }[];
	};
	const open = questions
		.filter((question) => question.default === undefined)
		.map(({ id }) => [id, answers[id] ?? "a"] as const);
	return {
		draft,
		...(open.length > 0 ? { answers: Object.fromEntries(open) } : {}),
		generate: true,
	};
}

/** The tool a contract run starts with. */
export const CONTRACT_TOOL = "afora_from_contract";

/** The keys of afora_spec_upsert that only a draft of it takes. */
const DRAFT_KEYS = ["draft", "answers", "upserts", "replace"];

/** What names the tool, its drafts or the keys only a draft takes. */
const NAMES_IT =
	/afora_from_contract|HTTP contract|route table|\{ ?draft\b|`draft`|"draft":|\bdrafts\b|\b(?:the|this|a) draft\b(?! `?spec)|`(?:answers|upserts|replace|collisions)`/i;

/** A heading of a section about the tool: the whole section goes. */
const SECTION = /^(#+)\s+.*(?:HTTP contract|route table)/i;

/** A line without its sentences that name the tool; `undefined` when nothing else is left. */
function lineWithout(line: string): string | undefined {
	if (!NAMES_IT.test(line)) return line;
	const cells = line.trim().startsWith("|")
		? line.split(/(?<!\\)\|/)
		: undefined;
	// A row about the tool (named before its last cell) goes; in another, only the sentences.
	if (cells?.slice(1, -2).some((cell) => NAMES_IT.test(cell))) {
		return undefined;
	}
	if (!cells && /^\s*(?:[-*+]|\d+[.)])\s/.test(line)) return undefined;
	const kept = (cells ?? [line])
		.map((part) =>
			part
				.split(/(?<=[.;])\s+/)
				.filter((sentence) => !NAMES_IT.test(sentence))
				.join(" "),
		)
		.join("|");
	return /[\p{L}\p{N}]/u.test(kept) ? kept : undefined;
}

/** A text of the server without what it says of the tool: its sections, its rows and its sentences. */
export function withoutContractText(text: string): string {
	try {
		const parsed: unknown = JSON.parse(text);
		if (parsed !== null && typeof parsed === "object") {
			return JSON.stringify(withoutContractValue(parsed));
		}
	} catch {}
	const kept: string[] = [];
	let section: number | undefined;
	for (const line of text.split("\n")) {
		const heading = /^(#+)\s/.exec(line)?.[1]?.length;
		if (section !== undefined && heading !== undefined && heading <= section) {
			section = undefined;
		}
		if (section !== undefined) continue;
		if (heading !== undefined && SECTION.test(line)) {
			section = heading;
			continue;
		}
		const left = lineWithout(line);
		if (left !== undefined) kept.push(left);
	}
	return kept.join("\n");
}

/** A result of the server as JSON, each of its texts without the tool; a search drops the pages left with no line. */
function withoutContractValue(value: unknown): unknown {
	if (typeof value === "string") return withoutContractText(value);
	if (Array.isArray(value)) {
		return value
			.map(withoutContractValue)
			.filter(
				(item) =>
					!(typeof item === "string" && item.trim() === "") &&
					!(
						item !== null &&
						typeof item === "object" &&
						Array.isArray((item as { lines?: unknown }).lines) &&
						(item as { lines: unknown[] }).lines.length === 0
					),
			);
	}
	if (value !== null && typeof value === "object") {
		const entries = Object.entries(value).map(([key, inner]) => [
			key,
			withoutContractValue(inner),
		]);
		const object = Object.fromEntries(entries) as Record<string, unknown>;
		if (Array.isArray(object.lines) && typeof object.matches === "number") {
			object.matches = object.lines.length;
		}
		return object;
	}
	return value;
}

/** The tools of the server without the contract tool, its drafts and what says of them. */
function toolsWithoutContract<
	T extends {
		readonly name: string;
		readonly description?: string;
		readonly inputSchema: object;
	},
>(tools: readonly T[]) {
	return tools
		.filter(({ name }) => name !== CONTRACT_TOOL)
		.map((tool) => {
			const schema = tool.inputSchema as T["inputSchema"] & {
				properties?: Record<string, unknown>;
			};
			const properties = { ...(schema.properties ?? {}) };
			if (tool.name === "afora_spec_upsert") {
				for (const key of DRAFT_KEYS) delete properties[key];
			}
			return {
				...tool,
				description: withoutContractText(tool.description ?? ""),
				inputSchema: { ...schema, properties },
			};
		});
}

/**
 * The server as the contexts before #467 knew it: no afora_from_contract, in
 * the list of tools, in a description or in a result, so that a `contract`
 * run is measured against a `lean` one that could not take it. `cold` and
 * `contract` keep the real server.
 */
export function withoutContract(mcp: McpSession): McpSession {
	const client = new Proxy(mcp.client, {
		get(target, key, receiver) {
			if (key !== "listTools") return Reflect.get(target, key, receiver);
			return async (...args: Parameters<Client["listTools"]>) => {
				const listed = await target.listTools(...args);
				return {
					...listed,
					tools: toolsWithoutContract(listed.tools),
				};
			};
		},
	});
	return {
		client,
		async callTool(name, args) {
			if (name === CONTRACT_TOOL) {
				return { isError: true, text: `Unknown tool "${name}".` };
			}
			const result = await mcp.callTool(name, args);
			return { ...result, text: withoutContractText(result.text) };
		},
		readResource: async (uri) =>
			withoutContractText(await mcp.readResource(uri)),
		async authoringTools() {
			const source = await mcp.authoringTools();
			return {
				tools: toolsWithoutContract(source.tools),
				async call(name, input, extra) {
					if (name === CONTRACT_TOOL) {
						return {
							isError: true,
							content: [{ type: "text", text: `Unknown tool "${name}".` }],
						};
					}
					const result = await source.call(name, input, extra);
					return {
						...result,
						content: result.content.map((block) => ({
							...block,
							text: withoutContractText(block.text),
						})),
					};
				},
			};
		},
		close: () => mcp.close(),
	};
}

/** Whether a run called afora_from_contract, from its tool-calls.json. */
export async function calledContract(dir: string): Promise<boolean> {
	const file = Bun.file(`${dir}/tool-calls.json`);
	if (!(await file.exists())) return false;
	const calls = (await file.json()) as { tool?: string }[];
	return calls.some(({ tool }) => tool === CONTRACT_TOOL);
}

/**
 * The variant of an afora run (`--formulas`, briefs 6 to 8): with `off`, the
 * server refuses a spec with `formulas` on an entity, before it writes it, so
 * the project is left as it was. `resources` and the record plugins stay: they
 * are no formulas.
 */
export type FormulasVariant = "on" | "off";

/** The line an `off` run is told after its instructions. */
export const NO_FORMULAS_LINE =
	"- Formulas are not available in this run: declare each use case yourself (no `formulas`).";

const REFUSAL =
	"Formulas are not available in this run: declare each use case yourself (no `formulas`). Nothing was written.";

type Json = Record<string, unknown>;

const isJson = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The formulas a declaration of an entity lists, as written. */
const formulasOf = (entity: unknown): unknown[] =>
	isJson(entity) && entity.formulas !== undefined && entity.formulas !== null
		? [entity.formulas].flat()
		: [];

const entitiesOf = (spec: unknown): unknown[] =>
	isJson(spec) && isJson(spec.entities) ? Object.values(spec.entities) : [];

/** Whether a call that writes a spec would leave a formula in it. */
async function addsFormulas(
	name: string,
	args: Json,
	dir: string,
): Promise<boolean> {
	if (name === "afora_spec_write") {
		return entitiesOf(args.spec).some((e) => formulasOf(e).length > 0);
	}
	if (name !== "afora_spec_upsert") return false;
	if (args.ops !== undefined) {
		// the spec the patch would give, over the file it is made on
		const file = typeof args.spec === "string" ? args.spec : "afora.json";
		try {
			const path = resolve(dir, file);
			// with no file yet, the server patches an empty spec
			const current = existsSync(path)
				? await Bun.file(path).json()
				: { version: 1 };
			const ops =
				typeof args.ops === "string" ? JSON.parse(args.ops) : args.ops;
			return entitiesOf(patchSpec(current, ops as never)).some(
				(e) => formulasOf(e).length > 0,
			);
		} catch {
			// a file or a patch that cannot be read: the server refuses it
			return false;
		}
	}
	const upserts = Array.isArray(args.upserts) ? args.upserts : [];
	return [args, ...upserts].some(
		(upsert) =>
			isJson(upsert) &&
			upsert.kind === "entity" &&
			formulasOf(upsert.declaration).length > 0,
	);
}

/** The server of an `off` run, over the project in `dir`. */
export function withoutFormulas(mcp: McpSession, dir: string): McpSession {
	return {
		...mcp,
		async callTool(name, args) {
			return (await addsFormulas(name, args, dir))
				? { isError: true, text: REFUSAL }
				: mcp.callTool(name, args);
		},
	};
}

/** The names of the formulas of every afora.json of `dir`, once each, in order. */
export async function formulasUsedIn(dir: string): Promise<string[]> {
	const names = new Set<string>();
	for await (const file of new Bun.Glob("**/afora.json").scan({ cwd: dir })) {
		if (file.includes("node_modules")) continue;
		let spec: unknown;
		try {
			spec = await Bun.file(resolve(dir, file)).json();
		} catch {
			continue;
		}
		for (const entry of entitiesOf(spec).flatMap(formulasOf)) {
			const name = isJson(entry) ? entry.use : entry;
			if (typeof name === "string") names.add(name);
		}
	}
	return [...names].sort();
}
