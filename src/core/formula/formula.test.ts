import { describe, expect, test } from "bun:test";
import { compileRoutes } from "../../adapters";
import {
	deliveriesOf,
	FormulaConflict,
	type FormulaModel,
	formulaCatalogOf,
	formulaOf,
	formulasOf,
	InvalidFormula,
	InvalidFormulaOption,
	StdFormulas,
	useCaseOriginOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	eventOf,
	inMemoryProvider,
	outputOf,
	Publishable,
	recordNameOf,
	recordOf,
	recordPluginOf,
	repositoryOf,
	resourceOf,
	StdUseCases,
	viewOf,
} from "../../index";
import { entityBuilderOf } from "../entity/entity";

const Fields = blueprintOf((ctx) => ({ title: ctx.text, body: ctx.text }));
const actions = [
	"findById",
	"findPage",
	"findMany",
	"create",
	"update",
	"delete",
] as const;

class Post extends entityOf(Fields, {
	name: "Post",
	change: ["title"],
	formulas: (ctx) => [ctx.publishable],
}) {}

/** Who may publish: a resource says it, for the formula does not. */
const access = {
	publish: { scopes: ["posts:publish"] },
	unpublish: { public: true },
} as const;

const postsOf = () =>
	repositoryOf({ entity: Post, provider: inMemoryProvider(), actions });

/** What `run` throws. */
function thrown(run: () => unknown): unknown {
	try {
		run();
	} catch (error) {
		return error;
	}
	throw new Error("Expected it to throw");
}

/** The details of the `FormulaConflict` `run` throws, or of the one that caused it. */
function conflictOf(run: () => unknown) {
	let error = thrown(run);
	while (error instanceof Error && !(error instanceof FormulaConflict)) {
		if (error.cause === undefined) throw error;
		error = error.cause;
	}
	const { source, details } = error as InstanceType<typeof FormulaConflict>;
	return { source, ...details };
}

/** The message of the exception of `Class` `run` throws, or of the one that caused it. */
function refusalOf(
	Class: typeof InvalidFormula | typeof InvalidFormulaOption,
	run: () => unknown,
): string {
	let error = thrown(run);
	while (error instanceof Error && !(error instanceof Class)) {
		if (error.cause === undefined) throw error;
		error = error.cause;
	}
	return (error as Error).message;
}

describe("an entity with a formula", () => {
	test("has the keys and the members of its record plugins (#652)", () => {
		const post = new Post({ title: "Hi", body: "b" });
		expect(post.publishedAt).toBeUndefined();
		expect(post.publish().isPublished).toBe(true);
		const at: string | undefined = post.publishedAt;
		expect(typeof at).toBe("string");
		expect(Post.plugins).toEqual([Publishable]);
		// @ts-expect-error no formula gives it
		expect(post.archive).toBeUndefined();
	});

	test("formulasOf lists its formulas (#652)", () => {
		expect(formulasOf(Post)).toEqual([
			{
				name: "publishable",
				version: "1.0.0",
				operations: { create: { omit: ["publishedAt"] } },
			},
		]);
		expect(formulasOf(entityOf(Fields))).toEqual([]);
		expect(formulasOf(class extends Post {})).toEqual(formulasOf(Post));
		expect(formulasOf(undefined)).toEqual([]);
	});

	test("an empty list of formulas is as none (#652)", () => {
		class Bare extends entityOf(Fields, { formulas: [] }) {}
		expect(formulasOf(Bare)).toEqual([]);
		expect(Bare.plugins).toEqual([]);
	});

	test("resourceOf serves its use cases over HTTP, with route and access (#652)", async () => {
		const Posts = postsOf();
		const Blog = commandOf({
			name: "Blog",
			useCases: resourceOf(Posts, {
				path: "/posts",
				actions: ["create", "get"],
				access: {
					...access,
					get: { public: true },
				},
			}),
		});
		expect(
			Object.entries(Blog.useCases).map(([operation, UseCase]) => [
				operation,
				UseCase.useCaseName,
				UseCase.route,
				UseCase.access,
			]),
		).toEqual([
			[
				"create",
				"CreatePost",
				{ method: "post", path: "/posts", status: 201 },
				undefined,
			],
			[
				"get",
				"GetPost",
				{ method: "get", path: "/posts/{id}" },
				{ public: true },
			],
			[
				"publish",
				"PublishPost",
				{ method: "post", path: "/posts/{id}/publish" },
				{ scopes: ["posts:publish"] },
			],
			[
				"unpublish",
				"UnpublishPost",
				{ method: "post", path: "/posts/{id}/unpublish" },
				{ public: true },
			],
		]);

		const { item } = await Blog.run("create", { title: "Hi", body: "b" });
		const Api = outputOf({ name: "Api", commands: [Blog] });
		let scopes: readonly string[] = ["posts:publish"];
		const table = compileRoutes(
			Api.operations,
			{},
			{ output: { name: "Api", statuses: Api.statuses } },
			{
				source: "test",
				authenticator: async () => ({ subject: "ana", scopes }),
			},
		);
		const route = table.routes.find(
			({ method, path }) => `${method} ${path}` === "post /posts/{id}/publish",
		);
		const call = async () =>
			(
				await route?.handle({
					param: () => item.id,
					query: () => ({}),
					header: (name) =>
						name === "content-type" ? "application/json" : undefined,
					text: () => "{}",
				})
			)?.status;
		expect(await call()).toBe(200);
		scopes = [];
		expect(await call()).toBe(403);
		const published = await Blog.run("publish", { id: item.id });
		const at: string | undefined = published.item.publishedAt;
		expect(typeof at).toBe("string");
		expect((await Posts.findById(item.id))?.isPublished).toBe(true);
	});

	test("actions: [] serves only what the formula gives (#652)", () => {
		const Blog = commandOf({
			name: "Blog",
			useCases: (ctx) => ({
				...resourceOf(postsOf(), { path: "/posts", actions: [], access })(ctx),
			}),
		});
		expect(Object.keys(Blog.useCases)).toEqual(["publish", "unpublish"]);
		expect(Blog.operations).toEqual(["publish", "unpublish"]);
	});

	test("a use case made by hand is not the one of the formula (#652)", () => {
		const Posts = postsOf();
		const Blog = commandOf({
			name: "Blog",
			useCases: resourceOf(Posts, { path: "/posts", actions: [], access }),
		});
		const { options, formula } = useCaseOriginOf(
			Blog.useCases.publish,
		) as NonNullable<ReturnType<typeof useCaseOriginOf>>;
		expect(formula).toEqual({
			formula: "publishable",
			version: "1.0.0",
			useCase: "publish",
		});
		const byHand = StdUseCases.context.publish(Posts, options as never);
		expect(byHand).not.toBe(Blog.useCases.publish as never);
		expect(useCaseOriginOf(byHand)?.formula).toBeUndefined();
	});
});

describe("without", () => {
	class Note extends entityOf(Fields, {
		formulas: (ctx) => [{ use: ctx.publishable, without: ["unpublish"] }],
	}) {}

	test("leaves a use case out (#652)", () => {
		const useCases = resourceOf(repositoryOf({ entity: Note, actions }), {
			path: "/notes",
			actions: ["get"],
			access: { publish: access.publish },
		})(StdUseCases.context as never);
		expect(Object.keys(useCases)).toEqual(["get", "publish"]);
		// @ts-expect-error it was left out
		expect(useCases.unpublish).toBeUndefined();
		expect(formulasOf(Note)).toEqual([
			{
				name: "publishable",
				version: "1.0.0",
				without: ["unpublish"],
				operations: { create: { omit: ["publishedAt"] } },
			},
		]);
	});

	test("refuses what the formula needs, a plugin and a name it has not (#652)", () => {
		const kept = formulaOf("kept", {
			plugins: [Publishable],
			keeps: ["publish"],
			useCases: { publish: { plugin: "publish" } },
		});
		const leaving = (name: string) =>
			refusalOf(InvalidFormula, () =>
				entityOf(Fields, {
					name: "Post",
					formulas: [{ use: kept, without: [name] }],
				}),
			);
		expect(leaving("publish")).toBe(
			'Invalid formula "Post": the formula "kept" needs its part "publish", which without cannot leave out.',
		);
		expect(leaving("publishable")).toBe(
			'Invalid formula "Post": "publishable" is a record plugin of the formula "kept", which without cannot leave out.',
		);
		expect(leaving("publsh")).toBe(
			'Invalid formula "Post": "publsh" is not a part of the formula "kept" (publish).',
		);
	});

	test("refuses a use case that a job left in runs (#652)", () => {
		const cleaning = formulaOf("cleaning", {
			useCases: { sweep: { plugin: "delete" } },
			jobs: { nightly: { run: "sweep" } },
		});
		expect(
			refusalOf(InvalidFormula, () =>
				entityOf(Fields, {
					name: "Post",
					formulas: [{ use: cleaning, without: ["sweep"] }],
				}),
			),
		).toBe(
			'Invalid formula "Post": "nightly" of the formula "cleaning" runs "sweep": leave both out.',
		);
		expect(
			formulasOf(
				entityOf(Fields, {
					formulas: [{ use: cleaning, without: ["sweep", "nightly"] }],
				}),
			),
		).toHaveLength(1);
	});
});

describe("options", () => {
	const seen: { model: FormulaModel; options: unknown }[] = [];
	const labelled = formulaOf("labelled", {
		options: {
			label: {
				type: "value",
				field: blueprintOf((ctx) => ({ l: ctx.text })).properties.l,
			},
			size: {
				type: "value",
				field: blueprintOf((ctx) => ({ n: ctx.integer })).properties.n,
				optional: true,
			},
		},
		give: (model, options) => {
			const label: string = options.label;
			const size: number | undefined = options.size;
			seen.push({ model, options: { label, size } });
			return { indexes: { byTitle: { where: ["title"] } } };
		},
	});
	const catalog = formulaCatalogOf(labelled);

	test("are checked when the entity is declared, and give reads them with the model (#652)", () => {
		class Doc extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.text,
				price: ctx.money({ currency: "BRL" }),
				at: ctx.optional.dateTime,
				tags: ctx.list.string,
				secret: ctx.password,
				slug: ctx.slug,
				kind: ctx.enumOf(["a", "b"]),
				post: Post,
			})),
			{
				name: "Doc",
				change: ["title"],
				plugins: (ctx) => [ctx.publishable],
				formulas: [catalog.context.labelled({ label: "x" })],
			},
		) {}
		const { model, options } = seen.at(-1) as (typeof seen)[number];
		expect(options).toEqual({ label: "x", size: undefined });
		expect(model.name).toBe("Doc");
		expect(model.has("publishable")).toBe(true);
		const plain = {
			optional: false,
			sensitive: false,
			unique: false,
			change: false,
		};
		expect(model.keys).toEqual({
			title: { ...plain, kind: "text", change: true },
			price: { ...plain, kind: "money" },
			at: { ...plain, kind: "dateTime", optional: true },
			tags: { ...plain, kind: "list" },
			secret: { ...plain, kind: "text", sensitive: true },
			slug: { ...plain, kind: "text", unique: true },
			kind: { ...plain, kind: "text" },
			post: { ...plain, kind: "entity" },
			publishedAt: {
				...plain,
				kind: "dateTime",
				optional: true,
				plugin: "publishable",
			},
		});
		expect(formulasOf(Doc)).toEqual([
			{ name: "labelled", version: "1.0.0", options: { label: "x" } },
		]);
	});

	test("one missing, unknown or invalid is refused (#652)", () => {
		const using = (options: object) =>
			refusalOf(InvalidFormulaOption, () =>
				entityOf(Fields, {
					name: "Doc",
					formulas: [catalog.context.labelled(options as never)],
				}),
			);
		expect(using({})).toBe(
			'Invalid option "label" of the formula "labelled" on "Doc": it is required.',
		);
		expect(using({ label: "x", colour: 1 })).toBe(
			'Invalid option "colour" of the formula "labelled" on "Doc": it takes label, size.',
		);
		expect(using({ label: "x", size: "big" })).toStartWith(
			'Invalid option "size" of the formula "labelled" on "Doc": its value is not valid',
		);
		// @ts-expect-error label is required
		const untyped = () => catalog.context.labelled({});
		expect(untyped).not.toThrow();
	});

	test("a formula with options is called; without them it is not (#652)", () => {
		expect(
			refusalOf(InvalidFormula, () =>
				entityOf(Fields, {
					name: "Doc",
					formulas: [catalog.context.labelled as never],
				}),
			),
		).toContain("must be called with them");
		expect(StdFormulas.context.publishable).toBe(
			StdFormulas.formulas.publishable,
		);
	});

	test("give runs once for each entity (#652)", () => {
		const before = seen.length;
		class Doc extends entityOf(Fields, {
			formulas: [catalog.context.labelled({ label: "x" })],
		}) {}
		repositoryOf({ entity: Doc, actions: ["findById"] });
		repositoryOf({ entity: Doc, actions: ["findById"] });
		expect(seen.length).toBe(before + 1);
	});
});

describe("a conflict names the formula", () => {
	const flag = (name: string, key: string) =>
		recordPluginOf(
			name,
			class extends recordOf(
				blueprintOf((ctx) => ({ [key]: ctx.optional.boolean })),
			) {},
		);

	test("a key, a member or a plugin the entity already has (#652)", () => {
		expect(
			conflictOf(() =>
				entityOf(
					blueprintOf((ctx) => ({ publishedAt: ctx.text })),
					{ name: "Post", formulas: (ctx) => [ctx.publishable] },
				),
			),
		).toEqual({
			source: "Post",
			formula: "publishable",
			part: "key",
			name: "publishedAt",
			owner: 'record "Post"',
		});
		expect(
			conflictOf(() =>
				entityOf(Fields, {
					name: "Post",
					plugins: (ctx) => [ctx.publishable],
					formulas: (ctx) => [ctx.publishable],
				}),
			),
		).toEqual({
			source: "Post",
			formula: "publishable",
			part: "plugin",
			name: "publishable",
			owner: 'the entity "Post"',
		});
	});

	test("a part, or an option of an operation, of two formulas (#652)", () => {
		const one = formulaOf("one", {
			useCases: { mark: { plugin: "publish" } },
			operations: { create: { owner: "a" } },
		});
		const two = formulaOf("two", { useCases: { mark: { plugin: "publish" } } });
		const three = formulaOf("three", {
			operations: { create: { owner: "b" } },
		});
		expect(
			conflictOf(() =>
				entityOf(Fields, { name: "Post", formulas: [one, two] }),
			),
		).toEqual({
			source: "Post",
			formula: "two",
			part: "use case",
			name: "mark",
			owner: 'the formula "one"',
		});
		expect(
			conflictOf(() =>
				entityOf(Fields, { name: "Post", formulas: [one, three] }),
			),
		).toMatchObject({
			formula: "three",
			part: "option",
			name: "create.owner",
		});
	});

	test("an index of a name, or of the keys and the order, of another (#652)", () => {
		const listed = formulaOf("listed", {
			indexes: { byTitle: { where: ["title"], orderBy: "createdAt" } },
		});
		class Doc extends entityOf(Fields, {
			name: "Doc",
			change: ["title"],
			formulas: [listed],
		}) {}
		const declaring = (indexes: object) =>
			conflictOf(() =>
				repositoryOf({
					entity: Doc,
					actions: ["findById"],
					indexes: indexes as never,
				}),
			);
		expect(declaring({ byTitle: { where: ["body"] } })).toEqual({
			source: "DocRepository",
			formula: "listed",
			part: "index",
			name: "byTitle",
			owner: "the repository",
		});
		expect(
			declaring({ mine: { where: ["title"], orderBy: "createdAt" } }).owner,
		).toBe('the index "mine" of the repository');
	});

	test("a use case of a command, however it is spread (#652)", () => {
		const Posts = postsOf();
		const replacing = (before: boolean) =>
			conflictOf(() =>
				commandOf({
					name: "Blog",
					useCases: (ctx) => {
						const mine = { publish: ctx.publish(Posts, { name: "Mine" }) };
						const given = resourceOf(Posts, { path: "/posts", access })(ctx);
						return before
							? ({ ...given, ...mine } as never)
							: { ...mine, ...given };
					},
				}),
			);
		expect(replacing(true)).toEqual({
			source: "Blog",
			formula: "publishable",
			part: "use case",
			name: "publish",
			owner: "the command",
		});
	});

	test("one taken out of what resourceOf gave is refused, with what to write (#652)", () => {
		expect(
			refusalOf(InvalidFormula, () =>
				commandOf({
					name: "Blog",
					useCases: (ctx) => {
						const { unpublish: _, ...rest } = resourceOf(postsOf(), {
							path: "/posts",
							access,
						})(ctx);
						return rest;
					},
				}),
			),
		).toContain('without: ["unpublish"]');
	});

	test("what a formula says of a standard operation ends the message (#657)", () => {
		const error = new FormulaConflict({
			source: "Site",
			details: {
				formula: "tree",
				part: "route",
				name: "DELETE /{id}",
				owner: 'the operation "delete"',
				why: " Serve it.",
			},
		});
		expect(error.message).toContain('"delete" already has. Serve it.');
	});

	test("a route of a command (#652)", () => {
		const Posts = postsOf();
		expect(
			conflictOf(() =>
				commandOf({
					name: "Blog",
					useCases: (ctx) => ({
						...resourceOf(Posts, { path: "/posts", access })(ctx),
						touch: ctx.publish(Posts, {
							name: "Touch",
							route: { method: "post", path: "/posts/{id}/publish" },
						}),
					}),
				}),
			),
		).toEqual({
			source: "Blog",
			formula: "publishable",
			part: "route",
			name: "POST /posts/{id}/publish",
			owner: 'the operation "touch"',
		});
	});

	test("one access for every operation that is not that of the formula (#652)", () => {
		const guarded = formulaOf("guarded", {
			plugins: [Publishable],
			useCases: {
				publish: { plugin: "publish", access: { scopes: ["editor"] } },
			},
		});
		class Doc extends entityOf(Fields, {
			name: "Doc",
			change: ["title"],
			formulas: [guarded],
		}) {}
		const Docs = repositoryOf({ entity: Doc, actions });
		const accessWith = (access?: object) =>
			commandOf({
				name: "Docs",
				useCases: resourceOf(Docs, {
					path: "/docs",
					...(access === undefined ? {} : { access: access as never }),
				}),
			}).useCases.publish.access;
		expect(conflictOf(() => accessWith({ public: true }))).toMatchObject({
			source: "Docs",
			formula: "guarded",
			part: "access",
			name: "publish",
		});
		expect(accessWith()).toEqual({ scopes: ["editor"] });
		expect(accessWith({ scopes: ["editor"] })).toEqual({ scopes: ["editor"] });
		expect(accessWith({ get: { public: true } })).toEqual({
			scopes: ["editor"],
		});
		expect(accessWith({ publish: { scopes: ["admin"] } })).toEqual({
			scopes: ["admin"],
		});
		expect(
			refusalOf(InvalidFormula, () =>
				accessWith({ get: {}, publsh: { public: true } }),
			),
		).toContain('names "publsh"');
	});

	test("an operation a formula adds to cannot be replaced; another can (#652)", () => {
		const named = formulaOf("named", {
			operations: { create: { description: "Creates one." } },
		});
		class Doc extends entityOf(Fields, {
			name: "Doc",
			change: ["title"],
			formulas: [named],
		}) {}
		const Docs = repositoryOf({ entity: Doc, actions });
		const replacing = (operation: "create" | "get") =>
			commandOf({
				name: "Docs",
				useCases: (ctx) => ({
					...resourceOf(Docs, { path: "/docs" })(ctx),
					[operation]: (ctx[operation] as typeof ctx.get)(Docs, {
						name: "Mine",
					}),
				}),
			});
		expect(conflictOf(() => replacing("create"))).toMatchObject({
			formula: "named",
			part: "options of the operation",
			name: "create",
		});
		expect(replacing("get").useCases.create.description).toBe("Creates one.");
	});

	test("a plugin key of two formulas (#652)", () => {
		const a = formulaOf("a", { plugins: [flag("pinA", "pinned")] });
		const b = formulaOf("b", { plugins: [flag("pinB", "pinned")] });
		expect(
			conflictOf(() => entityOf(Fields, { name: "Post", formulas: [a, b] })),
		).toMatchObject({ formula: "b", part: "key", name: "pinned" });
	});

	test("an event, when the events are first read (#652)", () => {
		const noisy = (name: string) =>
			formulaOf(name, {
				events: (entity) => ({ onCreate: eventOf("doc.created", entity) }),
			});
		class Doc extends entityOf(Fields, {
			name: "Doc",
			formulas: [noisy("one"), noisy("two")],
		}) {}
		expect(
			conflictOf(() => applicationOf({ name: "docs", entities: { Doc } })),
		).toEqual({
			source: "Doc",
			formula: "two",
			part: "event",
			name: "doc.created",
			owner: 'the formula "one"',
		});
	});
});

describe("an application with an entity that has formulas", () => {
	const audited = formulaOf("audited", {
		version: "2.1.0",
		plugins: [Publishable],
		useCases: {
			publish: {
				plugin: "publish",
				route: { method: "post", path: "/{id}/publish" },
			},
		},
		indexes: { recent: { where: ["title"], orderBy: "createdAt" } },
		events: (entity) => ({
			onCreate: eventOf("doc.created", entity),
		}),
		jobs: { release: { run: "publish", maxAttempts: 3 } },
		subscriptions: {
			onCreated: {
				on: "doc.created",
				run: "publish",
				input: { id: "$event.id" },
			},
		},
		views: {
			summary: (entity) => viewOf(entity, { title: "$.title" }),
		},
	});
	class Doc extends entityOf(Fields, {
		name: "Doc",
		change: ["title"],
		formulas: [audited],
	}) {}

	const docsAccess = { publish: { scopes: ["docs:publish"] } } as const;

	function build(more: object = {}, serve = true) {
		const provider = inMemoryProvider();
		const Docs = repositoryOf({ entity: Doc, actions, provider });
		const { Delivery, Deliveries } = delivering();
		const Library = commandOf({
			name: "Library",
			transaction: true,
			useCases: (ctx) => ({
				...(serve
					? resourceOf(Docs, { path: "/docs", access: docsAccess })(ctx)
					: {}),
				read: ctx.get(Docs, { name: "ReadDoc" }),
			}),
		});
		return applicationOf({
			name: "library",
			entities: { Doc, Delivery },
			repositories: { Docs, Deliveries },
			commands: { Library },
			provider,
			delivery: { repository: Deliveries },
			...more,
		} as never);
	}
	function delivering() {
		const Deliveries = deliveriesOf();
		return { Delivery: Deliveries.entity, Deliveries };
	}

	test("gets its jobs, subscriptions and views, and describe() names the formula of each part (#652)", () => {
		const origin = { formula: "audited", version: "2.1.0" };
		const described = build().describe();
		expect(described.entities.Doc?.formulas).toEqual([
			{ name: "audited", version: "2.1.0" },
		]);
		expect(described.entities.Doc?.plugins).toEqual([
			{ ...Publishable.toJSON(), origin },
		]);
		expect(described.entities.Doc?.events).toEqual({
			onCreate: [{ name: "doc.created", handler: false, origin }],
		});
		expect(described.repositories.Docs?.indexes).toEqual({
			recent: { where: ["title"], orderBy: "createdAt", origin },
		});
		expect(described.useCases.PublishDoc?.origin).toEqual(origin);
		expect(described.useCases.GetDoc?.origin).toBeUndefined();
		expect(described.jobs).toEqual({
			docRelease: {
				from: "library",
				run: "Library.publish",
				maxAttempts: 3,
				origin,
			},
		});
		expect(described.subscriptions).toEqual({
			docOnCreated: {
				from: "library",
				on: "Doc.doc.created",
				run: "Library.publish",
				input: { id: "$event.id" },
				origin,
			},
		});
		expect(described.blueprints.DocSummary?.origin).toEqual(origin);
		expect(described.blueprints.DocSummary?.view?.of).toBe("Doc");
		expect(described.commands.Library?.resources).toEqual({
			Docs: {
				path: "/docs",
				actions: ["create", "get", "list", "update", "delete"],
				access: docsAccess,
			},
		});
		expect(JSON.parse(JSON.stringify(described))).toEqual(described as never);
	});

	test("an operation written by hand over a resource is not among its actions (#652)", () => {
		const Posts = postsOf();
		const Blog = commandOf({
			name: "Blog",
			useCases: (ctx) => ({
				...resourceOf(Posts, {
					path: "/posts",
					actions: ["create", "get"],
					access,
				})(ctx),
				create: ctx.create(Posts, {
					name: "WritePost",
					omit: ["publishedAt"],
				}),
			}),
		});
		const { commands } = applicationOf({
			name: "blog",
			entities: { Post },
			repositories: { Posts },
			commands: { Blog },
		}).describe();
		expect(commands.Blog?.resources).toEqual({
			Posts: { path: "/posts", actions: ["get"], access },
		});
	});

	test("its events are queued with those of the entity (#652)", () => {
		const doc = new Doc({ title: "a", body: "b" });
		expect(doc.pullEvents().map(({ name }) => name)).toEqual(["doc.created"]);
	});

	test("an application that extends it inherits them once (#652)", () => {
		const base = build();
		const more = applicationOf({ name: "more", extends: [base as never] });
		const described = more.describe();
		expect(described.jobs).toEqual(base.describe().jobs);
		expect(described.subscriptions).toEqual(base.describe().subscriptions);
		expect(described.blueprints).toEqual(base.describe().blueprints);
	});

	test("a job, a subscription, a view or a use case of the same name is refused (#652)", () => {
		expect(
			conflictOf(() =>
				build({ jobs: { docRelease: { run: "Library.publish" } } }),
			),
		).toMatchObject({
			source: "library",
			formula: "audited",
			part: "job",
			name: "docRelease",
		});
		expect(
			conflictOf(() =>
				build({
					subscriptions: {
						docOnCreated: { on: "Doc.doc.created", run: "Library.publish" },
					},
				}),
			),
		).toMatchObject({ part: "subscription", name: "docOnCreated" });
		expect(
			conflictOf(() => build({ blueprints: { DocSummary: Fields } })),
		).toMatchObject({ part: "view", name: "DocSummary" });
		const Other = commandOf({
			name: "Other",
			useCases: (ctx) => ({
				publish: ctx.publish(postsOf(), { name: "PublishDoc" }),
			}),
		});
		expect(
			conflictOf(() =>
				build({ useCases: { PublishDoc: Other.useCases.publish } }),
			),
		).toMatchObject({
			formula: "audited",
			part: "use case",
			name: "PublishDoc",
		});
	});

	test("a job whose use case no command serves is refused on start (#652)", async () => {
		const unserved = build({}, false);
		expect(unserved.describe()).not.toHaveProperty("jobs");
		const error = await unserved.start().then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		expect(error).toBeInstanceOf(InvalidFormula);
		expect((error as Error).message).toContain(
			'on "Doc" runs "publish", which no command serves',
		);
	});

	test("an application with only the entity is served by one that extends it (#652)", async () => {
		const provider = inMemoryProvider();
		const Docs = repositoryOf({ entity: Doc, actions, provider });
		const { Delivery, Deliveries } = delivering();
		const base = applicationOf({
			name: "base",
			entities: { Doc },
			repositories: { Docs },
		});
		const Library = commandOf({
			name: "Library",
			transaction: true,
			useCases: resourceOf(Docs, { path: "/docs", access: docsAccess }),
		});
		const more = applicationOf({
			name: "more",
			extends: [base],
			entities: { Delivery },
			repositories: { Deliveries },
			commands: { Library },
			provider,
			delivery: { repository: Deliveries },
		} as never);
		const { jobs, subscriptions } = more.describe();
		expect(jobs?.docRelease?.run).toBe("Library.publish");
		expect(subscriptions?.docOnCreated?.run).toBe("Library.publish");
		await more.start();
		await more.stop();
		// One more, over it, has them once.
		const last = applicationOf({ name: "last", extends: [more as never] });
		expect(last.describe().jobs).toEqual(jobs);
		await expect(base.start()).rejects.toBeInstanceOf(InvalidFormula);
	});

	test("the deliveries of an application with one unserved are refused too (#652)", async () => {
		const unserved = build({}, false);
		await expect(unserved.deliveries.drain()).rejects.toBeInstanceOf(
			InvalidFormula,
		);
		expect(() => unserved.deliveries.start()).toThrow(InvalidFormula);
	});
});

describe("describe()", () => {
	/** `value` without what names a formula. */
	const plain = (value: unknown): unknown =>
		JSON.parse(
			JSON.stringify(value, (key, item) =>
				key === "origin" || key === "formulas" || key === "resources"
					? undefined
					: item,
			),
		);
	const described = (entity: typeof Post, byHand: boolean) => {
		const Posts = repositoryOf({ entity, actions });
		const Blog = commandOf({
			name: "Blog",
			useCases: (ctx) =>
				(byHand
					? {
							get: ctx.get(Posts, {
								name: "GetPost",
								route: { method: "get", path: "/posts/{id}" },
							}),
							publish: ctx.publish(Posts, {
								name: "PublishPost",
								route: { method: "post", path: "/posts/{id}/publish" },
								access: access.publish,
							}),
							unpublish: ctx.unpublish(Posts, {
								name: "UnpublishPost",
								route: { method: "post", path: "/posts/{id}/unpublish" },
								access: access.unpublish,
							}),
						}
					: resourceOf(Posts, { path: "/posts", actions: ["get"], access })(
							ctx,
						)) as never,
		});
		return applicationOf({
			name: "blog",
			entities: { Post: entity },
			repositories: { Posts },
			commands: { Blog },
		}).describe();
	};
	class ByHand extends entityOf(Fields, {
		name: "Post",
		change: ["title"],
		plugins: (ctx) => [ctx.publishable],
	}) {}

	test("gives the same as the declarations a formula replaces, but for its name (#652)", () => {
		const byHand = described(ByHand as never, true);
		expect(JSON.stringify(plain(described(Post, false)))).toBe(
			JSON.stringify(byHand),
		);
	});

	test("says nothing of formulas for an entity without any (#652)", () => {
		expect(JSON.stringify(described(ByHand as never, true))).not.toMatch(
			/"(origin|formulas|resources)":/,
		);
	});
});

describe("formulaOf and formulaCatalogOf", () => {
	const refused = (settings: object, name = "bad") =>
		refusalOf(InvalidFormula, () => formulaOf(name, settings as never));

	test("refuse what is not a formula (#652)", () => {
		expect(refused({}, "no good")).toContain("must be an identifier");
		expect(refused({ version: "one" })).toContain("not a semantic version");
		expect(refused({ usecases: {} })).toContain('it has no "usecases"');
		expect(refused({ plugins: [{}] })).toContain("recordPluginOf");
		expect(refused({ useCases: { create: { plugin: "create" } } })).toContain(
			"add options to it with operations",
		);
		for (const key of ["owner", "secondFactor", "flag", "verified"]) {
			expect(refused({ useCases: { [key]: { plugin: "get" } } })).toContain(
				"a key of access",
			);
		}
		expect(refused({ useCases: { a: { plugin: {} } } })).toContain(
			"useCasePluginOf",
		);
		expect(
			refused({
				useCases: { a: { plugin: "get", route: { method: "get", path: "x" } } },
			}),
		).toContain('must start with "/"');
		expect(
			refused({
				useCases: { a: { plugin: "get" } },
				indexes: { a: { where: ["x"] } },
			}),
		).toContain("names two of its parts");
		expect(refused({ operations: { login: {} } })).toContain(
			"is not an operation of resourceOf",
		);
		expect(refused({ operations: { create: { route: {} } } })).toContain(
			"cannot give route",
		);
		expect(refused({ keeps: ["x"] })).toContain('keeps names "x"');
		expect(refused({ jobs: { a: { run: "x" } } })).toContain(
			'"a" runs "x", which is not one of its use cases',
		);
		expect(
			refused({ options: { without: { type: "value", field: {} } } }),
		).toContain("other than use, without");
	});

	test("a catalog takes formulas of different names, and an entity builder its own (#652)", () => {
		const { publishable } = StdFormulas.formulas;
		expect(
			refusalOf(InvalidFormula, () =>
				formulaCatalogOf(publishable, publishable),
			),
		).toContain("another formula with its name");
		expect(formulaCatalogOf(publishable).list).toEqual([publishable]);
		expect(typeof entityBuilderOf).toBe("function");
		expect(recordNameOf(Post)).toBe("Post");
	});

	test("the same formula twice on an entity is refused (#652)", () => {
		expect(
			refusalOf(InvalidFormula, () =>
				entityOf(Fields, {
					name: "Post",
					formulas: (ctx) => [ctx.publishable, ctx.publishable],
				}),
			),
		).toContain("listed twice");
	});

	test("a command without the use case plugin a formula names is refused (#652)", () => {
		const odd = formulaOf("odd", { useCases: { mark: { plugin: "nothing" } } });
		class Doc extends entityOf(Fields, {
			name: "Doc",
			change: ["title"],
			formulas: [odd],
		}) {}
		expect(
			refusalOf(InvalidFormula, () =>
				commandOf({
					name: "Docs",
					useCases: resourceOf(repositoryOf({ entity: Doc, actions }), {
						path: "/docs",
						access: { public: true },
					}) as never,
				}),
			),
		).toContain('is made by "nothing", which the command has no plugin for');
	});
});
