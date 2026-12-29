import { describe, expect, test } from "bun:test";
import { InvalidJwtOptions, jwtOf } from "../../adapters";
import { Unauthenticated } from "../../index";

const secret = "a-secret-of-at-least-thirty-two-characters";
const refused = async (run: Promise<unknown>) => {
	try {
		await run;
	} catch (error) {
		return (error as InstanceType<typeof Unauthenticated>).is(Unauthenticated);
	}
	return false;
};
const payloadOf = (token: string) =>
	JSON.parse(
		atob(
			(token.split(".")[1] as string).replaceAll("-", "+").replaceAll("_", "/"),
		),
	);
const b64 = (value: unknown) =>
	btoa(JSON.stringify(value))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");

describe("jwtOf", () => {
	test("signs and verifies the caller", async () => {
		const jwt = jwtOf({ secret, issuer: "blog", audience: "api" });
		const token = await jwt.sign({
			subject: "u1",
			scopes: ["posts:read", "posts:write"],
			claims: { tenant: "acme", level: 3 },
		});
		expect(token.split(".")).toHaveLength(3);
		expect(payloadOf(token)).toMatchObject({
			sub: "u1",
			scope: "posts:read posts:write",
			iss: "blog",
			aud: "api",
			tenant: "acme",
		});
		expect(payloadOf(token).exp - payloadOf(token).iat).toBe(900);
		expect(await jwt.verify(token)).toEqual({
			subject: "u1",
			scopes: ["posts:read", "posts:write"],
			claims: { tenant: "acme", level: 3 },
		});
		expect(await jwt.verify(await jwt.sign({ subject: "u2" }))).toEqual({
			subject: "u2",
			scopes: [],
		});
	});

	test("a claim cannot replace what the token is signed for", async () => {
		const jwt = jwtOf({ secret });
		const token = await jwt.sign({
			subject: "u1",
			claims: { sub: "admin", exp: 0, scope: "all" },
		});
		expect(await jwt.verify(token)).toEqual({ subject: "u1", scopes: [] });
	});

	test("refuses a token it did not sign", async () => {
		const jwt = jwtOf({ secret });
		const token = await jwt.sign({ subject: "u1" });
		const [head, body, sign] = token.split(".") as [string, string, string];
		const forged = b64({ ...payloadOf(token), sub: "admin" });
		for (const bad of [
			"",
			"abc",
			"a.b.c",
			`${head}.${forged}.${sign}`,
			`${head}.${body}.${sign.slice(0, -2)}xx`,
			`${head}.${body}`,
			`${b64({ alg: "none", typ: "JWT" })}.${body}.`,
			`${b64({ alg: "HS512", typ: "JWT" })}.${body}.${sign}`,
			await jwtOf({ secret: `${secret}!` }).sign({ subject: "u1" }),
		]) {
			expect(await refused(jwt.verify(bad))).toBe(true);
		}
		expect(await refused(jwt.verify(1 as never))).toBe(true);
	});

	test("refuses an expired token, and another issuer, audience or use", async () => {
		const jwt = jwtOf({ secret, issuer: "blog", audience: "api" });
		const expired = await jwt.sign({ subject: "u1" }, { expiresIn: -1 });
		expect(await refused(jwt.verify(expired))).toBe(true);
		const other = await jwtOf({ secret, issuer: "shop", audience: "api" }).sign(
			{
				subject: "u1",
			},
		);
		expect(await refused(jwt.verify(other))).toBe(true);
		const audience = await jwtOf({ secret, issuer: "blog" }).sign({
			subject: "u1",
		});
		expect(await refused(jwt.verify(audience))).toBe(true);
		const refresh = await jwt.sign({ subject: "u1" }, { use: "refresh" });
		expect(await refused(jwt.verify(refresh))).toBe(true);
		expect((await jwt.verify(refresh, { use: "refresh" })).subject).toBe("u1");
		const access = await jwt.sign({ subject: "u1" });
		expect(await refused(jwt.verify(access, { use: "refresh" }))).toBe(true);
	});

	test("the other algorithms verify their own tokens", async () => {
		for (const algorithm of ["HS384", "HS512"] as const) {
			const jwt = jwtOf({ secret, algorithm });
			const token = await jwt.sign({ subject: "u1" });
			expect((await jwt.verify(token)).subject).toBe("u1");
			expect(await refused(jwtOf({ secret }).verify(token))).toBe(true);
		}
	});

	test("the secret may come from the environment, read on the first token", async () => {
		const jwt = jwtOf({ secret: { env: "AFORA_TEST_JWT" } });
		expect(jwt.sign({ subject: "u1" })).rejects.toThrow(InvalidJwtOptions);
		process.env.AFORA_TEST_JWT = "short";
		expect(jwt.sign({ subject: "u1" })).rejects.toThrow(InvalidJwtOptions);
		process.env.AFORA_TEST_JWT = secret;
		try {
			const token = await jwt.sign({ subject: "u1" });
			expect((await jwtOf({ secret }).verify(token)).subject).toBe("u1");
		} finally {
			delete process.env.AFORA_TEST_JWT;
		}
	});

	test("rejects options it cannot use", () => {
		for (const options of [
			undefined,
			{},
			{ secret: "short" },
			{ secret: { env: "" } },
			{ secret: { name: "X" } },
			{ secret, expiresIn: 0 },
			{ secret, expiresIn: 1.5 },
			{ secret, algorithm: "RS256" },
			{ secret, issuer: "" },
			{ secret, other: true },
		]) {
			expect(() => jwtOf(options as never)).toThrow(InvalidJwtOptions);
		}
	});

	test("the authenticator reads the header, then the cookie", async () => {
		const jwt = jwtOf({ secret });
		const token = await jwt.sign({ subject: "u1" });
		const request = (headers: Record<string, string>, cookies = {}) => ({
			header: (name: string) => headers[name],
			cookie: (name: string) => (cookies as Record<string, string>)[name],
			operation: {} as never,
		});
		const bearer = jwt.authenticator();
		expect(await bearer(request({}))).toBeNull();
		expect(await bearer(request({ authorization: `Bearer ${token}` }))).toEqual(
			{
				subject: "u1",
				scopes: [],
			},
		);
		expect(await bearer(request({}, { sid: token }))).toBeNull();
		expect(
			await refused(
				Promise.resolve(bearer(request({ authorization: "Bearer nope" }))),
			),
		).toBe(true);
		const session = jwt.authenticator({ cookie: "sid", header: "X-Token" });
		expect((await session(request({}, { sid: token })))?.subject).toBe("u1");
		expect((await session(request({ "x-token": token })))?.subject).toBe("u1");
	});
});

describe("the scopes of each tenant", () => {
	const jwt = jwtOf({ secret });
	const read = async (tenants: string | undefined, claims?: object) => {
		const token = await jwt.sign({ subject: "u1", claims } as never);
		return jwt.authenticator(tenants === undefined ? {} : { tenants })({
			header: (name: string) =>
				name === "authorization" ? `Bearer ${token}` : undefined,
			cookie: () => undefined,
		} as never);
	};

	test("the authenticator reads them from the claim it is told (#363)", async () => {
		const projects = { acme: ["posts:write"], "7": [] };
		expect(await read("projects", { projects })).toMatchObject({
			subject: "u1",
			scopes: [],
			tenants: projects,
		});
		expect(await read("projects", { other: 1 })).not.toHaveProperty("tenants");
		expect(await read("projects")).not.toHaveProperty("tenants");
		expect(await read(undefined, { projects })).not.toHaveProperty("tenants");
	});

	test("a claim of another shape refuses the token (#363)", async () => {
		for (const projects of [
			null,
			"acme",
			["posts:write"],
			{ acme: "posts:write" },
			{ acme: ["posts:write", 1] },
			{ acme: ["posts write"] },
			{ acme: { 0: "posts:write" } },
			{ "": ["posts:write"] },
			JSON.parse('{"__proto__":["posts:write"]}'),
		]) {
			expect(await refused(read("projects", { projects }) as never)).toBe(true);
		}
	});

	test("the claim cannot be one a token uses itself (#363)", () => {
		for (const tenants of ["", "scope", "sub", "ver", "__proto__"]) {
			expect(() => jwt.authenticator({ tenants })).toThrow(InvalidJwtOptions);
		}
	});

	test("a payload that is not valid UTF-8 is refused, signed as it is (#340)", async () => {
		const jwt = jwtOf({ secret });
		const signed = async (payload: string) => {
			const part = btoa(payload)
				.replaceAll("+", "-")
				.replaceAll("/", "_")
				.replaceAll("=", "");
			const signing = `${b64({ alg: "HS256", typ: "JWT" })}.${part}`;
			const key = await crypto.subtle.importKey(
				"raw",
				new TextEncoder().encode(secret),
				{ name: "HMAC", hash: "SHA-256" },
				false,
				["sign"],
			);
			const bytes = await crypto.subtle.sign(
				"HMAC",
				key,
				new TextEncoder().encode(signing),
			);
			const signature = btoa(String.fromCharCode(...new Uint8Array(bytes)))
				.replaceAll("+", "-")
				.replaceAll("/", "_")
				.replaceAll("=", "");
			return `${signing}.${signature}`;
		};
		const exp = Math.floor(Date.now() / 1000) + 60;
		const of = (name: string) =>
			signed(`{"sub":"u1","exp":${exp},"name":"${name}"}`);
		expect((await jwt.verify(await of("Jose"))).subject).toBe("u1");
		expect(await refused(jwt.verify(await of("Jos\xe9")))).toBe(true);
	});
});

describe("the second factor of a token", () => {
	const jwt = jwtOf({ secret });
	/** A token with this payload, signed with the secret of `jwt`. */
	const signed = async (payload: unknown) => {
		const signing = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}`;
		const key = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode(secret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const signature = await crypto.subtle.sign(
			"HMAC",
			key,
			new TextEncoder().encode(signing),
		);
		return `${signing}.${Buffer.from(signature).toString("base64url")}`;
	};

	test("sign says a second factor only for true (#668)", async () => {
		const token = await jwt.sign({ subject: "u1", secondFactor: true });
		expect(payloadOf(token).afora_sf).toBe(true);
		expect(await jwt.verify(token)).toEqual({
			subject: "u1",
			scopes: [],
			secondFactor: true,
		});
		for (const secondFactor of [undefined, false, "true", 1]) {
			const other = await jwt.sign({
				subject: "u1",
				secondFactor: secondFactor as boolean,
			});
			expect(payloadOf(other)).not.toHaveProperty("afora_sf");
			expect((await jwt.verify(other)).secondFactor).toBeUndefined();
		}
		const exp = Math.floor(Date.now() / 1000) + 60;
		for (const afora_sf of ["true", 1, {}, [true]]) {
			const principal = await jwt.verify(
				await signed({ sub: "u1", exp, afora_sf }),
			);
			expect(principal).toEqual({ subject: "u1", scopes: [] });
		}
	});

	test("a claim of the application cannot say it (#668)", async () => {
		const token = await jwt.sign({
			subject: "u1",
			claims: { afora_sf: true, secondFactor: true },
		});
		expect(payloadOf(token)).not.toHaveProperty("afora_sf");
		const principal = await jwt.verify(token);
		expect(principal.secondFactor).toBeUndefined();
		expect(principal.claims).toEqual({ secondFactor: true });
		expect(() => jwt.authenticator({ tenants: "afora_sf" })).toThrow(
			InvalidJwtOptions,
		);
	});
});
