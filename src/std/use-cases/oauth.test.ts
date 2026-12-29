import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
	encoded,
	oidcFake,
	type Twist,
} from "../../../tests/support/oidc-fake";
import { jwtOf } from "../../adapters";
import { base64url } from "../../core/auth/jws";
import { stepOf, totpOf } from "../../core/auth/totp";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	memoryTracer,
	recordOf,
	recordPluginOf,
	repositoryOf,
	StdUseCases,
	UseCaseUnavailable,
} from "../../index";
import { manualClock } from "../../testing/index";

// #340: sign in with an identity provider. An entry door of the application:
// each way in that must stay shut has its own test, against a provider on
// this machine that follows the protocol, or does not when it is told to.

const SECRET = "a-secret-of-at-least-thirty-two-characters";
process.env.AFORA_OAUTH_TEST_SECRET = SECRET;
const token = {
	secret: { env: "AFORA_OAUTH_TEST_SECRET" },
	expiresIn: 60,
} as const;
const PASSWORD = "S3nha!forte";
const START = Date.parse("2027-01-01T09:00:00Z");
const clock = manualClock(START);
const now = () => clock.now();

const fake = await oidcFake({ now });
const other = await oidcFake({ now, alg: "ES256" });
process.env.AFORA_OAUTH_TEST_CLIENT = fake.clientSecret;
afterAll(() => {
	fake.stop();
	other.stop();
});
beforeEach(() => {
	fake.state.twist = {};
	other.state.twist = {};
	fake.asked.length = 0;
	fake.forms.length = 0;
	clock.set(START);
});

const ctx = StdUseCases.context;
const providerFor = (from = fake, page = "https://app.example/back") =>
	({
		issuer: from.url,
		clientId: from.clientId,
		clientSecret: { env: "AFORA_OAUTH_TEST_CLIENT" },
		redirectUri: page,
		allowLoopback: true,
	}) as const;

const readerOf = () =>
	class Reader extends entityOf(
		blueprintOf((ctx) => ({
			email: ctx.optional.email,
			plan: ctx.string,
		})),
		{ name: "Reader", unique: ["email"] },
	) {};
const identityOf = () =>
	class Linked extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Linked", plugins: (ctx) => [ctx.identity] },
	) {};
const identityActions = [
	"findByIdentity",
	"create",
	"delete",
	"findMany",
	"count",
] as const;

/** Readers without a password, who may sign up with a provider. */
function build(
	given: {
		readonly create?: false;
		readonly provider?: object;
		readonly transaction?: boolean;
		readonly store?: ReturnType<typeof inMemoryProvider>;
	} = {},
) {
	const provider = (given.provider ?? providerFor()) as ReturnType<
		typeof providerFor
	>;
	const Reader = readerOf();
	const Linked = identityOf();
	const Readers = repositoryOf({
		entity: Reader,
		actions: ["findById", "create", "delete", "count", "findMany"],
	});
	const Identities = repositoryOf({
		entity: Linked,
		actions: identityActions,
	});
	const tracer = memoryTracer();
	const logs: unknown[] = [];
	const Access = commandOf({
		name: "Access",
		transaction: given.transaction ?? false,
		useCases: (ctx) => ({
			start: ctx.oauthStart(Readers, { provider, token }),
			back: ctx.oauthCallback(Readers, {
				provider,
				identities: Identities,
				token,
				create: given.create ?? { values: { plan: "free" } },
			}),
		}),
	});
	const app = applicationOf({
		name: "readers",
		commands: { Access },
		entities: { Reader, Linked },
		repositories: { Readers, Identities },
		provider: given.store ?? inMemoryProvider(),
		runtime: { clock },
		trace: tracer,
		log: {
			level: "debug",
			providers: [{ write: (...line: unknown[]) => void logs.push(line) }],
		},
	});
	/** Goes to the provider as `user` and brings back what it gives. */
	const visit = async (user: object, from = fake) => {
		const { url, flow } = await app.commands.Access.run("start", {});
		return { ...from.signIn(url, { ...user }), flow, url };
	};
	const back = ({ url: _, ...input }: Record<string, string | undefined>) =>
		app.commands.Access.run("back", input as { code: string });
	return {
		app,
		Access,
		Readers,
		Identities,
		tracer,
		logs,
		visit,
		back,
		enter: async (user: object) => back(await visit(user)),
		readers: () => app.repositories.Readers.count({}),
	};
}

const refused = async (call: Promise<unknown>, name: string) => {
	const error = await call.then(
		() => undefined,
		(thrown) => thrown as Error,
	);
	expect(error?.name).toBe(name);
	return error as Error;
};
const INVALID = "UseCaseInvalidCredentials";
const FAILED = "IdentityProviderFailed";
const ana = { sub: "ana", email: "ana@example.com", email_verified: true };

describe("oauthStart (#340)", () => {
	test("gives the address with the code flow, state, nonce and PKCE S256, new each time (#340)", async () => {
		const { app } = build();
		const one = await app.commands.Access.run("start", {});
		const two = await app.commands.Access.run("start", {});
		const url = new URL(one.url);
		expect(url.origin + url.pathname).toBe(`${fake.url}/authorize`);
		const query = Object.fromEntries(url.searchParams);
		expect(query).toEqual({
			response_type: "code",
			client_id: "app",
			redirect_uri: "https://app.example/back",
			scope: "openid email",
			state: expect.stringMatching(/^[\w-]{43}$/),
			nonce: expect.stringMatching(/^[\w-]{43}$/),
			code_challenge: expect.stringMatching(/^[\w-]{43}$/),
			code_challenge_method: "S256",
		});
		const again = new URL(two.url).searchParams;
		for (const key of ["state", "nonce", "code_challenge"]) {
			expect(again.get(key)).not.toBe(query[key] as string);
		}
		// The verifier is in the cookie, and never in the address.
		const claims = JSON.parse(atob(String(one.flow.split(".")[1])));
		expect(one.url).not.toContain(claims.verifier);
	});

	test("the flow is neither an access token nor a refresh token (#340)", async () => {
		const { app } = build();
		const { flow } = await app.commands.Access.run("start", {});
		const jwt = jwtOf({ secret: SECRET });
		await refused(jwt.verify(flow), "Unauthenticated");
		await refused(
			jwt.verify(flow, { use: "refresh:Reader" }),
			"Unauthenticated",
		);
	});
});

describe("oauthCallback (#340)", () => {
	test.each(["RS256", "ES256"] as const)(
		"signs up, and signs in to the same account, with a token signed with %s (#340)",
		async (alg) => {
			const from = alg === "RS256" ? fake : other;
			const at = build({ provider: providerFor(from) });
			const first = await at.back(await at.visit(ana, from));
			expect(first.item?.email).toBe("ana@example.com");
			expect(first.item?.plan).toBe("free");
			expect(first.flow).toBe("");
			const principal = await at.app.commands.Access.run("start", {}).then(() =>
				// The clock of the application is not that of a jwt outside of it.
				JSON.parse(atob(String(first.token?.split(".")[1]))),
			);
			expect(principal.sub).toBe(first.item?.id);
			const again = await at.back(
				await at.visit({ ...ana, email: "new@example.com" }, from),
			);
			expect(again.item?.id).toBe(first.item?.id as string);
			// The email of the account stays the one it has.
			expect(again.item?.email).toBe("ana@example.com");
			expect(await at.readers()).toBe(1);
		},
	);

	test("another account of the provider is another entity (#340)", async () => {
		const at = build();
		const one = await at.enter(ana);
		const two = await at.enter({ sub: "Ana" });
		expect(two.item?.id).not.toBe(one.item?.id as string);
		expect(await at.readers()).toBe(2);
	});

	test("without create, an account that is not linked is refused, and nothing is made (#340)", async () => {
		const at = build({ create: false });
		await refused(at.enter(ana), INVALID);
		expect(await at.readers()).toBe(0);
	});

	test("an email never links: verified it is a conflict, unverified it is left out (#340)", async () => {
		const at = build();
		const mine = await at.app.repositories.Readers.create({
			email: "ana@example.com",
			plan: "gold",
		} as never);
		await refused(at.enter(ana), "UseCaseEntityConflict");
		expect(await at.app.repositories.Identities.count({})).toBe(0);
		for (const email_verified of [false, undefined, "true", 1]) {
			const { item } = await at.enter({
				sub: `someone-${String(email_verified)}`,
				email: "ana@example.com",
				email_verified,
			});
			expect(item?.id).not.toBe(mine.id);
			expect(item?.email).toBeUndefined();
		}
	});

	test("an entity that needs an email is not made without a verified one (#340)", async () => {
		class Subscriber extends entityOf(
			blueprintOf((ctx) => ({ email: ctx.email })),
			{ name: "Subscriber", unique: ["email"] },
		) {}
		const Subscribers = repositoryOf({
			entity: Subscriber,
			provider: inMemoryProvider(),
			actions: ["findById", "create", "delete", "count"],
		});
		const Identities = repositoryOf({
			entity: identityOf(),
			provider: inMemoryProvider(),
			actions: identityActions,
		});
		const provider = providerFor();
		const start = ctx.oauthStart(Subscribers, { provider, token });
		const back = ctx.oauthCallback(Subscribers, {
			provider,
			token,
			identities: Identities,
			create: true,
		});
		const enter = async (user: object) => {
			const { url, flow } = await start.run({});
			return back.run({
				...other.signIn(url, {}),
				...fake.signIn(url, {
					iat: Date.now() / 1000,
					exp: Date.now() / 1000 + 60,
					...user,
				}),
				flow,
			});
		};
		await refused(enter({ ...ana, email_verified: false }), INVALID);
		await refused(enter({ ...ana, email: "not an email" }), INVALID);
		expect(await Subscribers.count({})).toBe(0);
		expect((await enter(ana)).item.email).toBe("ana@example.com");
	});

	test("a callback without the cookie, or with another state, exchanges nothing (#340)", async () => {
		const at = build();
		const mine = await at.visit(ana);
		const theirs = await at.visit({ sub: "eva" });
		fake.asked.length = 0;
		for (const input of [
			{ ...mine, flow: undefined },
			{ ...mine, flow: "" },
			{ ...mine, flow: `${mine.flow}x` },
			{ ...mine, state: `${mine.state.slice(0, -1)}_` },
			{ ...mine, state: undefined },
			{ ...mine, code: undefined },
			// The answer of someone else, brought to the browser of another.
			{ ...theirs, flow: mine.flow },
			{ ...mine, flow: theirs.flow },
		]) {
			await refused(at.back(input), INVALID);
		}
		expect(fake.asked).toEqual([]);
		expect((await at.back(mine)).item?.email).toBe("ana@example.com");
	});

	test("a code works once, and a flow for ten minutes (#340)", async () => {
		const at = build();
		const mine = await at.visit(ana);
		await at.back(mine);
		await refused(at.back(mine), INVALID);
		const late = await at.visit(ana);
		clock.advance(600_000);
		fake.asked.length = 0;
		await refused(at.back(late), INVALID);
		expect(fake.asked).toEqual([]);
	});

	test("a code is refused with the verifier of another flow (#340)", async () => {
		const at = build();
		const mine = await at.visit(ana);
		const theirs = await at.visit({ sub: "eva" });
		await refused(at.back({ ...mine, code: theirs.code }), INVALID);
		expect(await at.readers()).toBe(0);
	});

	const wrong: Record<string, Twist> = {
		"another aud": { claims: (claims) => ({ ...claims, aud: "another" }) },
		"several aud and no azp": {
			claims: (claims) => ({ ...claims, aud: ["app", "another"] }),
		},
		"an azp of another client": {
			claims: (claims) => ({ ...claims, aud: ["app", "b"], azp: "b" }),
		},
		"another iss": {
			claims: (claims) => ({ ...claims, iss: "https://evil.example" }),
		},
		"another nonce": { claims: (claims) => ({ ...claims, nonce: "x" }) },
		"no nonce": { claims: ({ nonce: _, ...claims }) => claims },
		"an exp past the skew": {
			claims: (claims) => ({ ...claims, exp: START / 1000 - 60 }),
		},
		"no exp": { claims: ({ exp: _, ...claims }) => claims },
		"an iat ahead of the skew": {
			claims: (claims) => ({ ...claims, iat: START / 1000 + 61 }),
		},
		"no iat": { claims: ({ iat: _, ...claims }) => claims },
		"no sub": { claims: ({ sub: _, ...claims }) => claims },
		"an empty sub": { claims: (claims) => ({ ...claims, sub: "" }) },
		"the type of another token": {
			header: (header) => ({ ...header, typ: "at+jwt" }),
		},
		"a key that is not published": {
			header: (header) => ({ ...header, kid: "another" }),
		},
		"alg none": {
			token: (given) =>
				`${encoded({ alg: "none" })}.${String(given.split(".")[1])}.`,
		},
		"an HMAC with the secret of the client": {
			token: (given) =>
				hmac(given, new TextEncoder().encode(fake.clientSecret)),
		},
		"an HMAC with the public key": {
			token: async (given) => hmac(given, await fake.publicKey()),
		},
		"a signature of other claims": {
			token: (given) => {
				const [head, , sign] = given.split(".");
				return `${head}.${encoded({ sub: "eva" })}.${sign}`;
			},
		},
		"no token": { token: () => "" },
	};
	async function hmac(given: string, secret: Uint8Array<ArrayBuffer>) {
		const signing = `${encoded({ alg: "HS256", kid: "key-1" })}.${String(given.split(".")[1])}`;
		const key = await crypto.subtle.importKey(
			"raw",
			secret,
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const signature = await crypto.subtle.sign(
			"HMAC",
			key,
			new TextEncoder().encode(signing),
		);
		return `${signing}.${base64url(new Uint8Array(signature))}`;
	}
	test.each(Object.entries(wrong))(
		"refuses an ID token with %s (#340)",
		async (_, twist) => {
			const at = build();
			fake.state.twist = twist;
			await refused(at.enter(ana), INVALID);
			expect(await at.readers()).toBe(0);
			fake.state.twist = {};
			await at.enter(ana);
		},
	);

	test("takes several aud with its own azp, and clocks a minute apart (#340)", async () => {
		const at = build();
		fake.state.twist = {
			claims: (claims) => ({
				...claims,
				aud: ["b", "app"],
				azp: "app",
				exp: START / 1000 - 59,
				iat: START / 1000 + 59,
			}),
		};
		expect((await at.enter(ana)).item?.email).toBe("ana@example.com");
	});

	test("reads the keys again for a new one, once a minute at most (#340)", async () => {
		const at = build();
		const keys = () => fake.asked.filter((path) => path === "/keys").length;
		await at.enter(ana);
		await at.enter(ana);
		expect(keys()).toBe(1);
		await fake.rotate();
		await refused(at.enter(ana), INVALID);
		expect(keys()).toBe(1);
		clock.advance(60_000);
		await at.enter(ana);
		expect(keys()).toBe(2);
		fake.state.twist = { header: (header) => ({ ...header, kid: "x" }) };
		for (let i = 0; i < 5; i++) await refused(at.enter(ana), INVALID);
		expect(keys()).toBe(2);
	});

	test("a key that changed under the same name is read again, once a minute at most (#340)", async () => {
		const at = build();
		const keys = () => fake.asked.filter((path) => path === "/keys").length;
		await fake.rotate("same");
		await at.enter(ana);
		await fake.rotate("same");
		await refused(at.enter(ana), INVALID);
		expect(keys()).toBe(1);
		clock.advance(60_000);
		await at.enter(ana);
		expect(keys()).toBe(2);
		fake.state.twist = {
			token: (token) => `${token.slice(0, token.lastIndexOf("."))}.AAAA`,
		};
		for (let i = 0; i < 5; i++) await refused(at.enter(ana), INVALID);
		expect(keys()).toBe(2);
	});

	test("a deleted account is signed in to by nothing, and is not made again (#340)", async () => {
		const at = build();
		const { item } = await at.enter(ana);
		await at.app.repositories.Readers.delete(item?.id as string);
		await refused(at.enter(ana), INVALID);
		expect(await at.readers()).toBe(0);
	});

	test("two callbacks at once make one account, and leave none behind (#340)", async () => {
		const at = build();
		const visits = await Promise.all(
			[1, 2, 3].map(() => at.visit({ sub: "eva" })),
		);
		const ends = await Promise.allSettled(visits.map(at.back));
		expect(ends.some(({ status }) => status === "fulfilled")).toBe(true);
		expect(await at.readers()).toBe(1);
		expect(await at.app.repositories.Identities.count({})).toBe(1);
	});

	test("two callbacks at once of a person with an email sign in both (#340)", async () => {
		// Each has looked for the identity before any of them stores one.
		const base = inMemoryProvider();
		let looked = 0;
		let go = () => {};
		const all = new Promise<void>((resolve) => {
			go = resolve;
		});
		const at = build({
			store: {
				...base,
				findOne: async (...args) => {
					const row = await base.findOne(...args);
					if (args[0].entity.name === "Linked" && ++looked <= 3) {
						if (looked === 3) go();
						await all;
					}
					return row;
				},
			},
		});
		const visits = await Promise.all([1, 2, 3].map(() => at.visit(ana)));
		const ends = await Promise.all(visits.map(at.back));
		expect(new Set(ends.map(({ item }) => item?.id)).size).toBe(1);
		expect(await at.readers()).toBe(1);
	});

	test("an account that could not be taken back is told in the log, without the email (#340)", async () => {
		const failing = inMemoryProvider();
		const at = build({
			store: {
				...failing,
				insert: async (...args) => {
					if (args[0].entity.name === "Linked") throw new Error("down");
					return failing.insert(...args);
				},
				remove: async () => {
					throw new Error("ana@down");
				},
			},
		});
		await at.enter(ana).catch(() => {});
		const said = at.logs.find((line) =>
			JSON.stringify(line).includes("account-not-taken-back"),
		);
		expect(said).toBeDefined();
		expect(JSON.stringify(at.logs)).not.toContain("ana@");
	});

	test("signs up in a command with a transaction too (#340)", async () => {
		const at = build({ transaction: true });
		const { item } = await at.enter(ana);
		expect((await at.enter(ana)).item?.id).toBe(item?.id as string);
	});
});

describe("two providers of one entity (#340)", () => {
	function both() {
		const Readers = repositoryOf({
			entity: readerOf(),
			provider: inMemoryProvider(),
			actions: ["findById", "create", "delete", "count"],
		});
		const Identities = repositoryOf({
			entity: identityOf(),
			provider: inMemoryProvider(),
			actions: identityActions,
		});
		const of = (from: typeof fake, page: string) => {
			const provider = providerFor(from, page);
			return {
				start: ctx.oauthStart(Readers, { provider, token }),
				back: ctx.oauthCallback(Readers, {
					provider,
					token,
					identities: Identities,
					create: { values: { plan: "free" } },
				}),
			};
		};
		return { of, Readers };
	}
	const live = { iat: Date.now() / 1000, exp: Date.now() / 1000 + 600 };

	test("the answer of one is refused by the other, and its code goes nowhere (#340)", async () => {
		const { of } = both();
		const one = of(fake, "https://app.example/one");
		const two = of(other, "https://app.example/two");
		const { url, flow } = await two.start.run({});
		const brought = other.signIn(url, { sub: "ana", ...live });
		fake.asked.length = 0;
		await refused(one.back.run({ ...brought, flow }), INVALID);
		expect(fake.asked).toEqual([]);
		// The one it is of, when the provider says it is another (RFC 9207).
		await refused(two.back.run({ ...brought, flow, iss: fake.url }), INVALID);
		await two.back.run({ ...brought, flow, iss: other.url });
	});

	test("the same subject of two issuers is two accounts (#340)", async () => {
		const { of, Readers } = both();
		for (const from of [fake, other]) {
			const { start, back } = of(from, `https://app.example/${from.url}`);
			const { url, flow } = await start.run({});
			await back.run({ ...from.signIn(url, { sub: "1", ...live }), flow });
		}
		expect(await Readers.count({})).toBe(2);
	});

	test("both cannot send the browser back to the same page (#340)", () => {
		const { of } = both();
		of(fake, "https://app.example/one");
		expect(() => of(other, "https://app.example/one")).toThrow(
			"the same provider.redirectUri",
		);
	});

	test("a provider that always says its issuer is refused without it (#340)", async () => {
		const at = build();
		fake.state.twist = {
			configuration: (document) => ({
				...document,
				authorization_response_iss_parameter_supported: true,
			}),
		};
		const mine = await at.visit(ana);
		await refused(at.back(mine), INVALID);
		expect(fake.forms).toEqual([]);
		expect((await at.back({ ...mine, iss: fake.url })).item).toBeDefined();
	});
});

describe("what is asked of a provider (#340)", () => {
	const broken: Record<string, [Twist, string]> = {
		"of another issuer": [
			{ configuration: (d) => ({ ...d, issuer: "https://evil.example" }) },
			"of another issuer",
		],
		"with an address of another host": [
			{
				configuration: (d) => ({
					...d,
					token_endpoint: "https://evil.example/token",
				}),
			},
			"token_endpoint",
		],
		"with an address over http": [
			{
				configuration: (d) => ({ ...d, jwks_uri: "http://evil.example/keys" }),
			},
			"jwks_uri",
		],
		"that is a redirect": [
			{ answer: () => Response.redirect("https://evil.example", 302) },
			"redirect",
		],
		"that is too long": [
			{ answer: () => new Response("x".repeat(300_000)) },
			"too long",
		],
		"that is no JSON": [
			{ answer: () => new Response("{") },
			"could not be read",
		],
		"that fails": [
			{ answer: () => new Response("{}", { status: 500 }) },
			"could not be read",
		],
	};
	test.each(Object.entries(broken))(
		"refuses a configuration %s (#340)",
		async (_, [twist, reason]) => {
			const { app } = build();
			fake.state.twist = twist;
			const error = await refused(app.commands.Access.run("start", {}), FAILED);
			expect(error.message).toContain(reason);
		},
	);

	test("a redirect of the token endpoint gets neither the code nor the secret (#340)", async () => {
		const at = build();
		const mine = await at.visit(ana);
		other.asked.length = 0;
		fake.state.twist = {
			answer: (path) =>
				path === "/token"
					? Response.redirect(`${other.url}/token`, 307)
					: undefined,
		};
		await refused(at.back(mine), FAILED);
		expect(other.asked).toEqual([]);
	});

	test("an answer that never ends is left after five seconds (#340)", async () => {
		const { app } = build();
		fake.state.twist = {
			answer: () =>
				new Response(
					new ReadableStream({
						start: (controller) =>
							controller.enqueue(new TextEncoder().encode("{")),
					}),
				),
		};
		// The five seconds, without waiting for them.
		const real = globalThis.setTimeout;
		const waited: unknown[] = [];
		globalThis.setTimeout = ((fn: () => void, ms?: number) => {
			waited.push(ms);
			return real(fn, ms === 5_000 ? 100 : ms);
		}) as typeof setTimeout;
		try {
			const error = await refused(app.commands.Access.run("start", {}), FAILED);
			expect(error.message).toContain("took too long");
		} finally {
			globalThis.setTimeout = real;
		}
		expect(waited).toContain(5_000);
	});

	test("a configuration that cannot be read is not asked for again for five seconds (#340)", async () => {
		const { app } = build();
		const start = () => app.commands.Access.run("start", {});
		fake.state.twist = { answer: () => new Response(null, { status: 500 }) };
		await refused(start(), FAILED);
		const again = await refused(start(), FAILED);
		expect(again.message).toContain("could not be read");
		expect(fake.asked).toHaveLength(1);
		fake.state.twist = {};
		clock.advance(5_000);
		expect((await start()).url).toContain("/authorize");
	});

	test("an error that is not a text is a provider that fails (#340)", async () => {
		const at = build();
		const mine = await at.visit(ana);
		fake.state.twist = {
			answer: (path) =>
				path === "/token"
					? Response.json(
							{ error: { toString: 1, valueOf: 1 } },
							{ status: 400 },
						)
					: undefined,
		};
		await refused(at.back(mine), FAILED);
	});

	test("no error, log nor span has a code, a token, a secret or what the provider said (#340)", async () => {
		const at = build();
		const mine = await at.visit(ana);
		const leaked = "leaked-by-the-provider";
		fake.state.twist = {
			answer: (path) =>
				path === "/token"
					? Response.json(
							{ error: leaked, error_description: leaked },
							{ status: 400 },
						)
					: undefined,
		};
		const error = await refused(at.back(mine), FAILED);
		fake.state.twist = {};
		const again = await at.visit(ana);
		fake.state.twist = { claims: (claims) => ({ ...claims, aud: "b" }) };
		const denied = await refused(at.back(again), INVALID);
		const told = [
			Bun.inspect(error, { depth: 20 }),
			Bun.inspect(denied, { depth: 20 }),
			JSON.stringify(error),
			JSON.stringify(at.logs),
			Bun.inspect(at.tracer.spans, { depth: 20 }),
		].join("\n");
		for (const secret of [
			leaked,
			mine.code,
			mine.state,
			mine.flow,
			again.code,
			again.state,
			again.flow,
			fake.clientSecret,
			SECRET,
			...fake.forms.map((form) => form.get("code_verifier") as string),
		]) {
			expect(told).not.toContain(secret);
		}
	});
});

describe("a provider with OAuth 2.0 alone (#340)", () => {
	const github = {
		authorizationUrl: `${fake.url}/authorize`,
		tokenUrl: `${fake.url}/token`,
		userInfoUrl: `${fake.url}/user`,
		subject: "id",
		clientId: fake.clientId,
		clientSecret: { env: "AFORA_OAUTH_TEST_CLIENT" },
		redirectUri: "https://app.example/back",
		allowLoopback: true,
	} as const;

	test("signs in with the id of its user info, with state and PKCE (#340)", async () => {
		const at = build({ provider: github });
		const first = await at.enter({
			id: 7,
			login: "ana",
			email: "ana@example.com",
		});
		// Nothing says the email is verified.
		expect(first.item?.email).toBeUndefined();
		const renamed = await at.enter({ id: 7, login: "bia" });
		expect(renamed.item?.id).toBe(first.item?.id as string);
		expect(fake.forms[0]?.get("code_verifier")).toMatch(/^[\w-]{43}$/);
		const [row] = await at.app.repositories.Identities.findMany({});
		expect(row).toMatchObject({ issuer: `${fake.url}/user`, subject: "7" });
	});

	test("refuses a user info without the id, and an error said with a 200 (#340)", async () => {
		const at = build({ provider: github });
		await refused(at.enter({ login: "ana" }), INVALID);
		await refused(at.enter({ id: { toString: "7" } }), INVALID);
		const mine = await at.visit({ id: 7 });
		fake.state.twist = {
			answer: (path) =>
				path === "/token"
					? Response.json({ error: "bad_verification_code" })
					: undefined,
		};
		await refused(at.back(mine), INVALID);
	});
});

/** Members with a password, who link a provider to the account they have. */
function members() {
	class Member extends entityOf(
		blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
		{
			name: "Member",
			plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
			change: ["sessionVersion"],
			sensitive: ["sessionVersion"],
		},
	) {
		prove(): this {
			return this.set("emailVerifiedAt", new Date(now()).toISOString());
		}
		unprove(): this {
			return this.set("emailVerifiedAt", undefined);
		}
	}
	class Factor extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Factor", versioned: true, plugins: (ctx) => [ctx.secondFactor] },
	) {}
	class Device extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Device", plugins: (ctx) => [ctx.session] },
	) {}
	const Linked = identityOf();
	const Members = repositoryOf({
		entity: Member,
		actions: ["findById", "findByEmail", "create", "update", "increment"],
	});
	const Factors = repositoryOf({
		entity: Factor,
		actions: ["findBySubject", "findByChallenge", "create", "update"],
	});
	const Devices = repositoryOf({
		entity: Device,
		actions: ["create", "findById", "increment", "delete", "count"],
	});
	const Identities = repositoryOf({
		entity: Linked,
		actions: identityActions,
	});
	const provider = providerFor();
	const tokens = {
		...token,
		refresh: { expiresIn: 3600 },
		versionFrom: "sessionVersion",
	} as const;
	const owner = { key: "id", context: "userId" } as const;
	const attempts = { max: 2, window: { minutes: 15 } } as const;
	const shared = { provider, token: tokens } as const;
	const Access = commandOf({
		name: "Access",
		useCases: (ctx) => ({
			register: ctx.register(Members, {
				values: { sessionVersion: 0 },
				omit: ["emailVerifiedAt"],
			}),
			login: ctx.login(Members, {
				token: tokens,
				sessions: Devices,
				factors: Factors,
			}),
			loginVerify: ctx.loginVerify(Members, {
				token: tokens,
				sessions: Devices,
				factors: Factors,
				attempts,
			}),
			totpStart: ctx.totpStart(Members, {
				issuer: "app",
				factors: Factors,
				owner,
				attempts,
			}),
			totpConfirm: ctx.totpConfirm(Members, {
				factors: Factors,
				owner,
				attempts,
			}),
			start: ctx.oauthStart(Members, shared),
			back: ctx.oauthCallback(Members, {
				...shared,
				identities: Identities,
				sessions: Devices,
				factors: Factors,
			}),
			linkStart: ctx.oauthLinkStart(Members, { ...shared, owner, attempts }),
			link: ctx.oauthLink(Members, {
				...shared,
				identities: Identities,
				owner,
			}),
			changePassword: ctx.changePassword(Members, { token: tokens, owner }),
			strict: ctx.oauthCallback(Members, {
				...shared,
				name: "Strict",
				identities: Identities,
				verified: true,
				factors: Factors,
			}),
		}),
	});
	const app = applicationOf({
		name: "members",
		commands: { Access },
		entities: { Member, Factor, Device, Linked },
		repositories: { Members, Factors, Devices, Identities },
		provider: inMemoryProvider(),
		runtime: { clock },
	});
	const join = async (email: string, proven = true) => {
		const { item } = await app.commands.Access.run("register", {
			email,
			password: PASSWORD,
		});
		if (proven) await app.repositories.Members.update(item.prove());
		return item;
	};
	const linkFrom = async (userId: string, user: object) => {
		const { url, flow } = await app.commands.Access.run(
			"linkStart",
			{ currentPassword: PASSWORD },
			{ context: { userId } },
		);
		return { ...fake.signIn(url, { ...user }), flow };
	};
	const visit = async (user: object) => {
		const { url, flow } = await app.commands.Access.run("start", {});
		return { ...fake.signIn(url, { ...user }), flow };
	};
	return { app, Access, Members, Devices, Identities, join, linkFrom, visit };
}

describe("linking a provider to an account that exists (#340)", () => {
	test("its owner links it, signed in and with the password, and then signs in with it (#340)", async () => {
		const at = members();
		const { id } = await at.join("ana@example.com");
		await refused(
			at.app.commands.Access.run("back", await at.visit(ana)),
			INVALID,
		);
		const brought = await at.linkFrom(id, ana);
		const context = { userId: id };
		expect(
			await at.app.commands.Access.run("link", brought, { context }),
		).toEqual({
			done: true,
			flow: "",
		});
		const { item, refreshToken } = await at.app.commands.Access.run(
			"back",
			await at.visit({ sub: "ana" }),
		);
		expect(item?.id).toBe(id);
		expect(refreshToken).toBeString();
		expect(await at.app.repositories.Devices.count({})).toBe(1);
		// Again, it is what it was.
		const again = await at.linkFrom(id, ana);
		await at.app.commands.Access.run("link", again, { context });
		expect(await at.app.repositories.Identities.count({})).toBe(1);
	});

	test("an account of a provider is linked to one account (#340)", async () => {
		const at = members();
		const one = await at.join("ana@example.com");
		const two = await at.join("bia@example.com");
		await at.app.commands.Access.run("link", await at.linkFrom(one.id, ana), {
			context: { userId: one.id },
		});
		await refused(
			at.app.commands.Access.run("link", await at.linkFrom(two.id, ana), {
				context: { userId: two.id },
			}),
			"UseCaseEntityConflict",
		);
	});

	test("a provider does not give a second factor, and loginVerify does (#668)", async () => {
		const at = members();
		const { id } = await at.join("ana@example.com");
		const context = { userId: id };
		await at.app.commands.Access.run("link", await at.linkFrom(id, ana), {
			context,
		});
		const jwt = jwtOf({ secret: SECRET });
		const entered = await at.app.commands.Access.run(
			"back",
			await at.visit({ sub: "ana" }),
		);
		expect(
			(await jwt.verify(entered.token ?? "")).secondFactor,
		).toBeUndefined();
		const { secret } = await at.app.commands.Access.run(
			"totpStart",
			{ id, currentPassword: PASSWORD },
			{ context },
		);
		await at.app.commands.Access.run(
			"totpConfirm",
			{ id, code: await totpOf(secret, stepOf(clock.now())) },
			{ context },
		);
		clock.advance({ seconds: 30 });
		const asked = await at.app.commands.Access.run(
			"back",
			await at.visit({ sub: "ana" }),
		);
		expect(asked.token).toBeUndefined();
		const signed = await at.app.commands.Access.run("loginVerify", {
			challenge: asked.challenge ?? "",
			code: await totpOf(secret, stepOf(clock.now())),
		});
		expect((await jwt.verify(signed.token ?? "")).secondFactor).toBe(true);
	});

	test("a flow links only the account that asked, and a sign-in links none (#340)", async () => {
		const at = members();
		const one = await at.join("ana@example.com");
		const two = await at.join("bia@example.com");
		const context = { userId: two.id };
		const theirs = await at.linkFrom(one.id, { sub: "eva" });
		fake.forms.length = 0;
		await refused(
			at.app.commands.Access.run("link", theirs, { context }),
			INVALID,
		);
		const signing = await at.visit({ sub: "eva" });
		await refused(
			at.app.commands.Access.run("link", signing, { context }),
			INVALID,
		);
		const linking = await at.linkFrom(two.id, { sub: "eva" });
		await refused(at.app.commands.Access.run("back", linking), INVALID);
		expect(fake.forms).toEqual([]);
		expect(await at.app.repositories.Identities.count({})).toBe(0);
	});

	test("an account whose email is not proven links nothing, where it can be (#340)", async () => {
		const at = members();
		const { id } = await at.join("ana@example.com", false);
		await refused(at.linkFrom(id, ana), "EmailNotVerified");
		const proven = await at.join("bia@example.com");
		const brought = await at.linkFrom(proven.id, ana);
		await at.app.repositories.Members.update(proven.unprove());
		await refused(
			at.app.commands.Access.run("link", brought, {
				context: { userId: proven.id },
			}),
			"EmailNotVerified",
		);
		expect(await at.app.repositories.Identities.count({})).toBe(0);
	});

	test("a flow asked with a password that changed links nothing (#340)", async () => {
		const at = members();
		const { id } = await at.join("ana@example.com");
		const context = { userId: id };
		const brought = await at.linkFrom(id, { sub: "eva" });
		await at.app.commands.Access.run(
			"changePassword",
			{ id, currentPassword: PASSWORD, password: "0utra!Senha" },
			{ context },
		);
		await refused(
			at.app.commands.Access.run("link", brought, { context }),
			INVALID,
		);
	});

	test("linking asks for the password, whose tries are counted (#340)", async () => {
		const at = members();
		const { id } = await at.join("ana@example.com");
		const start = (currentPassword: string) =>
			at.app.commands.Access.run(
				"linkStart",
				{ currentPassword },
				{ context: { userId: id } },
			);
		await refused(start("wrong"), INVALID);
		await refused(start("wrong"), INVALID);
		await refused(start(PASSWORD), "UseCaseLimitReached");
	});
});

describe("what beta 5 holds, by a provider too (#340)", () => {
	test("a second factor is asked for: a challenge alone, and no session (#340)", async () => {
		const at = members();
		const { id } = await at.join("ana@example.com");
		const context = { userId: id };
		await at.app.commands.Access.run("link", await at.linkFrom(id, ana), {
			context,
		});
		const { secret } = await at.app.commands.Access.run(
			"totpStart",
			{ id, currentPassword: PASSWORD },
			{ context },
		);
		const codeAt = () => totpOf(secret, stepOf(now()));
		await at.app.commands.Access.run(
			"totpConfirm",
			{ id, code: await codeAt() },
			{ context },
		);
		const answer = await at.app.commands.Access.run(
			"back",
			await at.visit(ana),
		);
		expect(answer).toEqual({
			challenge: expect.any(String),
			flow: "",
		} as never);
		expect(await at.app.repositories.Devices.count({})).toBe(0);
		clock.advance(30_000);
		const signed = await at.app.commands.Access.run("loginVerify", {
			challenge: answer.challenge as string,
			code: await codeAt(),
		});
		expect(signed.item.id).toBe(id);
	});

	test("a sign-in without the factors of login is refused when declared (#340)", () => {
		const { Members, Identities } = members();
		expect(() =>
			ctx.oauthCallback(Members, {
				name: "Open",
				provider: providerFor(),
				token,
				identities: Identities,
			}),
		).toThrow("would sign in without the second factor");
	});

	test("with verified, an email that is not proven is a 403 (#340)", async () => {
		const at = members();
		const { id } = await at.join("ana@example.com", false);
		await at.app.repositories.Identities.create({
			issuer: fake.url,
			subject: "ana",
			userId: id,
		});
		await refused(
			at.app.commands.Access.run("strict", await at.visit(ana)),
			"EmailNotVerified",
		);
	});
});

describe("what is refused when it is declared (#340)", () => {
	const Readers = repositoryOf({
		entity: readerOf(),
		provider: inMemoryProvider(),
		actions: ["findById", "create", "delete"],
	});
	const Identities = repositoryOf({
		entity: identityOf(),
		provider: inMemoryProvider(),
		actions: identityActions,
	});
	const good = {
		issuer: "https://id.example",
		clientId: "app",
		redirectUri: "https://app.example/declared",
	};
	const start = (provider: object, more: object = {}) =>
		ctx.oauthStart(Readers, { provider, token, ...more } as never);
	const back = (more: object) =>
		ctx.oauthCallback(Readers, {
			provider: good,
			token,
			identities: Identities,
			...more,
		} as never);

	test.each([
		["an issuer over http", { issuer: "http://id.example" }],
		[
			"an issuer of this machine, unless told",
			{ issuer: "http://127.0.0.1:1" },
		],
		["an issuer with a query", { issuer: "https://id.example?a=b" }],
		["an issuer with credentials", { issuer: "https://a:b@id.example" }],
		["a page over http", { redirectUri: "http://app.example/back" }],
		["a page that is not absolute", { redirectUri: "/back" }],
		["a secret that is written", { clientSecret: "written" }],
		["no client", { clientId: undefined }],
		["scopes without openid", { scopes: ["email"] }],
		["a host that is an address", { hosts: ["https://a.example/x"] }],
		["the implicit flow", { responseType: "token" }],
		["PKCE turned off", { pkce: false }],
		["the addresses of the other kind", { tokenUrl: "https://a.example" }],
	])("%s (#340)", (_, change) => {
		expect(() => start({ ...good, ...change })).toThrow(UseCaseUnavailable);
	});

	test("an endpoint over http, and no subject, for OAuth 2.0 alone (#340)", () => {
		const { issuer: _, ...rest } = good;
		const plain = {
			...rest,
			redirectUri: "https://app.example/plain",
			authorizationUrl: "https://a.example/a",
			tokenUrl: "https://a.example/t",
			userInfoUrl: "https://a.example/u",
			subject: "id",
		};
		expect(() => start(plain)).not.toThrow();
		expect(() => start({ ...plain, tokenUrl: "http://a.example/t" })).toThrow(
			"provider.tokenUrl",
		);
		expect(() => start({ ...plain, subject: undefined })).toThrow(
			"provider.subject",
		);
	});

	test("a page of this machine over http, for development (#340)", () => {
		expect(() =>
			start({ ...good, redirectUri: "http://localhost:3000/back" }),
		).not.toThrow();
	});

	test("a get, an input in the URL and the cookie of the flow (#340)", () => {
		for (const route of [
			{ method: "get" },
			{ method: "post", query: ["code"] },
			{ method: "post", cookie: { flow: "mine" } },
			{ method: "post", setCookie: { flow: { name: "mine" } } },
		]) {
			expect(() => back({ route })).toThrow(UseCaseUnavailable);
		}
		expect(() => back({ idempotent: true })).toThrow(UseCaseUnavailable);
	});

	test("a plugin of the application may be named identity too (#340)", () => {
		class DocumentRecord extends recordOf(
			blueprintOf((ctx) => ({ number: ctx.string })),
		) {}
		const own = recordPluginOf("identity", DocumentRecord);
		class Person extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Person", plugins: () => [own] },
		) {}
		const People = repositoryOf({
			entity: Person,
			provider: inMemoryProvider(),
			actions: ["findById", "create", "delete"],
		});
		expect(() => ctx.create(People)).not.toThrow();
		expect(() => back({ identities: People })).toThrow("identity plugin");
	});

	test("identities anyone could make, or that hide some (#340)", () => {
		expect(() => ctx.create(Identities)).toThrow("identity plugin");
		expect(() => back({ identities: Readers })).toThrow("identity plugin");
		expect(() =>
			entityOf(
				blueprintOf(() => ({})),
				{
					name: "Open",
					plugins: (ctx) => [ctx.identity],
					change: ["userId"] as never,
				},
			),
		).toThrow();
	});

	test("one page written in two ways, for two providers (#340)", () => {
		const page = (redirectUri: string, clientId: string) =>
			start({ ...good, clientId, redirectUri });
		page("https://two.example/back", "one");
		for (const same of [
			"https://TWO.example/back",
			"https://two.example:443/back",
			"https://two.example/a/../back",
		]) {
			expect(() => page(same, "two")).toThrow("same provider.redirectUri");
			expect(() => page(same, "one")).not.toThrow();
		}
	});

	test("create where the row of an account stays, or can never sign in (#340)", () => {
		const made = (
			entity: ReturnType<typeof readerOf>,
			more: object = {},
			options: object = {},
		) =>
			ctx.oauthCallback(
				repositoryOf({
					entity,
					provider: inMemoryProvider(),
					actions: ["findById", "create", "delete"],
					...more,
				}) as never,
				{
					provider: good,
					token,
					identities: repositoryOf({
						entity: identityOf(),
						provider: inMemoryProvider(),
						actions: identityActions,
					}),
					create: { values: { plan: "x" } },
					...options,
				} as never,
			);
		expect(() => made(readerOf())).not.toThrow();
		expect(() => made(readerOf(), { deletion: "soft" })).toThrow("soft");
		const emailOf = (property: "email" | "string", unique: boolean) =>
			class Reader extends entityOf(
				blueprintOf((ctx) => ({
					email: ctx.optional[property],
					plan: ctx.string,
				})),
				{ name: "Reader", unique: (unique ? ["email"] : []) as ["email"] },
			) {} as never;
		expect(() => made(emailOf("string", true))).toThrow("email property");
		expect(() => made(emailOf("email", false))).toThrow("unique");
		class Proven extends entityOf(
			blueprintOf((ctx) => ({ email: ctx.email, plan: ctx.string })),
			{
				name: "Proven",
				unique: ["email"],
				plugins: (ctx) => [ctx.verifiable],
			},
		) {}
		expect(() => made(Proven as never)).not.toThrow();
		expect(() => made(Proven as never, {}, { verified: true })).toThrow(
			"could never sign in",
		);
	});

	test("identities that are deleted softly (#340)", () => {
		expect(() =>
			back({
				identities: repositoryOf({
					entity: identityOf(),
					provider: inMemoryProvider(),
					deletion: "soft",
					actions: identityActions,
				}),
			}),
		).toThrow("soft");
	});

	test("a token made from the email the provider gives, with create (#340)", () => {
		expect(() =>
			back({
				create: { values: { plan: "x" } },
				token: { ...token, claims: { mail: "email" } },
			}),
		).toThrow("the token of");
	});

	test("an account with a password nobody chose (#340)", () => {
		const { Members, Identities: theirs } = members();
		expect(() =>
			ctx.oauthCallback(Members, {
				provider: providerFor(),
				token,
				identities: theirs,
				create: true,
			}),
		).toThrow("keeps a password");
	});
});
