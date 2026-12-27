/**
 * The second factor of an account: the option `factors` of `login`,
 * `emailLinkFinish` and `oauthCallback`, and the standard use cases `loginVerify`, `totpStart`,
 * `totpConfirm`, `totpStop` and `totpRecovery`. The rules are those the core
 * holds at declaration, told before anything is generated.
 */
import { checkBodyRoute } from "./email-link";
import { fieldsOfDecl } from "./graph";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import { checkCeiling } from "./verify-email";

type Json = Record<string, unknown>;
type Invalid = (key: string | undefined, message: string) => void;

const PLUGIN = "secondFactor";
const CHANGE = ["findBySubject", "update"];

/** What the repository of the option `factors` must declare, by the use case that calls it. */
const FACTOR_ACTIONS: Readonly<Record<string, readonly string[]>> = {
	login: CHANGE,
	emailLinkFinish: CHANGE,
	oauthCallback: CHANGE,
	loginVerify: ["findByChallenge", "update"],
	totpStart: ["findBySubject", "create", "update"],
	totpConfirm: CHANGE,
	totpStop: CHANGE,
	totpRecovery: CHANGE,
};

export const factorActionsOf = (generic: unknown): readonly string[] =>
	Object.hasOwn(FACTOR_ACTIONS, String(generic))
		? (FACTOR_ACTIONS[String(generic)] ?? [])
		: [];

/** What gives a challenge, or takes one. */
const CHALLENGES = ["login", "emailLinkFinish", "oauthCallback", "loginVerify"];
const NAMES = [
	"loginVerify",
	"totpStart",
	"totpConfirm",
	"totpStop",
	"totpRecovery",
];

/** Whether `generic` counts the codes of a second factor, by account. */
export const countsCodes = (generic: unknown): boolean =>
	NAMES.includes(String(generic));

const has = (list: unknown, item: string): boolean =>
	Array.isArray(list) && list.includes(item);
const optionsOf = ({ options }: Json): Json =>
	isObject(options) ? options : {};

/** Checks the repository the option `factors` names. */
function checkRepository(
	generic: unknown,
	factors: unknown,
	scope: Scope,
	invalid: Invalid,
): void {
	const named =
		typeof factors === "string" ? scope.decls.get(factors) : undefined;
	if (named?.kind !== "repository") {
		invalid(
			"factors",
			`"factors" must name a declared repository of an entity with the plugin "${PLUGIN}".`,
		);
		return;
	}
	const entity = scope.decls.get(String(named.spec.entity));
	if (entity?.kind === "entity" && !has(entity.spec.plugins, PLUGIN)) {
		invalid(
			"factors",
			`"factors" names "${named.name}", whose entity "${entity.name}" lacks the plugin "${PLUGIN}".`,
		);
		return;
	}
	if (named.spec.scope !== undefined || entity?.spec.expires !== undefined) {
		invalid(
			"factors",
			`"factors" names "${named.name}", which cannot have a "scope", nor an entity with "expires": a row that is not found would sign in without the second factor.`,
		);
		return;
	}
	if (entity?.kind === "entity" && entity.spec.versioned !== true) {
		invalid(
			"factors",
			`"factors" names "${named.name}", whose entity "${entity.name}" must be versioned ("versioned": true), so that a code is used once.`,
		);
		return;
	}
	const extra = Object.entries(
		(entity?.kind === "entity" && fieldsOfDecl(entity)) || {},
	)
		.filter(
			([key, field]) =>
				isObject(entity?.spec.fields) &&
				Object.hasOwn(entity.spec.fields, key) &&
				field.optional !== true &&
				field.kind !== "sequence",
		)
		.map(([key]) => `"${key}"`);
	if (extra.length > 0) {
		invalid(
			"factors",
			`"factors" names "${named.name}", whose entity "${entity?.name}" requires ${extra.join(", ")}, which nothing gives: make it optional.`,
		);
		return;
	}
	// Left out, the actions are derived.
	if (named.spec.actions === undefined) return;
	const missing = factorActionsOf(generic).filter(
		(action) => !has(named.spec.actions, action),
	);
	if (missing.length > 0) {
		invalid(
			"factors",
			`"factors" names "${named.name}", which lacks the action ${missing.map((action) => `"${action}"`).join(", ")}.`,
		);
	}
}

/**
 * Checks that every use case that signs in to the entity asks for the same
 * second factor: one that did not would pass it by. It is told on the one
 * without it, or on this one when that is inherited.
 */
function checkDoors(
	{ name, spec }: Decl,
	entity: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const { factors, token } = optionsOf(spec);
	const entityOf = (given: unknown) =>
		typeof given === "string"
			? (scope.decls.get(given)?.spec.entity ?? given)
			: undefined;
	const versionOf = (given: unknown) =>
		isObject(given) ? given.versionFrom : undefined;
	for (const other of scope.decls.values()) {
		if (other.name === name || other.kind !== "useCase") continue;
		if (factorActionsOf(other.spec.generic).length === 0) continue;
		const theirs = optionsOf(other.spec);
		const repository = scope.decls.get(String(other.spec.repository));
		if (scope.decls.get(String(repository?.spec.entity)) !== entity) {
			const rows = entityOf(factors);
			if (rows === undefined || entityOf(theirs.factors) !== rows) continue;
			invalid(
				"factors",
				`"${String(rows)}" keeps the second factors of "${other.name}", which is of another entity of accounts, whose ids may be the same: give them an entity each.`,
			);
			return;
		}
		if (entityOf(theirs.factors) !== entityOf(factors)) {
			if (factors !== undefined && other.via === undefined) continue;
			const [open, kept] =
				factors === undefined ? [name, other.name] : [other.name, name];
			invalid(
				"factors",
				`"${open}" does not have the "factors" of "${kept}": give both the same, or "${open}" would sign in without the second factor.`,
			);
			return;
		}
		if (
			factors !== undefined &&
			CHALLENGES.includes(String(spec.generic)) &&
			CHALLENGES.includes(String(other.spec.generic)) &&
			versionOf(token) !== versionOf(theirs.token)
		) {
			invalid(
				"token",
				`"${name}" and "${other.name}" must have the same "versionFrom" in "token": a challenge is bound to the token version.`,
			);
			return;
		}
	}
}

/** Checks the use cases of a second factor, and the option `factors` of the others. */
export function checkSecondFactor(
	decl: Decl,
	entity: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const { spec } = decl;
	const { generic } = spec;
	if (factorActionsOf(generic).length === 0) return;
	const options = optionsOf(spec);
	const own = countsCodes(generic);
	if (own || options.factors !== undefined) {
		checkRepository(generic, options.factors, scope, invalid);
	}
	if (entity?.kind === "entity") checkDoors(decl, entity, scope, invalid);
	if (!own) return;
	checkBodyRoute(spec, invalid);
	if (options.attempts === undefined) {
		invalid(
			"attempts",
			`"${String(generic)}" needs "attempts", the tries of a code, which are counted by account: { "max": 5, "window": { "minutes": 15 } }.`,
		);
	} else if (isObject(options.attempts)) {
		checkCeiling(
			options.attempts,
			'A code has a million values: "attempts" takes',
			invalid,
		);
	}
	if (generic === "loginVerify") return;
	const { owner, issuer } = options;
	if (!isObject(owner) || owner.key !== "id") {
		invalid(
			"owner",
			`"${String(generic)}" needs "owner": { "key": "id", "context": "userId" }: the context key that holds the id of the caller, whose second factor alone it reaches.`,
		);
	}
	if (
		generic === "totpStart" &&
		(typeof issuer !== "string" || issuer.trim() === "" || issuer.includes(":"))
	) {
		invalid(
			"issuer",
			'"issuer" must be the name of the application that the app with the codes shows, without a colon.',
		);
	}
}
