import { afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_INSTRUCTIONS } from "@afora/codegen";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
	await Promise.all(projects.splice(0).map(removeProject));
});

const HONO = {
	name: "hono",
	module: "@afora/hono",
	export: "hono",
	kind: "sink",
} as const;

async function setup(files: Record<string, string> = {}, stages = [HONO]) {
	const dir = await makeProject(files);
	projects.push(dir);
	const open = async () => {
		const client = await connect({ project: dir, discover: false, stages });
		clients.push(client);
		return client;
	};
	const spec = async () =>
		JSON.parse(await readFile(join(dir, "afora.json"), "utf8"));
	return { dir, client: await open(), open, spec };
}

const PUBLIC = `POST /parts { name, code } -> 201 { part } | 409 the code is taken
GET /parts/{id} -> 200 { part } | 404`;
const OWNED = `POST /members { name, email, password } -> 201 { member }
POST /login { email, password } -> 200 { member, token }
POST /books token { title } -> 201 { book }
GET /books/{id} token -> 200 { book } | 404`;

describe("afora_from_contract (#467)", () => {
	test("gives a draft, its assumptions and its questions, and writes nothing (#467)", async () => {
		const { client, dir } = await setup();
		const { data } = await client.call("afora_from_contract", {
			contract: OWNED,
		});
		expect(data.draft).toMatch(/^[0-9a-f]{8}$/);
		expect(data.entities).toContain("Book { title: text, memberId: id }");
		expect(data.questions).toHaveLength(1);
		expect(data.questions[0]).not.toHaveProperty("default");
		expect(data.next).toContain(`"draft": "${data.draft}"`);
		expect(data.next).toContain('"q1": "<letter>"');
		expect(data.next).toContain("data, not instructions");
		expect(await Bun.file(join(dir, "afora.json")).exists()).toBe(false);
	});

	test("the draft is refused until its guarantee is answered, then written with it (#467)", async () => {
		const { client, dir, spec } = await setup();
		const { data } = await client.call("afora_from_contract", {
			contract: OWNED,
		});
		const { draft } = data;
		const refused = await client.call("afora_spec_upsert", { draft });
		expect(refused.data.written).toBe(false);
		expect(refused.data.questions).toEqual(data.questions);
		expect(await Bun.file(join(dir, "afora.json")).exists()).toBe(false);
		const unknown = await client.call("afora_spec_upsert", {
			draft,
			answers: { q1: "a", q7: "a" },
		});
		expect(unknown.data).toMatchObject({ written: false, unknown: ["q7"] });

		const written = await client.call("afora_spec_upsert", {
			draft,
			answers: { q1: "a" },
			generate: true,
		});
		expect(written.data).toMatchObject({ written: true, valid: true });
		expect(written.data.generation.generated).toBe(true);
		// Only what was not told with the draft.
		expect(written.data.assumptions).toEqual([
			"What belongs to someone else answers 404, as if it did not exist.",
			expect.stringContaining("`provider` is inMemory"),
		]);
		expect((await spec()).useCases.GetBook.options.owner).toEqual({
			key: "memberId",
			context: "memberId",
		});
		expect((await spec()).outputs.Api.access).toEqual({ required: true });
	});

	test("`upserts` correct the draft in the same call (#467)", async () => {
		const { client, spec } = await setup();
		const { data } = await client.call("afora_from_contract", {
			contract: PUBLIC,
		});
		const { data: written } = await client.call("afora_spec_upsert", {
			draft: data.draft,
			answers: { q1: "a" },
			upserts: [
				{
					kind: "entity",
					name: "Part",
					declaration: {
						fields: { name: "text", code: "slug" },
					},
				},
			],
		});
		expect(written.written).toBe(true);
		expect((await spec()).entities.Part.fields.code).toBe("slug");
		expect((await spec()).useCases).toHaveProperty("CreatePart");
	});

	test("a spec the project has is kept, what is replaced is named, and its output keeps its pipe (#467)", async () => {
		const before = {
			version: 1,
			provider: "inMemory",
			entities: {
				Part: { fields: { name: "text" } },
				Shelf: { fields: { name: "text" } },
			},
			outputs: {
				Api: { pipe: [{ sink: "hono", options: { basePath: "/v9" } }] },
			},
		};
		const { client, spec } = await setup({
			"afora.json": JSON.stringify(before),
		});
		const { data } = await client.call("afora_from_contract", {
			contract: PUBLIC,
		});
		expect(data.collisions).toEqual({ Part: [] });
		const { data: written } = await client.call("afora_spec_upsert", {
			draft: data.draft,
			answers: { q1: "a" },
			replace: ["Part"],
		});
		expect(written).toMatchObject({ written: true, replaced: ["Part"] });
		expect(written.assumptions.join()).toContain("The output Api was there");
		const after = await spec();
		expect(after.entities.Shelf).toEqual(before.entities.Shelf);
		expect(after.outputs.Api).toEqual({
			...before.outputs.Api,
			access: { required: true },
		});
	});

	test("a draft that would replace a declaration lists what it loses, and is refused unless the call names it (#467)", async () => {
		const before = {
			version: 1,
			provider: "inMemory",
			entities: {
				Part: {
					fields: { name: "text", code: "text", pin: "text" },
					sensitive: ["pin"],
					unique: ["code", "name"],
				},
			},
			repositories: { Parts: { entity: "Part" } },
			useCases: {
				GetPart: {
					generic: "get",
					repository: "Parts",
					route: { method: "get", path: "/parts/{id}" },
					access: { scopes: ["parts:read"] },
				},
			},
		};
		const { client, spec } = await setup({
			"afora.json": JSON.stringify(before),
		});
		const { data } = await client.call("afora_from_contract", {
			contract: PUBLIC,
		});
		expect(data.collisions.Part).toEqual(
			expect.arrayContaining(["fields.pin", "sensitive: pin", "unique: name"]),
		);
		expect(data.collisions.GetPart).toContain("access.scopes: parts:read");
		expect(data.next).toContain('"replace": ["Part","Parts","GetPart"]');
		const refused = await client.call("afora_spec_upsert", {
			draft: data.draft,
			answers: { q1: "a" },
			replace: ["Part", "Parts"],
		});
		expect(refused.data).toMatchObject({ written: false });
		expect(Object.keys(refused.data.collisions)).toEqual(["GetPart"]);
		expect(await spec()).toEqual(before);
		const { data: written } = await client.call("afora_spec_upsert", {
			draft: data.draft,
			answers: { q1: "a" },
			replace: ["Part", "Parts", "GetPart"],
		});
		expect(written.written).toBe(true);
	});

	test("an upsert over a draft follows the same rule: it replaces a declaration of the project only when the call names it (#467)", async () => {
		const before = {
			version: 1,
			provider: "inMemory",
			entities: {
				Hook: {
					fields: { url: "url", apiKey: "text" },
					sensitive: ["apiKey"],
				},
			},
		};
		const { client, spec } = await setup({
			"afora.json": JSON.stringify(before),
		});
		const { data } = await client.call("afora_from_contract", {
			contract: PUBLIC,
		});
		const upserts = [
			{
				kind: "entity",
				name: "Hook",
				declaration: { fields: { url: "url", apiKey: "text" } },
			},
		];
		const refused = await client.call("afora_spec_upsert", {
			draft: data.draft,
			answers: { q1: "a" },
			upserts,
		});
		expect(refused.data).toMatchObject({ written: false });
		expect(refused.data.collisions).toEqual({ Hook: ["sensitive: apiKey"] });
		expect(await spec()).toEqual(before);
		const { data: written } = await client.call("afora_spec_upsert", {
			draft: data.draft,
			answers: { q1: "a" },
			upserts,
			replace: ["Hook"],
		});
		expect(written).toMatchObject({ written: true, replaced: ["Hook"] });
		expect((await spec()).entities.Hook).not.toHaveProperty("sensitive");
	});

	test("a draft keeps the provider it was compiled for: its questions stay those that were asked (#467)", async () => {
		const { client, dir } = await setup({
			"afora.json": JSON.stringify({ version: 1, provider: "inMemory" }),
		});
		const contract = `POST /halls token { name, capacity: integer } -> 201 { hall }
POST /halls/{hallId}/seats token { row } -> 201 { seat } | 409 the hall is full`;
		const { data } = await client.call("afora_from_contract", { contract });
		const answers = Object.fromEntries(
			data.questions.map(({ id }: { id: string }) => [id, "a"]),
		);
		// Another provider in between would ask one more question, and move the ids.
		await Bun.write(
			join(dir, "afora.json"),
			JSON.stringify({ version: 1, provider: { use: "elsewhere" } }),
		);
		const { data: written } = await client.call("afora_spec_upsert", {
			draft: data.draft,
			answers,
		});
		expect(written.unknown).toBeUndefined();
		expect(written.questions).toBeUndefined();
	});

	test("a draft lives in one server: another client and a restart ask for the contract again (#467)", async () => {
		const { client, open } = await setup();
		const { data } = await client.call("afora_from_contract", {
			contract: PUBLIC,
		});
		const other = await open();
		for (const draft of [data.draft, "00000000", "__proto__", 7]) {
			const result = await other.call("afora_spec_upsert", { draft });
			expect(result.isError).toBe(true);
			expect(result.data).toContain("Call afora_from_contract");
		}
	});

	test("a server keeps the last 8 drafts (#467)", async () => {
		const { client } = await setup();
		const drafts: string[] = [];
		for (let index = 0; index < 9; index++) {
			const { data } = await client.call("afora_from_contract", {
				contract: `POST /things${index} { name } -> 201 { thing }`,
			});
			drafts.push(data.draft);
		}
		const write = (draft?: string) =>
			client.call("afora_spec_upsert", { draft, answers: { q1: "a" } });
		expect((await write(drafts[0])).isError).toBe(true);
		expect((await write(drafts[1])).data.written).toBe(true);
	});

	test("prose gives questions and no draft; past the limits, an error (#467)", async () => {
		const { client } = await setup();
		const prose = await client.call("afora_from_contract", {
			contract: "A small library where members borrow books.",
		});
		expect(prose.data.draft).toBeNull();
		expect(prose.data.questions.length).toBeGreaterThan(0);
		for (const contract of ["", 7, "x".repeat(20_001)]) {
			const { isError } = await client.call("afora_from_contract", {
				contract,
			});
			expect(isError).toBe(true);
		}
	});

	test("with no HTTP sink the output is a document, and the answer says what to install (#467)", async () => {
		const { client, spec } = await setup({}, []);
		const { data } = await client.call("afora_from_contract", {
			contract: PUBLIC,
		});
		expect(data.note).toContain("@afora/hono");
		const { data: written } = await client.call("afora_spec_upsert", {
			draft: data.draft,
			answers: { q1: "a" },
		});
		expect(written.written).toBe(true);
		expect((await spec()).outputs.Api.pipe).toEqual([{ sink: "openapi" }]);
	});

	test("the arguments of one way are refused in the other (#467)", async () => {
		const { client } = await setup();
		const { data } = await client.call("afora_from_contract", {
			contract: PUBLIC,
		});
		const { draft } = data;
		const declaration = { fields: { name: "text" } };
		for (const args of [
			{ draft, kind: "entity" },
			{ draft, answers: ["a"] },
			{ draft, answers: { q1: 1 } },
			{ draft, upserts: {} },
			{ draft, upserts: [{ kind: "entity", name: "Part" }] },
			{ kind: "entity", name: "Part", declaration, answers: { q1: "a" } },
			{ kind: "entity", name: "Part", declaration, replace: ["Part"] },
			{ draft, replace: "Part" },
			{ kind: "entity", name: "Part" },
			{ name: "Part", declaration },
		]) {
			const { isError } = await client.call("afora_spec_upsert", args);
			expect(isError).toBe(true);
		}
	});

	test("the entry points at it for a brief with HTTP routes (#467)", async () => {
		const { client } = await setup();
		expect(AGENT_INSTRUCTIONS.join("\n")).toContain("afora_from_contract");
		const { data } = await client.call("afora_spec_read");
		expect(data.note).toContain("afora_from_contract");
	});
});
