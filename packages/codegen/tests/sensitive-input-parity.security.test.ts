import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	repositoryOf,
	StdUseCases,
	serviceOf,
} from "../../../src";
import { recordFieldOf } from "../../../src/core/blueprint/record-field";
import { sensitivePathOf } from "../../../src/core/record/sensitive";
import { auditEntriesOf, teamOf } from "../../../src/experimental";
import { sensitiveInputOf } from "../src/input-keys";
import { scopeOf } from "../src/scope";

// Each standard use case over an entity that declares one of its keys
// sensitive: the core and the validator find the same sensitive keys in the
// input, which jobs, limits and idempotent refuse.

// biome-ignore lint/suspicious/noExplicitAny: standard use cases of many shapes
type Any = any;
const std = StdUseCases.context as Any;

const token = { secret: { env: "JWT_SECRET" }, refresh: { expiresIn: 3600 } };
const access = {
	scopes: ["manage"],
	context: { userId: "subject" },
	tenant: { context: "crewId" },
};
const accessOf = (name: string): object => {
	// Who is invited is in no team yet.
	if (["teamInvitations", "teamJoin", "teamCreate"].includes(name)) {
		return { access: { context: { userId: "subject" } } };
	}
	if (isSessions(name) || isTotp(name) || name === "changeEmail") {
		return { access: { context: { userId: "subject" } } };
	}
	return name === "apiKeyCreate" || name.startsWith("team") ? { access } : {};
};
const PLUGINS = [
	"authenticatable",
	"verifiable",
	"publishable",
	"archivable",
	"taggable",
] as const;
const FIELDS = {
	title: "string",
	note: "string",
	limit: "integer",
	offset: "integer",
	after: "string",
	role: "string",
	memberId: "string",
	invitationId: "string",
	refreshToken: "string",
	token: "string",
	browser: "string",
	requestedAt: "string",
	verifiedEmail: "email?",
	sessionVersion: "integer",
} as const;
/** The keys an application keeps out of every input. */
const KEPT = ["verifiedEmail", "sessionVersion"];
const attempts = { max: 5, window: { minutes: 15 }, by: "email" };
const ACTIONS = [
	"create",
	"findById",
	"findByEmail",
	"findPage",
	"findCursor",
	"findMany",
	"count",
	"exists",
	"update",
	"delete",
	"restore",
	"increment",
	"search",
	"aggregate",
] as const;
const INDEXES = { words: { where: [], search: ["note"] } } as const;

const mine = { key: "subject", context: "userId" };
const { by: _by, ...tries } = attempts;
const ofCaller = {
	factors: "Factors",
	attempts: tries,
	owner: { key: "id", context: "userId" },
};

const provider = {
	issuer: "https://login.example",
	clientId: "parity",
	redirectUri: "https://app.example/back",
};

/** The options of each use case, as a spec gives them; names stand for declarations. */
const OPTIONS: Record<string, Any> = {
	create: { omit: ["emailVerifiedAt"] },
	get: {},
	list: { where: ["note"] },
	update: {},
	delete: {},
	restore: {},
	search: {},
	report: { where: ["note"], give: { n: "count" } },
	publish: {},
	unpublish: {},
	archive: {},
	unarchive: {},
	tag: {},
	untag: {},
	register: { omit: ["emailVerifiedAt"] },
	login: {},
	changePassword: {},
	refresh: { token },
	logout: { sessions: "Sessions" },
	emailLinkStart: { job: "work" },
	emailLinkSend: {
		links: "Links",
		mail: "mail",
		url: "https://app.example/enter",
		signUp: false,
		verified: "verifiedEmail",
	},
	emailLinkFinish: { links: "Links", token, verified: "verifiedEmail" },
	oauthStart: { provider, token },
	oauthCallback: { provider, identities: "Identities", token },
	oauthLinkStart: {
		provider,
		token,
		attempts: tries,
		owner: ofCaller.owner,
	},
	oauthLink: {
		provider,
		identities: "Identities",
		token,
		owner: ofCaller.owner,
	},
	passwordResetStart: { job: "work", attempts },
	passwordResetSend: {
		links: "AccountLinks",
		mail: "mail",
		url: "https://app.example/reset",
	},
	passwordResetFinish: {
		links: "AccountLinks",
		token: { versionFrom: "sessionVersion" },
		job: "work",
	},
	emailVerifyStart: { job: "work", attempts },
	emailVerifySend: {
		links: "AccountLinks",
		mail: "mail",
		url: "https://app.example/verify",
	},
	emailVerifyFinish: { links: "AccountLinks" },
	changeEmail: {
		job: "work",
		attempts,
		owner: { key: "id", context: "userId" },
	},
	loginVerify: { factors: "Factors", attempts: tries },
	totpStart: { ...ofCaller, issuer: "Shop" },
	totpConfirm: ofCaller,
	totpStop: ofCaller,
	totpRecovery: ofCaller,
	sessionList: { owner: mine },
	sessionRevoke: { owner: mine },
	sessionRevokeAll: { owner: mine },
	apiKeyCreate: { scopes: ["read"] },
	apiKeyRevoke: {},
	teamCreate: { team: "Crew", omit: ["emailVerifiedAt"] },
	teamInvite: { team: "Crew", job: "work" },
	teamInviteSend: {
		team: "Crew",
		mail: "mail",
		url: "https://app.example/join",
	},
	teamInvitations: { team: "Crew" },
	teamJoin: { team: "Crew" },
	teamRole: { team: "Crew" },
	teamRemove: { team: "Crew" },
	// `note` is never sensitive here, so it can be a column of a file.
	export: { columns: ["note"] },
	exportRun: { storage: "files" },
	import: { columns: ["note"], omit: ["emailVerifiedAt"] },
	importRun: {
		columns: ["note"],
		omit: ["emailVerifiedAt"],
		storage: "files",
	},
	transferStatus: { storage: "files", requester: { context: "userId" } },
};
const ROUTES: Record<string, object> = {
	emailLinkStart: { method: "post", path: "/link" },
	emailLinkFinish: { method: "post", path: "/enter" },
	oauthStart: { method: "post", path: "/oauth" },
	oauthCallback: { method: "post", path: "/oauth/back" },
	oauthLinkStart: { method: "post", path: "/oauth/link" },
	oauthLink: { method: "post", path: "/oauth/linked" },
	passwordResetStart: { method: "post", path: "/reset" },
	passwordResetFinish: { method: "post", path: "/reset/finish" },
	emailVerifyStart: { method: "post", path: "/verify" },
	emailVerifyFinish: { method: "post", path: "/verify/finish" },
	changeEmail: { method: "post", path: "/email" },
	loginVerify: { method: "post", path: "/login/verify" },
	totpStart: { method: "post", path: "/totp" },
	totpConfirm: { method: "post", path: "/totp/confirm" },
	totpStop: { method: "post", path: "/totp/stop" },
	totpRecovery: { method: "post", path: "/totp/codes" },
};
/** The keys of an input that are not the entity's, and hold no secret. */
const OWN: Record<string, readonly string[]> = {
	list: ["limit", "offset"],
	search: ["q", "limit", "offset"],
	sessionList: ["limit", "offset"],
	emailLinkSend: ["email", "browser", "requestedAt"],
	oauthCallback: ["iss"],
	oauthLink: ["iss"],
	passwordResetSend: ["email", "requestedAt"],
	emailVerifySend: ["email", "account", "requestedAt", "expiresAt", "noticeAt"],
	teamInvite: ["email", "role"],
	teamInviteSend: ["invitationId"],
	teamInvitations: ["limit", "after"],
	teamJoin: ["id"],
	teamRole: ["memberId", "role"],
	teamRemove: ["memberId"],
	import: ["content"],
	exportRun: ["transfer"],
	importRun: ["transfer"],
	transferStatus: ["id"],
};
/** They read the audit log, whose entity is afora's own and has no sensitive key. */
const READS_LOG = ["auditOf", "auditLog"];
const isKeys = (name: string) => name.startsWith("apiKey");
const isTotp = (name: string) => name.startsWith("totp");
const isSessions = (name: string) => name.startsWith("session");
const pluginsOf = (name: string): readonly string[] =>
	isKeys(name) ? ["apiKey"] : isSessions(name) ? ["session"] : PLUGINS;
const expiresOf = (name: string): object =>
	isSessions(name) ? { expires: { after: { days: 30 } } } : {};

/** The use case `name` over an entity that declares `key` sensitive, with `more` options. */
function classOf(name: string, key: string, more: object = {}): Any {
	const entity = (called: string, plugins: readonly string[], more = {}): Any =>
		({
			[called]: class extends (entityOf as Any)(
				blueprintOf(() => ({})),
				{
					name: called,
					versioned: true,
					plugins: (ctx: Any) => plugins.map((plugin) => ctx[plugin]),
					...more,
				},
			) {},
		})[called];
	const Thing: Any = (() => {
		class Thing extends (entityOf as Any)(
			blueprintOf((ctx: Any) =>
				Object.fromEntries(
					Object.entries(FIELDS).map(([field, type]) => [
						field,
						type.endsWith("?") ? ctx.optional[type.slice(0, -1)] : ctx[type],
					]),
				),
			),
			{
				name: "Thing",
				versioned: true,
				sensitive: [key, ...KEPT],
				change: ["title", "note", ...KEPT],
				plugins: (ctx: Any) => pluginsOf(name).map((plugin) => ctx[plugin]),
				...expiresOf(name),
			},
		) {}
		return Thing;
	})();
	const Session = entity("Session", ["session"]);
	const Link = entity("Link", ["emailLink"]);
	const Member = entity("Member", ["teamMember"]);
	const Invitation = entity("Invitation", ["teamInvitation"]);
	const Person = (() => {
		class Person extends entityOf(
			blueprintOf((ctx) => ({
				email: ctx.email,
				proven: ctx.optional.email,
			})),
			{ name: "Person", unique: ["email"], sensitive: ["proven"] },
		) {}
		return Person;
	})();
	const repository = (of: Any, without: readonly string[]): Any =>
		(repositoryOf as Any)({
			entity: of,
			actions: ACTIONS.filter(
				(action) =>
					!without.includes(action) && (of === Thing || action !== "search"),
			),
			...(of === Thing && { indexes: INDEXES }),
			deletion: "soft",
		});
	const Things = repository(
		Thing,
		isKeys(name) || isSessions(name) ? ["findByEmail"] : [],
	);
	const Sessions = repository(Session, ["findByEmail"]);
	const Links = (repositoryOf as Any)({
		entity: Link,
		actions: ["findByEmail", "findByDigest", "create", "update"],
	});
	const AccountLinks = (repositoryOf as Any)({
		entity: entity("AccountLink", ["accountLink"]),
		actions: ["findBySlot", "findByDigest", "create", "update"],
	});
	const Identities = (repositoryOf as Any)({
		entity: entity("Identity", ["identity"]),
		actions: ["findByIdentity", "create", "delete"],
	});
	const Factors = (repositoryOf as Any)({
		entity: entity("Factor", ["secondFactor"]),
		actions: ["findBySubject", "findByChallenge", "create", "update"],
	});
	const People = repository(Person, []);
	const Members = (repositoryOf as Any)({
		entity: Member,
		actions: ["findMany", "count", "create", "update", "delete"],
	});
	const Invitations = (repositoryOf as Any)({
		entity: Invitation,
		actions: [
			"findById",
			"findMany",
			"findCursor",
			"create",
			"update",
			"delete",
		],
	});
	const mail = serviceOf<{ send(message: unknown): Promise<void> }>("mail");
	const named: Record<string, unknown> = {
		Sessions,
		Links,
		AccountLinks,
		Factors,
		Identities,
		mail,
		files: serviceOf("files"),
	};
	if (name.startsWith("team")) {
		named.Crew = (teamOf as Any)({
			name: "Crew",
			teams: Things,
			members: Members,
			accounts: People,
			verified: "proven",
			invitations: Invitations,
			context: "crewId",
			roles: { boss: ["manage"], hand: [] },
			owner: "boss",
			manage: "manage",
		});
	}
	if (READS_LOG.includes(name)) {
		return std[name](auditEntriesOf(), {
			name: "Work",
			access: { scopes: ["manage"] },
			...(name === "auditOf" ? { entity: Thing } : {}),
		});
	}
	return std[name](Things, {
		name: "Work",
		...Object.fromEntries(
			Object.entries({ ...OPTIONS[name], ...more }).map(([option, value]) => [
				option,
				typeof value === "string" ? (named[value] ?? value) : value,
			]),
		),
		...accessOf(name),
		...(ROUTES[name] === undefined ? {} : { route: ROUTES[name] }),
	});
}

/** The sensitive keys the class has in its input, and every key of it. */
function inCore(
	name: string,
	key: string,
): { readonly sensitive: string[]; readonly keys: string[] } {
	const { blueprint } = classOf(name, key);
	const keys = Object.keys(blueprint.properties);
	return {
		keys,
		sensitive: keys.filter(
			(each) => sensitivePathOf(blueprint, [each]) !== undefined,
		),
	};
}

function inSpec(name: string, key: string): string[] {
	const spec = {
		version: 1,
		name: "parity",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Thing: {
				fields: FIELDS,
				versioned: true,
				sensitive: [key, ...KEPT],
				change: ["title", "note", ...KEPT],
				plugins: pluginsOf(name),
				...expiresOf(name),
			},
		},
		repositories: {
			Things: { entity: "Thing", actions: ACTIONS, indexes: INDEXES },
		},
		useCases: {
			Work: {
				generic: name,
				repository: "Things",
				options: OPTIONS[name],
				...accessOf(name),
			},
		},
	};
	return [
		...sensitiveInputOf(spec.useCases.Work, scopeOf(spec, {}, [])).keys(),
	];
}

describe("SEC-96: the core and the validator find the same in a standard input", () => {
	test("SEC-96: every standard use case is here", () => {
		expect([...Object.keys(OPTIONS), ...READS_LOG].sort()).toEqual(
			Object.keys(std).sort(),
		);
	});

	test.each(READS_LOG)("%s takes no sensitive key (#367)", (name) => {
		expect(inCore(name, "title").sensitive).toEqual([]);
		const work = {
			generic: name,
			repository: "AuditEntries",
			options: name === "auditOf" ? { entity: "Thing" } : {},
			access: { scopes: ["manage"] },
		};
		const spec = {
			version: 1,
			name: "parity",
			audit: {},
			entities: { Thing: { fields: FIELDS, sensitive: ["title", ...KEPT] } },
			useCases: { Work: work },
		};
		expect([...sensitiveInputOf(work, scopeOf(spec, {}, []))]).toEqual([]);
	});

	// `note` stays open: a list filters by it and an update changes it.
	const KEYS = [
		...Object.keys(FIELDS).filter((key) => key !== "note"),
		"id",
		"version",
	];
	test.each(Object.keys(OPTIONS))("SEC-96: %s", (name) => {
		const keys = [
			...KEYS,
			...(isKeys(name)
				? ["scopes", "expiresAt"]
				: isSessions(name)
					? ["subject"]
					: ["email", "tags"]),
		];
		for (const key of keys) {
			const core = inCore(name, key);
			expect([key, inSpec(name, key).sort()]).toEqual([
				key,
				core.sensitive.sort(),
			]);
			// Its own keys are not the entity's, whatever they are called.
			const same = core.keys.includes(key) && !OWN[name]?.includes(key);
			expect([key, core.sensitive.includes(key)]).toEqual([key, same]);
		}
	});
});

// What a hook of a formula is not given unasked: whatever a standard use case
// answers outside an entity is a secret, or is listed here as none.
const PAGE = ["total", "limit", "offset"];
const ISSUE_KEYS = [
	...["row", "column", "code", "message"].map((key) => `issues.${key}`),
	"truncated",
];
const DONE = ["done"];
const INVITED = ["id", "teamId", "role", "expiresAt"].map(
	(key) => `items.${key}`,
);
const OPEN: Record<string, readonly string[]> = {
	list: PAGE,
	// Its rows hold aggregates, and no sensitive key is grouped or aggregated.
	report: ["items.n"],
	search: PAGE,
	sessionList: [
		...["id", "createdAt", "lastUsedAt", "expiresAt", "current"].map(
			(key) => `items.${key}`,
		),
		...PAGE,
	],
	sessionRevoke: DONE,
	sessionRevokeAll: ["revoked"],
	totpStop: DONE,
	emailLinkSend: DONE,
	oauthLink: DONE,
	passwordResetStart: DONE,
	passwordResetSend: DONE,
	passwordResetFinish: DONE,
	emailVerifyStart: DONE,
	emailVerifySend: DONE,
	emailVerifyFinish: DONE,
	changeEmail: DONE,
	teamInviteSend: DONE,
	teamInvitations: [...INVITED, "next"],
	export: ["status", "id", "filename", "contentType", "content", "rows"],
	exportRun: DONE,
	importRun: DONE,
	import: ["status", "id", "rows", "stored", "failed", ...ISSUE_KEYS],
	transferStatus: [
		...["id", "kind", "status", "rows", "total", "stored", "failed"],
		...ISSUE_KEYS,
		...["error", "filename", "contentType", "content", "expiresAt"],
	],
	auditOf: ["limit", "next"],
	auditLog: ["limit", "next"],
};
/** The secrets each one answers, with the options by which it answers them all. */
const ISSUED: Record<string, readonly [readonly string[], object?]> = {
	login: [
		["token", "refreshToken", "challenge"],
		{ token, sessions: "Sessions", factors: "Factors" },
	],
	refresh: [["token", "refreshToken"]],
	logout: [["token", "refreshToken"]],
	loginVerify: [["token", "refreshToken"], { token, sessions: "Sessions" }],
	totpStart: [["secret", "uri"]],
	totpConfirm: [["recoveryCodes"]],
	totpRecovery: [["recoveryCodes"]],
	emailLinkStart: [["browser"]],
	emailLinkFinish: [
		["token", "refreshToken", "challenge"],
		{ factors: "Factors" },
	],
	oauthStart: [["url", "flow"]],
	oauthCallback: [
		["token", "refreshToken", "challenge", "flow"],
		{ factors: "Factors" },
	],
	oauthLinkStart: [["url", "flow"]],
	oauthLink: [["flow"]],
	apiKeyCreate: [["key"]],
	// Whoever holds the link reads the file.
	transferStatus: [["url"]],
};

/** What `response` holds outside the entities, by path: the secrets, and the rest. */
function answeredOf(response: Any): { secret: string[]; open: string[] } {
	const found = { secret: [] as string[], open: [] as string[] };
	const visit = (blueprint: Any, path: readonly string[]): void => {
		for (const [key, field] of Object.entries<Any>(blueprint.properties)) {
			const held = field.item ?? field;
			if (recordFieldOf(held)) continue;
			const at = [...path, key].join(".");
			if (sensitivePathOf(blueprint, [key]) === key) found.secret.push(at);
			else if (held.properties) visit(held, [...path, key]);
			else found.open.push(at);
		}
	};
	if (response?.properties) visit(response, []);
	return found;
}

describe("the secrets a standard use case answers are known as secrets (#690)", () => {
	test.each(Object.keys(std))("%s (#690)", (name) => {
		const [secret, more] = ISSUED[name] ?? [[]];
		expect(answeredOf(classOf(name, "title", more).response)).toEqual({
			secret: [...secret],
			open: [...(OPEN[name] ?? [])],
		});
	});
});
