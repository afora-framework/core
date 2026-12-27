/**
 * The keys of an API: the standard use cases `apiKeyCreate` and
 * `apiKeyRevoke`, and the `auth.apiKey` of a sink. The rules are those the
 * core holds at declaration, told before anything is generated.
 */
import { type HttpOptions, httpOptionsIssue } from "@afora/core/adapters";
import { cappedDurationProblem } from "./delivery";
import { fieldsOfDecl } from "./graph";
import { isScalarField } from "./model";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { givesPlanScopes, PLAN_SCOPE } from "./team-warnings";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

const PLUGIN = "apiKey";
/** The keys of the plugin, which only these use cases write. */
const KEYS = [
	"digest",
	"prefix",
	"scopes",
	"createdBy",
	"expiresAt",
	"revokedAt",
];
/** A word, as the core takes it. */
const PREFIX = /^[A-Za-z](?:[A-Za-z0-9_]{0,30}[A-Za-z0-9])?$/;

const SECONDS: Json = { days: 86_400, hours: 3600, minutes: 60, seconds: 1 };
const secondsOf = (duration: Json): number =>
	Object.entries(duration).reduce(
		(sum, [unit, amount]) => sum + Number(amount) * Number(SECONDS[unit]),
		0,
	);

/** The other standard use cases that make an entity from an input. */
const MAKERS: ReadonlySet<unknown> = new Set([
	"create",
	"register",
	"teamCreate",
]);

const listOf = (value: unknown): unknown[] =>
	Array.isArray(value) ? value : [];

/** The keys `apiKeyCreate` gives the entity itself, which no input takes. */
export const keysOfApiKey = ({ generic }: Json): readonly string[] =>
	generic === "apiKeyCreate" ? KEYS : [];

const AUTH_READS = {
	check: "findById",
	apiKey: "findById",
	team: "findMany",
	verified: "findById",
} as const;

/** Each option of the `auth` of a sink that names a repository it reads, and that name. */
export function repositoriesOfAuth(auth: unknown): {
	readonly option: keyof typeof AUTH_READS;
	readonly repository: string;
	/** The action it is read with. */
	readonly action: "findById" | "findMany";
}[] {
	if (!isObject(auth)) return [];
	return (["check", "apiKey", "team", "verified"] as const).flatMap(
		(option) => {
			const held = auth[option];
			return isObject(held) && typeof held.repository === "string"
				? [{ option, repository: held.repository, action: AUTH_READS[option] }]
				: [];
		},
	);
}

/** Checks the use cases of an entity with the plugin `apiKey`. */
export function checkApiKey(
	spec: Json,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const { generic } = spec;
	if (entity?.kind !== "entity") return;
	const keeps = listOf(entity.spec.plugins).includes(PLUGIN);
	if (MAKERS.has(generic) && keeps) {
		invalid(
			undefined,
			`"${entity.name}" is an API key, whose digest and scopes no input may give: use "apiKeyCreate".`,
		);
	}
	if (generic !== "apiKeyCreate" && generic !== "apiKeyRevoke") return;
	if (keeps && entity.spec.versioned !== true) {
		invalid(
			undefined,
			`"${entity.name}" must be versioned ("versioned": true), so that no other write undoes a revocation.`,
		);
	}
	const held = repository?.spec.scope;
	const tenant = isObject(held) ? held.key : undefined;
	if (tenant !== undefined && listOf(entity.spec.change).includes(tenant)) {
		invalid(
			undefined,
			`"${String(tenant)}" cannot be in the "change" of "${entity.name}": an update would change what a key may do.`,
		);
	}
	if (generic === "apiKeyCreate") checkCreate(spec, scope, invalid);
}

function checkCreate(
	spec: Json,
	declared: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const { access, idempotent } = spec;
	const options = isObject(spec.options) ? spec.options : {};
	if (!isObject(access) || access.public === true) {
		invalid(
			undefined,
			'"apiKeyCreate" needs an "access" that asks for a caller, e.g. { "scopes": ["keys:manage"] }: a key gets only scopes its caller holds.',
		);
	}
	if (idempotent === true) {
		invalid(
			undefined,
			'"idempotent" stores the answer, and that of "apiKeyCreate" holds the key: it cannot be idempotent.',
		);
	}
	const { scopes, prefix, maxLife } = options;
	if (
		!Array.isArray(scopes) ||
		scopes.length === 0 ||
		new Set(scopes).size !== scopes.length ||
		!scopes.every(
			(scope) => typeof scope === "string" && /^[^\s\p{Cc}]+$/u.test(scope),
		)
	) {
		invalid(
			"scopes",
			'"scopes" must list the scopes a key may be asked for, each once and without a space, e.g. ["posts:read"].',
		);
	}
	const planned = listOf(scopes).find(
		(scope) => typeof scope === "string" && scope.startsWith(PLAN_SCOPE),
	);
	if (planned !== undefined && givesPlanScopes(declared)) {
		invalid(
			"scopes",
			`"${String(planned)}" comes from the plan of the team, and a key would keep it after a change of plan: leave it out. A key has the scopes of the plan of its team where "auth.team" reads it.`,
		);
	}
	if (
		prefix !== undefined &&
		!(typeof prefix === "string" && PREFIX.test(prefix))
	) {
		invalid(
			"prefix",
			'"prefix" must be 1 to 32 letters, digits or "_", starting with a letter and not ending with "_", e.g. "acme_live".',
		);
	}
	if (maxLife !== undefined) {
		const problem =
			cappedDurationProblem(maxLife) ??
			(secondsOf(maxLife as Json) < 1
				? '"maxLife" must be 1 second or more, e.g. { "days": 90 }.'
				: undefined);
		if (problem !== undefined) invalid("maxLife", problem);
	}
	if (options.as === "key") {
		invalid(
			"as",
			'"as" cannot be "key", which is the key itself in the response.',
		);
	}
	const owner = isObject(options.owner) ? options.owner.key : undefined;
	if (KEYS.includes(String(owner))) {
		invalid(
			"owner",
			`owner.key "${String(owner)}" is one that "apiKeyCreate" gives the key itself.`,
		);
	}
	for (const option of ["omit", "values"]) {
		const given = options[option];
		const names = isObject(given) ? Object.keys(given) : listOf(given);
		const own = names.find((key) => KEYS.includes(String(key)));
		if (own !== undefined) {
			invalid(
				option,
				`"${option}" names "${String(own)}", which "apiKeyCreate" gives the key itself.`,
			);
		}
	}
}

/** The sinks whose `auth` is that of the core. */
const HTTP_SINKS: readonly unknown[] = ["hono", "fastify", "express", "elysia"];

/** Checks the form of the `auth` of an HTTP sink, as the core does when the output is built. */
export function checkAuthShape(
	sink: unknown,
	{ auth }: Json,
	path: Path,
	issues: SpecIssue[],
): void {
	if (auth === undefined || !HTTP_SINKS.includes(sink)) return;
	const refused = (value: unknown, ...at: string[]): boolean => {
		const message = httpOptionsIssue(
			{ auth: value } as HttpOptions,
			String(sink),
		);
		if (message !== undefined) {
			issues.push(
				issue([...path, "auth", ...at], "invalid_stage_options", message),
			);
		}
		return message !== undefined;
	};
	// Each option alone first, so that the issue is at its place.
	const jwt = { secret: { env: "SECRET" } };
	const given = isObject(auth) ? auth : {};
	const parts = [
		["jwt", { jwt: given.jwt }],
		["apiKey", { apiKey: given.apiKey }],
		["check", { jwt, check: given.check }],
		["team", { team: given.team }],
		["verified", { verified: given.verified }],
	] as const;
	const wrong = parts.filter(
		([key, part]) => given[key] !== undefined && refused(part, key),
	);
	if (wrong.length === 0) refused(auth);
}

/**
 * Checks `auth.apiKey` of a sink: a repository of API keys without a scope,
 * since a key is read before the call has a tenant, and the key of the tenant
 * when a scoped repository of the entity makes them.
 */
export function checkApiKeyAuth(
	options: Json,
	path: Path,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const auth = isObject(options.auth) ? options.auth : {};
	const { apiKey } = auth;
	if (!isObject(apiKey)) return;
	const invalid = (key: string, message: string) => {
		issues.push(
			issue([...path, "auth", "apiKey", key], "invalid_stage_options", message),
		);
	};
	const repository = scope.decls.get(String(apiKey.repository));
	// One the spec does not declare may be given by the hooks of the sink.
	if (repository?.kind !== "repository") return;
	const entity = scope.decls.get(String(repository.spec.entity));
	if (entity?.kind !== "entity") return;
	if (!listOf(entity.spec.plugins).includes(PLUGIN)) {
		invalid(
			"repository",
			`"${repository.name}" is of "${entity.name}", which lacks the plugin "${PLUGIN}".`,
		);
		return;
	}
	const { scope: held } = repository.spec;
	if (isObject(held)) {
		invalid(
			"repository",
			`"${repository.name}" has the scope key "${String(held.key)}", and a key is read before the call has a tenant: name a repository of "${entity.name}" without a "scope", and "tenant": "${String(held.key)}".`,
		);
		return;
	}
	const belongs = [...scope.decls.values()].flatMap(({ kind, spec }) =>
		kind === "repository" &&
		isObject(spec.scope) &&
		scope.decls.get(String(spec.entity)) === entity
			? [spec.scope.key]
			: [],
	)[0];
	if (belongs !== undefined && apiKey.tenant !== belongs) {
		invalid(
			"tenant",
			`The keys of "${entity.name}" belong to a tenant: "tenant" must be "${String(belongs)}", or a key would hold its scopes in every tenant.`,
		);
		return;
	}
	const fields = fieldsOfDecl(entity);
	if (apiKey.tenant === undefined || fields === undefined) return;
	const name = String(apiKey.tenant);
	const field = Object.hasOwn(fields, name) ? fields[name] : undefined;
	if (field === undefined || !isScalarField(field, scope)) {
		invalid(
			"tenant",
			`"${name}" is not a key of "${entity.name}" with one value.`,
		);
	} else if (listOf(entity.spec.change).includes(name)) {
		invalid(
			"tenant",
			`"${name}" is in the "change" of "${entity.name}": an update would move a key to another tenant.`,
		);
	}
}
