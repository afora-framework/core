/**
 * The standard use cases of a link sent by email: `emailLinkStart`, which a
 * job answers with `emailLinkSend`, and `emailLinkFinish`. The rules are
 * those the core holds at declaration, told before anything is generated.
 */
import { fieldsOfDecl } from "./graph";
import { deriveOf } from "./record-derive";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";

type Json = Record<string, unknown>;

/** What the repository of the option `links` must declare, by the use case that calls it. */
export const LINK_ACTIONS: Readonly<Record<string, readonly string[]>> = {
	emailLinkSend: ["findByEmail", "create", "update"],
	emailLinkFinish: ["findByDigest", "update"],
};

const NAMES = ["emailLinkStart", "emailLinkSend", "emailLinkFinish"];

/** Whether `generic` is a use case of the email link. */
export const isEmailLink = (generic: unknown): boolean =>
	NAMES.includes(String(generic));

/** Whether a use case declaration enqueues the job of its option `job`. */
export const enqueuesLink = (spec: Json): boolean =>
	spec.generic === "emailLinkStart";

/** The option `key` of `generic` that names a service: `mail` of `emailLinkSend`. */
export const isServiceOption = (generic: unknown, key: string): boolean =>
	generic === "emailLinkSend" && key === "mail";

/** The keys of the entity of `spec`, a `create` or a `register`, that its options keep out of the input. */
function keptOut({ options }: Json): readonly unknown[] {
	const { omit, computed, values } = isObject(options) ? options : ({} as Json);
	return [
		...(Array.isArray(omit) ? omit : []),
		...(Array.isArray(computed) ? computed : []),
		...(isObject(values) ? Object.keys(values) : []),
	];
}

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
	const makes = (other: Json) =>
		other.generic === "create" || other.generic === "register";
	const verifiedOf = (other: Json) =>
		isEmailLink(other.generic) && isObject(other.options)
			? other.options.verified
			: undefined;
	if (entity === undefined || !(makes(spec) || verifiedOf(spec))) return;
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
		if (keptOut(maker.spec).includes(verified)) continue;
		invalid(
			maker === other ? "verified" : "omit",
			`"${link.name}" reads the proven email from "${verified}", so "${maker.name}" cannot take it from its input: name it in the "omit" of "${maker.name}", or give it in "values" or "computed".`,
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
		if (sends?.generic !== "emailLinkSend") {
			invalid(
				"job",
				'"job" must name a job of "jobs" whose "run" is a use case { "generic": "emailLinkSend" }, which sends the link outside the time of the answer.',
			);
		} else if (sends.repository !== spec.repository) {
			invalid(
				"job",
				`The job "${String(options.job)}" sends the links of "${String(sends.repository)}", and this use case is of "${String(spec.repository)}".`,
			);
		}
		return;
	}

	checkLinks(String(generic), options.links, scope, invalid);
	checkVerified(options, entity, invalid);
	if (generic === "emailLinkFinish") {
		if (!isObject(options.token)) {
			invalid(
				"token",
				'"emailLinkFinish" needs "token", the same "login" takes: { "secret": { "env": "JWT_SECRET" } }.',
			);
		}
		const { create } = options;
		if (create !== undefined && create !== false) {
			if (
				create !== true &&
				!(
					isObject(create) &&
					Object.keys(create).every((key) => key === "values")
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
				const missing = Object.entries(fieldsOfDecl(entity) ?? {})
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
		return;
	}
	if (
		typeof options.mail !== "string" ||
		!scope.serviceNames.has(options.mail)
	) {
		invalid(
			"mail",
			`"mail" must name a service of "services" that sends mail${typeof options.mail === "string" ? ` ("${options.mail}" is not one)` : ""}.`,
		);
	}
	if (options.signUp !== undefined && typeof options.signUp !== "boolean") {
		invalid("signUp", '"signUp" must be true or false.');
	}
	const { url } = options;
	if (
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
		!(typeof options.text === "string" && options.text.includes("{link}"))
	) {
		invalid("text", '"text" must be a text with {link}, where the link goes.');
	}
}

/** Whether `url` may be the page of a link: https (http for localhost), without credentials or a fragment. */
function isPage(url: string): boolean {
	if (!URL.canParse(url) || url.includes("#")) return false;
	const { protocol, hostname, username, password } = new URL(url);
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
	return (
		(protocol === "https:" || (protocol === "http:" && local)) &&
		username === "" &&
		password === ""
	);
}

function checkRoute(
	spec: Json,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const { generic, route } = spec;
	if (!isObject(route)) return;
	if (generic === "emailLinkSend") {
		invalid(
			undefined,
			'"emailLinkSend" is the run of a job, which nobody calls over HTTP: it takes no "route".',
		);
		return;
	}
	if (String(route.method).toLowerCase() !== "post") {
		invalid(
			undefined,
			`The route of "${String(generic)}" must be a post: mail scanners open links too, so a get consumes nothing.`,
		);
	}
	const side = generic === "emailLinkStart" ? "setCookie" : "cookie";
	const named = route[side];
	if (isObject(named) && Object.hasOwn(named, "browser")) {
		invalid(
			undefined,
			`route.${side}.browser is set by "${String(generic)}" itself: leave it out.`,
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

function checkLinks(
	generic: string,
	links: unknown,
	scope: Scope,
	invalid: (key: string, message: string) => void,
): void {
	const named = typeof links === "string" ? scope.decls.get(links) : undefined;
	if (named?.kind !== "repository") {
		invalid(
			"links",
			'"links" must name a declared repository of an entity with the plugin "emailLink".',
		);
		return;
	}
	const entity = scope.decls.get(String(named.spec.entity));
	if (
		entity?.kind === "entity" &&
		!(
			Array.isArray(entity.spec.plugins) &&
			entity.spec.plugins.includes("emailLink")
		)
	) {
		invalid(
			"links",
			`"links" names "${named.name}", whose entity "${entity.name}" lacks the plugin "emailLink".`,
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
const holdsPassword = ({ spec }: Decl): boolean =>
	listed(spec.plugins, "authenticatable") ||
	(isObject(spec.fields) &&
		Object.values(spec.fields).some((field) =>
			["password", "password?"].includes(
				String(isObject(field) ? field.type : field),
			),
		));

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
	const field =
		typeof verified === "string" ? fieldsOfDecl(entity)?.[verified] : undefined;
	if (
		field?.kind !== "type" ||
		field.type !== "email" ||
		field.optional !== true ||
		!listed(entity.spec.sensitive, String(verified))
	) {
		invalid(
			"verified",
			`"verified" must name an optional key of type "email" of "${entity.name}", listed in its "sensitive": it holds the email that was proven.`,
		);
	}
}
