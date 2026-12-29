import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { compileRoutes, type HttpOptions } from "../../adapters";
import {
	aesGcmCipher,
	Delivery,
	deliveriesOf,
	EmailNotVerified,
	memoryCounter,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	memoryTracer,
	outputOf,
	type Principal,
	repositoryOf,
	StdUseCases,
	serviceOf,
	UseCaseUnavailable,
	useCaseOf,
} from "../../index";
import { manualClock } from "../../testing/index";

// #667: an email nobody proved to have opens nothing, and an account keeps
// its own until the owner of the new one said yes.

// Each account costs the hash of a password.
setDefaultTimeout(30_000);
process.env.AFORA_VERIFY_TEST_SECRET =
	"a-secret-of-at-least-thirty-two-characters";
const cipher = aesGcmCipher({
	keys: { a: btoa("k".repeat(32)) },
	current: "a",
});
const token = {
	secret: { env: "AFORA_VERIFY_TEST_SECRET" },
	refresh: { expiresIn: 86_400 },
	versionFrom: "sessionVersion",
} as const;
const ctx = StdUseCases.context;
const PASSWORD = "S3nha!antiga";
const REFUSED = "UseCaseInvalidCredentials";
const LIMITED = "UseCaseLimitReached";
const attempts = {
	max: 50,
	window: { minutes: 15 },
	by: ["email", "context.address"],
} as const;
/** Those of `changeEmail`, which has a ceiling. */
const changes = { ...attempts, max: 10 };
const nameOf = (error: Error) => error.name;

interface Message {
	readonly to: string;
	readonly subject: string;
	readonly text: string;
}
const Mail = serviceOf<{ send(message: Message): Promise<unknown> }>("mail");

class Link extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Link", versioned: true, plugins: (ctx) => [ctx.accountLink] },
) {}

/** A class of its own for each test: the checks at declaration are by entity. */
function userOf(versioned = true, encrypted = false) {
	return class User extends entityOf(
		blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
		{
			name: "User",
			versioned: versioned as true,
			sensitive: ["sessionVersion"],
			change: ["sessionVersion"],
			plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
			encrypted: encrypted ? ["password"] : [],
		},
	) {
		/** What an application does to change an address by itself. */
		moveTo(email: string): this {
			return this.set("email", email);
		}
	};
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
		/** The repository has `update` and no `patch`. */
		readonly update?: boolean;
		readonly soft?: boolean;
		/** The password is stored encrypted. */
		readonly encrypted?: boolean;
		readonly startMax?: number;
		/** `patch` refuses a unique key, as that of DynamoDB. */
		readonly strictPatch?: boolean;
		readonly fail?: () => Error | undefined;
	} = {},
) {
	const clock = manualClock("2027-01-01T09:00:00Z");
	const User = userOf(true, given.encrypted);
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
			if (given.strictPatch && "email" in args[2]) {
				throw new Error("patch cannot change a unique key");
			}
			return base.patch?.(...args);
		},
		update: async (...args: Parameters<typeof base.update>) => {
			await interrupted();
			return base.update(...args);
		},
	} as typeof base;
	const Users = repositoryOf({
		entity: User,
		provider: accounts,
		...(given.soft ? { deletion: "soft" as const } : {}),
		actions: (given.update
			? userActions.slice(1)
			: userActions) as unknown as typeof userActions,
	});
	const Links = repositoryOf({ entity: Link, actions: linkActions });
	const Deliveries = deliveriesOf();
	const Send = ctx.emailVerifySend(Users, {
		name: "SendVerification",
		links: Links,
		mail: Mail,
		url: "https://app.example/verify",
	});
	const SendCode = ctx.emailVerifySend(Users, {
		name: "SendCode",
		links: Links,
		mail: Mail,
		code: true,
	});
	const SendReset = ctx.passwordResetSend(Users, {
		name: "SendReset",
		links: Links,
		mail: Mail,
		url: "https://app.example/reset",
	});
	const Paid = useCaseOf({
		name: "Paid",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		access: { verified: true },
		steps: [{ return: { ok: true } }],
	});
	const Access = commandOf({
		name: "Access",
		useCases: (ctx) => ({
			register: ctx.register(Users, {
				omit: ["emailVerifiedAt"],
				values: { sessionVersion: 0 },
			}),
			registerAndVerify: ctx.register(Users, {
				name: "RegisterAndVerify",
				omit: ["emailVerifiedAt"],
				values: { sessionVersion: 0 },
				verify: { job: "sendVerification" },
			}),
			login: ctx.login(Users, { token }),
			strictLogin: ctx.login(Users, {
				name: "StrictLogin",
				token,
				verified: true,
			}),
			start: ctx.emailVerifyStart(Users, {
				job: "sendVerification",
				attempts: { ...attempts, max: given.startMax ?? 50 },
			}),
			startCode: ctx.emailVerifyStart(Users, {
				name: "StartCode",
				job: "sendCode",
				attempts,
			}),
			finish: ctx.emailVerifyFinish(Users, { links: Links }),
			finishCode: ctx.emailVerifyFinish(Users, {
				name: "FinishCode",
				links: Links,
				code: true,
				attempts: { max: 3, window: { minutes: 15 }, by: "email" },
			}),
			change: ctx.changeEmail(Users, {
				job: "sendVerification",
				attempts: changes,
				owner: { key: "id", context: "userId" },
			}),
			changeByCode: ctx.changeEmail(Users, {
				name: "ChangeByCode",
				job: "sendCode",
				attempts: changes,
				owner: { key: "id", context: "userId" },
			}),
			changePassword: ctx.changePassword(Users, {
				token: { versionFrom: "sessionVersion" },
				attempts: { max: 3, window: { minutes: 15 } },
				owner: { key: "id", context: "userId" },
			}),
			reset: ctx.passwordResetStart(Users, { job: "sendReset", attempts }),
			resetFinish: ctx.passwordResetFinish(Users, {
				links: Links,
				token: { versionFrom: "sessionVersion" },
				job: "sendReset",
			}),
			paid: Paid,
		}),
	});
	const App = applicationOf({
		name: "verify",
		provider: inMemoryProvider(),
		entities: { User, Link, Delivery },
		repositories: { Users, Links, Deliveries },
		useCases: { SendVerification: Send, SendCode, SendReset },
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
		jobs: {
			sendVerification: { run: Send },
			sendCode: { run: SendCode },
			sendReset: { run: SendReset },
		},
		runtime: { clock, counter: memoryCounter(), cipher },
		log: {
			level: "debug",
			providers: [{ write: (...entry: unknown[]) => void logs.push(entry) }],
		},
		trace: tracer,
	});
	const { Access: access } = App.commands;
	const context = { address: "10.0.0.1" };
	const done = (call: Promise<unknown>): Promise<string> =>
		call.then(() => "done", nameOf);
	const signUp = (email: string) =>
		access
			.run("register", { email, password: PASSWORD })
			.then(({ item }) => item);
	const tokenOf = (message: Message | undefined) =>
		message?.text.match(/#token=([\w-]+)/)?.[1] as string;
	const codeOf = (message: Message | undefined) =>
		message?.text.match(/\b\d{6}\b/)?.[0] as string;
	/** Runs `call` and its job, and gives the messages sent. */
	const sentBy = async (call: Promise<unknown>) => {
		const before = outbox.length;
		await call;
		await App.deliveries.drain();
		return outbox.slice(before);
	};
	const ask = async (email: string) =>
		tokenOf((await sentBy(access.run("start", { email }, { context })))[0]);
	const askCode = async (email: string) =>
		codeOf((await sentBy(access.run("startCode", { email }, { context })))[0]);
	const finish = (token: string) => done(access.run("finish", { token }));
	const finishCode = (email: string, code: string, id?: string) =>
		done(access.run("finishCode", { email, code, ...(id ? { id } : {}) }));
	/** Asks for the change and gives the code sent to the new address. */
	const askChangeCode = async (id: string, email: string) =>
		codeOf(
			(
				await sentBy(
					access.run(
						"changeByCode",
						{ id, email, currentPassword: PASSWORD },
						{ context: { ...context, userId: id } },
					),
				)
			).find((message) => message.to === email),
		);
	const changePassword = (id: string, currentPassword = PASSWORD) =>
		done(
			access.run(
				"changePassword",
				{ id, currentPassword, password: "Outr4!senha" },
				{ context: { userId: id } },
			),
		);
	const change = (id: string, email: string, currentPassword = PASSWORD) =>
		access.run(
			"change",
			{ id, email, currentPassword },
			{ context: { ...context, userId: id } },
		);
	/** Asks for the change and gives the token sent to the new address. */
	const askChange = async (id: string, email: string) =>
		tokenOf(
			(await sentBy(change(id, email))).find((message) => message.to === email),
		);
	const verifiedAt = async (id: string) =>
		(await App.repositories.Users.findById(id))?.emailVerifiedAt;
	const emailOf = async (id: string) =>
		(await App.repositories.Users.findById(id))?.email;
	return {
		App,
		Users,
		access,
		context,
		signUp,
		sentBy,
		tokenOf,
		ask,
		askCode,
		finish,
		finishCode,
		askChangeCode,
		changePassword,
		change,
		askChange,
		done,
		verifiedAt,
		emailOf,
		clock,
		outbox,
		logs,
		reads,
		tracer,
		between,
	};
}

describe("emailVerify: a link", () => {
	for (const update of [false, true]) {
		test(`marks the email once, with ${update ? "update" : "patch"} (#667)`, async () => {
			const built = build({ update });
			const { id } = await built.signUp("ana@x.dev");
			expect(await built.verifiedAt(id)).toBeUndefined();
			const token = await built.ask("ana@x.dev");
			expect(await built.finish(token)).toBe("done");
			expect(await built.verifiedAt(id)).toBe("2027-01-01T09:00:00.000Z");
			expect(await built.finish(token)).toBe(REFUSED);
		});
	}

	test("an encrypted password is proven by the version of the account (SEC-126)", async () => {
		for (const update of [false, true]) {
			const built = build({ update, encrypted: true });
			const { id } = await built.signUp("ana@x.dev");
			const token = await built.ask("ana@x.dev");
			built.between.write = () =>
				built.App.repositories.Users.increment(id, { sessionVersion: 1 });
			expect(await built.finish(token)).toBe("done");
			expect(await built.verifiedAt(id)).toBeDefined();

			const moved = await built.askChange(id, "eva@x.dev");
			built.between.write = () => built.changePassword(id);
			expect(await built.finish(moved)).toBe(REFUSED);
			expect(await built.emailOf(id)).toBe("ana@x.dev");
		}
	});

	test("register asks for it with the option verify (#667)", async () => {
		const { access, sentBy, tokenOf, finish, verifiedAt } = build();
		let id = "";
		const [message] = await sentBy(
			access
				.run("registerAndVerify", { email: "ana@x.dev", password: PASSWORD })
				.then(({ item }) => {
					id = item.id;
				}),
		);
		expect(message?.to).toBe("ana@x.dev");
		expect(await finish(tokenOf(message))).toBe("done");
		expect(await verifiedAt(id)).toBeDefined();
	});

	test("replaced, altered, malformed, unknown and expired get the same answer (#667)", async () => {
		const { signUp, ask, finish, clock, verifiedAt } = build();
		const { id } = await signUp("ana@x.dev");
		const replaced = await ask("ana@x.dev");
		clock.advance(1_000);
		const last = await ask("ana@x.dev");
		const altered = `${last[0] === "A" ? "B" : "A"}${last.slice(1)}`;
		for (const token of [replaced, altered, "x", "", "A".repeat(43)]) {
			expect(await finish(token)).toBe(REFUSED);
		}
		clock.advance(24 * 60 * 60_000);
		expect(await finish(last)).toBe(REFUSED);
		expect(await verifiedAt(id)).toBeUndefined();
	});

	test("of several uses at once, one wins (#667)", async () => {
		const { signUp, ask, finish } = build();
		await signUp("ana@x.dev");
		const token = await ask("ana@x.dev");
		const answers = await Promise.all([1, 2, 3, 4].map(() => finish(token)));
		expect(answers.sort()).toEqual([REFUSED, REFUSED, REFUSED, "done"]);
	});

	test("an address that changed since ends the link, also while it is used (#667)", async () => {
		for (const during of [false, true]) {
			const { App, signUp, ask, finish, between, verifiedAt } = build();
			const { id } = await signUp("ana@x.dev");
			const token = await ask("ana@x.dev");
			const move = async () => {
				const item = await App.repositories.Users.findById(id);
				if (item) await App.repositories.Users.update(item.moveTo("eva@x.dev"));
			};
			if (during) between.write = move;
			else await move();
			expect(await finish(token)).toBe(REFUSED);
			expect(await verifiedAt(id)).toBeUndefined();
		}
	});

	test("a token of one purpose is refused for another (#667)", async () => {
		const built = build();
		const { id } = await built.signUp("ana@x.dev");
		const resetWith = (token: string) =>
			built.done(
				built.access.run("resetFinish", { token, password: "S3nha!nova" }),
			);
		const verify = await built.ask("ana@x.dev");
		const change = await built.askChange(id, "eva@x.dev");
		expect(await resetWith(verify)).toBe(REFUSED);
		expect(await resetWith(change)).toBe(REFUSED);
		const [message] = await built.sentBy(
			built.access.run(
				"reset",
				{ email: "ana@x.dev" },
				{ context: built.context },
			),
		);
		const reset = built.tokenOf(message);
		expect(await built.finish(reset)).toBe(REFUSED);
		// Each was refused, not used: it still does what it is for.
		expect(await built.finish(verify)).toBe("done");
		expect(await resetWith(reset)).toBe("done");
	});
});

describe("emailVerify: a code", () => {
	test("marks the email once, however it is typed (#667)", async () => {
		const { signUp, askCode, finishCode, verifiedAt } = build();
		const { id } = await signUp("ana@x.dev");
		const code = await askCode("ana@x.dev");
		const typed = `${code.slice(0, 3)} ${code.slice(3)}`;
		expect(await finishCode("Ana@x.dev", typed)).toBe("done");
		expect(await verifiedAt(id)).toBeDefined();
		expect(await finishCode("ana@x.dev", code)).toBe(REFUSED);
	});

	test("guessed past the limit is refused, the right one too, and alike for an email with no account (#667)", async () => {
		const { signUp, askCode, finishCode, verifiedAt, clock } = build();
		const { id } = await signUp("ana@x.dev");
		const code = await askCode("ana@x.dev");
		const wrong = code === "000000" ? "000001" : "000000";
		for (const email of ["ana@x.dev", "eva@x.dev"]) {
			for (const answer of [REFUSED, REFUSED, REFUSED, LIMITED]) {
				expect(await finishCode(email, wrong)).toBe(answer);
			}
		}
		expect(await finishCode("ana@x.dev", code)).toBe(LIMITED);
		clock.advance(60 * 60_000);
		// The code is over before enough of them can be tried.
		expect(await finishCode("ana@x.dev", code)).toBe(REFUSED);
		expect(await verifiedAt(id)).toBeUndefined();
	});

	test("of one account does nothing for another (#667)", async () => {
		const { signUp, askCode, finishCode, verifiedAt } = build();
		await signUp("ana@x.dev");
		const { id } = await signUp("eva@x.dev");
		const code = await askCode("ana@x.dev");
		expect(await finishCode("eva@x.dev", code)).toBe(REFUSED);
		expect(await verifiedAt(id)).toBeUndefined();
	});

	test("moves an account to the address it was sent to (#667)", async () => {
		const { signUp, askChangeCode, finishCode, emailOf } = build();
		const { id } = await signUp("ana@x.dev");
		const code = await askChangeCode(id, "eva@x.dev");
		// It says which account moves: without it, a code is one of a verification.
		expect(await finishCode("eva@x.dev", code)).toBe(REFUSED);
		expect(await finishCode("eva@x.dev", code, id)).toBe("done");
		expect(await emailOf(id)).toBe("eva@x.dev");
	});

	test("is tried against one account, however many asked for the address (#667)", async () => {
		const { signUp, askChangeCode, finishCode, emailOf } = build();
		const ana = await signUp("ana@x.dev");
		const bia = await signUp("bia@x.dev");
		const forAna = await askChangeCode(ana.id, "new@x.dev");
		const forBia = await askChangeCode(bia.id, "new@x.dev");
		expect(forAna).not.toBe(forBia);
		expect(await finishCode("new@x.dev", forAna, bia.id)).toBe(REFUSED);
		expect(await emailOf(bia.id)).toBe("bia@x.dev");
		expect(await finishCode("new@x.dev", forAna, ana.id)).toBe("done");
		expect(await emailOf(ana.id)).toBe("new@x.dev");
	});

	test("is declared with a limit that holds (#667)", () => {
		const { Users } = build();
		const Links = repositoryOf({ entity: Link, actions: linkActions });
		const window = { minutes: 15 };
		for (const [given, reason] of [
			[{}, "needs the option attempts"],
			[
				{ attempts: { max: 3, window, by: "context.address" } },
				"needs the option attempts",
			],
			[{ attempts: { max: 11, window, by: "email" } }, "a million values"],
			[
				{ attempts: { max: 3, window: { seconds: 1 }, by: "email" } },
				"a million values",
			],
		] as const) {
			expect(() =>
				ctx.emailVerifyFinish(Users, { links: Links, code: true, ...given }),
			).toThrow(reason);
		}
	});
});

describe("emailVerify: who has an account", () => {
	test("known, verified, unknown and deleted get the same answer and the same work (#667)", async () => {
		const built = build({ soft: true });
		await built.signUp("ana@x.dev");
		const eva = await built.signUp("eva@x.dev");
		await built.App.repositories.Users.delete(eva.id);
		await built.signUp("bia@x.dev");
		await built.finish(await built.ask("bia@x.dev"));
		const seen: unknown[] = [];
		for (const email of ["ana", "bia", "eva", "nobody"]) {
			built.reads.length = 0;
			const answer = await built.access.run(
				"start",
				{ email: `${email}@x.dev` },
				{ context: built.context },
			);
			seen.push({ answer: JSON.stringify(answer), reads: [...built.reads] });
		}
		expect(new Set(seen.map((item) => JSON.stringify(item))).size).toBe(1);
		expect(seen[0]).toEqual({ answer: '{"done":true}', reads: [] });
		const messages = await built.sentBy(Promise.resolve());
		expect(messages.map(({ to }) => to)).toEqual(["ana@x.dev"]);
	});

	test("the requests are limited by address and by caller (#667)", async () => {
		const { access } = build({ startMax: 2 });
		const ask = (email: string, address: string) =>
			access
				.run("start", { email }, { context: { address } })
				.then(() => "asked", nameOf);
		const expected = [LIMITED, "asked", "asked"];
		const sameEmail = [1, 2, 3].map((n) => ask("ana@x.dev", `10.0.1.${n}`));
		expect((await Promise.all(sameEmail)).sort()).toEqual(expected);
		const sameCaller = [1, 2, 3].map((n) => ask(`u${n}@x.dev`, "10.9.9.9"));
		expect((await Promise.all(sameCaller)).sort()).toEqual(expected);
	});

	test("neither the token nor the code is in the stored rows, the jobs, the logs, the spans, the answers or describe (#667)", async () => {
		const built = build();
		const { App } = built;
		const { id } = await built.signUp("ana@x.dev");
		const code = await built.askCode("ana@x.dev");
		const answer = await built.access.run("finishCode", {
			email: "ana@x.dev",
			code,
		});
		const change = await built.askChange(id, "eva@x.dev");
		const links = await App.repositories.Links.findMany({});
		expect(links).toHaveLength(2);
		const jobs = await deliveriesIn(built);
		expect(jobs).toHaveLength(3);
		const raw = [...links, ...jobs].map((row) =>
			Object.keys(row.toJSON()).map((key) => [
				key,
				(row as unknown as Record<string, unknown>)[key],
			]),
		);
		for (const seen of [
			JSON.stringify(raw),
			Bun.inspect(built.logs, { depth: 12 }),
			Bun.inspect(built.tracer.spans, { depth: 20 }),
			JSON.stringify([answer, App.describe()]),
		]) {
			expect(seen).not.toContain(change);
			expect(seen).not.toMatch(new RegExp(`(?<![\\w.-])${code}(?![\\w-])`));
		}
		// What is stored is masked in every answer.
		for (const link of links) {
			expect(link.digest).toMatch(/^[0-9a-f]{64}$/);
			expect(JSON.stringify(link)).not.toContain(link.digest);
			if (link.seal) expect(JSON.stringify(link)).not.toContain(link.seal);
		}
	});

	test("a mail service that quotes the message leaves no token behind (#667)", async () => {
		const built = build({
			fail: () => new Error(built.outbox.at(-1)?.text ?? ""),
		});
		await built.signUp("ana@x.dev");
		const lost = await built.ask("ana@x.dev");
		expect(lost).toHaveLength(43);
		const [row] = await deliveriesIn(built);
		expect(row?.lastError).toContain("AccountEmailNotSent");
		expect(row?.lastError).not.toContain(lost);
		expect(Bun.inspect(built.logs, { depth: 12 })).not.toContain(lost);
	});

	test("the job is refused when anyone else calls it (#667)", async () => {
		const { App, outbox } = build();
		const called = new App.useCases.SendVerification({
			email: "ana@x.dev",
			noticeAt: "2027-01-01T09:00:00Z",
		}).execute();
		expect(await called.catch(nameOf)).toBe(REFUSED);
		expect(outbox).toEqual([]);
	});
});

describe("changeEmail", () => {
	for (const update of [false, true]) {
		test(`keeps the address until the new one is verified, with ${update ? "update" : "patch"} (#667)`, async () => {
			const built = build({ update });
			const { id } = await built.signUp("ana@x.dev");
			const messages = await built.sentBy(built.change(id, "eva@x.dev"));
			expect(messages.map(({ to }) => to).sort()).toEqual([
				"ana@x.dev",
				"eva@x.dev",
			]);
			const notice = messages.find(({ to }) => to === "ana@x.dev");
			expect(notice?.text).not.toContain("#token=");
			expect(notice?.text).not.toContain("eva@x.dev");
			expect(await built.emailOf(id)).toBe("ana@x.dev");
			expect(await built.verifiedAt(id)).toBeUndefined();
			const token = built.tokenOf(
				messages.find(({ to }) => to === "eva@x.dev"),
			);
			expect(await built.finish(token)).toBe("done");
			expect(await built.emailOf(id)).toBe("eva@x.dev");
			expect(await built.verifiedAt(id)).toBeDefined();
			expect(await built.finish(token)).toBe(REFUSED);
		});
	}

	test("moves the address where a patch takes no unique key, as on DynamoDB (#691)", async () => {
		const built = build({ strictPatch: true });
		const { id } = await built.signUp("ana@x.dev");
		const token = await built.askChange(id, "eva@x.dev");
		expect(await built.finish(token)).toBe("done");
		expect(await built.emailOf(id)).toBe("eva@x.dev");
		expect(await built.verifiedAt(id)).toBeDefined();
	});

	test("answers alike when another account has the address, and sends it nothing (#667)", async () => {
		const { signUp, change, sentBy, emailOf } = build();
		const { id } = await signUp("ana@x.dev");
		await signUp("eva@x.dev");
		const answers: unknown[] = [];
		for (const email of ["free@x.dev", "eva@x.dev"]) {
			const messages = await sentBy(
				change(id, email).then((answer) => answers.push(answer)),
			);
			expect(messages.map(({ to }) => to)).toEqual(
				email === "free@x.dev" ? ["ana@x.dev", email] : ["ana@x.dev"],
			);
		}
		expect(JSON.stringify(answers)).toBe('[{"done":true},{"done":true}]');
		expect(await emailOf(id)).toBe("ana@x.dev");
	});

	test("the address of a deleted account that is still stored is not given (#667)", async () => {
		const { App, signUp, askChange, finish, emailOf } = build({ soft: true });
		const { id } = await signUp("ana@x.dev");
		const gone = await signUp("old@x.dev");
		await App.repositories.Users.delete(gone.id);
		const token = await askChange(id, "old@x.dev");
		expect(await finish(token)).toBe(REFUSED);
		expect(await emailOf(id)).toBe("ana@x.dev");
	});

	for (const update of [false, true]) {
		test(`holds when the address is taken meanwhile, with ${update ? "update" : "patch"} (#667)`, async () => {
			for (const during of [false, true]) {
				const built = build({ update });
				const { id } = await built.signUp("ana@x.dev");
				const token = await built.askChange(id, "eva@x.dev");
				if (during) built.between.write = () => built.signUp("eva@x.dev");
				else await built.signUp("eva@x.dev");
				expect(await built.finish(token)).toBe(REFUSED);
				expect(await built.emailOf(id)).toBe("ana@x.dev");
				expect(await built.verifiedAt(id)).toBeUndefined();
			}
		});
	}

	test("an account deleted while the link is used is refused as any other (#691)", async () => {
		for (const update of [false, true]) {
			const built = build({ update });
			const { id } = await built.signUp("ana@x.dev");
			const token = await built.askChange(id, "eva@x.dev");
			built.between.write = () => built.App.repositories.Users.delete(id);
			expect(await built.finish(token)).toBe(REFUSED);
		}
	});

	test("a password or an address that changed since cancels it (#667)", async () => {
		for (const change of [
			async ({ App, access, context, sentBy, tokenOf }: Built) => {
				const [message] = await sentBy(
					access.run("reset", { email: "ana@x.dev" }, { context }),
				);
				await access.run("resetFinish", {
					token: tokenOf(message),
					password: "S3nha!nova",
				});
				await App.deliveries.drain();
			},
			async ({ App }: Built) => {
				const item = await App.repositories.Users.findByEmail("ana@x.dev");
				if (item) await App.repositories.Users.update(item.moveTo("bia@x.dev"));
			},
		]) {
			for (const during of [false, true]) {
				const built = build();
				const { id } = await built.signUp("ana@x.dev");
				const token = await built.askChange(id, "eva@x.dev");
				if (during) built.between.write = () => change(built);
				else await change(built);
				expect(await built.finish(token)).toBe(REFUSED);
				expect(await built.emailOf(id)).not.toBe("eva@x.dev");
			}
		}
	});

	// One test per case: together they hash enough passwords to pass the
	// timeout of one test on a loaded machine.
	for (const cancel of ["changePassword", "reset"] as const) {
		for (const retried of [false, true]) {
			const when = retried ? "again" : "late";
			test(`a job that runs ${when} sends nothing after ${cancel} (#667)`, async () => {
				let failing = false;
				const built: Built = build({
					fail: () =>
						failing && built.outbox.at(-1)?.to === "eva@x.dev"
							? new Error("down")
							: undefined,
				});
				const { id } = await built.signUp("ana@x.dev");
				if (cancel === "reset") {
					// Asked for first, so that its link is there when the change is.
					const [message] = await built.sentBy(
						built.access.run(
							"reset",
							{ email: "ana@x.dev" },
							{ context: built.context },
						),
					);
					const token = built.tokenOf(message);
					await built.change(id, "eva@x.dev");
					failing = true;
					if (retried) await built.App.deliveries.drain();
					expect(
						await built.done(
							built.access.run("resetFinish", {
								token,
								password: "S3nha!nova",
							}),
						),
					).toBe("done");
				} else {
					await built.change(id, "eva@x.dev");
					failing = true;
					if (retried) await built.App.deliveries.drain();
					expect(await built.changePassword(id)).toBe("done");
				}
				failing = false;
				const before = built.outbox.length;
				for (let time = 0; time < 5; time++) {
					built.clock.advance({ minutes: 5 });
					await built.App.deliveries.drain();
				}
				const after = built.outbox.slice(before);
				expect(after.filter(({ to }) => to === "eva@x.dev")).toEqual([]);
				// What a first try sent opens nothing either.
				const lost = built.outbox.find(({ to }) => to === "eva@x.dev");
				expect(lost !== undefined).toBe(retried);
				if (lost) {
					expect(await built.finish(built.tokenOf(lost))).toBe(REFUSED);
				}
				expect(await built.emailOf(id)).toBe("ana@x.dev");
			});
		}
	}

	test("a write in progress does not undo it (#667)", async () => {
		for (const update of [false, true]) {
			for (const write of ["update", "changePassword"] as const) {
				const built = build({ update });
				const { id } = await built.signUp("ana@x.dev");
				const token = await built.askChange(id, "eva@x.dev");
				const { Users } = built.App.repositories;
				let answer: string | undefined;
				const read = await Users.findById(id);
				built.between.write = async () => {
					answer = await built.finish(token);
				};
				const late =
					write === "update" && read
						? await built.done(Users.update(read))
						: await built.changePassword(id);
				expect(late).toBe("RepositoryConcurrencyConflict");
				expect(answer).toBe("done");
				expect(await built.emailOf(id)).toBe("eva@x.dev");
				expect(await built.verifiedAt(id)).toBeDefined();
			}
		}
	});

	test("wrong passwords are counted by account, whatever the new address (#667)", async () => {
		const { access, signUp, clock } = build();
		const { id } = await signUp("ana@x.dev");
		const ask = (n: number, currentPassword: string) =>
			access
				.run(
					"change",
					{ id, email: `u${n}@x.dev`, currentPassword },
					{ context: { address: `10.0.0.${n}`, userId: id } },
				)
				.then(() => "asked", nameOf);
		// The right one is not counted.
		for (let n = 0; n < 3; n++) expect(await ask(n, PASSWORD)).toBe("asked");
		const guesses = Array.from({ length: 12 }, (_, n) => ask(n + 10, "wrong"));
		const answers = await Promise.all(guesses);
		expect(answers.filter((name) => name === REFUSED)).toHaveLength(10);
		expect(answers.filter((name) => name === LIMITED)).toHaveLength(2);
		expect(await ask(30, PASSWORD)).toBe(LIMITED);
		clock.advance({ minutes: 15 });
		expect(await ask(31, PASSWORD)).toBe("asked");
	});

	test("has a ceiling, since each request may send a code (#667)", () => {
		const { Users } = build();
		for (const given of [
			{ max: 11, window: { minutes: 15 } },
			{ max: 5, window: { minutes: 1 } },
		]) {
			expect(() =>
				ctx.changeEmail(Users, {
					job: "send",
					attempts: { ...given, by: "email" },
					owner: { key: "id", context: "userId" },
				}),
			).toThrow("a max of 10 at most in a window of 15 minutes at least");
		}
	});

	test("asks for the current password, and for one's own account (#667)", async () => {
		const { access, signUp, change, outbox, App } = build();
		const { id } = await signUp("ana@x.dev");
		const eva = await signUp("eva@x.dev");
		expect(await change(id, "new@x.dev", "wrong").catch(nameOf)).toBe(REFUSED);
		expect(
			await access
				.run(
					"change",
					{ id, email: "new@x.dev", currentPassword: PASSWORD },
					{ context: { address: "10.0.0.1", userId: eva.id } },
				)
				.catch(nameOf),
		).toBe("UseCaseEntityNotFound");
		await App.deliveries.drain();
		expect(outbox).toEqual([]);
	});
});

type Built = ReturnType<typeof build>;
type Document = { readonly paths: Readonly<Record<string, unknown>> };

const deliveriesIn = async ({ App }: Built) =>
	(
		await Promise.all(
			(["pending", "held", "done", "dead"] as const).map((status) =>
				App.repositories.Deliveries.findMany({
					where: { queue: "default", status },
				}),
			),
		)
	).flat();

describe("changePassword with attempts", () => {
	test("counts the wrong passwords of an account, and only those (#667)", async () => {
		const { signUp, changePassword, clock, Users } = build();
		const { id } = await signUp("ana@x.dev");
		const eva = await signUp("eva@x.dev");
		const wrong = [1, 2, 3, 4].map(() => changePassword(id, "wrong"));
		expect((await Promise.all(wrong)).sort()).toEqual(
			[LIMITED, REFUSED, REFUSED, REFUSED].sort(),
		);
		expect(await changePassword(id)).toBe(LIMITED);
		expect(await changePassword(eva.id)).toBe("done");
		clock.advance({ minutes: 15 });
		expect(await changePassword(id)).toBe("done");
		for (let time = 0; time < 4; time++) {
			expect(await changePassword(id, "Outr4!senha")).toBe("done");
		}
		for (const attempts of [{ max: 0 }, { by: "email" }]) {
			expect(() =>
				ctx.changePassword(Users, {
					owner: { key: "id", context: "userId" },
					attempts: { max: 3, window: { minutes: 15 }, ...attempts } as never,
				}),
			).toThrow("option attempts");
		}
	});
});

describe("whose attempts are counted", () => {
	test("changeEmail, and changePassword with attempts, need owner: the id comes from the input (#669)", () => {
		const { Users } = build();
		const window = { minutes: 15 };
		expect(() =>
			ctx.changeEmail(Users, {
				job: "send",
				attempts: { max: 3, window, by: "email" },
			} as never),
		).toThrow("option owner");
		expect(() =>
			ctx.changePassword(Users, { attempts: { max: 3, window } }),
		).toThrow("option owner");
		expect(() => ctx.changePassword(Users)).not.toThrow();
	});

	test("nobody else can use up the attempts of an account (#669)", async () => {
		const { access, signUp, changePassword } = build();
		const { id } = await signUp("ana@x.dev");
		const eva = await signUp("eva@x.dev");
		for (let tries = 0; tries < 5; tries++) {
			expect(
				await access
					.run(
						"changePassword",
						{ id, currentPassword: "wrong", password: "Outr4!senha" },
						{ context: { userId: eva.id } },
					)
					.then(() => "done", nameOf),
			).toBe("UseCaseEntityNotFound");
		}
		expect(await changePassword(id)).toBe("done");
	});

	test("the notice names both ways to cancel a change (#669)", async () => {
		const { signUp, sentBy, change } = build();
		const { id } = await signUp("ana@x.dev");
		const notice = (await sentBy(change(id, "new@x.dev"))).find(
			({ to }) => to === "ana@x.dev",
		);
		expect(notice?.text).toContain("change your password now");
		expect(notice?.text).toContain("reset it by email");
	});
});

describe("login with verified", () => {
	test("refuses with its own 403 until the email is proven, and tells only who has the password (#667)", async () => {
		const { access, signUp, ask, finish } = build();
		await signUp("ana@x.dev");
		const enter = (password: string) =>
			access
				.run("strictLogin", { email: "ana@x.dev", password })
				.then(() => "in", nameOf);
		expect(await enter("wrong")).toBe(REFUSED);
		expect(await enter(PASSWORD)).toBe("EmailNotVerified");
		await finish(await ask("ana@x.dev"));
		expect(await enter(PASSWORD)).toBe("in");
	});
});

describe("access: { verified: true }", () => {
	const AUTH = {
		jwt: { secret: { env: "AFORA_VERIFY_TEST_SECRET" } },
		verified: { repository: "Users" },
	} as const;
	function served(
		built: Built,
		auth: HttpOptions["auth"] | null = AUTH,
		principal?: Principal,
	) {
		const { Api } = built.App.outputs;
		const table = compileRoutes(
			Api.operations,
			{
				...(auth ? { auth } : {}),
				docs: { path: "/openapi.json", info: { title: "x", version: "1" } },
			},
			{ output: { name: "Api", statuses: Api.statuses } },
			{
				source: "test",
				repositories: { ...built.App.repositories },
				...(principal ? { authenticator: () => principal } : {}),
			},
		);
		const route = table.routes.find(({ path }) => path.endsWith("/paid"));
		const call = async (bearer?: string) => {
			if (!route) throw new Error("no route");
			const result = await route.handle({
				param: () => undefined,
				query: () => ({}),
				header: (name) =>
					name === "content-type"
						? "application/json"
						: name === "authorization" && bearer
							? `Bearer ${bearer}`
							: undefined,
				text: () => "{}",
			});
			return { status: result.status, json: JSON.parse(result.body ?? "null") };
		};
		return {
			call,
			document: () => JSON.parse(table.docs?.handle().body ?? "") as Document,
		};
	}

	test("is a 403 with its own name before the verification, and runs after it, with the same token (#667)", async () => {
		const built = build();
		const { call } = served(built);
		await built.signUp("ana@x.dev");
		const { token } = await built.access.run("login", {
			email: "ana@x.dev",
			password: PASSWORD,
		});
		expect((await call()).status).toBe(401);
		const before = await call(token);
		expect(before.status).toBe(403);
		expect(before.json).toMatchObject({
			title: "EmailNotVerified",
			type: "urn:afora:exception:EmailNotVerified",
		});
		await built.finish(await built.ask("ana@x.dev"));
		expect(await call(token)).toEqual({ status: 200, json: { ok: true } });
		const account = await built.App.repositories.Users.findByEmail("ana@x.dev");
		await built.App.repositories.Users.delete(account?.id as string);
		expect((await call(token)).status).toBe(403);
	});

	test("fails closed: nothing that says it, an entity without the key, a caller nobody vouches for (#667)", async () => {
		const built = build();
		expect(() => served(built, { jwt: AUTH.jwt })).toThrow(
			"nothing in test says who is",
		);
		expect(() =>
			served(built, { jwt: AUTH.jwt, verified: { repository: "Links" } }),
		).toThrow("no emailVerifiedAt");
		expect(() =>
			served(built, { jwt: AUTH.jwt, verified: { repository: "Nobody" } }),
		).toThrow("names no repository");
		const caller = { subject: "someone", scopes: [] };
		const statusOf = async (principal: object) =>
			(await served(built, null, principal as Principal).call()).status;
		expect(await statusOf(caller)).toBe(403);
		expect(await statusOf({ ...caller, emailVerified: "yes" })).toBe(403);
		expect(await statusOf({ ...caller, claims: { emailVerified: true } })).toBe(
			403,
		);
		expect(await statusOf({ ...caller, emailVerified: true })).toBe(200);
		// The store has the last word over what an authenticator says.
		expect(
			(
				await served(
					built,
					{ verified: AUTH.verified },
					{ ...caller, emailVerified: true },
				).call()
			).status,
		).toBe(403);
		// Any other output asks the same of who it is given.
		const operation = built.App.outputs.Api.operations.find(
			({ name }) => name === "paid",
		);
		expect(
			await operation?.invoke({}, { principal: caller }).catch(nameOf),
		).toBe("EmailNotVerified");
	});

	test("is in describe and in the OpenAPI document (#667)", async () => {
		const built = build();
		const { document } = served(built);
		expect(JSON.stringify(built.App.describe())).toContain('"verified":true');
		const { paths } = document();
		const path = Object.keys(paths).find((key) => key.endsWith("/paid"));
		expect(JSON.stringify(paths[path as string])).toContain("EmailNotVerified");
	});

	test("is only ever true, and for a caller (#667)", () => {
		const declare = (access: object) => () =>
			useCaseOf({
				name: "X",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
				access: access as never,
				steps: [{ return: { ok: true } }],
			});
		expect(declare({ verified: false })).toThrow("access.verified to be true");
		expect(declare({ public: true, verified: true })).toThrow("leaves no room");
		expect(new EmailNotVerified({ source: "x" }).name).toBe("EmailNotVerified");
	});
});

describe("the key emailVerifiedAt", () => {
	test("is absent from an entity that does not ask for it, and a stored row without it keeps working (#667)", async () => {
		class Plain extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Plain", plugins: (ctx) => [ctx.authenticatable] },
		) {}
		expect(Object.keys(Plain.blueprint.properties)).not.toContain(
			"emailVerifiedAt",
		);
		const { signUp, App, verifiedAt } = build();
		const { id } = await signUp("ana@x.dev");
		const row = await App.repositories.Users.findById(id);
		expect(row?.toJSON()).not.toHaveProperty("emailVerifiedAt");
		expect(row?.isEmailVerified).toBe(false);
		expect(await verifiedAt(id)).toBeUndefined();
	});

	test("no input gives it, and nothing else opens it or the email (#667)", async () => {
		const { Users, App, signUp } = build();
		for (const declare of [
			() => ctx.register(Users, { values: { sessionVersion: 0 } }),
			() => ctx.create(Users, { values: { sessionVersion: 0 } }),
		]) {
			expect(declare).toThrow(UseCaseUnavailable);
			expect(declare).toThrow('omit: ["emailVerifiedAt"]');
		}
		expect(
			() =>
				class extends entityOf(
					blueprintOf(() => ({})),
					{
						name: "Open",
						change: ["emailVerifiedAt"] as never,
						plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
					},
				) {},
		).toThrow("cannot be in the change list");
		const { id } = await signUp("ana@x.dev");
		for (const set of [
			{ emailVerifiedAt: "2027-01-01T00:00:00Z" },
			{ email: "eva@x.dev" },
		]) {
			expect(
				await App.repositories.Users.patch(id, set as never).catch(nameOf),
			).toBe("InvalidRepositoryPatch");
		}
	});

	test("an entity that is not versioned is refused where the account is written (#667)", () => {
		const Users = repositoryOf({
			entity: userOf(false),
			actions: ["findById", "findByEmail", "patch", "update"],
		});
		const Links = repositoryOf({ entity: Link, actions: linkActions });
		expect(() => ctx.emailVerifyFinish(Users, { links: Links })).toThrow(
			"versioned: true",
		);
	});

	test("an entity whose email an input may change is refused (#667)", () => {
		class Open extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Open",
				change: ["email"] as never,
				plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
			},
		) {}
		const Opens = repositoryOf({
			entity: Open,
			actions: ["findByEmail", "patch"],
			provider: inMemoryProvider(),
		});
		expect(() => ctx.login(Opens, { verified: true })).toThrow(
			"use changeEmail",
		);
		expect(() => ctx.emailVerifyStart(Opens, { job: "x", attempts })).toThrow(
			"use changeEmail",
		);
	});
});
