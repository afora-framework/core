import { beforeAll, describe, expect, test } from "bun:test";
import type {
	NamesNoKeys,
	NamingKeys,
} from "../../core/formula/types/formula.interface";
import {
	type AnyFormula,
	FormulaRequirementMissing,
	formulasOf,
	InvalidFormula,
	InvalidFormulaOption,
	StdFormulas,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "../../index";
import type { StdFormulasByName } from "./index";

const Fields = blueprintOf((ctx) => ({ title: ctx.text }));
const actions = [
	"findById",
	"findByEmail",
	"findPage",
	"create",
	"update",
	"delete",
	"restore",
	"exists",
] as const;
const plainActions = [
	"findById",
	"findPage",
	"create",
	"update",
	"delete",
] as const;
const signed = { context: { userId: "subject" } } as const;
const open = { public: true } as const;
const token = {
	secret: { env: "FORMULAS_TEST_SECRET" },
	refresh: { expiresIn: 3600 },
} as const;

beforeAll(() => {
	process.env.FORMULAS_TEST_SECRET = "a-secret-of-at-least-thirty-two-chars";
});

/** `described` without what only names the formula. */
const plain = (described: unknown): unknown =>
	JSON.parse(
		JSON.stringify(described, (key, value: unknown) =>
			["origin", "formulas", "resources"].includes(key) ? undefined : value,
		),
	);

/** The application of one entity and one command, described. */
const describedOf = (
	entity: never,
	repository: { readonly entity: unknown },
	useCases: unknown,
) =>
	applicationOf({
		name: "app",
		entities: { Item: entity },
		repositories: { Items: repository as never },
		commands: {
			Desk: commandOf({ name: "Desk", useCases: useCases as never }),
		},
	}).describe();

describe("a standard formula gives what the declarations it replaces do", () => {
	const at = (method: string, path: string, status?: number) => ({
		route: { method, path, ...(status === undefined ? {} : { status }) },
	});

	test("archivable (#655)", () => {
		class ByHand extends entityOf(Fields, {
			name: "Item",
			plugins: (ctx) => [ctx.archivable],
		}) {}
		class Item extends entityOf(Fields, {
			name: "Item",
			formulas: (ctx) => [ctx.archivable],
		}) {}
		const Old = repositoryOf({ entity: ByHand, actions: plainActions });
		const New = repositoryOf({ entity: Item, actions: plainActions });
		expect(
			plain(
				describedOf(
					Item as never,
					New,
					resourceOf(New, { path: "/items", actions: [], access: open }),
				),
			),
		).toEqual(
			plain(
				describedOf(ByHand as never, Old, (ctx: never) => {
					const { archive, unarchive } = ctx as Record<
						string,
						(...args: unknown[]) => unknown
					>;
					return {
						archive: archive?.(Old, {
							name: "ArchiveItem",
							...at("post", "/items/{id}/archive"),
							access: open,
						}),
						unarchive: unarchive?.(Old, {
							name: "UnarchiveItem",
							...at("post", "/items/{id}/unarchive"),
							access: open,
						}),
					};
				}),
			),
		);
	});

	test("taggable (#655)", () => {
		class ByHand extends entityOf(Fields, {
			name: "Item",
			plugins: (ctx) => [ctx.taggable],
		}) {}
		class Item extends entityOf(Fields, {
			name: "Item",
			formulas: (ctx) => [ctx.taggable],
		}) {}
		const Old = repositoryOf({ entity: ByHand, actions: plainActions });
		const New = repositoryOf({ entity: Item, actions: plainActions });
		const byHand = commandOf({
			name: "Desk",
			useCases: (ctx) => ({
				tag: ctx.tag(Old, {
					name: "TagItem",
					route: { method: "post", path: "/items/{id}/tag" },
					access: open,
				}),
				untag: ctx.untag(Old, {
					name: "UntagItem",
					route: { method: "post", path: "/items/{id}/untag" },
					access: open,
				}),
			}),
		});
		expect(
			plain(
				describedOf(
					Item as never,
					New,
					resourceOf(New, { path: "/items", actions: [], access: open }),
				),
			),
		).toEqual(plain(describedOf(ByHand as never, Old, byHand.useCases)));
	});

	test("softDeletable (#655)", () => {
		class ByHand extends entityOf(Fields, { name: "Item" }) {}
		class Item extends entityOf(Fields, {
			name: "Item",
			formulas: (ctx) => [ctx.softDeletable],
		}) {}
		const settings = {
			deletion: "soft",
			actions: ["findById", "findPage", "delete", "restore"],
		} as const;
		const Old = repositoryOf({ entity: ByHand, ...settings });
		const New = repositoryOf({ entity: Item, ...settings });
		const byHand = commandOf({
			name: "Desk",
			useCases: (ctx) => ({
				delete: ctx.delete(Old, {
					name: "DeleteItem",
					route: { method: "delete", path: "/items/{id}" },
					access: open,
				}),
				restore: ctx.restore(Old, {
					name: "RestoreItem",
					route: { method: "post", path: "/items/{id}/restore" },
					access: open,
				}),
			}),
		});
		expect(
			plain(
				describedOf(
					Item as never,
					New,
					resourceOf(New, {
						path: "/items",
						actions: ["delete"],
						access: open,
					}),
				),
			),
		).toEqual(plain(describedOf(ByHand as never, Old, byHand.useCases)));
		expect(() => repositoryOf({ entity: Item, actions: ["findById"] })).toThrow(
			FormulaRequirementMissing,
		);
	});

	test("ownable (#655)", () => {
		const options = { name: "Item", change: ["title"] } as const;
		class ByHand extends entityOf(Fields, {
			...options,
			plugins: (ctx) => [ctx.ownable],
		}) {}
		class Item extends entityOf(Fields, {
			...options,
			formulas: (ctx) => [ctx.ownable],
		}) {}
		const Old = repositoryOf({ entity: ByHand, actions: plainActions });
		const New = repositoryOf({ entity: Item, actions: plainActions });
		const owner = { context: "userId" } as const;
		const byHand = commandOf({
			name: "Desk",
			useCases: (ctx) => ({
				create: ctx.create(Old, {
					name: "CreateItem",
					owner,
					route: { method: "post", path: "/items", status: 201 },
					access: signed,
				}),
				get: ctx.get(Old, {
					name: "GetItem",
					route: { method: "get", path: "/items/{id}" },
				}),
				update: ctx.update(Old, {
					name: "UpdateItem",
					owner,
					route: { method: "patch", path: "/items/{id}" },
					access: signed,
				}),
				delete: ctx.delete(Old, {
					name: "DeleteItem",
					owner,
					route: { method: "delete", path: "/items/{id}" },
					access: signed,
				}),
			}),
		});
		expect(
			plain(
				describedOf(
					Item as never,
					New,
					resourceOf(New, {
						path: "/items",
						actions: ["create", "get", "update", "delete"],
					}),
				),
			),
		).toEqual(plain(describedOf(ByHand as never, Old, byHand.useCases)));
	});

	test("authenticatable (#655)", () => {
		const PersonFields = blueprintOf((ctx) => ({
			name: ctx.text,
			roles: ctx.list.string,
		}));
		const full = {
			...token,
			scopes: ["me"],
			scopesFrom: "roles",
		} as const;
		const values = { roles: ["member"] };
		class ByHand extends entityOf(PersonFields, {
			name: "Item",
			plugins: (ctx) => [ctx.authenticatable],
		}) {}
		class Item extends entityOf(PersonFields, {
			name: "Item",
			formulas: (ctx) => [ctx.authenticatable({ token: full, values })],
		}) {}
		const settings = {
			actions: ["findById", "findByEmail", "create", "update"],
		} as const;
		const Old = repositoryOf({ entity: ByHand, ...settings });
		const New = repositoryOf({ entity: Item, ...settings });
		const byHand = commandOf({
			name: "Desk",
			useCases: (ctx) => ({
				register: ctx.register(Old, {
					name: "RegisterItem",
					values,
					route: { method: "post", path: "/items", status: 201 },
					access: open,
				}),
				login: ctx.login(Old, {
					name: "LoginItem",
					token: full,
					route: { method: "post", path: "/items/login" },
					access: open,
				}),
				refresh: ctx.refresh(Old, {
					name: "RefreshItem",
					token: full,
					route: { method: "post", path: "/items/refresh" },
					access: open,
				}),
				logout: ctx.logout(Old, {
					name: "LogoutItem",
					route: { method: "post", path: "/items/logout" },
					access: open,
				}),
				changePassword: ctx.changePassword(Old, {
					name: "ChangePasswordItem",
					owner: { key: "id", context: "userId" },
					route: { method: "post", path: "/items/{id}/password" },
					access: signed,
				}),
			}),
		});
		expect(
			plain(
				describedOf(
					Item as never,
					New,
					resourceOf(New, {
						path: "/items",
						actions: [],
						access: {
							register: open,
							login: open,
							refresh: open,
							logout: open,
						},
					}),
				),
			),
		).toEqual(plain(describedOf(ByHand as never, Old, byHand.useCases)));
	});
});

describe("ownable", () => {
	class Note extends entityOf(Fields, {
		name: "Note",
		change: ["title"],
		formulas: (ctx) => [ctx.ownable, ctx.publishable, ctx.softDeletable],
	}) {}
	const notesOf = () =>
		repositoryOf({
			entity: Note,
			provider: inMemoryProvider(),
			deletion: "soft",
			actions: [...plainActions, "restore", "exists"],
		});
	const access = {
		publish: signed,
		unpublish: signed,
		restore: signed,
	} as const;

	test("only the owner changes an entity, also by the use cases of other formulas (#655)", async () => {
		const Desk = commandOf({
			name: "Desk",
			useCases: resourceOf(notesOf(), { path: "/notes", access }),
		});
		const as = (userId: string) => ({ context: { userId } });
		const ana = "0190a000-0000-7000-8000-000000000001";
		const bia = "0190a000-0000-7000-8000-000000000002";
		const { item } = await Desk.run("create", { title: "Hi" }, as(ana));
		expect(item.ownerId).toBe(ana);
		const { id } = item;
		await expect(
			Desk.run("update", { id, title: "No" }, as(bia)),
		).rejects.toThrow();
		await expect(Desk.run("publish", { id }, as(bia))).rejects.toThrow();
		await expect(Desk.run("delete", { id }, as(bia))).rejects.toThrow();
		const published = await Desk.run("publish", { id }, as(ana));
		expect(published.item.publishedAt).toBeString();
		await Desk.run("delete", { id }, as(ana));
		expect((await Desk.run("list", {})).items).toEqual([]);
		await expect(Desk.run("restore", { id }, as(bia))).rejects.toThrow();
		expect((await Desk.run("restore", { id }, as(ana))).item.id).toBe(id);
	});

	test("holds in an application that gives its own provider (#655)", async () => {
		const Notes = notesOf();
		const App = applicationOf({
			name: "app",
			provider: inMemoryProvider(),
			entities: { Note },
			repositories: { Notes },
			commands: {
				Desk: commandOf({
					name: "Desk",
					useCases: resourceOf(Notes, { path: "/notes" }),
				}),
			},
		});
		const { Desk } = App.commands;
		const { item } = await Desk.run(
			"create",
			{ title: "Hi" },
			{ context: { userId: "0190a000-0000-7000-8000-000000000001" } },
		);
		await expect(
			Desk.run(
				"delete",
				{ id: item.id },
				{ context: { userId: "0190a000-0000-7000-8000-000000000002" } },
			),
		).rejects.toThrow();
	});

	test("a use case it guards, written by hand, is refused (#655)", () => {
		const Notes = notesOf();
		expect(() =>
			commandOf({
				name: "Desk",
				useCases: (ctx) => ({ publish: ctx.publish(Notes) }),
			}),
		).toThrow(/ownable/);
	});
});

describe("authenticatable", () => {
	class Person extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{
			name: "Person",
			formulas: (ctx) => [ctx.authenticatable({ token })],
		},
	) {}
	const People = repositoryOf({
		entity: Person,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create", "update"],
	});
	const access = {
		register: open,
		login: open,
		refresh: open,
		logout: open,
	} as const;

	test("registers, signs in, refreshes and changes only the password of the caller (#655)", async () => {
		const Accounts = commandOf({
			name: "Accounts",
			useCases: resourceOf(People, { path: "/people", actions: [], access }),
		});
		const email = "ana@example.com";
		const password = "Correct-horse-9-battery";
		const { item } = await Accounts.run("register", {
			name: "Ana",
			email,
			password,
		});
		const given = await Accounts.run("login", { email, password });
		const access_: string = given.token;
		expect(access_).toBeString();
		expect(
			(await Accounts.run("refresh", { refreshToken: given.refreshToken }))
				.token,
		).toBeString();
		const change = {
			id: item.id,
			currentPassword: password,
			password: "Another-horse-9-battery",
		};
		await expect(
			Accounts.run("changePassword", change, {
				context: { userId: "0190a000-0000-7000-8000-000000000009" },
			}),
		).rejects.toThrow();
		await Accounts.run("changePassword", change, {
			context: { userId: item.id },
		});
		expect(await Accounts.run("logout", {})).toEqual({
			token: "",
			refreshToken: "",
		} as never);
	});

	test("nobody may call what the resource gives no access to (#655)", () => {
		expect(() =>
			commandOf({
				name: "Accounts",
				useCases: resourceOf(People, { path: "/people", actions: [] }),
			}),
		).toThrow(InvalidFormula);
	});

	test("beside create of the same resource is refused, naming the route (#655)", () => {
		expect(() =>
			commandOf({
				name: "Accounts",
				useCases: resourceOf(People, {
					path: "/people",
					actions: ["create"],
					access: { ...access, create: open },
				}),
			}),
		).toThrow(/POST \/people/);
	});

	test("takes the name of the secret, never the secret, and says why it uses the password (#655)", () => {
		const secret = "a-secret-written-where-it-is-described";
		const wrong = () =>
			entityOf(Fields, {
				formulas: (ctx) => [
					// @ts-expect-error the secret is named by its variable
					ctx.authenticatable({ token: { ...token, secret } }),
				],
			});
		expect(wrong).toThrow(InvalidFormulaOption);
		try {
			wrong();
		} catch (error) {
			expect(String((error as Error).message)).not.toContain(secret);
		}
		const none = () =>
			entityOf(Fields, {
				// @ts-expect-error the tokens are required
				formulas: (ctx) => [ctx.authenticatable({})],
			});
		expect(none).toThrow(InvalidFormulaOption);
		expect(formulasOf(Person)[0]?.sensitive).toEqual({
			password: expect.any(String),
		});
	});
});

test("no standard formula names keys in an option, as its catalog says for the types (#655)", () => {
	const none: [
		NamingKeys<Omit<StdFormulasByName, typeof NamesNoKeys>>,
	] extends [never]
		? true
		: false = true;
	expect(none).toBe(true);
	for (const { options } of StdFormulas.list) {
		for (const { type } of Object.values(options)) expect(type).toBe("value");
	}
});

describe("two standard formulas on one entity", () => {
	const names = Object.keys(StdFormulas.formulas);
	const contextOf = StdFormulas.context as unknown as Readonly<
		Record<string, unknown>
	>;
	const entryOf = (name: string): AnyFormula =>
		(name === "authenticatable"
			? (contextOf[name] as (options: object) => unknown)({ token })
			: contextOf[name]) as AnyFormula;
	const pairs = names.flatMap((one, index) =>
		names.slice(index + 1).map((other) => [one, other] as const),
	);

	test.each(pairs)(
		"%s and %s work together, in any order (#655)",
		(one, other) => {
			const operationsOf = (first: string, second: string) => {
				class Item extends entityOf(Fields, {
					name: "Item",
					change: ["title"],
					formulas: [entryOf(first), entryOf(second)],
				}) {}
				const Items = repositoryOf({
					entity: Item as never,
					deletion: "soft",
					actions: actions.filter(
						(action) =>
							action !== "findByEmail" ||
							[first, second].includes("authenticatable"),
					) as never,
				}) as never;
				const given = [first, second].flatMap((name) => formulaUseCases(name));
				const Desk = commandOf({
					name: "Desk",
					useCases: resourceOf(Items, {
						path: "/items",
						actions: ["get", "list", "update", "delete"],
						access: Object.fromEntries(
							given.map((name) => [name, signed]),
						) as never,
					}) as never,
				});
				describedOf(Item as never, Items, Desk.useCases);
				return [...(Desk.operations as readonly string[])].sort();
			};
			const all = operationsOf(one, other);
			expect(all).toEqual(operationsOf(other, one));
			expect(all).toEqual(
				[
					"get",
					"list",
					"update",
					"delete",
					...formulaUseCases(one),
					...formulaUseCases(other),
				].sort(),
			);
		},
	);
});

/** The use cases each standard formula gives. */
const formulaUseCases = (name: string): readonly string[] =>
	(
		({
			publishable: ["publish", "unpublish"],
			archivable: ["archive", "unarchive"],
			taggable: ["tag", "untag"],
			ownable: [],
			authenticatable: [
				"register",
				"login",
				"refresh",
				"logout",
				"changePassword",
			],
			softDeletable: ["restore"],
		}) as Record<string, readonly string[]>
	)[name] as readonly string[];
