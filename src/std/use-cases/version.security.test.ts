import { describe, expect, test } from "bun:test";
import { compileRoutes } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	StdUseCases,
	useCaseOf,
} from "../../index";

class Account extends entityOf(
	blueprintOf((ctx) => ({
		ownerId: ctx.string,
		balance: ctx.integer,
		iban: ctx.string,
	})),
	{ name: "Account", versioned: true, change: ["balance"] },
) {}

/** A bank whose hand-written use cases change accounts with a version. */
function bankOf() {
	const Accounts = repositoryOf({
		entity: Account,
		actions: ["create", "findById", "update", "delete", "restore"],
		deletion: "soft",
	});
	const UpdateAccount = StdUseCases.context.update(Accounts, {});
	const Context = blueprintOf((ctx) => ({ userId: ctx.string }));
	class Transfer extends useCaseOf({
		name: "Transfer",
		blueprint: blueprintOf((ctx) => ({
			from: ctx.string,
			to: ctx.string,
			amount: ctx.integer,
			version: ctx.integer,
		})),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		context: Context,
		dependencies: { Accounts, UpdateAccount },
	}) {
		override async execute() {
			const { Accounts, UpdateAccount } = this.dependencies as never as {
				Accounts: { findById(id: string): Promise<Account> };
				UpdateAccount(input: unknown): Promise<unknown>;
			};
			const from = await Accounts.findById(this.input.from);
			if (from.ownerId !== this.context.userId) throw new Error("not yours");
			const to = await Accounts.findById(this.input.to);
			await UpdateAccount({
				id: to.id,
				balance: to.balance + this.input.amount,
				version: this.input.version,
			});
			return { ok: true };
		}
	}
	class Close extends useCaseOf({
		name: "Close",
		blueprint: blueprintOf((ctx) => ({
			id: ctx.string,
			version: ctx.integer,
			restore: ctx.boolean,
		})),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		context: Context,
		dependencies: { Accounts },
	}) {
		override async execute() {
			const { Accounts } = this.dependencies as never as {
				Accounts: {
					delete(id: string, options: object): Promise<unknown>;
					restore(id: string, options: object): Promise<unknown>;
				};
			};
			const { id, version } = this.input;
			if (this.input.restore) await Accounts.restore(id, { version });
			else await Accounts.delete(id, { version });
			return { ok: true };
		}
	}
	class Relay extends useCaseOf({
		name: "Relay",
		blueprint: blueprintOf((ctx) => ({
			to: ctx.string,
			version: ctx.integer,
			rethrow: ctx.string,
		})),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		context: Context,
		dependencies: { UpdateAccount },
	}) {
		override async execute() {
			const { UpdateAccount } = this.dependencies as never as {
				UpdateAccount(input: unknown): Promise<unknown>;
			};
			try {
				await UpdateAccount({
					id: this.input.to,
					balance: 1,
					version: this.input.version,
				});
			} catch (error) {
				const caught = error as { cause: unknown; origin: unknown };
				throw this.input.rethrow === "cause" ? caught.cause : caught.origin;
			}
			return { ok: true };
		}
	}
	const Bank = commandOf({
		name: "Bank",
		context: Context,
		useCases: {
			transfer: Transfer,
			close: Close,
			relay: Relay,
			update: UpdateAccount,
		},
	});
	const app = applicationOf({
		name: "bank",
		entities: { Account },
		repositories: { Accounts },
		useCases: { Transfer, Close, Relay, UpdateAccount },
		commands: { Bank },
		outputs: { Api: outputOf({ name: "Api", commands: [Bank] }) },
	}) as never as {
		repositories: { Accounts: typeof Accounts };
		outputs: { Api: { operations: readonly { id: string }[] } };
	};
	const { routes } = compileRoutes(
		app.outputs.Api.operations as never,
		{ context: { headers: { userId: "x-user" } } },
		{ output: { name: "Api", statuses: {} } },
		{ source: "test" },
	);
	const send = async (operation: string, body: object, id?: string) => {
		const route = routes.find(
			(one) => one.operation.id === `Bank.${operation}`,
		);
		const headers: Record<string, string> = {
			"x-user": "ana",
			"content-type": "application/json",
		};
		const result = await (route as (typeof routes)[number]).handle({
			param: () => id,
			query: () => ({}),
			header: (name: string) => headers[name.toLowerCase()],
			text: async () => JSON.stringify(body),
		} as never);
		return {
			status: result.status,
			body: JSON.parse(result.body as string) as Record<string, unknown>,
		};
	};
	const add = async (ownerId: string, iban: string) => {
		const account = new Account({ ownerId, balance: 100, iban });
		await app.repositories.Accounts.create(account);
		return String(account.id);
	};
	return { send, add };
}

describe("SEC-73: a stale version gives the entity only for the operation's own change", () => {
	test("SEC-73: a use case that changes another entity through a standard update gives a 409 without it", async () => {
		const { send, add } = bankOf();
		const mine = await add("ana", "ANA-1");
		const theirs = await add("bob", "BOB-PRIVATE");
		const answer = await send("transfer", {
			from: mine,
			to: theirs,
			amount: 1,
			version: 9,
		});
		expect([answer.status, answer.body.title]).toEqual([
			409,
			"RepositoryConcurrencyConflict",
		]);
		expect(answer.body.current).toBeUndefined();
		expect(JSON.stringify(answer.body)).not.toContain("BOB-PRIVATE");
	});

	test("SEC-73: a delete or a restore with a version written by hand gives a 409 without it", async () => {
		const { send, add } = bankOf();
		const theirs = await add("bob", "BOB-PRIVATE");
		for (const restore of [false, true]) {
			const answer = await send("close", { id: theirs, version: 9, restore });
			expect([answer.status, answer.body.title]).toEqual([
				409,
				"RepositoryConcurrencyConflict",
			]);
			expect(answer.body.current).toBeUndefined();
			expect(JSON.stringify(answer.body)).not.toContain("BOB-PRIVATE");
		}
	});

	test("SEC-73: a use case that rethrows the cause or the origin of a dependency's conflict gives a 409 without it", async () => {
		const { send, add } = bankOf();
		const theirs = await add("bob", "BOB-PRIVATE");
		for (const rethrow of ["cause", "origin"]) {
			const answer = await send("relay", { to: theirs, version: 9, rethrow });
			expect([answer.status, answer.body.title]).toEqual([
				409,
				"RepositoryConcurrencyConflict",
			]);
			expect(answer.body.current).toBeUndefined();
			expect(JSON.stringify(answer.body)).not.toContain("BOB-PRIVATE");
		}
	});

	test("SEC-73: the standard update the operation invokes still gives it", async () => {
		const { send, add } = bankOf();
		const mine = await add("ana", "ANA-1");
		const answer = await send(
			"update",
			{ id: mine, balance: 5, version: 9 },
			mine,
		);
		expect(answer.status).toBe(409);
		expect(answer.body.current).toMatchObject({ iban: "ANA-1", version: 1 });
	});
});

describe("SEC-73: the entity is kept for the use case that compared the version, not for its name", () => {
	test("SEC-73: a use case named like its standard dependency that rethrows its conflict gives a 409 without it", async () => {
		const Accounts = repositoryOf({
			entity: Account,
			actions: ["create", "findById", "update"],
		});
		const Dependency = StdUseCases.context.update(Accounts, {});
		const Context = blueprintOf((ctx) => ({ userId: ctx.string }));
		class Lookalike extends useCaseOf({
			name: Dependency.useCaseName,
			blueprint: blueprintOf((ctx) => ({
				to: ctx.string,
				version: ctx.integer,
				rethrow: ctx.string,
			})),
			response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
			context: Context,
			dependencies: { Dependency },
		}) {
			override async execute() {
				const { Dependency } = this.dependencies as never as {
					Dependency(input: unknown): Promise<unknown>;
				};
				try {
					await Dependency({
						id: this.input.to,
						balance: 1,
						version: this.input.version,
					});
				} catch (error) {
					const caught = error as { cause: unknown; origin: unknown };
					throw this.input.rethrow === "cause" ? caught.cause : caught.origin;
				}
				return { ok: true };
			}
		}
		const Bank = commandOf({
			name: "Bank",
			context: Context,
			useCases: { relay: Lookalike },
		});
		const output = outputOf({ name: "Api", commands: [Bank] });
		const { routes } = compileRoutes(
			output.operations as never,
			{ context: { headers: { userId: "x-user" } } },
			{ output: { name: "Api", statuses: {} } },
			{ source: "test" },
		);
		const account = new Account({
			ownerId: "bob",
			balance: 100,
			iban: "BOB-PRIVATE",
		});
		await Accounts.create(account);
		for (const rethrow of ["cause", "origin"]) {
			const headers: Record<string, string> = {
				"x-user": "ana",
				"content-type": "application/json",
			};
			const result = await (routes[0] as (typeof routes)[number]).handle({
				param: () => undefined,
				query: () => ({}),
				header: (name: string) => headers[name.toLowerCase()],
				text: async () =>
					JSON.stringify({ to: String(account.id), version: 9, rethrow }),
			} as never);
			const body = JSON.parse(result.body as string);
			expect([result.status, body.title]).toEqual([
				409,
				"RepositoryConcurrencyConflict",
			]);
			expect(body.current).toBeUndefined();
			expect(result.body as string).not.toContain("BOB-PRIVATE");
		}
	});
});
