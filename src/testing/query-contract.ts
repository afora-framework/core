import { InvalidRepositoryQuery } from "../core/repository/exceptions";
import type { ProviderQuery } from "../core/repository/types/query.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
} from "../core/repository/types/repository.interface";
import { blueprintOf } from "../std/blueprint";
import { entityOf } from "../std/entity";
import type { ContractRunner } from "./provider-contract";

type Row = Record<string, unknown>;

/** What the cases of the operators of `where` use of the provider contract. */
export interface QueryCases {
	readonly expect: ContractRunner["expect"];
	readonly it: ContractRunner["it"];
	readonly makeProvider: () =>
		| IRepositoryProvider
		| Promise<IRepositoryProvider>;
	readonly row: (overrides?: Row) => Row;
	readonly failure: (promise: Promise<unknown>) => Promise<unknown>;
	/** Whether the provider serves an operator, as the options or it say. */
	readonly serves: (provider: IRepositoryProvider, operator: string) => boolean;
	/** Whether it reads by cursor. */
	readonly keyset: (provider: IRepositoryProvider) => boolean;
}

/**
 * An entity whose keys have each kind of order, in the table of the other
 * cases, and an index for each one: a store may only serve a range by an index.
 */
function orderedContextOf(): RepositoryContext {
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
		indexes: {
			byN: { where: ["group"], orderBy: "n" },
			byName: { where: ["group"], orderBy: "name" },
			byDate: { where: ["group"], orderBy: "expiresAt" },
			byAge: { where: [], orderBy: "age" },
		},
		env: {},
	} as unknown as RepositoryContext;
}

const RANGES = ["gt", "gte", "lt", "lte"];
const ids = (rows: readonly Row[]) => rows.map(({ id }) => id);

/** The cases of ranges in a `where` (#659). */
export function rangeCases(kit: QueryCases): void {
	const { expect, it, makeProvider, row, failure } = kit;

	/** The rows of `values` for `key`, and a read of a range of it through its index. */
	const over = async (index: string, key: string, values: unknown[]) => {
		const provider = await makeProvider();
		const context = orderedContextOf();
		const rows = values.map((value) =>
			row({ group: 1, ...(value === undefined ? {} : { [key]: value }) }),
		);
		for (const data of rows) await provider.insert(context, data);
		const queryOf = (range: Row, rest: ProviderQuery = {}): ProviderQuery => ({
			...rest,
			where: { ...(index === "byAge" ? {} : { group: 1 }), [key]: range },
			orderBy: rest.orderBy ?? [{ key }, { key: "id" }],
			index,
		});
		/** The values a range gives, in order. */
		const values_ = async (range: Row) =>
			(await provider.findMany(context, queryOf(range))).map(
				(data) => data[key],
			);
		return { provider, context, rows, queryOf, values: values_ };
	};
	type Over = Awaited<ReturnType<typeof over>>;

	const ranged = (
		name: string,
		body: (provider: IRepositoryProvider) => Promise<void>,
	) =>
		it(`${name} (#659)`, async () => {
			const provider = await makeProvider();
			const served = RANGES.every((operator) => kit.serves(provider, operator));
			// Without its indexes, a store that needs one refuses these queries.
			if (served && provider.capabilities?.indexes !== false) {
				await body(provider);
			}
		});

	/** Each operator over `sorted`, alone at every value, then two together. */
	const boundaries = async (
		{ values }: Over,
		sorted: readonly unknown[],
	): Promise<void> => {
		for (const [at, value] of sorted.entries()) {
			expect(await values({ gt: value })).toEqual(sorted.slice(at + 1));
			expect(await values({ gte: value })).toEqual(sorted.slice(at));
			expect(await values({ lt: value })).toEqual(sorted.slice(0, at));
			expect(await values({ lte: value })).toEqual(sorted.slice(0, at + 1));
		}
		const [first, last] = [sorted[0], sorted.at(-1)];
		expect(await values({ gte: first, lte: last })).toEqual([...sorted]);
		expect(await values({ gt: first, lt: last })).toEqual(sorted.slice(1, -1));
		// The ends the other way round, and a range between a value and itself.
		expect(await values({ gte: last, lte: first })).toEqual([]);
		expect(await values({ gt: first, lte: first })).toEqual([]);
	};

	ranged(
		"a range of numbers keeps its ends, and no missing value",
		async () => {
			const numbers = await over("byN", "n", [10, undefined, -3, 0, 9, 2]);
			await boundaries(numbers, [-3, 0, 2, 9, 10]);
			expect(await numbers.values({ gt: 3, lt: 9 })).toEqual([]);
		},
	);

	ranged("a range of texts compares them by code point", async () => {
		const texts = ["", "Zoe", "a", "a b", "ab", "é", "ｚ", "\u{1F600}"];
		const names = await over("byName", "name", [...texts].reverse());
		await boundaries(names, texts);
		expect(await names.values({ gte: "A", lt: "b" })).toEqual([
			"Zoe",
			"a",
			"a b",
			"ab",
		]);
	});

	ranged("a range of dates and times goes by time", async () => {
		const dates = [
			"1999-12-31T23:59:59.999Z",
			"2027-01-01T00:00:00.000Z",
			"2027-01-01T00:00:00.001Z",
			"2027-02-01T00:00:00.000Z",
		];
		const [a, b, c, d] = dates;
		await boundaries(
			await over("byDate", "expiresAt", [c, undefined, a, d, b]),
			dates,
		);
	});

	ranged("an index of a range alone serves it", async () => {
		await boundaries(
			await over("byAge", "age", [30, 18, undefined, 65]),
			[18, 30, 65],
		);
	});

	ranged(
		"a range goes with the other conditions, and with count and findOne",
		async () => {
			const { provider, context, rows, queryOf } = await over(
				"byN",
				"n",
				[1, 2, 3, 4],
			);
			await provider.insert(context, row({ group: 2, n: 3 }));
			await provider.update(context, {
				...(rows[3] as Row),
				deletedAt: "2024-01-01T00:00:00.000Z",
			});
			const query = queryOf({ gte: 2 });
			const found = ids([rows[1] as Row, rows[2] as Row]);
			expect(ids(await provider.findMany(context, query))).toEqual(found);
			expect(await provider.count(context, query)).toBe(2);
			expect((await provider.findOne(context, query))?.id).toBe(found[0]);
			expect(
				await provider.count(context, { ...query, withDeleted: true }),
			).toBe(3);
			const page = { ...query, limit: 1, offset: 1 };
			expect(ids(await provider.findMany(context, page))).toEqual([found[1]]);
			const descending = queryOf(
				{ gt: 1, lte: 3 },
				{
					orderBy: [
						{ key: "n", direction: "desc" },
						{ key: "id", direction: "desc" },
					],
					limit: 1,
				},
			);
			expect(ids(await provider.findMany(context, descending))).toEqual([
				found[1],
			]);
			// Beside an id, any key takes a range.
			const [one] = found;
			const byId = (n: Row) =>
				provider.count(context, { where: { id: one, n } });
			expect(await byId({ gt: 1 })).toBe(1);
			expect(await byId({ gt: 2 })).toBe(0);
		},
	);

	ranged("an end no column holds is before or after every number", async () => {
		const { values } = await over("byN", "n", [-1, undefined, 1]);
		for (const far of [2 ** 40, 2 ** 80]) {
			expect(await values({ lt: far })).toEqual([-1, 1]);
			expect(await values({ gte: far })).toEqual([]);
			expect(await values({ gt: -far })).toEqual([-1, 1]);
			expect(await values({ lte: -far })).toEqual([]);
			expect(await values({ gt: 0, lte: far })).toEqual([1]);
		}
	});

	ranged(
		"a cursor over a range gives each row once, either way",
		async (made) => {
			if (!kit.keyset(made)) return;
			const { provider, context, rows, queryOf } = await over("byN", "n", [
				2,
				1,
				3,
				2,
				5,
				2,
				4,
				undefined,
			]);
			const pick = (...at: number[]) => ids(at.map((n) => rows[n] as Row));
			for (const [direction, expected] of [
				["asc", pick(0, 3, 5, 2, 6)],
				["desc", pick(6, 2, 5, 3, 0)],
			] as const) {
				const orderBy = [
					{ key: "n", direction },
					{ key: "id", direction },
				];
				const seen: unknown[] = [];
				let after: unknown[] | undefined;
				for (let page = 0; page < 6; page++) {
					const found = await provider.findMany(
						context,
						queryOf(
							{ gt: 1, lt: 5 },
							{ orderBy, limit: 2, ...(after ? { after } : {}) },
						),
					);
					seen.push(...ids(found));
					const last = found.at(-1);
					if (last === undefined) break;
					after = [last.n, last.id];
				}
				expect(seen).toEqual(expected);
				// A position outside the range: all of it, or none, is after it.
				const from = async (position: unknown[]) =>
					ids(
						await provider.findMany(
							context,
							queryOf(
								{ gt: 1, lt: 5 },
								{ orderBy, limit: 10, after: position },
							),
						),
					);
				const [before, beyond] = [await from([0, "a"]), await from([9, "a"])];
				expect(direction === "asc" ? before : beyond).toEqual(expected);
				expect(direction === "asc" ? beyond : before).toEqual([]);
			}
		},
	);

	ranged(
		"an index of more keys that does not order the range gives way to one that does",
		async (provider) => {
			const context = {
				...orderedContextOf(),
				indexes: {
					byBoth: { where: ["group", "name"] },
					byN: { where: ["group"], orderBy: "n" },
				},
			} as RepositoryContext;
			const rows = [1, 2, 3].map((n) => row({ group: 1, name: "a", n }));
			for (const data of [...rows, row({ group: 1, name: "b", n: 3 })]) {
				await provider.insert(context, data);
			}
			const where = { group: 1, name: "a", n: { gte: 2 } };
			for (const index of ["byBoth", "byN"]) {
				const query = { where, index };
				expect(await provider.count(context, query)).toBe(2);
				expect((await provider.findOne(context, query))?.name).toBe("a");
				expect(ids(await provider.findMany(context, query)).sort()).toEqual(
					ids(rows.slice(1)).sort(),
				);
			}
		},
	);

	it("a range no index serves is refused, or gives its rows (#659)", async () => {
		const provider = await makeProvider();
		if (!RANGES.every((operator) => kit.serves(provider, operator))) return;
		const context = orderedContextOf();
		const [young, old] = [row({ age: 20 }), row({ age: 30 })];
		for (const data of [young, old]) await provider.insert(context, data);
		const query = { where: { age: { gt: 20 } } };
		const found = await provider.findMany(context, query).catch(() => []);
		const refused = await failure(provider.findMany(context, query));
		expect(
			refused === undefined
				? ids(found)
				: refused instanceof InvalidRepositoryQuery,
		).toEqual(refused === undefined ? [old.id] : true);
	});
}

/** The cases of `not` and `or` in a `where` (#661). */
export function choiceCases(kit: QueryCases): void {
	const { expect, it, makeProvider, row, failure } = kit;

	/** Rows of `group` 1, or as `overrides` say, and the names a `where` over their index gives. */
	const over = async (overrides: readonly Row[]) => {
		const provider = await makeProvider();
		const context = orderedContextOf();
		const rows = overrides.map((given, at) =>
			row({ group: 1, name: `r${at}`, n: at, ...given }),
		);
		for (const data of rows) await provider.insert(context, data);
		const queryOf = (where: Row, rest: ProviderQuery = {}): ProviderQuery => ({
			orderBy: [{ key: "n" }, { key: "id" }],
			index: "byN",
			...rest,
			where: { group: 1, ...where },
		});
		const names = async (where: Row, rest?: ProviderQuery) => {
			const query = queryOf(where, rest);
			const found = (await provider.findMany(context, query)).map(
				(data) => data.name,
			);
			const { where: conditions, index, withDeleted } = query;
			expect(
				await provider.count(context, {
					where: conditions,
					index,
					...(withDeleted === undefined ? {} : { withDeleted }),
				}),
			).toBe(found.length);
			return found;
		};
		return { provider, context, rows, queryOf, names };
	};

	const chosen = (
		name: string,
		operators: readonly string[],
		body: (provider: IRepositoryProvider) => Promise<void>,
	) =>
		it(`${name} (#661)`, async () => {
			const provider = await makeProvider();
			const served = operators.every((operator) =>
				kit.serves(provider, operator),
			);
			// Without its indexes, a store that needs one refuses these queries.
			if (served && provider.capabilities?.indexes !== false) {
				await body(provider);
			}
		});

	chosen(
		"not leaves out a value, or a list, and every missing value",
		["not"],
		async () => {
			const { names } = await over([
				{ age: 1 },
				{ age: 2 },
				{},
				{ age: 3 },
				{ group: 2, age: 3 },
			]);
			expect(await names({ age: { not: 1 } })).toEqual(["r1", "r3"]);
			expect(await names({ age: { not: 7 } })).toEqual(["r0", "r1", "r3"]);
			expect(await names({ age: { not: { in: [1, 3] } } })).toEqual(["r1"]);
			expect(await names({ age: { not: { in: [] } } })).toEqual([
				"r0",
				"r1",
				"r3",
			]);
			expect(await names({ name: { not: "r1" }, age: { in: [1, 2] } })).toEqual(
				["r0"],
			);
			// A value no column holds is not any of them.
			expect(await names({ age: { not: 2 ** 80 } })).toEqual([
				"r0",
				"r1",
				"r3",
			]);
			for (const missing of [undefined, null, { in: [1, undefined] }]) {
				expect(await names({ age: { not: missing } })).toEqual([]);
			}
		},
	);

	chosen(
		"or gives a row that meets a branch once, with the other conditions",
		["or", "not", ...RANGES],
		async () => {
			const { names } = await over([
				{ age: 1 },
				{ age: 2 },
				{},
				{ age: 3 },
				{ group: 2, age: 1 },
			]);
			expect(await names({ or: [{ age: 1 }, { name: "r3" }] })).toEqual([
				"r0",
				"r3",
			]);
			expect(
				await names({ or: [{ age: { gte: 2 } }, { name: { not: "r0" } }] }),
			).toEqual(["r1", "r2", "r3"]);
			expect(
				await names({ or: [{ age: { in: [1, 2] }, name: "r1" }, { n: 2 }] }),
			).toEqual(["r1", "r2"]);
			expect(
				await names({ n: { lt: 3 }, or: [{ age: 3 }, { age: 2 }] }),
			).toEqual(["r1"]);
			expect(await names({ or: [] })).toEqual([]);
			expect(await names({ or: [{ age: undefined }, { n: 0 }] })).toEqual([
				"r0",
			]);
			expect(await names({ or: [{ age: undefined }] })).toEqual([]);
		},
	);

	chosen(
		"no branch reaches a deleted row, nor one outside the other conditions",
		["or", "not"],
		async () => {
			const { names } = await over([
				{},
				{ deletedAt: "2024-01-01T00:00:00.000Z" },
				{ group: 2 },
			]);
			for (const or of [
				[{ group: 2 }, { n: { not: 99 } }],
				[{ name: "r1" }, { name: "r2" }, { name: "r0" }],
				[{ group: { not: 1 } }, { n: { in: [0, 1, 2] } }],
			]) {
				expect(await names({ or })).toEqual(["r0"]);
				expect(await names({ or }, { withDeleted: true })).toEqual([
					"r0",
					"r1",
				]);
			}
		},
	);

	chosen(
		"a cursor over an or gives each row once, either way",
		["or", ...RANGES],
		async (made) => {
			if (!kit.keyset(made)) return;
			const { provider, context, rows, queryOf } = await over(
				[2, 1, 2, 3, 1, 2, 5].map((n) => ({ n, age: n })),
			);
			const pick = (...at: number[]) => ids(at.map((n) => rows[n] as Row));
			for (const [direction, expected] of [
				["asc", pick(1, 4, 0, 2, 5, 3)],
				["desc", pick(3, 5, 2, 0, 4, 1)],
			] as const) {
				const orderBy = [
					{ key: "n", direction },
					{ key: "id", direction },
				];
				const or = [{ age: { lte: 2 } }, { age: { gt: 1, lt: 5 } }];
				const seen: unknown[] = [];
				let after: unknown[] | undefined;
				for (let page = 0; page < 8; page++) {
					const found = await provider.findMany(
						context,
						queryOf({ or }, { orderBy, limit: 2, ...(after && { after }) }),
					);
					seen.push(...ids(found));
					const last = found.at(-1);
					if (last === undefined) break;
					after = [last.n, last.id];
				}
				expect(seen).toEqual(expected);
			}
		},
	);

	it("an or no index serves is refused, or gives its rows (#661)", async () => {
		const provider = await makeProvider();
		if (!kit.serves(provider, "or")) return;
		const context = orderedContextOf();
		const rows = [1, 2, 3].map((age) => row({ age }));
		for (const data of rows) await provider.insert(context, data);
		const query = { where: { or: [{ age: 1 }, { age: 3 }] } };
		const found = await provider.findMany(context, query).catch(() => []);
		const refused = await failure(provider.findMany(context, query));
		expect(
			refused === undefined
				? ids(found).sort()
				: refused instanceof InvalidRepositoryQuery,
		).toEqual(refused === undefined ? [rows[0]?.id, rows[2]?.id].sort() : true);
	});
}
