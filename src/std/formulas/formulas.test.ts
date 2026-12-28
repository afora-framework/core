import { beforeAll, describe, expect, test } from "bun:test";
import type {
	NamesNoKeys,
	NamingKeys,
} from "../../core/formula/types/formula.interface";
import {
	type AnyFormula,
	FormulaRequirementMissing,
	formulaEntriesOf,
	formulaOf,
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
	InvalidRepositoryData,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
	StdRecordPlugins,
	StdUseCases,
	UseCaseEntityNotFound,
	useCasePluginOf,
	viewOf,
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
	"search",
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

	test("a row stored before the formula fails a list, and an upgrade step fills it (#655)", async () => {
		const provider = inMemoryProvider();
		class Before extends entityOf(Fields, { name: "Note" }) {}
		const Old = repositoryOf({
			entity: Before,
			provider,
			actions: ["create"],
		});
		await Old.create(new Before({ title: "Old" }));
		class Plain extends entityOf(Fields, {
			name: "Note",
			formulas: (ctx) => [ctx.ownable],
		}) {}
		const Broken = repositoryOf({
			entity: Plain,
			provider,
			actions: ["findMany"],
		});
		await expect(Broken.findMany()).rejects.toThrow(InvalidRepositoryData);
		const system = "0190a000-0000-7000-8000-000000000000";
		class Upgraded extends entityOf(Fields, {
			name: "Note",
			formulas: (ctx) => [ctx.ownable],
			schemaVersion: 2,
			upgrade: { 2: (data) => ({ ownerId: system, ...data }) },
		}) {}
		const Filled = repositoryOf({
			entity: Upgraded,
			provider,
			actions: ["findMany"],
		});
		const [note] = await Filled.findMany();
		expect(note?.ownerId).toBe(system);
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
		// With the owner of the formula, it loses nothing.
		expect(() =>
			commandOf({
				name: "Desk",
				useCases: (ctx) => ({
					publish: ctx.publish(Notes, {
						owner: { context: "userId" },
						access: signed,
					}),
				}),
			}),
		).not.toThrow();
	});

	test("the same owner said in another way is the same (#655)", () => {
		const serve = (owner: { key?: "ownerId"; context: string }) => () =>
			commandOf({
				name: "Desk",
				useCases: (ctx) => ({
					publish: ctx.publish(notesOf(), {
						owner: owner as { context: "userId" },
						access: open,
					}),
				}),
			});
		expect(serve({ context: "userId", key: "ownerId" })).not.toThrow();
		// Public by its author, whose server says who calls.
		expect(serve({ context: "userId" })).not.toThrow();
		expect(serve({ context: "teamId" })).toThrow(/ownable/);
	});

	test("values never gives the owner that owner fills (#655)", () => {
		const Notes = notesOf();
		const make = (values: object) => () =>
			commandOf({
				name: "Desk",
				useCases: (ctx) => ({
					create: ctx.create(Notes, {
						owner: { context: "userId" },
						access: signed,
						omit: ["publishedAt"],
						values: values as Record<never, never>,
					}),
				}),
			});
		expect(make({ ownerId: "0190a000-0000-7000-8000-000000000001" })).toThrow(
			/"ownerId" is the owner key/,
		);
		expect(make({ title: "Untitled" })).not.toThrow();
	});

	test("an API key is made and revoked only for its owner (#655)", () => {
		class Key extends entityOf(Fields, {
			name: "Key",
			versioned: true,
			plugins: (ctx) => [ctx.apiKey],
			formulas: (ctx) => [ctx.ownable],
		}) {}
		const Keys = repositoryOf({
			entity: Key,
			actions: ["findById", "create", "update"],
		});
		const access = {
			scopes: ["keys:edit"],
			context: { userId: "subject" },
		} as const;
		const owner = { context: "userId" } as const;
		const scopes = ["notes:read"] as const;
		expect(() =>
			commandOf({
				name: "Desk",
				useCases: (ctx) => ({ revoke: ctx.apiKeyRevoke(Keys, { access }) }),
			}),
		).toThrow(/ownable/);
		expect(() =>
			commandOf({
				name: "Desk",
				useCases: (ctx) => ({
					make: ctx.apiKeyCreate(Keys, {
						access,
						scopes,
						values: { ownerId: "someone" },
					}),
				}),
			}),
		).toThrow(/ownable/);
		expect(() =>
			commandOf({
				name: "Desk",
				useCases: (ctx) => ({
					make: ctx.apiKeyCreate(Keys, { access, scopes, owner }),
					revoke: ctx.apiKeyRevoke(Keys, { access, owner }),
				}),
			}),
		).not.toThrow();
	});

	test("what it keeps for the owner is never public (#655)", () => {
		expect(() =>
			commandOf({
				name: "Desk",
				useCases: resourceOf(notesOf(), {
					path: "/notes",
					access: { ...access, publish: open },
				}),
			}),
		).toThrow(/"publish".*ownable.*userId/s);
		class Member extends entityOf(Fields, {
			name: "Member",
			formulas: (ctx) => [ctx.authenticatable({ token }), ctx.ownable],
		}) {}
		const Members = repositoryOf({
			entity: Member,
			actions: ["findById", "findByEmail", "create", "update"],
		});
		const serve = (register: typeof open | typeof signed) =>
			commandOf({
				name: "Accounts",
				useCases: resourceOf(Members, {
					path: "/members",
					actions: [],
					access: { register, login: open, refresh: open, logout: open },
				}),
			});
		expect(() => serve(open)).toThrow(/"register".*ownable.*userId/s);
		// Who is signed in makes the accounts they own.
		expect(() => serve(signed)).not.toThrow();
	});

	test("create points to what another owns when it is written by hand, with a shared relation (#655)", async () => {
		class Post extends entityOf(Fields, {
			name: "Post",
			formulas: (ctx) => [ctx.ownable],
		}) {}
		const entityWith = (without: readonly "create"[]) =>
			entityOf(
				blueprintOf((ctx) => ({ text: ctx.text, post: Post })),
				{
					name: "Comment",
					formulas: (ctx) => [{ use: ctx.ownable, without }],
				},
			);
		const provider = inMemoryProvider();
		const Posts = repositoryOf({
			entity: Post,
			provider,
			actions: ["findById", "create"],
		});
		const commentsOf = (entity: ReturnType<typeof entityWith>) =>
			repositoryOf({
				entity,
				provider,
				actions: ["findById", "create"],
				relations: [Posts],
			});
		const ana = "0190a000-0000-7000-8000-000000000001";
		const bia = "0190a000-0000-7000-8000-000000000002";
		const Blog = commandOf({
			name: "Blog",
			useCases: resourceOf(Posts, { path: "/posts", actions: ["create"] }),
		});
		const { item } = await Blog.run(
			"create",
			{ title: "Hi" },
			{ context: { userId: ana } },
		);
		const input = { text: "Nice", postId: item.id } as never;
		class Kept extends entityWith([]) {}
		const Strict = commandOf({
			name: "Strict",
			useCases: resourceOf(commentsOf(Kept), {
				path: "/comments",
				actions: ["create"],
			}),
		});
		await expect(
			Strict.run("create", input, { context: { userId: bia } } as never),
		).rejects.toThrow(UseCaseEntityNotFound);
		class Comment extends entityWith(["create"]) {}
		const Comments = commentsOf(Comment);
		const Talk = commandOf({
			name: "Talk",
			useCases: (ctx) => ({
				create: ctx.create(Comments, {
					owner: { context: "userId" },
					relations: { post: { shared: true } },
					access: signed,
				}),
			}),
		});
		const made = await Talk.run("create", input, { context: { userId: bia } });
		expect(made.item.ownerId).toBe(bia);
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

	test("a new account of a verifiable entity is not verified, and cannot be made so (#655)", async () => {
		const personWith = (values?: Readonly<Record<string, unknown>>) =>
			entityOf(Fields, {
				name: "Person",
				plugins: (ctx) => [ctx.verifiable],
				formulas: (ctx) => [
					ctx.authenticatable({
						token,
						...(values === undefined ? {} : { values }),
					}),
				],
			});
		class Verified extends personWith() {}
		const Accounts = commandOf({
			name: "Accounts",
			useCases: resourceOf(
				repositoryOf({
					entity: Verified,
					provider: inMemoryProvider(),
					actions: ["findById", "findByEmail", "create", "update"],
				}),
				{ path: "/people", actions: [], access },
			),
		});
		const input = {
			title: "Ana",
			email: "ana@example.com",
			password: "Correct-horse-9-battery",
		};
		const { item } = await Accounts.run("register", input);
		expect(item.isEmailVerified).toBeFalse();
		await expect(
			Accounts.run("register", {
				...input,
				email: "bia@example.com",
				emailVerifiedAt: "2026-01-01T00:00:00.000Z",
			}),
		).rejects.toThrow();
		expect(() =>
			personWith({ emailVerifiedAt: "2026-01-01T00:00:00.000Z" }),
		).toThrow(InvalidFormulaOption);
	});

	test.each(["email", "password"])(
		"values cannot give every account one %s (#655)",
		(key) => {
			const given = "Correct-horse-9-battery";
			const make = () =>
				entityOf(Fields, {
					formulas: (ctx) => [
						ctx.authenticatable({ token, values: { [key]: given } }),
					],
				});
			expect(make).toThrow(InvalidFormulaOption);
			try {
				make();
			} catch (error) {
				expect(String((error as Error).message)).not.toContain(given);
			}
		},
	);

	test("each part names the option it comes from (#687)", () => {
		const { useCases } = applicationOf({
			name: "app",
			entities: { Person },
			repositories: { People },
			commands: {
				Accounts: commandOf({
					name: "Accounts",
					useCases: resourceOf(People, {
						path: "/people",
						actions: [],
						access,
					}),
				}),
			},
		}).describe();
		const optionOf = (name: string) =>
			(useCases as Record<string, { origin?: { option?: string } }>)[name]
				?.origin?.option;
		expect(optionOf("LoginPerson")).toBe("token");
		expect(optionOf("RefreshPerson")).toBe("token");
		expect(useCases.LogoutPerson?.origin).toEqual({
			formula: "authenticatable",
			version: "1.0.0",
		});
	});

	test("what no one may call is told at once, every use case of it (#687)", () => {
		try {
			resourceOf(People, { path: "/people", actions: [] })(StdUseCases.context);
			expect.unreachable();
		} catch (error) {
			expect((error as { details: unknown }).details).toMatchObject({
				withoutAccess: ["register", "login", "refresh", "logout"],
			});
		}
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

test("only searchable names keys in an option, checked when the entity is declared (#655, #662)", () => {
	const none: [
		NamingKeys<Omit<StdFormulasByName, typeof NamesNoKeys | "searchable">>,
	] extends [never]
		? true
		: false = true;
	expect(none).toBe(true);
	for (const { name, options } of StdFormulas.list) {
		if (name === "searchable") continue;
		for (const { type } of Object.values(options)) expect(type).toBe("value");
	}
});

describe("two standard formulas on one entity", () => {
	const names = Object.keys(StdFormulas.formulas);
	const contextOf = StdFormulas.context as unknown as Readonly<
		Record<string, unknown>
	>;
	const entryOf = (name: string): AnyFormula =>
		(name === "authenticatable" || name === "searchable"
			? (contextOf[name] as (options: object) => unknown)(
					name === "searchable" ? { keys: ["title"] } : { token },
				)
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
							(action !== "findByEmail" ||
								[first, second].includes("authenticatable")) &&
							(action !== "search" || [first, second].includes("searchable")),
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
			searchable: ["search"],
		}) as Record<string, readonly string[]>
	)[name] as readonly string[];

describe("a key that a use case of its own sets", () => {
	const by = { scopes: ["posts:publish"] } as const;
	const write = { scopes: ["posts:write"] } as const;
	const every = {
		create: write,
		publish: by,
		unpublish: by,
		archive: by,
		unarchive: by,
		tag: by,
		untag: by,
	} as const;
	const inputOf = (command: unknown, name: string) =>
		Object.keys(
			(
				command as {
					useCases: Record<
						string,
						{ blueprint: { properties: Record<string, unknown> } }
					>;
				}
			).useCases[name]?.blueprint.properties ?? {},
		);
	class Post extends entityOf(Fields, {
		name: "Post",
		change: ["title"],
		formulas: (ctx) => [ctx.publishable, ctx.archivable, ctx.taggable],
	}) {}

	test("SEC-121: create leaves out what publish and archive guard", async () => {
		const Posts = repositoryOf({ entity: Post, actions: plainActions });
		const Blog = commandOf({
			name: "Blog",
			useCases: resourceOf(Posts, {
				path: "/posts",
				actions: ["create"],
				access: every,
			}),
		});
		expect(inputOf(Blog, "create")).toEqual(["title", "tags"]);
		const at = "2026-01-01T00:00:00.000Z";
		const caller = { access: { scopes: ["posts:write"] } } as never;
		for (const key of ["publishedAt", "archivedAt"]) {
			await expect(
				Blog.run("create", { title: "a", [key]: at } as never, caller),
			).rejects.toThrow(`"${key}" is not declared`);
		}
		type Input = Parameters<typeof Blog.run<"create">>[1];
		const typed: Input = { title: "a" };
		// @ts-expect-error publish sets it
		const published: Input = { title: "a", publishedAt: at };
		// @ts-expect-error archive sets it
		const archived: Input = { title: "a", archivedAt: at };
		expect([typed, published, archived]).toHaveLength(3);
	});

	test("SEC-121: register and apiKeyCreate leave them out, and register the tags", () => {
		class Account extends entityOf(Fields, {
			name: "Account",
			formulas: (ctx) => [
				ctx.authenticatable({ token }),
				ctx.publishable,
				ctx.archivable,
				ctx.taggable,
			],
			plugins: (ctx) => [ctx.verifiable],
		}) {}
		const Desk = commandOf({
			name: "Desk",
			useCases: resourceOf(
				repositoryOf({
					entity: Account,
					actions: [...plainActions, "findByEmail"],
				}),
				{
					path: "/accounts",
					actions: [],
					access: {
						publish: by,
						unpublish: by,
						archive: by,
						unarchive: by,
						tag: by,
						untag: by,
						register: open,
						login: open,
						refresh: open,
						logout: signed,
					},
				},
			),
		});
		expect(inputOf(Desk, "register")).toEqual(["title", "email", "password"]);

		class Key extends entityOf(Fields, {
			name: "Key",
			plugins: (ctx) => [ctx.apiKey],
			formulas: (ctx) => [ctx.publishable],
		}) {}
		expect(formulasOf(Key)[0]?.operations).toEqual({
			create: { omit: ["publishedAt"] },
			apiKeyCreate: { omit: ["publishedAt"] },
		});
	});

	test("SEC-121: update takes one only when the entity lists it in change", () => {
		const updateOf = (change: readonly string[]) => {
			class Item extends entityOf(Fields, {
				name: "Item",
				change: change as readonly ["title"],
				formulas: (ctx) => [ctx.publishable, ctx.archivable, ctx.taggable],
			}) {}
			return inputOf(
				commandOf({
					name: "Desk",
					useCases: resourceOf(
						repositoryOf({ entity: Item, actions: plainActions }),
						{
							path: "/items",
							actions: ["update"],
							access: { ...every, update: write } as never,
						},
					),
				}),
				"update",
			);
		};
		expect(updateOf(["title"])).toEqual(["id", "title"]);
		expect(updateOf(["title", "publishedAt"])).toContain("publishedAt");
	});

	test("SEC-121: a create written by hand leaves every one out, or says so", () => {
		const Posts = repositoryOf({ entity: Post, actions: plainActions });
		const make = (options: object) => () =>
			commandOf({
				name: "Blog",
				useCases: (ctx) => ({
					create: ctx.create(Posts, { access: write, ...options }),
				}),
			});
		expect(make({})).toThrow(/publishable/);
		expect(make({ omit: ["publishedAt"] })).toThrow(/archivable/);
		expect(make({ omit: ["publishedAt", "archivedAt"] })).not.toThrow();
		expect(
			make({
				omit: ["archivedAt"],
				values: { publishedAt: "2026-01-01T00:00:00.000Z" },
			}),
		).not.toThrow();

		class Open extends entityOf(Fields, {
			name: "Open",
			formulas: (ctx) => [{ use: ctx.publishable, without: ["create"] }],
		}) {}
		const Desk = commandOf({
			name: "Desk",
			useCases: resourceOf(
				repositoryOf({ entity: Open, actions: plainActions }),
				{
					path: "/items",
					actions: ["create"],
					access: { create: write, publish: by, unpublish: by },
				},
			),
		});
		expect(inputOf(Desk, "create")).toEqual(["title", "publishedAt"]);
	});
});

describe("ownable closed to what it does not know (#655)", () => {
	const Touch = useCasePluginOf("touch", {
		requires: { actions: ["findById"] },
		compile: (target) => ({
			name: `touch${target.entityName}`,
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			response: blueprintOf((ctx) => ({ id: ctx.string })),
			dependencies: { repository: target.repository },
			steps: [{ return: { id: "$input.id" } }],
		}),
	});
	const touch = {
		plugin: Touch,
		route: { method: "post", path: "/touch" },
	} as const;
	const declare = (formulas: readonly unknown[]) => () =>
		entityOf(Fields, {
			name: "Note",
			change: ["title"],
			formulas: [StdFormulas.formulas.ownable, ...formulas] as never,
		});
	const reasonOf = (formula: unknown): string => {
		try {
			declare([formula])();
		} catch (error) {
			expect(error).toBeInstanceOf(InvalidFormula);
			return (error as InstanceType<typeof InvalidFormula>).details.reason;
		}
		throw new Error("declared");
	};

	test("a use case of another formula is refused (#655)", () => {
		const reason = reasonOf(formulaOf("touchable", { useCases: { touch } }));
		expect(reason).toContain('formula "touchable"');
		expect(reason).toContain('use case "touch"');
		expect(reason).toContain("ownable");
	});

	test("so is a view (#655)", () => {
		const shown = formulaOf("shown", {
			views: { card: (entity) => viewOf(entity, { title: "$.title" }) },
		});
		expect(reasonOf(shown)).toContain('view "card"');
	});

	test("so are a job and a subscription over a use case that has the owner (#655)", () => {
		const useCases = { publish: { plugin: "publish" } } as const;
		const job = formulaOf("nightly", {
			plugins: [StdRecordPlugins.plugins.publishable],
			useCases,
			jobs: { sweep: { run: "publish" } },
		});
		expect(reasonOf(job)).toContain('job "sweep"');
		const subscription = formulaOf("reacting", {
			plugins: [StdRecordPlugins.plugins.publishable],
			useCases,
			subscriptions: {
				onDone: { on: "done", run: "publish", input: { id: "$event.id" } },
			},
		});
		expect(reasonOf(subscription)).toContain('subscription "onDone"');
	});

	test("a standard use case under another name is refused (#655)", () => {
		const retiring = formulaOf("retiring", {
			plugins: [StdRecordPlugins.plugins.archivable],
			useCases: { retire: { plugin: "archive" } },
		});
		expect(reasonOf(retiring)).toContain('use case "retire"');
	});

	test("what is left out reaches nothing (#655)", () => {
		const touchable = formulaOf("touchable", { useCases: { touch } });
		expect(declare([{ use: touchable, without: ["touch"] }])).not.toThrow();
	});

	test("a formula that says it carries the owner is taken (#655)", () => {
		const touchable = formulaOf("touchable", {
			carriesOwner: true,
			useCases: { touch },
		});
		expect(touchable.carriesOwner).toBe(true);
		expect(declare([touchable])).not.toThrow();
	});

	test("data says so too, so that a spec reads it from a package (#655)", () => {
		const said = formulaOf("touchable", { carriesOwner: true });
		const [entry] = formulaEntriesOf({ list: [said] }, { export: "Formulas" });
		expect(entry?.carriesOwner).toBe(true);
	});

	test("carriesOwner takes only true (#655)", () => {
		expect(() =>
			formulaOf("touchable", { carriesOwner: "yes" as never }),
		).toThrow(InvalidFormula);
	});

	test("the standard formulas go on working with ownable (#655)", () => {
		const { publishable, archivable, taggable, softDeletable, searchable } =
			StdFormulas.context;
		expect(
			declare([
				publishable,
				archivable,
				taggable,
				softDeletable,
				searchable({ keys: ["title"] }),
			]),
		).not.toThrow();
		const { authenticatable } = StdFormulas.context;
		expect(declare([authenticatable({ token })])).not.toThrow();
	});
});
