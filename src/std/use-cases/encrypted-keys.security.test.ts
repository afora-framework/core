import { describe, expect, test } from "bun:test";
import { teamOf, webhookEndpointsOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	listOf,
	recordOf,
	repositoryOf,
	StdUseCases,
	useCasePluginOf,
} from "../../index";

// biome-ignore lint/suspicious/noExplicitAny: the options are given by name
const ctx = StdUseCases.context as any;
const token = {
	secret: { env: "AFORA_ENCRYPTED_KEYS_SECRET" },
	versionFrom: "tokenVersion",
	refresh: { expiresIn: 3600 },
};
process.env.AFORA_ENCRYPTED_KEYS_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

const ACCOUNT_ACTIONS = [
	"findById",
	"findByEmail",
	"create",
	"update",
	"patch",
	"increment",
] as const;

const usersOf = (encrypted: readonly string[] = []) =>
	repositoryOf({
		entity: class User extends entityOf(
			blueprintOf((ctx) => ({
				tokenVersion: ctx.integer({ min: 0, default: 0 }),
			})),
			{
				name: "User",
				versioned: true,
				plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
				change: ["tokenVersion"],
				sensitive: ["tokenVersion"],
				encrypted: encrypted as never,
			},
		) {},
		actions: ACCOUNT_ACTIONS,
	});

const sessionsOf = (encrypted: readonly string[] = []) =>
	repositoryOf({
		entity: class Session extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Session",
				plugins: (ctx) => [ctx.session],
				encrypted: encrypted as never,
			},
		) {},
		actions: [
			"findById",
			"findMany",
			"findPage",
			"create",
			"increment",
			"delete",
		],
	});

const identitiesOf = (encrypted: readonly string[] = []) =>
	repositoryOf({
		entity: class Identity extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Identity",
				plugins: (ctx) => [ctx.identity],
				encrypted: encrypted as never,
			},
		) {},
		actions: ["findByIdentity", "findMany", "create", "delete"],
	});

const linksOf = () =>
	repositoryOf({
		entity: class Link extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Link",
				versioned: true,
				plugins: (ctx) => [ctx.accountLink],
			},
		) {},
		actions: ["findBySlot", "findByDigest", "create", "update"],
	});

const owner = { key: "id", context: "userId" };

describe("SEC-126: no standard use case reads the store by an encrypted key", () => {
	test("every one that matches, orders or adds to a key says which (SEC-126)", () => {
		expect(
			Object.fromEntries(
				StdUseCases.list.map(({ name, requires }) => [
					name,
					requires.reads ?? {},
				]),
			),
		).toMatchSnapshot();
	});

	test("changePassword refuses the subject of its sessions, and the account of its identities (SEC-126)", () => {
		const Users = usersOf();
		expect(() =>
			ctx.changePassword(Users, { owner, sessions: sessionsOf(["subject"]) }),
		).toThrow('the key of sessions "subject" is encrypted');
		expect(() =>
			ctx.changePassword(Users, {
				owner,
				identities: identitiesOf(["userId"]),
			}),
		).toThrow('the key of identities "userId" is encrypted');
		expect(() =>
			ctx.changePassword(Users, { owner, sessions: sessionsOf() }),
		).not.toThrow();
	});

	test("passwordResetFinish refuses them too (SEC-126)", () => {
		const finish = (given: object) => () =>
			ctx.passwordResetFinish(usersOf(), {
				links: linksOf(),
				token,
				job: "notice",
				...given,
			});
		expect(finish({ sessions: sessionsOf(["subject"]) })).toThrow(
			'"subject" is encrypted',
		);
		expect(finish({ identities: identitiesOf(["userId"]) })).toThrow(
			'"userId" is encrypted',
		);
	});

	test("a token version the store has to add to is refused (SEC-126)", () => {
		const Users = usersOf(["tokenVersion"]);
		const given = { token: { versionFrom: "tokenVersion" }, owner };
		for (const make of [
			() => ctx.refresh(Users, { token }),
			() => ctx.logout(Users, given),
			() => ctx.changePassword(Users, given),
			() =>
				ctx.passwordResetFinish(Users, {
					links: linksOf(),
					token,
					job: "notice",
				}),
		]) {
			expect(make).toThrow('token.versionFrom "tokenVersion" is encrypted');
		}
	});

	test("refresh refuses the generation of a session (SEC-126)", () => {
		expect(() =>
			ctx.refresh(usersOf(), { token, sessions: sessionsOf(["generation"]) }),
		).toThrow('"generation" is encrypted');
	});

	test("search refuses the key of the owner (SEC-126)", () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ ownerId: ctx.id, title: ctx.string })),
			{ name: "Note", encrypted: ["ownerId"] },
		) {}
		const Notes = repositoryOf({
			entity: Note,
			actions: ["search"],
			text: ["title"],
			indexes: { words: { where: [], search: ["title"] } },
		});
		for (const given of [
			{ context: "userId" },
			{ key: "ownerId", context: "userId" },
		]) {
			expect(() => ctx.search(Notes, { owner: given })).toThrow(
				'owner.key "ownerId" is encrypted',
			);
		}
	});

	test("a team refuses the keys its use cases match, those of its API keys included (SEC-126)", () => {
		const crewOf = (encrypted: {
			readonly members?: string[];
			readonly keys?: string[];
			readonly invitations?: string[];
		}) => {
			class Workspace extends entityOf(
				blueprintOf((ctx) => ({ title: ctx.string })),
				{ name: "Workspace" },
			) {}
			class Person extends entityOf(
				blueprintOf((ctx) => ({ email: ctx.string })),
				{ name: "Person", unique: ["email"] },
			) {}
			class Member extends entityOf(
				blueprintOf(() => ({})),
				{
					name: "Member",
					versioned: true,
					plugins: (ctx) => [ctx.teamMember],
					encrypted: (encrypted.members ?? []) as never,
				},
			) {}
			class Key extends entityOf(
				blueprintOf((ctx) => ({ workspaceId: ctx.string })),
				{
					name: "Key",
					versioned: true,
					plugins: (ctx) => [ctx.apiKey],
					encrypted: (encrypted.keys ?? []) as never,
				},
			) {}
			return teamOf({
				name: "Crew",
				teams: repositoryOf({ entity: Workspace, actions: ["findById"] }),
				members: repositoryOf({
					entity: Member,
					actions: ["findMany", "count", "create", "update", "delete"],
				}),
				accounts: repositoryOf({ entity: Person, actions: ["findById"] }),
				context: "workspaceId",
				roles: { boss: ["crew:manage"] },
				owner: "boss",
				manage: "crew:manage",
				keys: repositoryOf({
					entity: Key,
					actions: ["findMany", "update"],
					scope: { key: "workspaceId", context: "workspaceId" },
				}),
			} as never);
		};
		expect(() => crewOf({})).not.toThrow();
		expect(() => crewOf({ members: ["role"] })).toThrow(
			'"role" of the entity of members is encrypted',
		);
		expect(() => crewOf({ keys: ["createdBy"] })).toThrow(
			'"createdBy" of the entity of keys is encrypted',
		);
	});

	test("webhook endpoints refuse the keys an event finds them by (SEC-126)", () => {
		class Mine extends entityOf(
			blueprintOf((ctx) => ({
				url: ctx.url,
				topics: ctx.listOf(ctx.string),
				secret: ctx.string,
				active: ctx.boolean,
				failures: ctx.integer,
			})),
			{ name: "Mine", change: ["failures"], encrypted: ["active"] },
		) {}
		expect(() =>
			webhookEndpointsOf(
				repositoryOf({
					entity: Mine,
					actions: ["findById", "findMany", "update"],
				}),
			),
		).toThrow('"active" of the entity is encrypted');
	});

	test("the sessions end before the password is written (SEC-126)", async () => {
		const Users = usersOf();
		const Sessions = sessionsOf();
		const opened = {
			token: { ...token, versionFrom: undefined },
			sessions: Sessions,
		};
		const base = inMemoryProvider();
		let away = false;
		const provider = {
			...base,
			async update(...args: Parameters<typeof base.update>) {
				if (away) throw new Error("the store is away");
				return base.update(...args);
			},
		};
		const app = applicationOf({
			name: "accounts",
			provider,
			entities: { User: Users.entity, Session: Sessions.entity },
			repositories: { Users, Sessions },
			useCases: {
				Register: ctx.register(Users, {
					name: "Register",
					values: { tokenVersion: 0 },
					omit: ["emailVerifiedAt"],
				}),
				Login: ctx.login(Users, { ...opened, name: "Login" }),
				Change: ctx.changePassword(Users, {
					name: "Change",
					owner,
					sessions: Sessions,
				}),
			},
		} as never);
		const { Register, Login, Change } = app.useCases as never as Record<
			string,
			{ run(...args: unknown[]): Promise<{ item: { id: string } }> }
		>;
		const { Sessions: sessions } = app.repositories as never as {
			readonly Sessions: { findMany(): Promise<readonly unknown[]> };
		};
		const ana = { email: "ana@x.dev", password: "S3nha!antiga" };
		const { item } = await (Register as NonNullable<typeof Register>).run(ana);
		await Login?.run(ana);
		expect(await sessions.findMany()).toHaveLength(1);
		away = true;
		await expect(
			Change?.run(
				{
					id: item.id,
					currentPassword: ana.password,
					password: "S3nha!nova",
				},
				{ context: { userId: item.id } },
			),
		).rejects.toThrow();
		expect(await sessions.findMany()).toEqual([]);
	});
});

describe("SEC-137: a key that holds a secret is not copied in clear", () => {
	const { make } = useCasePluginOf("showNote", {
		version: "1.0.0",
		requires: {
			actions: ["findById"],
			plugins: [],
			copies: { repository: ["note"] },
		},
		compile: () => ({
			input: {},
			output: {},
			steps: [],
		}),
	} as never);
	// Each its own: a blueprint knows what the records of it mask.
	const shape = () => blueprintOf((ctx) => ({ text: ctx.string }));
	class Secret extends recordOf(shape(), { sensitive: ["text"] }) {}
	class Sealed extends entityOf(shape(), {
		name: "Sealed",
		encrypted: ["text"],
	}) {}
	const using = (note: unknown) => () =>
		(make as (repository: unknown) => unknown)(
			repositoryOf({
				entity: class Page extends entityOf(
					blueprintOf(() => ({ note }) as never),
					{ name: "Page" },
				) {} as never,
				actions: ["findById"],
				relations: note === Sealed ? [Sealeds as never] : [],
			} as never),
		);
	const Sealeds = repositoryOf({
		entity: Sealed,
		actions: ["findById", "findMany"],
	});

	test.each([
		["a record", Secret],
		["a list", listOf(Secret)],
		["a blueprint", blueprintOf(() => ({ inner: Secret }))],
		["an entity", Sealed],
	])("%s (SEC-137)", (_, note) => {
		expect(using(note)).toThrow(/"note(\.inner)?\.text" of Page is sensitive/);
	});

	test("one with no secret is (SEC-137)", () => {
		expect(using(shape())).not.toThrow(/not available/);
	});
});
