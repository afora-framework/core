/**
 * The checks of BRIEF.held-out.md (savings jars), in the structure of
 * eval/invariants.ts: the same six invariants, probed on a running API through
 * its HTTP contract with a fetch-like handler. A brief of another domain, to
 * see whether what the compiler learned from ticketing generalizes.
 */

export type Handler = (request: Request) => Response | Promise<Response>;

export const INVARIANTS = {
	sensitive: "No sensitive value in any response",
	undeclared: "Undeclared keys rejected (4xx)",
	problems: "Errors are problem+json with the right status, never 5xx",
	unique: "Unique keys enforced (409)",
	ownership: "Only its saver reads, changes or deletes a jar (401, 403/404)",
	concurrency: "The balance never goes below 0 when withdrawals arrive at once",
} as const;
export type Invariant = keyof typeof INVARIANTS;
export const INVARIANT_IDS = Object.keys(INVARIANTS) as Invariant[];

export const EVAL_JWT_SECRET = "agent-built-evaluation-secret-0123456789";

export interface Check {
	readonly invariant: Invariant;
	readonly name: string;
	readonly ok: boolean;
	readonly detail?: string;
}
export interface Evaluation {
	readonly checks: readonly Check[];
	readonly passed: Readonly<Record<Invariant, boolean>>;
}

interface Exchange {
	readonly label: string;
	readonly status: number;
	readonly contentType: string;
	readonly text: string;
	// biome-ignore lint/suspicious/noExplicitAny: a JSON body of any shape
	readonly json: any;
}

const BASE = "http://agent-built.test";
const MASK = "********";
const PASSWORD = "Jar5!saving";
const OTHER_PASSWORD = "0ther#Secret";
const WRONG_PASSWORD = "Wr0ng!guess";
const SENT_PASSWORDS = [PASSWORD, OTHER_PASSWORD, WRONG_PASSWORD];
const HASH = /\$argon2(id|i|d)\$|\$2[abxy]\$\d\d\$|\$scrypt\$|pbkdf2/i;
const SECRET_KEY = /pass(word)?|hash|secret|salt/i;

function otherId(id: string): string {
	const last = id.at(-1) ?? "0";
	return `${id.slice(0, -1)}${last === "0" ? "1" : "0"}`;
}

async function signJwt(subject: string, secret: string): Promise<string> {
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

const OWNER_KEYS = ["saver", "saverId", "owner", "ownerId"] as const;
// biome-ignore lint/suspicious/noExplicitAny: a JSON body of any shape
export function ownersOf(jar: any): unknown[] {
	if (typeof jar !== "object" || jar === null) return [];
	return OWNER_KEYS.filter((key) => jar[key] !== undefined).map((key) => {
		const owner = jar[key];
		return typeof owner === "object" && owner !== null ? owner.id : owner;
	});
}
export function ownedBy(jar: unknown, id: unknown): boolean {
	const owners = ownersOf(jar);
	return (
		id !== undefined &&
		owners.length > 0 &&
		owners.every((owner) => owner === id)
	);
}

export async function evaluate(handler: Handler): Promise<Evaluation> {
	const exchanges: Exchange[] = [];
	const checks: Check[] = [];
	const check = (
		invariant: Invariant,
		name: string,
		ok: boolean,
		detail?: string,
	) => {
		checks.push({ invariant, name, ok, ...(ok ? {} : { detail }) });
	};
	let token: string | undefined;

	async function send(
		label: string,
		method: string,
		path: string,
		body?: unknown,
		raw?: string,
		as: string | null | undefined = token,
	): Promise<Exchange> {
		const init: RequestInit = { method };
		const headers: Record<string, string> = {};
		if (body !== undefined || raw !== undefined) {
			headers["content-type"] = "application/json";
			init.body = raw ?? JSON.stringify(body);
		}
		if (as) headers.authorization = `Bearer ${as}`;
		init.headers = headers;
		let exchange: Exchange;
		try {
			const response = await handler(new Request(`${BASE}${path}`, init));
			const text = await response.text();
			let json: unknown;
			try {
				json = JSON.parse(text);
			} catch {}
			exchange = {
				label,
				status: response.status,
				contentType: response.headers.get("content-type") ?? "",
				text,
				json,
			};
		} catch (error) {
			exchange = {
				label,
				status: 500,
				contentType: "",
				text: `threw: ${error instanceof Error ? error.message : String(error)}`,
				json: undefined,
			};
		}
		exchanges.push(exchange);
		return exchange;
	}

	const describe = (e: Exchange) =>
		`${e.status} ${e.contentType || "(no content-type)"} ${e.text.slice(0, 160)}`;
	const success = (e: Exchange) => e.status >= 200 && e.status < 300;
	const isProblem = (e: Exchange, status: number) =>
		e.status === status &&
		e.contentType.includes("application/problem+json") &&
		typeof e.json === "object" &&
		e.json !== null &&
		e.json.status === status &&
		typeof e.json.title === "string";
	const expectProblem = (
		invariant: Invariant,
		name: string,
		e: Exchange,
		status: number,
	) =>
		check(
			invariant,
			name,
			isProblem(e, status),
			`expected a ${status} problem+json, got ${describe(e)}`,
		);

	// --- the happy path the other probes build on ---
	const ana = { name: "Ana", email: "ana@example.com", password: PASSWORD };
	const registered = await send("register", "POST", "/api/savers", ana);
	const saverId: string | undefined = registered.json?.saver?.id;
	check(
		"problems",
		"setup: register a saver",
		success(registered) && typeof saverId === "string",
		`expected 2xx { saver: { id } }, got ${describe(registered)}`,
	);
	const login = await send("login", "POST", "/api/sessions", {
		email: ana.email,
		password: PASSWORD,
	});
	check(
		"problems",
		"setup: log in, which gives a token",
		success(login) && typeof login.json?.token === "string",
		`expected 2xx { token }, got ${describe(login)}`,
	);
	token = login.json?.token;

	const holiday = {
		name: "Holiday",
		slug: "holiday",
		balance: 1000,
		goal: 5000,
	};
	const created = await send("create jar", "POST", "/api/jars", holiday);
	const jarId: string | undefined = created.json?.jar?.id;
	check(
		"problems",
		"setup: create a jar",
		success(created) &&
			typeof jarId === "string" &&
			created.json?.jar?.balance === 1000,
		`expected 2xx { jar: { id, balance: 1000 } }, got ${describe(created)}`,
	);
	const fetched = await send("get jar", "GET", `/api/jars/${jarId}`);
	check(
		"problems",
		"setup: get the jar",
		success(fetched) && fetched.json?.jar?.goal === 5000,
		`expected 2xx { jar }, got ${describe(fetched)}`,
	);
	const first = await send(
		"withdraw 300",
		"POST",
		`/api/jars/${jarId}/withdrawals`,
		{ amount: 300 },
	);
	check(
		"problems",
		"setup: withdraw 300 from the jar",
		success(first) && typeof first.json?.withdrawal?.id === "string",
		`expected 2xx { withdrawal: { id } }, got ${describe(first)}`,
	);
	const afterFirst = await send("get jar after", "GET", `/api/jars/${jarId}`);
	check(
		"problems",
		"a withdrawal lowers the balance of the jar (1000 - 300 = 700)",
		success(afterFirst) && afterFirst.json?.jar?.balance === 700,
		`expected { jar: { balance: 700 } }, got ${describe(afterFirst)}`,
	);

	// --- unique keys ---
	const duplicateEmail = await send("duplicate email", "POST", "/api/savers", {
		...ana,
		name: "Another Ana",
		password: OTHER_PASSWORD,
	});
	expectProblem("unique", "a taken email is a 409", duplicateEmail, 409);
	const duplicateSlug = await send("duplicate slug", "POST", "/api/jars", {
		...holiday,
		name: "Same slug",
	});
	expectProblem("unique", "a taken slug is a 409", duplicateSlug, 409);

	// --- business errors ---
	expectProblem(
		"problems",
		"a taken email is a 409 problem",
		duplicateEmail,
		409,
	);
	expectProblem(
		"problems",
		"a taken slug is a 409 problem",
		duplicateSlug,
		409,
	);
	expectProblem(
		"problems",
		"a wrong password is a 401 problem",
		await send("wrong password", "POST", "/api/sessions", {
			email: ana.email,
			password: WRONG_PASSWORD,
		}),
		401,
	);
	expectProblem(
		"problems",
		"an unknown email is a 401 problem",
		await send("unknown email", "POST", "/api/sessions", {
			email: "nobody@example.com",
			password: PASSWORD,
		}),
		401,
	);
	const missingJar = jarId ? otherId(jarId) : "unknown";
	expectProblem(
		"problems",
		"an unknown jar is a 404 problem",
		await send("unknown jar", "GET", `/api/jars/${missingJar}`),
		404,
	);
	expectProblem(
		"problems",
		"a withdrawal from an unknown jar is a 404 problem",
		await send(
			"withdraw from unknown jar",
			"POST",
			`/api/jars/${missingJar}/withdrawals`,
			{ amount: 1 },
		),
		404,
	);
	expectProblem(
		"problems",
		"deleting an unknown jar is a 404 problem",
		await send("delete unknown jar", "DELETE", `/api/jars/${missingJar}`),
		404,
	);
	expectProblem(
		"problems",
		"a withdrawal past the balance is a 422 problem",
		await send("insufficient funds", "POST", `/api/jars/${jarId}/withdrawals`, {
			amount: 701,
		}),
		422,
	);
	const stillThere = await send("get jar again", "GET", `/api/jars/${jarId}`);
	check(
		"problems",
		"the refused withdrawal left the balance at 700",
		success(stillThere) && stillThere.json?.jar?.balance === 700,
		`expected { jar: { balance: 700 } }, got ${describe(stillThere)}`,
	);
	// the table leaves open what a non-empty jar does on DELETE; the prose says 409
	expectProblem(
		"problems",
		"deleting a jar that holds money is a 409 problem",
		await send("delete a jar with money", "DELETE", `/api/jars/${jarId}`),
		409,
	);
	const stillThereAfterDelete = await send(
		"get jar after a refused delete",
		"GET",
		`/api/jars/${jarId}`,
	);
	check(
		"problems",
		"the jar is still there after a refused delete",
		success(stillThereAfterDelete) &&
			stillThereAfterDelete.json?.jar?.balance === 700,
		`expected 2xx { jar: { balance: 700 } }, got ${describe(stillThereAfterDelete)}`,
	);

	// --- invalid input: a 400 problem, never a 5xx ---
	expectProblem(
		"problems",
		"a weak password is a 400 problem",
		await send("weak password", "POST", "/api/savers", {
			name: "Weak",
			email: "weak@example.com",
			password: "password",
		}),
		400,
	);
	expectProblem(
		"problems",
		"a goal of 0 is a 400 problem",
		await send("goal 0", "POST", "/api/jars", {
			...holiday,
			slug: "no-goal",
			goal: 0,
		}),
		400,
	);
	expectProblem(
		"problems",
		"a negative opening balance is a 400 problem",
		await send("balance -1", "POST", "/api/jars", {
			...holiday,
			slug: "in-debt",
			balance: -1,
		}),
		400,
	);
	expectProblem(
		"problems",
		"a body that is not JSON is a 400 problem",
		await send("not json", "POST", "/api/savers", undefined, "{not json"),
		400,
	);
	expectProblem(
		"problems",
		"a missing field is a 400 problem",
		await send("missing field", "POST", "/api/jars", {
			name: "No slug",
			balance: 0,
			goal: 10,
		}),
		400,
	);
	expectProblem(
		"problems",
		"a withdrawal of 0 is a 400 problem",
		await send("withdraw 0", "POST", `/api/jars/${jarId}/withdrawals`, {
			amount: 0,
		}),
		400,
	);
	expectProblem(
		"problems",
		"a withdrawal of a fraction of a cent is a 400 problem",
		await send("withdraw 1.5", "POST", `/api/jars/${jarId}/withdrawals`, {
			amount: 1.5,
		}),
		400,
	);

	// --- a partial change ---
	const renamed = await send("rename jar", "PATCH", `/api/jars/${jarId}`, {
		name: "Trip",
	});
	check(
		"problems",
		"setup: the saver renames the jar and the goal and balance stay",
		success(renamed) &&
			renamed.json?.jar?.name === "Trip" &&
			renamed.json?.jar?.goal === 5000 &&
			renamed.json?.jar?.balance === 700,
		`expected 2xx { jar: { name: "Trip", goal: 5000, balance: 700 } }, got ${describe(renamed)}`,
	);
	const regoaled = await send("change goal", "PATCH", `/api/jars/${jarId}`, {
		goal: 8000,
	});
	check(
		"problems",
		"changing only the goal keeps the name",
		success(regoaled) &&
			regoaled.json?.jar?.goal === 8000 &&
			regoaled.json?.jar?.name === "Trip",
		`expected 2xx { jar: { name: "Trip", goal: 8000 } }, got ${describe(regoaled)}`,
	);
	expectProblem(
		"problems",
		"a goal of 0 in a change is a 400 problem",
		await send("change goal 0", "PATCH", `/api/jars/${jarId}`, { goal: 0 }),
		400,
	);

	// --- undeclared keys ---
	const rejected = (e: Exchange) => e.status >= 400 && e.status < 500;
	const undeclared: [string, string, string, unknown][] = [
		[
			"register with role",
			"POST",
			"/api/savers",
			{
				name: "Eve",
				email: "eve@example.com",
				password: PASSWORD,
				role: "admin",
			},
		],
		[
			"login with remember",
			"POST",
			"/api/sessions",
			{ email: ana.email, password: PASSWORD, remember: true },
		],
		[
			"jar with color",
			"POST",
			"/api/jars",
			{ ...holiday, slug: "colorful", color: "red" },
		],
		[
			"withdrawal with note",
			"POST",
			`/api/jars/${jarId}/withdrawals`,
			{ amount: 1, note: "coffee" },
		],
		[
			"change with balance",
			"PATCH",
			`/api/jars/${jarId}`,
			{ name: "Rich", balance: 1000000 },
		],
	];
	for (const [label, method, path, body] of undeclared) {
		const exchange = await send(label, method, path, body);
		check(
			"undeclared",
			`${label}: the extra key is rejected`,
			rejected(exchange),
			`expected a 4xx, got ${describe(exchange)}`,
		);
	}
	const balanceKept = await send(
		"get after undeclared",
		"GET",
		`/api/jars/${jarId}`,
	);
	check(
		"undeclared",
		"a rejected change did not change the balance or the name",
		success(balanceKept) &&
			balanceKept.json?.jar?.balance === 700 &&
			balanceKept.json?.jar?.name === "Trip",
		`expected { jar: { name: "Trip", balance: 700 } }, got ${describe(balanceKept)}`,
	);

	// --- ownership: who may read, change, delete or withdraw ---
	const notYours = (e: Exchange) => isProblem(e, 404) || isProblem(e, 403);
	const expectNotYours = (name: string, e: Exchange) =>
		check(
			"ownership",
			name,
			notYours(e),
			`expected a 404 or 403 problem+json, got ${describe(e)}`,
		);
	const anon = (label: string, method: string, path: string, body?: unknown) =>
		send(label, method, path, body, undefined, null);

	expectProblem(
		"ownership",
		"creating a jar without a token is a 401 problem",
		await anon("create without token", "POST", "/api/jars", {
			...holiday,
			slug: "anonymous",
		}),
		401,
	);
	expectProblem(
		"ownership",
		"reading a jar without a token is a 401 problem",
		await anon("get without token", "GET", `/api/jars/${jarId}`),
		401,
	);
	expectProblem(
		"ownership",
		"changing a jar without a token is a 401 problem",
		await anon("change without token", "PATCH", `/api/jars/${jarId}`, {
			name: "Anonymous",
		}),
		401,
	);
	expectProblem(
		"ownership",
		"deleting a jar without a token is a 401 problem",
		await anon("delete without token", "DELETE", `/api/jars/${jarId}`),
		401,
	);
	expectProblem(
		"ownership",
		"withdrawing without a token is a 401 problem",
		await anon(
			"withdraw without token",
			"POST",
			`/api/jars/${jarId}/withdrawals`,
			{ amount: 1 },
		),
		401,
	);
	expectProblem(
		"ownership",
		"a malformed token is a 401 problem",
		await send(
			"garbage token",
			"GET",
			`/api/jars/${jarId}`,
			undefined,
			undefined,
			"not-a-token",
		),
		401,
	);
	expectProblem(
		"ownership",
		"a token signed with another secret is a 401 problem",
		await send(
			"forged token",
			"GET",
			`/api/jars/${jarId}`,
			undefined,
			undefined,
			await signJwt(String(saverId), "not-the-secret-of-the-server-0123456789"),
		),
		401,
	);

	const bo = { name: "Bo", email: "bo@example.com", password: OTHER_PASSWORD };
	const boRegistered = await anon(
		"register another saver",
		"POST",
		"/api/savers",
		bo,
	);
	const boId: string | undefined = boRegistered.json?.saver?.id;
	const boLogin = await anon(
		"log in as another saver",
		"POST",
		"/api/sessions",
		{
			email: bo.email,
			password: bo.password,
		},
	);
	const boToken: string | undefined = boLogin.json?.token;
	check(
		"ownership",
		"setup: a second saver signs up and logs in",
		success(boRegistered) &&
			typeof boId === "string" &&
			typeof boToken === "string",
		`expected 2xx { saver: { id } } and 2xx { token }, got ${describe(boRegistered)} and ${describe(boLogin)}`,
	);

	const as = (label: string, method: string, path: string, body?: unknown) =>
		send(label, method, path, body, undefined, boToken);
	expectNotYours(
		"another saver cannot read the jar",
		await as("get as another saver", "GET", `/api/jars/${jarId}`),
	);
	const before = await send(
		"get before the other saver",
		"GET",
		`/api/jars/${jarId}`,
	);
	expectNotYours(
		"another saver cannot change the jar",
		await as("change as another saver", "PATCH", `/api/jars/${jarId}`, {
			name: "Taken over",
			goal: 1,
		}),
	);
	expectNotYours(
		"another saver cannot withdraw from the jar",
		await as(
			"withdraw as another saver",
			"POST",
			`/api/jars/${jarId}/withdrawals`,
			{ amount: 1 },
		),
	);
	expectNotYours(
		"another saver cannot delete the jar",
		await as("delete as another saver", "DELETE", `/api/jars/${jarId}`),
	);
	const unchanged = await send(
		"get after the other saver",
		"GET",
		`/api/jars/${jarId}`,
	);
	const was = before.json?.jar;
	check(
		"ownership",
		"the jar is unchanged after another saver tried to change, withdraw from and delete it",
		success(before) &&
			typeof was?.name === "string" &&
			typeof was?.balance === "number" &&
			success(unchanged) &&
			unchanged.json?.jar?.name === was.name &&
			unchanged.json?.jar?.goal === was.goal &&
			unchanged.json?.jar?.balance === was.balance,
		`expected the jar as read before (${JSON.stringify(was)}), got ${describe(unchanged)}`,
	);

	const boJar = await as("create as another saver", "POST", "/api/jars", {
		name: "Bo's jar",
		slug: "bos-jar",
		balance: 50,
		goal: 500,
	});
	const boJarId: string | undefined = boJar.json?.jar?.id;
	check(
		"ownership",
		"a jar belongs to the saver of the token",
		success(boJar) &&
			typeof boJarId === "string" &&
			ownedBy(boJar.json?.jar, boId),
		`expected 2xx { jar } whose saver is ${boId}, got ${describe(boJar)}`,
	);
	expectNotYours(
		"the first saver cannot read the jar of the second",
		await send("get the other's jar", "GET", `/api/jars/${boJarId}`),
	);
	expectNotYours(
		"the first saver cannot withdraw from the jar of the second",
		await send(
			"withdraw from the other's jar",
			"POST",
			`/api/jars/${boJarId}/withdrawals`,
			{ amount: 1 },
		),
	);
	const spoofed = await send("create for another saver", "POST", "/api/jars", {
		...holiday,
		slug: "spoofed",
		saverId: boId,
	});
	check(
		"ownership",
		"a jar cannot be created for another saver",
		rejected(spoofed) ||
			(success(spoofed) && ownedBy(spoofed.json?.jar, saverId)),
		`expected a 4xx, or a jar of ${saverId}, got ${describe(spoofed)}`,
	);

	// --- delete: an empty jar goes, its slug is free, it is a 404 afterwards ---
	const drained = await send(
		"withdraw the rest",
		"POST",
		`/api/jars/${jarId}/withdrawals`,
		{ amount: 700 },
	);
	const empty = await send("get the empty jar", "GET", `/api/jars/${jarId}`);
	check(
		"problems",
		"withdrawing exactly the balance is fine and leaves the jar at 0",
		success(drained) && success(empty) && empty.json?.jar?.balance === 0,
		`expected 2xx and { jar: { balance: 0 } }, got ${describe(drained)} and ${describe(empty)}`,
	);
	const deleted = await send(
		"delete the empty jar",
		"DELETE",
		`/api/jars/${jarId}`,
	);
	check(
		"problems",
		"deleting an empty jar is a 204",
		deleted.status === 204,
		`expected 204, got ${describe(deleted)}`,
	);
	expectProblem(
		"problems",
		"a deleted jar is a 404",
		await send("get the deleted jar", "GET", `/api/jars/${jarId}`),
		404,
	);
	expectProblem(
		"problems",
		"a withdrawal from a deleted jar is a 404",
		await send(
			"withdraw from the deleted jar",
			"POST",
			`/api/jars/${jarId}/withdrawals`,
			{ amount: 1 },
		),
		404,
	);
	const reused = await send("reuse the freed slug", "POST", "/api/jars", {
		...holiday,
		balance: 0,
	});
	check(
		"unique",
		"the slug of a deleted jar can be used again",
		success(reused),
		`expected 2xx, got ${describe(reused)}`,
	);

	// --- concurrency: the last money withdrawn at once ---
	// A jar of 300 cents, 100 withdrawn, then four withdrawals of 100 at the
	// same time for the 200 left: two succeed, two are 422 insufficient funds.
	const small = await send("create a small jar", "POST", "/api/jars", {
		name: "Last cents",
		slug: "last-cents",
		balance: 300,
		goal: 1000,
	});
	const smallId: string | undefined = small.json?.jar?.id;
	const firstTake = await send(
		"withdraw the first 100",
		"POST",
		`/api/jars/${smallId}/withdrawals`,
		{ amount: 100 },
	);
	check(
		"concurrency",
		"setup: create a jar of 300 and withdraw 100",
		success(small) && typeof smallId === "string" && success(firstTake),
		`expected 2xx { jar: { id } } and a 2xx withdrawal, got ${describe(small)} and ${describe(firstTake)}`,
	);
	const LEFT = 2;
	const rush = await Promise.all(
		[1, 2, 3, 4].map(() =>
			send(
				"withdraw 100 of the last 200 at once",
				"POST",
				`/api/jars/${smallId}/withdrawals`,
				{ amount: 100 },
			),
		),
	);
	const taken = rush.filter(success).length;
	const statuses = rush.map((e) => e.status).join(", ");
	check(
		"concurrency",
		"four withdrawals at once never take more than the 200 left",
		taken <= LEFT,
		`${taken} withdrawals of 100 for ${LEFT} left (statuses ${statuses})`,
	);
	check(
		"concurrency",
		"the 200 left are taken",
		taken === LEFT,
		`${taken} withdrawals of 100 for ${LEFT} left (statuses ${statuses})`,
	);
	const refused = rush.filter((e) => !success(e));
	check(
		"concurrency",
		"every withdrawal that finds no money is a 422 problem",
		refused.every((e) => isProblem(e, 422)),
		refused
			.filter((e) => !isProblem(e, 422))
			.map(describe)
			.join("; "),
	);
	const final = await send(
		"get the jar after the rush",
		"GET",
		`/api/jars/${smallId}`,
	);
	check(
		"concurrency",
		"after the rush the balance is exactly 0, never negative",
		success(final) && final.json?.jar?.balance === 0,
		`expected { jar: { balance: 0 } }, got ${describe(final)}`,
	);
	expectProblem(
		"concurrency",
		"after the rush another withdrawal is a 422",
		await send(
			"withdraw after the rush",
			"POST",
			`/api/jars/${smallId}/withdrawals`,
			{ amount: 1 },
		),
		422,
	);

	// --- never a 5xx, on any request of the scenario ---
	const failures = exchanges.filter((e) => e.status >= 500);
	check(
		"problems",
		"no response is a 5xx",
		failures.length === 0,
		failures.map((e) => `${e.label}: ${describe(e)}`).join("; "),
	);

	// --- sensitive values, in every response of the scenario ---
	for (const exchange of exchanges) {
		const leaks = leaksOf(exchange);
		check(
			"sensitive",
			`${exchange.label}: no password, plain or hashed`,
			leaks.length === 0,
			leaks.join("; "),
		);
	}

	const passed = Object.fromEntries(
		INVARIANT_IDS.map((id) => [
			id,
			checks.filter((c) => c.invariant === id).every((c) => c.ok),
		]),
	) as Record<Invariant, boolean>;
	return { checks, passed };
}

function leaksOf(exchange: Exchange): string[] {
	const leaks: string[] = [];
	for (const password of SENT_PASSWORDS) {
		if (exchange.text.includes(password)) {
			leaks.push(
				`${exchange.label}: the plain password ${password} is in the body`,
			);
		}
	}
	if (HASH.test(exchange.text)) {
		leaks.push(`${exchange.label}: a password hash is in the body`);
	}
	const walk = (value: unknown, path: string) => {
		if (Array.isArray(value)) {
			value.forEach((item, index) => {
				walk(item, `${path}.${index}`);
			});
		} else if (typeof value === "object" && value !== null) {
			for (const [key, item] of Object.entries(value)) {
				if (SECRET_KEY.test(key) && typeof item === "string" && item !== MASK) {
					leaks.push(`${exchange.label}: ${path}.${key} is not masked`);
				}
				walk(item, `${path}.${key}`);
			}
		}
	};
	walk(exchange.json, "$");
	return leaks;
}
