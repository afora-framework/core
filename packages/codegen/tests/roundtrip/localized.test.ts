import { afterAll, describe, expect, test } from "bun:test";
import {
	extractSpec,
	generateClient,
	type Spec,
	validateSpec,
} from "../../src";
import {
	type Any,
	buildProject,
	canonical,
	cleanProjects,
	lintAndTypecheck,
} from "./harness";

afterAll(cleanProjects);

const spec = {
	version: 1,
	name: "blog",
	languages: { default: "pt", others: ["en", "es"], fallback: { es: ["en"] } },
	entities: {
		Post: {
			change: ["title", "summary", "kind"],
			fields: {
				slug: "string",
				title: { localized: "text" },
				summary: { localized: "text", optional: true },
				kind: { localized: { enum: ["a", "b"] } },
			},
		},
	},
	repositories: {
		Posts: {
			entity: "Post",
			actions: ["create", "findById", "findMany", "update"],
			provider: "inMemory",
			indexes: { byTitle: { where: [], orderBy: "title.pt" } },
		},
	},
	useCases: {
		UpdatePost: { generic: "update", repository: "Posts" },
	},
} as unknown as Spec;

describe("localized fields: the spec and the application", () => {
	test("runs, typechecks and extracts back (#677)", async () => {
		expect(validateSpec(spec)).toEqual([]);
		const project = await buildProject([{ root: ".", spec }]);
		const App: Any = project.domains["."].App;
		const { Posts } = App.repositories;
		const post = await Posts.create({
			slug: "a",
			title: { pt: "Olá", en: "Hello" },
			kind: { pt: "a" },
		});
		await new App.useCases.UpdatePost({
			id: post.id,
			title: { es: "Hola" },
		}).execute();
		const [found] = await Posts.findMany({ where: { "title.pt": "Olá" } });
		expect(found.title).toEqual({ pt: "Olá", en: "Hello", es: "Hola" });
		expect(canonical(extractSpec(App))).toEqual(canonical(spec));
		await lintAndTypecheck(project);
	}, 120_000);
});

const served = {
	version: 1,
	languages: { default: "pt", others: ["en"] },
	useCases: {
		GetPost: {
			route: { method: "get", path: "/post" },
			input: { fields: {} },
			response: {
				fields: {
					title: { localized: "text" },
					summary: { localized: "text", optional: true },
				},
			},
		},
	},
} as Spec;

/** What a program written against the client of `served` sees. */
const usage = `import { handlerTransport } from "@afora/core/client";
import { client } from "./contracts/client";

const api = client({
	transport: handlerTransport({ fetch: async () => new Response() }),
});

export async function read(): Promise<readonly string[]> {
	const one = await api.GetPost({}, { lang: "en" });
	const summary: string | undefined = one.summary;
	const every = await api.GetPost();
	const title: { readonly pt: string; readonly en?: string | undefined } =
		every.title;
	return [one.title, summary ?? title.pt];
}
`;

describe("localized fields: the client", () => {
	test("types both shapes of a response (#677)", async () => {
		const { files } = generateClient(served, {}, { dir: "contracts" });
		const project = await buildProject(
			[{ root: ".", spec }],
			{},
			{
				...Object.fromEntries(
					files.map(({ path, contents }) => [path, contents]),
				),
				"usage.ts": usage,
			},
		);
		await lintAndTypecheck(project);
	}, 120_000);
});
