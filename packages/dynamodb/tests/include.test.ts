import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { dynamoDbProvider } from "../src";

class Project extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{
		name: "Project",
	},
) {}
class Language extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, code: ctx.string })),
	{ name: "Language" },
) {}

// Never sends: both are refused before anything is read.
const client = new DynamoDBClient({
	region: "local",
	endpoint: "http://127.0.0.1:1",
	credentials: { accessKeyId: "x", secretAccessKey: "x" },
});
const Projects = repositoryOf({ entity: Project, actions: ["findById"] });
const Languages = repositoryOf({
	entity: Language,
	actions: ["findMany"],
	parents: { projectId: { repository: Projects, onDelete: "restrict" } },
});

test("an include is refused, in place of a query for each parent (#355)", async () => {
	const provider = dynamoDbProvider({
		table: "t",
		client,
	});
	class Show extends useCaseOf({
		name: "Show",
		blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
		response: blueprintOf((ctx) => ({ name: ctx.string })),
		dependencies: { projects: Projects, languages: Languages },
		steps: [
			{
				find: "projects.findById",
				args: ["$input.id"],
				include: { languages: {} },
				as: "project",
			},
			{ return: { name: "$project.entity.name" } },
		],
	}) {}
	const repositories = { Projects, Languages };
	const entities = { Project, Language };
	expect(() =>
		applicationOf({
			name: "site",
			provider,
			entities,
			repositories,
			useCases: { Show },
		}),
	).toThrow("capabilities.groups");
	const app = applicationOf({ name: "site", provider, entities, repositories });
	const error = await app.repositories.Projects.findById("x", {
		include: { languages: { repository: Languages } },
	}).catch((error: unknown) => error);
	expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
});
