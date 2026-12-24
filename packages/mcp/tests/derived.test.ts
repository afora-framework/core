import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { catalog, type Spec, validateSpec } from "@afora/codegen";
import { adaptCard } from "../src/adapt";
import { docsLibrary } from "../src/docs";
import { type Connected, connect, makeProject, removeProject } from "./project";

// biome-ignore lint/suspicious/noExplicitAny: specs the tests change, and results read by each
type Any = any;

let opened: { dir: string; client: Connected }[] = [];
async function setup(files: Record<string, unknown> = {}) {
	const dir = await makeProject(
		Object.fromEntries(
			Object.entries(files).map(([path, value]) => [
				path,
				JSON.stringify(value),
			]),
		),
	);
	const client = await connect({ project: dir, discover: false });
	opened.push({ dir, client });
	return { dir, client };
}
afterEach(async () => {
	for (const { dir, client } of opened) {
		await client.close();
		await removeProject(dir);
	}
	opened = [];
});

const read = (dir: string, path = "afora.json") =>
	JSON.parse(readFileSync(join(dir, path), "utf8"));

/** Posts and their authors, with nothing written that can be derived. */
const bare = (change: (spec: Any) => void = () => {}): Any => {
	const spec: Any = {
		version: 1,
		provider: "inMemory",
		entities: {
			Author: { fields: { name: "text" } },
			Post: { fields: { title: "text", slug: "slug", author: "Author" } },
		},
		repositories: {
			Authors: { entity: "Author" },
			Posts: { entity: "Post" },
		},
		exceptions: { AuthorGone: { layer: "use-case", status: 410 } },
		useCases: {
			ListPosts: {
				generic: "list",
				repository: "Posts",
				access: { public: true },
			},
			AddAuthor: { generic: "create", repository: "Authors" },
		},
		outputs: {
			Api: {
				pipe: [
					{
						sink: "openapi",
						options: { info: { title: "Blog", version: "1.0.0" } },
					},
				],
			},
		},
	};
	change(spec);
	return spec;
};

const NOTE = "served_without_access@useCases.AddAuthor";
const at = (issues: Any[]) =>
	issues.map(({ code, path }) => `${code}@${path.join(".")}`);

describe("a spec that leaves out what can be derived", () => {
	test("is written as it was given, generates, and the notes are in the result and the receipt (#466)", async () => {
		const { dir, client } = await setup();
		const { data } = await client.call("afora_spec_write", {
			spec: bare(),
			generate: true,
		});
		expect(data.written).toBe(true);
		expect(data.issues).toEqual([]);
		expect(read(dir)).toEqual(bare());
		expect(at(data.notes)).toEqual([NOTE]);
		expect(at(data.generation.notes)).toEqual([NOTE]);
		expect(data.generation.generated).toBe(true);
		expect(data.generation.typecheck.ok).toBe(true);
		const { receipt } = data;
		expect(receipt.notes).toContain(
			"served_without_access at useCases.AddAuthor",
		);
		expect(receipt.next).toContain("`notes`");
		expect(
			receipt.routes.map(({ operation, access }: Any) => [operation, access]),
		).toEqual([
			["AuthorCommands.addAuthor", "open"],
			["PostCommands.listPosts", "public"],
		]);
	}, 60_000);

	test("an application that says nothing of access gets one note, which does not change next (#466)", async () => {
		const { client } = await setup();
		const quiet = bare((spec) => {
			delete spec.useCases.ListPosts.access;
			spec.useCases.AddAuthor.route = { method: "post", path: "/authors" };
		});
		const { data } = await client.call("afora_spec_write", {
			spec: quiet,
			generate: true,
		});
		expect(at(data.notes)).toEqual(["served_without_access@outputs.Api"]);
		expect(data.receipt.notes).toEqual([
			"served_without_access at outputs.Api",
		]);
		expect(data.receipt.next).toBe("done");
		quiet.useCases.ListPosts.access = {};
		const asked = await client.call("afora_spec_write", {
			spec: quiet,
			generate: true,
		});
		expect(at(asked.data.notes)).toEqual([NOTE]);
		expect(asked.data.receipt.next).toContain("`notes`");
	}, 60_000);

	test("every tool that writes keeps it, and tells the notes (#466)", async () => {
		const { dir, client } = await setup({ "afora.json": bare() });
		const tag = { fields: { label: "text" } };
		const added = await client.call("afora_spec_upsert", {
			kind: "entity",
			name: "Tag",
			declaration: tag,
		});
		expect(added.data.written).toBe(true);
		expect(at(added.data.notes)).toEqual([NOTE]);
		expect(read(dir)).toEqual(
			bare((spec) => {
				spec.entities.Tag = tag;
			}),
		);
		const removed = await client.call("afora_spec_remove", {
			kind: "entity",
			name: "Tag",
		});
		expect(removed.data.written).toBe(true);
		expect(read(dir)).toEqual(bare());
		const { data } = await client.call("afora_spec_validate");
		expect(data).toMatchObject({ valid: true, issues: [], warnings: [] });
		expect(at(data.notes)).toEqual([NOTE]);
		const diagram = await client.call("afora_diagram", { view: "operations" });
		expect(diagram.data.diagram).toContain("AddAuthor");
		const project = await client.call("afora_project");
		expect(project.data.operations.map(({ id }: Any) => id).sort()).toEqual([
			"AuthorCommands.addAuthor",
			"PostCommands.listPosts",
		]);
		expect(read(dir)).toEqual(bare());
	});

	test("a safe fix is applied to what was sent, and nothing derived is written (#466)", async () => {
		const { dir, client } = await setup();
		const spec = bare((spec) => {
			spec.commands = { Authors: { useCases: { add: "AddAuthor" } } };
			spec.outputs.Admin = { commands: ["Authors"], pipe: [] };
		});
		const { data } = await client.call("afora_spec_write", { spec });
		expect(data.written).toBe(true);
		expect(at(data.repaired)).toEqual(["name_collision@commands.Authors"]);
		expect(read(dir)).toEqual(
			bare((spec) => {
				spec.commands = { Authors: { useCases: { add: "AddAuthor" } } };
				spec.outputs.Admin = { commands: ["Authors"], pipe: [] };
				spec.repositories = {
					AuthorsRepository: { entity: "Author" },
					Posts: { entity: "Post" },
				};
				spec.useCases.AddAuthor.repository = "AuthorsRepository";
			}),
		);
	});

	test("a spec with everything written has no notes key (#466)", async () => {
		const { client } = await setup();
		const { data } = await client.call("afora_spec_write", {
			spec: { version: 1, blueprints: { A: { fields: { a: "text" } } } },
		});
		expect(data.written).toBe(true);
		expect(data).not.toHaveProperty("notes");
	});
});

describe("afora_spec_read { derived: true }", () => {
	test("gives the complete spec and where each derived value came from (#466)", async () => {
		const { dir, client } = await setup({ "afora.json": bare() });
		const raw = await client.call("afora_spec_read");
		expect(raw.data.spec).toEqual(bare());
		expect(raw.data).not.toHaveProperty("derived");
		const { data } = await client.call("afora_spec_read", { derived: true });
		expect(data.valid).toBe(true);
		expect(data.derived).toEqual({
			"repositories.Posts.relations": [
				"entities.Post.fields.author",
				"repositories.Authors",
			],
			"repositories.Authors.actions": [
				"useCases.AddAuthor",
				"repositories.Posts.relations",
			],
			"repositories.Posts.actions": ["useCases.ListPosts"],
			"commands.AuthorCommands": ["useCases.AddAuthor"],
			"commands.PostCommands": ["useCases.ListPosts"],
			"outputs.Api.commands": [
				"commands.AuthorCommands",
				"commands.PostCommands",
			],
			"outputs.Api.statuses.AuthorGone": ["exceptions.AuthorGone.status"],
		});
		for (const path of Object.keys(data.derived)) {
			const value = path
				.split(".")
				.reduce<Any>((node, key) => node?.[key], data.spec);
			expect([path, value === undefined]).toEqual([path, false]);
		}
		expect(at(data.notes)).toEqual([NOTE]);
		expect(read(dir)).toEqual(bare());
	});

	const written = {
		version: 1,
		name: "blog",
		provider: "inMemory",
		entities: {
			Post: { fields: { title: "string" }, formulas: ["publishable"] },
		},
		repositories: { Posts: { entity: "Post" } },
		commands: {
			Blog: {
				resources: {
					Posts: { path: "/posts", actions: [], access: { public: true } },
				},
			},
		},
	};

	test("with about, gives a part that can be written back (#652)", async () => {
		const { client } = await setup({ "afora.json": written });
		const { data } = await client.call("afora_spec_read", { about: "Blog" });
		expect(data.spec.commands).toEqual(written.commands);
		expect(data.spec.entities ?? {}).not.toHaveProperty("Post.plugins");
		expect(data.spec).not.toHaveProperty("useCases");
		expect(data.given).toContain("commands.Blog.useCases.publish");
		expect(data.derived ?? []).not.toContain("commands.Blog.useCases.publish");
		const post = await client.call("afora_spec_read", { about: "Post" });
		expect(post.data.spec.entities.Post).toEqual(written.entities.Post);
		// One a formula gives is told, and is not of the spec to write.
		const made = await client.call("afora_spec_read", { about: "PublishPost" });
		expect(made.data.spec).not.toHaveProperty("useCases");
		expect(made.data.value).toMatchObject({ generic: "publish" });
		expect(made.data.given).toContain("useCases.PublishPost");
	});

	test("gives what formulas give apart, and a spec that can be written back (#652)", async () => {
		const { client } = await setup({ "afora.json": written });
		const { data } = await client.call("afora_spec_read", { derived: true });
		expect(data.valid).toBe(true);
		expect(data.spec.entities.Post).not.toHaveProperty("plugins");
		expect(data.spec.commands.Blog).not.toHaveProperty("useCases");
		expect(data.given).toContain("useCases.PublishPost");
		expect(data.given).toContain("commands.Blog.useCases.publish");
		expect(Object.keys(data.derived)).toEqual(["repositories.Posts.actions"]);
		const again = await setup({ "afora.json": data.spec });
		const { data: back } = await again.client.call("afora_spec_read");
		expect(back.valid).toBe(true);
		expect(back.spec).toEqual(data.spec);
	});

	test("refuses a value that is not a boolean (#466)", async () => {
		const { client } = await setup({ "afora.json": bare() });
		const { isError } = await client.call("afora_spec_read", {
			derived: "yes",
		});
		expect(isError).toBe(true);
	});
});

describe("a spec that is extended", () => {
	const lib = bare((spec) => {
		spec.name = "lib";
		delete spec.outputs;
	});
	const app = {
		version: 1,
		name: "app",
		extends: ["./lib"],
		commands: { Blog: { useCases: { list: "ListPosts" } } },
		outputs: { Api: { commands: ["Blog"], pipe: [] } },
	};

	test("is read complete by the one that extends it, and stays as written (#466)", async () => {
		const { dir, client } = await setup({
			"afora.json": app,
			"lib/afora.json": lib,
		});
		const root = await client.call("afora_spec_validate");
		expect(root.data.issues).toEqual([]);
		const { data } = await client.call("afora_spec_upsert", {
			spec: "lib/afora.json",
			kind: "entity",
			name: "Tag",
			declaration: { fields: { label: "text" } },
		});
		expect(data.written).toBe(true);
		expect(data.issues).toEqual([]);
		expect(read(dir, "lib/afora.json").repositories).toEqual(lib.repositories);
	});
});

describe("a card for a spec that leaves things out", () => {
	const cards = docsLibrary()
		.cards()
		.entries.map(({ item }) => item);
	const plugins = catalog().recordPlugins;

	test("never writes part of a list that is derived, nor a command no output serves (#466)", () => {
		const spec = bare();
		const validate = (given: unknown) => validateSpec(given);
		let adapted = 0;
		for (const card of cards) {
			const result = adaptCard(card, {
				spec: spec as Spec,
				plugins,
				validate,
			});
			if (result.asWritten !== undefined) {
				expect(result.fragment).toBe(card.fragment);
				continue;
			}
			adapted++;
			for (const part of [result.fragment, result.add ?? {}] as Any[]) {
				expect([card.id, part.commands]).toEqual([card.id, undefined]);
				expect([card.id, part.outputs?.Api?.commands]).toEqual([
					card.id,
					undefined,
				]);
				for (const name of ["Authors", "Posts"]) {
					const repository = part.repositories?.[name];
					expect([card.id, repository?.actions]).toEqual([card.id, undefined]);
					expect([card.id, repository?.relations]).toEqual([
						card.id,
						undefined,
					]);
				}
			}
		}
		expect(adapted).toBeGreaterThan(0);
	});
});
