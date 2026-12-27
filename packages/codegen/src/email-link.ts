/**
 * The standard use cases of a link sent by email: `emailLinkStart`, which a
 * job answers with `emailLinkSend`, and `emailLinkFinish`. The rules are
 * those the core holds at declaration, told before anything is generated.
 */
import { recordPlugin } from "./catalog";
import { maskedKeysOf } from "./encrypted";
import { fieldsOfDecl } from "./graph";
import { derivedFromInput, keptOut, makesEntity } from "./input-keys";
import { deriveOf } from "./record-derive";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";

type Json = Record<string, unknown>;

/** What the repository of the option `links` must declare, by the use case that calls it. */
export const LINK_ACTIONS: Readonly<Record<string, readonly string[]>> = {
	emailLinkSend: ["findByEmail", "create", "update"],
	emailLinkFinish: ["findByDigest", "update"],
	passwordResetSend: ["findBySlot", "create", "update"],
	passwordResetFinish: ["findByDigest", "update"],
	emailVerifySend: ["findBySlot", "create", "update"],
	emailVerifyFinish: ["findByDigest", "update"],
};

const NAMES = ["emailLinkStart", "emailLinkSend", "emailLinkFinish"];

/** Whether `generic` is a use case of the email link. */
export const isEmailLink = (generic: unknown): boolean =>
	NAMES.includes(String(generic));

/** The use case that sends the link the job of each asks for. */
const SENDERS: Readonly<Record<string, string>> = {
	emailLinkStart: "emailLinkSend",
	teamInvite: "teamInviteSend",
	passwordResetStart: "passwordResetSend",
	passwordResetFinish: "passwordResetSend",
	emailVerifyStart: "emailVerifySend",
	changeEmail: "emailVerifySend",
	register: "emailVerifySend",
};

/** The job a use case declaration asks for its message: that of `verify` in a `register`. */
export function linkJobOf({ generic, options }: Json): unknown {
	if (!isObject(options)) return undefined;
	if (generic !== "register") return options.job;
	return isObject(options.verify) ? options.verify.job : undefined;
}

/** Whether a use case declaration enqueues the job of its option `job`. */
export const enqueuesLink = (spec: Json): boolean =>
	Object.hasOwn(SENDERS, String(spec.generic)) &&
	(spec.generic !== "register" || linkJobOf(spec) !== undefined);

/** Whether `generic` sends a link by email, or asks for one: its `job` and its `mail` name declarations. */
export const sendsLinks = (generic: unknown): boolean =>
	Object.entries(SENDERS).flat().includes(String(generic));

/** The option `key` of `generic` that names a service: the `mail` of what sends a link. */
export const isServiceOption = (generic: unknown, key: unknown): boolean =>
	key === "mail" && Object.values(SENDERS).includes(String(generic));

/**
 * Checks that no `create` nor `register` of `entity` takes from its input
 * the key a use case of the email link reads the proven email from. It is
 * told on the one that takes it, or on the link when that one is inherited.
 */
export function checkVerifiedInput(
	{ name, spec }: Decl,
	entity: Decl | undefined,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const makes = makesEntity;
	const verifiedOf = (other: Json) =>
		isEmailLink(other.generic) && isObject(other.options)
			? other.options.verified
			: undefined;
	if (entity === undefined || !(makes(spec) || verifiedOf(spec))) return;
	const taken = (maker: Json, verified: string): boolean | "derived" =>
		derivedFromInput(maker, entity, scope).has(verified)
			? "derived"
			: !keptOut(maker).includes(verified);
	const refuse = (
		key: string,
		reader: string,
		maker: string,
		verified: string,
		how: boolean | "derived",
	): void =>
		invalid(
			key,
			how === "derived"
				? `"${reader}" reads the proven email from "${verified}", which "${entity.name}" derives from what the caller of "${maker}" gives, whether "omit" names it or not: give it in the "values" or "computed" of "${maker}", or take it out of "derive".`
				: `"${reader}" reads the proven email from "${verified}", so "${maker}" cannot take it from its input: name it in the "omit" of "${maker}", or give it in "values" or "computed".`,
		);
	if (makes(spec)) {
		for (const { name: team, spec: declared } of scope.teams.values()) {
			if (!isObject(declared) || typeof declared.verified !== "string")
				continue;
			const accounts = scope.decls.get(String(declared.accounts));
			if (scope.decls.get(String(accounts?.spec.entity)) !== entity) continue;
			const how = taken(spec, declared.verified);
			if (how === false) continue;
			refuse("omit", team, name, declared.verified, how);
			return;
		}
	}
	for (const other of scope.decls.values()) {
		if (other.kind !== "useCase") continue;
		const repository = scope.decls.get(String(other.spec.repository));
		if (scope.decls.get(String(repository?.spec.entity)) !== entity) continue;
		const [maker, link] = makes(spec)
			? [{ name, spec }, other]
			: [other, { name, spec }];
		if (!makes(maker.spec)) continue;
		if (maker === other && other.via === undefined) continue;
		const verified = verifiedOf(link.spec);
		if (typeof verified !== "string") continue;
		const how = taken(maker.spec, verified);
		if (how === false) continue;
		refuse(
			maker === other ? "verified" : "omit",
			link.name,
			maker.name,
			verified,
			how,
		);
		return;
	}
}

/** Checks the options and the route of a use case of the email link. */
export function checkEmailLink(
	spec: Json,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const { generic } = spec;
	if (!isEmailLink(generic)) return;
	const options = isObject(spec.options) ? spec.options : {};
	checkRoute(spec, invalid);
	if (repository?.spec.scope !== undefined) {
		invalid(
			undefined,
			`"${repository.name}" has a "scope", and a link sent by email does not say a tenant: "${String(generic)}" needs a repository without one.`,
		);
	}
	if (generic === "emailLinkStart") {
		const { expiresIn } = options;
		if (
			expiresIn !== undefined &&
			!(
				Number.isInteger(expiresIn) &&
				Number(expiresIn) >= 60 &&
				Number(expiresIn) <= 3600
			)
		) {
			invalid(
				"expiresIn",
				'"expiresIn" must be a whole number of seconds from 60 to 3600.',
			);
		}
		checkJob(spec, options, scope, invalid);
		return;
	}

	checkLinks(String(generic), "emailLink", options.links, scope, invalid);
	checkVerified(options, entity, invalid);
	if (generic === "emailLinkFinish") {
		if (!isObject(options.token)) {
			invalid(
				"token",
				'"emailLinkFinish" needs "token", the same "login" takes: { "secret": { "env": "JWT_SECRET" } }.',
			);
		}
		checkCreate(options.create, entity, invalid);
		return;
	}
	checkMessage(options, scope, invalid);
	if (options.signUp !== undefined && typeof options.signUp !== "boolean") {
		invalid("signUp", '"signUp" must be true or false.');
	}
}

/** Checks the option `create` of what signs in: `true` or `{ values }`, with every required key that nothing else gives. */
export function checkCreate(
	create: unknown,
	entity: Decl | undefined,
	invalid: (key: string | undefined, message: string) => void,
): void {
	if (create !== undefined && create !== false) {
		if (
			create !== true &&
			!(
				isObject(create) && Object.keys(create).every((key) => key === "values")
			)
		) {
			invalid("create", '"create" must be true or { "values" }.');
		} else if (entity !== undefined && holdsPassword(entity)) {
			invalid(
				"create",
				`"create" cannot make "${entity.name}", which keeps a password nobody chose: sign up with "register".`,
			);
		} else if (entity?.kind === "entity") {
			const values =
				isObject(create) && isObject(create.values) ? create.values : {};
			const fields = fieldsOfDecl(entity) ?? {};
			// Those of its plugins too, which its formulas bring as well.
			const plugins = Array.isArray(entity.spec.plugins)
				? entity.spec.plugins
				: [];
			const known = new Set([
				...Object.keys(fields),
				...plugins.flatMap((name) => recordPlugin(String(name))?.keys ?? []),
			]);
			for (const key of Object.keys(values)) {
				if (key !== "email" && known.has(key)) continue;
				invalid(
					"create",
					key === "email"
						? '"create.values" cannot have "email": it is the one that was proven.'
						: `"create.values" has "${key}", which is not a key of "${entity.name}" that may be given.`,
				);
				return;
			}
			const missing = Object.entries(fields)
				.filter(
					([key, field]) =>
						isObject(entity.spec.fields) &&
						Object.hasOwn(entity.spec.fields, key) &&
						key !== "email" &&
						field.optional !== true &&
						// The repository assigns its number.
						field.kind !== "sequence" &&
						!Object.hasOwn(deriveOf(entity.spec), key) &&
						!Object.hasOwn(values, key),
				)
				.map(([key]) => `"${key}"`);
			if (missing.length > 0) {
				invalid(
					"create",
					`"create" needs a value for the required ${missing.join(", ")} of "${entity.name}": give it in "create.values", or make it optional.`,
				);
			}
		}
	}
}

/** Checks that the `job` of a use case runs the one that sends its link. */
export function checkJob(
	spec: Json,
	options: Json,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const job =
		typeof options.job === "string" ? scope.jobs.get(options.job) : undefined;
	const run = isObject(job?.spec) ? String(job.spec.run) : "";
	const [command, operation] = run.split(".") as [string, string?];
	const operations = scope.decls.get(command)?.spec.useCases;
	const named =
		operation === undefined
			? command
			: isObject(operations)
				? String(operations[operation])
				: "";
	const sends = scope.decls.get(named)?.spec;
	const sender = SENDERS[String(spec.generic)];
	if (sends === undefined || sends.generic !== sender) {
		invalid(
			"job",
			`"job" must name a job of "jobs" whose "run" is a use case { "generic": "${sender}" }, which sends the link outside the time of the answer.`,
		);
	} else if (sends.repository !== spec.repository) {
		invalid(
			"job",
			`The job "${String(options.job)}" sends the links of "${String(sends.repository)}", and this use case is of "${String(spec.repository)}".`,
		);
	} else {
		const { team } = isObject(sends.options) ? sends.options : {};
		if (team === options.team) return;
		invalid(
			"job",
			`The job "${String(options.job)}" sends the invitations of the team "${String(team)}", and this use case is of "${String(options.team)}": give each team a job of its own.`,
		);
	}
}

/** Checks the mail service, the page and the text of what sends a link, or a code, which opens no page. */
export function checkMessage(
	options: Json,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
	holds: "{link}" | "{code}" = "{link}",
): void {
	if (
		typeof options.mail !== "string" ||
		!scope.serviceNames.has(options.mail)
	) {
		invalid(
			"mail",
			`"mail" must name a service of "services" that sends mail${typeof options.mail === "string" ? ` ("${options.mail}" is not one)` : ""}.`,
		);
	}
	const { url } = options;
	if (holds === "{code}") {
		if (url !== undefined) {
			invalid(
				"url",
				'"code" and "url" do not go together: a code opens no page.',
			);
		}
	} else if (
		!(typeof url === "string" && isPage(url)) &&
		!(
			isObject(url) &&
			Object.keys(url).join() === "env" &&
			typeof url.env === "string"
		)
	) {
		invalid(
			"url",
			'"url" must be the page the link opens, an absolute https URL (http only for localhost) without credentials or a fragment, or { "env": "NAME" }: never the host of a request.',
		);
	}
	if (
		options.text !== undefined &&
		!(typeof options.text === "string" && options.text.includes(holds))
	) {
		invalid(
			"text",
			`"text" must be a text with ${holds}, where the ${holds.slice(1, -1)} goes.`,
		);
	}
}

/** Whether `url` may be the page of a link: https (http for localhost), without credentials or a fragment. */
export function isPage(url: string): boolean {
	if (!URL.canParse(url) || url.includes("#")) return false;
	const { protocol, hostname, username, password } = new URL(url);
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
	return (
		(protocol === "https:" || (protocol === "http:" && local)) &&
		username === "" &&
		password === ""
	);
}

/** Checks that the route of a use case that takes a secret is a post with its input in the body. */
export function checkBodyRoute(
	{ generic, route }: Json,
	invalid: (key: string | undefined, message: string) => void,
): void {
	if (!isObject(route)) return;
	if (String(route.method).toLowerCase() !== "post") {
		invalid(
			undefined,
			`The route of "${String(generic)}" must be a post: mail scanners open links too, so a get consumes nothing.`,
		);
	}
	if (
		(Array.isArray(route.query) && route.query.length > 0) ||
		String(route.path ?? "").includes("{")
	) {
		invalid(
			undefined,
			`The route of "${String(generic)}" must take the input in the body: a URL is kept in logs.`,
		);
	}
}

/** Refuses a route on what is the run of a job. */
export function refuseRoute(
	{ generic, route }: Json,
	invalid: (key: string | undefined, message: string) => void,
): void {
	if (!isObject(route)) return;
	invalid(
		undefined,
		`"${String(generic)}" is the run of a job, which nobody calls over HTTP: it takes no "route".`,
	);
}

function checkRoute(
	spec: Json,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const { generic, route } = spec;
	if (!isObject(route)) return;
	if (generic === "emailLinkSend") {
		refuseRoute(spec, invalid);
		return;
	}
	checkBodyRoute(spec, invalid);
	const side = generic === "emailLinkStart" ? "setCookie" : "cookie";
	const named = route[side];
	if (isObject(named) && Object.hasOwn(named, "browser")) {
		invalid(
			undefined,
			`route.${side}.browser is set by "${String(generic)}" itself: leave it out.`,
		);
	}
}

/** Checks the option `links`: a repository of a versioned entity with `plugin`. */
export function checkLinks(
	generic: string,
	plugin: string,
	links: unknown,
	scope: Scope,
	invalid: (key: string, message: string) => void,
): void {
	const named = typeof links === "string" ? scope.decls.get(links) : undefined;
	if (named?.kind !== "repository") {
		invalid(
			"links",
			`"links" must name a declared repository of an entity with the plugin "${plugin}".`,
		);
		return;
	}
	const entity = scope.decls.get(String(named.spec.entity));
	if (
		entity?.kind === "entity" &&
		!(
			Array.isArray(entity.spec.plugins) && entity.spec.plugins.includes(plugin)
		)
	) {
		invalid(
			"links",
			`"links" names "${named.name}", whose entity "${entity.name}" lacks the plugin "${plugin}".`,
		);
		return;
	}
	if (named.spec.scope !== undefined || entity?.spec.expires !== undefined) {
		invalid(
			"links",
			`"links" names "${named.name}", which cannot have a "scope", nor an entity with "expires".`,
		);
		return;
	}
	if (entity?.kind === "entity") {
		if (entity.spec.versioned !== true) {
			invalid(
				"links",
				`"links" names "${named.name}", whose entity "${entity.name}" must be versioned ("versioned": true), so that a link is used once.`,
			);
			return;
		}
		const extra = Object.entries(fieldsOfDecl(entity) ?? {})
			.filter(
				([key, field]) =>
					isObject(entity.spec.fields) &&
					Object.hasOwn(entity.spec.fields, key) &&
					field.optional !== true &&
					field.kind !== "sequence",
			)
			.map(([key]) => `"${key}"`);
		if (extra.length > 0) {
			invalid(
				"links",
				`"links" names "${named.name}", whose entity "${entity.name}" requires ${extra.join(", ")}, which nothing gives a new link: make it optional.`,
			);
			return;
		}
	}
	const { actions } = named.spec;
	if (!Array.isArray(actions)) return;
	const missing = (LINK_ACTIONS[generic] ?? []).filter(
		(action) => !actions.includes(action),
	);
	if (missing.length > 0) {
		invalid(
			"links",
			`"links" names "${named.name}", which lacks the action ${missing.map((action) => `"${action}"`).join(", ")}.`,
		);
	}
}

const listed = (list: unknown, name: string): boolean =>
	Array.isArray(list) && list.includes(name);

/** Whether the entity keeps a password: by the plugin, or in a field of its own. */
export const holdsPassword = ({ spec }: Decl): boolean =>
	listed(spec.plugins, "authenticatable") ||
	(isObject(spec.fields) &&
		Object.values(spec.fields).some((field) =>
			["password", "password?"].includes(
				String(isObject(field) ? field.type : field),
			),
		));

/** Checks the option `verified`, a key of `entity` that holds the proven email. */
function checkVerified(
	{ verified }: Json,
	entity: Decl | undefined,
	invalid: (key: string, message: string) => void,
): void {
	if (entity?.kind !== "entity") return;
	if (verified === undefined) {
		if (holdsPassword(entity) || listed(entity.spec.change, "email")) {
			invalid(
				"verified",
				`An account of "${entity.name}" may be in the name of an email its owner does not have (it keeps a password, or its email may change): name in "verified" the key that holds the proven email.`,
			);
		}
		return;
	}
	if (!isProvenEmail(verified, entity)) {
		invalid("verified", provenEmailMessage(entity));
	}
}

/** Whether `verified` names a key of `entity` that may hold the proven email. */
export function isProvenEmail(verified: unknown, entity: Decl): boolean {
	const field =
		typeof verified === "string" ? fieldsOfDecl(entity)?.[verified] : undefined;
	return (
		field?.kind === "type" &&
		field.type === "email" &&
		field.optional === true &&
		maskedKeysOf(entity.spec).includes(String(verified))
	);
}

export const provenEmailMessage = ({ name }: Decl): string =>
	`"verified" must name an optional key of type "email" of "${name}", listed in its "sensitive": it holds the email that was proven.`;
