import { describe, expect, test } from "bun:test";
import { compileRoutes, type HttpRequest } from "../../adapters";
import { Delivery, deliveriesOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	InvalidRecordDeclaration,
	inMemoryProvider,
	memoryTracer,
	outputOf,
	repositoryOf,
	StdUseCases,
	serviceOf,
	UseCaseUnavailable,
} from "../../index";
import { manualClock } from "../../testing/index";

// #560: sign in with a link sent by email. This is the entry door of an
// application, so each way in that must stay shut has its own test.

const named = { env: "AFORA_EMAIL_LINK_TEST_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";
const token = {
	secret: named,
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
} as const;
const COOKIE = "__Host-email-link";
const ctx = StdUseCases.context;

interface Message {
	readonly to: string;
	readonly from?: string;
	readonly subject: string;
	readonly text: string;
}
const Mail = serviceOf<{ send(message: Message): Promise<unknown> }>("mail");

class Reader extends entityOf(
	blueprintOf((ctx) => ({
		email: ctx.email,
		plan: ctx.string,
		nickname: ctx.optional.string,
	})),
	{ name: "Reader", unique: ["email"] },
) {}

class Member extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		verifiedEmail: ctx.optional.email,
	})),
	{
		name: "Member",
		sensitive: ["verifiedEmail"],
		change: ["verifiedEmail"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}

class Link extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Link", versioned: true, plugins: (ctx) => [ctx.emailLink] },
) {}

class Device extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Device", plugins: (ctx) => [ctx.session] },
) {}

const TooMany = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TooManyLinks",
	message: "Try again later.",
});

const linkActions = [
	"findByEmail",
	"findByDigest",
	"create",
	"update",
	"findMany",
] as const;

function build(
	given: {
		readonly create?: boolean;
		readonly transaction?: boolean;
		readonly fail?: () => Error;
		readonly limit?: number;
		readonly url?: string | { readonly env: string };
		readonly links?: ReturnType<typeof inMemoryProvider>;
		readonly entity?: typeof Reader;
	} = {},
) {
	const { create = true, entity = Reader } = given;
	const clock = manualClock("2027-01-01T09:00:00Z");
	const outbox: Message[] = [];
	const logs: unknown[] = [];
	const tracer = memoryTracer();
	const Readers = repositoryOf({
		entity,
		actions: ["findById", "findByEmail", "create", "count"],
	});
	const Links = repositoryOf({
		entity: Link,
		actions: linkActions,
		...(given.links === undefined ? {} : { provider: given.links }),
	});
	const Devices = repositoryOf({
		entity: Device,
		actions: ["create", "findById", "increment", "delete", "count"],
	});
	const Deliveries = deliveriesOf();
	const asked = new Map<string, number>();
	const Send = ctx.emailLinkSend(Readers, {
		name: "SendLink",
		links: Links,
		mail: Mail,
		url: given.url ?? "https://app.example/enter",
		signUp: create,
	});
	const Access = commandOf({
		name: "Access",
		transaction: given.transaction ?? false,
		useCases: (ctx) => ({
			start: ctx.emailLinkStart(Readers, {
				job: "sendLink",
				route: { method: "post", path: "/link" },
				throws: [TooMany],
				before: ({ input }) => {
					const count = (asked.get(input.email) ?? 0) + 1;
					asked.set(input.email, count);
					if (count > (given.limit ?? 100)) {
						throw new TooMany({ source: "start" });
					}
				},
			}),
			finish: ctx.emailLinkFinish(Readers, {
				links: Links,
				token,
				sessions: Devices,
				...(create ? { create: { values: { plan: "free" } } } : {}),
				route: { method: "post", path: "/enter" },
			}),
			refresh: ctx.refresh(Readers, {
				token,
				sessions: Devices,
				route: { method: "post", path: "/refresh" },
			}),
		}),
	});
	const write = (...entry: unknown[]) => {
		logs.push(entry);
	};
	const App = applicationOf({
		name: "link",
		provider: inMemoryProvider(),
		entities: { Reader: entity, Link, Device, Delivery },
		repositories: { Readers, Links, Devices, Deliveries },
		useCases: { SendLink: Send },
		commands: { Access },
		outputs: { Api: outputOf({ name: "Api", commands: [Access] }) },
		services: {
			mail: () => ({
				send: async (message: Message) => {
					if (given.fail) {
						outbox.push(message);
						throw given.fail();
					}
					outbox.push(message);
				},
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendLink: { run: Send } },
		runtime: { clock },
		log: { level: "debug", providers: [{ write }] },
		trace: tracer,
	});
	const Api = App.outputs.Api;
	const table = compileRoutes(
		Api.operations,
		{ docs: { path: "/openapi.json", info: { title: "x", version: "1" } } },
		{ output: { name: "Api", statuses: Api.statuses } },
		{ source: "test" },
	);
	const call = async (path: string, body: unknown, cookie?: string) => {
		const route = table.routes.find((entry) => entry.path === path);
		if (!route) throw new Error(path);
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) =>
				name === "content-type"
					? "application/json"
					: name === "cookie"
						? cookie
						: undefined,
			text: () => JSON.stringify(body),
		};
		const result = await route.handle(request);
		return { ...result, json: JSON.parse(result.body ?? "null") };
	};
	/** Asks for a link, runs the job, and gives the cookie and the token of the message. */
	const ask = async (email: string) => {
		const started = await call("/link", { email });
		const cookie = started.cookies[0]?.split(";")[0] as string;
		const sent = outbox.length;
		await App.deliveries.drain();
		const message = outbox.slice(sent).at(-1);
		return {
			started,
			cookie,
			message,
			token: message?.text.match(/#token=([\w-]+)/)?.[1] as string,
		};
	};
	/** Every stored delivery, whatever its status. */
	const deliveries = async () =>
		(
			await Promise.all(
				(["pending", "held", "done", "dead"] as const).map((status) =>
					App.repositories.Deliveries.findMany({
						where: { queue: "default", status },
					}),
				),
			)
		).flat();
	return {
		App,
		Api,
		table,
		call,
		ask,
		clock,
		outbox,
		logs,
		deliveries,
		tracer,
	};
}

/** A provider whose next `update` waits for `first`, as when another process writes in between. */
function interrupted() {
	const base = inMemoryProvider();
	const between: { first?: (() => Promise<unknown>) | undefined } = {};
	const provider = {
		...base,
		update: async (...args: Parameters<typeof base.update>) => {
			const { first } = between;
			between.first = undefined;
			await first?.();
			return base.update(...args);
		},
	} as typeof base;
	return { provider, between };
}

const refused = (result: { status: number; json: unknown }) => ({
	status: result.status,
	json: result.json,
});

describe("emailLink: signing in", () => {
	test("a link signs in once, with a session refresh takes (#560)", async () => {
		const { ask, call, App } = build();
		const link = await ask(" Ana@X.dev ");
		expect(link.message?.to).toBe("ana@x.dev");
		expect(link.message?.text).toContain("https://app.example/enter#token=");
		expect(link.token).toMatch(/^[\w-]{43}$/);
		const entered = await call("/enter", { token: link.token }, link.cookie);
		expect(entered.status).toBe(200);
		expect(entered.json.item).toMatchObject({
			email: "ana@x.dev",
			plan: "free",
		});
		const refreshed = await call("/refresh", {
			refreshToken: entered.json.refreshToken,
		});
		expect(refreshed.status).toBe(200);
		const again = await ask("ana@x.dev");
		const second = await call("/enter", { token: again.token }, again.cookie);
		expect(second.json.item.id).toBe(entered.json.item.id);
		expect(await App.repositories.Readers.count()).toBe(1);
	});

	test("create fills a key the entity derives, and a value it refuses is a 400 (#416)", async () => {
		const enter = async (derive: (email: string) => string) => {
			class Named extends entityOf(
				blueprintOf((ctx) => ({
					email: ctx.email,
					plan: ctx.text,
					handle: ctx.slug,
				})),
				{
					name: "Reader",
					unique: ["email"],
					derive: { handle: (value) => derive(value.email) },
				},
			) {}
			const { ask, call } = build({ entity: Named as never });
			const { token, cookie } = await ask("ana@x.dev");
			return call("/enter", { token }, cookie);
		};
		const entered = await enter((email) => email.split("@")[0] as string);
		expect([entered.status, entered.json.item.handle]).toEqual([200, "ana"]);
		const refusedValue = await enter(() => "!!!");
		expect(refusedValue.status).toBe(400);
		expect(refusedValue.json.issues).toMatchObject([{ path: ["handle"] }]);
	});

	test("the cookie is HttpOnly, Secure, SameSite=Strict, of this host and short lived (#560)", async () => {
		const { ask } = build();
		const { started } = await ask("ana@x.dev");
		expect(started.cookies).toHaveLength(1);
		expect(started.cookies[0]).toMatch(
			/^__Host-email-link=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=900$/,
		);
		expect(started.json).toEqual({});
	});

	test("known and unknown emails get the same answer, before any account is read or email sent (#560)", async () => {
		const { call, App, outbox } = build({ create: false });
		await App.repositories.Readers.create(
			new Reader({ email: "ana@x.dev", plan: "free" }),
		);
		const known = await call("/link", { email: "ana@x.dev" });
		const unknown = await call("/link", { email: "eva@x.dev" });
		const shape = (result: typeof known) => ({
			status: result.status,
			headers: result.headers,
			body: result.body,
			cookies: result.cookies.map((cookie) =>
				cookie.replace(/=[\w-]{43};/, "=;"),
			),
		});
		expect(shape(unknown)).toEqual(shape(known));
		expect(outbox).toHaveLength(0);
		// It has no repository to read: only what `before` is given.
		expect(
			Object.keys(App.commands.Access.useCases.start.dependencies),
		).toEqual([]);
		await App.deliveries.drain();
		expect(outbox.map(({ to }) => to)).toEqual(["ana@x.dev"]);
	});

	test("before limits the attempts, the same for any email (#560)", async () => {
		const { call } = build({ limit: 1 });
		expect((await call("/link", { email: "ana@x.dev" })).status).toBe(200);
		const limited = await call("/link", { email: " ANA@x.dev" });
		expect(limited.status).not.toBe(200);
		expect(limited.cookies).toEqual([]);
	});
});

describe("emailLink: what does not sign in", () => {
	test("expired, used, replaced, altered and without its cookie answer the same 401 (#560)", async () => {
		const { ask, call, clock } = build();
		const used = await ask("used@x.dev");
		expect(
			(await call("/enter", { token: used.token }, used.cookie)).status,
		).toBe(200);
		const old = await ask("ana@x.dev");
		clock.advance({ seconds: 1 });
		const link = await ask("ana@x.dev");
		const other = await ask("eva@x.dev");
		const last = link.token.at(-1) === "A" ? "E" : "A";
		const expired = await ask("late@x.dev");
		const answers = {
			used: await call("/enter", { token: used.token }, used.cookie),
			replaced: await call("/enter", { token: old.token }, old.cookie),
			altered: await call(
				"/enter",
				{ token: `${link.token.slice(0, -1)}${last}` },
				link.cookie,
			),
			malformed: await call("/enter", { token: "x" }, link.cookie),
			cookieless: await call("/enter", { token: link.token }),
			otherBrowser: await call("/enter", { token: link.token }, other.cookie),
			inBody: await call("/enter", {
				token: link.token,
				browser: link.cookie.split("=")[1],
			}),
			unknown: await call("/enter", { token: "a".repeat(43) }, link.cookie),
		};
		// None of them used it.
		expect(
			(await call("/enter", { token: link.token }, link.cookie)).status,
		).toBe(200);
		clock.advance({ minutes: 15 });
		const all = Object.values({
			...answers,
			expired: await call("/enter", { token: expired.token }, expired.cookie),
		}).map(refused);
		expect(all[0]?.status).toBe(401);
		for (const answer of all) expect(answer).toEqual(all[0] as never);
	});

	test("two concurrent uses give one session (#560)", async () => {
		const { ask, call, App } = build();
		const link = await ask("ana@x.dev");
		const results = await Promise.all(
			Array.from({ length: 5 }, () =>
				call("/enter", { token: link.token }, link.cookie),
			),
		);
		expect(results.map(({ status }) => status).sort()).toEqual([
			200, 401, 401, 401, 401,
		]);
		expect(await App.repositories.Devices.count()).toBe(1);
	});

	test("a get is refused at declaration, and so is the token in the URL (#560)", () => {
		const Readers = repositoryOf({ entity: Reader, actions: ["findByEmail"] });
		const Links = repositoryOf({ entity: Link, actions: linkActions });
		for (const route of [
			{ method: "get" },
			{ method: "post", path: "/enter/{token}" },
			{ method: "post", query: ["token"] },
			{ method: "post", cookie: { browser: "mine" } },
		] as const) {
			expect(() =>
				ctx.emailLinkFinish(Readers, { links: Links, token, route } as never),
			).toThrow(UseCaseUnavailable);
		}
		for (const route of [
			{ method: "get" },
			{ method: "post", setCookie: { browser: { name: "b" } } },
		] as const) {
			expect(() =>
				ctx.emailLinkStart(Readers, { job: "send", route } as never),
			).toThrow(UseCaseUnavailable);
		}
		// Without a route it is a post with the cookie all the same.
		expect(ctx.emailLinkFinish(Readers, { links: Links, token }).route).toEqual(
			{ method: "post", cookie: { browser: COOKIE } },
		);
	});

	test("the job is refused when it is called by anyone else (#560)", async () => {
		const { App, outbox } = build();
		const Send = App.useCases.SendLink;
		const call = new Send({
			email: "ana@x.dev",
			browser: "x",
			requestedAt: "2027-01-01T09:00:00Z",
			expiresAt: "2027-01-01T09:10:00Z",
		}).execute();
		expect(await call.catch((error: Error) => error.name)).toBe(
			"UseCaseInvalidCredentials",
		);
		expect(outbox).toHaveLength(0);
	});
});

describe("emailLink: where the token is not", () => {
	test("not in the stored rows, the payload of the job, the logs nor describe (#560)", async () => {
		const { ask, call, App, logs, deliveries } = build();
		const link = await ask("ana@x.dev");
		const browser = link.cookie.split("=")[1] as string;
		await call("/enter", { token: link.token }, "x=1");
		await call("/enter", { token: link.token, extra: 1 }, link.cookie);
		await call("/enter", { token: { nested: link.token } }, link.cookie);
		await call("/enter", { token: link.token }, link.cookie);
		const links = await App.repositories.Links.findMany({});
		const stored = await deliveries();
		expect(links).toHaveLength(1);
		expect(stored).toHaveLength(1);
		const raw = [...links, ...stored].map((row) =>
			Object.keys(row.toJSON()).map((key) =>
				JSON.stringify((row as unknown as Record<string, unknown>)[key]),
			),
		);
		for (const secret of [link.token, browser]) {
			expect(JSON.stringify(raw)).not.toContain(secret);
			expect(Bun.inspect(logs, { depth: 12 })).not.toContain(secret);
		}
	});

	test("no span of the three use cases holds the token, the cookie nor the email (#560)", async () => {
		const built = build();
		const link = await built.ask("ana@x.dev");
		const cookie = link.cookie.split("=")[1] as string;
		const enter = () =>
			built.call("/enter", { token: link.token }, link.cookie);
		expect((await enter()).status).toBe(200);
		expect((await enter()).status).toBe(401);
		// A mail service that quotes the message in what it throws.
		const failing = build({
			fail: () => new Error(failing.outbox.at(-1)?.text),
		});
		const lost = await failing.ask("ana@x.dev");

		const spans = [...built.tracer.spans, ...failing.tracer.spans];
		const names = spans.map(({ name }) => name).join("\n");
		for (const name of [
			"step asked (run)",
			"step sendLink (run)",
			"service mail.send",
			"step email (run)",
			"repository Link.findByDigest",
		]) {
			expect(names).toContain(name);
		}
		expect(spans.some(({ status }) => status === "error")).toBe(true);
		const text = Bun.inspect(spans, { depth: 20 });
		for (const secret of [
			link.token,
			cookie,
			lost.token,
			lost.cookie.split("=")[1] as string,
			"ana@x.dev",
		]) {
			expect(secret.length).toBeGreaterThan(8);
			expect(text).not.toContain(secret);
		}
	});

	test("a mail service that quotes the message in its error leaves no token behind (#560)", async () => {
		let sent = "";
		const built = build({
			fail: () => new Error(`refused: ${built.outbox.at(-1)?.text}`),
		});
		const link = await built.ask("ana@x.dev");
		sent = link.token;
		expect(sent).toMatch(/^[\w-]{43}$/);
		const [row] = await built.deliveries();
		expect(row?.lastError).toContain("EmailLinkNotSent");
		expect(row?.lastError).not.toContain(sent);
		expect(Bun.inspect(built.logs, { depth: 12 })).not.toContain(sent);
	});

	test("sinks that send no cookie mask it, and the errors do not quote it (#560)", async () => {
		const { App } = build();
		const answer = await App.commands.Access.run("start", {
			email: "ana@x.dev",
		});
		const error = await App.commands.Access.run("finish", {
			token: 5 as never,
			browser: answer.browser,
		}).catch((error: Error) => error);
		expect(Bun.inspect(error, { depth: 12 })).not.toContain(answer.browser);
	});
});

describe("emailLink: the job", () => {
	test("one that fails tries again with a new token, and stops when the link expired (#560)", async () => {
		const built = build({ fail: () => new Error("down") });
		const first = await built.ask("ana@x.dev");
		built.clock.advance({ seconds: 30 });
		await built.App.deliveries.drain();
		const tokens = built.outbox.map(
			({ text }) => text.match(/#token=(.+)/)?.[1],
		);
		expect(new Set(tokens).size).toBe(2);
		expect(
			(await built.call("/enter", { token: first.token }, first.cookie)).status,
		).toBe(401);
		built.clock.advance({ minutes: 20 });
		expect(await built.App.deliveries.drain()).toMatchObject({
			done: 1,
			failed: 0,
		});
		expect(built.outbox).toHaveLength(2);
	});

	test("an older request that runs late does not take the place of a newer link (#560)", async () => {
		const built = build();
		await built.call("/link", { email: "ana@x.dev" });
		await built.App.deliveries.drain();
		const [row] = await built.deliveries();
		const payload = JSON.parse(JSON.stringify(row?.payload));
		built.clock.advance({ seconds: 5 });
		const newer = await built.ask("ana@x.dev");
		const sent = built.outbox.length;
		// The older one again, as after a lease that ended.
		await built.App.jobs.sendLink.enqueue((payload.input ?? payload) as never);
		await built.App.deliveries.drain();
		expect(built.outbox).toHaveLength(sent);
		expect(
			(await built.call("/enter", { token: newer.token }, newer.cookie)).status,
		).toBe(200);
	});

	test("an older request does not take the place of a newer link stored while it ran (#560)", async () => {
		const { provider, between } = interrupted();
		const { ask, call, clock, App, outbox } = build({ links: provider });
		await ask("ana@x.dev");
		clock.advance({ seconds: 1 });
		await call("/link", { email: "ana@x.dev" });
		between.first = async () => {
			// What the job of a newer request stores, from another process.
			const { Links } = App.repositories;
			const [link] = await Links.findMany({});
			if (!link) throw new Error("no link");
			link.change.digest("newer");
			link.change.requestedAt("2027-01-01T09:00:30.000Z");
			await Links.update(link);
		};
		const sent = outbox.length;
		expect(await App.deliveries.drain()).toMatchObject({ failed: 0 });
		const [link] = await App.repositories.Links.findMany({});
		expect(link?.digest).toBe("newer");
		expect(outbox).toHaveLength(sent);
	});

	test("the page may be a variable, read when the link is made and checked (#560)", async () => {
		const variable = "AFORA_EMAIL_LINK_TEST_PAGE";
		const built = build({ url: { env: variable } });
		try {
			process.env[variable] = "http://app.example/enter";
			await built.ask("ana@x.dev");
			expect(built.outbox).toHaveLength(0);
			process.env[variable] = "https://other.example/in";
			await built.ask("bia@x.dev");
			expect(built.outbox.at(-1)?.text).toContain(
				"https://other.example/in#token=",
			);
		} finally {
			delete process.env[variable];
		}
	});

	test("two asked for at once leave one link and fail no job (#560)", async () => {
		const built = build();
		await Promise.all([
			built.call("/link", { email: "ana@x.dev" }),
			built.call("/link", { email: "ana@x.dev" }),
		]);
		expect(await built.App.deliveries.drain()).toMatchObject({
			done: 2,
			failed: 0,
		});
		expect(await built.App.repositories.Links.findMany({})).toHaveLength(1);
	});

	test("runs in a command with a transaction too (#560)", async () => {
		const { ask, call } = build({ transaction: true });
		const link = await ask("ana@x.dev");
		expect(
			(await call("/enter", { token: link.token }, link.cookie)).status,
		).toBe(200);
		expect(
			(await call("/enter", { token: link.token }, link.cookie)).status,
		).toBe(401);
	});
});

describe("emailLink: accounts", () => {
	function members() {
		const Members = repositoryOf({
			entity: Member,
			provider: inMemoryProvider(),
			actions: ["findById", "findByEmail", "create", "update"],
		});
		const Links = repositoryOf({
			entity: Link,
			provider: inMemoryProvider(),
			actions: linkActions,
		});
		return { Members, Links };
	}

	test("an account with a password opens only when its email was proven, and is not changed (#560)", async () => {
		const clock = manualClock("2027-01-01T09:00:00Z");
		const outbox: Message[] = [];
		const { Members, Links } = members();
		const options = { links: Links, verified: "verifiedEmail" } as const;
		const Send = ctx.emailLinkSend(Members, {
			name: "Send",
			...options,
			mail: Mail,
			url: "http://localhost:3000/enter",
		});
		const Deliveries = deliveriesOf();
		const App = applicationOf({
			name: "members",
			provider: inMemoryProvider(),
			entities: { Member, Link, Delivery },
			repositories: { Members, Links, Deliveries },
			useCases: { Send },
			commands: {
				Access: commandOf({
					name: "Access",
					useCases: (ctx) => ({
						register: ctx.register(Members, { omit: ["verifiedEmail"] }),
						start: ctx.emailLinkStart(Members, { job: "send" }),
						finish: ctx.emailLinkFinish(Members, { ...options, token }),
					}),
				}),
			},
			services: {
				mail: () => ({
					send: async (message: Message) => void outbox.push(message),
				}),
			},
			delivery: { repository: Deliveries },
			jobs: { send: { run: Send } },
			runtime: { clock },
		});
		const { Access } = App.commands;
		const { item } = await Access.run("register", {
			name: "Not Ana",
			email: "ana@x.dev",
			password: "S3nha!forte",
		});
		const enter = async () => {
			const { browser } = await Access.run("start", { email: "ana@x.dev" });
			await App.deliveries.drain();
			const token = outbox.at(-1)?.text.match(/#token=([\w-]+)/)?.[1];
			return token === undefined
				? "not sent"
				: Access.run("finish", { token, browser }).then(
						({ item }) => item.id,
						(error: Error) => error.name,
					);
		};
		expect(await enter()).toBe("not sent");

		const stored = await App.repositories.Members.findById(item.id);
		if (!stored) throw new Error("not stored");
		// Proven for another email than the one it has now: not this one.
		stored.change.verifiedEmail("old@x.dev");
		await App.repositories.Members.update(stored);
		expect(await enter()).toBe("not sent");
		stored.change.verifiedEmail("ana@x.dev");
		await App.repositories.Members.update(stored);
		expect(await enter()).toBe(item.id);

		// Finish asks by itself, whatever was true when the link was sent.
		const { browser } = await Access.run("start", { email: "ana@x.dev" });
		await App.deliveries.drain();
		const token2 = outbox.at(-1)?.text.match(/#token=([\w-]+)/)?.[1] as string;
		stored.change.verifiedEmail(undefined as never);
		await App.repositories.Members.update(stored);
		expect(
			await Access.run("finish", { token: token2, browser }).catch(
				(error: Error) => error.name,
			),
		).toBe("UseCaseInvalidCredentials");
	});

	test("a link replaced while it was being used gives nothing, and the newer one still works (#560)", async () => {
		const { provider, between } = interrupted();
		const { ask, call, clock } = build({ links: provider });
		const old = await ask("ana@x.dev");
		clock.advance({ seconds: 1 });
		let newer: Awaited<ReturnType<typeof ask>> | undefined;
		between.first = async () => {
			newer = await ask("ana@x.dev");
		};
		expect(
			(await call("/enter", { token: old.token }, old.cookie)).status,
		).toBe(401);
		if (newer === undefined) throw new Error("not replaced");
		expect(
			(await call("/enter", { token: newer.token }, newer.cookie)).status,
		).toBe(200);
	});

	test("create takes nothing from the caller, and without it no one is made (#560)", async () => {
		const { ask, call } = build();
		const link = await ask("ana@x.dev");
		const extra = await call(
			"/enter",
			{ token: link.token, plan: "pro", nickname: "x", email: "eva@x.dev" },
			link.cookie,
		);
		expect(JSON.stringify(extra.json)).not.toContain("pro");
		expect(JSON.stringify(extra.json)).not.toContain("eva@x.dev");
		const closed = build({ create: false });
		expect((await closed.ask("ana@x.dev")).message).toBeUndefined();
	});

	test("a create that takes the key of the proven email is refused, whichever is declared first (#560)", () => {
		const fresh = () => {
			class Person extends entityOf(
				blueprintOf((ctx) => ({
					name: ctx.string,
					verifiedEmail: ctx.optional.email,
				})),
				{
					name: "Person",
					sensitive: ["verifiedEmail"],
					change: ["name", "verifiedEmail"],
					plugins: (ctx) => [ctx.authenticatable],
				},
			) {}
			const People = repositoryOf({
				entity: Person,
				actions: ["findById", "findByEmail", "create", "update"],
			});
			const Links = repositoryOf({ entity: Link, actions: linkActions });
			const finish = () =>
				ctx.emailLinkFinish(People, {
					links: Links,
					token,
					verified: "verifiedEmail",
				});
			return { People, finish };
		};
		for (const make of [ctx.create, ctx.register] as (typeof ctx.create)[]) {
			const first = fresh();
			first.finish();
			expect(() => make(first.People)).toThrow("proven email");
			const second = fresh();
			make(second.People);
			expect(second.finish).toThrow("proven email");
		}
		// The ways out: a key the input does not take.
		const { People, finish } = fresh();
		finish();
		ctx.create(People, { omit: ["verifiedEmail"] });
		ctx.create(People, { values: { verifiedEmail: "a@x.dev" } });
		ctx.create(People, {
			computed: ["verifiedEmail"],
			before: ({ input }) => ({ ...input, verifiedEmail: "a@x.dev" }),
		});
		// No other use case takes it: it is sensitive.
		const Update = ctx.update(People);
		expect(Object.keys(Update.blueprint.properties)).not.toContain(
			"verifiedEmail",
		);
	});

	test("a create that takes a token version key is still accepted (#560)", () => {
		class Counted extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string, version_: ctx.integer })),
			{
				name: "Counted",
				sensitive: ["version_"],
				change: ["version_"],
				plugins: (ctx) => [ctx.authenticatable],
			},
		) {}
		const All = repositoryOf({
			entity: Counted,
			actions: ["findById", "findByEmail", "create", "increment"],
		});
		ctx.login(All, { token: { ...token, versionFrom: "version_" } });
		expect(ctx.create(All).useCaseName).toBe("CreateCounted");
	});

	test("an entity of links that is not versioned, or requires another key, is refused (#560)", () => {
		const Readers = repositoryOf({ entity: Reader, actions: ["findByEmail"] });
		class Plain extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Plain", plugins: (ctx) => [ctx.emailLink] },
		) {}
		class Extra extends entityOf(
			blueprintOf((ctx) => ({ campaign: ctx.string })),
			{ name: "Extra", versioned: true, plugins: (ctx) => [ctx.emailLink] },
		) {}
		class Noted extends entityOf(
			blueprintOf((ctx) => ({ note: ctx.optional.string })),
			{ name: "Noted", versioned: true, plugins: (ctx) => [ctx.emailLink] },
		) {}
		const linksOf = (entity: typeof Link) =>
			repositoryOf({ entity, actions: linkActions });
		const both = (entity: unknown) => [
			() =>
				ctx.emailLinkSend(Readers, {
					links: linksOf(entity as typeof Link),
					mail: Mail,
					url: "https://a.example/",
				}),
			() =>
				ctx.emailLinkFinish(Readers, {
					links: linksOf(entity as typeof Link),
					token,
				}),
		];
		for (const declare of both(Plain)) expect(declare).toThrow("versioned");
		for (const declare of both(Extra)) expect(declare).toThrow('"campaign"');
		for (const declare of both(Noted)) expect(declare).not.toThrow();
	});

	test("create asks for no value of a sequence, which the repository assigns (#560)", () => {
		class Numbered extends entityOf(
			blueprintOf((ctx) => ({
				email: ctx.email,
				plan: ctx.string,
				number: ctx.sequence({ per: "plan" }),
			})),
			{ name: "Numbered", unique: ["email"] },
		) {}
		const Finish = ctx.emailLinkFinish(
			repositoryOf({ entity: Numbered, actions: ["findByEmail", "create"] }),
			{
				links: repositoryOf({ entity: Link, actions: linkActions }),
				token,
				create: { values: { plan: "free" } },
			},
		);
		expect(Finish.useCaseName).toBe("EmailLinkFinishNumbered");
	});

	test("the declarations that would open an account to someone else are refused (#560)", () => {
		const { Members, Links } = members();
		const Readers = repositoryOf({
			entity: Reader,
			actions: ["findByEmail", "create"],
		});
		const send = { links: Links, mail: Mail, url: "https://a.example/" };
		const why = (declare: () => unknown): string => {
			try {
				declare();
				return "accepted";
			} catch (error) {
				expect(error).toBeInstanceOf(UseCaseUnavailable);
				return (error as Error).message;
			}
		};
		expect(
			why(() => ctx.emailLinkFinish(Members, { links: Links, token })),
		).toContain("keeps a password");
		expect(why(() => ctx.emailLinkSend(Members, send))).toContain(
			"keeps a password",
		);
		expect(
			why(() =>
				ctx.emailLinkFinish(Members, {
					links: Links,
					token,
					verified: "verifiedEmail",
					create: { values: { name: "x" } },
				}),
			),
		).toContain("sign up with register");
		expect(
			why(() =>
				ctx.emailLinkFinish(Members, { links: Links, token, verified: "name" }),
			),
		).toContain("optional key of the email property");
		// The caller of register would say its own email is proven.
		ctx.emailLinkFinish(Members, {
			links: Links,
			token,
			verified: "verifiedEmail",
		});
		expect(why(() => ctx.register(Members, { name: "Open" }))).toContain(
			"proven email",
		);
		expect(
			why(() =>
				ctx.emailLinkFinish(Readers, { links: Links, token, create: true }),
			),
		).toContain('"plan"');
		expect(
			why(() =>
				ctx.emailLinkFinish(Readers, {
					links: Links,
					token,
					create: { values: { plan: "free", email: "a@x.dev" } },
				}),
			),
		).toContain("create.values.email");
		for (const url of [
			"/enter",
			"http://a.example/enter",
			"https://a:b@a.example/",
			"https://a.example/#x",
			"javascript:alert(1)",
		]) {
			expect(why(() => ctx.emailLinkSend(Readers, { ...send, url }))).toContain(
				"never the host of a request",
			);
		}
		expect(
			why(() => ctx.emailLinkSend(Readers, { ...send, text: "Hello" })),
		).toContain("{link}");
		expect(why(() => ctx.emailLinkStart(Readers, {} as never))).toContain(
			"the option job",
		);
		expect(
			why(() => ctx.emailLinkStart(Readers, { job: "x", expiresIn: 86400 })),
		).toContain("expiresIn");
		expect(
			why(() => ctx.emailLinkStart(Readers, { job: "x", idempotent: true })),
		).toContain("idempotent");
		class Loose extends entityOf(
			blueprintOf((ctx) => ({ email: ctx.string })),
			{ unique: ["email"] },
		) {}
		expect(
			why(() =>
				ctx.emailLinkStart(
					repositoryOf({ entity: Loose, actions: ["findByEmail"] }),
					{ job: "x" },
				),
			),
		).toContain("two spellings");
		class Tenant extends entityOf(
			blueprintOf((ctx) => ({ email: ctx.email, shop: ctx.string })),
			{ unique: ["email"] },
		) {}
		expect(
			why(() =>
				ctx.emailLinkStart(
					repositoryOf({
						entity: Tenant,
						actions: ["findByEmail"],
						scope: { key: "shop", context: "shop" },
					}),
					{ job: "x" },
				),
			),
		).toContain("scope");
	});
});

test("OpenAPI has the cookie of each, and no body for it (#560)", () => {
	const { table } = build();
	const document = JSON.parse(table.docs?.handle().body as string);
	const start = document.paths["/link"].post;
	const finish = document.paths["/enter"].post;
	expect(finish.parameters).toMatchObject([{ in: "cookie", name: COOKIE }]);
	expect(start.responses["200"].headers["set-cookie"].description).toContain(
		COOKIE,
	);
	expect(JSON.stringify(start.responses["200"].content)).not.toContain(
		"browser",
	);
	expect(JSON.stringify(finish.requestBody)).not.toContain("browser");
});

test("the route of an output cannot make them a get, nor put an input in the path (#560)", () => {
	const { Api } = build();
	const output = { name: "Api", statuses: Api.statuses };
	for (const id of ["Access.start", "Access.finish"]) {
		const key = id === "Access.start" ? "email" : "token";
		for (const route of [
			{ method: "get" },
			{ method: "delete" },
			{ method: "put" },
			{ path: `/in/{${key}}` },
		] as const) {
			expect(() =>
				compileRoutes(
					Api.operations,
					{ route: { [id]: route } },
					{ output },
					{ source: "test" },
				),
			).toThrow("post");
		}
		expect(() =>
			compileRoutes(
				Api.operations,
				{ route: { [id]: { path: "/elsewhere" } } },
				{ output },
				{ source: "test" },
			),
		).not.toThrow();
	}
});

describe("the entity of the links", () => {
	const linkOf = (change: readonly string[]) => () =>
		entityOf(
			blueprintOf((ctx) => ({ note: ctx.optional.string })),
			{
				name: "Loose",
				versioned: true,
				change,
				plugins: (ctx: { emailLink: unknown }) => [ctx.emailLink],
			} as never,
		);

	test("refuses email in change: a link never becomes that of another email (#560)", () => {
		expect(linkOf(["email"])).toThrow(InvalidRecordDeclaration);
	});

	test("takes a key of its own, and one the plugin already changes (#560)", () => {
		expect(linkOf(["note", "uses"])).not.toThrow();
	});
});
