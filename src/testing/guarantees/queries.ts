import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { Entry, EntryIndexes } from "./entities";
import { at, same, succeeded, together } from "./support";
import { callsIn, type Within } from "./tenant";
import type { Guarantee } from "./types";

const entriesOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Entry,
		provider,
		actions: [
			"create",
			"findMany",
			"findPage",
			"findCursor",
			"count",
			"exists",
		],
		scope: { key: "tenantId", context: "tenantId" },
		indexes: EntryIndexes,
	});
type Entries = ReturnType<typeof entriesOf>;
type Where = NonNullable<
	NonNullable<Parameters<Entries["findMany"]>[0]>["where"]
>;

const orderBy = [{ key: "rank" }] as const;
const kindOf = (n: number) => `kind-${n % 3}`;

/** `count` entries of a tenant, two of each rank. */
const seeded = async (within: Within<Entries>, tenant: string, count: number) =>
	succeeded(
		await together(count, (n) => {
			const entry = { kind: kindOf(n), open: n % 2 === 0, rank: n >> 1 };
			return within(tenant, (entries) => entries.create(entry as never));
		}),
	) as Entry[];

/** Conditions whose words alone reach the rows of every tenant, and what each one means. */
const CONDITIONS: readonly {
	readonly where: unknown;
	matches(entry: Entry): boolean;
}[] = [
	{
		where: { or: [{ kind: "kind-0" }, { open: true }] },
		matches: ({ kind, open }) => kind === "kind-0" || open,
	},
	{
		where: { or: [{ kind: "kind-0" }, { tenantId: "b" }] },
		matches: ({ kind }) => kind === "kind-0",
	},
	{
		where: { kind: { not: "kind-1" } },
		matches: ({ kind }) => kind !== "kind-1",
	},
	{ where: { tenantId: { not: "a" } }, matches: () => false },
	{
		where: { rank: { gte: 1, lt: 3 } },
		matches: ({ rank }) => rank >= 1 && rank < 3,
	},
	{
		where: {
			or: [{ kind: "kind-0" }, { kind: { not: "kind-1" } }],
			open: { not: false },
			rank: { gte: 1 },
		},
		matches: ({ kind, open, rank }) => kind !== "kind-1" && open && rank >= 1,
	},
];

const idsOf = (entries: readonly Entry[]) => entries.map(({ id }) => id).sort();

export const queryGuarantees: readonly Guarantee[] = [
	{
		id: "tenant-conditions",
		states:
			"The tenant of a call holds beside an `or`, a `not` and a range, whatever they say.",
		docs: "repositories.md#tenants",
		needs: ["scopes", "keyset"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				operators: ["or", "not", "gte", "lt"],
				holds:
					"While another tenant creates rows that match, each query gives the stored rows of its own that match, in a list, a page, a cursor, a count and `exists`.",
				careless: "takes the tenant from what the caller sent",
				async run({ provider, crowd, callers, careless }) {
					const seeding = callsIn(entriesOf(provider));
					const mine = await seeded(seeding, "a", callers * 2);
					await seeded(seeding, "b", callers);
					const over = crowd(at("GuaranteeEntry", "findMany", "insert"), {
						// One condition leaves out the tenant of the call: the store is not asked.
						callers: CONDITIONS.length - 1 + callers,
					});
					const within = callsIn(entriesOf(over));
					const [read] = await Promise.all([
						together(CONDITIONS.length, (n) =>
							within(careless ? "b" : "a", async (entries) => {
								const { where, matches } = CONDITIONS[
									n
								] as (typeof CONDITIONS)[number];
								const query = { where: where as Where, orderBy, limit: 100 };
								const page = await entries.findPage(query);
								const { items } = await entries.findCursor(query);
								const expected = idsOf(mine.filter(matches));
								const about = JSON.stringify(where);
								const all = { where: where as Where };
								same(about, idsOf(await entries.findMany(all)), expected);
								same(`page of ${about}`, idsOf(page.items), expected);
								same(`total of ${about}`, page.total, expected.length);
								same(`cursor of ${about}`, idsOf(items), expected);
								same(
									`count of ${about}`,
									await entries.count(all),
									expected.length,
								);
								same(
									`exists of ${about}`,
									await entries.exists(all),
									expected.length > 0,
								);
							}),
						),
						seeded(within, "b", callers),
					]);
					succeeded(read);
				},
			},
		],
	},
	{
		id: "cursors",
		states:
			"A walk by cursor gives each row that was there once, over an `or` too, while others are added.",
		docs: "repositories.md",
		needs: ["scopes", "keyset"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				operators: ["or"],
				holds:
					"With many walks at once, each adding rows between its first pages, every row stored before them is given once to each.",
				careless: "pages by `offset`",
				async run({ provider, crowd, callers, careless }) {
					const over = crowd(at("GuaranteeEntry", "findMany"));
					const within = callsIn(entriesOf(over));
					const all = await seeded(
						callsIn(entriesOf(provider)),
						"a",
						callers * 2,
					);
					const where = { or: [{ kind: "kind-0" }, { open: true }] };
					const there = idsOf(
						all.filter(({ kind, open }) => kind === "kind-0" || open),
					);
					const walks = succeeded(
						await together(callers, () =>
							within("a", async (entries) => {
								const given: Entry[] = [];
								const query = { where, orderBy, limit: 3 };
								let after: string | undefined;
								for (let page = 0; page < 1000; page++) {
									if (careless) {
										const offset = page * 3;
										const { items } = await entries.findPage({
											...query,
											offset,
										});
										given.push(...items);
										if (items.length < 3) return given;
									} else {
										const { items, next } = await entries.findCursor({
											...query,
											...(after === undefined ? {} : { after }),
										});
										given.push(...items);
										if (next === undefined) return given;
										after = next;
									}
									// A few rows before all others: enough to move every `offset`.
									if (page > 2) continue;
									const first = { kind: "kind-0", open: true, rank: -1 };
									await entries.create(first as never);
								}
								throw new Error("The walk has no end.");
							}),
						),
					);
					for (const given of walks) {
						const old = given.filter(({ id }) => there.includes(id));
						same("rows given", idsOf(old), there);
					}
				},
			},
		],
	},
];
