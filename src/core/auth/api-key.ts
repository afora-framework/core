import { currentTime } from "../clock";
import { coerceTextValues } from "../output/coerce";
import { InvalidOutputStage, Unauthenticated } from "../output/exceptions";
import type { AuthRequest } from "../output/types/http.interface";
import type { ParseResult } from "../parse/types/parse.interface";
import { recordNameOf } from "../record/name";
import { hasPlugin } from "../record/plugin";
import { inspectRepository, runtimeOfRepository } from "../repository/state";
import type { AnyRepositoryEntity } from "../repository/types/repository.interface";
import { withApplicationRuntime } from "../runtime-scope";
import { isScalarKey } from "../use-case/route";
import type { Principal } from "../use-case/types/access.interface";
import { isScopeToken } from "./jwt";
import { digestOfSecret, newSecret, SECRET_LENGTH } from "./secret";
import type { ApiKeys, ApiKeysOptions } from "./types/api-key.interface";

/** What a prefix may be: a word, as `sk_live`, of 32 characters at most. */
const PREFIX = /^[A-Za-z](?:[A-Za-z0-9_]{0,30}[A-Za-z0-9])?$/;
/**
 * A key: its prefix, its secret and the id it is found by, as
 * `acme_live_<secret>_<id>`. A JSON Web Token has dots, so it is never one.
 */
const KEY =
	/^([A-Za-z][A-Za-z0-9_]{0,31}_[A-Za-z0-9_-]{43})_((?:[A-Za-z0-9-]|~[0-9A-F]{2})+)$/;
/** How many characters of the secret are stored in clear, to tell a key from another. */
const SHOWN = 6;
/** The longest id a key is read by, as the key writes it: a store has a limit for its own. */
const MAX_ID = 1024;
const SUBJECT = "apiKey:";

/** Whether `prefix` can start the keys. @internal */
export const isApiKeyPrefix = (prefix: unknown): prefix is string =>
	typeof prefix === "string" && PREFIX.test(prefix);

/** Whether `subject` is that of an API key, never a person's. @internal */
export const isApiKeySubject = (subject: string): boolean =>
	subject.startsWith(SUBJECT);

/** What a sink knows of the key that authenticated a request, besides its caller. */
interface ApiKeyOrigin {
	/** The entity class of the key. */
	readonly entity: object;
	/** The subject of who made the key. */
	readonly createdBy: string;
	/** The tenant the key belongs to, when its entity names one. */
	readonly tenant?: string | number;
}

const origins = new WeakMap<object, ApiKeyOrigin>();

/**
 * The key `principal` was read from; `undefined` for any other caller,
 * whatever its subject says. For what applies to people only, such as
 * `auth.check`, and for who made the key. @internal
 */
export const apiKeyOriginOf = (principal: object): ApiKeyOrigin | undefined =>
	origins.get(principal);

/**
 * What is stored of the start of a key of `entity`, all of it but the id. That
 * of a key which belongs to a tenant names `tenant`, the key that holds it: who
 * reads keys without knowing they have one computes another digest and refuses
 * them, in any process and whatever was declared first.
 */
const digestOf = (
	entity: object,
	start: string,
	tenant: string | undefined,
): Promise<string> =>
	digestOfSecret(
		`api-key:${recordNameOf(entity)}${tenant === undefined ? "" : `:${tenant}`}`,
		start,
	);

/** `id` in letters, digits and `-`: any other byte is `~` and its two hex digits. */
const idTextOf = (id: unknown): string =>
	[...new TextEncoder().encode(String(id))]
		.map((byte) => {
			const char = String.fromCharCode(byte);
			return /[A-Za-z0-9-]/.test(char)
				? char
				: `~${byte.toString(16).toUpperCase().padStart(2, "0")}`;
		})
		.join("");

/**
 * The start of a new key of `entity`, with what is stored of it: the key ends
 * with the id of its entity (see `apiKeyOf`). `tenant` is the scope key of the
 * repository that makes it, if any. @internal
 */
export async function newApiKey(
	entity: object,
	prefix: string,
	tenant?: string,
) {
	const start = `${prefix}_${newSecret()}`;
	return {
		start,
		digest: await digestOf(entity, start, tenant),
		prefix: start.slice(0, start.length - SECRET_LENGTH + SHOWN),
	};
}

/**
 * The key that begins with `start`, of the entity `id`. The id is what finds
 * it: a store reads it by its primary key, with no index and nothing stale,
 * whatever the tenant of the row. @internal
 */
export const apiKeyOf = (start: string, id: unknown): string =>
	`${start}_${idTextOf(id)}`;

/** By entity of keys, the key that holds their tenant, once a scoped repository makes them. */
const tenants = new WeakMap<object, string>();

/**
 * Says that the keys of `entity` belong to the tenant in `key`, so that a
 * reader without it is refused with the reason and not by each key (see
 * `digestOf`). @internal
 */
export function keepTenantOfKeys(entity: object, key: string): void {
	tenants.set(entity, key);
}

type Row = Readonly<Record<string, unknown>>;

interface KeyRepository {
	findById(id: unknown): Promise<Row | undefined>;
}

/**
 * Why `repository` cannot give the keys of an authenticator, if so. `others`
 * are the repositories of the application: one of the same entity with a
 * `scope` says that the keys belong to a tenant. @internal
 */
export function apiKeysIssue(
	{ repository, tenant }: ApiKeysOptions,
	others: readonly unknown[] = [],
): string | undefined {
	const info = inspectRepository(repository);
	if (
		info === undefined ||
		!hasPlugin(info.entity, "apiKey") ||
		!info.actions.includes("findById")
	) {
		return "must be a repository with findById, of an entity with the apiKey plugin (plugins: (ctx) => [ctx.apiKey])";
	}
	if (info.scope !== undefined) {
		return "has a scope, and a key is read before the call has a tenant: use a repository of the same entity without one, and name the key of the tenant in tenant";
	}
	const scoped = others
		.map(inspectRepository)
		.find((other) => other?.entity === info.entity && other.scope);
	const belongs = scoped?.scope?.key ?? tenants.get(info.entity);
	if (belongs !== undefined && tenant !== belongs) {
		return `holds keys that belong to a tenant: name its key (tenant: "${belongs}"), or a key would hold its scopes in every tenant`;
	}
	if (tenant !== undefined && !isScalarKey(info.entity.blueprint, tenant)) {
		return `has no key "${tenant}" with one value, which tenant names`;
	}
	return undefined;
}

const timeOf = (value: unknown): number => new Date(value as string).getTime();

/**
 * Reads the API keys `apiKeyCreate` makes, where a sink has no option
 * `auth.apiKey`:
 *
 * ```ts
 * const keys = apiKeysOf({ repository: app.repositories.Keys });
 * mcpTools({}, { authenticator: keys.authenticator({ otherwise: jwt.authenticator() }) });
 * ```
 *
 * A key is read on each call, so one that was revoked stops at once. Throws
 * `InvalidOutputStage` for a repository it cannot read keys from.
 */
export function apiKeysOf(options: ApiKeysOptions): ApiKeys {
	const { repository, tenant } = options;
	const issue = apiKeysIssue(options);
	if (issue !== undefined) {
		throw new InvalidOutputStage({
			source: "apiKeysOf",
			details: { reason: `The repository of apiKeysOf ${issue}.` },
		});
	}
	const { entity } = inspectRepository(repository) as {
		readonly entity: AnyRepositoryEntity;
	};
	const refused = () => new Unauthenticated({ source: "apiKey" });

	const kept = (
		principal: Principal,
		row: Row,
		held?: string | number,
	): Principal => {
		origins.set(principal, {
			entity,
			createdBy: String(row.createdBy),
			...(held === undefined ? {} : { tenant: held }),
		});
		return principal;
	};

	const idField = entity.blueprint.properties.id as unknown as {
		safeParse(value: unknown): ParseResult<unknown>;
	};
	/**
	 * The id a key ends with, as the entity has it: a number is text in a key.
	 * Anyone may send one, so what no id can be is refused before the store,
	 * which could fail on it.
	 */
	const idOf = (text: string): unknown => {
		if (text.length > MAX_ID) throw refused();
		let id: string;
		try {
			id = decodeURIComponent(text.replaceAll("~", "%"));
		} catch {
			throw refused();
		}
		const value = coerceTextValues(entity.blueprint, { id }).id;
		if (
			/\p{Cc}/u.test(id) ||
			(typeof value === "number" &&
				(String(value) !== id || Math.abs(value) > Number.MAX_SAFE_INTEGER)) ||
			idField.safeParse(value).issues
		) {
			throw refused();
		}
		return value;
	};

	const read = async (start: string, id: string): Promise<Principal> => {
		const digests = [await digestOf(entity, start, undefined)];
		if (tenant !== undefined) {
			digests.push(await digestOf(entity, start, tenant));
		}
		const row = await (repository as KeyRepository).findById(idOf(id));
		if (
			!row ||
			!digests.includes(row.digest as string) ||
			(row.revokedAt ?? undefined) !== undefined ||
			((row.expiresAt ?? undefined) !== undefined &&
				!(timeOf(row.expiresAt) > currentTime()))
		) {
			throw refused();
		}
		const scopes = (row.scopes as readonly unknown[]).filter(isScopeToken);
		const subject = `${SUBJECT}${row.id}`;
		if (tenant === undefined) return kept({ subject, scopes }, row);
		const held = row[tenant];
		if ((typeof held !== "string" || held === "") && typeof held !== "number") {
			throw refused();
		}
		return kept(
			{
				subject,
				scopes: [],
				tenants: Object.fromEntries([[String(held), scopes]]),
				claims: { [tenant]: held },
			},
			row,
			held,
		);
	};
	const verify = async (key: string): Promise<Principal> => {
		const [, start, id] = (typeof key === "string" && KEY.exec(key)) || [];
		if (start === undefined || id === undefined) throw refused();
		// The clock of the application says when a key expires.
		const runtime = runtimeOfRepository(repository);
		return runtime === undefined
			? read(start, id)
			: withApplicationRuntime(runtime, () => read(start, id));
	};

	return Object.freeze({
		verify,
		authenticator({ header = "authorization", otherwise } = {}) {
			const name = header.toLowerCase();
			return async (request: AuthRequest) => {
				const sent = request
					.header(name)
					?.replace(/^Bearer +/i, "")
					.trim();
				if (sent !== undefined && KEY.test(sent)) return verify(sent);
				if (otherwise === undefined) {
					if (sent) throw refused();
					return null;
				}
				const principal = await otherwise(request);
				// Only a key read here speaks for one.
				if (principal && isApiKeySubject(principal.subject)) throw refused();
				return principal;
			};
		},
	} satisfies ApiKeys);
}
