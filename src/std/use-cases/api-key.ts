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
import { Forbidden, Unauthenticated } from "../../core/output/exceptions";
import type { Issue } from "../../core/parse/types/parse.interface";
import type { AnyRepositoryEntity } from "../../core/repository/types/repository.interface";
import { isTenantScope } from "../../core/team/limits";
import { registerFreeKeyMaker, teamOfKeys } from "../../core/team/registry";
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
	heldAgain,
	type Key,
	type KeysRepository,
	revoked,
} from "./revoke-keys";
import {
	checkOptions,
	entityUseCase,
	errorOf,
	fields,
	metaOf,
	type Options,
} from "./shared";
import { type Caller, enterTeamOf } from "./team";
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

/** What `apiKeyCreate` reads of its input besides the keys of the entity. */
interface KeyInput {
	readonly scopes: readonly string[];
	readonly expiresAt?: string;
}

/** What both use cases need of the entity. */
function checkEntity(target: UseCaseTargetInfo): void {
	const { scope } = target;
	if (scope && target.changeKeys.includes(scope.key)) {
		target.unavailable(
			`"${scope.key}" cannot be in the change list of its entity: an update would change what a key may do`,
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
	const given = scopes.find(isTenantScope);
	if (given !== undefined) {
		return target.unavailable(
			`the option scopes has "${given}", which only the row of a team gives: a key has it while its team does, and never of its own`,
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

/** What the option `team` adds: the caller read in the team, while its row is held. */
function enteredTeam(
	target: UseCaseTargetInfo,
	options: Options,
	name: string,
) {
	const ending = teamOfKeys(target.entity);
	if (options.team === undefined) {
		return ending === undefined
			? undefined
			: target.unavailable(
					`the team "${ending.name}" ends these keys with who made them, so it needs the option team: a key made while its maker is removed would stay`,
				);
	}
	return enterTeamOf(target, options, name, ending);
}

/** Makes an API key and answers it once. */
export const apiKeyCreate = useCasePluginOf<"apiKeyCreate", ApiKeyCreateMaker>(
	"apiKeyCreate",
	{
		description:
			"Makes an API key with scopes its caller holds, answered once. Experimental.",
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
				"team",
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
			const entered = enteredTeam(target, options, name as string);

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

			const make = async (
				input: KeyInput,
				caller: Caller | undefined,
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
				// In a team, what counts is the role as it is while the team is held.
				// A team declared after the use case may keep a scope for its row.
				const missing = asked.filter(
					(item) =>
						isTenantScope(item) ||
						(caller === undefined
							? !holdsScope(principal, item, tenant)
							: !caller.held.includes(item)),
				);
				if (missing.length > 0) {
					throw new Forbidden({
						source: name,
						details: { reason: "scope", scopes: missing },
					});
				}
				const expiresAt = endOf(input.expiresAt);
				return {
					...(await newApiKey(
						target.entity as unknown as AnyRepositoryEntity,
						prefix,
						scope && { key: scope.key, value: tenant?.value },
					)),
					scopes: asked,
					createdBy:
						caller === undefined ? principal.subject : String(caller.id),
					expiresAt,
					revokedAt: undefined,
				};
			};

			const compiled = createCompilation(
				target,
				options,
				"Create",
				(input) => [
					...(entered?.steps ?? []),
					{
						run: "makeKey",
						fn: readsCaller(
							entered === undefined
								? (given: KeyInput, run: CallerOptions) =>
										make(given, undefined, run)
								: make,
						),
						args: entered === undefined ? [input] : [input, "$caller"],
						as: "made",
					},
				],
				[Forbidden],
				undefined,
				["scopes", "prefix", "maxLife", "team"],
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
			if (entered === undefined) {
				registerFreeKeyMaker(target.entity, name as string);
				return compiled;
			}
			return {
				...compiled,
				context: fields(() => ({
					...compiled.context?.properties,
					...entered.context(),
				})),
				dependencies: { ...compiled.dependencies, ...entered.dependencies },
			};
		},
	},
);

/** Ends an API key. */
export const apiKeyRevoke = useCasePluginOf<"apiKeyRevoke", ApiKeyRevokeMaker>(
	"apiKeyRevoke",
	{
		description: "Revokes an API key. Experimental.",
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
				const ended = await revoked(
					found,
					repository,
					heldAgain(found.id, repository, () => repository.findById(found.id)),
				);
				if (!ended) throw new notFound({ source: name });
				return ended;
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
