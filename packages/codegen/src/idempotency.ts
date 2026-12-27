import type { ApplicationDescription } from "@afora/core/adapters";
import { repositoriesReached } from "./derive";
import { flagOf } from "./graph";
import type { Field } from "./model";
import { type Decl, issue, type Scope, usableProviderKeys } from "./scope";
import { isObject } from "./spec/field";
import type { IdempotencySpec, ResolvedSpec, SpecIssue } from "./spec/types";

/** The names the generated repository of the keys and its entity are registered under. */
export const IDEMPOTENCY_KEYS = "IdempotencyKeys";
export const IDEMPOTENCY_KEY = "IdempotencyKey";

/** The units of a duration, in their canonical order, in seconds. */
const UNITS = { days: 86_400, hours: 3600, minutes: 60, seconds: 1 } as const;

/** The longest retention, 100 years, as the core has it. */
const MAX_DAYS = 36_500;

const KEYS = ["provider", "retention"];

/** The standard use cases that answer tokens or a key, or take a password or a token. */
const CREDENTIALS: ReadonlySet<unknown> = new Set([
	"register",
	"login",
	"changePassword",
	"refresh",
	"logout",
	"emailLinkStart",
	"emailLinkSend",
	"emailLinkFinish",
	"oauthStart",
	"oauthCallback",
	"oauthLinkStart",
	"oauthLink",
	"passwordResetStart",
	"passwordResetSend",
	"passwordResetFinish",
	"emailVerifyStart",
	"emailVerifySend",
	"emailVerifyFinish",
	"changeEmail",
	"loginVerify",
	"totpStart",
	"totpConfirm",
	"totpStop",
	"totpRecovery",
	"apiKeyCreate",
	"teamInviteSend",
	"teamJoin",
]);

/** The labels of the extended specs that declare `idempotency`, at any depth, each once. */
function inheritedFrom(scope: Scope): string[] {
	const found = new Map<ResolvedSpec, string>();
	const seen = new Set<ResolvedSpec>();
	const visit = (resolved: ResolvedSpec, ref: string): void => {
		if (seen.has(resolved)) return;
		seen.add(resolved);
		for (const [child, spec] of Object.entries(resolved.extends ?? {})) {
			visit(spec, child);
		}
		if (resolved.spec?.idempotency !== undefined) {
			found.set(resolved, resolved.spec.name ?? ref);
		}
	};
	for (const [ref, resolved] of scope.extended) visit(resolved, ref);
	return [...found.values()];
}

/** Why `retention` is not a duration from one minute to 100 years, or `undefined`. */
function retentionProblem(retention: unknown): string | undefined {
	if (!isObject(retention) || Object.keys(retention).length === 0) {
		return 'Expected a duration, e.g. { "days": 1 }.';
	}
	let seconds = 0;
	for (const [unit, amount] of Object.entries(retention)) {
		if (!Object.hasOwn(UNITS, unit)) {
			return `"${unit}" is not a unit of a duration (${Object.keys(UNITS).join(", ")}).`;
		}
		if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
			return `${unit} must be a positive number.`;
		}
		seconds += amount * UNITS[unit as keyof typeof UNITS];
	}
	if (seconds < UNITS.minutes) {
		return 'An answer is kept for one minute at least: { "minutes": 1 }.';
	}
	return seconds > MAX_DAYS * UNITS.days
		? `An answer is kept for 100 years at most: { "days": ${MAX_DAYS} }.`
		: undefined;
}

function checkSetting(
	idempotency: unknown,
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (!isObject(idempotency)) {
		issues.push(
			issue(
				["idempotency"],
				"invalid_idempotency",
				'"idempotency" is { "provider"?: "<key of providers>", "retention"?: { "days": 1 } }.',
			),
		);
		return;
	}
	for (const key of Object.keys(idempotency)) {
		if (KEYS.includes(key)) continue;
		issues.push(
			issue(
				["idempotency", key],
				"unknown_key",
				`"${key}" is not valid here. Valid keys: ${KEYS.join(", ")}.`,
				{ name: key, among: KEYS },
			),
		);
	}
	const { provider, retention } = idempotency;
	const keys = usableProviderKeys(scope);
	if (provider !== undefined && !keys.includes(provider as string)) {
		issues.push(
			issue(
				["idempotency", "provider"],
				"unknown_provider",
				`"idempotency" names a key of "providers"${keys.length > 0 ? ` (${keys.join(", ")})` : ""}; without "provider" it uses that of the application.`,
				{ name: provider, among: keys },
			),
		);
	}
	const problem =
		retention === undefined ? undefined : retentionProblem(retention);
	if (problem !== undefined) {
		issues.push(
			issue(["idempotency", "retention"], "invalid_idempotency", problem),
		);
	}
}

/**
 * The instance of a provider written as `given`, or by default: a key of
 * `providers` or the default of the application, which the generated code
 * makes once; anything else is made in place, for its own repository.
 */
function instanceOf(
	given: unknown,
	input: Readonly<Record<string, unknown>>,
	scope: Scope,
): string | undefined {
	const provider = given ?? input.provider;
	if (typeof provider === "string" && scope.providerKeys.has(provider)) {
		return `"${provider}"`;
	}
	if (given !== undefined) return "a provider of its own";
	// The default may be that of an extended spec.
	return provider === undefined ? undefined : "the provider of the application";
}

/** Reports a command whose transaction cannot hold the answers: another provider has them. */
function checkSameProvider(
	command: Decl,
	useCases: readonly string[],
	input: Readonly<Record<string, unknown>>,
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (!isObject(input.idempotency)) return;
	const stored = instanceOf(input.idempotency.provider, input, scope);
	if (stored === undefined) return;
	for (const repository of repositoriesReached(useCases, scope)) {
		if (repository.via !== undefined) continue;
		const used = instanceOf(repository.spec.provider, input, scope);
		if (used === undefined || used === stored) continue;
		issues.push(
			issue(
				["idempotency"],
				"invalid_idempotency",
				`The command "${command.name}" stores the answers in the transaction of its repositories, so both need one provider: "idempotency" uses ${stored}, and "${repository.name}" ${used}.`,
			),
		);
		return;
	}
}

/**
 * Checks the top-level `idempotency` (`{ "provider"?, "retention"? }`), which
 * generates the repository `IdempotencyKeys`, and that a command with an
 * `idempotent` use case has it, on its provider when it runs in a
 * transaction. What an extended spec gives is checked when the application is
 * declared.
 */
export function checkIdempotency(
	input: Readonly<Record<string, unknown>>,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { idempotency } = input;
	const inherited = inheritedFrom(scope);
	if (idempotency !== undefined) checkSetting(idempotency, scope, issues);
	if (inherited.length + (idempotency === undefined ? 0 : 1) > 1) {
		issues.push(
			issue(
				idempotency === undefined ? ["extends"] : ["idempotency"],
				"idempotency_conflict",
				`An application has one "idempotency", and ${inherited.map((name) => `"${name}"`).join(", ")} ${inherited.length > 1 ? "declare" : "declares"} it already: keep one.`,
			),
		);
	}
	if (idempotency !== undefined || inherited.length > 0) {
		for (const name of [IDEMPOTENCY_KEYS, IDEMPOTENCY_KEY]) {
			const decl = scope.decls.get(name);
			if (decl === undefined) continue;
			issues.push(
				issue(
					["idempotency"],
					"name_collision",
					`"idempotency" generates ${IDEMPOTENCY_KEYS} and registers the entity ${IDEMPOTENCY_KEY}: rename the ${decl.kind} "${name}".`,
				),
			);
		}
	}
	for (const decl of scope.decls.values()) {
		if (decl.kind !== "command" || decl.via !== undefined) continue;
		if (!isObject(decl.spec.useCases)) continue;
		const useCases = Object.values(decl.spec.useCases).filter(
			(name): name is string => typeof name === "string",
		);
		const idempotent = useCases.find(
			(name) => scope.decls.get(name)?.spec.idempotent === true,
		);
		if (idempotent === undefined) continue;
		if (decl.spec.transaction === true) {
			checkSameProvider(decl, useCases, input, scope, issues);
		}
		if (idempotency === undefined && inherited.length === 0) {
			issues.push(
				issue(
					["commands", decl.name, "useCases"],
					"missing_idempotency",
					`"${idempotent}" is idempotent: declare where its answers are kept at the top level, "idempotency": {} (the provider of the application) or "idempotency": { "provider": "<key of providers>" }.`,
				),
			);
		}
	}
}

/**
 * Checks the `idempotent` of a use case at `path`, whose input and context
 * have the fields `stored` when the spec tells. What is sensitive below the
 * first level is found when the use case is declared.
 */
export function checkIdempotent(
	spec: Readonly<Record<string, unknown>>,
	path: readonly (string | number)[],
	scope: Scope,
	stored: readonly (Readonly<Record<string, Field>> | undefined)[],
	issues: SpecIssue[],
	/** The first sensitive key of an input the spec does not tell. */
	secret?: string,
): void {
	const { idempotent, route, generic } = spec;
	if (idempotent === undefined) return;
	const invalid = (message: string) =>
		issues.push(issue([...path, "idempotent"], "invalid_idempotent", message));
	if (typeof idempotent !== "boolean") {
		invalid('"idempotent" must be true or false.');
		return;
	}
	if (!idempotent) return;
	if (CREDENTIALS.has(generic)) {
		invalid(
			`"${generic}" takes or gives a password or a token, which cannot be stored to answer a repeated call.`,
		);
	}
	if (isObject(route)) {
		if (
			typeof route.method === "string" &&
			route.method.toLowerCase() === "get"
		) {
			invalid(
				"It is for an operation that changes something: a get can be repeated as it is.",
			);
		}
		if (isObject(route.setCookie) && Object.keys(route.setCookie).length > 0) {
			invalid(
				"The answer is stored, and route.setCookie sends a part of it as a credential.",
			);
		}
	}
	const sensitive = CREDENTIALS.has(generic)
		? undefined
		: (secret ??
			stored
				.flatMap((fields) => Object.entries(fields ?? {}))
				.find(([, field]) => flagOf(field, "sensitive", scope))?.[0]);
	if (sensitive !== undefined) {
		invalid(
			`A digest of the input and the context is stored, and "${sensitive}" is sensitive.`,
		);
	}
}

/** `idempotency` in its canonical form: the units of `retention` in order. */
export function canonicalIdempotency(
	value: unknown,
): IdempotencySpec | undefined {
	if (!isObject(value)) return undefined;
	const { provider, retention } = value;
	return {
		...(provider === undefined ? {} : { provider: provider as string }),
		...(isObject(retention)
			? {
					retention: Object.fromEntries(
						Object.keys(UNITS)
							.filter((unit) => retention[unit] !== undefined)
							.map((unit) => [unit, retention[unit]]),
					),
				}
			: {}),
	};
}

/** The `idempotency` an application declares itself; an inherited one comes back with `extends`. */
export function ownIdempotencyOf(
	description: ApplicationDescription,
): ApplicationDescription["idempotency"] {
	return description.idempotency?.from === description.name
		? description.idempotency
		: undefined;
}

/** The `idempotency` as the spec says it, or why it cannot: its repository is the one it generates. */
export function idempotencySpecOf(
	description: ApplicationDescription,
	{ repository, retention }: NonNullable<ApplicationDescription["idempotency"]>,
): IdempotencySpec | string {
	const provider = description.repositories[repository]?.provider;
	if (provider !== undefined && provider.kind !== "ref") {
		return `The repository "${repository}" of idempotency declares a provider of its own, which "idempotency" cannot name. Declare it in providersOf, or leave it out to use the provider of the application.`;
	}
	return {
		...(provider === undefined
			? {}
			: { provider: (provider as { readonly key: string }).key }),
		...(retention === undefined ? {} : { retention: { ...retention } }),
	};
}
