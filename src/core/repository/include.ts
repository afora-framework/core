import { isIdValue } from "../entity/id";
import type { IdValue } from "../entity/types/id.interface";
import { Exception } from "../exception/exception";
import { Kind } from "../symbols/kind";
import { type ExecutionScope, ScopeKey } from "../use-case/scope";
import { isComputedValue, isLiteralEscape } from "../use-case/steps/references";
import { type ReadAggregate, readAggregate } from "./aggregate";
import { takesOr } from "./conditions";
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
} from "./exceptions";
import { prepareQuery } from "./query";
import {
	assertUnbound,
	declarationOf,
	findState,
	type RepositoryState,
	stateOf,
} from "./state";
import type { ProviderQuery, RepositoryOrder } from "./types/query.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";

/** What a read uses of a repository. */
interface Reader {
	readonly provider: IRepositoryProvider;
	readonly context: RepositoryContext;
	hydrateMany(list: readonly RepositoryData[]): Promise<object[]>;
}

/** What `repositoryOf` lends to its includes: how its own reads prepare a query. */
export interface IncludeReads {
	/** A query checked and normalized as the reads of `child` do: its tenant, deleted and expired rows. */
	readonly queryOf: (child: Reader, query: unknown) => ProviderQuery;
	/** `query` after the scan policy, with the index that serves it. */
	readonly planned: (
		child: Reader,
		method: string,
		query: ProviderQuery,
	) => ProviderQuery;
	/** Whether no entity of `child` can match `where`. */
	readonly isImpossible: (
		child: Reader,
		where: ProviderQuery["where"],
	) => boolean;
	/** `repository` reading through the providers and the tenant of `scope`. */
	readonly viewOf: (
		repository: object,
		scope: ExecutionScope | undefined,
	) => Reader;
}

/** The key of the parent in what a read with `include` gives. */
export const INCLUDED_ENTITY = "entity";

const OPTIONS = ["where", "orderBy", "limit", "count", "by", "give"];

/** The repositories a use case gives `execute`, each with the view of the call it reads through. */
const views = new WeakMap<object, object>();

/**
 * Keeps `view`, a repository in the scope of a call, as what an include reads
 * when it is given `bound`, the object of methods a use case has of it.
 * `undefined` for one replaced by an object of methods.
 */
export function keepIncludeView(bound: object, view: object | undefined): void {
	if (view !== undefined) views.set(bound, view);
}

/** The view `keepIncludeView` keeps for `bound`. */
export const includeViewOf = (bound: object): object | undefined =>
	views.get(bound);

/** Whether `parent` is the repository `state`, or one of the same entity. */
const isParent = (parent: RepositoryState, state: RepositoryState): boolean =>
	parent === declarationOf(state) || parent.entity === state.entity;

function isPlain(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The key of the entities of `child` that holds the id of those of `parent`, or why there is none. */
function parentKeyOf(
	parent: RepositoryState,
	child: RepositoryState,
	by?: unknown,
): { readonly key: string } | { readonly reason: string } {
	const keys = Object.entries(child.parents)
		.filter(([, { state }]) => isParent(state, parent))
		.map(([key]) => key);
	const [key] = keys;
	if (key === undefined) {
		return {
			reason: `${child.name} does not name ${parent.name} in its parents.`,
		};
	}
	if (by === undefined) {
		return keys.length === 1
			? { key }
			: {
					reason: `${child.name} names ${parent.name} by ${keys.map((name) => `"${name}"`).join(" and ")}: say which with by.`,
				};
	}
	return typeof by === "string" && keys.includes(by)
		? { key: by }
		: {
				reason: `by must be one of ${keys.map((name) => `"${name}"`).join(", ")}.`,
			};
}

/** Whether `value` holds something only known when a step runs. */
function hasReference(value: unknown): boolean {
	if (typeof value === "string") return value.startsWith("$");
	if (Array.isArray(value)) return value.some(hasReference);
	return isPlain(value) && Object.values(value).some(hasReference);
}

/** Whether `value`, in a step, stands for one only known when it runs. */
const isUnresolved = (value: unknown): boolean =>
	(typeof value === "string" && value.startsWith("$")) ||
	isLiteralEscape(value) ||
	isComputedValue(value);

/**
 * Why `options` cannot be those of an include of `child` under `parent`, if
 * so. With `references`, those of a step: what a reference stands for is
 * checked when it runs.
 */
export function includeRefusal(
	parent: RepositoryState,
	child: RepositoryState,
	options: Readonly<Record<string, unknown>>,
	references = false,
): string | undefined {
	const extra = Object.keys(options).find((key) => !OPTIONS.includes(key));
	if (extra !== undefined) {
		return `"${extra}" is not one of ${OPTIONS.join(", ")}.`;
	}
	if (options.count !== undefined) {
		if (options.count !== true) return "count must be true.";
		if (options.orderBy !== undefined || options.limit !== undefined) {
			return "count takes neither orderBy nor limit.";
		}
	}
	const held = parentKeyOf(parent, child, options.by);
	if ("reason" in held) return held.reason;
	if (options.give !== undefined) {
		if (
			options.count !== undefined ||
			options.orderBy !== undefined ||
			options.limit !== undefined
		) {
			return "give takes neither count, orderBy nor limit.";
		}
		// Data in a step too: no name of it is a reference.
		try {
			readAggregate(child, { give: options.give });
		} catch (error) {
			if (!(error instanceof InvalidRepositoryQuery)) throw error;
			return (error.details as { readonly reason: string }).reason;
		}
	}
	const { where, orderBy, limit } = options;
	if (isPlain(where) && Object.hasOwn(where, held.key)) {
		return `where cannot hold "${held.key}", which is the parent.`;
	}
	if (
		isPlain(where) &&
		Array.isArray(where.or) &&
		takesOr(child.entity) &&
		where.or.some(
			(branch) => isPlain(branch) && Object.hasOwn(branch, held.key),
		)
	) {
		return `A branch of "or" cannot hold "${held.key}", which is the parent.`;
	}
	const known = (value: unknown) => !(references && hasReference(value));
	try {
		prepareQuery(
			child as Pick<RepositoryContext, "entity" | "name">,
			{
				...(references && typeof where === "string" ? {} : { where }),
				...(known(orderBy) ? { orderBy } : {}),
				...(known(limit) ? { limit } : {}),
			},
			undefined,
			undefined,
			references ? { unknown: isUnresolved } : {},
		);
	} catch (error) {
		if (error instanceof Exception) return error.message;
		throw error;
	}
	return undefined;
}

/**
 * Whether `repository` is known not to read an include: its provider exists
 * and lacks the capability it needs, `capabilities.groups`, or
 * `capabilities.aggregates` with `aggregates`. One made when an application starts is
 * not known yet, nor, unless `bound`, the default one, which an application
 * may replace.
 */
export function cannotInclude(
	{ provider, explicitProvider }: RepositoryState,
	bound = false,
	aggregates = false,
): boolean {
	if (!(explicitProvider || bound)) return false;
	if ((provider as { readonly [Kind]?: unknown })[Kind] === "provider-slot") {
		return false;
	}
	// One an application makes on start says nothing until then.
	if ("capabilities" in provider && provider.capabilities === undefined) {
		return false;
	}
	return !canRead(provider, aggregates);
}

/** Whether `provider` reads the children of many parents, or adds them up. */
const canRead = (
	provider: IRepositoryProvider,
	aggregates: boolean,
): boolean =>
	aggregates
		? provider.capabilities?.aggregates === true &&
			typeof provider.aggregate === "function"
		: provider.capabilities?.groups === true;

/** Why an include of `name` is refused for its provider. */
const lacksGroups = (name: string): string =>
	`The provider of ${name} cannot read the children of many parents in one query (capabilities.groups).`;

/** Why an include of `name` with `give` is refused for its provider. */
const lacksAggregates = (name: string): string =>
	`The provider of ${name} cannot add up its rows (capabilities.aggregates).`;

/** Why an include of `name` is refused for its provider: that of one with `give` when `aggregates`. */
export const lacksCapability = (name: string, aggregates: boolean): string =>
	aggregates ? lacksAggregates(name) : lacksGroups(name);

/** An include checked, ready to be read for any number of parents. */
interface Include {
	readonly name: string;
	readonly child: Reader;
	/** The key of the child that holds the id of the parent. */
	readonly key: string;
	readonly count: boolean;
	readonly where: Readonly<Record<string, unknown>> | undefined;
	readonly orderBy: readonly RepositoryOrder[] | undefined;
	readonly limit: number | undefined;
	/** The values to add up, by parent, in place of the children. */
	readonly give: ReadAggregate | undefined;
}

/** The include `name` of a read of `self`, checked before anything is read. */
function includeOf(
	self: Reader,
	name: string,
	given: unknown,
	reads: IncludeReads,
): Include {
	const state = stateOf(self);
	const fail = (reason: string): never => {
		throw new InvalidRepositoryQuery({
			source: state.name,
			details: { reason: `include "${name}": ${reason}` },
		});
	};
	if (name === INCLUDED_ENTITY) fail("the name is that of the entity read.");
	const { repository, ...options } = isPlain(given)
		? given
		: ({} as Readonly<Record<string, unknown>>);
	if (typeof repository !== "object" || repository === null) {
		return fail("expected { repository }, the repository of the children.");
	}
	let child = views.get(repository) as Reader | undefined;
	if (child === undefined) {
		const declared = findState(repository);
		if (declared === undefined) {
			return fail(
				"expected a repository made by repositoryOf. One replaced by an object of methods cannot be included: replace the read of the parent, which gives its includes too.",
			);
		}
		// That of the same application as the parent, in the same call.
		const bound = state.children?.find(
			(held) =>
				declarationOf(stateOf(held.repository)) === declarationOf(declared),
		)?.repository;
		child = reads.viewOf(
			bound ?? repository,
			(self as { readonly [ScopeKey]?: ExecutionScope })[ScopeKey],
		);
	}
	const childState = stateOf(child);
	assertUnbound(childState);
	const refused = includeRefusal(state, childState, options);
	if (refused !== undefined) fail(refused);
	const { by, count, where, orderBy, limit, give } = options;
	const aggregates = give !== undefined;
	if (!canRead(child.provider, aggregates)) {
		const reason = `include "${name}": ${lacksCapability(childState.name, aggregates)}`;
		throw new InvalidRepositoryDeclaration({
			source: state.name,
			details: { reason },
		});
	}
	const { key } = parentKeyOf(state, childState, by) as { key: string };
	return {
		name,
		child,
		key,
		count: count === true,
		where: where as Include["where"],
		orderBy: orderBy as Include["orderBy"],
		limit: limit as number | undefined,
		give: aggregates ? readAggregate(childState, { give }) : undefined,
	};
}

/** The children of `ids` an include asks for, or their number, by the id of the parent. */
async function readInclude(
	{ child, key, count, where, orderBy, limit, give }: Include,
	ids: readonly IdValue[],
	reads: IncludeReads,
): Promise<ReadonlyMap<unknown, unknown>> {
	const [first] = ids;
	// With a limit, the id breaks ties: which children it keeps is always the same.
	const ordered =
		limit === undefined || orderBy?.some((order) => order.key === "id")
			? orderBy
			: [...(orderBy ?? []), { key: "id" }];
	const queryOf = (parent: unknown) =>
		reads.queryOf(child, { where: { ...where, [key]: parent }, orderBy });
	// The parent is a condition of equality, for the indexes and the scan policy.
	const { index } = reads.planned(child, "include", queryOf(first));
	const { provider, context } = child;
	const found = new Map<unknown, unknown>();
	// The query of every parent: the tenant of the call may be any one of them.
	const all = queryOf(ids.length === 1 ? first : { in: ids });
	if (reads.isImpossible(child, all.where)) return found;
	const { orderBy: _orderBy, ...rest } = all;
	const query: ProviderQuery = {
		...rest,
		...(ids.length === 1 && index !== undefined ? { index } : {}),
	};
	if (give !== undefined) {
		const rows = await (
			provider.aggregate as NonNullable<IRepositoryProvider["aggregate"]>
		).call(provider, context, query, {
			by: [{ key }],
			give: give.asked.give,
			// One for each parent.
			limit: ids.length + 1,
		});
		// Each parent reads its own row, so that two currencies under two parents do not mix.
		for (const row of rows) found.set(row.by[0], give.rowsOf([row])[0]);
		return found;
	}
	if (count) {
		if (ids.length === 1) {
			return found.set(first, await provider.count(context, query));
		}
		const groups = await provider.findMany(context, {
			...query,
			group: { key, count: true },
		});
		for (const row of groups) found.set(row.group, row.count);
		return found;
	}
	const rows = await provider.findMany(context, {
		...query,
		...(ordered === undefined ? {} : { orderBy: ordered }),
		...(limit === undefined
			? {}
			: ids.length === 1
				? { limit }
				: { group: { key, limit } }),
	});
	for (const entity of await child.hydrateMany(rows)) {
		const parent = (entity as Readonly<Record<string, unknown>>)[key];
		const list = (found.get(parent) as object[] | undefined) ?? [];
		found.set(parent, list);
		list.push(entity);
	}
	return found;
}

/** What a parent with no child is given: of `give`, counts of 0 and no other value. */
const noneOf = ({ count, give }: Include): unknown =>
	give === undefined ? (count ? 0 : []) : give.rowsOf([])[0];

/** What `read` gave with the includes of each entity in it, one query for each include. */
async function withIncludes(
	found: unknown,
	includes: readonly Include[],
	reads: IncludeReads,
): Promise<unknown> {
	if (found === undefined) return undefined;
	const page = isPlain(found) && Array.isArray(found.items);
	const parents = (
		Array.isArray(found) ? found : page ? found.items : [found]
	) as readonly { readonly id: IdValue }[];
	const ids = [...new Set(parents.map(({ id }) => id).filter(isIdValue))];
	const loaded = new Map<Include, ReadonlyMap<unknown, unknown>>();
	if (ids.length > 0) {
		// In turn: a transaction has one connection.
		for (const include of includes) {
			loaded.set(include, await readInclude(include, ids, reads));
		}
	}
	const items = parents.map((entity) =>
		Object.fromEntries([
			[INCLUDED_ENTITY, entity],
			...includes.map((include) => [
				include.name,
				loaded.get(include)?.get(entity.id) ?? noneOf(include),
			]),
		]),
	);
	if (page) return { ...found, items };
	return Array.isArray(found) ? items : items[0];
}

/**
 * `read`, a method that gives entities of `self`, answering `include` of its
 * options: `{ entity, <include> }` in place of each entity. Without it, as it is.
 */
export function including<Self extends Reader>(
	read: (self: Self, ...args: never[]) => Promise<unknown>,
	reads: IncludeReads,
): (self: Self, ...args: never[]) => Promise<unknown> {
	const withInclude = async (
		self: Self,
		[value, options, ...others]: readonly unknown[],
	) => {
		const { include, ...rest } = options as Record<string, unknown>;
		if (!isPlain(include)) {
			throw new InvalidRepositoryQuery({
				source: self.context.name,
				details: { reason: "Expected include to be an object of includes." },
			});
		}
		const includes = Object.entries(include).map(([name, given]) =>
			includeOf(self, name, given, reads),
		);
		const own = Object.keys(rest).length === 0 ? undefined : rest;
		const found = await read(self, ...([value, own, ...others] as never[]));
		return withIncludes(found, includes, reads);
	};
	// A read without one is the promise of `read` itself, not one more around it.
	return (self, ...args) => {
		const options: unknown = args[1];
		return isPlain(options) && options.include !== undefined
			? withInclude(self, args)
			: read(self, ...args);
	};
}
