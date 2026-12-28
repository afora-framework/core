/**
 * The use case that finds the entities of `retrievable` for a query: only what
 * the caller may read, searched with that as the filter and read again from
 * the repository.
 */
import {
	type AccessDeclaration,
	type AnyRepository,
	type AnyUseCaseClass,
	blueprintOf,
	Forbidden,
	listOf,
	optionalOf,
	type Principal,
	propertyOf,
	type RepositoryScope,
	serviceOf,
	Unauthenticated,
	type UseCaseCompilation,
	useCasePluginOf,
} from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { EmailNotVerified } from "@afora/core/experimental";
import { Type } from "typebox";
import { EmbedderMismatch } from "./exceptions";
import type { Embedder, Filter, VectorStore } from "./types";

/** The most rounds of a search whose rows were dropped on reading. */
const ROUNDS = 4;
/** The most hits a store gives. */
const MOST = 1000;

/** Who calls, as the service `retrieval` gives it. */
interface Caller {
	readonly principal: Principal | null | undefined;
}

/**
 * The service `retrieval` of an application that retrieves: who calls, taken
 * from the scope of the call and from nowhere else.
 *
 * ```ts
 * applicationOf({ services: { retrieval: retrievalSearch(), embedder, vectorStore } });
 * ```
 */
export const retrievalSearch = () =>
	serviceFactoryOf<Caller>({
		name: "retrievalSearch",
		create: (scope) => ({ principal: scope.principal }),
	});

const Callers = serviceOf<Caller>("retrieval");
const Embedders = serviceOf<Embedder>("embedder");
const VectorStores = serviceOf<VectorStore>("vectorStore");

/** A filter names no key the index keeps for itself. */
const Filters = propertyOf({
	name: "filters",
	schema: Type.Unsafe<Filter>(
		Type.Record(
			Type.String(),
			Type.Union([Type.String(), Type.Number(), Type.Boolean()]),
			{
				propertyNames: { not: { enum: ["entity", "row", "owner", "tenant"] } },
			},
		),
	),
});
const Query = propertyOf({
	name: "query",
	schema: Type.String({ minLength: 1, maxLength: 2000 }),
});
const Limit = propertyOf({
	name: "limit",
	schema: Type.Integer({ minimum: 1, maximum: 50 }),
});

/** The part of an access this checks. */
interface Restricted {
	readonly public?: boolean;
	readonly scopes?: readonly string[];
	readonly tenant?: { readonly context: string };
	readonly verified?: boolean;
}

/**
 * Refuses a caller `access` does not let in, as an output does: a use case run
 * as a dependency is not checked by one. Gives the subject of the caller.
 */
function allowed(
	access: Restricted,
	principal: Principal | null | undefined,
	tenant: unknown,
): string | undefined {
	const source = "retrieve";
	if (access.public === true) return principal?.subject;
	if (
		typeof principal?.subject !== "string" ||
		principal.subject === "" ||
		!Array.isArray(principal.scopes)
	) {
		throw new Unauthenticated({ source });
	}
	const inTenant =
		access.tenant && principal.tenants
			? Object.hasOwn(principal.tenants, String(tenant))
				? principal.tenants[String(tenant)]
				: undefined
			: undefined;
	const missing = (access.scopes ?? []).filter(
		(scope) =>
			!principal.scopes.includes(scope) &&
			!(Array.isArray(inTenant) && inTenant.includes(scope)),
	);
	if (missing.length > 0) {
		throw new Forbidden({
			source,
			details: { reason: "scope", scopes: missing },
		});
	}
	if (access.verified === true && principal.emailVerified !== true) {
		throw new EmailNotVerified({ source });
	}
	return principal.subject;
}

type Row = Readonly<Record<string, unknown>>;

/** What `retrieve` reads of a repository. */
interface Rows {
	findById(id: string): Promise<object | undefined | null>;
}

interface Run {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** Finds entities by what a text means. */
export const retrieve = useCasePluginOf("retrieve", {
	description:
		"Gives the entities of retrievable closest to a query that the caller may read, the best first: { items: [{ entity, score }] }. Experimental.",
	requires: { actions: ["findById"] },
	compile: (target, { access: given, owner, name, ...settings }) => {
		const access = given as (AccessDeclaration & Restricted) | undefined;
		// nothing is open by silence
		if (access === undefined) {
			target.unavailable(
				"retrieve needs access: who may search, as { scopes: [...] }, or { public: true } if anyone may",
			);
		}
		const declared = access as Restricted & Readonly<Record<string, unknown>>;
		// what an output fills or compares, and this use case has no input for
		if (declared.owner !== undefined || declared.context !== undefined) {
			target.unavailable(
				"the access of retrieve takes no owner and no context: an entity with ownable is searched for its owner by itself",
			);
		}
		if (owner !== undefined && owner !== false) {
			target.unavailable("the option owner of retrieve is false, or left out");
		}
		const ownable = target.fields.some(
			({ key, plugin }) => key === "ownerId" && plugin === "ownable",
		);
		const owned = ownable && owner !== false && declared.public !== true;
		const { scope } = target.repository as { readonly scope?: RepositoryScope };
		const entity = target.entityName;

		const find = async (
			query: string,
			limit: number | undefined,
			filters: Filter | undefined,
			tenant: unknown,
			run: Run,
		) => {
			const { principal } = run.dependencies.retrieval as Caller;
			const subject = allowed(declared, principal, tenant);
			// without a tenant the filter would leave the others in
			if (scope && (tenant === undefined || tenant === null || tenant === "")) {
				throw new Forbidden({
					source: "retrieve",
					details: { reason: "tenant" },
				});
			}
			const embedder = run.dependencies.embedder as Embedder;
			const store = run.dependencies.store as VectorStore;
			const identity = await store.identity();
			if (!identity) return [];
			if (
				identity.embedder !== embedder.name ||
				identity.dimensions !== embedder.dimensions
			) {
				throw new EmbedderMismatch({
					source: "retrieve",
					details: {
						index: identity,
						given: {
							embedder: embedder.name,
							dimensions: embedder.dimensions,
						},
					},
				});
			}
			const [vector] = await embedder.embed([query]);
			const wanted = limit ?? 8;
			const filter: Filter = {
				...filters,
				entity,
				...(owned ? { owner: subject as string } : {}),
				...(scope ? { tenant: tenant as string } : {}),
			};
			const rows = run.dependencies.repository as Rows;
			const read = new Map<string, object | undefined>();
			// a row the index is behind on: gone, or no longer what was asked
			const readable = (row: object) =>
				(!owned || String((row as Row).ownerId) === subject) &&
				Object.entries(filters ?? {}).every(
					([key, value]) => (row as Row)[key] === value,
				);
			let items: { entity: object; score: number }[] = [];
			let size = Math.min(wanted * 4, MOST);
			for (let round = 0; round < ROUNDS; round++) {
				const hits = await store.search(vector as number[], {
					limit: size,
					filter,
				});
				items = [];
				const seen = new Set<string>();
				for (const { metadata, score } of hits) {
					if (items.length === wanted) break;
					const id = String(metadata.row);
					if (seen.has(id)) continue;
					seen.add(id);
					if (!read.has(id)) {
						read.set(id, (await rows.findById(id)) ?? undefined);
					}
					const row = read.get(id);
					if (row && readable(row)) items.push({ entity: row, score });
				}
				if (items.length === wanted || hits.length < size || size === MOST) {
					break;
				}
				size = Math.min(size * 2, MOST);
			}
			return items;
		};

		const who =
			declared.public === true
				? "anyone, over the rows of every owner"
				: owned
					? "a caller the access lets in, over what the caller owns"
					: "a caller the access lets in, over the rows of every owner";
		return {
			...settings,
			name: (name as string | undefined) ?? `Retrieve${entity}`,
			description: `Gives the ${entity} closest to a query, the best first. For ${who}.`,
			access,
			blueprint: blueprintOf(() => ({
				query: Query,
				limit: optionalOf(Limit),
				filters: optionalOf(Filters),
			})),
			response: blueprintOf((ctx) => ({
				items: listOf(
					blueprintOf(() => ({ entity: target.entity, score: ctx.number })),
				),
			})),
			dependencies: {
				repository: target.repository,
				retrieval: Callers,
				embedder: Embedders,
				store: VectorStores,
			},
			steps: [
				{
					run: "findRows",
					fn: find,
					args: [
						"$input.query",
						"$input.limit",
						"$input.filters",
						scope ? `$context.${scope.context}` : null,
					],
					as: "items",
				},
				{ return: { items: "$items" } },
			],
		} as unknown as UseCaseCompilation;
	},
});

/** What {@link retrieverOf} takes. */
export interface RetrieverOptions {
	/** Who may search, checked also when it runs as a dependency. */
	readonly access: AccessDeclaration;
	/** `false` searches the rows of every owner of an entity with `ownable`. */
	readonly owner?: false;
	readonly name?: string;
}

/**
 * The use case `retrieve` of a repository, for the `dependencies` of another:
 * `await this.dependencies.articles({ query, limit, filters })`.
 */
export const retrieverOf = (
	repository: AnyRepository,
	options: RetrieverOptions,
): AnyUseCaseClass => retrieve.make(repository, options);
