import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { generate, type Spec, useCaseIdsOf } from "@afora/codegen";
import { toOpenAPI } from "@afora/core";
import {
	projectDifferences,
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";
import { connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/** A serial entity (Post) holding a uuid7 one (Author), served by standard use cases and one with steps. */
const spec = {
	version: 1,
	name: "ids",
	entities: {
		Author: { fields: { name: "text" } },
		Post: {
			fields: { title: "text", author: "Author" },
			id: "serial",
			change: ["title"],
		},
	},
	repositories: {
		Authors: { entity: "Author", actions: ["create", "findById"] },
		Posts: {
			entity: "Post",
			relations: ["Authors"],
			actions: ["create", "findById", "findPage", "update", "delete"],
		},
	},
	useCases: {
		GetPost: { generic: "get", repository: "Posts" },
		ListPosts: { generic: "list", repository: "Posts" },
		CreatePost: { generic: "create", repository: "Posts" },
		Reassign: {
			input: { fields: { post: "Post", author: "Author" } },
			response: { fields: { item: "Post?" } },
			dependencies: { posts: "Posts" },
			implementation: {
				steps: [
					{ find: "posts.findById", args: ["$input.post.id"], as: "item" },
					{ return: { item: "$item" } },
				],
			},
		},
	},
	commands: {
		Blog: {
			useCases: {
				get: "GetPost",
				list: "ListPosts",
				create: "CreatePost",
				reassign: "Reassign",
			},
		},
	},
} as Spec;

/** What each operation says of the ids on its wire. */
const EXPECTED = {
	"Blog.get": {
		input: { id: "integer" },
		response: { "item.id": "integer", "item.author.id": "string" },
	},
	"Blog.list": {
		response: { "items[].id": "integer", "items[].author.id": "string" },
	},
	"Blog.create": {
		input: { authorId: "string" },
		response: { "item.id": "integer", "item.author.id": "string" },
	},
	"Blog.reassign": {
		input: {
			"post.id": "integer",
			"post.author.id": "string",
			"author.id": "string",
		},
		response: { "item.id": "integer", "item.author.id": "string" },
	},
} as const;

// biome-ignore lint/suspicious/noExplicitAny: the shape of a view is checked by each test
type Loose = any;

const idsOf = (view: Loose, operation: string) =>
	view.operations.find((item: Loose) => item.id === operation)?.ids;

/** The modules the generated application exports. */
async function generatedDomain(): Promise<Loose> {
	const dir = await makeProject();
	projects.push(dir);
	const { writeFile, mkdir } = await import("node:fs/promises");
	for (const file of generate(spec)) {
		await mkdir(join(dir, file.path, ".."), { recursive: true });
		await writeFile(join(dir, file.path), file.contents);
	}
	return import(join(dir, "src/domain/index.ts"));
}

async function applicationView() {
	const domain = await generatedDomain();
	return projectViewOfDescription(domain.App.describe());
}

/** The type of the schema at `path` (dotted, `[]` for the item of a list) in an OpenAPI schema. */
function typeAt(schema: Loose, path: string): unknown {
	let current = schema;
	for (const segment of path.split(".")) {
		const key = segment.endsWith("[]") ? segment.slice(0, -2) : segment;
		current = current?.properties?.[key];
		if (segment.endsWith("[]")) current = current?.items;
	}
	return current?.type;
}

describe("afora_project: the wire type of ids per operation", () => {
	test("an entity says the strategy and the wire type of its id (#189)", () => {
		const view = projectViewOfSpec(spec) as Loose;
		const entity = (name: string) =>
			view.entities.find((item: Loose) => item.name === name);
		expect(entity("Post").id).toEqual({ strategy: "serial", wire: "integer" });
		expect(entity("Author").id).toEqual({ strategy: "uuid7", wire: "string" });
	});

	test("read from afora.json, each operation lists the ids of its input and response (#189)", () => {
		const view = projectViewOfSpec(spec);
		for (const [operation, ids] of Object.entries(EXPECTED)) {
			expect(idsOf(view, operation), operation).toEqual({
				input: {},
				...ids,
			});
		}
	});

	test("read from the application, the operations say the same (#189)", async () => {
		const view = await applicationView();
		for (const [operation, ids] of Object.entries(EXPECTED)) {
			expect(idsOf(view, operation), operation).toEqual({
				input: {},
				...ids,
			});
		}
		const post = (view as Loose).entities.find(
			(item: Loose) => item.name === "Post",
		);
		expect(post.id).toEqual({ strategy: "serial", wire: "integer" });
	});

	test("an app whose ids are all uuid7 shows string everywhere (#189)", () => {
		const uuids = JSON.parse(JSON.stringify(spec));
		delete uuids.entities.Post.id;
		const view = projectViewOfSpec(uuids);
		expect(idsOf(view, "Blog.get")).toEqual({
			input: { id: "string" },
			response: { "item.id": "string", "item.author.id": "string" },
		});
		expect(idsOf(view, "Blog.reassign").input).toEqual({
			"post.id": "string",
			"post.author.id": "string",
			"author.id": "string",
		});
	});

	test("the tool gives the ids in its view (#189)", async () => {
		const dir = await makeProject({ "afora.json": JSON.stringify(spec) });
		projects.push(dir);
		const client = await connect({ project: dir });
		try {
			const { isError, data } = await client.call("afora_project", {
				source: "file",
			});
			expect(isError, JSON.stringify(data)).toBe(false);
			expect(idsOf(data, "Blog.get")?.input).toEqual({ id: "integer" });
			expect(
				data.entities.find((item: Loose) => item.name === "Post").id.wire,
			).toBe("integer");
		} finally {
			await client.close();
		}
	});

	test("the wire types agree with toOpenAPI for the same app (#189)", async () => {
		const domain = await generatedDomain();
		for (const name of ["GetPost", "ListPosts", "CreatePost", "Reassign"]) {
			const ids = useCaseIdsOf(spec, name);
			const UseCase = domain[name];
			const input = toOpenAPI(UseCase.blueprint);
			const response = toOpenAPI(UseCase.response);
			expect(Object.keys(ids.response).length, name).toBeGreaterThan(0);
			for (const [path, wire] of Object.entries(ids.input)) {
				expect(typeAt(input, path), `${name} input ${path}`).toBe(wire);
			}
			for (const [path, wire] of Object.entries(ids.response)) {
				expect(typeAt(response, path), `${name} response ${path}`).toBe(wire);
			}
		}
	});

	test("drift reports a file and an application that differ in the id strategy (#189)", () => {
		const file = projectViewOfSpec(spec);
		expect(projectDifferences(file, file)).toEqual([]);
		const other = JSON.parse(JSON.stringify(spec));
		delete other.entities.Post.id;
		const differences = projectDifferences(file, projectViewOfSpec(other));
		expect(differences.length).toBeGreaterThan(0);
		expect(differences.join("\n")).toMatch(/Post/);
		expect(differences.join("\n")).toMatch(/\bid\b/);
	});
});

describe("afora_project: ids of blueprints that name each other many times", () => {
	/** 40 levels, each naming the one below twice. */
	const doubling = () => {
		const blueprints: Record<string, { fields: Record<string, string> }> = {
			B0: { fields: { key: "id" } },
		};
		for (let n = 1; n < 40; n++) {
			blueprints[`B${n}`] = {
				fields: { a: `B${n - 1}`, b: `B${n - 1}` },
			};
		}
		return {
			version: 1,
			name: "deep",
			blueprints,
			useCases: {
				Deep: {
					input: "B39",
					response: "B39",
					implementation: "class",
				},
			},
			commands: { Blog: { useCases: { deep: "Deep" } } },
		};
	};

	test("the tool answers 40 levels and says the ids were cut (#525)", async () => {
		const dir = await makeProject({
			"afora.json": JSON.stringify(doubling()),
		});
		projects.push(dir);
		const client = await connect({ project: dir });
		try {
			const { isError, data } = await client.call("afora_project", {
				source: "file",
			});
			expect(isError, JSON.stringify(data)).toBe(false);
			const ids = idsOf(data, "Blog.deep");
			expect(ids.truncated).toBe(true);
			expect(Object.keys(ids.input)).toHaveLength(1_000);
		} finally {
			await client.close();
		}
	}, 30_000);

	test("the view of an application's description is bounded too (#525)", () => {
		const blueprints: Record<string, unknown> = {
			B0: {
				fields: { key: { kind: "property", name: "id", schema: {} } },
			},
		};
		for (let n = 1; n < 40; n++) {
			const ref = { kind: "blueprint", ref: `B${n - 1}` };
			blueprints[`B${n}`] = { fields: { a: ref, b: ref } };
		}
		const top = { top: { kind: "blueprint", ref: "B39" } };
		const view = projectViewOfDescription({
			blueprints,
			useCases: { Deep: { input: top, response: top } },
			commands: { Blog: { operations: { deep: { ref: "Deep" } } } },
			outputs: { Http: { commands: ["Blog"] } },
		});
		const ids = idsOf(view, "Blog.deep") as Loose;
		expect(ids.truncated).toBe(true);
		expect(Object.keys(ids.input)).toHaveLength(1_000);
	});
});
