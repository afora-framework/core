import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import {
	guarantees,
	guaranteesContract,
	runGuarantees,
} from "@afora/core/testing";
import { type GuaranteeStore, mysqlStore, sqliteStore } from "./guarantees";
import { MYSQL_SERVERS } from "./mysql";

// The guarantees on SQLite, MySQL and MariaDB. On Postgres they run in
// `guarantees.yml`, with `bun run docs:guarantees --all`: see
// docs/guarantees.md.
const store = sqliteStore();
afterAll(store.close);

guaranteesContract({ describe, it, expect }, store.make);

/** The columns of the table of `GuaranteePerson`. */
class Person extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email })),
	{ name: "GuaranteePerson", unique: ["email"] },
) {}

for (const { name, url } of MYSQL_SERVERS) {
	// CI has both servers: a variable lost there must not skip their checks.
	describe.skipIf(!url && !process.env.CI)(
		`guarantees on ${name} (#691)`,
		() => {
			let server: GuaranteeStore;
			beforeAll(async () => {
				if (!url) throw new Error(`No server of ${name} to run them on.`);
				server = await mysqlStore(url);
			}, 60_000);
			afterAll(() => server?.close(), 60_000);

			it("each provider starts empty", async () => {
				const peopleOf = async () => {
					const provider = await server.make();
					const people = repositoryOf({
						entity: Person,
						provider,
						actions: ["create", "count"],
					});
					const app = applicationOf({
						name: "guarantees",
						provider,
						entities: { GuaranteePerson: Person },
						repositories: { people },
					});
					await app.migrate({ mode: "apply" });
					return app.repositories.people;
				};
				await (await peopleOf()).create({ email: "a@example.com" });
				expect(await (await peopleOf()).count()).toBe(0);
			}, 60_000);

			// `guaranteesContract` passes a check that is not offered: here every
			// one must hold.
			for (const { id } of guarantees) {
				it(`${id} holds`, async () => {
					const [report] = await runGuarantees(server.make, { only: [id] });
					const failed = report?.checks.filter(
						({ state }) => state !== "holds",
					);
					expect(failed).toEqual([]);
				}, 120_000);
			}
		},
	);
}
