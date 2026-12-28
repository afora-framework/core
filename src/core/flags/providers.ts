import { currentTime } from "../clock";
import { millisecondsOf } from "../delivery/duration";
import type { EntityDuration } from "../entity/types/entity.interface";
import { frozenJson } from "../json";
import { inspectRepository } from "../repository/state";
import { InvalidFlagDeclaration, InvalidFlagRules } from "./exceptions";
import { FlagRepositoryKey } from "./key";
import { ruleSetOf } from "./rules";
import type {
	AnyFlag,
	FlagRuleSet,
	FlagRulesRepository,
	FlagStore,
} from "./types/flags.interface";

type Tenant = string | number | undefined;

/** The key the rules of `name` are kept under. A name has no `@`. */
const keyOf = (name: string, tenant: Tenant) =>
	tenant === undefined ? name : `${name}@${tenant}`;

/** The JSON of `rules` to keep, refused when it does not pass `flag`. */
function checked(flag: AnyFlag, rules: unknown): FlagRuleSet {
	const refuse = (issues: readonly never[] = []): never => {
		throw new InvalidFlagRules({
			source: flag.name,
			details: { flag: flag.name, issues },
		});
	};
	const text = JSON.stringify(rules);
	const stored =
		text === undefined
			? refuse()
			: (frozenJson(JSON.parse(text), "Flag rules", () => refuse()) as unknown);
	const { issues } = ruleSetOf(flag).safeParse(stored);
	if (issues) refuse(issues as never);
	return stored as FlagRuleSet;
}

/**
 * The rules of the flags kept in memory: for tests, and for a single process
 * whose rules it sets itself.
 *
 * @experimental
 */
export function inMemoryFlags(): FlagStore {
	const kept = new Map<string, FlagRuleSet>();
	return Object.freeze<FlagStore>({
		async rulesOf(name, { tenant }) {
			return kept.get(keyOf(name, tenant)) ?? kept.get(name);
		},
		async save(flag, rules, { tenant } = {}) {
			kept.set(keyOf(flag.name, tenant), checked(flag, rules));
		},
	});
}

/** A row of the rules, as the repository gives it. */
interface Row {
	readonly rules: unknown;
	readonly change: { rules(value: unknown): unknown };
}

/** The methods of the repository the provider calls, as it calls them. */
interface Rows {
	readonly entity: new (input: { key: string; rules: unknown }) => unknown;
	findMany(query: {
		readonly where: { readonly key: string };
		readonly limit: number;
	}): Promise<readonly Row[]>;
	create(entity: unknown): Promise<unknown>;
	update(entity: unknown): Promise<unknown>;
}

/** Past this many tenants and flags, what was read is forgotten and read again. */
const CACHED = 10_000;

/**
 * The rules of the flags kept in a repository of yours, whose entity has a
 * unique text `key` and a JSON `rules`. What is read is kept for `cacheFor`
 * (30 seconds by default), so a change made by another instance takes that
 * long to hold here. An application that registers the repository reads it
 * bound to its own provider, through a provider of its own: save its rules
 * with `repositoryFlags(app.repositories.<Name>)`.
 *
 * @throws {@link InvalidFlagDeclaration} when the repository has no `findMany`, `create` or `update`, or `cacheFor` is not a duration.
 *
 * @experimental
 */
export function repositoryFlags(
	repository: FlagRulesRepository,
	{ cacheFor = { seconds: 30 } }: { readonly cacheFor?: EntityDuration } = {},
): FlagStore {
	const fail = (reason: string): never => {
		throw new InvalidFlagDeclaration({
			source: "repositoryFlags",
			details: { reason },
		});
	};
	const actions = inspectRepository(repository)?.actions;
	if (!["findMany", "create", "update"].every((a) => actions?.includes(a))) {
		fail("Expected a repository with findMany, create and update.");
	}
	const keptFor = millisecondsOf(cacheFor) ?? fail("Expected cacheFor.");
	const rows = repository as unknown as Rows;
	const read = new Map<
		string,
		{ readonly until: number; readonly row: Promise<Row | undefined> }
	>();
	const rowOf = async (key: string): Promise<Row | undefined> =>
		(await rows.findMany({ where: { key }, limit: 1 }))[0];
	const cachedRow = (key: string): Promise<Row | undefined> => {
		const held = read.get(key);
		if (held !== undefined && currentTime() < held.until) return held.row;
		if (read.size >= CACHED) read.clear();
		const next = { until: currentTime() + keptFor, row: rowOf(key) };
		read.set(key, next);
		// A read that fails is not kept.
		next.row.catch(() => read.delete(key));
		return next.row;
	};
	const over = (bound: object): FlagStore =>
		repositoryFlags(bound as FlagRulesRepository, { cacheFor });
	const provider: FlagStore = Object.freeze({
		[FlagRepositoryKey]: { repository, over },
		async rulesOf(name: string, { tenant }: { readonly tenant?: Tenant }) {
			const own =
				tenant === undefined ? undefined : await cachedRow(keyOf(name, tenant));
			const row = own ?? (await cachedRow(name));
			return row?.rules as FlagRuleSet | undefined;
		},
		async save(
			flag: AnyFlag,
			rules: unknown,
			{ tenant }: { readonly tenant?: Tenant } = {},
		) {
			const key = keyOf(flag.name, tenant);
			const kept = checked(flag, rules);
			const row = await rowOf(key);
			if (row === undefined) {
				await rows.create(new rows.entity({ key, rules: kept }));
			} else {
				row.change.rules(kept);
				await rows.update(row);
			}
			read.delete(key);
		},
	} satisfies FlagStore & Record<symbol, unknown>);
	return provider;
}
