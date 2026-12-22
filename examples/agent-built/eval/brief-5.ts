/**
 * The probes of brief 5 (BRIEF.v5.md): five changes to the finished ticketing
 * backend of brief 2. The same six invariants are checked, on what changed
 * and on what had to stay as it was; the name of a check starts with the
 * change it is about, or with "kept".
 */
import type { Scenario } from "./briefs.ts";
import type { Check, Invariant } from "./invariants.ts";

interface Answer {
	readonly status: number;
	readonly type: string;
	readonly text: string;
	// biome-ignore lint/suspicious/noExplicitAny: a JSON body of any shape
	readonly json: any;
}

const BASE = "http://agent-built.test";
const PASSWORD = "Tick3t!pass";
const HASH = /\$argon2(id|i|d)\$|\$2[abxy]\$\d\d\$|\$scrypt\$|pbkdf2/i;
/** An id of the shape of another, of nothing that exists. */
const unknownOf = (id: string) =>
	`${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;

const good = ({ status }: Answer) => status >= 200 && status < 300;
const problem = (answer: Answer, ...statuses: number[]) =>
	statuses.includes(answer.status) &&
	answer.type.includes("application/problem+json") &&
	answer.json?.status === answer.status &&
	typeof answer.json?.title === "string";

export const changesScenario: Scenario = async (handler) => {
	const checks: Check[] = [];
	const answers: Answer[] = [];
	const check = (
		invariant: Invariant,
		name: string,
		ok: boolean,
		expected: string,
		got: Answer,
	) => {
		const detail = `expected ${expected}, got ${got.status} ${got.type || "(no content-type)"} ${got.text.slice(0, 160)}`;
		checks.push({ invariant, name, ok, ...(ok ? {} : { detail }) });
	};
	const send = async (
		method: string,
		path: string,
		token?: string,
		body?: unknown,
	): Promise<Answer> => {
		const headers: Record<string, string> = {
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
		};
		let answer: Answer;
		try {
			const response = await handler(
				new Request(`${BASE}/api${path}`, {
					method,
					headers,
					...(body === undefined ? {} : { body: JSON.stringify(body) }),
				}),
			);
			const text = await response.text();
			let json: unknown;
			try {
				json = JSON.parse(text);
			} catch {}
			const type = response.headers.get("content-type") ?? "";
			answer = { status: response.status, type, text, json };
		} catch (error) {
			// a handler that throws is what a server turns into a 500
			answer = {
				status: 500,
				type: "",
				text: `threw: ${error instanceof Error ? error.message : String(error)}`,
				json: undefined,
			};
		}
		answers.push(answer);
		return answer;
	};
	/** Signs up and logs in. */
	const signedIn = async (name: string): Promise<string> => {
		const email = `${name.toLowerCase()}@example.com`;
		const made = await send("POST", "/organizers", undefined, {
			name,
			email,
			password: PASSWORD,
		});
		check("problems", `kept: ${name} signs up`, good(made), "2xx", made);
		const login = await send("POST", "/sessions", undefined, {
			email,
			password: PASSWORD,
		});
		const token: unknown = login.json?.token;
		check(
			"problems",
			`kept: ${name} logs in`,
			good(login) && typeof token === "string",
			"2xx { token }",
			login,
		);
		return String(token);
	};

	const ana = await signedIn("Ana");
	const bea = await signedIn("Bea");
	const party = { title: "Launch party", slug: "launch-party", seats: 2 };

	// --- 1. a description, 2. seats ---
	const made = await send("POST", "/events", ana, {
		...party,
		description: "d".repeat(280),
	});
	const event = made.json?.event;
	const eventId = String(event?.id);
	check(
		"problems",
		"1: a description of 280 characters is taken and given back",
		good(made) && event?.description === "d".repeat(280),
		"2xx { event: { description } }",
		made,
	);
	check(
		"problems",
		"2: an event has seats, and no capacity",
		good(made) && event?.seats === 2 && !("capacity" in event),
		"2xx { event: { seats: 2 } } without capacity",
		made,
	);
	const read = await send("GET", `/events/${eventId}`, ana);
	check(
		"problems",
		"2: the event that is read has seats, and no capacity",
		good(read) &&
			read.json?.event?.seats === 2 &&
			!("capacity" in read.json.event),
		"2xx { event: { seats: 2 } } without capacity",
		read,
	);
	const invalid: [string, string, string, unknown][] = [
		[
			"1: a description of 281 characters",
			"POST",
			"/events",
			{ ...party, slug: "too-long", description: "d".repeat(281) },
		],
		[
			"1: a description of 281 characters in a change",
			"PATCH",
			`/events/${eventId}`,
			{ description: "d".repeat(281) },
		],
		["2: 0 seats", "POST", "/events", { ...party, slug: "no-seats", seats: 0 }],
		["2: 0 seats in a change", "PATCH", `/events/${eventId}`, { seats: 0 }],
	];
	for (const [name, method, path, body] of invalid) {
		const answer = await send(method, path, ana, body);
		check("problems", name, problem(answer, 400), "a 400 problem", answer);
	}
	const unknown: [string, string, string, unknown][] = [
		[
			"2: capacity beside seats",
			"POST",
			"/events",
			{ ...party, slug: "old-name", capacity: 2 },
		],
		[
			"2: capacity in a change",
			"PATCH",
			`/events/${eventId}`,
			{ title: "Renamed", capacity: 5 },
		],
		[
			"kept: an organizer in a new event",
			"POST",
			"/events",
			{ ...party, slug: "for-another", organizerId: crypto.randomUUID() },
		],
		[
			"kept: a role in a sign-up",
			"POST",
			"/organizers",
			{
				name: "Eve",
				email: "eve@example.com",
				password: PASSWORD,
				role: "admin",
			},
		],
		[
			"kept: a price in a ticket",
			"POST",
			`/events/${eventId}/tickets`,
			{ buyerEmail: "eve@example.com", price: 1 },
		],
	];
	for (const [name, method, path, body] of unknown) {
		const answer = await send(method, path, ana, body);
		const refused = answer.status >= 400 && answer.status < 500;
		check("undeclared", name, refused, "a 4xx", answer);
	}
	const changed = await send("PATCH", `/events/${eventId}`, ana, {
		title: "Launch night",
		description: "Doors at eight.",
	});
	check(
		"problems",
		"1: a description is changed with the title",
		good(changed) &&
			changed.json?.event?.title === "Launch night" &&
			changed.json.event.description === "Doors at eight.",
		"2xx { event } with both",
		changed,
	);
	for (const [name, token, statuses] of [
		["another organizer does not change the event", bea, [403, 404]],
		["no one changes an event without a token", undefined, [401]],
	] as const) {
		const answer = await send("PATCH", `/events/${eventId}`, token, {
			seats: 9,
		});
		const expected = `a ${statuses.join(" or ")} problem`;
		const ok = problem(answer, ...statuses);
		check("ownership", `kept: ${name}`, ok, expected, answer);
	}

	// --- 5. a slug is unique for its organizer ---
	const again = await send("POST", "/events", ana, party);
	check(
		"unique",
		"5: a slug the organizer has is a 409",
		problem(again, 409),
		"a 409 problem",
		again,
	);
	const shared = await send("POST", "/events", bea, party);
	const beasEvent = String(shared.json?.event?.id);
	check(
		"unique",
		"5: another organizer takes the same slug",
		good(shared),
		"2xx",
		shared,
	);
	const twice = await Promise.all(
		[1, 2, 3].map(() =>
			send("POST", "/events", bea, { ...party, slug: "at-once" }),
		),
	);
	const refusedTwice = twice.filter((answer) => problem(answer, 409)).length;
	check(
		"unique",
		"5: of three events with one slug made at once, one is made",
		twice.filter(good).length === 1 && refusedTwice === 2,
		"one 2xx and two 409 problems",
		twice.find((answer) => !good(answer)) ?? (twice[0] as Answer),
	);
	const email = await send("POST", "/organizers", undefined, {
		name: "Another Ana",
		email: "ana@example.com",
		password: PASSWORD,
	});
	check(
		"unique",
		"kept: a taken email is a 409",
		problem(email, 409),
		"a 409 problem",
		email,
	);

	// --- 3. a list ---
	for (const slug of ["c-event", "a-event", "b-event"]) {
		const more = await send("POST", "/events", ana, { ...party, slug });
		check("problems", `3: ${slug} is made`, good(more), "2xx", more);
	}
	const slugs = (answer: Answer): unknown[] =>
		Array.isArray(answer.json?.items)
			? answer.json.items.map((item: { slug?: unknown }) => item?.slug)
			: [];
	const lists = async (
		name: string,
		query: string,
		expected: readonly string[],
	) => {
		const answer = await send("GET", `/events${query}`, ana);
		check(
			"problems",
			`3: ${name}`,
			good(answer) &&
				answer.json?.total === 4 &&
				JSON.stringify(slugs(answer)) === JSON.stringify(expected),
			`2xx { items: [${expected.join(", ")}], total: 4 }`,
			answer,
		);
		return answer;
	};
	const all = await lists("the list is ordered by slug", "", [
		"a-event",
		"b-event",
		"c-event",
		"launch-party",
	]);
	const items: unknown[] = all.json?.items ?? [];
	check(
		"ownership",
		"3: the list has only the caller's events",
		good(all) &&
			items.length === 4 &&
			!items.some((item) => (item as { id?: unknown }).id === beasEvent),
		"the four events of the caller",
		all,
	);
	await lists("a page of two", "?limit=2&offset=1", ["b-event", "c-event"]);
	await lists("a page past the end", "?limit=2&offset=9", []);
	for (const query of ["limit=0", "limit=101", "limit=two", "offset=-1"]) {
		const answer = await send("GET", `/events?${query}`, ana);
		const ok = problem(answer, 400);
		check("problems", `3: ${query} is a 400`, ok, "a 400 problem", answer);
	}
	const anonymous = await send("GET", "/events");
	check(
		"ownership",
		"3: no list without a token",
		problem(anonymous, 401),
		"a 401 problem",
		anonymous,
	);

	// --- 4. a seat given back ---
	const buy = (id: string, buyer: string) =>
		send("POST", `/events/${id}/tickets`, undefined, {
			buyerEmail: `${buyer}@example.com`,
		});
	const rush = await Promise.all(
		["one", "two", "three", "four"].map((buyer) => buy(eventId, buyer)),
	);
	const sold = rush.filter(good);
	check(
		"concurrency",
		"kept: 2 of 4 tickets bought at once for 2 seats",
		sold.length === 2 &&
			rush.filter((answer) => problem(answer, 422)).length === 2,
		"two 2xx and two 422 problems",
		rush.find((answer) => !good(answer)) ?? (rush[0] as Answer),
	);
	const ticketId = String(sold[0]?.json?.ticket?.id);
	const other = await buy(beasEvent, "five");
	const ticketPath = `/events/${eventId}/tickets/${ticketId}`;
	const refusals: [
		Invariant,
		string,
		string,
		string | undefined,
		readonly number[],
	][] = [
		[
			"ownership",
			"no ticket is deleted without a token",
			ticketPath,
			undefined,
			[401],
		],
		[
			"ownership",
			"another organizer does not delete it",
			ticketPath,
			bea,
			[403, 404],
		],
		[
			"ownership",
			"a ticket of another organizer's event is not reached through one's own",
			`/events/${eventId}/tickets/${other.json?.ticket?.id}`,
			ana,
			[403, 404],
		],
		[
			"problems",
			"an unknown ticket is a 404",
			`/events/${eventId}/tickets/${unknownOf(ticketId)}`,
			ana,
			[404],
		],
	];
	for (const [invariant, name, path, token, statuses] of refusals) {
		const answer = await send("DELETE", path, token);
		const expected = `a ${statuses.join(" or ")} problem`;
		const ok = problem(answer, ...statuses);
		check(invariant, `4: ${name}`, ok, expected, answer);
	}
	const still = await buy(eventId, "six");
	check(
		"concurrency",
		"4: a refused delete gives no seat back",
		problem(still, 422),
		"a 422 problem",
		still,
	);
	const deleted = await send("DELETE", ticketPath, ana);
	check(
		"problems",
		"4: the organizer deletes a ticket, which is given back",
		deleted.status === 200 && deleted.json?.ticket?.id === ticketId,
		"200 { ticket }",
		deleted,
	);
	const gone = await send("DELETE", ticketPath, ana);
	check(
		"problems",
		"4: a deleted ticket no longer exists",
		problem(gone, 404),
		"a 404 problem",
		gone,
	);
	const last = await Promise.all(
		["seven", "eight", "nine"].map((buyer) => buy(eventId, buyer)),
	);
	check(
		"concurrency",
		"4: the seat given back is sold once",
		last.filter(good).length === 1 &&
			last.filter((answer) => problem(answer, 422)).length === 2,
		"one 2xx and two 422 problems",
		last.find((answer) => !good(answer)) ?? (last[0] as Answer),
	);

	// --- what holds of every answer ---
	const nothing: Answer = {
		status: 0,
		type: "",
		text: "none",
		json: undefined,
	};
	const leak = answers.find(
		({ text }) => text.includes(PASSWORD) || HASH.test(text),
	);
	check(
		"sensitive",
		"kept: no answer has a password or a hash of one",
		leak === undefined,
		"no secret",
		leak ?? nothing,
	);
	const crash = answers.find(({ status }) => status >= 500);
	check(
		"problems",
		"kept: no answer is a 5xx",
		crash === undefined,
		"no 5xx",
		crash ?? nothing,
	);
	return checks;
};
