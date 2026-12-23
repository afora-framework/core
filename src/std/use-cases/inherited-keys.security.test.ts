import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
	UseCaseUnavailable,
} from "../../index";

const { login, register } = StdUseCases.context;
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

describe("SEC-110: the keys of a token are those of every class of the entity", () => {
	const pairs = [
		["Account", "Reader"],
		["Reader", "Account"],
		["Reader", "Writer"],
	] as const;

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
