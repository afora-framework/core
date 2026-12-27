import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Connected, connect, makeProject, removeProject } from "./project";

let opened: { dir: string; client: Connected }[] = [];
async function setup() {
	const dir = await makeProject();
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

const base = {
	version: 1,
	entities: { Post: { fields: { title: "text" } } },
	repositories: { Posts: { entity: "Post", actions: ["findById"] } },
	useCases: { GetPost: { generic: "get", repository: "Posts" } },
};
const colliding = {
	...base,
	commands: { Posts: { useCases: { get: "GetPost" } } },
	outputs: { Api: { commands: ["Posts"], pipe: [] } },
};
const read = (dir: string) =>
	JSON.parse(readFileSync(join(dir, "afora.json"), "utf8"));

describe("a write that repairs itself", () => {
	test("applies the safe fixes, writes the repaired spec and answers them under repaired (#464)", async () => {
		const { dir, client } = await setup();
		const { data } = await client.call("afora_spec_write", {
			spec: colliding,
			generate: true,
		});
		expect(data.written).toBe(true);
		expect(data.valid).toBe(true);
		expect(data.issues).toEqual([]);
		expect(data.repaired).toEqual([
			{
				path: ["commands", "Posts"],
				code: "name_collision",
				message: expect.stringContaining(
					'Rename the repository to "PostsRepository".',
				),
				fix: {
					safety: "safe",
					ops: [
						{
							op: "replace",
							path: "/useCases/GetPost/repository",
							value: "PostsRepository",
						},
						{
							op: "move",
							from: "/repositories/Posts",
							path: "/repositories/PostsRepository",
						},
					],
				},
			},
		]);
		expect(read(dir)).toEqual({
			...colliding,
			repositories: { PostsRepository: base.repositories.Posts },
			useCases: { GetPost: { generic: "get", repository: "PostsRepository" } },
		});
		expect(data.generation.generated).toBe(true);
		// the receipt reads the spec that was written, whose command kept its name
		expect(
			data.receipt.routes.map(
				(route: { operation: string }) => route.operation,
			),
		).toEqual(["Posts.get"]);
	}, 120_000);

	test("a valid spec is written as given, without repaired (#464)", async () => {
		const { dir, client } = await setup();
		const { data } = await client.call("afora_spec_write", { spec: base });
		expect(data.written).toBe(true);
		expect(data).not.toHaveProperty("repaired");
		expect(read(dir)).toEqual(base);
	});

	test("still invalid after the repair: nothing is written, and the issues are told on the spec as given (#464)", async () => {
		const { dir, client } = await setup();
		const { data } = await client.call("afora_spec_write", {
			spec: {
				...colliding,
				repositories: {
					Posts: { entity: "Post", actions: ["findById", "findByTitle"] },
				},
				// hidden by the collision until the command has a name of its own
				commands: { Posts: { useCases: { get: "GetPosts" } } },
			},
		});
		expect(data.written).toBe(false);
		expect(existsSync(join(dir, "afora.json"))).toBe(false);
		expect(data).not.toHaveProperty("repaired");
		expect(
			data.issues.map(
				(issue: { code: string; path: string[] }) =>
					`${issue.code}@${issue.path.join(".")}`,
			),
		).toEqual([
			"name_collision@commands.Posts",
			"unknown_use_case@commands.Posts.useCases.get",
			"action_not_unique@repositories.Posts.actions.1",
		]);
		expect(data.hint).toContain('"safe"');
		expect(JSON.stringify(data.issues.slice(1))).not.toContain(
			"PostsRepository",
		);
	});

	test("a collision the rename does not fix is told without a fix (#464)", async () => {
		const { client } = await setup();
		const { data } = await client.call("afora_spec_write", {
			spec: {
				...base,
				useCases: { Posts: { generic: "get", repository: "Posts" } },
				commands: { Posts: { useCases: { get: "Posts" } } },
			},
		});
		expect(data.written).toBe(false);
		expect(
			data.issues.map((issue: { path: string[]; fix?: object }) => [
				issue.path.join("."),
				issue.fix !== undefined,
			]),
		).toEqual([
			["useCases.Posts", true],
			["commands.Posts", false],
		]);
	});

	test("a collision with an extended spec that the rename leaves is told without a fix (#464)", async () => {
		const { dir, client } = await setup();
		mkdirSync(join(dir, "base"));
		writeFileSync(
			join(dir, "base/afora.json"),
			JSON.stringify({ version: 1, blueprints: { Posts: { fields: {} } } }),
		);
		const { data } = await client.call("afora_spec_write", {
			spec: {
				version: 1,
				extends: ["./base/afora.json"],
				entities: { Posts: { fields: { title: "text" } } },
				repositories: { Posts: { entity: "Posts", actions: ["findById"] } },
			},
		});
		expect(data.written).toBe(false);
		const collisions = data.issues.filter(
			(issue: { code: string }) => issue.code === "name_collision",
		);
		expect(
			collisions.map((issue: { path: string[]; fix?: { safety: string } }) => [
				issue.path.join("."),
				issue.fix?.safety,
			]),
		).toEqual([
			["repositories.Posts", "safe"],
			["entities.Posts", undefined],
		]);
		expect(collisions[1].message).toContain("rename it");
	});

	test("a repository the project already has is not renamed: its fix is to review (#464)", async () => {
		const { dir, client } = await setup();
		await client.call("afora_spec_write", { spec: base });
		const { data } = await client.call("afora_spec_upsert", {
			kind: "command",
			name: "Posts",
			declaration: { useCases: { get: "GetPost" } },
		});
		expect(data.written).toBe(false);
		expect(data.issues[0].code).toBe("name_collision");
		expect(data.issues[0].fix.safety).toBe("review");
		expect(read(dir)).toEqual(base);
	});

	test("afora_spec_upsert answers with the name the declaration got (#464)", async () => {
		const { dir, client } = await setup();
		await client.call("afora_spec_write", {
			spec: { version: 1, entities: base.entities },
		});
		const { data } = await client.call("afora_spec_upsert", {
			kind: "repository",
			name: "Post",
			declaration: { entity: "Post", actions: ["findById"] },
		});
		expect(data.written).toBe(true);
		expect(data.name).toBe("PostRepository");
		expect(Object.keys(read(dir).repositories)).toEqual(["PostRepository"]);
	});
});
