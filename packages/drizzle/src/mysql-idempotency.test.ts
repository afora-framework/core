import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import {
	IdempotencyContractOrder,
	IdempotencyKey,
	idempotencyContract,
	idempotencyKeysOf,
} from "@afora/core/experimental";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { recorded } from "../../../tests/support/record";
import {
	MYSQL_SERVERS,
	type ScratchDatabase,
	scratchDatabase,
} from "../tests/mysql";
import { createStatementsOf } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

// Real servers, and tests that run many statements against them.
setDefaultTimeout(60_000);

/* The keys of idempotent operations over MySQL and MariaDB (#681). */

// biome-ignore lint/suspicious/noExplicitAny: applications declared by options
type Any = any;

for (const { name: server, url } of MYSQL_SERVERS) {
	describe.skipIf(url === undefined)(`idempotency on ${server}`, () => {
		let scratch: ScratchDatabase;
		let round = 0;

		/** A provider over fresh tables. */
		const fresh = async () => {
			round += 1;
			const tables = {
				IdempotencyKey: drizzleTableOf(IdempotencyKey, {
					dialect: "mysql",
					name: `keys_${round}`,
				}),
				IdempotencyContractOrder: drizzleTableOf(IdempotencyContractOrder, {
					dialect: "mysql",
					name: `orders_${round}`,
				}),
			};
			for (const statement of createStatementsOf(
				Object.values(tables),
				new MySqlDialect() as never,
			))
				await scratch.pool.query(statement);
			return drizzleProvider({ db: drizzle(scratch.pool), tables });
		};

		beforeAll(async () => {
			scratch = await scratchDatabase(url as string, "idempotency");
		});
		afterAll(async () => {
			await scratch?.drop();
		});

		idempotencyContract(
			recorded(server.toLowerCase(), { describe, it, expect }),
			fresh,
		);

		for (const transaction of [false, true]) {
			it(`two calls of one key run once${transaction ? ", in a transaction" : ""} (#681)`, async () => {
				const provider = await fresh();
				let runs = 0;
				const instance = (): Any => {
					const Orders = repositoryOf({
						entity: IdempotencyContractOrder,
						actions: ["create", "count"],
					});
					const IdempotencyKeys = idempotencyKeysOf();
					class Place extends useCaseOf({
						name: "Place",
						blueprint: blueprintOf((ctx) => ({ item: ctx.string })),
						response: blueprintOf(() => ({ order: IdempotencyContractOrder })),
						dependencies: { Orders },
						idempotent: true,
						route: { method: "post", path: "/orders", status: 201 },
					}) {
						override async execute() {
							runs++;
							const order = new IdempotencyContractOrder({
								item: this.input.item,
								pin: "1234",
							});
							await this.dependencies.Orders.create(order);
							return { order };
						}
					}
					const Shop = commandOf({
						name: "Shop",
						useCases: { place: Place },
						transaction,
					});
					const Api = outputOf({ name: "Api", commands: [Shop] });
					return applicationOf({
						name: "idempotency",
						provider,
						entities: { IdempotencyContractOrder, IdempotencyKey },
						repositories: { Orders, IdempotencyKeys },
						useCases: { Place },
						commands: { Shop },
						outputs: { Api },
						idempotency: { repository: IdempotencyKeys },
					} as Any);
				};
				const apps = Array.from({ length: 10 }, instance);
				const answers = await Promise.all(
					apps.map((app) =>
						app.outputs.Api.operations[0]
							.invoke(
								{ item: "tea" },
								{ idempotencyKey: "0f5c2a9e-7a31-4a55-9d0c-3b8f1c1d2e4f" },
							)
							.then(JSON.stringify),
					),
				);
				expect(new Set(answers).size).toBe(1);
				expect(runs).toBe(1);
				expect(await apps[0].repositories.Orders.count()).toBe(1);
			});
		}
	});
}
