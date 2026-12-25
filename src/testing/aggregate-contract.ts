import { zoneOffsetsOf } from "../core/repository/period";
import type { ProviderAggregation } from "../core/repository/types/aggregate.interface";
import type { ProviderQuery } from "../core/repository/types/query.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
} from "../core/repository/types/repository.interface";
import { blueprintOf } from "../std/blueprint";
import { entityOf } from "../std/entity";
import type { QueryCases } from "./query-contract";

type Row = Record<string, unknown>;

/** An entity in the table of the other cases. */
function countedContextOf(): RepositoryContext {
	class Account extends entityOf(
		blueprintOf((ctx) => ({
			email: ctx.string,
			name: ctx.string,
			group: ctx.optional.integer,
			n: ctx.optional.integer,
			age: ctx.optional.integer,
			expiresAt: ctx.optional.dateTime,
		})),
	) {}
	return {
		entity: Account,
		name: "Accounts",
		unique: ["id", "email"],
		indexes: {},
		env: {},
	} as unknown as RepositoryContext;
}

/** The cases of `aggregate`, for a provider that advertises `aggregates` (#663). */
export function aggregateCases(
	kit: Pick<QueryCases, "expect" | "it" | "makeProvider" | "row">,
): void {
	const { expect, it, makeProvider, row } = kit;

	const counted = (
		name: string,
		body: (
			fill: (rows: readonly Row[]) => Promise<void>,
			ask: (
				aggregation: Partial<ProviderAggregation>,
				query?: ProviderQuery,
			) => Promise<unknown[]>,
		) => Promise<void>,
	) =>
		it(`${name} (#663)`, async () => {
			const provider = await makeProvider();
			if (provider.capabilities?.aggregates !== true) return;
			const { aggregate } = provider;
			if (aggregate === undefined) {
				throw new Error(
					"the provider advertises aggregates but does not have aggregate",
				);
			}
			const context = countedContextOf();
			await body(
				async (rows) => {
					for (const data of rows) await provider.insert(context, row(data));
				},
				async (aggregation, query = {}) => {
					const groups = await (
						aggregate as NonNullable<IRepositoryProvider["aggregate"]>
					).call(provider, context, query, {
						by: [],
						give: [],
						limit: 100,
						...aggregation,
					});
					// They come in any order, and a number may come as its text.
					return groups
						.map(({ count, by, give }) => [
							Number(count),
							...by,
							...give.map((value) => (value === null ? null : Number(value))),
						])
						.sort((a, b) =>
							JSON.stringify(a.slice(1)) < JSON.stringify(b.slice(1)) ? -1 : 1,
						);
				},
			);
		});

	const n = (give: "count" | "distinct" | "sum" | "min" | "max") =>
		({ give, key: "n", integer: true }) as const;
	const all = ["count", "distinct", "sum", "min", "max"] as const;

	counted("aggregate counts and adds up each group", async (fill, ask) => {
		await fill([
			{ group: 1, n: 2 },
			{ group: 1, n: 2 },
			{ group: 1, n: -5 },
			{ group: 1 },
			{ group: 2 },
			{ n: 7 },
		]);
		expect(await ask({ by: [{ key: "group" }], give: all.map(n) })).toEqual([
			[4, 1, 3, 2, -1, -5, 2],
			[1, 2, 0, 0, null, null, null],
			[1, null, 1, 1, 7, 7, 7],
		]);
		expect(await ask({ give: all.map(n) }, { where: { group: 1 } })).toEqual([
			[4, 3, 2, -1, -5, 2],
		]);
	});

	counted("aggregate of no row gives one group, or none", async (_, ask) => {
		expect(await ask({ give: all.map(n) })).toEqual([
			[0, 0, 0, null, null, null],
		]);
		expect(await ask({ by: [{ key: "group" }], give: [] })).toEqual([]);
	});

	counted("aggregate tells texts apart byte by byte", async (fill, ask) => {
		await fill(["a", "A", "á", "a", ""].map((name) => ({ name })));
		const groups = await ask({ by: [{ key: "name" }] });
		expect(groups).toEqual([
			[1, ""],
			[1, "A"],
			[2, "a"],
			[1, "á"],
		]);
	});

	counted("aggregate gives at most limit groups", async (fill, ask) => {
		await fill([1, 2, 3].map((group) => ({ group })));
		expect((await ask({ by: [{ key: "group" }], limit: 2 })).length).toBe(2);
	});

	counted("aggregate leaves out what a read does", async (fill, ask) => {
		await fill([{ n: 1 }, { n: 2, deletedAt: "2026-01-01T00:00:00.000Z" }]);
		expect(await ask({ give: [n("sum")] })).toEqual([[1, 1]]);
		expect(await ask({ give: [n("sum")] }, { withDeleted: true })).toEqual([
			[2, 3],
		]);
	});

	counted("aggregate groups by the period of a zone", async (fill, ask) => {
		// New York goes from -04:00 to -05:00 at 06:00Z of that day.
		await fill(
			["03:59", "05:30", "06:30"].map((time) => ({
				expiresAt: `2026-11-01T${time}:00.000Z`,
			})),
		);
		const offsets = zoneOffsetsOf("America/New_York") ?? [];
		const by = async (every: "hour" | "day" | "week" | "month" | "year") =>
			await ask({ by: [{ key: "expiresAt", every, offsets }] });
		expect(await by("hour")).toEqual([
			[1, "2026-10-31T23:00:00-04:00"],
			[1, "2026-11-01T01:00:00-04:00"],
			[1, "2026-11-01T01:00:00-05:00"],
		]);
		expect(await by("day")).toEqual([
			[1, "2026-10-31"],
			[2, "2026-11-01"],
		]);
		expect(await by("week")).toEqual([[3, "2026-10-26"]]);
		expect(await by("month")).toEqual([
			[1, "2026-10"],
			[2, "2026-11"],
		]);
		expect(await by("year")).toEqual([[3, "2026"]]);
	});
}
