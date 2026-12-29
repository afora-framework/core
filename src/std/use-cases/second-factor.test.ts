import { afterEach, describe, expect, test } from "bun:test";
import type { RepositoryContext } from "../../adapters";
import {
	compileRoutes,
	type HttpOptions,
	type HttpRequest,
	jwtOf,
	sinkOf,
	statusOf,
} from "../../adapters";
import { stepOf, totpOf } from "../../core/auth/totp";
import { aesGcmCipher } from "../../experimental";
import {
	type AnyRepository,
	applicationOf,
	blueprintOf,
	commandOf,
	configure,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	memoryTracer,
	outputOf,
	type RecordEffects,
	RepositoryConcurrencyConflict,
	repositoryOf,
	resetRuntime,
	StdUseCases,
	serviceOf,
	toOpenAPI,
	useCaseOf,
} from "../../index";
import { manualClock } from "../../testing/index";
import { Delivery, deliveriesOf } from "../delivery";

// #668: with a second factor on, a password signs in to nothing. What the
// steps refuse is most of the file.

const named = { env: "AFORA_SECOND_FACTOR_TEST_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";
const ctx = StdUseCases.context;
const PASSWORD = "S3nha!forte";
const OTHER = "0utra!Senha";
const WRONG = "Err4da!senha";
const owner = { key: "id", context: "userId" } as const;
const access = { context: { userId: "subject" } } as const;
const attempts = { max: 5, window: { minutes: 15 } } as const;
const token = {
	secret: named,
	expiresIn: 600,
	scopes: ["read"],
	versionFrom: "sessionVersion",
	refresh: { expiresIn: 86_400 },
} as const;
const { versionFrom: _version, ...plainToken } = token;

/** New classes each time: what signs in to an entity is known by its class. */
function declare(
	provider = inMemoryProvider(),
	encrypted: readonly ("secret" | "pending")[] = [],
) {
	class Member extends entityOf(
		blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
		{
			name: "Member",
			versioned: true,
			change: ["sessionVersion"],
			sensitive: ["sessionVersion"],
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {}
	class Factor extends entityOf(
		blueprintOf(() => ({})),
		{
			name: "Factor",
			versioned: true,
			plugins: (ctx) => [ctx.secondFactor],
			encrypted,
		},
	) {}
	class Device extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Device", plugins: (ctx) => [ctx.session] },
	) {}
	const Members = repositoryOf({
		entity: Member,
		provider,
		actions: [
			"findById",
			"findByEmail",
			"create",
			"update",
			"increment",
			"delete",
		],
	});
	const Factors = repositoryOf({
		entity: Factor,
		provider,
		actions: ["findBySubject", "findByChallenge", "create", "update"],
	});
	const Devices = repositoryOf({
		entity: Device,
		provider,
		actions: ["create", "findById", "increment", "delete", "findMany"],
	});
	return { Members, Factors, Devices, provider };
}

type Served = Parameters<typeof compileRoutes>;
const capture = sinkOf<
	{ readonly operations: Served[0]; readonly context: Served[2] },
	{ readonly auth?: unknown }
>({
	name: "capture",
	build: (operations, _options, context) => ({ operations, context }),
});

function build({
	max = 5,
	provider,
	encrypted,
}: {
	readonly max?: number;
	readonly encrypted?: readonly ("secret" | "pending")[];
	readonly provider?: ReturnType<typeof inMemoryProvider>;
} = {}) {
	const clock = manualClock("2027-01-01T09:00:00Z");
	configure({ clock });
	const { Members, Factors, Devices } = declare(provider, encrypted);
	const tries = { ...attempts, max };
	const mine = { factors: Factors, attempts: tries, owner, access };
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			register: ctx.register(Members, { values: { sessionVersion: 0 } }),
			login: ctx.login(Members, {
				token,
				sessions: Devices,
				factors: Factors,
				route: {
					method: "post",
					path: "/login",
					setCookie: { refreshToken: { name: "rid" } },
				},
			}),
			verify: ctx.loginVerify(Members, {
				token,
				sessions: Devices,
				factors: Factors,
				attempts: tries,
				route: { method: "post", path: "/login/verify" },
			}),
			refresh: ctx.refresh(Members, { token, sessions: Devices }),
			changePassword: ctx.changePassword(Members, { owner, token, access }),
			start: ctx.totpStart(Members, { ...mine, issuer: "Shop" }),
			confirm: ctx.totpConfirm(Members, mine),
			stop: ctx.totpStop(Members, mine),
			recovery: ctx.totpRecovery(Members, mine),
		}),
	});
	const codeOf = (secret: string, away = 0) =>
		totpOf(secret, stepOf(clock.now()) + away);
	const as = (id: unknown) => ({ context: { userId: id as string } });
	const signUp = async (email = "ana@x.dev") => {
		const { item } = await Auth.run("register", { email, password: PASSWORD });
		return { id: item.id, email };
	};
	const enrol = async (email?: string) => {
		const account = await signUp(email);
		const { id } = account;
		const { secret } = await Auth.run(
			"start",
			{ id, currentPassword: PASSWORD },
			as(id),
		);
		const { recoveryCodes } = await Auth.run(
			"confirm",
			{ id, code: await codeOf(secret) },
			as(id),
		);
		// The code of the confirmation is used.
		clock.advance({ seconds: 30 });
		return { ...account, secret, recoveryCodes: [...recoveryCodes] };
	};
	const challengeOf = async (email = "ana@x.dev") => {
		const { challenge } = await Auth.run("login", {
			email,
			password: PASSWORD,
		});
		return challenge as string;
	};
	return {
		Auth,
		Members,
		Factors,
		Devices,
		clock,
		as,
		codeOf,
		signUp,
		enrol,
		challengeOf,
	};
}

const refused = { name: "UseCaseInvalidCredentials" };
const kept = (ends: readonly PromiseSettledResult<unknown>[]) =>
	ends.filter(({ status }) => status === "fulfilled").length;
afterEach(() => resetRuntime());

/** An operation only a sign-in with a second factor runs. */
class Guarded extends useCaseOf({
	name: "Guarded",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ done: ctx.boolean })),
	access: { secondFactor: true },
}) {
	override async execute() {
		return { done: true };
	}
}
const [guarded] = outputOf({
	name: "Guarded",
	commands: [commandOf({ name: "Only", useCases: { run: Guarded } })],
}).operations;

/** Whether the caller `jwt` reads in `token` runs the guarded operation: `true`, or the name of the refusal. */
const passes = async (token: string | undefined): Promise<true | string> => {
	const principal = await jwtOf({ secret: named }).verify(token ?? "");
	return (guarded as NonNullable<typeof guarded>)
		.invoke({}, { principal })
		.then(
			() => true as const,
			(error: Error) => error.name,
		);
};
const REFUSED = "SecondFactorRequired";

test("the secrets of an entity that lists them in encrypted are stored encrypted, and the second factor works as before (#197)", async () => {
	configure({
		cipher: aesGcmCipher({
			keys: { a: Buffer.from(new Uint8Array(32).fill(7)).toString("base64") },
			current: "a",
		}),
	});
	const provider = inMemoryProvider();
	const { Auth, Factors, as, codeOf, signUp, enrol, challengeOf } = build({
		provider,
		encrypted: ["secret", "pending"],
	});
	const { context } = Factors as unknown as { context: RepositoryContext };
	const rows = () => provider.findMany(context);
	const { id, secret, recoveryCodes } = await enrol();
	const [row] = await rows();
	expect(row?.secret).toMatch(/^afora:enc:1:a:/);
	expect(JSON.stringify(row)).not.toContain(secret);
	await Auth.run("verify", {
		challenge: await challengeOf(),
		code: await codeOf(secret),
	});
	await Auth.run("verify", {
		challenge: await challengeOf(),
		code: recoveryCodes[0] as string,
	});
	await Auth.run(
		"stop",
		{ id, currentPassword: PASSWORD, code: recoveryCodes[1] as string },
		as(id),
	);
	expect((await rows())[0]?.secret).toBeUndefined();

	const eva = await signUp("eva@x.dev");
	const { secret: pending } = await Auth.run(
		"start",
		{ id: eva.id, currentPassword: PASSWORD },
		as(eva.id),
	);
	const waiting = (await rows()).find(({ subject }) => subject === eva.id);
	expect(waiting?.pending).toMatch(/^afora:enc:1:a:/);
	expect(JSON.stringify(await rows())).not.toContain(pending);
});

describe("a sign-in with a second factor (#668)", () => {
	test("login answers a challenge and nothing else, and the second step the session (#668)", async () => {
		const { Auth, Devices, enrol, codeOf } = build();
		const { id, email, secret } = await enrol();
		const first = await Auth.run("login", { email, password: PASSWORD });
		expect(Object.keys(JSON.parse(JSON.stringify(first)))).toEqual([
			"challenge",
		]);
		expect(await Devices.findMany()).toHaveLength(0);
		const second = await Auth.run("verify", {
			challenge: first.challenge as string,
			code: await codeOf(secret),
		});
		expect(second.item.id).toBe(id);
		expect(await Devices.findMany()).toHaveLength(1);
		const next = await Auth.run("refresh", {
			refreshToken: second.refreshToken,
		});
		expect(next.token).toBeString();
	});

	test("an account with it off, or not confirmed yet, signs in with the password (#668)", async () => {
		const { Auth, signUp, as } = build();
		const { id, email } = await signUp();
		const before = await Auth.run("login", { email, password: PASSWORD });
		expect(before.token).toBeString();
		expect(before.item?.id).toBe(id);
		expect(before.challenge).toBeUndefined();
		await Auth.run("start", { id, currentPassword: PASSWORD }, as(id));
		const waiting = await Auth.run("login", { email, password: PASSWORD });
		expect(waiting.token).toBeString();
	});

	test("a wrong password gets no challenge, and a challenge is no token (#668)", async () => {
		const { Auth, enrol, challengeOf } = build();
		const { email } = await enrol();
		await expect(
			Auth.run("login", { email, password: WRONG }),
		).rejects.toMatchObject(refused);
		const challenge = await challengeOf();
		await expect(
			Auth.run("refresh", { refreshToken: challenge }),
		).rejects.toThrow();
		await expect(jwtOf({ secret: named }).verify(challenge)).rejects.toThrow();
	});

	test("a challenge is used once, also by calls at once with other codes (#668)", async () => {
		const { Auth, Devices, enrol, challengeOf, codeOf } = build();
		const { secret, recoveryCodes } = await enrol();
		const [one = "", two = "", three = ""] = recoveryCodes;
		const challenge = await challengeOf();
		const ends = await Promise.allSettled([
			Auth.run("verify", { challenge, code: await codeOf(secret) }),
			Auth.run("verify", { challenge, code: one }),
			Auth.run("verify", { challenge, code: two }),
		]);
		expect(kept(ends)).toBe(1);
		expect(await Devices.findMany()).toHaveLength(1);
		await expect(
			Auth.run("verify", { challenge, code: three }),
		).rejects.toMatchObject(refused);
	});

	test("a challenge ends in five minutes, and by a newer one (#668)", async () => {
		const { Auth, clock, enrol, challengeOf, codeOf } = build();
		const { secret } = await enrol();
		const old = await challengeOf();
		const late = await challengeOf();
		await expect(
			Auth.run("verify", { challenge: old, code: await codeOf(secret) }),
		).rejects.toMatchObject(refused);
		clock.advance({ minutes: 5 });
		await expect(
			Auth.run("verify", { challenge: late, code: await codeOf(secret) }),
		).rejects.toMatchObject(refused);
	});

	test.each(["password", "email", "sessionVersion", "delete"] as const)(
		"a challenge given before a change of the account opens nothing: %s (#668)",
		async (change) => {
			const { Auth, Members, enrol, challengeOf, codeOf, as } = build();
			const { id, secret } = await enrol();
			const challenge = await challengeOf();
			if (change === "password") {
				await Auth.run(
					"changePassword",
					{ id, currentPassword: PASSWORD, password: OTHER },
					as(id),
				);
			} else if (change === "email") {
				const member = await Members.findById(id);
				if (!member) throw new Error("no member");
				(member as unknown as { set(key: string, value: string): void }).set(
					"email",
					"eva@x.dev",
				);
				await Members.update(member);
			} else if (change === "delete") {
				await Members.delete(id);
			} else {
				await Members.increment(id, { sessionVersion: 1 });
			}
			await expect(
				Auth.run("verify", { challenge, code: await codeOf(secret) }),
			).rejects.toMatchObject(refused);
		},
	);

	test("a code is used once, with a step to each side (#668)", async () => {
		const { Auth, clock, enrol, challengeOf, codeOf } = build();
		const { secret } = await enrol();
		const enter = async (code: string) =>
			Auth.run("verify", { challenge: await challengeOf(), code });
		const code = await codeOf(secret);
		await enter(code);
		await expect(enter(code)).rejects.toMatchObject(refused);
		clock.advance({ seconds: 90 });
		for (const away of [-2, 2]) {
			await expect(enter(await codeOf(secret, away))).rejects.toMatchObject(
				refused,
			);
		}
		const next = await codeOf(secret, 1);
		await enter(`${next.slice(0, 3)} ${next.slice(3)}`);
		// Of a step before the last used.
		await expect(enter(await codeOf(secret))).rejects.toMatchObject(refused);
	});

	test("wrong codes are counted by account, and only with a challenge (#668)", async () => {
		const { Auth, clock, enrol, challengeOf, codeOf } = build({ max: 3 });
		const { secret, recoveryCodes } = await enrol();
		for (let call = 0; call < 10; call++) {
			await expect(
				Auth.run("verify", { challenge: "x".repeat(43), code: "000000" }),
			).rejects.toMatchObject(refused);
		}
		const enter = async (code: string) =>
			Auth.run("verify", { challenge: await challengeOf(), code });
		// A new challenge does not start the count again.
		for (let call = 0; call < 3; call++) {
			await expect(enter("nope")).rejects.toMatchObject(refused);
		}
		for (const code of [await codeOf(secret), recoveryCodes[0] ?? ""]) {
			await expect(enter(code)).rejects.toMatchObject({
				name: "UseCaseLimitReached",
			});
		}
		clock.advance({ minutes: 15 });
		await enter(await codeOf(secret));
	});
});

test("twelve right passwords at once: each gets a challenge or a 409, and the last given works (#668)", async () => {
	const { Auth, enrol, codeOf, challengeOf } = build();
	const { email, secret } = await enrol();
	const ends = await Promise.allSettled(
		Array.from({ length: 12 }, () =>
			Auth.run("login", { email, password: PASSWORD }),
		),
	);
	for (const end of ends) {
		if (end.status === "rejected") {
			expect(end.reason.name).toBe("RepositoryConcurrencyConflict");
			expect(statusOf(end.reason)).toBe(409);
		} else expect(end.value.challenge).toBeString();
	}
	expect(kept(ends)).toBeGreaterThan(0);
	await Auth.run("verify", {
		challenge: await challengeOf(),
		code: await codeOf(secret),
	});
});

test("a write that never comes first is a 409 the caller may repeat (#668)", async () => {
	const base = inMemoryProvider();
	let busy = false;
	const provider = {
		...base,
		update: async (...args: Parameters<typeof base.update>) => {
			if (busy) {
				throw new RepositoryConcurrencyConflict({
					source: "Factors",
					details: { id: "1", expected: 1 },
				});
			}
			return base.update(...args);
		},
	} as typeof base;
	const { Auth, enrol } = build({ provider });
	const { email } = await enrol();
	busy = true;
	await expect(
		Auth.run("login", { email, password: PASSWORD }),
	).rejects.toMatchObject({ name: "RepositoryConcurrencyConflict" });
	busy = false;
	const { challenge } = await Auth.run("login", { email, password: PASSWORD });
	expect(challenge).toBeString();
});

describe("a notice of a change (#668)", () => {
	test("goes out once when it is turned on, replaced or off, and not at a sign-in (#668)", async () => {
		const clock = manualClock("2027-01-01T09:00:00Z");
		configure({ clock });
		class Client extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Client", plugins: (ctx) => [ctx.authenticatable] },
		) {}
		class Factor extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Factor",
				versioned: true,
				plugins: (ctx) => [ctx.secondFactor],
				emits: () => [FactorChanged],
			},
		) {
			protected override onSet(): RecordEffects<Factor> {
				return { confirmedAt: () => this.emit(FactorChanged) };
			}
		}
		const FactorChanged: EventDefinition = eventOf("changed", Factor);
		const Clients = repositoryOf({
			entity: Client,
			actions: ["findById", "findByEmail", "create"],
		});
		const Factors = repositoryOf({
			entity: Factor,
			actions: ["findBySubject", "findByChallenge", "create", "update"],
		});
		const Deliveries = deliveriesOf();
		const sent: { readonly to: string; readonly text: string }[] = [];
		const Mail = serviceOf<{
			send(message: {
				readonly to: string;
				readonly text: string;
			}): Promise<unknown>;
		}>("mail");
		class TellOwner extends useCaseOf({
			name: "TellOwner",
			blueprint: blueprintOf((ctx) => ({
				clientId: ctx.id,
				confirmedAt: ctx.optional.dateTime,
			})),
			response: blueprintOf((ctx) => ({ done: ctx.boolean })),
			dependencies: { clients: Clients, mail: Mail },
		}) {
			override async execute({
				clients = this.dependencies.clients,
				mail = this.dependencies.mail,
			} = {}) {
				const client = await clients.findById(this.input.clientId);
				if (client) {
					const text = this.input.confirmedAt ? "on" : "off";
					await mail.send({ to: client.email, text });
				}
				return { done: true };
			}
		}
		const mine = { factors: Factors, attempts, owner };
		const SignIn = commandOf({
			name: "SignIn",
			transaction: true,
			useCases: (ctx) => ({
				register: ctx.register(Clients),
				login: ctx.login(Clients, { factors: Factors }),
				verify: ctx.loginVerify(Clients, { factors: Factors, attempts }),
				start: ctx.totpStart(Clients, { ...mine, issuer: "Acme" }),
				confirm: ctx.totpConfirm(Clients, mine),
				stop: ctx.totpStop(Clients, mine),
			}),
		});
		const App = applicationOf({
			name: "App",
			provider: inMemoryProvider(),
			entities: { Client, Factor, Delivery },
			repositories: { Clients, Factors, Deliveries },
			commands: {
				SignIn,
				Notices: commandOf({ name: "Notices", useCases: { tell: TellOwner } }),
			},
			services: {
				mail: () => ({
					send: async (message: (typeof sent)[number]) => sent.push(message),
				}),
			},
			delivery: { repository: Deliveries },
			subscriptions: {
				tellOfFactor: {
					on: "Factor.changed",
					run: "Notices.tell",
					input: {
						clientId: "$event.subject",
						confirmedAt: "$event.confirmedAt",
					},
				},
			},
			runtime: { clock },
		});
		const { run } = App.commands.SignIn;
		const told = async () => {
			await App.deliveries.drain();
			return sent.splice(0);
		};
		const ana = { email: "ana@x.dev", password: PASSWORD };
		const { item } = await run("register", ana);
		const own = { context: { userId: item.id } };
		const input = { id: item.id, currentPassword: PASSWORD };
		const codeOf = (secret: string) => {
			clock.advance({ seconds: 30 });
			return totpOf(secret, stepOf(clock.now()));
		};
		const { secret } = await run("start", input, own);
		expect(await told()).toEqual([]);
		await run("confirm", { id: item.id, code: await codeOf(secret) }, own);
		expect(await told()).toEqual([{ to: ana.email, text: "on" }]);
		const { challenge = "" } = await run("login", ana);
		await run("verify", { challenge, code: await codeOf(secret) });
		expect(await told()).toEqual([]);
		const code = await codeOf(secret);
		const next = await run("start", { ...input, code }, own);
		await run("confirm", { id: item.id, code: await codeOf(next.secret) }, own);
		expect(await told()).toEqual([{ to: ana.email, text: "on" }]);
		await run("stop", { ...input, code: await codeOf(next.secret) }, own);
		expect(await told()).toEqual([{ to: ana.email, text: "off" }]);
	});
});

describe("recovery codes (#668)", () => {
	test("each signs in once, however it is written, to its account alone (#668)", async () => {
		const { Auth, enrol, challengeOf } = build();
		const { recoveryCodes } = await enrol();
		await enrol("eva@x.dev");
		expect(new Set(recoveryCodes).size).toBe(10);
		const [one = "", two = ""] = recoveryCodes;
		expect(one).toMatch(/^([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/);
		await Auth.run("verify", {
			challenge: await challengeOf(),
			code: one.toLowerCase().replaceAll("-", " "),
		});
		await expect(
			Auth.run("verify", { challenge: await challengeOf(), code: one }),
		).rejects.toMatchObject(refused);
		await expect(
			Auth.run("verify", {
				challenge: await challengeOf("eva@x.dev"),
				code: two,
			}),
		).rejects.toMatchObject(refused);
	});

	test("new ones replace all the ones before, given the password and a code (#668)", async () => {
		const { Auth, enrol, challengeOf, as } = build();
		const { id, recoveryCodes } = await enrol();
		const [one = "", two = ""] = recoveryCodes;
		for (const [currentPassword, code] of [
			[WRONG, one],
			[PASSWORD, "000"],
		] as const) {
			await expect(
				Auth.run("recovery", { id, currentPassword, code }, as(id)),
			).rejects.toMatchObject(refused);
		}
		const next = await Auth.run(
			"recovery",
			{ id, currentPassword: PASSWORD, code: one },
			as(id),
		);
		expect(next.recoveryCodes).toHaveLength(10);
		await expect(
			Auth.run("verify", { challenge: await challengeOf(), code: two }),
		).rejects.toMatchObject(refused);
		await Auth.run("verify", {
			challenge: await challengeOf(),
			code: next.recoveryCodes[0] ?? "",
		});
	});
});

describe("turning it on and off (#668)", () => {
	test("needs the password, and a code of the new secret in fifteen minutes (#668)", async () => {
		const { Auth, clock, signUp, codeOf, as } = build();
		const { id } = await signUp();
		await expect(
			Auth.run("start", { id, currentPassword: WRONG }, as(id)),
		).rejects.toMatchObject(refused);
		await expect(
			Auth.run("confirm", { id, code: "000000" }, as(id)),
		).rejects.toMatchObject(refused);
		const { secret, uri } = await Auth.run(
			"start",
			{ id, currentPassword: PASSWORD },
			as(id),
		);
		expect(uri).toStartWith(`otpauth://totp/Shop:ana%40x.dev?secret=${secret}`);
		clock.advance({ minutes: 15 });
		await expect(
			Auth.run("confirm", { id, code: await codeOf(secret) }, as(id)),
		).rejects.toMatchObject(refused);
	});

	test("a secret asked for with the password before is not confirmed after a new one (#668)", async () => {
		const { Auth, signUp, codeOf, as } = build();
		const { id, email } = await signUp();
		const { secret } = await Auth.run(
			"start",
			{ id, currentPassword: PASSWORD },
			as(id),
		);
		await Auth.run(
			"changePassword",
			{ id, currentPassword: PASSWORD, password: OTHER },
			as(id),
		);
		await expect(
			Auth.run("confirm", { id, code: await codeOf(secret) }, as(id)),
		).rejects.toMatchObject(refused);
		const { token } = await Auth.run("login", { email, password: OTHER });
		expect(token).toBeString();
	});

	test("another one needs a code of the one that is on, which stays until confirmed (#668)", async () => {
		const { Auth, clock, enrol, challengeOf, codeOf, as } = build();
		const { id, secret, recoveryCodes } = await enrol();
		const enter = async (code: string) =>
			Auth.run("verify", { challenge: await challengeOf(), code });
		for (const code of [undefined, "000"]) {
			await expect(
				Auth.run("start", { id, currentPassword: PASSWORD, code }, as(id)),
			).rejects.toMatchObject(refused);
		}
		const next = await Auth.run(
			"start",
			{ id, currentPassword: PASSWORD, code: await codeOf(secret) },
			as(id),
		);
		clock.advance({ seconds: 30 });
		await enter(await codeOf(secret));
		await Auth.run("confirm", { id, code: await codeOf(next.secret) }, as(id));
		clock.advance({ seconds: 30 });
		for (const code of [await codeOf(secret), recoveryCodes[0] ?? ""]) {
			await expect(enter(code)).rejects.toMatchObject(refused);
		}
		await enter(await codeOf(next.secret));
	});

	test("off needs the password and a code, and cancels a challenge (#668)", async () => {
		const { Auth, enrol, challengeOf, codeOf, as } = build();
		const { id, email, secret, recoveryCodes } = await enrol();
		const challenge = await challengeOf();
		for (const [currentPassword, code] of [
			[WRONG, await codeOf(secret)],
			[PASSWORD, "000"],
		] as const) {
			await expect(
				Auth.run("stop", { id, currentPassword, code }, as(id)),
			).rejects.toMatchObject(refused);
		}
		await Auth.run(
			"stop",
			{ id, currentPassword: PASSWORD, code: await codeOf(secret) },
			as(id),
		);
		await expect(
			Auth.run("verify", { challenge, code: recoveryCodes[0] ?? "" }),
		).rejects.toMatchObject(refused);
		const { token } = await Auth.run("login", { email, password: PASSWORD });
		expect(token).toBeString();
	});

	test("reaches the account of the caller alone (#668)", async () => {
		const { Auth, enrol, signUp, codeOf, as } = build();
		const { id, secret } = await enrol();
		const eva = await signUp("eva@x.dev");
		const code = await codeOf(secret);
		const absent = { name: "UseCaseEntityNotFound" };
		for (const op of ["start", "stop", "recovery"] as const) {
			await expect(
				Auth.run(op, { id, currentPassword: PASSWORD, code }, as(eva.id)),
			).rejects.toMatchObject(absent);
		}
		await expect(
			Auth.run("confirm", { id, code }, as(eva.id)),
		).rejects.toMatchObject(absent);
	});

	test("a code used by calls at once does one thing (#668)", async () => {
		const { Auth, enrol, codeOf, as } = build();
		const { id, secret } = await enrol();
		const input = {
			id,
			currentPassword: PASSWORD,
			code: await codeOf(secret),
		};
		const ends = await Promise.allSettled([
			Auth.run("recovery", input, as(id)),
			Auth.run("recovery", input, as(id)),
			Auth.run("stop", input, as(id)),
		]);
		expect(kept(ends)).toBe(1);
	});
});

describe("what it shows and stores (#668)", () => {
	test("no secret in a log, a span, a description or the row as JSON (#668)", async () => {
		const { Auth, Members, Factors, Devices, clock, enrol, codeOf, as } =
			build();
		const { id, email, secret, recoveryCodes } = await enrol();
		const lines: unknown[] = [];
		const write = (line: unknown) => {
			lines.push(line);
		};
		const tracer = memoryTracer();
		const App = applicationOf({
			name: "App",
			entities: {
				Member: Members.entity,
				Factor: Factors.entity,
				Device: Devices.entity,
			},
			repositories: { Members, Factors, Devices },
			commands: { Auth },
			log: { level: "debug", providers: [{ write }] },
			trace: tracer,
			runtime: { clock },
		});
		const { run } = App.commands.Auth;
		const password = PASSWORD;
		const { challenge = "" } = await run("login", { email, password });
		const failure = await run("verify", { challenge, code: "123" }).catch(
			(error) => error,
		);
		const row = await App.repositories.Factors.findBySubject(id);
		expect(row?.isOn).toBeTrue();
		expect(row?.confirmedAt).toBeString();
		// Before the second step, so that the digest is that of the challenge.
		const stored = JSON.stringify([row?.recovery, row?.challenge]);
		const code = await codeOf(secret);
		await run("verify", { challenge, code });
		const next = await run(
			"start",
			{ id, currentPassword: password, code: recoveryCodes[0] },
			as(id),
		);
		const again = await run(
			"confirm",
			{ id, code: await codeOf(next.secret) },
			as(id),
		);
		expect(tracer.spans.length).toBeGreaterThan(0);
		const shown = [
			Bun.inspect(tracer.spans, { depth: 20 }),
			Bun.inspect(lines, { depth: 20 }),
			JSON.stringify(App.describe()),
			JSON.stringify(row),
			Bun.inspect(failure),
		];
		const codes = [...recoveryCodes, ...again.recoveryCodes];
		for (const text of [secret, next.secret, challenge, ...codes]) {
			for (const line of shown) expect(line).not.toContain(text);
		}
		for (const text of [challenge, ...recoveryCodes]) {
			expect(stored).not.toContain(text.replaceAll("-", ""));
		}
	});

	test("the answer of HTTP has the challenge alone, and sets no cookie (#668)", async () => {
		const { Auth, enrol, signUp, codeOf } = build();
		const { email, secret } = await enrol();
		const Api = outputOf({
			name: "Api",
			commands: [Auth],
			pipe: [capture({})],
		});
		const { operations, context } = Api.build();
		const { routes } = compileRoutes(
			operations,
			{ auth: { jwt: { secret: named } } } as HttpOptions,
			context,
			{ source: "capture" },
		);
		const post = async (path: string, body: unknown) => {
			const route = routes.find((each) => each.path === path);
			const sent = await route?.handle({
				param: () => undefined,
				query: () => ({}) as never,
				header: (name) =>
					name === "content-type" ? "application/json" : undefined,
				text: () => JSON.stringify(body),
			} as HttpRequest);
			return {
				status: sent?.status,
				cookies: sent?.cookies ?? [],
				json: JSON.parse(String(sent?.body)),
			};
		};
		const first = await post("/login", { email, password: PASSWORD });
		expect(first.status).toBe(200);
		expect(Object.keys(first.json)).toEqual(["challenge"]);
		expect(first.cookies).toEqual([]);
		const other = await signUp("eva@x.dev");
		const open = await post("/login", {
			email: other.email,
			password: PASSWORD,
		});
		expect(open.cookies).toHaveLength(1);
		expect(Object.keys(open.json)).toEqual(["item", "token"]);
		const second = await post("/login/verify", {
			challenge: first.json.challenge,
			code: await codeOf(secret),
		});
		expect(second.status).toBe(200);
		expect(second.json.token.split(".")).toHaveLength(3);
	});
});

test("the schema of login has the challenge, and every key optional (#668)", () => {
	const { Members, Factors } = declare();
	const Login = ctx.login(Members, { token, factors: Factors });
	const schema = toOpenAPI(Login.response as never) as unknown as {
		readonly properties: object;
		readonly required?: readonly string[];
	};
	expect(Object.keys(schema.properties)).toEqual([
		"item",
		"token",
		"refreshToken",
		"challenge",
	]);
	expect(schema.required ?? []).toEqual([]);
});

/** An application that signs in by a link sent by email, with one account registered. */
async function byLink() {
	const clock = manualClock("2027-01-01T09:00:00Z");
	configure({ clock });
	class Member extends entityOf(
		blueprintOf((ctx) => ({ proven: ctx.optional.email })),
		{
			name: "Member",
			sensitive: ["proven"],
			change: ["proven"],
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {}
	class Link extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Link", versioned: true, plugins: (ctx) => [ctx.emailLink] },
	) {}
	const { Factors, Devices, provider } = declare();
	const Members = repositoryOf({
		entity: Member,
		actions: ["findById", "findByEmail", "create"],
	});
	const Links = repositoryOf({
		entity: Link,
		actions: ["findByEmail", "findByDigest", "create", "update"],
	});
	const Deliveries = deliveriesOf();
	const verified = "proven";
	let sent = "";
	const Mail = serviceOf<{
		send(message: { readonly text: string }): Promise<unknown>;
	}>("mail");
	const Send = ctx.emailLinkSend(Members, {
		name: "SendLink",
		links: Links,
		mail: Mail,
		url: "https://app.example/enter",
		signUp: false,
		verified,
	});
	const both = { token: plainToken, sessions: Devices, factors: Factors };
	const mine = { factors: Factors, attempts, owner };
	const Auth = commandOf({
		name: "Auth",
		transaction: true,
		useCases: (ctx) => ({
			register: ctx.register(Members, { values: { proven: "ana@x.dev" } }),
			ask: ctx.emailLinkStart(Members, { job: "sendLink" }),
			enter: ctx.emailLinkFinish(Members, {
				...both,
				links: Links,
				verified,
			}),
			verify: ctx.loginVerify(Members, { ...both, attempts }),
			start: ctx.totpStart(Members, { ...mine, issuer: "Shop" }),
			confirm: ctx.totpConfirm(Members, mine),
		}),
	});
	const App = applicationOf({
		name: "App",
		provider,
		entities: {
			Member,
			Link,
			Delivery,
			Factor: Factors.entity,
			Device: Devices.entity,
		},
		repositories: { Members, Links, Deliveries, Factors, Devices },
		useCases: { SendLink: Send },
		commands: { Auth },
		services: {
			mail: () => ({
				send: async ({ text }: { readonly text: string }) => {
					sent = text;
				},
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendLink: { run: Send } },
		runtime: { clock },
	});
	const { run } = App.commands.Auth;
	const email = "ana@x.dev";
	const { item } = await run("register", { email, password: PASSWORD });
	/** Turns the second factor on, and gives its secret. */
	const turnOn = async () => {
		const own = { context: { userId: item.id } };
		const { secret } = await run(
			"start",
			{ id: item.id, currentPassword: PASSWORD },
			own,
		);
		const code = await totpOf(secret, stepOf(clock.now()));
		await run("confirm", { id: item.id, code }, own);
		clock.advance({ seconds: 30 });
		return secret;
	};
	/** Asks for a link and enters with it. */
	const enter = async () => {
		const { browser } = await run("ask", { email });
		await App.deliveries.drain();
		const link = sent.match(/#token=([\w-]+)/)?.[1] ?? "";
		return run("enter", { token: link, browser });
	};
	return { App, clock, email, turnOn, enter };
}

describe("the other ways in (#668)", () => {
	test("a link sent by email answers a challenge too, and opens no session (#668)", async () => {
		const { App, clock, turnOn, enter } = await byLink();
		const { run } = App.commands.Auth;
		const secret = await turnOn();
		const entered = await enter();
		expect(Object.keys(JSON.parse(JSON.stringify(entered)))).toEqual([
			"challenge",
		]);
		expect(await App.repositories.Devices.findMany()).toHaveLength(0);
		const { token } = await run("verify", {
			challenge: entered.challenge ?? "",
			code: await totpOf(secret, stepOf(clock.now())),
		});
		expect(token).toBeString();
	});
});

describe("every way in goes through it (#668)", () => {
	const PASSED = /would sign in without the second factor/;

	test("a sign-in without the factors of another is refused, whichever comes first (#668)", () => {
		const a = declare();
		ctx.login(a.Members, { token, factors: a.Factors });
		expect(() => ctx.login(a.Members, { token, name: "Plain" })).toThrow(
			PASSED,
		);
		const b = declare();
		ctx.login(b.Members, { token });
		expect(() =>
			ctx.totpConfirm(b.Members, { factors: b.Factors, attempts, owner }),
		).toThrow(PASSED);
	});

	test("a link sent by email asks for the code too, or is refused (#668)", () => {
		class Member extends entityOf(
			blueprintOf((ctx) => ({ proven: ctx.optional.email })),
			{
				name: "Member",
				sensitive: ["proven"],
				plugins: (ctx) => [ctx.authenticatable],
			},
		) {}
		class Link extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Link", versioned: true, plugins: (ctx) => [ctx.emailLink] },
		) {}
		const { Factors } = declare();
		const Members = repositoryOf({
			entity: Member,
			actions: ["findById", "findByEmail"],
		});
		const Links = repositoryOf({
			entity: Link,
			actions: ["findByDigest", "update"],
		});
		const link = {
			links: Links,
			token: plainToken,
			verified: "proven",
		} as const;
		const Finish = ctx.emailLinkFinish(Members, { ...link, factors: Factors });
		expect(Object.keys(Finish.response.properties)).toContain("challenge");
		expect(() =>
			ctx.emailLinkFinish(Members, { ...link, name: "Plain" }),
		).toThrow(PASSED);
	});

	test("the token version of a challenge, and the entity of the factors, are one (#668)", () => {
		const a = declare();
		ctx.login(a.Members, { token, factors: a.Factors });
		expect(() =>
			ctx.loginVerify(a.Members, {
				token: plainToken,
				factors: a.Factors,
				attempts,
			}),
		).toThrow(/same token.versionFrom/);
		const b = declare();
		expect(() => ctx.login(b.Members, { token, factors: a.Factors })).toThrow(
			/another entity/,
		);
	});

	test("a start with no code, while a factor is on, is refused and is no try of a code (#668)", async () => {
		const { Auth, enrol, as, codeOf } = build({ max: 2 });
		const { id, secret } = await enrol();
		const input = { id, currentPassword: PASSWORD };
		for (let call = 0; call < 4; call++) {
			await expect(Auth.run("start", input, as(id))).rejects.toMatchObject(
				refused,
			);
		}
		const code = await codeOf(secret);
		const next = await Auth.run("start", { ...input, code }, as(id));
		expect(next.secret).toBeString();
	});

	test("the options are checked (#668)", () => {
		const { Members, Factors, Devices } = declare();
		class Loose extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Loose", plugins: (ctx) => [ctx.secondFactor] },
		) {}
		class Ending extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Ending",
				versioned: true,
				plugins: (ctx) => [ctx.secondFactor],
				expires: { after: { days: 1 } },
			},
		) {}
		const actions = ["findBySubject", "update"] as const;
		const given: [AnyRepository, RegExp][] = [
			[Devices, /secondFactor plugin/],
			[repositoryOf({ entity: Ending, actions: ["update"] }), /findBySubject/],
			[repositoryOf({ entity: Loose, actions }), /versioned/],
			[repositoryOf({ entity: Ending, actions }), /expires/],
		];
		for (const [factors, text] of given) {
			expect(() => ctx.login(Members, { token, factors })).toThrow(text);
		}
		for (const loose of [
			{ max: 11, window: { minutes: 15 } },
			{ max: 5, window: { minutes: 1 } },
			{ ...attempts, by: "email" },
			undefined,
		]) {
			expect(() =>
				ctx.loginVerify(Members, {
					factors: Factors,
					attempts: loose as never,
				}),
			).toThrow(/attempts/);
		}
		expect(() =>
			ctx.totpStop(Members, { factors: Factors, attempts } as never),
		).toThrow(/owner/);
		expect(() =>
			ctx.totpStart(Members, {
				factors: Factors,
				attempts,
				owner,
				issuer: "a:b",
			}),
		).toThrow(/issuer/);
	});
});

describe("what the session keeps of the second factor (#668)", () => {
	const second = async (at: ReturnType<typeof build>) => {
		const { secret, recoveryCodes, ...account } = await at.enrol();
		const given = await at.Auth.run("verify", {
			challenge: await at.challengeOf(),
			code: await at.codeOf(secret),
		});
		return { ...account, secret, recoveryCodes, given };
	};

	/** A sign-in with a second factor in an application that keeps no session. */
	const secondWithoutSessions = async (
		options: typeof plainToken | (typeof token & { readonly rotate: true }),
	) => {
		const at = build();
		const { Members, Factors } = declare();
		const mine = { factors: Factors, attempts, owner };
		const Stateless = commandOf({
			name: "Stateless",
			useCases: (ctx) => ({
				register: ctx.register(Members, { values: { sessionVersion: 0 } }),
				login: ctx.login(Members, { token: options, factors: Factors }),
				verify: ctx.loginVerify(Members, {
					token: options,
					factors: Factors,
					attempts,
				}),
				start: ctx.totpStart(Members, { ...mine, issuer: "Shop" }),
				confirm: ctx.totpConfirm(Members, mine),
				refresh: ctx.refresh(Members, { token: options }),
			}),
		});
		const email = "eva@x.dev";
		const { item } = await Stateless.run("register", {
			email,
			password: PASSWORD,
		});
		const own = at.as(item.id);
		const { secret } = await Stateless.run(
			"start",
			{ id: item.id, currentPassword: PASSWORD },
			own,
		);
		await Stateless.run(
			"confirm",
			{ id: item.id, code: await at.codeOf(secret) },
			own,
		);
		const { challenge } = await Stateless.run("login", {
			email,
			password: PASSWORD,
		});
		const given = await Stateless.run("verify", {
			challenge: challenge as string,
			// The code of the confirmation is used.
			code: await at.codeOf(secret, 1),
		});
		const refresh = (refreshToken: string | undefined) =>
			Stateless.run("refresh", { refreshToken: refreshToken as string });
		return { given, refresh };
	};

	test("loginVerify gives a session that passes, with and without sessions (#668)", async () => {
		const at = build();
		const { given, recoveryCodes } = await second(at);
		expect(await passes(given.token)).toBe(true);
		const recovered = await at.Auth.run("verify", {
			challenge: await at.challengeOf(),
			code: recoveryCodes[0] as string,
		});
		expect(await passes(recovered.token)).toBe(true);

		const stateless = await secondWithoutSessions(plainToken);
		expect(await passes(stateless.given.token)).toBe(true);
		const next = await stateless.refresh(stateless.given.refreshToken);
		expect(await passes(next.token)).toBe(true);
	});

	test.each(["sessions", "rotate"] as const)(
		"refresh keeps it: %s (#668)",
		async (mode) => {
			const at = build();
			const rotating = { ...token, rotate: true } as const;
			const signed =
				mode === "rotate" ? await secondWithoutSessions(rotating) : undefined;
			const refresh =
				signed?.refresh ??
				((given: string | undefined) =>
					at.Auth.run("refresh", { refreshToken: given as string }));
			let { refreshToken } = signed?.given ?? (await second(at)).given;
			for (let call = 0; call < 3; call++) {
				const next = await refresh(refreshToken);
				expect(await passes(next.token)).toBe(true);
				refreshToken = next.refreshToken;
			}
		},
	);

	test("an unmarked refresh token never gains it (#668)", async () => {
		const at = build();
		const { email, id } = await at.signUp();
		const before = await at.Auth.run("login", { email, password: PASSWORD });
		let { refreshToken } = before;
		expect(await passes(before.token)).toBe(REFUSED);
		const again = async () => {
			at.clock.advance({ minutes: 20 });
			const next = await at.Auth.run("refresh", {
				refreshToken: refreshToken as string,
			});
			refreshToken = next.refreshToken;
			return passes(next.token);
		};
		for (let call = 0; call < 5; call++) expect(await again()).toBe(REFUSED);
		// Turned on during the session: it stays as it was signed in.
		const { secret } = await at.Auth.run(
			"start",
			{ id, currentPassword: PASSWORD },
			at.as(id),
		);
		await at.Auth.run(
			"confirm",
			{ id, code: await at.codeOf(secret) },
			at.as(id),
		);
		for (let call = 0; call < 3; call++) expect(await again()).toBe(REFUSED);
	});

	test("turning the factor off keeps the mark until the session ends (#668)", async () => {
		const at = build();
		const { id, given, recoveryCodes } = await second(at);
		await at.Auth.run(
			"stop",
			{ id, currentPassword: PASSWORD, code: recoveryCodes[0] as string },
			at.as(id),
		);
		const next = await at.Auth.run("refresh", {
			refreshToken: given.refreshToken as string,
		});
		expect(await passes(next.token)).toBe(true);
		await at.Auth.run(
			"changePassword",
			{ id, currentPassword: PASSWORD, password: OTHER },
			at.as(id),
		);
		await expect(
			at.Auth.run("refresh", { refreshToken: next.refreshToken as string }),
		).rejects.toMatchObject(refused);
		const fresh = await at.Auth.run("login", {
			email: "ana@x.dev",
			password: OTHER,
		});
		expect(await passes(fresh.token)).toBe(REFUSED);
	});

	test("login, a link and a provider do not give it (#668)", async () => {
		const { enter, turnOn, clock, App } = await byLink();
		const linked = await enter();
		expect(await passes(linked.token)).toBe(REFUSED);
		const secret = await turnOn();
		clock.advance({ minutes: 1 });
		const { challenge, token: none } = await enter();
		expect(none).toBeUndefined();
		const { token } = await App.commands.Auth.run("verify", {
			challenge: challenge ?? "",
			code: await totpOf(secret, stepOf(clock.now())),
		});
		expect(await passes(token)).toBe(true);

		const at = build();
		const { email } = await at.signUp();
		const given = await at.Auth.run("login", { email, password: PASSWORD });
		expect(await passes(given.token)).toBe(REFUSED);
		const { email: other } = await at.enrol("eva@x.dev");
		const asked = await at.Auth.run("login", {
			email: other,
			password: PASSWORD,
		});
		expect(asked.token).toBeUndefined();
	});
});
