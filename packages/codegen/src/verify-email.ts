/**
 * The standard use cases of a verified email: `emailVerifyStart`, which a job
 * answers with `emailVerifySend`, `emailVerifyFinish` and `changeEmail`, with
 * the options `verify` of `register` and `verified` of `login` and `oauthCallback`, and
 * `auth.verified` of a sink. The rules are those the core holds at
 * declaration, told before anything is generated.
 */
import {
	checkBodyRoute,
	checkJob,
	checkLinks,
	checkMessage,
	refuseRoute,
} from "./email-link";
import { derivedFromInput, keptOut, makesEntity } from "./input-keys";
import { checkAccountWrite, lifeProblem } from "./password-reset";
import { scopeOfRepository } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { servedBy } from "./team";
import { changeKeysOf } from "./use-case";

type Json = Record<string, unknown>;
type Invalid = (key: string | undefined, message: string) => void;

const PLUGIN = "verifiable";
const KEY = "emailVerifiedAt";
const NAMES = [
	"emailVerifyStart",
	"emailVerifySend",
	"emailVerifyFinish",
	"changeEmail",
];
const DAY = 86_400;

/** Whether `generic` is a use case of a verified email. */
export const isEmailVerify = (generic: unknown): boolean =>
	NAMES.includes(String(generic));

const keepsVerified = (entity: Decl | undefined): boolean =>
	entity?.kind === "entity" &&
	Array.isArray(entity.spec.plugins) &&
	entity.spec.plugins.includes(PLUGIN);

/** No input says that an email is proven. */
function checkInput(
	spec: Json,
	entity: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	if (!entity || !makesEntity(spec) || !keepsVerified(entity)) return;
	if (
		keptOut(spec).includes(KEY) &&
		!derivedFromInput(spec, entity, scope).has(KEY)
	) {
		return;
	}
	invalid(
		"omit",
		`"${KEY}" says that the email of "${entity.name}" is proven, which no input does: leave it out with "omit": ["${KEY}"].`,
	);
}

/** The entity keeps whether its email is proven, and no update gives it another. */
function checkEntity(
	entity: Decl | undefined,
	key: string | undefined,
	invalid: Invalid,
): void {
	if (entity?.kind !== "entity") return;
	if (key !== undefined && !keepsVerified(entity)) {
		invalid(
			key,
			`"${key}" needs the plugin "${PLUGIN}" on the entity "${entity.name}", which adds "${KEY}".`,
		);
	} else if (changeKeysOf(entity).includes("email")) {
		invalid(
			key,
			`"${entity.name}" has "email" in its "change", so an update would give it an email nobody proved to have, and it would stay verified: take it out and use "changeEmail".`,
		);
	}
}

const countsByEmail = (attempts: unknown): attempts is Json =>
	isObject(attempts) &&
	(Array.isArray(attempts.by) ? attempts.by : [attempts.by]).includes("email");

function checkAttempts(
	generic: unknown,
	attempts: unknown,
	invalid: Invalid,
): boolean {
	if (countsByEmail(attempts)) return true;
	invalid(
		"attempts",
		`"${String(generic)}" needs "attempts" by "email" and, when the sink knows it, by the address of the caller: { "max": 5, "window": { "minutes": 15 }, "by": ["email", "context.address"] }.`,
	);
	return false;
}

/** The limit of what a code is guessed with: it has a million values. */
export function checkCeiling(
	{ max, window }: Json,
	takes: string,
	invalid: Invalid,
): void {
	if (
		Number(max) > 10 ||
		lifeProblem(window, Number.POSITIVE_INFINITY, "", 900) !== undefined
	) {
		invalid(
			"attempts",
			`${takes} a "max" of 10 at most in a "window" of 15 minutes at least.`,
		);
	}
}

/** Checks the use cases of a verified email, and the options of `register`, `login` and `create` about it. */
export function checkVerifyEmail(
	{ spec }: Decl,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const { generic } = spec;
	const options = isObject(spec.options) ? spec.options : {};
	checkInput(spec, entity, scope, invalid);
	const lives = (given: Json, longest: number, text: string) =>
		given.expiresIn === undefined
			? undefined
			: lifeProblem(given.expiresIn, longest, text);
	if (
		(generic === "login" || generic === "oauthCallback") &&
		options.verified !== undefined
	) {
		if (options.verified !== true) {
			invalid("verified", '"verified" must be true.');
		} else checkEntity(entity, "verified", invalid);
		return;
	}
	if (generic === "register" && options.verify !== undefined) {
		const { verify } = options;
		if (
			!isObject(verify) ||
			Object.keys(verify).some((key) => key !== "job" && key !== "expiresIn")
		) {
			invalid(
				"verify",
				'"verify" is { "job", "expiresIn"? }: the job that runs "emailVerifySend".',
			);
			return;
		}
		checkEntity(entity, "verify", invalid);
		const problem = lives(verify, 7 * DAY, "7 days");
		if (problem !== undefined) invalid("verify", problem);
		checkJob(spec, verify, scope, (_, message) => invalid("verify", message));
		return;
	}
	if (!isEmailVerify(generic)) return;
	checkEntity(entity, undefined, invalid);
	if (repository?.spec.scope !== undefined) {
		invalid(
			undefined,
			`"${repository.name}" has a "scope", and a message sent by email does not say a tenant: "${String(generic)}" needs a repository without one.`,
		);
	}
	if (options.code !== undefined && options.code !== true) {
		invalid("code", '"code" must be true.');
	}
	const coded = options.code === true;
	if (generic === "emailVerifySend") {
		refuseRoute(spec, invalid);
		checkLinks(generic, "accountLink", options.links, scope, invalid);
		checkMessage(options, scope, invalid, coded ? "{code}" : "{link}");
		if (
			typeof options.noticeText === "string" &&
			/\{(?:link|code)\}/.test(options.noticeText)
		) {
			invalid(
				"noticeText",
				'"noticeText" cannot have {link} nor {code}: the notice goes to the current email, and opens nothing.',
			);
		}
		return;
	}
	checkBodyRoute(spec, invalid);
	if (generic !== "emailVerifyFinish") {
		checkJob(spec, options, scope, invalid);
		if (
			checkAttempts(generic, options.attempts, invalid) &&
			generic === "changeEmail"
		) {
			checkCeiling(
				options.attempts as Json,
				'Each request may send a code: "attempts" of "changeEmail" takes',
				invalid,
			);
		}
		const problem =
			generic === "changeEmail"
				? lives(options, DAY, "1 day")
				: lives(options, 7 * DAY, "7 days");
		if (problem !== undefined) invalid("expiresIn", problem);
		const { owner, attempts } = options;
		const by = isObject(attempts) ? [attempts.by].flat() : [];
		if (isObject(owner) && by.includes(`context.${String(owner.context)}`)) {
			invalid(
				"attempts",
				`"by" names "context.${String(owner.context)}", which "owner" reads as an id: count by the address of the caller.`,
			);
		}
		return;
	}
	checkLinks(generic, "accountLink", options.links, scope, invalid);
	if (!coded) {
		if (options.attempts !== undefined) {
			invalid(
				"attempts",
				'"attempts" limits the guesses of a code, and a link cannot be guessed: give it with "code": true.',
			);
		}
	} else if (checkAttempts(generic, options.attempts, invalid)) {
		checkCeiling(
			options.attempts as Json,
			'A code has a million values: with "code", "attempts" takes',
			invalid,
		);
	}
	checkAccountWrite(String(generic), entity, repository, invalid);
}

/** Checks `auth.verified` of a sink: a repository, with no scope, of an entity with the plugin. */
export function checkVerifiedAuth(
	options: Json,
	path: readonly (string | number)[],
	scope: Scope,
	issues: SpecIssue[],
): void {
	const auth = isObject(options.auth) ? options.auth : {};
	if (!isObject(auth.verified)) return;
	// One the spec does not declare may be given by the hooks of the sink.
	const repository = scope.decls.get(String(auth.verified.repository));
	if (repository?.kind !== "repository") return;
	const invalid = (message: string) =>
		issues.push(
			issue(
				[...path, "auth", "verified", "repository"],
				"invalid_stage_options",
				message,
			),
		);
	const entity = scope.decls.get(String(repository.spec.entity));
	const tenant = scopeOfRepository(repository);
	if (entity?.kind === "entity" && !keepsVerified(entity)) {
		invalid(
			`"${repository.name}" is of "${entity.name}", which lacks the plugin "${PLUGIN}": nothing says whether its email is proven.`,
		);
	} else if (tenant !== undefined) {
		invalid(
			`"${repository.name}" has the scope key "${tenant.key}", and "auth.verified" reads before the call has a tenant: name a repository of the entity without a "scope".`,
		);
	}
}

/**
 * `verified_without_accounts`: an output that serves a use case with
 * `access.verified` and says nowhere who is verified. It fails when it is
 * built, unless the hooks of the sink give an authenticator that says it.
 */
export function unverifiedOutputs(scope: Scope): SpecIssue[] {
	return [...scope.decls.values()].flatMap((output) => {
		if (output.kind !== "output" || output.via !== undefined) return [];
		const asks = [...servedBy(output.spec, scope)].find((name) => {
			const access = scope.decls.get(String(name))?.spec.access;
			return isObject(access) && access.verified === true;
		});
		if (asks === undefined) return [];
		const { pipe } = output.spec;
		return (Array.isArray(pipe) ? pipe : []).flatMap((stage, index) => {
			if (!isObject(stage) || stage.sink === undefined) return [];
			const options = isObject(stage.options) ? stage.options : {};
			const auth = isObject(options.auth) ? options.auth : {};
			if (auth.verified !== undefined) return [];
			return [
				{
					path: ["outputs", output.name, "pipe", index],
					code: "verified_without_accounts",
					message: `The access of "${String(asks)}" asks for a verified email, and this output does not say who has one: name the repository of the accounts in "options.auth.verified" ({ "repository" }), or give an authenticator that says "emailVerified" in the hooks of the sink. Without either, the output fails when it is built.`,
				},
			];
		});
	});
}
