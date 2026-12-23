/**
 * The standard use cases of who is invited to a team (`docs/teams.md` of
 * `@afora/core`): `teamInvite`, `teamInviteSend`, `teamInvitations` and
 * `teamJoin`. What they share with the others of a team is in `team.ts`.
 */
import { pluginKeyTypesOf } from "./catalog";
import {
	checkBodyRoute,
	checkJob,
	checkMessage,
	refuseRoute,
} from "./email-link";
import { fieldsOfDecl, rootOf } from "./graph";
import { PLACEHOLDER } from "./invite-message";
import type { Field } from "./model";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { entityOf, stringsOf } from "./team";
import { entityKeysOf, sensitiveKeysOf } from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Invalid = (key: string | undefined, message: string) => void;

/** Checks the options and the route of a use case of an invitation. */
export function checkInvitation(
	spec: Record<string, unknown>,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const options = isObject(spec.options) ? spec.options : {};
	const declared = scope.teams.get(String(options.team))?.spec;
	const team = isObject(declared) ? declared : {};
	switch (spec.generic) {
		case "teamInvite": {
			const { expiresIn } = options;
			if (
				expiresIn !== undefined &&
				!(
					Number.isInteger(expiresIn) &&
					Number(expiresIn) >= 3600 &&
					Number(expiresIn) <= 2_592_000
				)
			) {
				invalid(
					"expiresIn",
					'"expiresIn" must be a whole number of seconds from 3600 to 2592000.',
				);
			}
			checkJob(spec, options, scope, invalid);
			return;
		}
		case "teamInviteSend":
			refuseRoute(spec, invalid);
			checkMessage(options, scope, invalid);
			checkPlaceholders(
				options,
				entity,
				entityOf(team.accounts, scope),
				scope,
				invalid,
			);
			return;
		case "teamJoin":
			checkBodyRoute(spec, invalid);
			checkAccounts(team, scope, invalid);
			return;
		case "teamInvitations":
			checkAccounts(team, scope, invalid);
			if (team.invitations !== undefined && team.verified === undefined) {
				invalid(
					"team",
					`The team "${String(options.team)}" has no "verified": anyone may sign up with the email of someone else, and would see their invitations.`,
				);
			}
			checkShown(options.show, entity, repository, scope, invalid);
			checkPages(team.invitations, scope, invalid);
	}
}

/** `teamInvitations` reads the invitations in pages. */
function checkPages(name: unknown, scope: Scope, invalid: Invalid): void {
	const repository =
		typeof name === "string" ? scope.decls.get(name) : undefined;
	if (repository?.kind !== "repository") return;
	const { actions } = repository.spec;
	if (Array.isArray(actions) && !actions.includes("findCursor")) {
		invalid(
			"team",
			`"${name}", the "invitations" of the team, needs the action "findCursor", which gives them in pages.`,
		);
	}
}

/** The accounts of a team with invitations are told apart by their email. */
function checkAccounts(
	{ accounts, invitations }: Readonly<Record<string, unknown>>,
	scope: Scope,
	invalid: Invalid,
): void {
	const entity = entityOf(accounts, scope);
	if (entity === undefined || invitations === undefined) return;
	// The plugin gives the same key, unique.
	if (stringsOf(entity.spec.plugins).includes("authenticatable")) return;
	const email = fieldsOfDecl(entity)?.email;
	if (
		email?.kind === "type" &&
		email.type === "email" &&
		email.optional !== true &&
		stringsOf(entity.spec.unique).includes("email")
	) {
		return;
	}
	invalid(
		"team",
		`"${entity.name}", the entity of its accounts, needs a required key "email" of type "email", listed in "unique": it says whose an invitation is.`,
	);
}

/** Whether a field holds one value of a property, and not a list, an object or an entity. */
const holdsValue = (field: Field | undefined, scope: Scope): boolean =>
	field === undefined ||
	field.kind === "sequence" ||
	(field.kind === "enum" && field.list === undefined) ||
	(field.kind === "type" &&
		field.list === undefined &&
		(!/^[A-Z]/.test(field.type) ||
			scope.decls.get(field.type)?.kind === "property"));

/** Why who is invited cannot be shown `key` of `entity`, if so. */
function wrongWith(
	key: string,
	entity: Decl,
	scope: Scope,
): "unknown" | "hidden" | undefined {
	if (!entityKeysOf(entity).includes(key)) return "unknown";
	const isList = stringsOf(entity.spec.plugins).some((name) =>
		pluginKeyTypesOf(name)[key]?.endsWith("[]"),
	);
	return sensitiveKeysOf(entity, scope).has(key) ||
		isList ||
		!holdsValue(fieldsOfDecl(entity)?.[key], scope)
		? "hidden"
		: undefined;
}

/** Whether `key` holds a URL, of `url` or of a property declared over it. */
function holdsUrl(key: string, entity: Decl, scope: Scope): boolean {
	const field = fieldsOfDecl(entity)?.[key];
	if (field?.kind !== "type") return false;
	const root = rootOf(field.type, scope);
	return root?.kind === "std" && root.info.name === "url";
}

/** The placeholders of the message, each a key the team or its accounts have. */
function checkPlaceholders(
	options: Json,
	team: Decl | undefined,
	accounts: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	for (const option of ["subject", "text"]) {
		const value = options[option];
		if (typeof value !== "string") continue;
		for (const [all, word, key] of value.matchAll(PLACEHOLDER)) {
			if (key === undefined && word === "role") continue;
			if (key === undefined && word === "link") {
				if (option === "subject") {
					invalid(option, '"subject" cannot have {link}: it is a secret.');
				}
				continue;
			}
			if (key === undefined || (word !== "team" && word !== "inviter")) {
				invalid(
					option,
					`${all} is none of {link} (in "text"), {role}, {team.<key>} and {inviter.<key>}.`,
				);
				continue;
			}
			const entity = word === "team" ? team : accounts;
			const wrong = entity && wrongWith(key, entity, scope);
			if (wrong === "unknown") {
				invalid(option, `${all}: "${key}" is not a key of "${entity?.name}".`);
			} else if (wrong === "hidden") {
				invalid(
					option,
					`${all} is read by who is invited: name a key that holds a value and is not in "sensitive".`,
				);
			} else if (entity !== undefined && holdsUrl(key, entity, scope)) {
				invalid(
					option,
					`${all} is a URL, which a message shows broken so that no value becomes a link: leave it out.`,
				);
			}
		}
	}
}

function checkShown(
	show: unknown,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	if (show === undefined) return;
	if (!Array.isArray(show) || stringsOf(show).length !== show.length) {
		invalid("show", '"show" must be a list of keys of the team.');
		return;
	}
	if (entity !== undefined) {
		for (const key of show as string[]) {
			const wrong = wrongWith(key, entity, scope);
			if (wrong === "unknown") {
				invalid("show", `"${key}" is not a key of "${entity.name}".`);
			} else if (wrong === "hidden") {
				invalid(
					"show",
					`"show" gives "${key}" to who is not in the team: name keys that hold a value and are not in "sensitive".`,
				);
			}
		}
	}
	const actions = repository?.spec.actions;
	if (
		show.length > 0 &&
		Array.isArray(actions) &&
		!actions.includes("findMany")
	) {
		invalid(
			"show",
			`"show" reads the teams with "findMany", which "${repository?.name}" does not list in "actions".`,
		);
	}
}

/** `team_invite_without_limits`: a `teamInvite` that sends as many emails as its caller asks for. */
export const invitesWithoutLimits = (scope: Scope): SpecIssue[] =>
	[...scope.decls.values()].flatMap(({ kind, name, spec, via }) =>
		kind === "useCase" &&
		via === undefined &&
		spec.generic === "teamInvite" &&
		spec.limits === undefined
			? [
					{
						path: ["useCases", name],
						code: "team_invite_without_limits",
						message: `"${name}" sends an email for each call, to any address its caller names. Add "limits", e.g. [{ "max": 20, "per": "subject", "window": { "hours": 1 } }].`,
					},
				]
			: [],
	);
