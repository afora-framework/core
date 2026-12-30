import { InvalidRepositoryQuery } from "../core/repository/exceptions";
import type { ProviderQuery } from "../core/repository/types/query.interface";
import type { RepositoryContext } from "../core/repository/types/repository.interface";
import { blueprintOf } from "../std/blueprint";
import { entityOf } from "../std/entity";
import type { QueryCases } from "./query-contract";

type Row = Record<string, unknown>;

/** An entity whose `name` is searched, in the table of the other cases. */
function searchedContextOf(): RepositoryContext {
	class Account extends entityOf(
		blueprintOf((ctx) => ({
			email: ctx.string,
			name: ctx.string,
			group: ctx.optional.integer,
		})),
	) {}
	return {
		entity: Account,
		name: "Accounts",
		unique: ["id", "email"],
		indexes: { bySearch: { where: [], search: ["name"] } },
		env: {},
	} as unknown as RepositoryContext;
}

/** The cases of `search`, for a provider that advertises it (#662). */
export function searchCases(kit: QueryCases): void {
	const { expect, it, makeProvider, row, failure } = kit;

	it("search finds the rows that hold every word, best first, or refuses (#662)", async () => {
		const provider = await makeProvider();
		if (provider.capabilities?.search !== true) return;
		const context = searchedContextOf();
		const queryOf = (words: string[], query: object = {}): ProviderQuery => ({
			...query,
			index: "bySearch",
			search: { keys: ["name"], words },
		});
		// A table that keeps no words of the key refuses the search.
		const refused = await failure(provider.count(context, queryOf(["none"])));
		if (refused !== undefined) {
			// Thrown, not asserted: a case that only saw a refusal holds nothing.
			if (!(refused instanceof InvalidRepositoryQuery)) throw refused;
			return;
		}
		const rows = [
			row({ name: "Pão de forma, e muito mais do que isso", group: 1 }),
			row({ name: "PAO pão", group: 1 }),
			row({ name: "pao", group: 2 }),
			row({ name: "paos", group: 1 }),
		];
		for (const data of rows) await provider.insert(context, data);
		const names = async (words: string[], query: object = {}) =>
			(await provider.findMany(context, queryOf(words, query))).map(
				({ name }) => name,
			);
		const one = { where: { group: 1 } };
		expect(await names(["pao"], one)).toEqual([rows[1]?.name, rows[0]?.name]);
		expect(await names(["pao"], { ...one, limit: 1, offset: 1 })).toEqual([
			rows[0]?.name,
		]);
		expect(await provider.count(context, queryOf(["pao"], one))).toBe(2);
		expect(await names(["forma", "pao"])).toEqual([rows[0]?.name]);
		expect(await names(["forma", "none"])).toEqual([]);
		await provider.update(context, { ...rows[2], name: "bolo" } as Row);
		expect(await provider.count(context, queryOf(["pao"]))).toBe(2);
		await provider.remove(context, rows[1]?.id as string);
		expect(await names(["pao"])).toEqual([rows[0]?.name]);
	});
}
