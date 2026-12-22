import {
	apiKeyOf,
	isApiKeyPrefix,
	isApiKeySubject,
	keepTenantOfKeys,
	newApiKey,
} from "../../core/auth/api-key";
import { isScopeToken } from "../../core/auth/jwt";
import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import { currentTime } from "../../core/clock";
import { millisecondsOf } from "../../core/delivery/duration";
import { isVersionedEntityClass } from "../../core/entity/abstract-entity";
import { Exception } from "../../core/exception/exception";
import { Forbidden, Unauthenticated } from "../../core/output/exceptions";
import type { Issue } from "../../core/parse/types/parse.interface";
import { RepositoryConcurrencyConflict } from "../../core/repository/exceptions";
import { holdsScope } from "../../core/use-case/access";
import { type CallerOptions, readsCaller } from "../../core/use-case/caller";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { invalidUseCaseValue } from "../../core/use-case/use-case";
import { enumOf } from "../properties/enum";
import { StringProperty } from "../properties/primitives";
import { DateTime } from "../properties/time";
import { createCompilation } from "./crud";
import {
	checkOptions,
	entityUseCase,
	errorOf,
	metaOf,
	type Options,
} from "./shared";
import type { ApiKeyCreateMaker, ApiKeyRevokeMaker } from "./types";

/** The keys the plugin gives the entity, which only these use cases write. */
const KEYS = [
	"digest",
	"prefix",
	"scopes",
	"createdBy",
	"expiresAt",
	"revokedAt",
];
/** The longest `maxLife`, 100 years: a date past the year 9999 cannot be stored. */
const MAX_LIFE = 36_500 * 86_400_000;
/** How many times a key is revoked again when another write came first. */
const REVOKE_TRIES = 5;

/** What both use cases need of the entity. */
function checkEntity(target: UseCaseTargetInfo): void {
	const changed = target.changeKeys.find(
		(key) => KEYS.includes(key) || key === target.scope?.key,
	);
	if (changed !== undefined) {
		target.unavailable(
			`"${changed}" cannot be in the change list of its entity: an update would change what a key may do`,
		);
	}
	// A write of the whole entity, read before the key was revoked, would
	// give the key back.
	if (!isVersionedEntityClass(target.entity)) {
		target.unavailable(
			"its entity must be versioned (versioned: true), so that no other write undoes a revocation",
		);
	}
}

/** The options `scopes`, `prefix` and `maxLife`, checked. */
function settingsOf(target: UseCaseTargetInfo, options: Options) {
	const { scopes, prefix = "key", maxLife } = options;
	if (
		!Array.isArray(scopes) ||
		scopes.length === 0 ||
		!scopes.every(isScopeToken) ||
		new Set(scopes).size !== scopes.length
	) {
		return target.unavailable(
			"the option scopes must list the scopes a key may be asked for, each once",
		);
	}
	if (!isApiKeyPrefix(prefix)) {
		return target.unavailable(
			'the option prefix must be 1 to 32 letters, digits or "_", starting with a letter and not ending with "_"',
		);
	}
	const life = maxLife === undefined ? undefined : millisecondsOf(maxLife);
	if (
		maxLife !== undefined &&
		!(life !== undefined && life >= 1000 && life <= MAX_LIFE)
	) {
		return target.unavailable(
			"the option maxLife must be a duration from 1 second to 100 years, as { days: 90 }",
		);
	}
	return { scopes: scopes as readonly string[], prefix, life };
}

/** Makes an API key and answers it once. */
export const apiKeyCreate = useCasePluginOf<"apiKeyCreate", ApiKeyCreateMaker>(
	"apiKeyCreate",
	{
		description:
			"Makes an API key with scopes its caller holds, stores its digest and answers the key once. Experimental.",
		requires: { actions: ["create"], plugins: ["apiKey"] },
		compile: (target, options) => {
			checkOptions(target, options, [
				"as",
				"owner",
				"omit",
				"values",
				"relations",
				"scopes",
				"prefix",
				"maxLife",
			]);
			if (options.idempotent === true) {
				target.unavailable(
					"idempotent stores the answer, and this one holds the key: it cannot be idempotent",
				);
			}
			const { access } = options;
			if (!isPlain(access) || access.public === true) {
				target.unavailable(
					"it needs an access that asks for a caller ({ scopes: [...] }): a key gets only scopes its caller holds",
				);
			}
			checkEntity(target);
			if (options.as === "key") {
				target.unavailable(
					'as cannot be "key", which is the key itself in the response',
				);
			}
			const owner = isPlain(options.owner) ? options.owner.key : undefined;
			if (typeof owner === "string" && KEYS.includes(owner)) {
				target.unavailable(
					`owner.key "${owner}" is one the use case gives the key itself`,
				);
			}
			for (const option of ["omit", "values"]) {
				const given = options[option];
				const named = Array.isArray(given)
					? given
					: isPlain(given)
						? Object.keys(given)
						: [];
				const own = named.find((key) => KEYS.includes(key));
				if (own !== undefined) {
					target.unavailable(
						`${option} names "${own}", which the use case gives the key itself`,
					);
				}
			}
			const { scopes, prefix, life } = settingsOf(target, options);
			const { name } = metaOf(target, options, "Create");
			const { scope } = target;
			if (scope) keepTenantOfKeys(target.entity, scope.key);

			/** The end of a key that asks for `given`, or the issue of the input. */
			const endOf = (given: string | undefined): string | undefined => {
				const now = currentTime();
				const latest = life === undefined ? undefined : now + life;
				if (given === undefined) {
					return latest === undefined
						? undefined
						: new Date(latest).toISOString();
				}
				const end = new Date(given).getTime();
				const message = !(end > now)
					? "must be in the future"
					: latest !== undefined && end > latest
						? `must be ${new Date(latest).toISOString()} at the latest`
						: undefined;
				if (message !== undefined) {
					invalidUseCaseValue(
						[
							{
								code: "invalid_value",
								path: ["expiresAt"],
								message,
								source: name,
							} as Issue,
						],
						name,
						"input",
					);
				}
				return given;
			};

			const make = readsCaller(
				async (
					input: {
						readonly scopes: readonly string[];
						readonly expiresAt?: string;
					},
					{ context, principal }: CallerOptions,
				) => {
					// A job, or a call in process: nobody whose scopes a key could have.
					if (principal === undefined) {
						throw new Unauthenticated({ source: name });
					}
					// It would outlive the key that made it, revoked or expired.
					if (isApiKeySubject(principal.subject)) {
						throw new Forbidden({
							source: name,
							details: { reason: "apiKey" },
						});
					}
					const asked = [...new Set(input.scopes)];
					const tenant = scope && {
						value: (context as Readonly<Record<string, unknown>> | undefined)?.[
							scope.context
						],
					};
					const missing = asked.filter(
						(item) => !holdsScope(principal, item, tenant),
					);
					if (missing.length > 0) {
						throw new Forbidden({
							source: name,
							details: { reason: "scope", scopes: missing },
						});
					}
					const expiresAt = endOf(input.expiresAt);
					return {
						...(await newApiKey(target.entity, prefix, scope?.key)),
						scopes: asked,
						createdBy: principal.subject,
						expiresAt,
						revokedAt: undefined,
					};
				},
			);

			return createCompilation(
				target,
				options,
				"Create",
				(input) => [{ run: "makeKey", fn: make, args: [input], as: "made" }],
				[Forbidden],
				undefined,
				["scopes", "prefix", "maxLife"],
				{
					values: {
						digest: "$made.digest",
						prefix: "$made.prefix",
						scopes: "$made.scopes",
						createdBy: "$made.createdBy",
						expiresAt: "$made.expiresAt",
						revokedAt: "$made.revokedAt",
					},
					input: {
						scopes: listOf(enumOf([...scopes]), { minItems: 1 }),
						expiresAt: optionalOf(DateTime),
					},
					response: { key: StringProperty },
					returned: { key: "$key" },
					after: [
						{
							run: "writeKey",
							fn: apiKeyOf,
							args: ["$made.start", "$item.id"],
							as: "key",
						},
					],
				},
			);
		},
	},
);

/** An entity of `apiKey`, as the steps revoke it. */
interface Key {
	readonly id: unknown;
	readonly isRevoked: boolean;
	revoke(): unknown;
}

interface KeysRepository {
	findById(id: unknown): Promise<Key | undefined>;
	/** Writes only the version that was read, as the entity is versioned. */
	update(key: Key): Promise<Key>;
}

/** Ends an API key. */
export const apiKeyRevoke = useCasePluginOf<"apiKeyRevoke", ApiKeyRevokeMaker>(
	"apiKeyRevoke",
	{
		description:
			"Revokes an API key, which stops on the next request; a key revoked before keeps its date. Experimental.",
		requires: { actions: ["findById", "update"], plugins: ["apiKey"] },
		compile: (target, options) => {
			checkOptions(target, options, ["as", "owner"]);
			checkEntity(target);
			const { name } = metaOf(target, options, "Revoke");
			const notFound = errorOf(
				target,
				options,
				"notFound",
				UseCaseEntityNotFound,
			);
			const revoke = async (
				found: Key,
				{ dependencies }: Omit<CallerOptions, "principal">,
			): Promise<Key> => {
				const repository = dependencies.repository as KeysRepository;
				/** Another write came first: a revocation is of the key as it is now. */
				const settle = async (key: Key, tries: number): Promise<Key> => {
					if (key.isRevoked) return key;
					key.revoke();
					try {
						return await repository.update(key);
					} catch (error) {
						if (
							tries <= 1 ||
							!(error instanceof Exception) ||
							!error.is(RepositoryConcurrencyConflict)
						) {
							throw error;
						}
						const again = await repository.findById(found.id);
						if (!again) throw new notFound({ source: name });
						return settle(again, tries - 1);
					}
				};
				return settle(found, REVOKE_TRIES);
			};
			return entityUseCase(target, options, "Revoke", [], () => ({
				steps: [
					{ run: "revokeKey", fn: revoke, args: ["$item"], as: "revoked" },
				],
				result: "$revoked",
			}));
		},
	},
);
