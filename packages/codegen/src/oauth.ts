/**
 * The standard use cases of a sign-in with an identity provider:
 * `oauthStart`, `oauthCallback`, `oauthLinkStart` and `oauthLink`. The rules
 * are those the core holds at declaration, told before anything is generated.
 */
import { checkCreate, holdsPassword, isPage } from "./email-link";
import { fieldsOfDecl } from "./graph";
import { tokenKeysOf } from "./input-keys";
import { deriveOf } from "./record-derive";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import { uniqueKeysOf } from "./unique-keys";

type Json = Record<string, unknown>;
type Invalid = (key: string | undefined, message: string) => void;

const PLUGIN = "identity";
const NAMES = ["oauthStart", "oauthCallback", "oauthLinkStart", "oauthLink"];
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const OIDC_KEYS = ["issuer", "hosts"];
const OAUTH_KEYS = ["authorizationUrl", "tokenUrl", "userInfoUrl", "subject"];
const SHARED_KEYS = [
	"clientId",
	"clientSecret",
	"redirectUri",
	"scopes",
	"allowLoopback",
];
/** The key of the input and of the response that the cookie holds. */
const FLOW = "flow";

/** Whether `generic` is a use case of a sign-in with a provider. */
export const isOAuth = (generic: unknown): boolean =>
	NAMES.includes(String(generic));
const takesIdentities = (generic: unknown): boolean =>
	generic === "oauthCallback" || generic === "oauthLink";
/** What sets a new password, and may remove the providers of the account. */
const endsIdentities = (generic: unknown): boolean =>
	generic === "passwordResetFinish" || generic === "changePassword";

/** What the repository of the option `identities` must declare. */
export const identityActionsOf = (generic: unknown): readonly string[] =>
	generic === "oauthCallback"
		? ["findByIdentity", "create"]
		: generic === "oauthLink"
			? ["findByIdentity", "create", "delete"]
			: endsIdentities(generic)
				? ["findMany", "delete"]
				: [];

const has = (list: unknown, item: string): boolean =>
	Array.isArray(list) && list.includes(item);
const isText = (value: unknown): value is string =>
	typeof value === "string" && value !== "";
const isEnv = (value: unknown): boolean =>
	isObject(value) && Object.keys(value).join() === "env" && isText(value.env);
const optionsOf = ({ options }: Json): Json =>
	isObject(options) ? options : {};

/** Whether a provider may be asked at `url`: https, or http on this machine with `loopback`. */
function isAddress(url: unknown, loopback: boolean): boolean {
	if (!isText(url) || !URL.canParse(url) || url.includes("#")) return false;
	const { protocol, hostname, username, password } = new URL(url);
	return (
		(protocol === "https:" ||
			(loopback && protocol === "http:" && LOOPBACK.includes(hostname))) &&
		username === "" &&
		password === ""
	);
}

/** Why `given` cannot be the option `provider`, or `undefined`. */
function providerProblem(given: unknown): string | undefined {
	if (!isObject(given)) {
		return '"provider" is { "issuer", "clientId", "clientSecret"?: { "env" }, "redirectUri", "scopes"?, "hosts"? }, or { "authorizationUrl", "tokenUrl", "userInfoUrl", "subject", ... } for one without OpenID Connect.';
	}
	const oidc = Object.hasOwn(given, "issuer");
	const known = [...(oidc ? OIDC_KEYS : OAUTH_KEYS), ...SHARED_KEYS];
	const other = Object.keys(given).find((key) => !known.includes(key));
	if (other !== undefined) {
		return `"provider" has no "${other}". It takes ${known.join(", ")}.`;
	}
	const { allowLoopback, clientId, clientSecret, redirectUri, scopes, hosts } =
		given;
	if (allowLoopback !== undefined && typeof allowLoopback !== "boolean") {
		return '"provider.allowLoopback" must be true or false: it takes http addresses of this machine, for a test.';
	}
	for (const key of oidc ? ["issuer"] : OAUTH_KEYS.slice(0, 3)) {
		const url = given[key];
		if (
			!isAddress(url, allowLoopback === true) ||
			(oidc && String(url).includes("?"))
		) {
			return `"provider.${key}" must be an absolute https URL, without credentials${oidc ? ", a query" : ""} or a fragment.`;
		}
	}
	if (!oidc && !isText(given.subject)) {
		return '"provider.subject" must name the key of the user info that holds the id of the account, which never changes ("id" for GitHub), never a name or an email.';
	}
	if (!isText(clientId) && !isEnv(clientId)) {
		return '"provider.clientId" must be the id of the client, or { "env": "NAME" }.';
	}
	if (clientSecret !== undefined && !isEnv(clientSecret)) {
		return '"provider.clientSecret" must be { "env": "NAME" }: a secret is never written in the spec.';
	}
	if (!isEnv(redirectUri) && !(isText(redirectUri) && isPage(redirectUri))) {
		return '"provider.redirectUri" must be the page the provider sends the browser back to, an absolute https URL (http only for localhost) without credentials or a fragment, or { "env": "NAME" }: never the host of a request.';
	}
	if (
		scopes !== undefined &&
		!(
			Array.isArray(scopes) &&
			scopes.every((scope) => isText(scope) && !/\s/.test(scope))
		)
	) {
		return '"provider.scopes" must be a list of scopes, each without a space.';
	}
	if (oidc && Array.isArray(scopes) && !scopes.includes("openid")) {
		return '"provider.scopes" must have "openid": without it there is no ID token.';
	}
	if (
		hosts !== undefined &&
		!(
			Array.isArray(hosts) &&
			hosts.every(
				(host) =>
					isText(host) &&
					URL.canParse(`https://${host}`) &&
					new URL(`https://${host}`).host === host,
			)
		)
	) {
		return '"provider.hosts" must be a list of hosts, as "oauth2.googleapis.com".';
	}
	return undefined;
}

/** The page of a provider: written in any way, it is the same one; that of a variable is its name. */
const pageOf = ({ redirectUri }: Json): string =>
	typeof redirectUri === "string"
		? new URL(redirectUri).href
		: JSON.stringify(redirectUri);

/** What tells a provider from another one, as the core has it. */
const providerName = (provider: Json): string =>
	JSON.stringify([provider.issuer ?? provider.tokenUrl, provider.clientId]);

/** The other use cases that name a provider or identities, each with its entity. */
function* others(name: string, scope: Scope): Generator<[Decl, unknown]> {
	for (const other of scope.decls.values()) {
		if (other.name === name || other.kind !== "useCase") continue;
		const { generic } = other.spec;
		if (!isOAuth(generic) && !endsIdentities(generic)) continue;
		const repository = scope.decls.get(String(other.spec.repository));
		yield [other, scope.decls.get(String(repository?.spec.entity))];
	}
}

/** Checks the repository the option `identities` names. */
function checkIdentities(
	{ name, spec }: Decl,
	entity: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const { identities } = optionsOf(spec);
	const named = isText(identities) ? scope.decls.get(identities) : undefined;
	const refuse = (message: string) => invalid("identities", message);
	if (named?.kind !== "repository") {
		refuse(
			`"identities" must name a declared repository of an entity with the plugin "${PLUGIN}".`,
		);
		return;
	}
	const rows = scope.decls.get(String(named.spec.entity));
	if (rows?.kind !== "entity") return;
	if (!has(rows.spec.plugins, PLUGIN)) {
		refuse(
			`"identities" names "${named.name}", whose entity "${rows.name}" lacks the plugin "${PLUGIN}".`,
		);
		return;
	}
	if (named.spec.scope !== undefined || rows.spec.expires !== undefined) {
		refuse(
			`"identities" names "${named.name}", which cannot have a "scope", nor an entity with "expires": whose an account of a provider is does not depend on who asks, nor on when.`,
		);
		return;
	}
	if (named.spec.deletion === "soft") {
		refuse(
			`"identities" names "${named.name}", which cannot have "deletion": "soft": a row that stays keeps the account of the provider taken.`,
		);
		return;
	}
	const extra = Object.entries(fieldsOfDecl(rows) ?? {})
		.filter(
			([key, field]) =>
				isObject(rows.spec.fields) &&
				Object.hasOwn(rows.spec.fields, key) &&
				field.optional !== true &&
				field.kind !== "sequence",
		)
		.map(([key]) => `"${key}"`);
	if (extra.length > 0) {
		refuse(
			`"identities" names "${named.name}", whose entity "${rows.name}" requires ${extra.join(", ")}, which nothing gives: make it optional.`,
		);
		return;
	}
	for (const [other, accounts] of others(name, scope)) {
		const theirs = scope.decls.get(String(optionsOf(other.spec).identities));
		if (accounts === entity || theirs?.spec.entity !== named.spec.entity) {
			continue;
		}
		refuse(
			`"${rows.name}" keeps the identities of "${other.name}", which is of another entity of accounts, whose ids may be the same: give them an entity each.`,
		);
		return;
	}
	// Left out, the actions are derived.
	if (named.spec.actions === undefined) return;
	const missing = identityActionsOf(spec.generic).filter(
		(action) => !has(named.spec.actions, action),
	);
	if (missing.length > 0) {
		refuse(
			`"identities" names "${named.name}", which lacks the action ${missing.map((action) => `"${action}"`).join(", ")}.`,
		);
	}
}

/** Checks the route: a post with its input in the body, without the cookie the use case sets. */
function checkRoute({ generic, route }: Json, invalid: Invalid): void {
	if (!isObject(route)) return;
	if (
		String(route.method).toLowerCase() !== "post" ||
		(Array.isArray(route.query) && route.query.length > 0) ||
		String(route.path ?? "").includes("{")
	) {
		invalid(
			undefined,
			`The route of "${String(generic)}" must be a post with its input in the body: it takes a code or sets a cookie, and "provider.redirectUri" is a page that posts the code and the state it gets.`,
		);
	}
	for (const key of ["cookie", "setCookie"]) {
		const named = route[key];
		if (isObject(named) && Object.hasOwn(named, FLOW)) {
			invalid(
				undefined,
				`The "${key}" of the route of "${String(generic)}" cannot have "${FLOW}": the use case sets that cookie.`,
			);
		}
	}
}

/**
 * Checks what sets a new password: a reset removes the providers that sign in
 * to the entity, or who linked one while holding the account would keep it.
 * `changePassword` keeps them, or removes those same ones.
 */
function checkEnded(
	decl: Decl,
	entity: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const { name, spec } = decl;
	const { identities } = optionsOf(spec);
	if (identities === undefined) {
		if (spec.generic === "changePassword") return;
	} else {
		let told = false;
		checkIdentities(decl, entity, scope, (at, message) => {
			told = true;
			invalid(at, message);
		});
		if (told) return;
	}
	const rowsOf = (named: unknown): unknown =>
		scope.decls.get(String(named))?.spec.entity;
	for (const [other, accounts] of others(name, scope)) {
		if (accounts !== entity || !takesIdentities(other.spec.generic)) continue;
		const theirs = rowsOf(optionsOf(other.spec).identities);
		// One that names none is told there.
		if (theirs === undefined || theirs === rowsOf(identities)) continue;
		invalid(
			"identities",
			`"${other.name}" signs in to "${entity?.name}" with a provider, or links one, which would still sign in after the new password: "${String(spec.generic)}" needs its "identities", "${String(optionsOf(other.spec).identities)}".`,
		);
		return;
	}
}

/** Checks the use cases of a sign-in with an identity provider, and what removes one. */
export function checkOAuth(
	decl: Decl,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const { name, spec } = decl;
	const { generic } = spec;
	if (endsIdentities(generic)) checkEnded(decl, entity, scope, invalid);
	if (!isOAuth(generic)) return;
	const options = optionsOf(spec);
	checkRoute(spec, invalid);
	if (spec.idempotent === true) {
		invalid(
			undefined,
			`"${String(generic)}" cannot be "idempotent": it stores the answer, which holds secrets.`,
		);
	}
	if (repository?.spec.scope !== undefined) {
		invalid(
			undefined,
			`"${repository.name}" has a "scope", and a provider does not say a tenant: "${String(generic)}" needs a repository without one.`,
		);
	}
	const problem = providerProblem(options.provider);
	if (problem !== undefined) invalid("provider", problem);
	else {
		const provider = options.provider as Json;
		for (const [other, accounts] of others(name, scope)) {
			const theirs = optionsOf(other.spec).provider;
			if (
				accounts === entity &&
				isObject(theirs) &&
				// Told on that one.
				providerProblem(theirs) === undefined &&
				pageOf(theirs) === pageOf(provider) &&
				providerName(theirs) !== providerName(provider)
			) {
				invalid(
					"provider",
					`"${other.name}" is of another provider with the same "redirectUri": give each provider a page of its own, or the code of one could be sent to the other.`,
				);
				break;
			}
		}
	}
	if (!isObject(options.token)) {
		invalid(
			"token",
			`"${String(generic)}" needs "token", the same "login" takes: { "secret": { "env": "JWT_SECRET" } }. Its secret signs the cookie of the flow.`,
		);
	}
	if (takesIdentities(generic)) checkIdentities(decl, entity, scope, invalid);
	if (generic === "oauthCallback") {
		checkCallback(options, entity, repository, scope, invalid);
	}
	if (generic !== "oauthLinkStart" && generic !== "oauthLink") return;
	const { owner, attempts } = options;
	if (!isObject(owner) || owner.key !== "id") {
		invalid(
			"owner",
			`"${String(generic)}" needs "owner": { "key": "id", "context": "userId" }: the context key that holds the id of the caller, whose account alone it links.`,
		);
	}
	if (generic === "oauthLink" || entity?.kind !== "entity") return;
	const password = has(entity.spec.plugins, "authenticatable");
	if (!password && holdsPassword(entity)) {
		invalid(
			undefined,
			`"${entity.name}" keeps a password "oauthLinkStart" cannot check: use the plugin "authenticatable".`,
		);
	}
	if (password !== (attempts !== undefined)) {
		invalid(
			"attempts",
			password
				? '"oauthLinkStart" takes the password of the account, whose tries are counted: it needs "attempts": { "max": 5, "window": { "minutes": 15 } }.'
				: `"attempts" counts wrong passwords, and "${entity.name}" keeps none.`,
		);
	}
}

/** The email, and the keys `entity` derives from it that `given` does not set. */
function madeFromEmail(entity: Decl, given: Json): ReadonlySet<string> {
	const reached = new Set(["email"]);
	const derive = Object.entries(deriveOf(entity.spec)).filter(
		([key]) => !Object.hasOwn(given, key),
	);
	for (let size = 0; size !== reached.size; ) {
		size = reached.size;
		for (const [key, source] of derive) {
			if (reached.has(source.split(".")[0] as string)) reached.add(key);
		}
	}
	return reached;
}

/** Why `create` cannot make an account of `entity`, or `undefined`. */
function createProblem(
	{ create, verified }: Json,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
): string | undefined {
	const { actions, deletion } = repository?.spec ?? {};
	const missing = ["create", "delete"].filter(
		(action) => Array.isArray(actions) && !actions.includes(action),
	);
	if (missing.length > 0) {
		return `"create" needs the action ${missing.map((action) => `"${action}"`).join(", ")} in "${repository?.name}": an account whose identity was not stored is taken back.`;
	}
	if (deletion === "soft") {
		return `"create" does not go with "deletion": "soft" in "${repository?.name}": an account whose identity was not stored is taken back, and one that stays keeps its email.`;
	}
	if (verified === true) {
		return '"create" does not go with "verified": a provider does not set "emailVerifiedAt", so an account it makes could never sign in.';
	}
	const email = entity && fieldsOfDecl(entity)?.email;
	if (entity === undefined || email === undefined) return undefined;
	if (email.kind !== "type" || email.type !== "email") {
		return `"create" needs "email" of "${entity.name}" to be of the type "email": two spellings of one would be two accounts.`;
	}
	if (!uniqueKeysOf(entity, scope).has("email")) {
		return `"create" needs "email" in the "unique" of "${entity.name}": one email would be two accounts.`;
	}
	const given =
		isObject(create) && isObject(create.values) ? create.values : {};
	const reached = madeFromEmail(entity, given);
	for (const other of scope.decls.values()) {
		if (other.kind !== "useCase") continue;
		const theirs = scope.decls.get(String(other.spec.repository));
		if (scope.decls.get(String(theirs?.spec.entity)) !== entity) continue;
		const { made, version } = tokenKeysOf(other.spec);
		const key = [...made, ...version].find((item) => reached.has(item));
		if (key === undefined) continue;
		return `"create" takes the email from the provider, so no token may be made from it, and that of "${other.name}" is made from "${key}": take it out of "scopesFrom" and "claims".`;
	}
	return undefined;
}

/** Checks the options of `oauthCallback` alone. */
function checkCallback(
	options: Json,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const { create, as: key } = options;
	if (key === FLOW) invalid("as", `"as" cannot be "${FLOW}".`);
	let told = false;
	checkCreate(create, entity, (at, message) => {
		told = true;
		invalid(at, message);
	});
	// One at a time: what is wrong with the values may be the cause of the rest.
	if (told || create === undefined || create === false) return;
	const problem = createProblem(options, entity, repository, scope);
	if (problem !== undefined) invalid("create", problem);
}
