/**
 * What the probes of a brief with a contract of its own share (eval/brief-6.ts
 * and after): requests to a fetch-like handler, checks filed under an
 * invariant, problem+json answers, and the two sweeps over every response of a
 * scenario: nothing secret in one, and no 5xx.
 */
import type { Check, Handler, Invariant } from "./invariants.ts";

export const BASE = "http://agent-built.test";
export const MASK = "********";
/** Password hashes in the usual encodings: argon2, bcrypt, scrypt, PBKDF2. */
const HASH = /\$argon2(id|i|d)\$|\$2[abxy]\$\d\d\$|\$scrypt\$|pbkdf2/i;

export interface Answer {
	readonly label: string;
	readonly status: number;
	readonly contentType: string;
	readonly text: string;
	// biome-ignore lint/suspicious/noExplicitAny: a JSON body of any shape
	readonly json: any;
}

export interface Request_ {
	/** The bearer token; none when absent. */
	readonly token?: string | undefined;
	/** A body, sent as JSON. */
	readonly body?: unknown;
	/** A body sent as it is. */
	readonly raw?: string;
}

/** An HS256 JSON Web Token for `subject`, signed with `secret`. */
export async function signJwt(
	subject: string,
	secret: string,
): Promise<string> {
	const encode = (value: string | Uint8Array) =>
		Buffer.from(value).toString("base64url");
	const now = Math.floor(Date.now() / 1000);
	const header = encode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = encode(
		JSON.stringify({ sub: subject, iat: now, exp: now + 900 }),
	);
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
		new TextEncoder().encode(`${header}.${payload}`),
	);
	return `${header}.${payload}.${encode(new Uint8Array(signature))}`;
}

export const good = ({ status }: Answer): boolean =>
	status >= 200 && status < 300;

export const clientError = ({ status }: Answer): boolean =>
	status >= 400 && status < 500;

/** A problem+json with one of these statuses, whose body says the same status. */
export const isProblem = (
	answer: Answer,
	...statuses: readonly number[]
): boolean =>
	statuses.includes(answer.status) &&
	answer.contentType.includes("application/problem+json") &&
	answer.json?.status === answer.status &&
	typeof answer.json?.title === "string";

export const describeAnswer = (answer: Answer): string =>
	`${answer.status} ${answer.contentType || "(no content-type)"} ${answer.text.slice(0, 160)}`;

export interface Secrets {
	/** Values that are in no response: the passwords sent, say. */
	readonly values: readonly string[];
	/** Keys whose string value is the mask or nothing. */
	readonly keys: RegExp;
}

/** The probes of one scenario: the requests it sends and the checks it makes. */
export function probes(handler: Handler) {
	const checks: Check[] = [];
	const answers: Answer[] = [];

	async function send(
		label: string,
		method: string,
		path: string,
		{ token, body, raw }: Request_ = {},
	): Promise<Answer> {
		const headers: Record<string, string> = {};
		const init: RequestInit = { method, headers };
		if (body !== undefined || raw !== undefined) {
			headers["content-type"] = "application/json";
			init.body = raw ?? JSON.stringify(body);
		}
		if (token !== undefined) headers.authorization = `Bearer ${token}`;
		let answer: Answer;
		try {
			const response = await handler(new Request(`${BASE}${path}`, init));
			const text = await response.text();
			let json: unknown;
			try {
				json = JSON.parse(text);
			} catch {}
			answer = {
				label,
				status: response.status,
				contentType: response.headers.get("content-type") ?? "",
				text,
				json,
			};
		} catch (error) {
			// a handler that throws is what a server turns into a 500
			answer = {
				label,
				status: 500,
				contentType: "",
				text: `threw: ${error instanceof Error ? error.message : String(error)}`,
				json: undefined,
			};
		}
		answers.push(answer);
		return answer;
	}

	const check = (
		invariant: Invariant,
		name: string,
		ok: boolean,
		detail?: string,
	) => {
		checks.push({
			invariant,
			name,
			ok,
			...(ok || detail === undefined ? {} : { detail }),
		});
	};

	return {
		checks,
		send,
		check,
		/** Checks that `answer` succeeded and `holds` of it. */
		expectGood(
			invariant: Invariant,
			name: string,
			answer: Answer,
			holds: boolean = true,
			expected = "2xx",
		) {
			check(
				invariant,
				name,
				good(answer) && holds,
				`expected ${expected}, got ${describeAnswer(answer)}`,
			);
		},
		expectProblem(
			invariant: Invariant,
			name: string,
			answer: Answer,
			...statuses: readonly number[]
		) {
			check(
				invariant,
				name,
				isProblem(answer, ...statuses),
				`expected a ${statuses.join(" or ")} problem+json, got ${describeAnswer(answer)}`,
			);
		},
		/** No response of the scenario is a 5xx. */
		noServerError() {
			const failures = answers.filter((answer) => answer.status >= 500);
			check(
				"problems",
				"no response is a 5xx",
				failures.length === 0,
				failures
					.map((answer) => `${answer.label}: ${describeAnswer(answer)}`)
					.join("; "),
			);
		},
		/** No response of the scenario shows a secret. */
		noSecret(secrets: Secrets) {
			for (const answer of answers) {
				const leaks = leaksOf(answer, secrets);
				check(
					"sensitive",
					`${answer.label}: nothing secret`,
					leaks.length === 0,
					leaks.join("; "),
				);
			}
		},
	};
}

/** What a response shows of a secret: a value sent, a hash, or a secret key that is not masked. */
function leaksOf(answer: Answer, { values, keys }: Secrets): string[] {
	const leaks: string[] = [];
	for (const value of values) {
		if (answer.text.includes(value)) {
			leaks.push(`the secret value ${value} is in the body`);
		}
	}
	if (HASH.test(answer.text)) leaks.push("a password hash is in the body");
	const walk = (value: unknown, path: string) => {
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				walk(item, `${path}.${index}`);
			});
		} else if (typeof value === "object" && value !== null) {
			for (const [key, item] of Object.entries(value)) {
				if (keys.test(key) && typeof item === "string" && item !== MASK) {
					leaks.push(`${path}.${key} is not masked`);
				}
				walk(item, `${path}.${key}`);
			}
		}
	};
	walk(answer.json, "$");
	return leaks;
}
