import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	repositoryOf,
	resourceOf,
	StdUseCases,
} from "../../index";

// #665: an import takes as columns what the create of a resource takes, with
// every formula of the catalog.

// The entities and their use cases are read as data.
type Loose = ReturnType<typeof JSON.parse>;

const Fields = blueprintOf((ctx) => ({ title: ctx.text }));

/** The columns `import` takes, and the keys the input of `create` has. */
function takenBy(Entity: Loose, actions: readonly string[], more = {}) {
	const repository = repositoryOf({
		entity: Entity,
		actions,
		...more,
	} as never) as Loose;
	// ownable and authenticatable say who reaches each operation themselves.
	const resource = (access?: object) =>
		(resourceOf as Loose)(repository, {
			path: "/items",
			actions: ["create"],
			...access,
		})(StdUseCases.context);
	const owned = (Entity as Loose).blueprint.properties.ownerId !== undefined;
	const open = { public: true };
	const accounts = (Entity as Loose).blueprint.properties.password;
	const { create } = resource(
		accounts
			? { access: { register: open, login: open, refresh: open, logout: open } }
			: owned
				? undefined
				: { access: open },
	);
	const input = Object.keys(create.blueprint.properties).sort();
	const columns = Object.keys((Entity as Loose).blueprint.properties).filter(
		(column) => {
			try {
				(StdUseCases.context.import as Loose)(repository, {
					columns: [column],
					...(owned ? { owner: { context: "actorId" } } : {}),
				});
				return true;
			} catch {
				return false;
			}
		},
	);
	return { input, columns: columns.sort() };
}

const all = ["findById", "findPage", "findMany", "create", "update", "delete"];

describe("the columns of an import, with formulas (#665)", () => {
	for (const name of [
		"ownable",
		"publishable",
		"archivable",
		"softDeletable",
		"taggable",
		"searchable",
	]) {
		test(`are those of create, with ${name} (#665)`, () => {
			class Item extends entityOf(Fields, {
				name: "Item",
				change: ["title"],
				formulas: (ctx: Loose) => [
					name === "searchable"
						? ctx.searchable({ keys: ["title"] })
						: ctx[name],
				],
			}) {}
			const { input, columns } = takenBy(
				Item,
				name === "searchable"
					? [...all, "search"]
					: name === "softDeletable"
						? [...all, "restore"]
						: all,
				name === "softDeletable" ? { deletion: "soft" } : {},
			);
			expect(columns).toEqual(input);
			expect(columns).toContain("title");
		});
	}

	test("are those of create, with authenticatable (#665)", () => {
		class Account extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{
				name: "Account",
				change: ["title"],
				formulas: (ctx: Loose) => [
					ctx.authenticatable({
						token: {
							secret: { env: "AFORA_TEST_SECRET" },
							refresh: { expiresIn: 60 },
						},
					}),
				],
			},
		) {}
		const { input, columns } = takenBy(Account, [...all, "findByEmail"]);
		expect(columns).toEqual(input);
	});

	test("say which formula leaves a key out, unless create is taken from it (#665)", () => {
		class Post extends entityOf(Fields, {
			name: "Post",
			change: ["title"],
			formulas: (ctx: Loose) => [ctx.publishable],
		}) {}
		const Posts = repositoryOf({ entity: Post, actions: ["create"] });
		expect(() =>
			(StdUseCases.context.import as Loose)(Posts, {
				columns: ["title", "publishedAt"],
			}),
		).toThrow('the formula "publishable"');
		class Draft extends entityOf(Fields, {
			name: "Draft",
			change: ["title"],
			formulas: (ctx: Loose) => [{ use: ctx.publishable, without: ["create"] }],
		}) {}
		expect(() =>
			(StdUseCases.context.import as Loose)(
				repositoryOf({ entity: Draft, actions: ["create"] }),
				{ columns: ["title", "publishedAt"] },
			),
		).not.toThrow();
	});
});
