import {
	base64url,
	isSignedBy,
	jsonOf,
	keyFor,
	type PublicJwk,
	type PublicKeyAlgorithm,
	readJws,
} from "../../core/auth/jws";
import { sha256Of } from "../../core/auth/secret";
import { currentTime } from "../../core/clock";
import { IdentityProviderFailed } from "../../core/use-case/exceptions";
import { isPlain } from "../../core/use-case/steps/references";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { pageOf } from "./sent-link";
import type { Options } from "./shared";

// What the use cases of a sign-in with a provider ask of it: its addresses,
// the exchange of a code and who the code is of. Nothing it answers is told
// in an error, and nothing of a request chooses where it is asked.

/** The algorithms an ID token may be signed with. */
const ALGORITHMS: readonly PublicKeyAlgorithm[] = ["RS256", "ES256"];
/** How far the clocks of the two may be apart, in seconds. */
const SKEW = 60;
/** The most an answer may take, and its most bytes. */
const TIMEOUT = 5_000;
const MAX_BYTES = 256 * 1024;
/** How long the addresses and the keys of a provider are kept. */
const KEPT = 60 * 60_000;
/** The least time between two readings of the keys, whatever a token names. */
const KEYS_EVERY = 60_000;

/** How long a configuration that could not be read is not asked for again. */
const FAILED_FOR = 5_000;

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const OIDC_KEYS = ["issuer", "hosts"];
const OAUTH_KEYS = ["authorizationUrl", "tokenUrl", "userInfoUrl", "subject"];
const SHARED_KEYS = [
	"clientId",
	"clientSecret",
	"redirectUri",
	"scopes",
	"allowLoopback",
];
/** The errors of an exchange that say the code is no good (RFC 6749, 5.2, and the one of GitHub). */
const REFUSED = ["invalid_grant", "bad_verification_code"];
/** Those that say the declaration is, which a failure may name. */
const MISCONFIGURED = [
	"invalid_request",
	"invalid_client",
	"unauthorized_client",
	"unsupported_grant_type",
	"invalid_scope",
	"incorrect_client_credentials",
	"redirect_uri_mismatch",
];

/** Who a code was given for. */
export interface Profile {
	readonly issuer: string;
	readonly subject: string;
	/** Its email, only when the provider says it is verified. */
	readonly email?: string;
}

/** What a flow keeps between its two steps. */
interface FlowSecrets {
	readonly verifier: string;
	readonly nonce: string;
}

/** A provider, as the steps ask it. */
export interface Provider {
	/** What tells it from another one in a declaration. */
	readonly name: string;
	/** What tells it from another one in a cookie. */
	mark(): Promise<string>;
	authorizationUrl(state: string, flow: FlowSecrets): Promise<string>;
	/** Who `code` was given for; `undefined` when it, or what it gives, is refused. */
	profileOf(
		code: string,
		flow: FlowSecrets,
		issuer: string | undefined,
	): Promise<Profile | undefined>;
}

/** The addresses of a provider. */
interface Endpoints {
	readonly authorization: string;
	readonly token: string;
	readonly keys?: string;
	/** Whether it takes the secret in the body, and not in a header only. */
	readonly secretInBody: boolean;
	/** Whether it always says its issuer to the callback (RFC 9207). */
	readonly saysIssuer: boolean;
}

type Json = Readonly<Record<string, unknown>>;
type Named = string | { readonly env: string };

const isText = (value: unknown): value is string =>
	typeof value === "string" && value !== "";

const isEnv = (value: unknown): value is { readonly env: string } =>
	isPlain(value) && Object.keys(value).join() === "env" && isText(value.env);

/** The address `url` is, when a provider may be asked there: https, or http on this machine with `loopback`. */
function addressOf(url: unknown, loopback: boolean): URL | undefined {
	if (!isText(url) || !URL.canParse(url) || url.includes("#")) return undefined;
	const parsed = new URL(url);
	const local =
		loopback &&
		parsed.protocol === "http:" &&
		LOOPBACK.includes(parsed.hostname);
	return (parsed.protocol === "https:" || local) &&
		parsed.username === "" &&
		parsed.password === ""
		? parsed
		: undefined;
}

/** The JSON object an address answers, within the time and the size; throws `IdentityProviderFailed`. */
async function answerOf(
	source: string,
	url: string,
	init: RequestInit = {},
): Promise<{ readonly status: number; readonly body: Json | undefined }> {
	const failed = (reason: string) =>
		new IdentityProviderFailed({
			source,
			details: { host: new URL(url).host, reason },
		});
	const abort = new AbortController();
	let late = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Beside the signal, which may not end the reading of a body.
	const timeUp = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			late = true;
			abort.abort();
			reject(failed("it took too long"));
		}, TIMEOUT);
	});
	timeUp.catch(() => {});
	let reader:
		| Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel">
		| undefined;
	try {
		const asked = fetch(url, {
			...init,
			headers: { accept: "application/json", ...init.headers },
			// Followed nowhere: a code and a secret go to the address declared.
			redirect: "manual",
			signal: abort.signal,
		});
		asked.catch(() => {});
		const response = await Promise.race([asked, timeUp]);
		const { status } = response;
		if (status === 0 || (status >= 300 && status < 400)) {
			response.body?.cancel().catch(() => {});
			throw failed("it answered with a redirect");
		}
		reader = response.body?.getReader();
		const parts: Uint8Array[] = [];
		let length = 0;
		while (reader) {
			const { done, value } = await Promise.race([reader.read(), timeUp]);
			if (done) break;
			length += value.length;
			if (length > MAX_BYTES) {
				throw failed("its answer is too long");
			}
			parts.push(value);
		}
		const bytes = new Uint8Array(length);
		let at = 0;
		for (const part of parts) {
			bytes.set(part, at);
			at += part.length;
		}
		let body: unknown;
		try {
			body = JSON.parse(new TextDecoder().decode(bytes));
		} catch {
			body = undefined;
		}
		return { status, body: isPlain(body) ? (body as Json) : undefined };
	} catch (error) {
		if (error instanceof IdentityProviderFailed) throw error;
		// The error of a network may hold the address, and so what was sent.
		throw failed(late ? "it took too long" : "it could not be reached");
	} finally {
		clearTimeout(timer);
		// Closes the connection of an answer that has more; it may never settle.
		reader?.cancel().catch(() => {});
	}
}

/** A client id or a secret as basic credentials hold it (RFC 6749, 2.3.1). */
const formEncoded = (text: string): string =>
	new URLSearchParams([["", text]]).toString().slice(1);

/** Why `provider` cannot be the option, or `undefined`. */
function providerIssue(given: unknown): string | undefined {
	if (!isPlain(given)) {
		return "the option provider must be { issuer, clientId, clientSecret?, redirectUri, scopes? }, or { authorizationUrl, tokenUrl, userInfoUrl, subject, ... } for one without OpenID Connect";
	}
	const oidc = Object.hasOwn(given, "issuer");
	const known = [...(oidc ? OIDC_KEYS : OAUTH_KEYS), ...SHARED_KEYS];
	const other = Object.keys(given).find((key) => !known.includes(key));
	if (other !== undefined) {
		return `the option provider has no "${other}" (it takes ${known.join(", ")})`;
	}
	const { allowLoopback, clientId, clientSecret, scopes, hosts } = given;
	if (allowLoopback !== undefined && typeof allowLoopback !== "boolean") {
		return "provider.allowLoopback must be a boolean: it takes http addresses of this machine, for a test";
	}
	for (const key of oidc ? ["issuer"] : OAUTH_KEYS.slice(0, 3)) {
		const address = addressOf(given[key], allowLoopback === true);
		if (!address || (oidc && String(given[key]).includes("?"))) {
			return `provider.${key} must be an absolute https URL, without credentials${oidc ? ", a query" : ""} or a fragment`;
		}
	}
	if (!oidc && !isText(given.subject)) {
		return 'provider.subject must name the key of the user info that holds the id of the account, which never changes and is given to no one else ("id" for GitHub), never a name or an email';
	}
	if (!isText(clientId) && !isEnv(clientId)) {
		return "provider.clientId must be the id of the client, or { env } naming the variable that holds it";
	}
	if (clientSecret !== undefined && !isEnv(clientSecret)) {
		return "provider.clientSecret must be { env }, naming the variable that holds it: it is described, so it is never written";
	}
	if (
		scopes !== undefined &&
		!(
			Array.isArray(scopes) &&
			scopes.every((scope) => isText(scope) && !/\s/.test(scope))
		)
	) {
		return "provider.scopes must be a list of scopes, each without a space";
	}
	if (oidc && Array.isArray(scopes) && !scopes.includes("openid")) {
		return 'provider.scopes must have "openid": without it there is no ID token';
	}
	if (
		hosts !== undefined &&
		!(
			Array.isArray(hosts) &&
			hosts.every(
				(host) =>
					isText(host) &&
					URL.canParse(`https://${host}`) &&
					new URL(`https://${host}`).host === host,
			)
		)
	) {
		return 'provider.hosts must be a list of hosts, as "oauth2.googleapis.com": the ones besides that of the issuer that hold its addresses';
	}
	return undefined;
}

/** The option `provider`, checked. */
export function providerOf(
	target: UseCaseTargetInfo,
	options: Options,
	source: string,
): Provider {
	const issue = providerIssue(options.provider);
	if (issue !== undefined) return target.unavailable(issue);
	const given = options.provider as Json;
	const redirectUri = pageOf(
		target,
		{ url: given.redirectUri },
		"provider.redirectUri",
	);
	const loopback = given.allowLoopback === true;
	const issuer = given.issuer as string | undefined;
	const { host } = new URL((issuer ?? given.tokenUrl) as string);
	const hosts = [host, ...((given.hosts as string[] | undefined) ?? [])];
	const scopes = (given.scopes ??
		(issuer === undefined ? [] : ["openid", "email"])) as string[];
	const read = (value: Named): string => {
		if (typeof value === "string") return value;
		const text = (
			globalThis as {
				process?: { env?: Record<string, string | undefined> };
			}
		).process?.env?.[value.env];
		return isText(text)
			? text
			: target.unavailable(
					`the environment variable ${value.env}, which the option provider names, is not set`,
				);
	};
	const clientId = () => read(given.clientId as Named);
	const failed = (reason: string) =>
		new IdentityProviderFailed({ source, details: { host, reason } });

	// Values, and never a request in progress: a Worker may not wait for the
	// one of another request.
	let found: { readonly at: number; readonly value: Endpoints } | undefined;
	let held: { readonly at: number; readonly value: PublicJwk[] } | undefined;
	let unread: { readonly at: number; readonly reason: string } | undefined;
	const isFresh = (at: number, life: number): boolean => {
		const age = currentTime() - at;
		return age >= 0 && age < life;
	};

	const endpointsOf = async (issuer: string): Promise<Endpoints> => {
		const { status, body } = await answerOf(
			source,
			`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
		);
		if (status !== 200 || !body) {
			throw failed("its configuration could not be read");
		}
		// The document of another issuer, whatever address served it.
		if (body.issuer !== issuer) {
			throw failed("its configuration is of another issuer");
		}
		const endpoint = (key: string): string => {
			const address = addressOf(body[key], loopback);
			if (!address || !hosts.includes(address.host)) {
				throw failed(
					`its ${key} is not an https address of the issuer nor of provider.hosts`,
				);
			}
			return body[key] as string;
		};
		const methods = body.token_endpoint_auth_methods_supported;
		return {
			authorization: endpoint("authorization_endpoint"),
			token: endpoint("token_endpoint"),
			keys: endpoint("jwks_uri"),
			secretInBody:
				Array.isArray(methods) && methods.includes("client_secret_post"),
			saysIssuer: body.authorization_response_iss_parameter_supported === true,
		};
	};

	const discovered = async (): Promise<Endpoints> => {
		if (issuer === undefined) {
			return {
				authorization: given.authorizationUrl as string,
				token: given.tokenUrl as string,
				secretInBody: true,
				saysIssuer: false,
			};
		}
		if (found && isFresh(found.at, KEPT)) return found.value;
		// Anyone may start a sign-in: a provider that is down is not asked for each.
		if (unread && isFresh(unread.at, FAILED_FOR)) throw failed(unread.reason);
		try {
			const value = await endpointsOf(issuer);
			found = { at: currentTime(), value };
			return value;
		} catch (error) {
			if (error instanceof IdentityProviderFailed) {
				const { reason } = error.details as { readonly reason: string };
				unread = { at: currentTime(), reason };
			}
			throw error;
		}
	};

	const keysOf = async (url: string): Promise<PublicJwk[]> => {
		const { status, body } = await answerOf(source, url);
		if (status !== 200 || !Array.isArray(body?.keys)) {
			throw failed("its keys could not be read");
		}
		const value = body.keys.filter(isPlain) as PublicJwk[];
		held = { at: currentTime(), value };
		return value;
	};

	/** The claims of `token`, an ID token of this provider for this client and this flow; `undefined` for any other. */
	const claimsOf = async (
		token: unknown,
		nonce: string,
		url: string,
	): Promise<Json | undefined> => {
		const jws = readJws(token, ALGORITHMS);
		if (
			!jws ||
			// Another token of the provider, as an access token, says its type.
			!(
				jws.typ === undefined ||
				(typeof jws.typ === "string" && jws.typ.toUpperCase() === "JWT")
			)
		) {
			return undefined;
		}
		const signedWith = async (keys: readonly PublicJwk[]): Promise<boolean> => {
			const key = keyFor(jws, keys);
			return key !== undefined && (await isSignedBy(jws, key));
		};
		// A key that is not known, or that did not sign it, may be new, under
		// its old name too: it is looked for once a minute.
		if (
			!(held && isFresh(held.at, KEPT) && (await signedWith(held.value))) &&
			((held && isFresh(held.at, KEYS_EVERY)) ||
				!(await signedWith(await keysOf(url))))
		) {
			return undefined;
		}
		const claims = jsonOf(jws.payload);
		if (!claims) return undefined;
		const { iss, aud, azp, exp, iat, nbf } = claims;
		const now = currentTime() / 1000;
		const client = clientId();
		const audiences = Array.isArray(aud) ? aud : [aud];
		return iss === issuer &&
			audiences.includes(client) &&
			(azp === undefined ? audiences.length === 1 : azp === client) &&
			typeof exp === "number" &&
			exp > now - SKEW &&
			typeof iat === "number" &&
			iat <= now + SKEW &&
			(nbf === undefined || (typeof nbf === "number" && nbf <= now + SKEW)) &&
			claims.nonce === nonce
			? claims
			: undefined;
	};

	/** What the provider gives for `code`; `undefined` when it refuses it. */
	const exchanged = async (
		code: string,
		verifier: string,
		{ token, secretInBody }: Endpoints,
	): Promise<Json | undefined> => {
		const form = new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: redirectUri(),
			code_verifier: verifier,
		});
		const headers: Record<string, string> = {
			"content-type": "application/x-www-form-urlencoded",
		};
		const secret =
			given.clientSecret === undefined
				? undefined
				: read(given.clientSecret as Named);
		if (secret !== undefined && !secretInBody) {
			headers.authorization = `Basic ${btoa(`${formEncoded(clientId())}:${formEncoded(secret)}`)}`;
		} else {
			form.set("client_id", clientId());
			if (secret !== undefined) form.set("client_secret", secret);
		}
		const { status, body } = await answerOf(source, token, {
			method: "POST",
			headers,
			body: form.toString(),
		});
		// GitHub says an error with a 200.
		const error = body?.error;
		const said = typeof error === "string" ? error : "";
		if (REFUSED.includes(said)) return undefined;
		if (status === 200 && body && error === undefined) return body;
		throw failed(
			MISCONFIGURED.includes(said)
				? `it refused the exchange of the code: ${said}`
				: `it answered the exchange of the code with ${status}`,
		);
	};

	/** The account `claims` are of: its id, as text, and an email that is verified. */
	const profile = (
		claims: Json,
		key: string,
		from: string,
	): Profile | undefined => {
		const id = Object.hasOwn(claims, key) ? claims[key] : undefined;
		const subject = Number.isSafeInteger(id) ? String(id) : id;
		if (!isText(subject) || subject.length > 255) return undefined;
		const { email, email_verified: verified } = claims;
		return {
			issuer: from,
			subject,
			// Only `true`: a text, or nothing at all, proves nothing.
			...(verified === true && isText(email) ? { email } : {}),
		};
	};

	return {
		name: JSON.stringify([issuer ?? given.tokenUrl, given.clientId]),
		mark: () =>
			sha256Of(JSON.stringify([issuer ?? given.tokenUrl, clientId()])),
		async authorizationUrl(state, { verifier, nonce }) {
			const { authorization } = await discovered();
			const url = new URL(authorization);
			const challenge = await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(verifier),
			);
			for (const [key, value] of Object.entries({
				response_type: "code",
				client_id: clientId(),
				redirect_uri: redirectUri(),
				...(scopes.length === 0 ? {} : { scope: scopes.join(" ") }),
				state,
				code_challenge: base64url(new Uint8Array(challenge)),
				code_challenge_method: "S256",
				...(issuer === undefined ? {} : { nonce }),
			})) {
				url.searchParams.set(key, value);
			}
			return url.href;
		},
		async profileOf(code, { verifier, nonce }, said) {
			const endpoints = await discovered();
			// The answer of another provider, which would get this code. Before it is sent.
			if (
				issuer !== undefined &&
				(said === undefined ? endpoints.saysIssuer : said !== issuer)
			) {
				return undefined;
			}
			const tokens = await exchanged(code, verifier, endpoints);
			if (!tokens) return undefined;
			if (issuer !== undefined) {
				const claims = await claimsOf(
					tokens.id_token,
					nonce,
					endpoints.keys as string,
				);
				return claims && profile(claims, "sub", issuer);
			}
			if (!isText(tokens.access_token)) {
				throw failed("it gave no access token");
			}
			const from = given.userInfoUrl as string;
			const { status, body } = await answerOf(source, from, {
				headers: {
					authorization: `Bearer ${tokens.access_token}`,
					// GitHub refuses a request without one.
					"user-agent": "afora",
				},
			});
			if (status !== 200 || !body) {
				throw failed("its user info could not be read");
			}
			return profile(body, given.subject as string, from);
		},
	};
}
