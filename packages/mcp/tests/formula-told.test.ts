import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Connected, connect, makeProject, removeProject } from "./project";

const opened: { dir: string; client: Connected }[] = [];
afterEach(async () => {
	for (const { dir, client } of opened.splice(0)) {
		await client.close();
		await removeProject(dir);
	}
});

const SPEC = {
	version: 1,
	name: "blog",
	provider: "inMemory",
	entities: { Post: { fields: { title: "text" }, change: ["title"] } },
	repositories: { Posts: { entity: "Post" } },
	commands: {
		Blog: {
			resources: {
				Posts: {
					path: "/posts",
					actions: ["get"],
					access: { get: { public: true } },
				},
			},
		},
	},
};
const signed = { scopes: ["editor"] };
const ops = (access: object) => ({
	entities: { Post: { formulas: ["publishable"] } },
	commands: { Blog: { resources: { Posts: { access } } } },
});

async function project() {
	const dir = await makeProject({ "afora.json": JSON.stringify(SPEC) });
	const client = await connect({ project: dir });
	opened.push({ dir, client });
	return {
		client,
		onDisk: () => JSON.parse(readFileSync(join(dir, "afora.json"), "utf8")),
	};
}

describe("what a formula gives, in the answer of a write", () => {
	test("dry answers the list and writes nothing; the write answers the same (#687)", async () => {
		const { client, onDisk } = await project();
		const given = ops({ publish: { public: true }, unpublish: signed });
		const dry = await client.call("afora_spec_upsert", {
			ops: given,
			dry: true,
		});
		expect(dry.data).toMatchObject({ written: false, valid: true });
		expect(onDisk()).toEqual(SPEC);
		const [told] = (dry.data as { formulas: Record<string, string[]>[] })
			.formulas;
		expect(told).toMatchObject({
			entity: "Post",
			formula: "publishable",
			attention: [
				"OPEN: anyone may call POST /posts/{id}/publish (Blog.publish).",
			],
			gives: [
				"key publishedAt: an optional key",
				"useCase Blog.publish: POST /posts/{id}/publish, anyone may call it",
				"useCase Blog.unpublish: POST /posts/{id}/unpublish, a signed in caller with the scopes editor",
			],
		});
		const { data } = await client.call("afora_spec_upsert", { ops: given });
		expect(data).toMatchObject({ written: true, formulas: [told] });
		expect(onDisk().entities.Post.formulas).toEqual(["publishable"]);
	});

	test("a formula whose use cases no one may call is refused with the list of them (#687)", async () => {
		const { client, onDisk } = await project();
		const { data } = await client.call("afora_spec_upsert", { ops: ops({}) });
		expect(data).toMatchObject({ written: false, valid: false });
		const [told] = (data as { formulas: Record<string, string[]>[] }).formulas;
		expect(told?.attention).toHaveLength(2);
		expect(onDisk()).toEqual(SPEC);
	});

	test("a write that adds no formula says nothing of them (#687)", async () => {
		const { client } = await project();
		const { data } = await client.call("afora_spec_upsert", {
			ops: { entities: { Post: { fields: { body: "text" } } } },
		});
		expect(data).toMatchObject({ written: true });
		expect(data).not.toHaveProperty("formulas");
	});
});
