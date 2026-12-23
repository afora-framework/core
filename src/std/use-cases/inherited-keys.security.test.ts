import { describe, expect, test } from "bun:test";
import { apiKeysIssue } from "../../core/auth/api-key";
import { registerTeam } from "../../core/team/registry";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
	UseCaseUnavailable,
} from "../../index";

const { create, emailLinkFinish, login, register } = StdUseCases.context;
const secret = { env: "AFORA_INHERITED_KEYS_TEST_SECRET" } as const;

/** An entity `Account` (a name its subclasses inherit), and two classes that extend it. */
function classes() {
	class Account extends entityOf(
		blueprintOf((ctx) => ({
			roles: ctx.list.string,
			epoch: ctx.integer,
		})),
		{
			name: "Account",
			change: ["epoch"],
			sensitive: ["epoch"],
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {}
	class Reader extends Account {}
	class Writer extends Account {}
	return { Account, Reader, Writer };
}

const repositoryFor = (entity: ReturnType<typeof classes>["Account"]) =>
	repositoryOf({
		entity,
		provider: inMemoryProvider(),
		actions: ["findByEmail", "create", "increment"],
	});

const pairs = [
	["Account", "Reader"],
	["Reader", "Account"],
	["Reader", "Writer"],
] as const;

describe("SEC-110: the keys of a token are those of every class of the entity", () => {
	test("SEC-110: register refuses the keys a login of another class reads, whichever is first", () => {
		for (const [registered, signedIn] of pairs) {
			for (const registerFirst of [true, false]) {
				const made = classes();
				const declare = [
					() =>
						register(repositoryFor(made[registered]), {
							values: { epoch: 0 },
						}),
					() =>
						login(repositoryFor(made[signedIn]), {
							token: { secret, scopesFrom: "roles" },
						}),
				];
				if (!registerFirst) declare.reverse();
				declare[0]?.();
				expect(declare[1]).toThrow(UseCaseUnavailable);
			}
		}
	});

	test("SEC-110: takesTokenKeys does not lift it for the token version", () => {
		for (const [registered, signedIn] of pairs) {
			for (const registerFirst of [true, false]) {
				const made = classes();
				const declare = [
					() =>
						register(repositoryFor(made[registered]), {
							takesTokenKeys: true,
							access: { scopes: ["admin"] },
						}),
					() =>
						login(repositoryFor(made[signedIn]), {
							token: {
								secret,
								versionFrom: "epoch",
								refresh: { expiresIn: 60 },
							},
						}),
				];
				if (!registerFirst) declare.reverse();
				declare[0]?.();
				expect(declare[1]).toThrow(UseCaseUnavailable);
			}
		}
	});

	test("SEC-110: a class with a name of its own is another entity", () => {
		class Person extends entityOf(
			blueprintOf((ctx) => ({ roles: ctx.list.string })),
			{ plugins: (ctx) => [ctx.authenticatable] },
		) {}
		class Admin extends Person {}
		const of = (entity: typeof Person) =>
			repositoryOf({
				entity,
				provider: inMemoryProvider(),
				actions: ["findByEmail", "create"],
			});
		register(of(Person));
		expect(() =>
			login(of(Admin), { token: { secret, scopesFrom: "roles" } }),
		).not.toThrow();
	});
});

describe("SEC-110: what a use case remembers of an entity holds for its classes", () => {
	/** An entity named `Person`, with the key of its proven email, and two classes that extend it. */
	function people(plugin?: "authenticatable") {
		class Account extends entityOf(
			blueprintOf((ctx) => ({
				...(plugin ? {} : { email: ctx.email }),
				verifiedEmail: ctx.optional.email,
			})) as never,
			{
				name: "Person",
				sensitive: ["verifiedEmail"],
				...(plugin
					? { plugins: (ctx: never) => [ctx[plugin]] }
					: { unique: ["email"] }),
			} as never,
		) {}
		class Reader extends Account {}
		class Writer extends Account {}
		return { Account, Reader, Writer };
	}
	class Link extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Link", versioned: true, plugins: (ctx) => [ctx.emailLink] },
	) {}
	const Links = repositoryOf({
		entity: Link,
		provider: inMemoryProvider(),
		actions: ["findByEmail", "findByDigest", "create", "update"],
	});
	const over = (entity: unknown) =>
		repositoryOf({
			entity: entity as ReturnType<typeof classes>["Account"],
			provider: inMemoryProvider(),
			actions: ["findByEmail", "create"],
		}) as never;

	test("SEC-110: register and create refuse the proven email a link of another class reads", () => {
		for (const [maker, verb] of [
			[register, "authenticatable"],
			[create, undefined],
		] as const) {
			for (const [made, linked] of pairs) {
				for (const makerFirst of [true, false]) {
					const entities = people(verb);
					const declare = [
						() => (maker as typeof create)(over(entities[made])),
						() =>
							emailLinkFinish(over(entities[linked]), {
								links: Links,
								token: { secret },
								verified: "verifiedEmail",
							} as never),
					];
					if (!makerFirst) declare.reverse();
					declare[0]?.();
					expect(declare[1]).toThrow(UseCaseUnavailable);
				}
			}
		}
	});

	test("SEC-110: keys made in a tenant are read with it, by any class", () => {
		for (const [made, read] of pairs) {
			class Account extends entityOf(
				blueprintOf((ctx) => ({ shop: ctx.string })),
				{ name: "Key", versioned: true, plugins: (ctx) => [ctx.apiKey] },
			) {}
			class Reader extends Account {}
			class Writer extends Account {}
			const entities = { Account, Reader, Writer };
			const Keys = repositoryOf({
				entity: entities[made],
				provider: inMemoryProvider(),
				actions: ["create", "findById"],
				scope: { key: "shop", context: "shop" },
			});
			const Read = repositoryOf({
				entity: entities[read],
				provider: inMemoryProvider(),
				actions: ["findById"],
			});
			expect(apiKeysIssue({ repository: Read })).toBeUndefined();
			expect(apiKeysIssue({ repository: Read }, [Keys])).toContain("tenant");
			StdUseCases.context.apiKeyCreate(Keys, {
				scopes: ["read"],
				access: { scopes: ["keys"] },
			} as never);
			expect(apiKeysIssue({ repository: Read })).toContain("tenant");
		}
	});

	test("SEC-110: the members of one entity are of one team", () => {
		for (const [first, second] of pairs) {
			const entities = classes();
			const team = {} as never;
			expect(registerTeam(entities[first], team)).toBe(true);
			expect(registerTeam(entities[second], team)).toBe(false);
		}
	});

	test("SEC-110: logout ends the session a login of another class opened", async () => {
		process.env[secret.env] = "a-secret-of-at-least-thirty-two-characters";
		class Device extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Device", plugins: (ctx) => [ctx.session] },
		) {}
		for (const [signedIn, signedOut] of pairs) {
			const entities = classes();
			const provider = inMemoryProvider();
			const of = (entity: typeof entities.Account) =>
				repositoryOf({
					entity,
					provider,
					actions: ["findByEmail", "create"],
				});
			const Devices = repositoryOf({
				entity: Device,
				provider,
				actions: ["create", "findById", "findMany", "increment", "delete"],
			});
			const Access = commandOf({
				name: "Access",
				useCases: (ctx) => ({
					register: ctx.register(of(entities[signedIn]), {
						values: { epoch: 0 },
					}),
					login: ctx.login(of(entities[signedIn]), {
						token: { secret, refresh: { expiresIn: 60 } },
						sessions: Devices,
					}),
					logout: ctx.logout(of(entities[signedOut]), { sessions: Devices }),
				}),
			});
			const account = { email: "ana@x.dev", password: "Victim@123" };
			await Access.run("register", { ...account, roles: [] });
			const { refreshToken } = await Access.run("login", account);
			await Access.run("logout", { refreshToken });
			expect(await Devices.findMany()).toEqual([]);
		}
	});
});
