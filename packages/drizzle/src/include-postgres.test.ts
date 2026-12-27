import { afterAll, beforeAll, expect, test } from "bun:test";
import { blueprintOf, entityOf, repositoryOf, useCaseOf } from "@afora/core";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { drizzleProvider, drizzleTableOf } from "./index";

class Project extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{
		name: "Project",
	},
) {}
class Member extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, name: ctx.string })),
	{ name: "Member" },
) {}

const client = new PGlite();
beforeAll(async () => {
	const identity =
		'id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text';
	await client.exec(`
		CREATE TABLE project (${identity}, name text NOT NULL);
		CREATE TABLE member (${identity}, "projectId" text NOT NULL, name text NOT NULL);
	`);
}, 30_000);
afterAll(() => client.close());

test("the tenant of the children may be any of the parents, on Postgres (#355)", async () => {
	const provider = drizzleProvider({
		db: drizzle({ client }),
		tables: {
			Project: drizzleTableOf(Project, { dialect: "postgres" }),
			Member: drizzleTableOf(Member, { dialect: "postgres" }),
		},
	});
	const Projects = repositoryOf({
		entity: Project,
		provider,
		actions: ["create", "findMany"],
	});
	const Members = repositoryOf({
		entity: Member,
		provider,
		actions: ["create"],
		parents: { projectId: { repository: Projects, onDelete: "cascade" } },
		scope: { key: "projectId", context: "projectId" },
	});
	class Show extends useCaseOf({
		name: "Show",
		blueprint: blueprintOf(() => ({})),
		context: blueprintOf((ctx) => ({ projectId: ctx.string })),
		response: blueprintOf((ctx) => ({
			listed: ctx.listOf(ctx.number),
			counted: ctx.listOf(ctx.number),
		})),
		dependencies: { projects: Projects, members: Members },
	}) {
		override async execute() {
			const { projects, members } = this.dependencies;
			await members.create({ name: "x" });
			await members.create({ name: "y" });
			const found = await projects.findMany(
				{ orderBy: [{ key: "name" }] },
				{
					include: {
						members: { repository: members, limit: 1 },
						total: { repository: members, count: true },
					},
				},
			);
			return {
				listed: found.map(({ members }) => members.length),
				counted: found.map(({ total }) => total),
			};
		}
	}
	await Projects.create({ name: "a" });
	const last = await Projects.create({ name: "b" });
	const shown = await new Show(
		{},
		{ context: { projectId: last.id } },
	).execute();
	expect({ ...shown }).toEqual({ listed: [0, 1], counted: [0, 2] });
}, 30_000);
