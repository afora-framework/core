import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { compileRoutes, type HttpRequest } from "../../adapters";
import { Delivery, deliveriesOf, memoryCounter } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	memoryTracer,
	outputOf,
	repositoryOf,
	StdUseCases,
	serviceOf,
	UseCaseUnavailable,
} from "../../index";
import { manualClock } from "../../testing/index";

// #666: a forgotten password. Whoever holds the token takes the account, so
// each way to get one, to use one twice or to stay in has its own test.

// Each account costs the hash of a password.
setDefaultTimeout(30_000);
process.env.AFORA_RESET_TEST_SECRET =
	"a-secret-of-at-least-thirty-two-characters";
const token = {
	secret: { env: "AFORA_RESET_TEST_SECRET" },
	expiresIn: 60,
	refresh: { expiresIn: 86_400 },
	versionFrom: "sessionVersion",
} as const;
const ctx = StdUseCases.context;
const OLD = "S3nha!antiga";
const NEW = "S3nha!nova";
const attempts = {
	max: 5,
	window: { minutes: 15 },
	by: ["email", "context.address"],
} as const;

interface Message {
	readonly to: string;
	readonly from?: string;
	readonly subject: string;
	readonly text: string;
}
const Mail = serviceOf<{ send(message: Message): Promise<unknown> }>("mail");

class Link extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Link", versioned: true, plugins: (ctx) => [ctx.accountLink] },
) {}
class Device extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Device", plugins: (ctx) => [ctx.session] },
) {}

/** A class of its own for each test: the checks at declaration are by entity. */
function userOf(versioned = true) {
	class User extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string, sessionVersion: ctx.integer })),
		{
			name: "User",
			versioned: versioned as true,
			sensitive: ["sessionVersion"],
			change: ["sessionVersion", "name"],
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {
		/** What an application does to change an address by itself. */
		moveTo(email: string): this {
			return this.set("email", email);
		}
	}
	return User;
}
const userActions = [
	"patch",
	"findById",
	"findByEmail",
	"create",
	"increment",
	"update",
	"delete",
] as const;
const linkActions = [
	"findBySlot",
	"findByDigest",
	"create",
	"update",
	"findMany",
] as const;

function build(
	given: {
		readonly rotate?: boolean;
		readonly sessions?: boolean;
		readonly transaction?: boolean;
		readonly soft?: boolean;
		/** The repository has `update` and no `patch`. */
		readonly update?: boolean;
		readonly fail?: () => Error | undefined;
		readonly max?: number;
		readonly url?: string | { readonly env: string };
	} = {},
) {
	const clock = manualClock("2027-01-01T09:00:00Z");
	const User = userOf();
	const outbox: Message[] = [];
	const logs: unknown[] = [];
	const reads: string[] = [];
	const tracer = memoryTracer();
	const base = inMemoryProvider();
	const between: { write?: (() => Promise<unknown>) | undefined } = {};
	/** Runs `between.write` right before the next write of an account. */
	const interrupted = async () => {
		const { write } = between;
		between.write = undefined;
		await write?.();
	};
	const accounts = {
		...base,
		findOne: async (...args: Parameters<typeof base.findOne>) => {
			reads.push(args[0].name);
			return base.findOne(...args);
		},
		patch: async (...args: Parameters<NonNullable<typeof base.patch>>) => {
			await interrupted();
			return base.patch?.(...args);
		},
		update: async (...args: Parameters<typeof base.update>) => {
			await interrupted();
			return base.update(...args);
		},
	} as typeof base;
	const Users = repositoryOf({
		entity: User,
		...(given.transaction ? {} : { provider: accounts }),
		...(given.soft ? { deletion: "soft" as const } : {}),
		actions: (given.update
			? userActions.slice(1)
			: userActions) as unknown as typeof userActions,
	});
	const Links = repositoryOf({ entity: Link, actions: linkActions });
	const Devices = repositoryOf({
		entity: Device,
		actions: ["create", "findById", "increment", "delete", "count"],
	});
	const Deliveries = deliveriesOf();
	const Send = ctx.passwordResetSend(Users, {
		name: "SendReset",
		links: Links,
		mail: Mail,
		url: given.url ?? "https://app.example/reset",
	});
	const sessions = given.sessions ? { sessions: Devices } : {};
	const tokens = given.rotate ? { ...token, rotate: true } : token;
	const Access = commandOf({
		name: "Access",
		transaction: given.transaction ?? false,
		useCases: (ctx) => ({
			register: ctx.register(Users, { values: { sessionVersion: 0 } }),
			login: ctx.login(Users, { token: tokens, ...sessions }),
			refresh: ctx.refresh(Users, { token: tokens, ...sessions }),
			rename: ctx.update(Users),
			changePassword: ctx.changePassword(Users, {
				token: { versionFrom: "sessionVersion" },
			}),
			start: ctx.passwordResetStart(Users, {
				job: "sendReset",
				attempts: { ...attempts, max: given.max ?? 50 },
				route: { method: "post", path: "/reset" },
			}),
			finish: ctx.passwordResetFinish(Users, {
				links: Links,
				token: { versionFrom: "sessionVersion" },
				job: "sendReset",
				route: { method: "post", path: "/reset/finish" },
			}),
		}),
	});
	const App = applicationOf({
		name: "reset",
		provider: inMemoryProvider(),
		entities: { User, Link, Device, Delivery },
		repositories: { Users, Links, Devices, Deliveries },
		useCases: { SendReset: Send },
		commands: { Access },
		outputs: { Api: outputOf({ name: "Api", commands: [Access] }) },
		services: {
			mail: () => ({
				send: async (message: Message) => {
					outbox.push(message);
					const error = given.fail?.();
					if (error) throw error;
				},
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendReset: { run: Send } },
		runtime: { clock, counter: memoryCounter() },
		log: {
			level: "debug",
			providers: [{ write: (...entry: unknown[]) => void logs.push(entry) }],
		},
		trace: tracer,
	});
	const Api = App.outputs.Api;
	const table = compileRoutes(
		Api.operations,
		{
			docs: { path: "/openapi.json", info: { title: "x", version: "1" } },
			context: { headers: { address: "x-real-ip" } },
		},
		{ output: { name: "Api", statuses: Api.statuses } },
		{ source: "test" },
	);
	/** Over HTTP, with the headers given. */
	const http = async (
		path: string,
		body: unknown,
		headers: Readonly<Record<string, string>> = {},
	) => {
		const route = table.routes.find((entry) => entry.path === path);
		if (!route) throw new Error(path);
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) =>
				name === "content-type" ? "application/json" : headers[name],
			text: () => JSON.stringify(body),
		};
		const result = await route.handle(request);
		return { ...result, json: JSON.parse(result.body ?? "null") };
	};
	const { Access: access } = App.commands;
	const start = (email: string, address = "10.0.0.1") =>
		access.run("start", { email }, { context: { address } });
	const tokenOf = (message: Message | undefined) =>
		message?.text.match(/#token=([\w-]+)/)?.[1] as string;
	/** Asks for a link, runs the job, and gives the message and its token. */
	const ask = async (email: string) => {
		const sent = outbox.length;
		await start(email);
		await App.deliveries.drain();
		const message = outbox.slice(sent).at(-1);
		return { message, token: tokenOf(message) };
	};
	const finish = (token: string, password = NEW): Promise<string> =>
		access.run("finish", { token, password }).then(
			() => "done",
			(error: Error) => error.name,
		);
	const signUp = (email: string) =>
		access
			.run("register", { name: "Ana", email, password: OLD })
			.then(({ item }) => item);
	const login = (email: string, password: string) =>
		access.run("login", { email, password }).then(
			(answer) => answer as { token: string; refreshToken: string },
			(error: Error) => error.name,
		);
	const refresh = (refreshToken: string) =>
		access.run("refresh", { refreshToken }).then(
			() => "in",
			(error: Error) => error.name,
		);
	return {
		App,
		Api,
		table,
		http,
		ask,
		start,
		finish,
		signUp,
		login,
		refresh,
		clock,
		outbox,
		logs,
		reads,
		tracer,
		between,
	};
}

const REFUSED = "UseCaseInvalidCredentials";

describe("passwordReset: a new password", () => {
	for (const update of [false, true]) {
		test(`a link sets the password once and a notice is sent, with ${update ? "update" : "patch"} (#666)`, async () => {
			const built = build({ update });
			await built.signUp("ana@x.dev");
			const link = await built.ask(" Ana@X.dev ");
			expect(link.message).toMatchObject({
				to: "ana@x.dev",
				subject: "Reset your password",
			});
			expect(link.message?.text).toContain("https://app.example/reset#token=");
			expect(link.token).toMatch(/^[\w-]{43}$/);
			expect(await built.finish(link.token)).toBe("done");
			expect(await built.login("ana@x.dev", OLD)).toBe(REFUSED);
			expect(typeof (await built.login("ana@x.dev", NEW))).toBe("object");
			await built.App.deliveries.drain();
			const notice = built.outbox.at(-1);
			expect(notice).toMatchObject({
				to: "ana@x.dev",
				subject: "Your password was changed",
			});
			expect(notice?.text).not.toContain("#token");
			// Once: the second use is refused, and changes nothing.
			expect(await built.finish(link.token, "Outr4!senha")).toBe(REFUSED);
			expect(await built.login("ana@x.dev", "Outr4!senha")).toBe(REFUSED);
		});
	}

	test("it runs in a command with a transaction too (#666)", async () => {
		const built = build({ transaction: true });
		await built.signUp("ana@x.dev");
		const { token } = await built.ask("ana@x.dev");
		expect(await built.finish(token)).toBe("done");
		expect(await built.finish(token)).toBe(REFUSED);
	});

	test("a password that breaks the rules is refused, and leaves the link unused (#666)", async () => {
		const built = build();
		await built.signUp("ana@x.dev");
		const { token } = await built.ask("ana@x.dev");
		expect(await built.finish(token, "weak")).toBe("InvalidUseCaseInput");
		expect(await built.finish(token)).toBe("done");
	});
});

describe("passwordReset: what is refused", () => {
	test("used, replaced, altered, malformed, unknown and expired get the same answer (#666)", async () => {
		const built = build();
		for (const email of ["ana@x.dev", "bia@x.dev", "eva@x.dev"]) {
			await built.signUp(email);
		}
		const used = await built.ask("bia@x.dev");
		expect(await built.finish(used.token)).toBe("done");
		const old = await built.ask("ana@x.dev");
		built.clock.advance({ seconds: 1 });
		const link = await built.ask("ana@x.dev");
		const late = await built.ask("eva@x.dev");
		const last = link.token.at(-1) === "A" ? "E" : "A";
		const post = (token: unknown) =>
			built.http("/reset/finish", { token, password: NEW });
		const answers = [
			await post(used.token),
			await post(old.token),
			await post(`${link.token.slice(0, -1)}${last}`),
			await post("x"),
			await post("a".repeat(43)),
		];
		expect(await built.finish(link.token)).toBe("done");
		built.clock.advance({ minutes: 15 });
		answers.push(await post(late.token));
		expect(answers[0]?.status).toBe(401);
		for (const { status, json } of answers) {
			expect({ status, json }).toEqual({
				status: 401,
				json: answers[0]?.json,
			});
		}
		expect(await built.login("eva@x.dev", NEW)).toBe(REFUSED);
	});

	test("of several uses at once, one wins (#666)", async () => {
		const built = build();
		await built.signUp("ana@x.dev");
		const { token } = await built.ask("ana@x.dev");
		const passwords = [1, 2, 3, 4, 5].map((n) => `S3nha!nova${n}`);
		const answers = await Promise.all(
			passwords.map((password) => built.finish(token, password)),
		);
		expect(answers.filter((answer) => answer === "done")).toHaveLength(1);
		expect(answers.filter((answer) => answer === REFUSED)).toHaveLength(4);
		const opened = await Promise.all(
			passwords.map((password) => built.login("ana@x.dev", password)),
		);
		expect(opened.map((answer) => answer !== REFUSED)).toEqual(
			answers.map((answer) => answer === "done"),
		);
	});

	test("an address that changed since ends the link, also while it is used (#666)", async () => {
		for (const update of [false, true]) {
			const built = build({ update });
			const { Users } = built.App.repositories;
			const { id } = await built.signUp("ana@x.dev");
			const move = async (email: string) => {
				const user = await Users.findById(id);
				if (!user) throw new Error("gone");
				user.moveTo(email);
				await Users.update(user);
			};
			const first = await built.ask("ana@x.dev");
			await move("new@x.dev");
			expect(await built.finish(first.token)).toBe(REFUSED);
			// Between the read of the account and its write.
			const second = await built.ask("new@x.dev");
			built.between.write = () => move("other@x.dev");
			expect(await built.finish(second.token)).toBe(REFUSED);
			expect((await Users.findById(id))?.email).toBe("other@x.dev");
			expect(typeof (await built.login("other@x.dev", OLD))).toBe("object");
		}
	});

	test("an account deleted while the link is used is refused as any other (#691)", async () => {
		for (const update of [false, true]) {
			const built = build({ update });
			const { id } = await built.signUp("ana@x.dev");
			const { token } = await built.ask("ana@x.dev");
			built.between.write = () => built.App.repositories.Users.delete(id);
			expect(await built.finish(token)).toBe(REFUSED);
		}
	});

	test("a write in progress does not undo it (#666)", async () => {
		for (const update of [false, true]) {
			for (const write of ["rename", "changePassword"] as const) {
				const built = build({ update });
				const { id } = await built.signUp("ana@x.dev");
				const before = await built.login("ana@x.dev", OLD);
				if (typeof before === "string") throw new Error(before);
				const { token } = await built.ask("ana@x.dev");
				// The account was read, and its reset ends right before the write.
				let answer: string | undefined;
				built.between.write = async () => {
					answer = await built.finish(token);
				};
				const { Access } = built.App.commands;
				const late =
					write === "rename"
						? Access.run("rename", { id, name: "Eva" })
						: Access.run("changePassword", {
								id,
								currentPassword: OLD,
								password: "Outr4!senha",
							});
				expect(await late.catch((error: Error) => error.name)).toBe(
					"RepositoryConcurrencyConflict",
				);
				expect(answer).toBe("done");
				expect(typeof (await built.login("ana@x.dev", NEW))).toBe("object");
				expect(await built.login("ana@x.dev", OLD)).toBe(REFUSED);
				expect(await built.login("ana@x.dev", "Outr4!senha")).toBe(REFUSED);
				expect(await built.refresh(before.refreshToken)).toBe(REFUSED);
			}
		}
	});

	test("the address taken by another account does not open that one (#666)", async () => {
		const built = build();
		const { Users } = built.App.repositories;
		const { id } = await built.signUp("ana@x.dev");
		const { token } = await built.ask("ana@x.dev");
		await Users.delete(id);
		await built.signUp("ana@x.dev");
		expect(await built.finish(token)).toBe(REFUSED);
		expect(await built.login("ana@x.dev", NEW)).toBe(REFUSED);
	});

	test("the job is refused when anyone else calls it (#666)", async () => {
		const built = build();
		await built.signUp("ana@x.dev");
		const Send = built.App.useCases.SendReset;
		const called = new Send({
			email: "ana@x.dev",
			changedAt: "2027-01-01T09:00:00Z",
		}).execute();
		expect(await called.catch((error: Error) => error.name)).toBe(REFUSED);
		expect(built.outbox).toHaveLength(0);
	});
});

describe("passwordReset: who has an account", () => {
	test("known, unknown and deleted get the same answer and the same work, and only the known is written to (#666)", async () => {
		const built = build({ soft: true });
		await built.signUp("ana@x.dev");
		const gone = await built.signUp("gone@x.dev");
		await built.App.repositories.Users.delete(gone.id);
		const work: unknown[] = [];
		for (const email of ["ana@x.dev", "eva@x.dev", "gone@x.dev"]) {
			built.reads.length = 0;
			const from = built.tracer.spans.length;
			const answer = await built.start(email);
			work.push({
				answer,
				reads: [...built.reads],
				spans: built.tracer.spans
					.slice(from)
					.map(({ name, status }) => `${name} ${status}`),
			});
		}
		expect(work[0]).toMatchObject({ answer: { done: true }, reads: [] });
		expect(work[1]).toEqual(work[0]);
		expect(work[2]).toEqual(work[0]);
		// It has no repository to read, only what `before` is given.
		expect(
			Object.keys(built.App.commands.Access.useCases.start.dependencies),
		).toEqual([]);
		expect(built.outbox).toHaveLength(0);
		await built.App.deliveries.drain();
		expect(built.outbox.map(({ to }) => to)).toEqual(["ana@x.dev"]);
	});

	test("an account deleted after the link was sent is not opened by it (#666)", async () => {
		const built = build({ soft: true });
		const { id } = await built.signUp("ana@x.dev");
		const { token } = await built.ask("ana@x.dev");
		await built.App.repositories.Users.delete(id);
		expect(await built.finish(token)).toBe(REFUSED);
	});

	test("the requests are limited by address and by caller, the same for any address (#666)", async () => {
		// Calls at once come in any order: one of three is refused.
		const LIMITED = ["UseCaseLimitReached", "asked", "asked"];
		const built = build({ max: 2 });
		await built.signUp("ana@x.dev");
		const outcome = (email: string, address: string) =>
			built.start(email, address).then(
				() => "asked",
				(error: Error) => error.name,
			);
		for (const email of ["ana@x.dev", "eva@x.dev"]) {
			// From another address each time: the email is counted.
			const answers = [1, 2, 3].map((n) => outcome(email, `${email}${n}`));
			expect((await Promise.all(answers)).sort()).toEqual(LIMITED);
		}
		// For another email each time: the caller is counted.
		const same = [1, 2, 3].map((n) => outcome(`u${n}@x.dev`, "10.9.9.9"));
		expect((await Promise.all(same)).sort()).toEqual(LIMITED);
	});
});

describe("passwordReset: the sessions before it", () => {
	for (const [name, given] of Object.entries({
		"tokens alone": {},
		"tokens that rotate": { rotate: true },
		"stored sessions": { sessions: true },
	})) {
		test(`no refresh token issued before refreshes, with ${name} (#666)`, async () => {
			const built = build(given);
			await built.signUp("ana@x.dev");
			const signIn = async (password: string) => {
				const answer = await built.login("ana@x.dev", password);
				if (typeof answer === "string") throw new Error(answer);
				return answer.refreshToken;
			};
			const before = [await signIn(OLD), await signIn(OLD)];
			const { token } = await built.ask("ana@x.dev");
			expect(await built.finish(token)).toBe("done");
			for (const refreshToken of before) {
				expect(await built.refresh(refreshToken)).toBe(REFUSED);
			}
			expect(await built.refresh(await signIn(NEW))).toBe("in");
		});
	}

	test("a refresh that rotates while the password is written ends too (#666)", async () => {
		const built = build({ rotate: true });
		await built.signUp("ana@x.dev");
		const answer = await built.login("ana@x.dev", OLD);
		if (typeof answer === "string") throw new Error(answer);
		const { token } = await built.ask("ana@x.dev");
		let rotated = "";
		built.between.write = async () => {
			const next = await built.App.commands.Access.run("refresh", {
				refreshToken: answer.refreshToken,
			});
			rotated = next.refreshToken;
		};
		expect(await built.finish(token)).toBe("done");
		expect(rotated).not.toBe("");
		expect(await built.refresh(rotated)).toBe(REFUSED);
	});

	test("a login whose refresh tokens would outlive the reset is refused at declaration, whichever comes first (#666)", () => {
		const declare = (first: "login" | "finish") => () => {
			const Users = repositoryOf({
				entity: userOf(),
				actions: ["findByEmail", "patch"],
			});
			const Links = repositoryOf({ entity: Link, actions: linkActions });
			const { versionFrom, ...without } = token;
			const both = {
				login: () => ctx.login(Users, { token: without }),
				finish: () =>
					ctx.passwordResetFinish(Users, {
						links: Links,
						token: { versionFrom },
						job: "send",
					}),
			};
			both[first]();
			both[first === "login" ? "finish" : "login"]();
		};
		for (const first of ["login", "finish"] as const) {
			expect(declare(first)).toThrow("give both the same token.versionFrom");
		}
	});
});

describe("passwordReset: where the token is not", () => {
	test("not in the stored rows, the jobs, the logs, the spans, the answers nor describe (#666)", async () => {
		const built = build();
		const { App } = built;
		await built.signUp("ana@x.dev");
		const link = await built.ask("ana@x.dev");
		const answers = [
			await built.http("/reset/finish", { token: link.token, password: "x" }),
			await built.http("/reset/finish", { token: { a: link.token } }),
			await built.http("/reset/finish", { token: link.token, password: NEW }),
			await built.http("/reset/finish", { token: link.token, password: NEW }),
		];
		expect(answers.map(({ status }) => status)).toEqual([400, 400, 200, 401]);
		const links = await App.repositories.Links.findMany({});
		const deliveries = (
			await Promise.all(
				(["pending", "held", "done", "dead"] as const).map((status) =>
					App.repositories.Deliveries.findMany({
						where: { queue: "default", status },
					}),
				),
			)
		).flat();
		expect(links).toHaveLength(1);
		expect(links[0]?.digest).toMatch(/^[0-9a-f]{64}$/);
		expect(deliveries).toHaveLength(2);
		const raw = [...links, ...deliveries].map((row) =>
			Object.keys(row.toJSON()).map((key) =>
				JSON.stringify((row as unknown as Record<string, unknown>)[key]),
			),
		);
		const seen = [
			JSON.stringify(raw),
			Bun.inspect(built.logs, { depth: 12 }),
			Bun.inspect(built.tracer.spans, { depth: 20 }),
			JSON.stringify(answers),
			JSON.stringify(App.describe()),
		];
		for (const text of seen) {
			expect(text).not.toContain(link.token);
			expect(text).not.toContain(NEW);
		}
		// The digest is sensitive: no answer and no event shows it.
		expect(JSON.stringify(links[0])).not.toContain(links[0]?.digest as string);
	});

	test("a mail service that quotes the message in its error leaves no token behind, and the job tries again (#666)", async () => {
		let down = true;
		const built = build({
			fail: () =>
				down ? new Error(`refused: ${built.outbox.at(-1)?.text}`) : undefined,
		});
		await built.signUp("ana@x.dev");
		const lost = await built.ask("ana@x.dev");
		const [row] = await built.App.repositories.Deliveries.findMany({
			where: { queue: "default", status: "pending" },
		});
		expect(row?.lastError).toContain("AccountEmailNotSent");
		expect(row?.lastError).not.toContain(lost.token);
		expect(Bun.inspect(built.logs, { depth: 12 })).not.toContain(lost.token);
		down = false;
		built.clock.advance({ minutes: 1 });
		await built.App.deliveries.drain();
		const again = built.outbox.at(-1)?.text.match(/#token=([\w-]+)/)?.[1];
		expect(again).not.toBe(lost.token);
		expect(await built.finish(lost.token)).toBe(REFUSED);
		expect(await built.finish(again as string)).toBe("done");
	});
});

describe("passwordReset: the link", () => {
	test("no header of the request changes its origin (#666)", async () => {
		const built = build();
		await built.signUp("ana@x.dev");
		const answer = await built.http(
			"/reset",
			{ email: "ana@x.dev" },
			{
				"x-real-ip": "10.0.0.1",
				host: "evil.example",
				"x-forwarded-host": "evil.example",
				origin: "https://evil.example",
				referer: "https://evil.example/",
			},
		);
		expect(answer).toMatchObject({ status: 200, json: { done: true } });
		await built.App.deliveries.drain();
		expect(built.outbox).toHaveLength(1);
		expect(built.outbox[0]?.text).toContain("https://app.example/reset#token=");
		expect(built.outbox[0]?.text).not.toContain("evil.example");
	});

	test("a page that is not configuration is refused (#666)", () => {
		const Users = repositoryOf({ entity: userOf(), actions: ["findByEmail"] });
		const Links = repositoryOf({ entity: Link, actions: linkActions });
		for (const url of [
			"/reset",
			"http://a.example/reset",
			"https://a:b@a.example/",
			"https://a.example/#x",
			undefined,
		]) {
			expect(() =>
				ctx.passwordResetSend(Users, {
					links: Links,
					mail: Mail,
					url: url as string,
				}),
			).toThrow("never the host of a request");
		}
	});

	test("it is a post with its input in the body (#666)", () => {
		const { table } = build();
		const document = JSON.parse(table.docs?.handle().body as string);
		expect(Object.keys(document.paths["/reset"])).toEqual(["post"]);
		expect(Object.keys(document.paths["/reset/finish"])).toEqual(["post"]);
		const Users = repositoryOf({
			entity: userOf(),
			actions: ["findByEmail", "patch"],
		});
		const Links = repositoryOf({ entity: Link, actions: linkActions });
		for (const route of [
			{ method: "get" },
			{ method: "post", path: "/reset/{token}" },
			{ method: "post", query: ["token"] },
		]) {
			expect(() =>
				ctx.passwordResetFinish(Users, {
					links: Links,
					token,
					job: "send",
					route,
				} as never),
			).toThrow(UseCaseUnavailable);
		}
	});
});

test("passwordReset: what it needs is told at declaration (#666)", () => {
	const actions = ["findByEmail", "patch", "update"] as const;
	const Users = repositoryOf({ entity: userOf(), actions });
	const Links = repositoryOf({ entity: Link, actions: linkActions });
	const finish = { links: Links, token, job: "send" };
	const start = { job: "send", attempts };
	const cases: [string, () => unknown][] = [
		["option job", () => ctx.passwordResetStart(Users, { attempts } as never)],
		[
			"needs the option attempts",
			() => ctx.passwordResetStart(Users, { job: "send" } as never),
		],
		[
			"needs the option attempts",
			() =>
				ctx.passwordResetStart(Users, {
					job: "send",
					attempts: { ...attempts, by: "context.address" },
				}),
		],
		[
			"1 minute to 1 hour",
			() => ctx.passwordResetStart(Users, { ...start, expiresIn: { days: 1 } }),
		],
		[
			"idempotent",
			() => ctx.passwordResetStart(Users, { ...start, idempotent: true }),
		],
		[
			"token with versionFrom",
			() =>
				ctx.passwordResetFinish(Users, { links: Links, job: "send" } as never),
		],
		[
			"accountLink plugin",
			() =>
				ctx.passwordResetFinish(Users, {
					...finish,
					links: repositoryOf({ entity: Device, actions: ["findById"] }),
				}),
		],
		[
			'lacks the action "findByDigest"',
			() =>
				ctx.passwordResetFinish(Users, {
					...finish,
					links: repositoryOf({ entity: Link, actions: ["update"] }),
				}),
		],
		[
			'needs the action "patch"',
			() =>
				ctx.passwordResetFinish(
					repositoryOf({
						entity: userOf(),
						actions: ["findByEmail"],
					}),
					finish,
				),
		],
		[
			"versioned: true",
			() =>
				ctx.passwordResetFinish(
					repositoryOf({ entity: userOf(false), actions }),
					finish,
				),
		],
		[
			"cannot have {link}",
			() =>
				ctx.passwordResetSend(Users, {
					links: Links,
					mail: Mail,
					url: "https://a.example/",
					noticeText: "Open {link}",
				}),
		],
	];
	for (const [text, declare] of cases) expect(declare).toThrow(text);
});
