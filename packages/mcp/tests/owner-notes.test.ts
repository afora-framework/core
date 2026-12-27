import { afterEach, describe, expect, test } from "bun:test";
import { checkSpec, type Spec } from "@afora/codegen";
import { receiptOf } from "../src/receipt";
import { type Connected, connect, makeProject, removeProject } from "./project";

// biome-ignore lint/suspicious/noExplicitAny: specs the tests change
type Any = any;

let opened: { dir: string; client: Connected }[] = [];
async function setup(files: Record<string, string>, app?: string) {
	const dir = await makeProject(files);
	const client = await connect({
		project: dir,
		discover: false,
		...(app === undefined ? {} : { app }),
	});
	opened.push({ dir, client });
	return client;
}
afterEach(async () => {
	for (const { dir, client } of opened.splice(0)) {
		await client.close();
		await removeProject(dir);
	}
	opened = [];
});

const OWNER = { options: { owner: { context: "userId" } } };
const FROM_CALLER = { access: { context: { userId: "subject" } } };
/** Documents of an owner: `GetDoc` as `get` says, `UpdateDoc` as `update` does. */
const docs = (get: Any, update: Any = { ...OWNER, ...FROM_CALLER }): Any => ({
	version: 1,
	name: "docs",
	provider: "inMemory",
	entities: {
		Doc: { fields: { title: "text" }, plugins: ["ownable"], change: ["title"] },
	},
	repositories: { Docs: { entity: "Doc", actions: ["findById", "update"] } },
	useCases: {
		GetDoc: { generic: "get", repository: "Docs", ...get },
		UpdateDoc: { generic: "update", repository: "Docs", ...update },
	},
	commands: { Documents: { useCases: { get: "GetDoc", update: "UpdateDoc" } } },
	outputs: {
		Api: {
			commands: ["Documents"],
			pipe: [
				{
					sink: "openapi",
					options: { info: { title: "Docs", version: "1" } },
				},
			],
		},
	},
});
const NOTE = '"GetDoc" lets any signed-in caller reach a Doc of another owner';

describe("an access that may lack an owner", () => {
	test("afora_project and afora_spec_validate give the same note, and the spec is valid (#271)", async () => {
		const client = await setup({
			"afora.json": JSON.stringify(docs({ access: {} })),
		});
		const { data } = await client.call("afora_spec_validate");
		expect(data.valid).toBe(true);
		expect(data.notes).toEqual([
			{
				path: ["useCases", "GetDoc"],
				code: "owner_not_declared",
				message: expect.stringContaining(NOTE),
			},
		]);
		const project = await client.call("afora_project");
		expect(project.data.notes).toEqual([data.notes[0].message]);
	});

	test("an owner, a scope and a public access give none (#271)", async () => {
		for (const get of [
			{ ...OWNER, ...FROM_CALLER },
			{ access: { scopes: ["docs:admin"] } },
			{ access: { public: true } },
		]) {
			const client = await setup({ "afora.json": JSON.stringify(docs(get)) });
			const { data } = await client.call("afora_spec_validate");
			expect(data.valid).toBe(true);
			expect(data).not.toHaveProperty("notes");
			expect((await client.call("afora_project")).data.notes).toEqual([]);
		}
	});

	test("an application with no afora.json has it too (#271)", async () => {
		const client = await setup(
			{
				"src/app.ts": `import {
	applicationOf, blueprintOf, commandOf, entityOf, inMemoryProvider, Ownable, outputOf, repositoryOf, StdUseCases,
} from "@afora/core";

export class Doc extends entityOf(blueprintOf((ctx) => ({ title: ctx.text })), { plugins: [Ownable] }) {}
export const Docs = repositoryOf({ entity: Doc, actions: ["findById"] });
export const GetDoc = StdUseCases.context.get(Docs, { name: "GetDoc", access: {} });
export const Documents = commandOf({ name: "Documents", useCases: { get: GetDoc } });
export const Api = outputOf({ name: "Api", commands: [Documents] });
export const App = applicationOf({
	name: "docs", provider: inMemoryProvider(), entities: { Doc }, repositories: { Docs }, useCases: { GetDoc }, commands: { Documents }, outputs: { Api },
});
`,
			},
			"src/app.ts#App",
		);
		const { isError, data } = await client.call("afora_project");
		expect(isError ? data : "").toBe("");
		expect(data.source).toBe("app");
		expect(data.notes).toEqual([expect.stringContaining(NOTE)]);
	});

	test("the receipt tells an operation once (#271)", () => {
		const told = (spec: Any) => {
			const { spec: complete, extended, warnings, notes } = checkSpec(spec);
			return receiptOf({
				written: true,
				valid: true,
				generated: {
					spec: complete as Spec,
					extended,
					warnings,
					notes,
					typecheck: { ran: true, ok: true, diagnostics: [], otherErrors: 0 },
				},
			}).notes;
		};
		expect(told(docs({ access: {} }))).toEqual([
			'Doc: Documents.get declare(s) no "owner", and Documents.update do(es).',
		]);
		expect(told(docs({ access: {} }, { access: {} }))).toEqual([
			"owner_not_declared at useCases.GetDoc",
			"owner_not_declared at useCases.UpdateDoc",
		]);
	});
});
