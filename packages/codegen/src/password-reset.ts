/**
 * The standard use cases of a forgotten password: `passwordResetStart`, which
 * a job answers with `passwordResetSend`, and `passwordResetFinish`. The rules
 * are those the core holds at declaration, told before anything is generated.
 */
import { durationProblem } from "./delivery";
import {
	checkBodyRoute,
	checkJob,
	checkLinks,
	checkMessage,
	refuseRoute,
} from "./email-link";
import { fieldsOfDecl } from "./graph";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import { changeKeysOf, sensitiveKeysOf } from "./use-case";

type Json = Record<string, unknown>;
type Invalid = (key: string | undefined, message: string) => void;

const NAMES = [
	"passwordResetStart",
	"passwordResetSend",
	"passwordResetFinish",
];

/** Whether `generic` is a use case of a password reset. */
export const isPasswordReset = (generic: unknown): boolean =>
	NAMES.includes(String(generic));

const UNITS: Readonly<Record<string, number>> = {
	days: 86_400,
	hours: 3_600,
	minutes: 60,
	seconds: 1,
};

/** Why `expiresIn` is not a duration from `shortest` to `longest` seconds, or `undefined`. */
export function lifeProblem(
	expiresIn: unknown,
	longest: number,
	text: string,
	shortest = 60,
): string | undefined {
	const problem = durationProblem(expiresIn, '{ "minutes": 15 }');
	if (problem !== undefined) return problem;
	const seconds = Object.entries(expiresIn as Record<string, number>).reduce(
		(sum, [unit, amount]) => sum + amount * (UNITS[unit] ?? 0),
		0,
	);
	return seconds < shortest || seconds > longest
		? `"expiresIn" must be from 1 minute to ${text}.`
		: undefined;
}

/**
 * The entity whose account a link writes is versioned, and its repository has
 * an action that writes only the account as it was read.
 */
export function checkAccountWrite(
	generic: string,
	entity: Decl | undefined,
	repository: Decl | undefined,
	invalid: Invalid,
): void {
	if (entity?.kind === "entity" && entity.spec.versioned !== true) {
		invalid(
			undefined,
			`"${generic}" needs a versioned entity: give "${entity.name}" "versioned": true, so that another write of the account that is in progress does not undo this one.`,
		);
	}
	const { actions } = repository?.spec ?? {};
	if (
		Array.isArray(actions) &&
		!actions.includes("patch") &&
		!actions.includes("update")
	) {
		invalid(
			undefined,
			`"${generic}" needs the action "patch" or "update" in "${repository?.name}": the account is written only if it is as it was read.`,
		);
	}
}

/** The use cases that give refresh tokens. */
const ISSUERS = [
	"login",
	"refresh",
	"emailLinkFinish",
	"oauthCallback",
	"loginVerify",
];

/** The token version key of `options.token`, if it names one. */
const versionKeyOf = ({ options }: Json): unknown =>
	isObject(options) && isObject(options.token)
		? options.token.versionFrom
		: undefined;

/**
 * A refresh token of the entity that does not carry the token version a reset
 * adds 1 to would outlive it. Told on the reset.
 */
function checkIssuers(
	{ spec }: Decl,
	entity: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const version = versionKeyOf(spec);
	for (const { kind, name, spec: other } of scope.decls.values()) {
		if (kind !== "useCase" || !ISSUERS.includes(String(other.generic))) {
			continue;
		}
		const repository = scope.decls.get(String(other.repository));
		if (scope.decls.get(String(repository?.spec.entity)) !== entity) continue;
		const { token } = isObject(other.options) ? other.options : {};
		if (!isObject(token) || token.refresh === undefined) continue;
		if (token.versionFrom === version) continue;
		invalid(
			"token",
			`The refresh tokens of "${name}" do not carry "${String(version)}", so they would outlive the reset: give both the same "versionFrom" in "token".`,
		);
		return;
	}
}

/** The token version is a key of the entity only the use cases write. */
function checkVersionKey(
	key: string,
	entity: Decl,
	scope: Scope,
	invalid: Invalid,
): void {
	const field = fieldsOfDecl(entity)?.[key];
	if (
		field === undefined ||
		field.optional === true ||
		!changeKeysOf(entity).includes(key) ||
		!sensitiveKeysOf(entity, scope).has(key)
	) {
		invalid(
			"token",
			`token.versionFrom "${key}" must name a required "integer" field of "${entity.name}" that is in its "change" and in its "sensitive".`,
		);
	}
}

/** Checks the options and the route of a use case of a password reset. */
export function checkPasswordReset(
	decl: Decl,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const { spec } = decl;
	const { generic } = spec;
	if (!isPasswordReset(generic)) return;
	const options = isObject(spec.options) ? spec.options : {};
	if (repository?.spec.scope !== undefined) {
		invalid(
			undefined,
			`"${repository.name}" has a "scope", and a link sent by email does not say a tenant: "${String(generic)}" needs a repository without one.`,
		);
	}
	if (generic === "passwordResetSend") {
		refuseRoute(spec, invalid);
		checkLinks(generic, "accountLink", options.links, scope, invalid);
		checkMessage(options, scope, invalid);
		if (
			typeof options.noticeText === "string" &&
			options.noticeText.includes("{link}")
		) {
			invalid(
				"noticeText",
				'"noticeText" cannot have {link}: the notice says that the password changed, and opens nothing.',
			);
		}
		return;
	}
	checkBodyRoute(spec, invalid);
	checkJob(spec, options, scope, invalid);
	if (generic === "passwordResetStart") {
		const { expiresIn, attempts } = options;
		const problem =
			expiresIn === undefined
				? undefined
				: lifeProblem(expiresIn, 3_600, "1 hour");
		if (problem !== undefined) invalid("expiresIn", problem);
		const by = isObject(attempts) ? attempts.by : undefined;
		if (!(Array.isArray(by) ? by : [by]).includes("email")) {
			invalid(
				"attempts",
				'"passwordResetStart" needs "attempts" by "email" and, when the sink knows it, by the address of the caller: { "max": 5, "window": { "minutes": 15 }, "by": ["email", "context.address"] }.',
			);
		}
		return;
	}
	checkLinks(String(generic), "accountLink", options.links, scope, invalid);
	if (typeof versionKeyOf(spec) !== "string") {
		invalid(
			"token",
			'"passwordResetFinish" needs "token" with "versionFrom", as "login" has it: { "versionFrom": "sessionVersion" }. The sessions opened before a reset end with it.',
		);
	} else if (entity !== undefined) {
		checkVersionKey(String(versionKeyOf(spec)), entity, scope, invalid);
		checkIssuers(decl, entity, scope, invalid);
	}
	checkAccountWrite(String(generic), entity, repository, invalid);
}
