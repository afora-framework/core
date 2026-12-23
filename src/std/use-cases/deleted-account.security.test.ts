import { afterEach, describe, expect, test } from "bun:test";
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
import { configure, currentHasher, resetRuntime } from "../runtime";

const named = { env: "AFORA_DELETED_ACCOUNT_TEST_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";
const token = { secret: named, refresh: { expiresIn: 3600 } } as const;
const password = "Victim@123";
const email = "ana@x.dev";

/** The name and message of what a call answers, `undefined` when it succeeds. */
const answerOf = (promise: Promise<unknown>) =>
	promise.then(
		() => undefined,
		({ name, message }: Error) => ({ name, message }),
	);

describe("SEC-107: a deleted account does not sign in", () => {
	afterEach(() => resetRuntime());

	class User extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.optional.string })),
		{ name: "User", plugins: (ctx) => [ctx.authenticatable] },
	) {}

	/** `Users` says nothing of the deletion; `Admin`, over the same rows, keeps them. */
	async function accounts() {
		const provider = inMemoryProvider();
		const Admin = repositoryOf({
			entity: User,
			provider,
			actions: ["create", "delete"],
			deletion: "soft",
		});
		const Users = repositoryOf({
			entity: User,
			provider,
			actions: ["findByEmail", "findById"],
		});
		const Access = commandOf({
			name: "Access",
			useCases: (ctx) => ({
				login: ctx.login(Users, { token }),
				refresh: ctx.refresh(Users, { token }),
			}),
		});
		const { id } = await Admin.create(
			new User({ email, password: await currentHasher().hash(password) }),
		);
		return { Admin, Access, id };
	}

	test("SEC-107: login answers as for an unknown email, at the same cost", async () => {
		const { Admin, Access, id } = await accounts();
		expect(await answerOf(Access.run("login", { email, password }))).toBe(
			undefined,
		);
		await Admin.delete(id);
		const real = currentHasher();
		let verified = 0;
		configure({
			hasher: {
				hash: (plain) => real.hash(plain),
				verify: (plain, hash) => {
					verified++;
					return real.verify(plain, hash);
				},
			},
		});
		const unknown = await answerOf(
			Access.run("login", { email: "nobody@x.dev", password }),
		);
		expect([unknown?.name, verified]).toEqual(["UseCaseInvalidCredentials", 1]);
		const deleted = await answerOf(Access.run("login", { email, password }));
		expect([deleted, verified]).toEqual([unknown, 2]);
	});

	test("SEC-107: refresh refuses the tokens it had", async () => {
		const { Admin, Access, id } = await accounts();
		const { refreshToken } = await Access.run("login", { email, password });
		expect(await answerOf(Access.run("refresh", { refreshToken }))).toBe(
			undefined,
		);
		await Admin.delete(id);
		expect(
			(await answerOf(Access.run("refresh", { refreshToken })))?.name,
		).toBe("UseCaseInvalidCredentials");
	});

	test("SEC-107: a refresh token used again still ends its session", async () => {
		class Device extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Device", plugins: (ctx) => [ctx.session] },
		) {}
		const provider = inMemoryProvider();
		const Admin = repositoryOf({
			entity: User,
			provider,
			actions: ["create", "delete"],
			deletion: "soft",
		});
		const Users = repositoryOf({
			entity: User,
			provider,
			actions: ["findByEmail", "findById"],
		});
		const Devices = repositoryOf({
			entity: Device,
			provider,
			actions: ["create", "findById", "findMany", "increment", "delete"],
		});
		const Access = commandOf({
			name: "Access",
			useCases: (ctx) => ({
				login: ctx.login(Users, { token, sessions: Devices }),
				refresh: ctx.refresh(Users, { token, sessions: Devices }),
			}),
		});
		const { id } = await Admin.create(
			new User({ email, password: await currentHasher().hash(password) }),
		);
		const first = await Access.run("login", { email, password });
		const second = await Access.run("refresh", {
			refreshToken: first.refreshToken,
		});
		await Admin.delete(id);
		const refused = async (refreshToken: string) =>
			(await answerOf(Access.run("refresh", { refreshToken })))?.name;
		expect(await refused(second.refreshToken)).toBe(
			"UseCaseInvalidCredentials",
		);
		expect(await Devices.findMany()).toHaveLength(1);
		expect(await refused(first.refreshToken)).toBe("UseCaseInvalidCredentials");
		expect(await Devices.findMany()).toHaveLength(0);
	});

	class Reader extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.email })),
		{ name: "Reader", unique: ["email"] },
	) {}
	class Link extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Link", versioned: true, plugins: (ctx) => [ctx.emailLink] },
	) {}

	function links(signUp: boolean) {
		const provider = inMemoryProvider();
		const outbox: string[] = [];
		let created = 0;
		const Mail = serviceOf<{
			send(message: { readonly text: string }): Promise<unknown>;
		}>("mail");
		const Admin = repositoryOf({
			entity: Reader,
			provider,
			actions: ["create", "delete"],
			deletion: "soft",
		});
		const Readers = repositoryOf({
			entity: Reader,
			provider: {
				...provider,
				insert: (...args) => {
					created++;
					return provider.insert(...args);
				},
			},
			actions: ["findByEmail", "create"],
		});
		const Links = repositoryOf({
			entity: Link,
			provider,
			actions: ["findByEmail", "findByDigest", "create", "update"],
		});
		const Deliveries = deliveriesOf();
		const Send = StdUseCases.context.emailLinkSend(Readers, {
			name: "SendLink",
			links: Links,
			mail: Mail,
			url: "https://app.example/enter",
			signUp,
		});
		const Access = commandOf({
			name: "Access",
			useCases: (ctx) => ({
				start: ctx.emailLinkStart(Readers, { job: "sendLink" }),
				finish: ctx.emailLinkFinish(Readers, {
					links: Links,
					token,
					...(signUp ? { create: true as const } : {}),
				}),
			}),
		});
		const App = applicationOf({
			name: "deleted",
			provider,
			entities: { Reader, Link, Delivery },
			repositories: { Readers, Links, Deliveries },
			useCases: { SendLink: Send },
			commands: { Access },
			services: {
				mail: () => ({
					send: async ({ text }: { readonly text: string }) => {
						outbox.push(text);
					},
				}),
			},
			delivery: { repository: Deliveries },
			jobs: { sendLink: { run: Send } },
		});
		const ask = async () => {
			const { browser } = await App.commands.Access.run("start", { email });
			const before = outbox.length;
			await App.deliveries.drain();
			const sent = outbox.slice(before).at(-1);
			return { browser, token: sent?.match(/#token=([\w-]+)/)?.[1] };
		};
		const finish = (link: Awaited<ReturnType<typeof ask>>) =>
			answerOf(
				App.commands.Access.run("finish", {
					browser: link.browser,
					token: link.token as string,
				}),
			);
		return { Admin, ask, finish, created: () => created };
	}

	test("SEC-107: no link is sent to one, as to an unknown email", async () => {
		const { Admin, ask } = links(false);
		const { id } = await Admin.create(new Reader({ email }));
		expect((await ask()).token).toBeString();
		await Admin.delete(id);
		expect((await ask()).token).toBeUndefined();
	});

	test("SEC-107: a link sent before the deletion opens nothing", async () => {
		const { Admin, ask, finish } = links(false);
		const { id } = await Admin.create(new Reader({ email }));
		expect(await finish(await ask())).toBeUndefined();
		const link = await ask();
		await Admin.delete(id);
		expect((await finish(link))?.name).toBe("UseCaseInvalidCredentials");
	});

	test("SEC-107: with create, no second account is made for its email", async () => {
		const { Admin, ask, finish, created } = links(true);
		const { id } = await Admin.create(new Reader({ email }));
		await Admin.delete(id);
		expect((await finish(await ask()))?.name).toBe("UseCaseInvalidCredentials");
		expect(created()).toBe(0);
	});
});
