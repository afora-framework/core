import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

async function setup(files: Record<string, string>, app?: string) {
	const dir = await makeProject(files);
	projects.push(dir);
	const client = await connect({ project: dir, ...(app ? { app } : {}) });
	clients.push(client);
	return client;
}

interface Pieces {
	readonly entity?: string;
	readonly repository?: string;
	readonly useCase?: string;
}

/** An application with an entity `Doc`, its repository `Docs` and one use case. */
const appOf = ({ entity, repository, useCase }: Pieces = {}) => `import {
	applicationOf,
	blueprintOf,
	entityOf,
	environmentOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "@afora/core";

export class Doc extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	${entity ?? "{ change: ['title'] }"},
) {}
export const Docs = repositoryOf({
	entity: Doc,
	${repository ?? 'actions: ["create", "findById"]'},
});
export const Env = environmentOf(blueprintOf((ctx) => ({ URL: ctx.url })));

export class Work extends useCaseOf({
	name: "Work",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
	${useCase ?? "dependencies: { docs: Docs }"},
}) {
	override async execute() {
		return { ok: true };
	}
}

export const App = applicationOf({
	name: "docs",
	entities: { Doc },
	repositories: { Docs },
	environments: { Env },
	useCases: { Work },
	provider: inMemoryProvider(),
});
`;

const adviceOf = async (pieces: Pieces) => {
	const client = await setup({ "src/app.ts": appOf(pieces) }, "src/app.ts#App");
	const { isError, data } = await client.call("afora_project");
	expect(isError, JSON.stringify(data)).toBe(false);
	return data;
};

describe("advice of afora_project", () => {
	test("a clean application has advice: [] (#263)", async () => {
		const data = await adviceOf({
			entity: "{ change: ['title'], versioned: true }",
			repository: 'actions: ["create", "findById", "update"]',
		});
		expect(data.advice).toEqual([]);
		expect(data.notes).toEqual([]);
	});

	test("scans_allowed: a listing on a repository that scans (#263)", async () => {
		const data = await adviceOf({
			repository: 'actions: ["create", "findMany"]',
		});
		expect(data.advice).toHaveLength(1);
		const [advice] = data.advice;
		expect(advice.code).toBe("scans_allowed");
		expect(advice.path).toEqual(["repositories", "Docs"]);
		expect(advice.message).toContain("indexes");
		expect(advice.message).toContain("docs/repositories.md#indexes");
	});

	test("scans_allowed is not given with declared indexes or scans: reject (#263)", async () => {
		const indexed = await adviceOf({
			repository:
				'actions: ["create", "findMany"], indexes: { byTitle: { where: ["title"] } }',
		});
		expect(indexed.advice).toEqual([]);
		const strict = await adviceOf({
			repository: 'actions: ["create", "findMany"], scans: "reject"',
		});
		expect(strict.advice).toEqual([]);
	});

	test("update_not_versioned: an update on an entity that is not versioned (#263)", async () => {
		const data = await adviceOf({
			repository: 'actions: ["create", "findById", "update"]',
		});
		expect(data.advice).toHaveLength(1);
		const [advice] = data.advice;
		expect(advice.code).toBe("update_not_versioned");
		expect(advice.path).toEqual(["repositories", "Docs"]);
		expect(advice.message).toContain("versioned");
		expect(advice.message).toContain("docs/entities.md#versioned-entities");
	});

	test("use_case_wraps_client: no repository, use case or service, only an environment (#263)", async () => {
		const data = await adviceOf({ useCase: "dependencies: { env: Env }" });
		expect(data.advice).toHaveLength(1);
		const [advice] = data.advice;
		expect(advice.code).toBe("use_case_wraps_client");
		expect(advice.path).toEqual(["useCases", "Work"]);
		expect(advice.message).toContain("serviceOf");
		expect(advice.message).toContain("docs/use-cases.md#services");
	});

	test("a use case with no dependency at all is not advised (#263)", async () => {
		const data = await adviceOf({ useCase: 'description: "Pure."' });
		expect(data.advice).toEqual([]);
	});

	test("advice is never an error, and shows beside notes and drift (#263)", async () => {
		const data = await adviceOf({
			repository: 'actions: ["create", "findMany", "update"]',
			useCase: "dependencies: { env: Env }",
		});
		expect(
			data.advice.map((item: { code: string }) => item.code).sort(),
		).toEqual([
			"scans_allowed",
			"update_not_versioned",
			"use_case_wraps_client",
		]);
		for (const item of data.advice) {
			expect(Object.keys(item).sort()).toEqual(["code", "message", "path"]);
		}
		expect(data.error).toBeUndefined();
	});

	test("the file source gives advice too (#263)", async () => {
		const spec = {
			name: "docs",
			entities: { Doc: { fields: { title: { type: "text" } } } },
			repositories: {
				Docs: { entity: "Doc", actions: ["create", "findMany", "update"] },
			},
			environments: { Env: { fields: { URL: { type: "url" } } } },
			useCases: {
				Work: {
					input: { fields: {} },
					response: { fields: { ok: { type: "boolean" } } },
					dependencies: { env: "Env" },
					implementation: { import: "./work.ts#Work" },
				},
			},
		};
		const client = await setup({ "afora.json": JSON.stringify(spec) });
		const { isError, data } = await client.call("afora_project");
		expect(isError, JSON.stringify(data)).toBe(false);
		expect(data.source).toBe("file");
		expect(
			data.advice.map((item: { code: string }) => item.code).sort(),
		).toEqual([
			"scans_allowed",
			"update_not_versioned",
			"use_case_wraps_client",
		]);
	});

	test("a clean file has advice: [] (#263)", async () => {
		const spec = {
			name: "docs",
			entities: {
				Doc: { versioned: true, fields: { title: { type: "text" } } },
			},
			repositories: {
				Docs: { entity: "Doc", actions: ["create", "findById", "update"] },
			},
		};
		const client = await setup({ "afora.json": JSON.stringify(spec) });
		const { data } = await client.call("afora_project");
		expect(data.advice).toEqual([]);
	});
});
