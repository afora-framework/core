import { describe, expect, test } from "bun:test";
import { judge } from "./budgets.ts";
import { budgetsOf, load, type Options } from "./run.ts";
import type { DatabaseKind } from "./scratch.ts";

const small = (database: DatabaseKind): Options => ({
	database,
	steady: 500,
	every: 250,
	readers: 8,
	slow: { readers: 3, delay: 1000 },
});

/** The budgets a run of these options breaks. */
const broken = async (options: Options) => {
	const { measures } = await load(options);
	return judge(measures, budgetsOf(options))
		.filter((one) => !one.ok)
		.map((one) => one.budget);
};

const postgres = !!process.env.MEMBERSHIPS_PG_URL;

describe("connections", () => {
	test.skipIf(!postgres)(
		"the application holds no connection while the gateway is slow (#694)",
		async () => {
			const failed = await broken(small("postgres"));
			expect(failed).not.toContain("held");
			expect(failed).not.toContain("waiting");
		},
		30_000,
	);

	test("the careless held connection fails the connection budget (#694)", async () => {
		// SQLite has one connection: who writes waits for the gateway.
		const failed = await broken({ ...small("sqlite"), variant: "held" });
		expect(failed).toContain("waiting");
		expect(failed).not.toContain("answers");
	}, 30_000);

	test.skipIf(!postgres)(
		"the careless held connection fails the connection budget on Postgres (#694)",
		async () => {
			const failed = await broken({ ...small("postgres"), variant: "held" });
			expect(failed).toContain("held");
			expect(failed).not.toContain("answers");
		},
		30_000,
	);

	test("a mail sent twice fails the invariants (#694)", async () => {
		const failed = await broken({ ...small("sqlite"), variant: "twice" });
		expect(failed).toContain("invariants");
		expect(failed).not.toContain("answers");
	}, 30_000);
});
