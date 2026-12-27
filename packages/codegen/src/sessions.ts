/**
 * The sessions of `login`: the options `sessions` and `device`, and the
 * standard use cases `sessionList`, `sessionRevoke` and `sessionRevokeAll`.
 * The rules are those the core holds at declaration, told before anything is
 * generated.
 */
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";

type Json = Record<string, unknown>;
type Invalid = (key: string | undefined, message: string) => void;

const OPENS = ["create", "findById", "increment", "delete"];
const ENDS = ["findMany", "delete"];

/** What the option `sessions` of `generic` calls: a new password only ends them. */
export const sessionActionsOf = (generic: unknown): readonly string[] =>
	generic === "changePassword" || generic === "passwordResetFinish"
		? ENDS
		: OPENS;

/** What opens a session, which is kept for a refresh token. */
const OPENERS = ["login", "emailLinkFinish", "oauthCallback", "loginVerify"];

const NAMES = ["sessionList", "sessionRevoke", "sessionRevokeAll"];
const PATH = /^context\.([A-Za-z_][A-Za-z0-9_]*)$/;

const has = (list: unknown, item: string): boolean =>
	Array.isArray(list) && list.includes(item);

/** The entity of the repository `name`, when both are declared. */
function entityOf(name: unknown, scope: Scope): Decl | undefined {
	const named = scope.decls.get(String(name));
	const entity =
		named?.kind === "repository"
			? scope.decls.get(String(named.spec.entity))
			: undefined;
	return entity?.kind === "entity" ? entity : undefined;
}

/** Checks the option `sessions` of `generic`. */
function checkRepository(
	generic: unknown,
	sessions: unknown,
	scope: Scope,
	invalid: Invalid,
): void {
	const named =
		typeof sessions === "string" ? scope.decls.get(sessions) : undefined;
	if (named?.kind !== "repository") {
		invalid(
			"sessions",
			'"sessions" must name a declared repository of an entity with the plugin "session".',
		);
		return;
	}
	const entity = entityOf(sessions, scope);
	if (entity && !has(entity.spec.plugins, "session")) {
		invalid(
			"sessions",
			`"sessions" names "${named.name}", whose entity "${entity.name}" lacks the plugin "session".`,
		);
		return;
	}
	const missing = sessionActionsOf(generic).filter(
		(action) => !has(named.spec.actions, action),
	);
	if (missing.length > 0) {
		invalid(
			"sessions",
			`"sessions" names "${named.name}", which lacks the action ${missing.map((action) => `"${action}"`).join(", ")}.`,
		);
	}
}

/** Whether an account of one entity may have the id of one of the other: a UUID is of no other account, nor a number. */
function mayShareIds(one: Decl, other: Decl): boolean {
	const kinds = [one, other].map(({ spec }) =>
		spec.id === "key" ? "key" : spec.id === "serial" ? "serial" : "uuid",
	);
	return kinds.includes("key") || !kinds.includes("uuid");
}

/** Checks that no other entity of accounts whose ids may be the same keeps its sessions with those of `accounts`: one holds only the id. */
function checkAccounts(
	accounts: Decl,
	sessions: unknown,
	scope: Scope,
	invalid: Invalid,
): void {
	const rows = entityOf(sessions, scope);
	if (rows === undefined) return;
	for (const other of scope.decls.values()) {
		if (other.kind !== "useCase" || !isObject(other.spec.options)) continue;
		const theirs = entityOf(other.spec.repository, scope);
		if (theirs === undefined || theirs === accounts) continue;
		if (entityOf(other.spec.options.sessions, scope) !== rows) continue;
		if (!mayShareIds(accounts, theirs)) continue;
		invalid(
			"sessions",
			`"${rows.name}" keeps the sessions of "${other.name}", which is of another entity of accounts, whose ids may be the same: give them an entity each.`,
		);
		return;
	}
}

/** Checks the option `device`, kept in the session. */
function checkDevice(
	{ device, sessions }: Json,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const paths = isObject(device) ? Object.entries(device) : [];
	if (
		paths.length === 0 ||
		paths.some(
			([key, path]) =>
				(key !== "label" && key !== "address") ||
				typeof path !== "string" ||
				!PATH.test(path),
		)
	) {
		invalid(
			"device",
			'"device" is { "label"?, "address"? }, each "context.<key>": the context key that holds the user agent, or the address, of the caller.',
		);
		return;
	}
	if (sessions === undefined) {
		invalid("device", '"device" is kept in the session: it needs "sessions".');
		return;
	}
	const entity = entityOf(sessions, scope);
	if (entity && !has(entity.spec.plugins, "sessionDevice")) {
		invalid(
			"device",
			`"device" needs the plugin "sessionDevice" in "${entity.name}", which adds "label" and "address".`,
		);
	}
	const held = repository?.spec.scope;
	const tenant = isObject(held) ? held.context : undefined;
	if (paths.some(([, path]) => path === `context.${String(tenant)}`)) {
		invalid(
			"device",
			`"device" names "context.${String(tenant)}", the tenant of the repository.`,
		);
	}
}

/** Checks the use cases of the sessions of the caller, and the options `sessions` and `device` of the others. */
export function checkSessions(
	{ generic, options: given }: Json,
	known: readonly string[],
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const options = isObject(given) ? given : {};
	if (options.sessions !== undefined && known.includes("sessions")) {
		checkRepository(generic, options.sessions, scope, invalid);
		if (entity?.kind === "entity") {
			checkAccounts(entity, options.sessions, scope, invalid);
		}
		if (
			OPENERS.includes(String(generic)) &&
			!(isObject(options.token) && options.token.refresh !== undefined)
		) {
			invalid(
				"token",
				'"sessions" keeps a session for each refresh token: "token" needs "refresh": { "expiresIn": 2592000 }.',
			);
		}
		const claims = isObject(options.token) ? options.token.claims : undefined;
		if (isObject(claims) && Object.hasOwn(claims, "sid")) {
			invalid(
				"token",
				'"claims" cannot name "sid" with "sessions": the tokens carry their session in it.',
			);
		}
	}
	const { token } = options;
	if (
		isObject(token) &&
		token.versionFrom !== undefined &&
		isObject(token.claims) &&
		Object.hasOwn(token.claims, "ver")
	) {
		invalid(
			"token",
			'"claims" cannot name "ver" with "versionFrom": the tokens carry the token version in it.',
		);
	}
	if (options.device !== undefined && known.includes("device")) {
		checkDevice(options, repository, scope, invalid);
	}
	if (
		options.owner === undefined &&
		(generic === "changeEmail" ||
			(generic === "changePassword" && options.attempts !== undefined))
	) {
		invalid(
			"owner",
			`"${generic}" counts the wrong passwords of an account, whose id comes from the input: it needs "owner": { "key": "id", "context": "userId" }, or anyone could use up the attempts of someone else.`,
		);
	}
	if (!NAMES.includes(String(generic))) return;
	const { owner } = options;
	if (!isObject(owner) || owner.key !== "subject") {
		invalid(
			"owner",
			`"${String(generic)}" needs "owner": { "key": "subject", "context": "userId" }: the context key that holds the id of the caller, whose sessions alone it reaches.`,
		);
	}
	if (
		generic === "sessionList" &&
		entity?.kind === "entity" &&
		entity.spec.expires === undefined
	) {
		invalid(
			undefined,
			`"${entity.name}" must have "expires", e.g. { "after": { "days": 30 } }: a session that never ends would stay in the list after its refresh token expired.`,
		);
	}
}
