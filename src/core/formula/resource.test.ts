import { describe, expect, test } from "bun:test";
import {
	type AnyFormula,
	FormulaConflict,
	formulaOf,
	formulasOf,
	InvalidFormula,
	useCaseOriginOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	Ownable,
	Publishable,
	repositoryOf,
	resourceOf,
} from "../../index";

const Fields = blueprintOf((ctx) => ({ title: ctx.text }));
const actions = [
	"findById",
	"findPage",
	"findMany",
	"create",
	"update",
	"delete",
] as const;
const provider = () => inMemoryProvider();
const anyone = { public: true } as const;

/** The first `Class` `run` throws, or that caused what it throws. */
function refusal(
	Class: typeof InvalidFormula | typeof FormulaConflict,
	run: () => unknown,
): string {
	let error: unknown;
	try {
		run();
	} catch (thrown) {
		error = thrown;
	}
	while (error instanceof Error && !(error instanceof Class)) {
		error = error.cause;
	}
	if (error === undefined) throw new Error(`Expected ${Class.name}`);
	return (error as Error).message;
}

const guarded = formulaOf("guarded", {
	plugins: [Publishable],
	useCases: {
		publish: {
			plugin: "publish",
			route: { method: "post", path: "/{id}/publish" },
			access: { scopes: ["editor"] },
		},
	},
});
class Doc extends entityOf(Fields, {
	name: "Doc",
	change: ["title"],
	formulas: [guarded],
}) {}
const docs = () => repositoryOf({ entity: Doc, actions, provider: provider() });

class Page extends entityOf(Fields, {
	name: "Page",
	change: ["title"],
	formulas: (ctx) => [ctx.publishable],
}) {}
const pages = () =>
	repositoryOf({ entity: Page, actions, provider: provider() });

const owned = formulaOf("owned", {
	plugins: [Ownable],
	operations: {
		create: { owner: { context: "actorId" } },
		update: { owner: { context: "actorId" } },
	},
});
class Note extends entityOf(Fields, {
	name: "Note",
	change: ["title"],
	formulas: [owned],
}) {}
const notes = () =>
	repositoryOf({ entity: Note, actions, provider: provider() });

describe("the access of a use case a formula adds", () => {
	test("an undefined entry is as none: that of the formula stays (#652)", () => {
		const Desk = commandOf({
			name: "Desk",
			useCases: resourceOf(docs(), {
				path: "/docs",
				access: { get: anyone, publish: undefined },
			}),
		});
		expect(Desk.useCases.publish.access).toEqual({ scopes: ["editor"] });
		expect(Desk.useCases.get.access).toEqual(anyone);
	});

	test("said by nobody is refused, and asks for an entry (#652)", () => {
		for (const access of [
			undefined,
			{ publish: { scopes: ["editor"] } },
			{ publish: { scopes: ["editor"] }, unpublish: undefined },
		]) {
			const message = refusal(InvalidFormula, () =>
				commandOf({
					name: "Blog",
					useCases: resourceOf(pages(), {
						path: "/pages",
						actions: [],
						access,
					}),
				}),
			);
			expect(message).toContain("nothing says who may call");
			expect(message).toContain("{ public: true }");
		}
		const open = commandOf({
			name: "Blog",
			useCases: resourceOf(pages(), {
				path: "/pages",
				access: { publish: { scopes: ["editor"] }, unpublish: anyone },
			}),
		});
		expect(open.useCases.unpublish.access).toEqual(anyone);
		// A standard operation was asked for by name: it may still declare none.
		expect(open.useCases.create.access).toBeUndefined();
	});
});

describe("the options a formula adds to a standard operation", () => {
	const byHand = (
		useCases: (Notes: ReturnType<typeof notes>) => (ctx: never) => object,
	) => {
		const Notes = notes();
		return refusal(FormulaConflict, () =>
			commandOf({ name: "Desk", useCases: useCases(Notes) as never }),
		);
	};

	test("are never lost by writing the operation by hand (#652)", () => {
		type Any = Record<string, (repository: unknown, options: object) => object>;
		const cases = [
			// Beside a resource that leaves it out.
			(Notes: never) => (ctx: Any) => ({
				...resourceOf(Notes, { path: "/notes", actions: ["get"] })(
					ctx as never,
				),
				create: ctx.create?.(Notes, { name: "MakeNote" }),
			}),
			// With no resource at all.
			(Notes: never) => (ctx: Any) => ({
				update: ctx.update?.(Notes, { name: "ChangeNote" }),
			}),
			// Over a resource whose symbol was lost.
			(Notes: never) => (ctx: Any) => ({
				...Object.fromEntries(
					Object.entries(
						resourceOf(Notes, { path: "/notes" })(ctx as never) as object,
					),
				),
				create: ctx.create?.(Notes, { name: "MakeNote" }),
			}),
		];
		for (const useCases of cases) {
			const message = byHand(useCases as never);
			expect(message).toContain('"owned"');
			expect(message).toContain("without");
		}
	});

	test("are kept by what resourceOf gave, however it is passed on (#652)", () => {
		const Notes = notes();
		const Desk = commandOf({
			name: "Desk",
			useCases: (ctx) =>
				Object.fromEntries(
					Object.entries(resourceOf(Notes, { path: "/notes" })(ctx)),
				) as never,
		});
		expect(
			useCaseOriginOf((Desk.useCases as Record<string, never>).create)?.options
				.owner,
		).toEqual({ context: "actorId" });
	});

	test("without leaves them out, and then the operation is written by hand (#652)", () => {
		class Free extends entityOf(Fields, {
			name: "Free",
			change: ["title"],
			formulas: [{ use: owned, without: ["create"] }],
		}) {}
		const Frees = repositoryOf({ entity: Free, actions, provider: provider() });
		const Desk = commandOf({
			name: "Desk",
			useCases: (ctx) => ({ create: ctx.create(Frees) }),
		});
		expect(Desk.operations).toEqual(["create"]);
	});

	test("show the formula in the entry of the use case in describe() (#652)", () => {
		const Notes = notes();
		const Desk = commandOf({
			name: "Desk",
			useCases: resourceOf(Notes, {
				path: "/notes",
				actions: ["create", "get"],
			}),
		});
		const { useCases } = applicationOf({
			name: "desk",
			entities: { Note },
			repositories: { Notes },
			commands: { Desk },
		}).describe();
		expect(useCases.CreateNote?.origin).toEqual({
			formula: "owned",
			version: "1.0.0",
		});
		expect(useCases.GetNote).not.toHaveProperty("origin");
	});

	test("are in the types of the use case (#652)", async () => {
		const Desk = commandOf({
			name: "Desk",
			useCases: resourceOf(notes(), { path: "/notes", actions: ["create"] }),
		});
		const actorId = crypto.randomUUID();
		const { item } = await Desk.run(
			"create",
			{ title: "a" },
			{ context: { actorId } },
		);
		expect(item.ownerId).toBe(actorId);
		const wrong = () =>
			Desk.run(
				"create",
				// @ts-expect-error the context gives the owner, and no input does
				{ title: "a", ownerId: actorId },
				{ context: { actorId } },
			);
		expect(wrong).toBeFunction();
	});

	test("have a loose input where the types cannot tell them (#652)", async () => {
		const keyed = formulaOf("keyed", {
			plugins: [Ownable],
			options: { by: { type: "value", field: Fields.properties.title } },
			give: (_model, options) => ({
				operations: { create: { owner: { key: options.by, context: "me" } } },
			}),
		});
		const { formulaCatalogOf } = await import("../../experimental");
		const { context } = formulaCatalogOf(keyed);
		class Memo extends entityOf(Fields, {
			name: "Memo",
			formulas: [context.keyed({ by: "ownerId" })],
		}) {}
		const Memos = repositoryOf({ entity: Memo, actions, provider: provider() });
		const Desk = commandOf({
			name: "Desk",
			useCases: resourceOf(Memos, { path: "/memos", actions: ["create"] }),
		});
		const me = crypto.randomUUID();
		const given = await Desk.run("create", { title: "a" }, { context: { me } });
		expect(given).toMatchObject({ item: { ownerId: me } });
	});

	test("are loose for parts of no known type, and for ones that may not be there (#652)", () => {
		const some = formulaOf("some", {
			plugins: [Ownable],
			give: (model) =>
				model.has("ownable")
					? { operations: { create: { owner: { context: "me" } } } }
					: {},
		});
		for (const formula of [some, owned as AnyFormula]) {
			class Memo extends entityOf(Fields, {
				name: "Memo",
				formulas: [formula],
			}) {}
			const Memos = repositoryOf({ entity: Memo, actions });
			const Desk = commandOf({
				name: "Desk",
				useCases: resourceOf(Memos, { path: "/memos", actions: ["create"] }),
			});
			const run = () =>
				Desk.run("create", { title: "a" }, { context: { me: "x" } });
			expect(run).toBeFunction();
		}
	});
});

describe("two entities with one formula in a command", () => {
	const access = { publish: anyone, unpublish: anyone };
	class Post extends entityOf(Fields, {
		name: "Post",
		formulas: (ctx) => [ctx.publishable],
	}) {}

	test("take names, or other keys for what resourceOf gave (#652)", async () => {
		const Pages = pages();
		const Posts = repositoryOf({ entity: Post, actions, provider: provider() });
		const Named = commandOf({
			name: "Site",
			useCases: (ctx) => ({
				...resourceOf(Pages, { path: "/pages", actions: [], access })(ctx),
				...resourceOf(Posts, {
					path: "/posts",
					actions: ["create"],
					access,
					names: {
						create: "createPost",
						publish: "publishPost",
						unpublish: "unpublishPost",
					},
				})(ctx),
			}),
		});
		const Moved = commandOf({
			name: "Site",
			useCases: (ctx) => {
				const {
					create: createPost,
					publish: publishPost,
					unpublish: unpublishPost,
					...rest
				} = resourceOf(Posts, { path: "/posts", actions: ["create"], access })(
					ctx,
				);
				return {
					...resourceOf(Pages, { path: "/pages", actions: [], access })(ctx),
					...rest,
					createPost,
					publishPost,
					unpublishPost,
				};
			},
		});
		const described = [Named, Moved].map(
			(Site) =>
				applicationOf({
					name: "site",
					entities: { Page, Post },
					repositories: { Pages, Posts },
					commands: { Site },
				}).describe().commands.Site,
		);
		expect(described[0]?.operations).toEqual(described[1]?.operations as never);
		expect(Object.keys(described[0]?.operations ?? {}).sort()).toEqual([
			"createPost",
			"publish",
			"publishPost",
			"unpublish",
			"unpublishPost",
		]);
		for (const Site of described) {
			expect(Site?.resources?.Posts).toEqual({
				path: "/posts",
				actions: ["create"],
				access,
				names: {
					create: "createPost",
					publish: "publishPost",
					unpublish: "unpublishPost",
				},
			});
			expect(Site?.resources?.Pages).not.toHaveProperty("names");
		}
		const { item } = await Named.run("createPost", { title: "a" });
		const published = await Named.run("publishPost", { id: item.id });
		expect(published.item.isPublished).toBe(true);
	});

	test("of the same keys are refused, and the message says names (#652)", () => {
		const Posts = repositoryOf({ entity: Post, actions, provider: provider() });
		expect(
			refusal(FormulaConflict, () =>
				commandOf({
					name: "Site",
					useCases: (ctx) => ({
						...resourceOf(pages(), { path: "/pages", actions: [], access })(
							ctx,
						),
						...resourceOf(Posts, { path: "/posts", actions: [], access })(ctx),
					}),
				}),
			),
		).toContain("names");
	});

	test("names of no operation, or that meet, are refused (#652)", () => {
		const named = (names: object) =>
			refusal(InvalidFormula, () =>
				commandOf({
					name: "Site",
					useCases: resourceOf(pages(), {
						path: "/pages",
						actions: ["get"],
						access,
						names: names as never,
					}),
				}),
			);
		expect(named({ archive: "store" })).toContain('"archive"');
		expect(named({ publish: "get" })).toContain('"get"');
		expect(named({ publish: "a b" })).toContain('"a b"');
	});

	test("names work over an entity without formulas (#652)", () => {
		class Tag extends entityOf(Fields, { name: "Tag" }) {}
		const Site = commandOf({
			name: "Site",
			useCases: resourceOf(repositoryOf({ entity: Tag, actions }), {
				path: "/tags",
				actions: ["get", "list"],
				names: { get: "getTag" },
			}),
		});
		expect(Site.operations).toEqual(["getTag", "list"]);
		expect(Site.useCases.getTag.route?.path).toBe("/tags/{id}");
		// An action listed twice is one operation, as before.
		const Twice = commandOf({
			name: "Twice",
			useCases: resourceOf(repositoryOf({ entity: Tag, actions }), {
				path: "/tags",
				actions: ["get", "get"],
			}),
		});
		expect(Twice.operations).toEqual(["get"]);
	});
});

describe("a formula", () => {
	test("that keeps a part give did not make is refused on the entity (#652)", () => {
		const typo = formulaOf("typo", {
			keeps: ["creat"],
			give: () => ({ operations: { create: { description: "d" } } }),
		});
		expect(
			refusal(InvalidFormula, () => entityOf(Fields, { formulas: [typo] })),
		).toContain('keeps names "creat"');
		const right = formulaOf("right", {
			keeps: ["create"],
			give: () => ({ operations: { create: { description: "d" } } }),
		});
		expect(formulasOf(entityOf(Fields, { formulas: [right] }))).toHaveLength(1);
	});
});

describe("a use case of a formula made by the plugin of a standard operation", () => {
	const mine = formulaOf("mine", {
		plugins: [Ownable],
		operations: { list: { owner: { context: "actorId" } } },
	});
	const listed = (options: Record<string, unknown>, more: object = {}) =>
		formulaOf("listed", {
			useCases: {
				listByTitle: {
					plugin: "list",
					options,
					route: { method: "get", path: "/by-title" },
					access: anyone,
				},
			},
			...more,
		});
	const serve = (formulas: readonly AnyFormula[]) => {
		class Memo extends entityOf(Fields, { name: "Memo", formulas }) {}
		return commandOf({
			name: "Desk",
			useCases: resourceOf(
				repositoryOf({ entity: Memo, actions, provider: provider() }),
				{
					path: "/memos",
					actions: ["create"],
					access: {
						listByTitle: { context: { actorId: "subject" } },
					} as never,
				},
			),
		});
	};
	const optionsOf = (Desk: ReturnType<typeof serve>) =>
		useCaseOriginOf(
			(Desk.useCases as unknown as Record<string, never>).listByTitle as never,
		)?.options;

	test("has the options another formula adds to the operation (#652)", () => {
		for (const formulas of [
			[mine, listed({ where: ["title"] })],
			[listed({ where: ["title"] }), mine],
		]) {
			expect(optionsOf(serve(formulas))).toMatchObject({
				where: ["title"],
				owner: { context: "actorId" },
			});
		}
	});

	test("is refused when both set one option, naming both (#652)", () => {
		const message = refusal(FormulaConflict, () =>
			serve([mine, listed({ owner: { context: "other" } })]),
		);
		expect(message).toContain('"mine"');
		expect(message).toContain('"listed"');
		expect(message).toContain("listByTitle.owner");
	});

	test("with an access of its own that another formula differs from needs the entry of the resource (#653)", () => {
		const guarded = formulaOf("guarded", {
			operations: { list: { access: { scopes: ["guarded"] } } },
		});
		const accessWith = (formulas: readonly AnyFormula[], access?: object) => {
			class Memo extends entityOf(Fields, { name: "Memo", formulas }) {}
			const { useCases } = commandOf({
				name: "Desk",
				useCases: resourceOf(
					repositoryOf({ entity: Memo, actions, provider: provider() }),
					{ path: "/memos", actions: ["create"], access: access as never },
				),
			});
			return (useCases as unknown as Record<string, { access: unknown }>)
				.listByTitle?.access;
		};
		const open = listed({ where: ["title"] });
		for (const formulas of [
			[guarded, open],
			[open, guarded],
		]) {
			const message = refusal(FormulaConflict, () => accessWith(formulas));
			expect(message).toContain('"guarded"');
			expect(message).toContain('"listed"');
			expect(message).toContain('an entry for "listByTitle"');
			expect(
				accessWith(formulas, { listByTitle: { scopes: ["own"] } }),
			).toEqual({ scopes: ["own"] });
		}
		// Over the operation of its own formula, that of the use case wins.
		expect(
			accessWith([
				listed({}, { operations: { list: { access: { scopes: ["x"] } } } }),
			]),
		).toEqual(anyone);
	});

	test("two formulas that give one operation another access need the entry of the resource (#653)", () => {
		const giving = (name: string, access: object) =>
			formulaOf(name, { operations: { get: { access } } } as never);
		const serve = (second: object, access?: object) => {
			class Memo extends entityOf(Fields, {
				name: "Memo",
				formulas: [giving("one", { scopes: ["one"] }), giving("two", second)],
			}) {}
			const { useCases } = commandOf({
				name: "Desk",
				useCases: resourceOf(
					repositoryOf({ entity: Memo, actions, provider: provider() }),
					{ path: "/memos", actions: ["get"], access: access as never },
				),
			});
			return (useCases as unknown as Record<string, { access: unknown }>).get
				?.access;
		};
		const message = refusal(FormulaConflict, () =>
			serve({ scopes: ["other"] }),
		);
		expect(message).toContain('"one"');
		expect(message).toContain('"two"');
		expect(message).toContain('an entry for "get"');
		expect(
			refusal(FormulaConflict, () =>
				serve({ scopes: ["other"] }, { scopes: ["one"] }),
			),
		).toContain('"two"');
		expect(serve({ scopes: ["other"] }, { get: { scopes: ["own"] } })).toEqual({
			scopes: ["own"],
		});
		expect(serve({ scopes: ["one"] })).toEqual({ scopes: ["one"] });
	});

	test("keeps its own option over the one its formula adds (#652)", () => {
		const own = listed(
			{ where: ["title"] },
			{ operations: { list: { where: ["createdAt"], maxLimit: 5 } } },
		);
		expect(optionsOf(serve([own]))).toMatchObject({
			where: ["title"],
			maxLimit: 5,
		});
	});
});

test("a resource that gives no operation of formulas nor its own is refused (#652)", () => {
	expect(
		refusal(InvalidFormula, () =>
			commandOf({
				name: "Desk",
				useCases: resourceOf(notes(), { path: "/notes", actions: [] }),
			}),
		),
	).toContain("gives no operation");
});
