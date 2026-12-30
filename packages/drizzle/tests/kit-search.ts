/**
 * The cases of `providerContract` that the tables written by hand of the other
 * runs only refuse, so that those runs assert nothing for them (#692):
 * `startsWith` and `contains` need the option `text`, which `encrypted` keys of
 * the same table cannot have, and `search` a table of `drizzleTableOf`.
 */
import { blueprintOf, entityOf } from "@afora/core";
import {
	type ContractRunner,
	type ProviderContractOptions,
	providerContract,
} from "@afora/core/testing";
import { createStatementsOf } from "../src/create-table";
import { drizzleTableOf } from "../src/index";

class Account extends entityOf(
	blueprintOf((ctx) => ({
		email: ctx.string,
		name: ctx.string,
		group: ctx.optional.integer,
	})),
	{ name: "Accounts" },
) {}

/** A table of accounts that `search` reads, and the statements that create it. */
export function searchedTable<D extends "sqlite" | "postgres">(
	dialect: D,
	name: string,
	sql: unknown,
) {
	const table = drizzleTableOf(Account, {
		dialect,
		name,
		indexes: { bySearch: { where: [], search: ["name"] } },
	} as never);
	return {
		table,
		// The kit inserts rows without the stamps of an entity.
		statements: createStatementsOf([table] as never, sql as never).map(
			(statement) => statement.replaceAll(" NOT NULL", ""),
		),
	};
}

/**
 * Runs the cases whose title `titles` matches: those that need a provider set
 * up in a way the rest of the kit cannot take.
 */
export function onlyCases(
	titles: RegExp,
	runner: ContractRunner,
	provider: Parameters<typeof providerContract>[1],
	options?: ProviderContractOptions,
): void {
	providerContract(
		{
			...runner,
			it: (title, body) => {
				if (titles.test(title)) runner.it(title, body);
			},
		},
		provider,
		options,
	);
}

/** The cases of `startsWith` and `contains`, which need the option `text`. */
export const TEXT_CASES = /^(startsWith|contains) /;
export const SEARCH_CASES = /^search finds/;
