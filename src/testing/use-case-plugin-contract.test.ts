import { describe, expect, it, test } from "bun:test";
import { teamOf } from "../core/team/team";
import {
	type AnyRepository,
	type AnyUseCasePlugin,
	blueprintBuilderOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
	serviceOf,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "../index";
import { auditEntriesOf } from "../std/audit";
import type { TransferStorage } from "../std/use-cases/transfer";
import type { ContractRunner } from "./provider-contract";
import { useCasePluginContract } from "./use-case-plugin-contract";

const runner = { describe, it, expect };

const named = { env: "AFORA_PLUGIN_CONTRACT_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";
const token = {
	secret: named,
	issuer: "contract",
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
} as const;

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		change: ["title"],
		plugins: (ctx) => [ctx.publishable, ctx.archivable, ctx.taggable],
	},
) {}
class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
class Session extends entityOf(
	blueprintOf(() => ({})),
	{
		plugins: (ctx) => [ctx.session],
	},
) {}

/** The sessions of the caller. */
class Device extends entityOf(
	blueprintOf(() => ({})),
	{ plugins: (ctx) => [ctx.session], expires: { after: { days: 30 } } },
) {}
const ofCaller = {
	target: () =>
		repositoryOf({
			entity: Device,
			actions: ["findById", "findPage", "findMany", "delete"],
		}),
	options: [{ owner: { key: "subject", context: "userId" } }],
	missing: () => plains(),
};

/** An account with a second factor: a class of its own, since every login of it asks for one. */
class Guarded extends entityOf(
	blueprintOf(() => ({})),
	{ plugins: (ctx) => [ctx.authenticatable] },
) {}
class Factor extends entityOf(
	blueprintOf(() => ({})),
	{ versioned: true, plugins: (ctx) => [ctx.secondFactor] },
) {}
const Factors = repositoryOf({
	entity: Factor,
	actions: ["findBySubject", "findByChallenge", "create", "update"],
	provider: inMemoryProvider(),
});
const factored = (options: object = {}) => ({
	target: () =>
		repositoryOf({
			entity: Guarded,
			actions: ["findById"],
			provider: inMemoryProvider(),
		}) as unknown as AnyRepository,
	options: [
		{
			factors: Factors,
			attempts: { max: 5, window: { minutes: 15 } },
			...options,
		},
	],
	missing: () => plains(),
});
class Identity extends entityOf(
	blueprintOf(() => ({})),
	{ plugins: (ctx) => [ctx.identity] },
) {}
const identities = repositoryOf({
	entity: Identity,
	actions: ["findByIdentity", "create", "delete"],
	provider: inMemoryProvider(),
});
const oauth = {
	provider: {
		issuer: "https://login.example",
		clientId: "contract",
		redirectUri: "https://app.example/back",
	},
	token,
};

const Files = serviceOf<TransferStorage>("files");

const byCaller = { owner: { key: "id", context: "userId" } };

const ALL = [
	"create",
	"findById",
	"findPage",
	"update",
	"delete",
	"restore",
] as const;
const posts = () =>
	repositoryOf({
		entity: Post,
		actions: [...ALL],
		deletion: "soft",
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
const counted = () =>
	repositoryOf({
		entity: Post,
		actions: ["aggregate"],
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
const filed = () =>
	repositoryOf({
		entity: Post,
		actions: ["create", "findById", "findCursor"],
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
const searched = () =>
	repositoryOf({
		entity: Post,
		actions: ["search"],
		indexes: { words: { where: [], search: ["title"] } },
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
const members = () =>
	repositoryOf({
		entity: Member,
		actions: ["findById", "findByEmail", "create", "update"],
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
const Sessions = repositoryOf({
	entity: Session,
	actions: ["create", "findById", "increment", "delete"],
	provider: inMemoryProvider(),
});
class Reader extends entityOf(
	blueprintOf((ctx) => ({
		email: ctx.email,
		verifiedEmail: ctx.optional.email,
	})),
	{
		unique: ["email"],
		sensitive: ["verifiedEmail"],
	},
) {}
const readers = () =>
	repositoryOf({
		entity: Reader,
		actions: ["findByEmail"],
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
const visitors = () =>
	repositoryOf({
		entity: Reader,
		actions: ["findById"],
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
class Link extends entityOf(
	blueprintOf(() => ({})),
	{ versioned: true, plugins: (ctx) => [ctx.emailLink] },
) {}
const Links = repositoryOf({
	entity: Link,
	actions: ["findByEmail", "findByDigest", "create", "update"],
	provider: inMemoryProvider(),
});
class AccountLink extends entityOf(
	blueprintOf(() => ({})),
	{ versioned: true, plugins: (ctx) => [ctx.accountLink] },
) {}
const AccountLinks = repositoryOf({
	entity: AccountLink,
	actions: ["findBySlot", "findByDigest", "create", "update"],
	provider: inMemoryProvider(),
});
class Holder extends entityOf(
	blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
	{
		versioned: true,
		sensitive: ["sessionVersion"],
		change: ["sessionVersion"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}
const holders = () =>
	repositoryOf({
		entity: Holder,
		actions: ["findByEmail", "patch"],
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
class Verifiable extends entityOf(
	blueprintOf(() => ({})),
	{
		versioned: true,
		plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
	},
) {}
const verifiables = () =>
	repositoryOf({
		entity: Verifiable,
		actions: ["findById", "findByEmail", "patch"],
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
class Key extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{ versioned: true, plugins: (ctx) => [ctx.apiKey] },
) {}
const keys = () =>
	repositoryOf({
		entity: Key,
		actions: ["create", "findById", "update"],
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;
const Mail = serviceOf<{ send(message: object): Promise<unknown> }>("mail");
/** A repository of an entity without the record plugins the lifecycle plugins need. */
class Plain extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
const plains = () =>
	repositoryOf({
		entity: Plain,
		actions: [...ALL],
		deletion: "soft",
		provider: inMemoryProvider(),
	}) as unknown as AnyRepository;

class Space extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
class SpaceMember extends entityOf(
	blueprintOf(() => ({})),
	{ versioned: true, plugins: (ctx) => [ctx.teamMember] },
) {}
class SpaceInvitation extends entityOf(
	blueprintOf(() => ({})),
	{ versioned: true, plugins: (ctx) => [ctx.teamInvitation] },
) {}
const Spaces = repositoryOf({
	entity: Space,
	actions: ["create", "findById"],
	provider: inMemoryProvider(),
});
const spaces = () => Spaces as unknown as AnyRepository;
/** The options of the use cases of a team: the team, and who calls. */
const inTeam = {
	team: teamOf({
		name: "SpaceTeam",
		teams: Spaces,
		members: repositoryOf({
			entity: SpaceMember,
			actions: ["findMany", "count", "create", "update", "delete"],
			provider: inMemoryProvider(),
		}),
		accounts: repositoryOf({
			entity: Reader,
			actions: ["findById"],
			provider: inMemoryProvider(),
		}),
		invitations: repositoryOf({
			entity: SpaceInvitation,
			actions: [
				"findById",
				"findMany",
				"findCursor",
				"create",
				"update",
				"delete",
			],
			provider: inMemoryProvider(),
		}),
		verified: "verifiedEmail",
		context: "spaceId",
		roles: { boss: ["members:manage"] },
		owner: "boss",
		manage: "members:manage",
	}),
	access: { context: { userId: "subject" } },
};

/** What each plugin of `StdUseCases` is run on. */
const settings: Record<
	string,
	{
		readonly target: () => AnyRepository;
		readonly options?: readonly object[];
		readonly missing?: () => AnyRepository;
	}
> = {
	create: { target: posts, options: [{}, { name: "AddPost" }] },
	get: { target: posts, options: [{}, { name: "ReadPost" }] },
	list: { target: posts },
	search: { target: searched, options: [{ excerpts: true }] },
	report: { target: counted, options: [{ give: { posts: "count" } }] },
	export: {
		target: filed,
		options: [{ columns: ["title"] }, { columns: ["title"], format: "jsonl" }],
	},
	exportRun: { target: filed, options: [{ storage: Files }] },
	import: { target: filed, options: [{ columns: ["title"] }] },
	importRun: {
		target: filed,
		options: [{ columns: ["title"], storage: Files }],
	},
	transferStatus: {
		target: filed,
		options: [{ storage: Files, requester: { context: "userId" } }],
	},
	update: { target: posts },
	delete: { target: posts },
	restore: { target: posts },
	publish: { target: posts, missing: plains },
	unpublish: { target: posts, missing: plains },
	archive: { target: posts, missing: plains },
	unarchive: { target: posts, missing: plains },
	tag: { target: posts, missing: plains },
	untag: { target: posts, missing: plains },
	register: {
		target: members,
		options: [{ as: "member" }, { as: "admin" }],
		missing: plains,
	},
	login: {
		target: members,
		options: [{ as: "member", token }],
		missing: plains,
	},
	changePassword: { target: members, missing: plains },
	refresh: { target: members, options: [{ token }] },
	logout: { target: members, options: [{ sessions: Sessions }] },
	sessionList: ofCaller,
	sessionRevoke: ofCaller,
	sessionRevokeAll: ofCaller,
	loginVerify: factored(),
	totpStart: factored({ ...byCaller, issuer: "Shop" }),
	totpConfirm: factored(byCaller),
	totpStop: factored(byCaller),
	totpRecovery: factored(byCaller),
	emailLinkStart: { target: readers, options: [{ job: "sendLink" }] },
	emailLinkSend: {
		target: readers,
		options: [{ links: Links, mail: Mail, url: "https://app.example/enter" }],
	},
	emailLinkFinish: { target: readers, options: [{ links: Links, token }] },
	oauthStart: { target: visitors, options: [oauth] },
	oauthCallback: { target: visitors, options: [{ ...oauth, identities }] },
	oauthLinkStart: { target: visitors, options: [{ ...oauth, ...byCaller }] },
	oauthLink: {
		target: visitors,
		options: [{ ...oauth, ...byCaller, identities }],
	},
	passwordResetStart: {
		target: holders,
		options: [
			{
				job: "sendReset",
				attempts: { max: 5, window: { minutes: 15 }, by: "email" },
			},
		],
		missing: plains,
	},
	passwordResetSend: {
		target: holders,
		options: [
			{ links: AccountLinks, mail: Mail, url: "https://app.example/reset" },
		],
		missing: plains,
	},
	passwordResetFinish: {
		target: holders,
		options: [
			{
				links: AccountLinks,
				token: { versionFrom: "sessionVersion" },
				job: "sendReset",
			},
		],
		missing: plains,
	},
	emailVerifyStart: {
		target: verifiables,
		options: [
			{
				job: "sendVerification",
				attempts: { max: 5, window: { minutes: 15 }, by: "email" },
			},
		],
		missing: plains,
	},
	emailVerifySend: {
		target: verifiables,
		options: [
			{ links: AccountLinks, mail: Mail, url: "https://app.example/verify" },
			{ links: AccountLinks, mail: Mail, code: true },
		],
		missing: plains,
	},
	emailVerifyFinish: {
		target: verifiables,
		options: [
			{ links: AccountLinks },
			{
				links: AccountLinks,
				code: true,
				attempts: { max: 5, window: { minutes: 15 }, by: "email" },
			},
		],
		missing: plains,
	},
	changeEmail: {
		target: verifiables,
		options: [
			{
				job: "sendVerification",
				attempts: { max: 5, window: { minutes: 15 }, by: "email" },
				owner: { key: "id", context: "userId" },
			},
		],
		missing: plains,
	},
	apiKeyCreate: {
		target: keys,
		options: [{ access: { scopes: ["admin"] }, scopes: ["posts:read"] }],
		missing: plains,
	},
	apiKeyRevoke: { target: keys, missing: plains },
	teamCreate: { target: spaces, options: [inTeam] },
	teamInvite: { target: spaces, options: [{ ...inTeam, job: "sendInvite" }] },
	teamInviteSend: {
		target: spaces,
		options: [
			{ team: inTeam.team, mail: Mail, url: "https://app.example/join" },
		],
	},
	teamInvitations: { target: spaces, options: [inTeam] },
	teamJoin: { target: spaces, options: [inTeam] },
	teamRole: { target: spaces, options: [inTeam] },
	teamRemove: { target: spaces, options: [inTeam] },
	auditOf: {
		target: () => auditEntriesOf(),
		options: [{ entity: Plain, access: { scopes: ["audit:read"] } }],
	},
	auditLog: {
		target: () => auditEntriesOf(),
		options: [{ access: { scopes: ["audit:read"] } }],
	},
};

/** A use case of a team is made for the one repository its team names. */
const forOneRepository = (runner: ContractRunner): ContractRunner => ({
	...runner,
	it: (name, body) => {
		if (!name.startsWith("make gives one class per repository"))
			runner.it(name, body as () => void);
	},
});

/**
 * The contract registers no jobs, and the use cases named in `ENQUEUE` enqueue
 * one: that one case is left out here, and the tests of each register and
 * describe it.
 */
const ENQUEUE = [
	"emailLinkStart",
	"passwordResetStart",
	"passwordResetFinish",
	"emailVerifyStart",
	"changeEmail",
];
const withoutRegistration: ContractRunner = {
	...runner,
	it: (name, body) => {
		if (!name.startsWith("the class it makes registers"))
			runner.it(name, body as () => void);
	},
};

describe("useCasePluginContract: every plugin of StdUseCases passes (#323)", () => {
	test("each plugin of the catalog has its settings here (#323)", () => {
		expect(Object.keys(settings).sort()).toEqual(
			Object.keys(StdUseCases.plugins).sort(),
		);
	});
	for (const plugin of StdUseCases.list) {
		const given = settings[plugin.name];
		if (!given) continue;
		useCasePluginContract(
			plugin.name.startsWith("team")
				? forOneRepository(
						plugin.name === "teamInvite" ? withoutRegistration : runner,
					)
				: ENQUEUE.includes(plugin.name)
					? withoutRegistration
					: runner,
			plugin,
			given,
		);
	}
});

describe("useCasePluginContract: the plugin of docs/use-cases.md#plugins passes (#323)", () => {
	const fields = blueprintBuilderOf();
	class Note extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
	const get = useCasePluginOf("get", {
		description: "Finds an entity by id.",
		requires: { actions: ["findById"] },
		compile: (target, options) => ({
			name: (options.name as string | undefined) ?? `Get${target.entityName}`,
			blueprint: fields(() => ({ id: target.field("id").field })),
			response: fields(() => ({ item: target.entity })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				{ find: "repository.findById", args: ["$input.id"], as: "found" },
				{ ensure: "exists", value: "$found", error: UseCaseEntityNotFound },
				{ return: { item: "$found" } },
			],
		}),
	});
	// Without `missing`: a repository of Note with no action of requires is made.
	useCasePluginContract(runner, get, {
		target: () => repositoryOf({ entity: Note, actions: ["findById"] }),
		options: [{}, { name: "ReadNote" }],
	});
});

/** Runs the cases of `contract` with a runner of its own, and gives the error of each case by name. */
async function casesOf(
	contract: (runner: ContractRunner) => void,
): Promise<Map<string, unknown>> {
	const bodies: [string, () => unknown][] = [];
	contract({
		describe: (_name, body) => body(),
		it: (name, body) => {
			bodies.push([name, body]);
		},
		expect: (value) => ({
			toBe: (expected) => expect(value).toBe(expected),
			toEqual: (expected) => expect(value).toEqual(expected),
		}),
	});
	const results = new Map<string, unknown>();
	for (const [name, body] of bodies) {
		try {
			await body();
			results.set(name, undefined);
		} catch (error) {
			results.set(name, error);
		}
	}
	return results;
}

const failing = (results: Map<string, unknown>) =>
	[...results].filter(([, error]) => error !== undefined).map(([name]) => name);

const SAME_CLASS =
	"make gives one class per repository and equal options, and useCaseOriginOf gives where it comes from";
const REQUIRES =
	"make throws UseCaseUnavailable for a repository that lacks what requires names";

describe("useCasePluginContract: a plugin with a defect fails its case (#323)", () => {
	const get = StdUseCases.plugins.get as unknown as AnyUseCasePlugin;

	test("a make that builds a new class each call fails the case of one class per options (#323)", async () => {
		const fresh: AnyUseCasePlugin = {
			...get,
			make: ((repository: unknown, options?: object) => {
				const Made = (
					get.make as (
						repository: unknown,
						options?: object,
					) => new () => object
				)(repository, options);
				return class extends Made {};
			}) as never,
		};
		const results = await casesOf((given) =>
			useCasePluginContract(given, fresh, { target: posts }),
		);

		expect(failing(results)).toEqual([SAME_CLASS]);
		expect((results.get(SAME_CLASS) as Error).message).toBe(
			'Use case plugin "get": make gives another class for the same repository and equal options {}: a command, an application and a test that make it must name the same use case.',
		);
	});

	test("a requires it does not check fails the case of a repository that lacks it (#323)", async () => {
		// It declares findById, but its make never looks.
		const careless = useCasePluginOf("careless", {
			compile: (target) => ({
				name: `Careless${target.entityName}`,
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
				steps: [{ return: {} }],
			}),
		});
		const declared: AnyUseCasePlugin = {
			...careless,
			requires: Object.freeze({ actions: ["findById"], plugins: [] }),
			toJSON: () => ({
				...careless.toJSON(),
				requires: { actions: ["findById"], plugins: [] },
			}),
		};
		const results = await casesOf((given) =>
			useCasePluginContract(given, declared, { target: posts }),
		);

		// A copy of a plugin is not the plugin useCaseOriginOf names, either.
		expect(failing(results)).toEqual([SAME_CLASS, REQUIRES]);
		expect((results.get(REQUIRES) as Error).message).toBe(
			'Use case plugin "careless": make accepts a repository that lacks {"actions":["findById"],"plugins":[]}: it must check requires and throw UseCaseUnavailable.',
		);
	});

	test("a toJSON off its shape, and options it takes as they come, fail their cases (#323)", async () => {
		const loose: AnyUseCasePlugin = {
			...get,
			toJSON: () => ({ ...get.toJSON(), kind: "plugin", extra: 1 }) as never,
			make: ((repository: unknown, options?: unknown) =>
				(get.make as (repository: unknown, options?: unknown) => unknown)(
					repository,
					typeof options === "object" ? {} : options,
				)) as never,
		};
		const results = await casesOf((given) =>
			useCasePluginContract(given, loose, { target: posts }),
		);

		expect(
			(results.get("toJSON() has its documented shape") as Error).message,
		).toBe(
			'Use case plugin "get": toJSON() has keys it does not document: extra.',
		);
		expect(
			(
				results.get(
					"make throws InvalidUseCasePlugin for what is not a repository and for options that are not a plain object",
				) as Error
			).message,
		).toBe(
			'Use case plugin "get": make with a list as options does not throw, where InvalidUseCasePlugin is expected.',
		);
	});

	test("refuses what it cannot run (#323)", () => {
		expect(() =>
			useCasePluginContract(runner, {} as never, { target: posts }),
		).toThrow(TypeError);
		expect(() =>
			useCasePluginContract(
				runner,
				StdUseCases.plugins.get as unknown as AnyUseCasePlugin,
				{} as never,
			),
		).toThrow(TypeError);
	});
});
