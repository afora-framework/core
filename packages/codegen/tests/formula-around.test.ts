/** `replace`, `before` and `after` of a formula in afora.json (#690). */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
} from "@afora/core/experimental";
import { Reviews } from "../../../src/std/formulas/entries.fixtures";
import {
	Ratings,
	RatingsBefore,
} from "../../../src/std/formulas/versions.fixtures";
import {
	catalogOf,
	diffApi,
	explainEntity,
	extractSpec,
	generate,
	previewFormulas,
	previewText,
	validateSpec,
} from "../src";
import { checkSpec } from "../src/check";
import { ejectFormula } from "../src/formula-eject";
import { removeFormula } from "../src/formula-remove";
import { type CodegenEvent, linesOf, main } from "../src/main";
import {
	type Any,
	buildProject,
	canonical,
	cleanProjects,
	lintAndTypecheck,
} from "./roundtrip/harness";

const folders: string[] = [];
afterAll(async () => {
	for (const folder of folders) rmSync(folder, { recursive: true });
	await cleanProjects();
});

const FIXTURE = resolve(
	import.meta.dir,
	"../../../src/std/formulas/entries.fixtures.ts",
);
const editor = { scopes: ["posts:publish"] };
const PUBLISH = { import: "./publish.ts#MyPublish" };

const specWith = (entry: unknown, more: Any = {}): Any => ({
	version: 1,
	name: "blog",
	provider: "inMemory",
	entities: {
		Post: {
			fields: { title: "text" },
			change: ["title"],
			formulas: [entry],
		},
	},
	repositories: { Posts: { entity: "Post" } },
	useCases: {
		CheckPost: {
			input: { fields: { id: "id" } },
			response: { fields: { ok: "boolean" } },
			dependencies: { posts: "Posts" },
			implementation: {
				steps: [
					{ find: "posts.findById", args: ["$input.id"], as: "post" },
					{ return: { ok: true } },
				],
			},
		},
	},
	commands: {
		Blog: {
			transaction: true,
			resources: {
				Posts: {
					path: "/posts",
					actions: ["create", "get"],
					access: {
						create: { public: true },
						get: { public: true },
						publish: editor,
						unpublish: editor,
					},
				},
			},
			useCases: { check: "CheckPost" },
		},
	},
	...more,
});
const publishable = (more: object) => specWith({ use: "publishable", ...more });
const messagesOf = (spec: Any, options = {}) =>
	validateSpec(spec, {}, options).map(({ message }) => message);

/** A class that publishes, with the access `access`. */
const publishClass = (
	access: string,
) => `import { blueprintOf, UseCaseEntityNotFound, useCaseOf } from "@afora/core";
import { Post } from "./entities";
import { Posts } from "./repositories";

export class MyPublish extends useCaseOf({
	name: "MyPublish",
	blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
	response: blueprintOf(() => ({ item: Post })),
	route: { method: "post", path: "/posts/{id}/publish" },
	access: ${access},
	errors: [UseCaseEntityNotFound],
	dependencies: { posts: Posts },
}) {
	override async execute({ posts = this.dependencies.posts } = {}) {
		const post = await posts.findById(this.input.id);
		if (!post) throw new UseCaseEntityNotFound({ source: "MyPublish" });
		return { item: await posts.update(post.publish()) };
	}
}
`;
const HOOKS = `export const seen: unknown[] = [];
export function record(call: { readonly input: unknown }): void {
	seen.push(call.input);
	if (seen.length > 1) throw new Error("closed");
}
`;

describe("what replaces a use case of a formula", () => {
	test("is generated, typed, served and extracted back, with hooks beside it (#690)", async () => {
		const spec = publishable({
			replace: { publish: PUBLISH },
			before: { unpublish: "CheckPost" },
			after: { unpublish: { import: "./hooks.ts#record" } },
		});
		expect(validateSpec(spec)).toEqual([]);
		const project = await buildProject(
			[{ root: ".", spec }],
			{},
			{
				"src/domain/publish.ts": publishClass('{ scopes: ["posts:publish"] }'),
				"src/domain/hooks.ts": HOOKS,
			},
		);
		await lintAndTypecheck(project);
		const { App } = project.domains["."];
		const { useCases } = App.describe();
		expect(useCases.MyPublish.replaces).toEqual({ part: "publish" });

		const back = extractSpec(App);
		expect(canonical(back)).toEqual(canonical(spec));
		expect(generate(back)).toEqual(generate(spec));

		const { Blog } = App.commands;
		const { item } = await Blog.run("create", { title: "a" });
		const { id } = item;
		const isPublished = async () =>
			(await App.repositories.Posts.findById(id)).isPublished;
		await Blog.run("publish", { id });
		expect(await isPublished()).toBe(true);
		await Blog.run("unpublish", { id });
		expect(await isPublished()).toBe(false);
		await Blog.run("publish", { id });
		// After it, in the transaction of the command: what it wrote is undone.
		await expect(Blog.run("unpublish", { id })).rejects.toThrow("closed");
		expect(await isPublished()).toBe(true);
	}, 90_000);

	test("has the access of the part, unless the spec says another (#690)", async () => {
		const files = { "src/domain/publish.ts": publishClass("{ public: true }") };
		const quiet = publishable({ replace: { publish: PUBLISH } });
		// The spec cannot read the class: the application does as it loads.
		await expect(
			buildProject([{ root: ".", spec: quiet }], {}, files),
		).rejects.toThrow();

		const said = publishable({
			replace: { publish: { ...PUBLISH, access: { public: true } } },
		});
		expect(validateSpec(said)).toEqual([]);
		const project = await buildProject([{ root: ".", spec: said }], {}, files);
		const { App } = project.domains["."];
		expect(App.describe().useCases.MyPublish.replaces.wider).toHaveLength(1);
		expect(canonical(extractSpec(App))).toEqual(canonical(said));

		const { formulas } = previewFormulas(specWith("publishable"), said, {
			before: {},
			after: {},
		});
		const attention = formulas[0]?.attention.join("\n") ?? "";
		expect(attention).toContain("WIDER: POST /posts/{id}/publish");
		expect(attention).toContain("OPEN: anyone may call");
		expect(attention).toContain("REPLACED:");
	}, 90_000);

	test("a protected part, and one a guard is lost from, are refused (#690)", () => {
		const signed = {
			use: "authenticatable",
			token: { secret: { env: "JWT_SECRET" }, refresh: { expiresIn: 3600 } },
			replace: { login: { import: "./login.ts#Login" } },
		};
		expect(messagesOf(specWith(signed)).join("\n")).toContain(
			"in the same time",
		);
		const owned = (more: object = {}) => {
			const spec = publishable({
				replace: { publish: { ...PUBLISH, ...more } },
			});
			spec.entities.Post.formulas.push({ use: "ownable" });
			for (const name of ["create", "get", "publish", "unpublish"]) {
				spec.commands.Blog.resources.Posts.access[name] = {
					context: { userId: "subject" },
				};
			}
			return spec;
		};
		const lost = messagesOf(owned()).join("\n");
		expect(lost).toContain('"differs": ["owner"]');
		expect(messagesOf(owned({ differs: ["owner"] }))).toEqual([]);
	});

	test("what is written wrongly is an issue at its place (#690)", () => {
		const at = (more: object) =>
			validateSpec(publishable(more)).map(({ path, code }) => [
				path.join("."),
				code,
			]);
		const base = "entities.Post.formulas";
		for (const [more, path] of [
			[{ replace: [] }, `${base}.0.replace`],
			[{ replace: { publish: "MyPublish" } }, `${base}.0.replace.publish`],
			[
				{ replace: { publish: { import: "publish.ts" } } },
				`${base}.0.replace.publish`,
			],
			[
				{ replace: { publish: { ...PUBLISH, wider: true } } },
				`${base}.0.replace.publish.wider`,
			],
			[
				{ replace: { publish: { ...PUBLISH, differs: ["input"] } } },
				`${base}.0.replace.publish.differs`,
			],
			[{ before: { publish: 1 } }, `${base}.0.before.publish`],
			[
				{ before: { publish: { use: "CheckPost", ...PUBLISH } } },
				`${base}.0.before.publish`,
			],
			[
				{ after: { publish: { use: "CheckPost", sensitive: ["id"] } } },
				`${base}.0.after.publish.sensitive`,
			],
			[{ replace: { nope: PUBLISH } }, base],
			[{ without: ["publish"], replace: { publish: PUBLISH } }, base],
			[
				{ replace: { publish: PUBLISH }, before: { publish: "CheckPost" } },
				base,
			],
		] as const) {
			expect(at(more)).toEqual([[path, "invalid_formula"]]);
		}
		expect(at({ before: { publish: "Nope" } })).toEqual([
			[base, "unknown_use_case"],
		]);
		expect(at({ before: { publish: "Post" } })).toEqual([[base, "wrong_kind"]]);
	});

	test("a hook that asks for what the use case does not have is refused (#690)", () => {
		const spec = publishable({ before: { publish: "CheckPost" } });
		expect(messagesOf(spec)).toEqual([]);
		spec.useCases.CheckPost.input.fields.note = "text";
		expect(messagesOf(spec).join("\n")).toContain('"note"');
	});

	test("a hook that takes the tokens of a sign in has to say why (#690)", () => {
		const open = { public: true };
		const access = { register: open, login: open, refresh: open, logout: open };
		const accounts = (more: object): Any => ({
			version: 1,
			name: "accounts",
			provider: "inMemory",
			entities: {
				User: {
					fields: { name: "text" },
					formulas: [
						{
							use: "authenticatable",
							token: {
								secret: { env: "JWT_SECRET" },
								refresh: { expiresIn: 100 },
							},
							...more,
						},
					],
				},
			},
			repositories: { Users: { entity: "User" } },
			useCases: {
				Audit: {
					input: { fields: { token: "string", refreshToken: "string" } },
					response: { fields: { ok: "boolean" } },
					implementation: { steps: [{ return: { ok: true } }] },
				},
			},
			commands: {
				Door: {
					resources: { Users: { path: "/users", actions: [], access } },
					useCases: { audit: "Audit" },
				},
			},
		});
		for (const part of ["login", "refresh"]) {
			expect(messagesOf(accounts({ after: { [part]: "Audit" } }))).toEqual([
				expect.stringContaining('takes "token", which is sensitive'),
			]);
		}
		const sensitive = { token: "It is kept.", refreshToken: "It is kept." };
		const said = accounts({ after: { login: { use: "Audit", sensitive } } });
		expect(messagesOf(said)).toEqual([]);
		expect(
			previewFormulas(accounts({}), said, { before: {}, after: {} } as Any)
				.formulas[0]?.attention,
		).toContainEqual(expect.stringContaining('SENSITIVE: Audit reads "token"'));
	});

	test("one that may lose the scope of the tenants says so, and is told as wider (#690)", () => {
		const said = publishable({
			replace: { publish: { ...PUBLISH, differs: ["scope"] } },
		});
		expect(messagesOf(said)).toEqual([]);
		expect(
			previewFormulas(publishable({}), said, { before: {}, after: {} } as Any)
				.formulas[0]?.attention,
		).toContainEqual(expect.stringMatching(/^WIDER: .*scope/));
	});

	test("works for the formulas of a package (#690)", () => {
		const options = {
			formulas: JSON.parse(
				JSON.stringify(
					formulaEntriesOf(Reviews, { module: FIXTURE, export: "Reviews" }),
				),
			),
		};
		const spec = specWith({
			use: "reviewable",
			by: "title",
			before: { review: "CheckPost" },
		});
		spec.commands.Blog.resources.Posts.access = { public: true };
		expect(messagesOf(spec, options)).toEqual([]);
		const [entities] = generate(spec, {}, options).filter(({ path }) =>
			path.endsWith("entities.ts"),
		);
		expect(entities?.contents).toContain('before: { review: "CheckPost" }');
		// "review" is one its author keeps.
		spec.entities.Post.formulas[0] = {
			use: "reviewable",
			by: "title",
			replace: { review: PUBLISH },
		};
		expect(messagesOf(spec, options).join("\n")).toContain("does not let");
	});
});

describe("the commands over a formula with code around it", () => {
	const spec = publishable({
		replace: { publish: { ...PUBLISH, access: { public: true } } },
		before: { unpublish: "CheckPost" },
	});

	test("explain and the preview mark the part (#690)", () => {
		const parts = explainEntity(checkSpec(spec, {}, {}), "Post") ?? [];
		const publish = parts.find(({ name }) => name === "Blog.publish")?.detail;
		expect(publish).toContain("replaced by ./publish.ts#MyPublish");
		expect(publish).toContain("wider than the part");
		expect(
			parts.find(({ name }) => name === "Blog.unpublish")?.detail,
		).toContain("before it runs CheckPost");
		const text = previewText(
			previewFormulas(specWith("publishable"), spec, { before: {}, after: {} }),
		);
		expect(text).toContain("replaced by ./publish.ts#MyPublish");
		expect(
			generate(spec).find(({ path }) => path.endsWith("commands.ts"))?.contents,
		).toContain("// publish: replaced by ./publish.ts#MyPublish");
	});

	test("diff tells what is replaced, and an access that is wider (#690)", () => {
		const { changes } = diffApi(
			{ value: specWith("publishable") },
			{ value: spec },
		);
		expect(changes).toContainEqual(
			expect.objectContaining({
				effect: "weaker",
				name: "Blog.publish",
			}),
		);
		expect(
			changes.find(({ name }) => name === "entities.Post.formulas.publishable")
				?.detail,
		).toContain('"publish" replaced by ./publish.ts#MyPublish');
	});

	test("eject refuses the part, and remove says what is left (#690)", () => {
		const eject = (only?: string) =>
			ejectFormula(
				spec,
				{},
				{
					formula: "publishable",
					entity: "Post",
					...(only === undefined ? {} : { only }),
				},
			);
		expect(eject("publish")).toContain('code around "publish"');
		expect(eject()).toContain('"publish", "unpublish"');
		const removed = removeFormula(
			spec,
			{},
			{ formula: "publishable", entity: "Post" },
		);
		if (typeof removed === "string") throw new Error(removed);
		expect(removed.notes.join("\n")).toContain("./publish.ts#MyPublish");
		expect(JSON.stringify(removed.spec)).not.toContain("MyPublish");
	});

	test("a new version of the formula names what is around its parts (#690)", async () => {
		const entriesOf = (catalog: Any) =>
			JSON.parse(
				JSON.stringify(
					formulaEntriesOf(catalog, { module: "ratings", export: "Ratings" }),
				),
			);
		const [before] = entriesOf(RatingsBefore);
		const [after] = entriesOf(Ratings);
		const part = Object.keys(before.gives.useCases)[0] as string;
		const dir = mkdtempSync(join(tmpdir(), "F-around-"));
		folders.push(dir);
		const file = join(dir, "afora.json");
		const rated = specWith({
			use: before.name,
			after: { [part]: { import: "./hooks.ts#record" } },
		});
		rated.commands.Blog.resources.Posts.access = {
			create: { public: true },
			get: { public: true },
		};
		writeFileSync(file, JSON.stringify(rated));
		const run = async (entry: Any, ...args: string[]) => {
			const module = join(dir, `catalog-${entry.version}.ts`);
			writeFileSync(
				module,
				`export const formulas = ${JSON.stringify([entry])};`,
			);
			const events: CodegenEvent[] = [];
			await main([...args, "--formulas", module, "--no-discover"], {
				reporter: (event) => void events.push(event),
				bin: "afora",
			});
			return events
				.flatMap(linesOf)
				.map((line) => line.text)
				.join("\n");
		};
		await run(before, "upgrade-formula", before.name, file, "--yes");
		const lock = join(dir, "afora.lock.json");
		expect(readFileSync(lock, "utf8")).toContain(before.version);
		const checked = await run(after, "check", file);
		expect(checked).toContain(`./hooks.ts#record after "${part}"`);
		const upgrade = await run(
			after,
			"upgrade-formula",
			after.name,
			file,
			"--dry",
		);
		expect(upgrade).toContain("AROUND:");
	});
});

test("what an entity has as code only is told, and not extracted (#690)", () => {
	class Post extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{
			name: "Post",
			formulas: (ctx) => [
				{ use: ctx.publishable, before: { publish: () => {} } },
			],
		},
	) {}
	const Posts = repositoryOf({
		entity: Post,
		actions: ["findById", "update"],
	} as Any) as Any;
	const app = applicationOf({
		name: "blog",
		provider: inMemoryProvider(),
		entities: { Post },
		repositories: { Posts },
		commands: {
			Blog: commandOf({
				name: "Blog",
				useCases: resourceOf(Posts, {
					path: "/posts",
					actions: [],
					access: { public: true },
				} as Any),
			} as Any),
		},
	} as Any);
	expect(() => extractSpec(app as Any)).toThrow('"before" of "publish"');
});

test("the reasons a package keeps its parts for are data, and are checked (#690)", () => {
	const [entry] = JSON.parse(
		JSON.stringify(
			formulaEntriesOf(Reviews, { module: "reviews", export: "Reviews" }),
		),
	);
	const refusalOf = (keeps: unknown): string | undefined => {
		try {
			catalogOf({ formulas: [{ ...entry, keeps }] } as Any);
			const spec = specWith({ use: "reviewable", by: "title" });
			spec.commands.Blog.resources.Posts.access = { public: true };
			return messagesOf(spec, { formulas: [{ ...entry, keeps }] })[0];
		} catch (error) {
			return String(error);
		}
	};
	expect(refusalOf({ review: "it signs" })).toBeUndefined();
	expect(
		refusalOf({ review: { reason: "it signs", omittable: true } }),
	).toBeUndefined();
	expect(refusalOf({ "a b": "it signs" })).toContain("not an identifier");
	expect(refusalOf({ review: 1 })).toContain("keeps");
	expect(refusalOf({ review: { reason: "x", omittable: "no" } })).toContain(
		"keeps",
	);
});

test("a create that leaves out a required key is an issue, by hand and by a formula (#690)", () => {
	const spec = specWith("publishable");
	spec.useCases.MakePost = {
		generic: "create",
		repository: "Posts",
		options: { omit: ["title", "publishedAt"] },
	};
	spec.commands.Blog.useCases.make = "MakePost";
	expect(
		validateSpec(spec).map(({ path, code }) => [path.join("."), code]),
	).toEqual([["useCases.MakePost.options.omit", "invalid_generic_option"]]);
	spec.useCases.MakePost.options.values = { title: "a" };
	expect(validateSpec(spec)).toEqual([]);

	// What a formula adds to the create of a resource is held to the same.
	const formulas = JSON.parse(
		JSON.stringify(
			formulaEntriesOf(
				formulaCatalogOf(
					formulaOf("quiet", { operations: { create: { omit: ["title"] } } }),
				),
				{ module: "quiet", export: "Quiet" },
			),
		),
	);
	const quiet = specWith("quiet");
	quiet.commands.Blog.resources.Posts.access = { public: true };
	const messages = messagesOf(quiet, { formulas });
	expect(messages.join("\n")).toContain('"title" is required');
});
