import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { oidcFake } from "../../../tests/support/oidc-fake";
import { Delivery, deliveriesOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
	serviceOf,
} from "../../index";

// #340: an account of a provider that was linked is a way in. A password that
// was reset, by who has the mailbox, closes it.

// Each account costs the hash of a password.
setDefaultTimeout(30_000);
process.env.AFORA_OAUTH_RESET_SECRET =
	"a-secret-of-at-least-thirty-two-characters";
const fake = await oidcFake();
process.env.AFORA_OAUTH_RESET_CLIENT = fake.clientSecret;
afterAll(() => fake.stop());

const ctx = StdUseCases.context;
const token = {
	secret: { env: "AFORA_OAUTH_RESET_SECRET" },
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
	versionFrom: "sessionVersion",
} as const;
const provider = {
	issuer: fake.url,
	clientId: fake.clientId,
	clientSecret: { env: "AFORA_OAUTH_RESET_CLIENT" },
	redirectUri: "https://app.example/back",
	allowLoopback: true,
} as const;
const owner = { key: "id", context: "userId" } as const;
const attempts = { max: 9, window: { minutes: 15 } } as const;
const OLD = "S3nha!antiga";
const NEW = "S3nha!nova";
const INVALID = "UseCaseInvalidCredentials";
const Mail = serviceOf<{ send(message: { text: string }): Promise<unknown> }>(
	"mail",
);

/** Classes of their own for each test: the checks at declaration are by entity. */
function parts() {
	class User extends entityOf(
		blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
		{
			name: "User",
			versioned: true,
			sensitive: ["sessionVersion"],
			change: ["sessionVersion"],
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {}
	class Linked extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Linked", plugins: (ctx) => [ctx.identity] },
	) {}
	class Link extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Link", versioned: true, plugins: (ctx) => [ctx.accountLink] },
	) {}
	const Users = repositoryOf({
		entity: User,
		actions: [
			"findById",
			"findByEmail",
			"create",
			"patch",
			"update",
			"increment",
		],
	});
	const Identities = repositoryOf({
		entity: Linked,
		actions: ["findByIdentity", "create", "delete", "findMany", "count"],
	});
	const Links = repositoryOf({
		entity: Link,
		actions: ["findBySlot", "findByDigest", "create", "update"],
	});
	return { User, Linked, Link, Users, Identities, Links };
}

function build() {
	const { User, Linked, Link, Users, Identities, Links } = parts();
	const base = inMemoryProvider();
	/** Runs once, right after the next read, or write, of the entity named. */
	const after: { name?: string; run?: (() => Promise<unknown>) | undefined } =
		{};
	/** Runs before each operation over the rows of identities. */
	const before: {
		run?: ((operation: string) => Promise<unknown>) | undefined;
	} = {};
	const linkedRows = async (
		operation: string,
		{ entity }: { readonly entity: { readonly name: string } },
	) => {
		if (entity.name === "Linked") await before.run?.(operation);
	};
	const logs: unknown[] = [];
	const watched = async <T>(name: string, answer: Promise<T>): Promise<T> => {
		const value = await answer;
		if (after.name === name && after.run) {
			const { run } = after;
			after.run = undefined;
			await run();
		}
		return value;
	};
	const watching = {
		...base,
		findOne: (...args: Parameters<typeof base.findOne>) =>
			watched(`read ${args[0].entity.name}`, base.findOne(...args)),
		findMany: async (...args: Parameters<typeof base.findMany>) => {
			await linkedRows("list", args[0]);
			return base.findMany(...args);
		},
		insert: async (...args: Parameters<typeof base.insert>) => {
			await linkedRows("insert", args[0]);
			return base.insert(...args);
		},
		remove: async (...args: Parameters<typeof base.remove>) => {
			await linkedRows("remove", args[0]);
			return base.remove(...args);
		},
	} as typeof base;
	const outbox: string[] = [];
	const Deliveries = deliveriesOf();
	const Send = ctx.passwordResetSend(Users, {
		name: "SendReset",
		links: Links,
		mail: Mail,
		url: "https://app.example/reset",
	});
	const linking = { ...provider, redirectUri: "https://app.example/linked" };
	const Access = commandOf({
		name: "Access",
		useCases: (ctx) => ({
			register: ctx.register(Users, { values: { sessionVersion: 0 } }),
			refresh: ctx.refresh(Users, { token }),
			start: ctx.oauthStart(Users, { provider, token }),
			back: ctx.oauthCallback(Users, {
				provider,
				token,
				identities: Identities,
			}),
			linkStart: ctx.oauthLinkStart(Users, {
				provider: linking,
				token,
				owner,
				attempts,
			}),
			link: ctx.oauthLink(Users, {
				provider: linking,
				token,
				owner,
				identities: Identities,
			}),
			change: ctx.changePassword(Users, { token, owner }),
			changeAll: ctx.changePassword(Users, {
				name: "ChangeAll",
				token,
				owner,
				identities: Identities,
			}),
			ask: ctx.passwordResetStart(Users, {
				job: "sendReset",
				attempts: { ...attempts, by: "email" },
			}),
			reset: ctx.passwordResetFinish(Users, {
				links: Links,
				token,
				job: "sendReset",
				identities: Identities,
			}),
		}),
	});
	const app = applicationOf({
		name: "reset",
		provider: watching,
		entities: { User, Linked, Link, Delivery },
		repositories: { Users, Identities, Links, Deliveries },
		useCases: { SendReset: Send },
		commands: { Access },
		services: {
			mail: () => ({
				send: async ({ text }: { text: string }) => void outbox.push(text),
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendReset: { run: Send } },
		log: {
			level: "warn",
			providers: [{ write: (...line: unknown[]) => void logs.push(line) }],
		},
	});
	const { Access: access } = app.commands;
	const join = async (email: string) =>
		(await access.run("register", { email, password: OLD })).item.id;
	const linkFrom = async (userId: string, sub: string) => {
		const { url, flow } = await access.run(
			"linkStart",
			{ currentPassword: OLD },
			{ context: { userId } },
		);
		return { ...fake.signIn(url, { sub }), flow };
	};
	const link = async (userId: string, sub: string) =>
		access.run("link", await linkFrom(userId, sub), { context: { userId } });
	const visit = async (sub: string) => {
		const { url, flow } = await access.run("start", {});
		return { ...fake.signIn(url, { sub }), flow };
	};
	const enter = async (sub: string) => access.run("back", await visit(sub));
	const reset = async (email: string) => {
		await access.run("ask", { email });
		await app.deliveries.drain();
		const given = outbox.at(-1)?.match(/#token=([\w-]+)/)?.[1] as string;
		await access.run("reset", { token: given, password: NEW });
	};
	const linked = () => app.repositories.Identities.count({});
	return {
		app,
		access,
		after,
		before,
		logs,
		join,
		link,
		linkFrom,
		visit,
		enter,
		reset,
		linked,
	};
}

const nameOf = (call: Promise<unknown>) =>
	call.then(
		() => "done",
		(error: Error) => error.name,
	);

describe("a provider that was linked, and a new password (#340)", () => {
	test("a reset removes the providers of the account, and of no other (#340)", async () => {
		const at = build();
		const ana = await at.join("ana@x.dev");
		const bia = await at.join("bia@x.dev");
		await at.link(ana, "eva");
		await at.link(ana, "eva-2");
		await at.link(bia, "bia");
		const { refreshToken } = await at.enter("eva");
		await at.reset("ana@x.dev");
		expect(await nameOf(at.enter("eva"))).toBe(INVALID);
		expect(await nameOf(at.enter("eva-2"))).toBe(INVALID);
		expect(
			await nameOf(
				at.access.run("refresh", { refreshToken: refreshToken as string }),
			),
		).toBe(INVALID);
		expect((await at.enter("bia")).item.id).toBe(bia);
		expect(await at.linked()).toBe(1);
	});

	test("a link in progress when the password is reset links nothing (#340)", async () => {
		const at = build();
		const ana = await at.join("ana@x.dev");
		const brought = await at.linkFrom(ana, "eva");
		// After the identity is looked for, and before it is stored.
		at.after.name = "read Linked";
		at.after.run = () => at.reset("ana@x.dev");
		expect(
			await nameOf(
				at.access.run("link", brought, { context: { userId: ana } }),
			),
		).toBe(INVALID);
		expect(await at.linked()).toBe(0);
	});

	test("a link of an account that was reset is not stored at all (#340)", async () => {
		const at = build();
		const ana = await at.join("ana@x.dev");
		const brought = await at.linkFrom(ana, "eva");
		const done: string[] = [];
		at.before.run = async (operation) => done.push(operation);
		at.after.name = "read Linked";
		at.after.run = () => at.reset("ana@x.dev");
		expect(
			await nameOf(
				at.access.run("link", brought, { context: { userId: ana } }),
			),
		).toBe(INVALID);
		expect(done).not.toContain("insert");
	});

	test("a link that could not be undone is told in the log, by its id (#340)", async () => {
		const at = build();
		const ana = await at.join("ana@x.dev");
		const brought = await at.linkFrom(ana, "eva");
		at.before.run = async (operation) => {
			if (operation === "remove") throw new Error("eva@down");
			if (operation !== "insert") return;
			const { run } = at.before;
			at.before.run = undefined;
			await at.reset("ana@x.dev");
			at.before.run = run;
		};
		expect(
			await nameOf(
				at.access.run("link", brought, { context: { userId: ana } }),
			),
		).toBe(INVALID);
		at.before.run = undefined;
		const [row] = await at.app.repositories.Identities.findMany({});
		const said = at.logs.map((line) => JSON.stringify(line));
		expect(said.join()).toContain("identity-not-taken-back");
		expect(said.join()).toContain(String(row?.id));
		expect(said.join()).not.toContain("eva");
	});

	test("a sign-in while changePassword removes them does not outlive it (#340)", async () => {
		const at = build();
		const id = await at.join("ana@x.dev");
		await at.link(id, "eva");
		const given: (string | undefined)[] = [];
		at.before.run = async (operation) => {
			if (operation !== "list") return;
			await at.enter("eva").then(
				({ refreshToken }) => given.push(refreshToken),
				() => {},
			);
		};
		await at.access.run(
			"changeAll",
			{ id, currentPassword: OLD, password: NEW },
			{ context: { userId: id } },
		);
		at.before.run = undefined;
		expect(given.length).toBeGreaterThan(0);
		for (const refreshToken of given) {
			expect(
				await nameOf(
					at.access.run("refresh", { refreshToken: refreshToken as string }),
				),
			).toBe(INVALID);
		}
	});

	test("a sign-in in progress when the password is reset gives no token (#340)", async () => {
		const at = build();
		const ana = await at.join("ana@x.dev");
		await at.link(ana, "eva");
		const brought = await at.visit("eva");
		// The identity was read, and the account is read once it was reset.
		at.after.name = "read Linked";
		at.after.run = () => at.reset("ana@x.dev");
		expect(await nameOf(at.access.run("back", brought))).toBe(INVALID);
	});

	test("changing the password keeps them, and removes them when told (#340)", async () => {
		const at = build();
		const id = await at.join("ana@x.dev");
		await at.link(id, "ana");
		const context = { userId: id };
		await at.access.run(
			"change",
			{ id, currentPassword: OLD, password: NEW },
			{ context },
		);
		expect((await at.enter("ana")).item.id).toBe(id);
		await at.access.run(
			"changeAll",
			{ id, currentPassword: NEW, password: OLD },
			{ context },
		);
		expect(await nameOf(at.enter("ana"))).toBe(INVALID);
	});

	const makers = ({ Users, Identities, Links }: ReturnType<typeof parts>) => ({
		link: () =>
			ctx.oauthLink(Users, { provider, token, owner, identities: Identities }),
		callback: () =>
			ctx.oauthCallback(Users, { provider, token, identities: Identities }),
		reset: () =>
			ctx.passwordResetFinish(Users, { links: Links, token, job: "send" }),
		whole: () =>
			ctx.passwordResetFinish(Users, {
				links: Links,
				token,
				job: "send",
				identities: Identities,
			}),
	});
	for (const door of ["link", "callback"] as const) {
		test(`a reset without identities is refused beside the ${door}, whichever comes first (#340)`, () => {
			const one = makers(parts());
			one[door]();
			expect(one.reset).toThrow("identities");
			expect(one.whole).not.toThrow();
			const two = makers(parts());
			two.reset();
			expect(two[door]).toThrow("identities");
		});
	}

	test("a reset of the identities of another repository is refused too (#340)", () => {
		const own = parts();
		const one = makers(own);
		one.link();
		expect(() =>
			ctx.passwordResetFinish(own.Users, {
				links: own.Links,
				token,
				job: "send",
				identities: parts().Identities,
			}),
		).toThrow("identities");
	});

	test("changePassword with the identities of another entity is refused, whichever comes first (#340)", () => {
		const change = (own: ReturnType<typeof parts>, given?: object) => () =>
			ctx.changePassword(own.Users, { token, owner, ...given });
		const one = parts();
		makers(one).link();
		expect(change(one, { identities: parts().Identities })).toThrow(
			"identities",
		);
		expect(change(one, { identities: one.Identities })).not.toThrow();
		expect(change(one)).not.toThrow();
		const two = parts();
		change(two, { identities: parts().Identities })();
		expect(makers(two).link).toThrow("identities");
	});
});
