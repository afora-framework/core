import { base64url } from "../../src/core/auth/jws";

// A provider of OpenID Connect on this machine: its configuration, its keys,
// its token endpoint, and a user info for one with OAuth 2.0 alone. It holds
// the code to the PKCE challenge, to the redirect and to one use, as a real one
// does. `twist` makes it answer what an attacker, or a broken one, would.

const text = (value: object) => new TextEncoder().encode(JSON.stringify(value));
export const encoded = (value: object) => base64url(text(value));

type Claims = Record<string, unknown>;
type Alg = "RS256" | "ES256";

export interface Twist {
	readonly configuration?: (document: Claims) => Claims;
	readonly claims?: (claims: Claims) => Claims;
	readonly header?: (header: Claims) => Claims;
	/** The whole token, after it was signed. */
	readonly token?: (token: string) => string | Promise<string>;
	/** Answers a path in place of the provider. */
	readonly answer?: (path: string) => Response | Promise<Response> | undefined;
}

const ALGORITHMS = {
	RS256: {
		name: "RSASSA-PKCS1-v1_5",
		hash: "SHA-256",
		modulusLength: 2048,
		publicExponent: new Uint8Array([1, 0, 1]),
	},
	ES256: { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" },
} as const;

const pairOf = (alg: Alg) =>
	crypto.subtle.generateKey(ALGORITHMS[alg], true, [
		"sign",
		"verify",
	]) as Promise<CryptoKeyPair>;

export async function oidcFake({
	alg = "RS256",
	clientId = "app",
	clientSecret = "the-secret-of-the-client",
	now = () => Date.now(),
}: {
	readonly alg?: Alg;
	readonly clientId?: string;
	readonly clientSecret?: string;
	readonly now?: () => number;
} = {}) {
	let pair = await pairOf(alg);
	let kid = "key-1";
	const codes = new Map<string, { user: Claims; query: URLSearchParams }>();
	const access = new Map<string, Claims>();
	const asked: string[] = [];
	const forms: URLSearchParams[] = [];
	const state: { twist: Twist } = { twist: {} };

	const sign = async (claims: Claims): Promise<string> => {
		const header = { alg, kid, typ: "JWT" };
		const signing = `${encoded(state.twist.header?.(header) ?? header)}.${encoded(claims)}`;
		const signature = await crypto.subtle.sign(
			ALGORITHMS[alg],
			pair.privateKey,
			new TextEncoder().encode(signing),
		);
		return `${signing}.${base64url(new Uint8Array(signature))}`;
	};

	const exchange = async (request: Request): Promise<Response> => {
		const form = new URLSearchParams(await request.text());
		forms.push(form);
		const basic = `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
		if (
			request.headers.get("authorization") !== basic &&
			form.get("client_secret") !== clientSecret
		) {
			return Response.json({ error: "invalid_client" }, { status: 401 });
		}
		const code = form.get("code") ?? "";
		const given = codes.get(code);
		// Used once, whatever comes of it.
		codes.delete(code);
		const digest = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(form.get("code_verifier") ?? ""),
		);
		if (
			!given ||
			form.get("redirect_uri") !== given.query.get("redirect_uri") ||
			base64url(new Uint8Array(digest)) !== given.query.get("code_challenge")
		) {
			return Response.json({ error: "invalid_grant" }, { status: 400 });
		}
		const seconds = Math.floor(now() / 1000);
		const claims = {
			iss: url,
			aud: clientId,
			iat: seconds,
			exp: seconds + 300,
			nonce: given.query.get("nonce"),
			...given.user,
		};
		const token = await sign(state.twist.claims?.(claims) ?? claims);
		const bearer = crypto.randomUUID();
		access.set(bearer, given.user);
		return Response.json({
			access_token: bearer,
			token_type: "Bearer",
			id_token: (await state.twist.token?.(token)) ?? token,
		});
	};

	let url = "";
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(request): Promise<Response> {
			const { pathname } = new URL(request.url);
			asked.push(pathname);
			const twisted = await state.twist.answer?.(pathname);
			if (twisted) return twisted;
			if (pathname === "/.well-known/openid-configuration") {
				const document = {
					issuer: url,
					authorization_endpoint: `${url}/authorize`,
					token_endpoint: `${url}/token`,
					jwks_uri: `${url}/keys`,
				};
				return Response.json(state.twist.configuration?.(document) ?? document);
			}
			if (pathname === "/keys") {
				const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
				return Response.json({ keys: [{ ...jwk, kid, alg, use: "sig" }] });
			}
			if (pathname === "/token") return exchange(request);
			if (pathname === "/user") {
				const user = access.get(
					(request.headers.get("authorization") ?? "").replace("Bearer ", ""),
				);
				return user ? Response.json(user) : Response.json({}, { status: 401 });
			}
			return new Response(null, { status: 404 });
		},
	});
	url = `http://127.0.0.1:${server.port}`;

	return {
		url,
		clientId,
		clientSecret,
		asked,
		forms,
		state,
		sign,
		publicKey: async () =>
			new TextEncoder().encode(
				JSON.stringify(await crypto.subtle.exportKey("jwk", pair.publicKey)),
			),
		/** A new key in place of the one before, named `name`. */
		async rotate(name = `key-${crypto.randomUUID()}`) {
			pair = await pairOf(alg);
			kid = name;
		},
		/** What the browser brings back once `user` signed in at `address`. */
		signIn(address: string, user: Claims) {
			const { searchParams: query } = new URL(address);
			const code = crypto.randomUUID();
			codes.set(code, { user, query });
			return { code, state: query.get("state") as string };
		},
		stop: () => server.stop(true),
	};
}
