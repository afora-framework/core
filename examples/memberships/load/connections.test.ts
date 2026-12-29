import { describe, expect, test } from "bun:test";
import { judge } from "./budgets.ts";
import { budgetsOf, load, type Options } from "./run.ts";
import type { DatabaseKind } from "./scratch.ts";

const small = (database: DatabaseKind): Options => ({
	database,
	steady: 500,
	every: 250,
	// More than the mail queue sends at once, so that the stop is measured.
	readers: 16,
	slow: { readers: 3, delay: 1000 },
});

/** The budgets a run of these options breaks, and the claims that did not hold. */
const broken = async (options: Options) => {
	const { measures } = await load(options);
	return {
		budgets: judge(measures, budgetsOf(options))
			.filter((one) => !one.ok)
			.map((one) => one.budget),
		invariants: measures.invariants ?? [],
	};
};

const postgres = !!process.env.MEMBERSHIPS_PG_URL;

// They run the application under load: in the `load` job of the CI, not among
// the unit tests.
describe.skipIf(!process.env.MEMBERSHIPS_LOAD)("connections", () => {
	test.skipIf(!postgres)(
		"the application holds no connection while the gateway is slow (#694)",
		async () => {
			expect((await broken(small("postgres"))).budgets).toEqual([]);
		},
		30_000,
	);

	test("the careless held connection fails the connection budget (#694)", async () => {
		// SQLite has one connection: who writes waits for the gateway.
		const { budgets } = await broken({ ...small("sqlite"), variant: "held" });
		expect(budgets).toEqual(["waiting"]);
	}, 30_000);

	test.skipIf(!postgres)(
		"the careless held connection fails the connection budget on Postgres (#694)",
		async () => {
			const options: Options = { ...small("postgres"), variant: "held" };
			const { budgets } = await broken(options);
			// A pool of 10 may or may not leave a write waiting.
			expect(budgets.filter((one) => one !== "waiting")).toEqual(["held"]);
		},
		30_000,
	);

	test("a mail sent twice fails the invariants (#694)", async () => {
		const options: Options = { ...small("sqlite"), variant: "twice" };
		const { budgets, invariants } = await broken(options);
		expect(budgets).toEqual(["invariants"]);
		expect(
			invariants.filter((one) => !one.startsWith("nothing twice")),
		).toEqual([]);
	}, 30_000);
});
