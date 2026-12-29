import {
	isScopeToken,
	issuedAtOf,
	jwtOf,
	jwtOptionsIssue,
	REGISTERED,
	VERSION_CLAIM,
} from "../../core/auth/jwt";
import { fieldOf } from "../../core/blueprint/callable";
import { optionalOf } from "../../core/blueprint/optional";
import type { AnyBlueprint } from "../../core/blueprint/types/blueprint.interface";
import { isUndated } from "../../core/entity/abstract-entity";
import { Exception } from "../../core/exception/exception";
import type { JsonValue } from "../../core/json";
import { coerceTextValues } from "../../core/output/coerce";
import { Unauthenticated } from "../../core/output/exceptions";
import { outputValueOf } from "../../core/output/problem";
import { isProperty } from "../../core/property/is-property";
import { ownInputOf, withSecretKeys } from "../../core/record/mask";
import { recordedClassOf } from "../../core/record/name";
import { RepositoryConcurrencyConflict } from "../../core/repository/exceptions";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import { rawTypeOf } from "../../core/schema/schema";
import {
	EmailNotVerified,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	UseCaseInvalidCredentials,
} from "../../core/use-case/exceptions";
import {
	keepWrites,
	onceMade,
	useCasePluginOf,
} from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import type {
	UseCaseCompilation,
	UseCaseFieldPlan,
	UseCaseStoredKeys,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import type { AnyExceptionClass } from "../../core/use-case/use-case";
import { StringProperty } from "../properties/primitives";
import { currentHasher, type PasswordHasher, uuidv7 } from "../runtime";
import { attemptsContextOf, attemptsOf, passwordAttemptsOf } from "./attempts";
import { createCompilation } from "./crud";
import { derivedNote } from "./derived";
import {
	CHANGE_ACTIONS,
	challengeFor,
	factorsOf,
	guardDoor,
} from "./factor-store";
import {
	closedByReset,
	endedIdentitiesOf,
	endIdentitySteps,
} from "./identity-store";
import { deviceOf, type SessionDevice } from "./session-device";
import {
	endedSessionsOf,
	endSession,
	endSessionsOfAccount,
	isNotFound,
	isSessionOf,
	SESSION_CLAIM,
	type SessionsRepository,
	sessionsOf,
} from "./session-store";
import {
	asOf,
	checkOptions,
	contextOf,
	distinct,
	errorOf,
	fields,
	HOOKS,
	hooksOf,
	idOf,
	joinDependencies,
	loadSteps,
	metaOf,
	type Options,
	ownerOf,
	type Step,
	VERSION_KEY,
} from "./shared";
import type {
	ChangePasswordMaker,
	LoginMaker,
	LogoutMaker,
	RefreshMaker,
	RegisterMaker,
	StdTokenOptions,
} from "./types";
import { checkVerifiable, verifyStepsOf } from "./verify-email";

export const TOKEN_KEYS = [
	"refresh",
	"scopes",
	"scopesFrom",
	"claims",
	"versionFrom",
	"rotate",
];
const isTexts = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * By entity, the keys its tokens are made from (`token.scopesFrom` and the
 * keys of `token.claims`, by login and refresh) and the keys register takes
 * from its input, each with the use case that declared it first.
 */
const tokenKeys = new WeakMap<object, Map<string, string>>();
const inputKeys = new WeakMap<object, Map<string, string>>();
/**
 * By entity, the key of its token version (`token.versionFrom`), and the
 * keys the registers that take token keys (`takesTokenKeys`) read from their
 * input: a caller of register never chooses the version a session starts at.
 */
const versionKeys = new WeakMap<object, Map<string, string>>();
const versionInput = new WeakMap<object, Map<string, string>>();

/** Records `keys` in `own` for `by`, and the first of `keys` that `other` holds, with its owner. */
function crossed(
	target: UseCaseTargetInfo,
	own: WeakMap<object, Map<string, string>>,
	other: WeakMap<object, Map<string, string>>,
	keys: readonly string[],
	by: string,
): { key: string; by: string } | undefined {
	const entity = recordedClassOf(target.entity);
	const known = other.get(entity);
	const key = keys.find((item) => known?.has(item));
	let recorded = own.get(entity);
	if (!recorded) {
		recorded = new Map();
		own.set(entity, recorded);
	}
	for (const item of keys) if (!recorded.has(item)) recorded.set(item, by);
	return key === undefined ? undefined : { key, by: known?.get(key) ?? "" };
}

/** Throws `UseCaseUnavailable` when a register that takes token keys takes the token version key, whichever is declared first. */
function noVersionInInput(
	target: UseCaseTargetInfo,
	side: "version" | "input",
	keys: readonly string[],
	by: string,
): void {
	const [own, other] =
		side === "version"
			? [versionKeys, versionInput]
			: [versionInput, versionKeys];
	const clash = crossed(target, own, other, keys, by);
	if (clash) {
		const [register, token] =
			side === "version" ? [clash.by, by] : [by, clash.by];
		target.unavailable(
			`the refresh tokens of ${token} carry the token version "${clash.key}" (token.versionFrom), so ${register} cannot take it from its input (takesTokenKeys does not lift this): a new entity starts at its default version, set it with values${derivedNote(target, clash.key)}`,
		);
	}
}

/**
 * Records `keys` of the entity of `target` as made into tokens by `by`, or
 * taken from the input of register `by`; throws `UseCaseUnavailable` when
 * one of them is already the other, whichever was declared first: a caller
 * of register would choose what the tokens say.
 */
function noTokenKeyInInput(
	target: UseCaseTargetInfo,
	side: "token" | "input",
	keys: readonly string[],
	by: string,
): void {
	const [own, other] =
		side === "token" ? [tokenKeys, inputKeys] : [inputKeys, tokenKeys];
	const entity = recordedClassOf(target.entity);
	const known = other.get(entity);
	const clash = keys.find((key) => known?.has(key));
	if (clash !== undefined) {
		const [register, token] =
			side === "token" ? [known?.get(clash), by] : [by, known?.get(clash)];
		target.unavailable(
			`the token of ${token} is made from "${clash}" (token.scopesFrom or token.claims), so ${register} cannot take it from its input: ${target.field(clash).optional ? "omit it or set it in values" : "set it in values"}${derivedNote(target, clash)}`,
		);
	}
	let recorded = own.get(entity);
	if (!recorded) {
		recorded = new Map();
		own.set(entity, recorded);
	}
	for (const key of keys) if (!recorded.has(key)) recorded.set(key, by);
}

/** Throws `UseCaseUnavailable` when a token is made from one of `keys`, which who calls `by` chooses, or its version is. */
export function notInTokens(
	target: UseCaseTargetInfo,
	keys: readonly string[],
	by: string,
): void {
	noVersionInInput(target, "input", keys, by);
	noTokenKeyInInput(target, "input", keys, by);
}

/** The token version of an entity, as `token.versionFrom` and `token.rotate` give it. */
interface TokenVersion {
	/** The key of the entity that holds the version. */
	readonly key: string;
	/** Whether `refresh` adds 1 to it, so that a refresh token is used once. */
	readonly rotate: boolean;
}

/** Whether the field of `plan` is a property whose values are integers. */
function isIntegerPlan(plan: UseCaseFieldPlan): boolean {
	if (plan.kind !== "property") return false;
	const property = fieldOf(plan.field);
	if (!isProperty(property)) return false;
	const { type } = rawTypeOf(property.type.schema) as { type?: unknown };
	return type === "integer";
}

/**
 * `token.versionFrom` and `token.rotate`, checked: the key is a required
 * integer key of the entity in its `change` list, which `increment` takes;
 * `rotate` needs it. `undefined` without `versionFrom`.
 */
function versionOf(
	target: UseCaseTargetInfo,
	given: { readonly versionFrom?: unknown; readonly rotate?: unknown },
	by: string,
): TokenVersion | undefined {
	const { versionFrom, rotate } = given;
	if (rotate !== undefined && typeof rotate !== "boolean") {
		return target.unavailable("the option token.rotate must be a boolean");
	}
	if (versionFrom === undefined) {
		if (rotate === undefined) return undefined;
		return target.unavailable(
			"the option token.rotate needs token.versionFrom: a refresh token is used once through the version it carries",
		);
	}
	if (typeof versionFrom !== "string") {
		return target.unavailable(
			"the option token.versionFrom must name a key of the entity",
		);
	}
	const plan = target.field(versionFrom);
	if (plan.identity || plan.optional || !isIntegerPlan(plan)) {
		return target.unavailable(
			`token.versionFrom "${versionFrom}" must name a required integer key of the entity`,
		);
	}
	if (!target.changeKeys.includes(versionFrom)) {
		return target.unavailable(
			`token.versionFrom "${versionFrom}" must be in the change list of the entity, so that increment can add to it`,
		);
	}
	// A change key that is not sensitive is an input of update: the caller
	// could set the version back and refresh with a token logout ended.
	if (!plan.sensitive) {
		return target.unavailable(
			`token.versionFrom "${versionFrom}" must be a sensitive key of the entity (sensitive: ["${versionFrom}"]), so that update never takes it as input and responses mask it`,
		);
	}
	noVersionInInput(target, "version", [versionFrom], by);
	return { key: versionFrom, rotate: rotate === true };
}

/**
 * By entity, the token version key of each use case that gives refresh tokens
 * (`undefined` when they carry none), and of each password reset, which ends
 * the tokens issued before through that key: one that does not carry it would
 * outlive the reset.
 */
const issuedVersions = new WeakMap<object, VersionOf[]>();
const resetVersions = new WeakMap<object, VersionOf[]>();
/** The name of a use case, which others may have too, and its token version. */
type VersionOf = readonly [by: string, key: string | undefined];

/**
 * Records `key`, the token version of `by`, once it is made, and throws `UseCaseUnavailable`
 * when a refresh token of the entity does not carry the one a password reset
 * adds 1 to, whichever is declared first.
 */
export function endedByReset(
	target: UseCaseTargetInfo,
	side: "issues" | "resets",
	key: string | undefined,
	by: string,
): void {
	const [own, other] =
		side === "issues"
			? [issuedVersions, resetVersions]
			: [resetVersions, issuedVersions];
	const entity = recordedClassOf(target.entity);
	const clash = other.get(entity)?.find(([, held]) => held !== key);
	if (clash) {
		const [issuer, reset, version] =
			side === "issues" ? [by, clash[0], clash[1]] : [clash[0], by, key];
		target.unavailable(
			`${reset} ends the sessions of an account through its token version "${version}", which the refresh tokens of ${issuer} do not carry: give both the same token.versionFrom`,
		);
	}
	onceMade(target, () => {
		const known = own.get(entity) ?? [];
		if (known.some(([name, held]) => name === by && held === key)) return;
		own.set(entity, [...known, [by, key]]);
	});
}

/** What a `run` step gives its function after the args: the bound dependencies of the call. */
export interface RunOptions {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** The `increment` of the repository bound to the call. */
function incrementOf({ dependencies }: RunOptions) {
	const repository = dependencies.repository as {
		increment(
			id: unknown,
			deltas: Readonly<Record<string, number>>,
		): Promise<Record<string, unknown>>;
	};
	return (id: unknown, key: string) => repository.increment(id, { [key]: 1 });
}

/**
 * `account`, unless it is absent or softly deleted: an entity with a
 * `deletedAt` signs in to nothing, also when its repository does not declare
 * `deletion: "soft"` and still finds it.
 */
export const liveOf = <Account extends object>(
	account: Account | null | undefined,
): Account | undefined =>
	(account as { readonly isDeleted?: unknown } | null | undefined)
		?.isDeleted === true
		? undefined
		: (account ?? undefined);

/**
 * The function of a `run` step that adds 1 to the token version of the
 * entity of an id, atomically, ending every refresh token issued before;
 * gives the entity stored.
 */
const endSessionsOf =
	(version: TokenVersion) => (id: unknown, options: RunOptions) =>
		incrementOf(options)(id, version.key);

/**
 * The function of a `run` step that gives the token version stored now for
 * an entity read before, or the one it holds when it is no longer stored.
 */
const storedVersionOf =
	(version: TokenVersion) =>
	async (
		item: Readonly<Record<string, unknown>>,
		{ dependencies }: RunOptions,
	) => {
		const repository = dependencies.repository as {
			findById(id: unknown): Promise<Record<string, unknown> | undefined>;
		};
		const stored = await repository.findById(item.id);
		return (stored ?? item)[version.key];
	};

/** The other claims of a refresh token issued with `sessions`: the generation it was issued at, and an id of its own. */
const GENERATION_CLAIM = "gen";
const TOKEN_ID_CLAIM = "jti";
/** The claim of a refresh token that says when its account was created, in ms: an id alone does not tell it from a later account. */
const SINCE_CLAIM = "since";
/** When the store says `account` was created, in ms; `undefined` when it does not. */
const createdOf = (
	account: Readonly<Record<string, unknown>>,
): number | undefined =>
	isUndated(account)
		? undefined
		: new Date(account.createdAt as string).getTime();
/** What a verified refresh token says: its subject and its claims. */
interface RefreshCaller {
	readonly subject: unknown;
	/** Whether the sign-in of the token used a second factor. */
	readonly secondFactor?: boolean;
	readonly claims?: Readonly<Record<string, unknown>>;
}
/** The same, with when it was issued, in seconds. */
interface IssuedCaller extends RefreshCaller {
	readonly issuedAt: number;
}

/**
 * By sessions repository, how the refresh tokens of each login and refresh
 * that store their sessions in it are verified, with the entity they are
 * for: `logout`, which takes no token options, verifies with them the
 * refresh token it is given.
 */
const sessionVerifiers = new WeakMap<
	object,
	{
		readonly entity: object;
		readonly verify: (token: string) => Promise<RefreshCaller>;
	}[]
>();

/** The session and generation a refresh token carries, `undefined` for one issued without `sessions`. */
function sessionClaimsOf(
	caller: RefreshCaller,
): { readonly sid: string | number; readonly gen: number } | undefined {
	const sid = caller.claims?.[SESSION_CLAIM];
	const gen = caller.claims?.[GENERATION_CLAIM];
	const isId =
		(typeof sid === "string" && sid !== "") ||
		(typeof sid === "number" && Number.isInteger(sid));
	return isId && Number.isInteger(gen) && (gen as number) >= 0
		? { sid: sid as string | number, gen: gen as number }
		: undefined;
}

/**
 * The function of a `run` step of `login` that opens a session for the
 * entity that logged in, at generation 0, with what `device` keeps of the
 * call; gives the session stored.
 */
const openSessionWith =
	(device: SessionDevice) =>
	(
		item: Readonly<Record<string, unknown>>,
		{ dependencies, context }: RunOptions & { readonly context: unknown },
	) =>
		// Its values, not a Session: a scoped repository fills its tenant.
		(dependencies.sessions as SessionsRepository).create({
			...device.keep(context),
			subject: item.id,
			generation: 0,
		});

/** Ends every stored session of the account `id`. */
export const endAccountSessions = (
	id: unknown,
	{ dependencies }: RunOptions,
): Promise<number> =>
	endSessionsOfAccount(dependencies.sessions as SessionsRepository, id);

/** The step, named `run`, that ends every stored session of the account whose id is `id`. */
export const endStoredSteps = (id: string, run: string): Step[] => [
	{ run, fn: endAccountSessions, args: [id] },
];

/**
 * The function of a `run` step of `refresh` that uses the session of a
 * refresh token once: the session must be stored for the subject of the
 * token, at the generation the token carries. Then 1 is added to it with
 * `increment`, which the provider does atomically (one conditional write),
 * and the token is accepted only if the generation stored after is the one
 * it carries plus 1. A token of an older generation, or one that lost a race
 * to another refresh of the same token, is a reuse: the session is deleted,
 * so every refresh token of it, the newest too, is refused. Gives the
 * session stored after, or `undefined` for a refusal.
 */
const useSession = async (
	caller: RefreshCaller,
	{ dependencies }: RunOptions,
): Promise<Record<string, unknown> | undefined> => {
	const claims = sessionClaimsOf(caller);
	if (!claims) return undefined;
	const repository = dependencies.sessions as SessionsRepository;
	const session = await repository.findById(claims.sid);
	if (!isSessionOf(session, caller.subject)) return undefined;
	if (session.generation !== claims.gen) {
		return endSession(repository, claims.sid);
	}
	let stored: Record<string, unknown>;
	try {
		stored = await repository.increment(claims.sid, { generation: 1 });
	} catch (error) {
		// Ended since it was read, by a reuse or a logout.
		if (isNotFound(error)) return undefined;
		throw error;
	}
	if (stored.generation !== claims.gen + 1) {
		return endSession(repository, claims.sid);
	}
	return stored;
};

/**
 * The function of a `run` step of `refresh` that ends the session of a
 * refresh token used again for an account that was deleted: `found`, which
 * is not `live`. The refusal is that of any deleted account.
 */
const endReusedSession = async (
	found: unknown,
	live: unknown,
	caller: RefreshCaller,
	{ dependencies }: RunOptions,
): Promise<void> => {
	if (!found || live) return;
	const claims = sessionClaimsOf(caller);
	if (!claims) return;
	const repository = dependencies.sessions as SessionsRepository;
	const session = await repository.findById(claims.sid);
	if (
		isSessionOf(session, caller.subject) &&
		session.generation !== claims.gen
	) {
		await endSession(repository, claims.sid);
	}
};

/**
 * The function of a `run` step of `logout` that ends the session of a
 * refresh token: verified as the logins and refreshes of `sessions` sign
 * them, for the entity of `entity`. A token that does not verify, or names
 * no session of its subject, changes nothing.
 */
const closeSessionOf =
	(sessions: AnyRepository, target: UseCaseTargetInfo) =>
	async (refreshToken: unknown, { dependencies }: RunOptions) => {
		const verifiers = (sessionVerifiers.get(sessions) ?? []).filter(
			(verifier) => verifier.entity === recordedClassOf(target.entity),
		);
		// Without them no token could verify: refused rather than a logout
		// that answers as if it ended the session.
		if (verifiers.length === 0) {
			return target.unavailable(
				"the option sessions needs a login or refresh of the same entity and sessions repository declared in this process: logout verifies the refresh token as they sign it",
			);
		}
		let caller: RefreshCaller | undefined;
		for (const verifier of verifiers) {
			try {
				caller = await verifier.verify(String(refreshToken));
				break;
			} catch (error) {
				if (!(error instanceof Exception && error.is(Unauthenticated))) {
					throw error;
				}
			}
		}
		const claims = caller && sessionClaimsOf(caller);
		if (!caller || !claims) return;
		const repository = dependencies.sessions as SessionsRepository;
		const session = await repository.findById(claims.sid);
		if (isSessionOf(session, caller.subject))
			await endSession(repository, claims.sid);
	};

/**
 * `token` of `logout` and `changePassword`, which read only `versionFrom`:
 * the token options of `login` (checked as such), or `{ versionFrom }`
 * alone. `undefined` without the option.
 */
export function versionOptionOf(
	target: UseCaseTargetInfo,
	options: Options,
	verb: string,
	needsIncrement = true,
): TokenVersion | undefined {
	const given = options.token;
	if (given === undefined) return undefined;
	if (!isPlain(given)) {
		return target.unavailable(
			"the option token must be the token options of login, or { versionFrom }",
		);
	}
	if (Object.hasOwn(given, "secret")) {
		const bad = jwtOptionsIssue(given, "the option token", TOKEN_KEYS, true);
		if (bad) return target.unavailable(bad);
	} else if (Object.keys(given).some((key) => key !== "versionFrom")) {
		return target.unavailable(
			"the option token must be the token options of login, or { versionFrom }",
		);
	}
	const version = versionOf(target, given, metaOf(target, options, verb).name);
	if (!version) {
		return target.unavailable(
			`the option token of ${verb} is for token.versionFrom, the token version it adds 1 to`,
		);
	}
	if (needsIncrement && !target.actions.includes("increment")) {
		return target.unavailable(
			'with token.versionFrom, it needs the action "increment", which adds 1 to the token version',
		);
	}
	return version;
}

/**
 * What issues and verifies the tokens of the `token` option, checked;
 * `undefined` without the option.
 */
export function tokensOf(
	target: UseCaseTargetInfo,
	options: Options,
	verb: string,
	sessions?: AnyRepository,
) {
	const given = options.token;
	if (given === undefined) {
		if (sessions === undefined) return undefined;
		return target.unavailable(
			"the option sessions keeps a session for each refresh token: it needs the option token with refresh",
		);
	}
	const bad = jwtOptionsIssue(given, "the option token", TOKEN_KEYS, true);
	if (bad) return target.unavailable(bad);
	const {
		refresh,
		scopes,
		scopesFrom,
		claims,
		versionFrom,
		rotate,
		...jwtOptions
	} = given as StdTokenOptions;
	if (
		refresh !== undefined &&
		(typeof refresh !== "object" ||
			refresh === null ||
			Object.keys(refresh).join() !== "expiresIn" ||
			!Number.isInteger(refresh.expiresIn) ||
			refresh.expiresIn <= 0)
	) {
		return target.unavailable(
			"the option token.refresh must be { expiresIn }, a whole number of seconds above 0",
		);
	}
	const version = versionOf(
		target,
		{ versionFrom, rotate },
		metaOf(target, options, verb).name,
	);
	if (version && refresh === undefined) {
		return target.unavailable(
			"the option token.versionFrom is carried by the refresh tokens: it needs token.refresh",
		);
	}
	if (sessions !== undefined && refresh === undefined) {
		return target.unavailable(
			"the option sessions keeps a session for each refresh token: it needs token.refresh",
		);
	}
	// The session already makes a refresh token usable once; rotating the
	// version as well would end the sessions of every other device.
	if (sessions !== undefined && version?.rotate) {
		return target.unavailable(
			"the option token.rotate cannot go with sessions: each session already rotates its refresh token, and rotating the token version would end the sessions of the other devices",
		);
	}
	if (scopes !== undefined && !isTexts(scopes)) {
		return target.unavailable(
			"the option token.scopes must be a list of scopes",
		);
	}
	const badScope = scopes?.find((scope) => !isScopeToken(scope));
	if (badScope !== undefined) {
		return target.unavailable(
			`the scope ${JSON.stringify(badScope)} of the option token.scopes must be a scope token: not empty, without spaces or control characters`,
		);
	}
	if (scopesFrom !== undefined) target.field(scopesFrom);
	if (
		claims !== undefined &&
		(typeof claims !== "object" || claims === null || Array.isArray(claims))
	) {
		return target.unavailable(
			"the option token.claims must map claims to keys of the entity",
		);
	}
	const claimKeys = Object.entries(claims ?? {});
	if (version && claimKeys.some(([claim]) => claim === VERSION_CLAIM)) {
		return target.unavailable(
			`the option token.claims cannot name the claim "${VERSION_CLAIM}" with token.versionFrom: the tokens carry the token version in it`,
		);
	}
	const registered = claimKeys.find(([claim]) => REGISTERED.has(claim));
	if (registered) {
		return target.unavailable(
			`the option token.claims cannot name the claim "${registered[0]}": it is registered (${[...REGISTERED].join(", ")})`,
		);
	}
	for (const [, key] of claimKeys) target.field(key);
	if (sessions && claimKeys.some(([claim]) => claim === SESSION_CLAIM)) {
		return target.unavailable(
			`the option token.claims cannot name the claim "${SESSION_CLAIM}" with sessions: the tokens carry their session in it`,
		);
	}
	const jwt = jwtOf(jwtOptions);
	// A refresh token belongs to the entity it was issued for: the refresh
	// of another entity sharing the secret refuses it, whatever the ids.
	const refreshUse = `refresh:${target.entityName}`;
	noTokenKeyInInput(
		target,
		"token",
		[
			...(scopesFrom === undefined ? [] : [scopesFrom]),
			...claimKeys.map(([, key]) => key),
		],
		metaOf(target, options, verb).name,
	);
	if (refresh !== undefined) {
		endedByReset(
			target,
			"issues",
			version?.key,
			metaOf(target, options, verb).name as string,
		);
	}
	// With sessions, the steps give the session after the entity; without, the
	// second argument is the options of the `run` step, never a session.
	// `factored` is only ever `true` from the two below: a step that runs
	// `issue` itself is given its own options after the session.
	const issue = async (
		entity: Record<string, unknown>,
		given?: Readonly<Record<string, unknown>>,
		factored?: unknown,
	) => {
		const session = sessions === undefined ? undefined : given;
		const mark = factored === true ? { secondFactor: true } : {};
		const held = scopesFrom === undefined ? [] : entity[scopesFrom];
		const subject = {
			subject: String(entity.id),
			scopes: [...new Set([...(scopes ?? []), ...(isTexts(held) ? held : [])])],
			// The access token carries the token version too, for the
			// auth.check of a sink to compare with the stored one, and its
			// session, for the use cases that list and end them.
			...(claimKeys.length > 0 || version || session
				? {
						claims: Object.fromEntries([
							...claimKeys.map(([claim, key]) => [
								claim,
								outputValueOf(entity[key]) as JsonValue,
							]),
							...(version
								? [[VERSION_CLAIM, entity[version.key] as number]]
								: []),
							...(session ? [[SESSION_CLAIM, session.id as JsonValue]] : []),
						]),
					}
				: {}),
		};
		const created = createdOf(entity);
		return {
			token: await jwt.sign({ ...subject, ...mark }),
			...(refresh
				? {
						refreshToken: await jwt.sign(
							{
								subject: subject.subject,
								...mark,
								claims: {
									...(created === undefined ? {} : { [SINCE_CLAIM]: created }),
									...(version
										? { [VERSION_CLAIM]: entity[version.key] as number }
										: {}),
									...(session
										? {
												[SESSION_CLAIM]: session.id as JsonValue,
												[GENERATION_CLAIM]: session.generation as number,
												[TOKEN_ID_CLAIM]: uuidv7(),
											}
										: {}),
								},
							},
							{ expiresIn: refresh.expiresIn, use: refreshUse },
						),
					}
				: {}),
		};
	};
	// The subject of a token is text; the id it names may be a number.
	const verifyRefresh = async (token: string) => {
		const caller = await jwt.verify(token, { use: refreshUse });
		// A refresh token of a session is used once by a refresh with
		// `sessions` only: one without them would skip that use and outlive
		// a logout.
		if (
			sessions === undefined &&
			caller.claims?.[SESSION_CLAIM] !== undefined
		) {
			throw new Unauthenticated({ source: "jwt" });
		}
		return {
			...caller,
			issuedAt: issuedAtOf(token),
			subject: coerceTextValues(target.entity.blueprint, {
				id: caller.subject,
			}).id,
		};
	};
	/** `issue`, for a sign-in that used a second factor. */
	const issueFactored = (
		entity: Record<string, unknown>,
		given?: Readonly<Record<string, unknown>>,
	) => issue(entity, given, true);
	/** `issue` for a refresh: the new tokens say what the one used says. */
	const reissue = (
		caller: RefreshCaller,
		entity: Record<string, unknown>,
		given?: Readonly<Record<string, unknown>>,
	) => issue(entity, given, caller.secondFactor === true);
	return {
		issue,
		issueFactored,
		reissue,
		verifyRefresh,
		refresh: refresh !== undefined,
		version,
	};
}

/**
 * Records how the refresh tokens of a login or refresh that stores its
 * sessions in `sessions` are verified, for `logout`, once it is made.
 */
export function recordVerifier(
	sessions: AnyRepository | undefined,
	target: UseCaseTargetInfo,
	verify: (token: string) => Promise<RefreshCaller>,
): void {
	if (sessions === undefined) return;
	onceMade(target, () => {
		const known = sessionVerifiers.get(sessions) ?? [];
		known.push({ entity: recordedClassOf(target.entity), verify });
		sessionVerifiers.set(sessions, known);
	});
}

/** The hash a login of an unknown email is checked against, by hasher: made once each, on first use. */
const dummyHashes = new WeakMap<PasswordHasher, Promise<string>>();

/**
 * Verifies `plain` against a hash of a password nobody has, made by the
 * hasher in use, so that a login of an unknown email costs what one of a
 * known email costs and its time does not tell them apart. Gives nothing;
 * a hasher that fails still fails, as it would for a known email.
 */
async function verifyNobody(found: unknown, plain: unknown): Promise<void> {
	if (found !== undefined && found !== null) return;
	const hasher = currentHasher();
	let hash = dummyHashes.get(hasher);
	if (!hash) {
		hash = hasher.hash("afora: the password of nobody");
		dummyHashes.set(hasher, hash);
		// A hash that failed is made again by the next call.
		hash.catch(() => dummyHashes.delete(hasher));
	}
	await hasher.verify(String(plain), await hash);
}

const authenticatable = (
	actions: readonly string[],
	reads?: UseCaseStoredKeys,
) => ({
	requires: {
		actions,
		plugins: ["authenticatable"],
		...(reads === undefined ? {} : { reads }),
	},
});

/**
 * The option `takesTokenKeys` of register, checked: `true` only with an
 * `access` that asks for scopes, so that whoever may call it is an
 * administrator and not the public.
 */
function takesTokenKeysOf(
	target: UseCaseTargetInfo,
	options: Options,
): boolean {
	const { takesTokenKeys, access } = options;
	if (takesTokenKeys === undefined) return false;
	if (takesTokenKeys !== true) {
		return target.unavailable("the option takesTokenKeys must be true");
	}
	const scopes = isPlain(access)
		? (access as { public?: unknown; scopes?: unknown }).scopes
		: undefined;
	if (
		!isPlain(access) ||
		(access as { public?: unknown }).public === true ||
		!Array.isArray(scopes) ||
		scopes.length === 0
	) {
		return target.unavailable(
			"the option takesTokenKeys needs an access that asks for scopes ({ scopes: [...] }): only a caller with a scope may choose the keys a token is made from",
		);
	}
	return true;
}

/** Stores an authenticatable entity, unless its email is taken. */
export const register = useCasePluginOf<"register", RegisterMaker>("register", {
	description:
		"Stores an authenticatable entity built from the input, its password given plain and stored as a hash, unless the email is taken.",
	...authenticatable(["findByEmail", "create"]),
	compile: (target, options) => {
		const takes = takesTokenKeysOf(target, options);
		const conflict = errorOf(
			target,
			options,
			"conflict",
			UseCaseEntityConflict,
		);
		return createCompilation(
			target,
			options,
			"Register",
			(input) => [
				{
					find: "repository.findByEmail",
					args: [`${input}.email`],
					as: "existing",
				},
				{ ensure: "absent", value: "$existing", error: conflict },
			],
			[conflict],
			(keys) => {
				const name = metaOf(target, options, "Register").name;
				noVersionInInput(target, "input", keys, name);
				if (!takes) noTokenKeyInInput(target, "input", keys, name);
			},
			["takesTokenKeys", "verify"],
			{
				values: {},
				input: {},
				response: {},
				returned: {},
				after: verifyStepsOf(target, options),
			},
		);
	},
});

/** Refuses `idempotent` for a use case that gives tokens: its answer would be stored. */
export function refuseIdempotent(
	target: UseCaseTargetInfo,
	options: Readonly<Record<string, unknown>>,
	why = "idempotent stores the answer, and this one holds tokens",
): void {
	if (options.idempotent !== true) return;
	target.unavailable(`${why}: it cannot be idempotent`);
}

/**
 * `response` of a use case that issues tokens or secrets, with every key but
 * `as`, the entity, noted as secret: a hook of a formula is not given them
 * unasked. The caller is answered them as they are.
 */
export const secretAnswer = (response: AnyBlueprint, as?: string) =>
	withSecretKeys(
		response,
		Object.keys(response.properties).filter((key) => key !== as),
	);

/**
 * What a use case that signs in answers for the entity bound as `item`:
 * `{ [as]: item, token?, refreshToken? }`, and the last steps, which open its
 * session, with what `device` keeps of the call, issue its tokens and give
 * them.
 */
export function signedInOf(
	target: UseCaseTargetInfo,
	options: Options,
	tokens: ReturnType<typeof tokensOf>,
	sessions: AnyRepository | undefined,
	device: SessionDevice,
	/** Whether the sign-in used a second factor, which the tokens then say. */
	factored?: true,
): {
	readonly response: UseCaseCompilation["response"];
	readonly steps: readonly Step[];
} {
	const as = asOf(target, options);
	return {
		response: secretAnswer(
			fields(() => ({
				[as]: target.entity,
				...(tokens ? { token: StringProperty } : {}),
				...(tokens?.refresh ? { refreshToken: StringProperty } : {}),
			})),
			as,
		),
		steps: [
			...(sessions
				? [
						{
							run: "openSession",
							fn: openSessionWith(device),
							args: ["$item"],
							as: "session",
						},
					]
				: []),
			...(tokens
				? [
						{
							run: "issueTokens",
							fn: factored ? tokens.issueFactored : tokens.issue,
							args: sessions ? ["$item", "$session"] : ["$item"],
							as: "tokens",
						},
					]
				: []),
			{
				return: {
					[as]: "$item",
					...(tokens ? { token: "$tokens.token" } : {}),
					...(tokens?.refresh ? { refreshToken: "$tokens.refreshToken" } : {}),
				},
			},
		],
	};
}

/**
 * What a sign-in with the option `factors` answers, and its last steps: those
 * of `signedInOf` for an account whose second factor is off, and for one where
 * it is on, a challenge alone. The account is not shown, nor a session opened,
 * before `loginVerify` takes the challenge with a code.
 */
export function challengedOf(
	target: UseCaseTargetInfo,
	options: Options,
	tokens: ReturnType<typeof tokensOf>,
	sessions: AnyRepository | undefined,
	device: SessionDevice,
): ReturnType<typeof signedInOf> & {
	readonly factors: AnyRepository | undefined;
} {
	const factors = factorsOf(target, options, CHANGE_ACTIONS);
	const version = tokens?.version?.key;
	if (!factors) {
		return {
			...signedInOf(target, options, tokens, sessions, device),
			factors,
		};
	}
	const as = asOf(target, options);
	const keys = [
		as,
		...(tokens ? ["token"] : []),
		...(tokens?.refresh ? ["refreshToken"] : []),
		"challenge",
	];
	if (new Set(keys).size !== keys.length) {
		target.unavailable(
			`the option as cannot be "${as}", a key of the answer with the option factors`,
		);
	}
	const open = openSessionWith(device);
	const signIn = async (
		item: Readonly<Record<string, unknown>>,
		run: RunOptions & { readonly context: unknown },
	) => {
		const challenge = await challengeFor(target, item, version, run);
		if (challenge !== undefined) return { challenge };
		const session = sessions ? await open(item, run) : undefined;
		return { [as]: item, ...(await tokens?.issue(item, session)) };
	};
	return {
		factors,
		response: secretAnswer(
			fields(() => ({
				[as]: optionalOf(target.entity as never),
				...(tokens ? { token: optionalOf(StringProperty) } : {}),
				...(tokens?.refresh
					? { refreshToken: optionalOf(StringProperty) }
					: {}),
				challenge: optionalOf(StringProperty),
			})),
			as,
		),
		steps: [
			{ run: "signIn", fn: signIn, args: ["$item"], as: "answer" },
			{
				return: Object.fromEntries(keys.map((key) => [key, `$answer.${key}`])),
			},
		],
	};
}

/** The option `verified` of login, checked: whether it refuses an account whose email is not proven. */
export function verifiedLoginOf(
	target: UseCaseTargetInfo,
	{ verified }: Options,
): boolean {
	if (verified === undefined) return false;
	if (verified !== true) {
		return target.unavailable("the option verified must be true");
	}
	checkVerifiable(target);
	return true;
}

/** Gives the authenticatable entity of an email, when the password matches. */
export const login = useCasePluginOf<"login", LoginMaker>("login", {
	description:
		"Gives the authenticatable entity of an email when the password matches, with a token (and a refresh token) for it when the option token is given; with the option sessions, it stores a session for the device, which the refresh token names; with attempts, it refuses the attempts past a limit; with factors, it answers a challenge in place of them for an account whose second factor is on.",
	...authenticatable(["findByEmail"]),
	compile: (target, options) => {
		checkOptions(target, options, [
			"as",
			"token",
			"sessions",
			"device",
			"attempts",
			"verified",
			"factors",
		]);
		const verified = verifiedLoginOf(target, options);
		refuseIdempotent(target, options);
		const sessions = sessionsOf(target, options);
		const tokens = tokensOf(target, options, "Login", sessions);
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);
		const device = deviceOf(target, options, sessions);
		const signedIn = challengedOf(target, options, tokens, sessions, device);
		const { factors } = signedIn;
		const meta = metaOf(target, options, "Login");
		guardDoor(target, meta.name as string, {
			factors,
			version: tokens?.version?.key,
			challenges: factors !== undefined,
		});
		const attempts = attemptsOf(target, options, meta.name as string);
		if (tokens) recordVerifier(sessions, target, tokens.verifyRefresh);
		return {
			...meta,
			...attemptsContextOf({
				context: { ...device.context, ...attempts.context },
			}),
			blueprint: withSecretKeys(
				fields(() => ({
					email: target.field("email").field,
					password: StringProperty,
				})),
				["password"],
			),
			response: signedIn.response,
			dependencies: {
				repository: target.repository,
				...(sessions ? { sessions } : {}),
				...(factors ? { factors } : {}),
				...attempts.dependencies,
			},
			errors: distinct(
				invalid,
				...attempts.errors,
				...(verified ? [EmailNotVerified] : []),
				...(factors ? [RepositoryConcurrencyConflict] : []),
			),
			steps: [
				...attempts.take,
				{
					find: "repository.findByEmail",
					args: ["$input.email"],
					as: "found",
				},
				// Before the time of a login is spent: a deleted account costs, and
				// is answered, as an unknown email.
				{ run: "liveAccount", fn: liveOf, args: ["$found"], as: "item" },
				{
					run: "verifyNobody",
					fn: verifyNobody,
					args: ["$item", "$input.password"],
				},
				{ ensure: "exists", value: "$item", error: invalid },
				{
					invoke: "$item",
					method: "verifyPassword",
					args: ["$input.password"],
					as: "matches",
				},
				{ ensure: "true", value: "$matches", error: invalid },
				...attempts.settle,
				// Told only to whoever has the password.
				...(verified
					? [
							{
								ensure: "exists",
								value: "$item.emailVerifiedAt",
								error: EmailNotVerified,
							},
						]
					: []),
				...signedIn.steps,
			],
		};
	},
});

/** Changes the password of an authenticatable entity, given its current one. */
export const changePassword = useCasePluginOf<
	"changePassword",
	ChangePasswordMaker
>("changePassword", {
	description:
		"Changes the password of the authenticatable entity of an id, when the current password given matches, and stores it; with token.versionFrom, then adds 1 to its token version, so that no refresh token issued before refreshes; with sessions, ends every stored session of the account; with identities, removes its accounts of identity providers.",
	...authenticatable(["findById", "update"], {
		repository: [VERSION_KEY],
		sessions: ["subject"],
		identities: ["userId"],
	}),
	compile: (target, options) => {
		checkOptions(target, options, [
			"as",
			"owner",
			"token",
			"sessions",
			"identities",
			"attempts",
			...HOOKS,
		]);
		const owner = ownerOf(target, options);
		const hooks = hooksOf(target, options);
		const version = versionOptionOf(target, options, "changePassword");
		const sessions = endedSessionsOf(target, options);
		const identities = endedIdentitiesOf(target, options);
		const meta = metaOf(target, options, "ChangePassword");
		// Without the option the person, who is signed in, keeps them.
		if (identities) {
			closedByReset(target, "resets", identities, meta.name as string);
		}
		if (options.attempts !== undefined && owner === undefined) {
			return target.unavailable(
				'the option attempts counts by account, and the id of the account comes from the input: it needs the option owner (owner: { key: "id", context }), or anyone could use up the attempts of someone else',
			);
		}
		const tries = passwordAttemptsOf(
			target,
			options.attempts,
			meta.name as string,
		);
		const notFound = errorOf(
			target,
			options,
			"notFound",
			UseCaseEntityNotFound,
		);
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);
		const password = target.field("password");
		return {
			...meta,
			blueprint: withSecretKeys(
				fields(() => ({
					id: idOf(target),
					currentPassword: StringProperty,
					password: password.input.field,
				})),
				["currentPassword", "password"],
			),
			response: fields(() => ({ [asOf(target, options)]: target.entity })),
			...contextOf(owner),
			dependencies: joinDependencies(
				target,
				{
					repository: target.repository,
					...(sessions ? { sessions } : {}),
					...(identities ? { identities } : {}),
					...tries.dependencies,
				},
				hooks,
			),
			errors: distinct(notFound, invalid, ...tries.errors, ...hooks.throws),
			steps: [
				...loadSteps(owner, notFound),
				...tries.take,
				{
					invoke: "$item",
					method: "verifyPassword",
					args: ["$input.currentPassword"],
					as: "matches",
				},
				{ ensure: "true", value: "$matches", error: invalid },
				...tries.settle,
				...hooks.before("$item"),
				...(password.convert
					? [
							{
								run: "convertPassword",
								fn: password.convert,
								args: [`${hooks.input}.password`],
								as: "passwordConverted",
							},
						]
					: []),
				{
					change: "$item",
					key: "password",
					value: password.convert
						? "$passwordConverted"
						: `${hooks.input}.password`,
				},
				// Before the write too: a provider would sign in with the new
				// version until they are removed after it.
				...(identities ? endIdentitySteps("$item.id", "endIdentities") : []),
				// And these, so that none outlives the password when what comes
				// after the write fails.
				...(sessions ? endStoredSteps("$item.id", "endStoredSessions") : []),
				...(version
					? [
							// The write stores the whole entity: it takes the version
							// stored now, not the one read before the password was
							// checked and hashed, so a refresh that added 1 meanwhile
							// (token.rotate) is not undone and its token is ended too.
							{
								run: "storedTokenVersion",
								fn: storedVersionOf(version),
								args: ["$item"],
								as: "storedVersion",
							},
							{ change: "$item", key: version.key, value: "$storedVersion" },
							{ update: "repository", value: "$item", as: "updated" },
							// After the write: a refresh token issued before it, with
							// the password changed or not yet, no longer refreshes.
							{
								run: "endSessions",
								fn: endSessionsOf(version),
								args: ["$updated.id"],
								as: "saved",
							},
						]
					: [{ update: "repository", value: "$item", as: "saved" }]),
				...(sessions ? endStoredSteps("$saved.id", "endNewSessions") : []),
				...(identities
					? endIdentitySteps("$saved.id", "endNewIdentities")
					: []),
				...hooks.after("$saved"),
				{ return: { [asOf(target, options)]: "$saved" } },
			],
		};
	},
});

/** The version a refresh token carries, `undefined` for one issued without. */
const claimedVersion = (caller: {
	readonly claims?: Readonly<Record<string, unknown>>;
}): number | undefined => {
	const claimed = caller.claims?.[VERSION_CLAIM];
	return Number.isInteger(claimed) ? (claimed as number) : undefined;
};

/**
 * The steps of `refresh` that check the token version: the one the refresh
 * token carries must be the one stored, else `invalid`. With `rotate`, 1
 * is added to the stored one, atomically, and the token is accepted only if
 * the version stored after is the one it carries plus 1: of two refreshes
 * of one token, however close, only one gets it. The entity bound as
 * `rotated` is the one stored after.
 */
function versionSteps(
	version: TokenVersion,
	invalid: AnyExceptionClass,
): Record<string, unknown>[] {
	return [
		{
			run: "checkTokenVersion",
			fn: (caller: Parameters<typeof claimedVersion>[0], item: object) => {
				const claimed = claimedVersion(caller);
				return (
					claimed !== undefined &&
					claimed === (item as Record<string, unknown>)[version.key]
				);
			},
			args: ["$caller", "$item"],
			as: "current",
		},
		{ ensure: "true", value: "$current", error: invalid },
		...(version.rotate
			? [
					{
						run: "rotateTokenVersion",
						fn: async (
							caller: Parameters<typeof claimedVersion>[0],
							item: Readonly<Record<string, unknown>>,
							options: RunOptions,
						) => {
							const claimed = claimedVersion(caller) as number;
							try {
								const stored = await incrementOf(options)(item.id, version.key);
								return stored[version.key] === claimed + 1 ? stored : undefined;
							} catch (error) {
								// Deleted since it was read: as any entity that is gone.
								if (isNotFound(error)) return undefined;
								throw error;
							}
						},
						args: ["$caller", "$item"],
						as: "rotated",
					},
					{ ensure: "exists", value: "$rotated", error: invalid },
				]
			: []),
	];
}

/**
 * How long after a refresh token was issued its account may seem created, in
 * seconds. The time in a token has no fraction, which is up to one, and the
 * clock of another process, or a store that rounds, may add a little. No
 * more, since an account made in that time with the id of a deleted one
 * passes. What it refuses in error is a token of an account just registered,
 * whose owner logs in again.
 */
const ISSUED_BEFORE = 2;

/** Whether two times are one, as stores keep it: in ms, or in steps of 10 ms, 100 ms or a second. */
function isSameTime(one: number, other: number): boolean {
	const step =
		[1000, 100].find((ms) => one % ms === 0 || other % ms === 0) ?? 10;
	return Math.abs(one - other) < step;
}

/**
 * `found`, when it is live and the account `caller` was given its refresh
 * token for, not a later one with the same id. A token issued before it said
 * so is of no account created after it. An account stored without a
 * `createdAt` cannot be told from a later one, so its tokens say nothing and
 * are not compared.
 */
const liveCallerOf = (
	found: Readonly<Record<string, unknown>> | undefined,
	{ claims, issuedAt }: IssuedCaller,
) => {
	const live = liveOf(found);
	if (!live) return undefined;
	const created = createdOf(live);
	const since = claims?.[SINCE_CLAIM];
	const theirs =
		typeof since === "number"
			? created !== undefined && isSameTime(created, since)
			: created === undefined || created < (issuedAt + ISSUED_BEFORE) * 1000;
	return theirs ? live : undefined;
};

/** Exchanges a refresh token for new tokens. */
export const refresh = useCasePluginOf<"refresh", RefreshMaker>("refresh", {
	description:
		"Exchanges a refresh token issued by login for a new token and a new refresh token, for the entity it names, if it still exists (and, with token.versionFrom, if the version it carries is the stored one; with token.rotate, it adds 1 to it, so a refresh token is used once; with sessions, it uses the session of the token once and ends it when a refresh token is used again).",
	requires: {
		actions: ["findById"],
		reads: { repository: [VERSION_KEY], sessions: ["generation"] },
	},
	compile: (target, options) => {
		checkOptions(target, options, ["token", "sessions"]);
		refuseIdempotent(target, options);
		const sessions = sessionsOf(target, options);
		const tokens = tokensOf(target, options, "Refresh", sessions);
		if (!tokens?.refresh) {
			return target.unavailable(
				"it needs the option token with refresh, the same login was given",
			);
		}
		const { version } = tokens;
		if (version?.rotate && !target.actions.includes("increment")) {
			return target.unavailable(
				'with token.rotate, it needs the action "increment", which adds 1 to the token version',
			);
		}
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);
		recordVerifier(sessions, target, tokens.verifyRefresh);
		const compilation: UseCaseCompilation = {
			...metaOf(target, options, "Refresh"),
			blueprint: ownInputOf(
				fields(() => ({ refreshToken: StringProperty })),
				["refreshToken"],
			),
			response: secretAnswer(
				fields(() => ({
					token: StringProperty,
					refreshToken: StringProperty,
				})),
			),
			dependencies: {
				repository: target.repository,
				...(sessions ? { sessions } : {}),
			},
			errors: [invalid],
			steps: [
				{
					run: "verifyRefreshToken",
					fn: tokens.verifyRefresh,
					args: ["$input.refreshToken"],
					as: "caller",
				},
				{
					find: "repository.findById",
					args: ["$caller.subject"],
					as: "found",
				},
				{
					run: "liveAccount",
					fn: liveCallerOf,
					args: ["$found", "$caller"],
					as: "item",
				},
				...(sessions
					? [
							{
								run: "endReusedSession",
								fn: endReusedSession,
								args: ["$found", "$item", "$caller"],
							},
						]
					: []),
				{ ensure: "exists", value: "$item", error: invalid },
				...(version ? versionSteps(version, invalid) : []),
				// After every other check: a refusal before it leaves the
				// session as it was.
				...(sessions
					? [
							{
								run: "useSession",
								fn: useSession,
								args: ["$caller"],
								as: "session",
							},
							{ ensure: "exists", value: "$session", error: invalid },
						]
					: []),
				{
					run: "issueTokens",
					fn: tokens.reissue,
					args: [
						"$caller",
						version?.rotate ? "$rotated" : "$item",
						...(sessions ? ["$session"] : []),
					],
					as: "tokens",
				},
				{
					return: {
						token: "$tokens.token",
						refreshToken: "$tokens.refreshToken",
					},
				},
			],
		};
		// The end of a session whose refresh token was used again stands, though
		// the refresh is refused.
		return sessions ? keepWrites(compilation) : compilation;
	},
});

/**
 * Gives empty tokens, for a route that keeps them in cookies to remove them;
 * with `token.versionFrom`, ends the sessions of the caller first.
 */
export const logout = useCasePluginOf<"logout", LogoutMaker>("logout", {
	description:
		"Gives an empty token and refresh token: a route whose setCookie sends them removes the cookies. With token.versionFrom, it first adds 1 to the token version of the caller, so that no refresh token issued before refreshes; an access token stays valid until it expires. With sessions, it takes the refresh token and ends its session only.",
	requires: { reads: { repository: [VERSION_KEY] } },
	compile: (target, options) => {
		checkOptions(target, options, ["token", "owner", "sessions"]);
		refuseIdempotent(target, options);
		const sessions = sessionsOf(target, options);
		const version = versionOptionOf(target, options, "logout");
		const owner = version ? ownerOf(target, options) : undefined;
		if (!version && options.owner !== undefined) {
			return target.unavailable(
				"the option owner names the caller whose sessions logout ends: it needs token.versionFrom",
			);
		}
		if (version && owner?.plan.key !== "id") {
			return target.unavailable(
				'with token.versionFrom, it needs the option owner: { key: "id", context }, the context key that holds the id of the caller whose sessions it ends',
			);
		}
		return {
			...metaOf(target, options, "Logout"),
			// With sessions, the refresh token names the session it ends.
			blueprint: ownInputOf(
				fields(() => ({
					...(sessions ? { refreshToken: StringProperty } : {}),
				})),
				sessions ? ["refreshToken"] : [],
			),
			response: secretAnswer(
				fields(() => ({
					token: StringProperty,
					refreshToken: StringProperty,
				})),
			),
			...(owner && version ? contextOf(owner) : {}),
			...(sessions || version
				? {
						dependencies: {
							...(version ? { repository: target.repository } : {}),
							...(sessions ? { sessions } : {}),
						},
					}
				: {}),
			steps: [
				...(sessions
					? [
							{
								run: "endSession",
								fn: closeSessionOf(sessions, target),
								args: ["$input.refreshToken"],
							},
						]
					: []),
				...(owner && version
					? [
							{
								run: "endSessions",
								fn: async (id: unknown, run: RunOptions) => {
									try {
										await endSessionsOf(version)(id, run);
									} catch (error) {
										// A caller that is no longer stored has no session to end.
										if (!isNotFound(error)) throw error;
									}
								},
								args: [`$context.${owner.context}`],
							},
						]
					: []),
				{ return: { token: "", refreshToken: "" } },
			],
		};
	},
});
