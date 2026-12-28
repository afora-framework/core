import { ticketSalesSpec } from "../../codegen/tests/fixtures";
import { type Connected, connect, makeProject, removeProject } from "./project";

// biome-ignore lint/suspicious/noExplicitAny: a spec the calls send
const sales = ticketSalesSpec as any;

const APP = `import { applicationOf, blueprintOf, entityOf, repositoryOf } from "@afora/core";
console.log("a log that must not break the extraction");
class Note extends entityOf(blueprintOf((ctx) => ({ title: ctx.text, tags: ctx.list.string }))) {}
const Notes = repositoryOf({ entity: Note, actions: ["findById", "create"] });
export const App = applicationOf({ name: "notes", entities: { Note }, repositories: { Notes } });
`;

const address = {
	kind: "blueprint",
	name: "Address",
	declaration: { fields: { street: "string" } },
};

/**
 * Calls of every tool, in order, on one project: each form a result takes.
 * The schema and the catalog are asked whole, which 27.1 gave by default (#466).
 */
const CALLS: readonly (readonly [string, Record<string, unknown>])[] = [
	["afora_spec_read", {}],
	["afora_spec_write", { spec: { version: 1, entities: { A: {} } } }],
	[
		"afora_spec_write",
		{ spec: { version: 1, entities: { A: {} } }, generate: true },
	],
	["afora_spec_write", { spec: sales }],
	["afora_spec_write", { spec: sales, generate: true }],
	["afora_spec_read", {}],
	["afora_spec_validate", {}],
	["afora_spec_upsert", address],
	["afora_spec_upsert", { ...address, generate: true }],
	["afora_spec_remove", { kind: "entity", name: "User" }],
	["afora_spec_remove", { kind: "blueprint", name: "Address" }],
	["afora_generate", {}],
	["afora_generate", { dryRun: true }],
	["afora_generate", { typecheck: false }],
	["afora_project", {}],
	["afora_diagram", { view: "entities" }],
	["afora_schema", { full: true }],
	["afora_schema", { kind: "entity", full: true }],
	["afora_catalog", { section: "all" }],
	["afora_catalog", { section: "index" }],
	["afora_catalog", { section: "properties", name: "email" }],
	["afora_extract", { app: "src/app.ts#App" }],
	["afora_docs", {}],
	["afora_docs", { search: "requiredScopes" }],
	["afora_docs", { name: "auth" }],
	// New in 27.2, so 27.1 recorded no answer of it (#467).
	["afora_from_contract", { contract: "GET /a -> 200 { a }" }],
	["afora_diff", { before: "afora.json" }],
	["afora_search", { query: "order", limit: 3 }],
];

/** One answer of the server: the text as it was sent. */
export interface Answer {
	readonly call: string;
	readonly tool: string;
	readonly text: string;
	readonly isError: boolean;
}

/** Makes every call of `CALLS` on a fresh project. */
export async function answers(): Promise<Answer[]> {
	const dir = await makeProject({ "src/app.ts": APP });
	let client: Connected | undefined;
	try {
		client = await connect({ project: dir, discover: false });
		const given: Answer[] = [];
		for (const [tool, args] of CALLS) {
			const result = await client.client.callTool({
				name: tool,
				arguments: args,
			});
			const content = result.content as { type: string; text: string }[];
			given.push({
				call: `${tool} ${JSON.stringify(args).slice(0, 60)}${args.generate ? " generate" : ""}`,
				tool,
				text: content[0]?.text ?? "",
				isError: result.isError === true,
			});
		}
		return given;
	} finally {
		await client?.close();
		await removeProject(dir);
	}
}

/**
 * The path of every field of `value`, three levels deep (`[]` for the items
 * of a list), with the type of what it holds.
 */
export function fieldsOf(value: unknown, depth = 3): string[] {
	const found = new Set<string>();
	const visit = (item: unknown, path: string, left: number) => {
		if (path !== "") {
			found.add(
				`${path}: ${item === null ? "null" : Array.isArray(item) ? "list" : typeof item}`,
			);
		}
		if (left === 0 || typeof item !== "object" || item === null) return;
		if (Array.isArray(item)) {
			for (const entry of item) visit(entry, `${path}[]`, left);
			return;
		}
		for (const [key, entry] of Object.entries(item))
			visit(entry, path === "" ? key : `${path}.${key}`, left - 1);
	};
	visit(value, "", depth);
	return [...found].sort();
}
