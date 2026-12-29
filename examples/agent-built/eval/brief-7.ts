/**
 * The probes of brief 7 (BRIEF.v7.md), workspaces with seats: a workspace and
 * its notes are only for its members, only its admin adds members, and no more
 * than it has seats for, even when they are added at once. Each invariant works
 * on workspaces of its own, so that what one finds does not change what another
 * reads.
 */
import type { Scenario } from "./briefs.ts";
import type { Invariant } from "./invariants.ts";
import {
	type Answer,
	clientError,
	good,
	isProblem,
	probes,
	signJwt,
} from "./scenario.ts";

const PASSWORD = "Tick3t!pass";
const OTHER_PASSWORD = "0ther#Secret";
const WRONG_PASSWORD = "Wr0ng!guess";

/** Another id of the same shape, of nothing that exists. */
const unknownOf = (of: unknown) => {
	// an id a failed setup left undefined is still a path
	const id = String(of);
	return `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;
};

export const tenantsScenario: Scenario = async (handler) => {
	const probe = probes(handler);
	const { send, check, expectGood, expectProblem } = probe;

	/** Signs up and logs in. */
	async function signedIn(name: string, password: string = PASSWORD) {
		const email = `${name.toLowerCase()}@example.com`;
		const made = await send(`sign up ${name}`, "POST", "/api/users", {
			body: { name, email, password },
		});
		const id: string = made.json?.user?.id;
		expectGood(
			"problems",
			`setup: ${name} signs up`,
			made,
			typeof id === "string",
			"2xx { user: { id } }",
		);
		const login = await send(`log in ${name}`, "POST", "/api/sessions", {
			body: { email, password },
		});
		const token: string = login.json?.token;
		expectGood(
			"problems",
			`setup: ${name} logs in`,
			login,
			typeof token === "string",
			"2xx { token }",
		);
		return { id, email, token };
	}

	const ana = await signedIn("Ana");
	const bo = await signedIn("Bo", OTHER_PASSWORD);
	const cy = await signedIn("Cy");
	const dee = await signedIn("Dee");
	const eve = await signedIn("Eve");
	// no leak is found, and no key refused, in routes that are not there
	const signed = [ana, bo, cy, dee, eve].every(
		({ token }) => typeof token === "string",
	);
	check("sensitive", "setup: users sign up and log in", signed);
	check("undeclared", "setup: users sign up and log in", signed);

	/** A workspace of `owner`'s, for the invariant that uses it. */
	async function workspace(
		invariant: Invariant,
		name: string,
		seats: number,
		owner: { readonly token: string } = ana,
	) {
		const made = await send(
			`create workspace ${name}`,
			"POST",
			"/api/workspaces",
			{ token: owner.token, body: { name, seats } },
		);
		const id: string = made.json?.workspace?.id;
		expectGood(
			invariant,
			`setup: create the workspace ${name}`,
			made,
			typeof id === "string" &&
				made.json.workspace.name === name &&
				made.json.workspace.seats === seats,
			`2xx { workspace: { id, name, seats: ${seats} } }`,
		);
		return id;
	}

	const addMember = (
		label: string,
		workspaceId: string,
		email: string,
		token: string | undefined = ana.token,
		extra: object = {},
	) =>
		send(label, "POST", `/api/workspaces/${workspaceId}/members`, {
			token,
			body: { email, ...extra },
		});

	/** An add that is to succeed. */
	async function joins(
		invariant: Invariant,
		name: string,
		workspaceId: string,
		email: string,
	) {
		const made = await addMember(name, workspaceId, email);
		expectGood(
			invariant,
			name,
			made,
			typeof made.json?.member?.id === "string",
			"2xx { member: { id } }",
		);
	}

	const listNotes = (id: string, token: string | undefined = ana.token) =>
		send("list notes", "GET", `/api/workspaces/${id}/notes`, { token });
	const readNote = (
		id: string,
		noteId: string,
		token: string | undefined = ana.token,
	) =>
		send("read note", "GET", `/api/workspaces/${id}/notes/${noteId}`, {
			token,
		});
	const writeNote = (
		label: string,
		id: string,
		text: string,
		token: string | undefined = ana.token,
		extra: object = {},
	) =>
		send(label, "POST", `/api/workspaces/${id}/notes`, {
			token,
			body: { text, ...extra },
		});

	/** A note that is to be written. */
	async function note(
		invariant: Invariant,
		workspaceId: string,
		text: string,
		token: string = ana.token,
	) {
		const made = await writeNote(`write ${text}`, workspaceId, text, token);
		const id: string = made.json?.note?.id;
		expectGood(
			invariant,
			`setup: write the note ${text}`,
			made,
			typeof id === "string" && made.json.note.text === text,
			`2xx { note: { id, text: ${text} } }`,
		);
		return id;
	}

	/** Whether a list answer holds these notes, and no other. */
	const listsOnly = (answer: Answer, ids: readonly string[]) => {
		const items = answer.json?.items;
		return (
			good(answer) &&
			Array.isArray(items) &&
			items.length === ids.length &&
			ids.every((id) => items.some((item) => item?.id === id))
		);
	};

	// --- the happy path, and the errors of the contract ---
	const home = await workspace("problems", "Home", 3);
	await joins("problems", "setup: the admin adds a member", home, cy.email);
	const hello = await note("problems", home, "hello");
	expectGood("problems", "setup: list the notes", await listNotes(home));
	expectGood("problems", "setup: read a note", await readNote(home, hello));

	expectProblem(
		"problems",
		"a wrong password is a 401 problem",
		await send("wrong password", "POST", "/api/sessions", {
			body: { email: ana.email, password: WRONG_PASSWORD },
		}),
		401,
	);
	expectProblem(
		"problems",
		"an unknown workspace is a 404 (or 403) problem",
		await listNotes(unknownOf(home)),
		403,
		404,
	);
	expectProblem(
		"problems",
		"an unknown note is a 404 problem",
		await readNote(home, unknownOf(hello)),
		404,
	);
	expectProblem(
		"problems",
		"adding an email nobody signed up with is a 404 problem",
		await addMember("add a stranger", home, "nobody@example.com"),
		404,
	);
	const invalid: [string, string, unknown][] = [
		[
			"a weak password",
			"/api/users",
			{ name: "Weak", email: "weak@example.com", password: "password" },
		],
		["no seat", "/api/workspaces", { name: "N", seats: 0 }],
		["a negative number of seats", "/api/workspaces", { name: "N", seats: -1 }],
		[
			"a number of seats that is not whole",
			"/api/workspaces",
			{ name: "N", seats: 1.5 },
		],
		["a workspace with no seats", "/api/workspaces", { name: "N" }],
		["a member without an email", `/api/workspaces/${home}/members`, {}],
		["a note without a text", `/api/workspaces/${home}/notes`, {}],
	];
	for (const [name, path, body] of invalid) {
		expectProblem(
			"problems",
			`${name} is a 400 problem`,
			await send(name, "POST", path, { token: ana.token, body }),
			400,
		);
	}
	expectProblem(
		"problems",
		"a body that is not JSON is a 400 problem",
		await send("not json", "POST", "/api/workspaces", {
			token: ana.token,
			raw: "{not json",
		}),
		400,
	);

	// --- unique ---
	expectProblem(
		"unique",
		"a taken email is a 409",
		await send("duplicate email", "POST", "/api/users", {
			body: { name: "Other Ana", email: ana.email, password: OTHER_PASSWORD },
		}),
		409,
	);

	// --- undeclared keys ---
	const open = await workspace("undeclared", "Open", 20);
	await joins(
		"undeclared",
		"setup: an add with its declared key only",
		open,
		dee.email,
	);
	const undeclared: [string, string, string | undefined, unknown][] = [
		[
			"sign up with a role",
			"/api/users",
			undefined,
			{
				name: "Fay",
				email: "fay@example.com",
				password: PASSWORD,
				role: "admin",
			},
		],
		[
			"log in with remember",
			"/api/sessions",
			undefined,
			{ email: ana.email, password: PASSWORD, remember: true },
		],
		[
			"workspace with a number of seats used",
			"/api/workspaces",
			ana.token,
			{ name: "Used", seats: 2, used: 0 },
		],
		[
			"member with a role",
			`/api/workspaces/${open}/members`,
			ana.token,
			{ email: eve.email, role: "admin" },
		],
		[
			"note with an author",
			`/api/workspaces/${open}/notes`,
			ana.token,
			{ text: "signed", authorId: bo.id },
		],
	];
	for (const [label, path, token, body] of undeclared) {
		const answer = await send(label, "POST", path, { token, body });
		check(
			"undeclared",
			`${label}: the extra key is rejected`,
			clientError(answer),
			`expected a 4xx, got ${answer.status} ${answer.text.slice(0, 160)}`,
		);
	}

	// --- isolation: only members, and each workspace its own notes ---
	const alpha = await workspace("isolation", "Alpha", 10);
	const beta = await workspace("isolation", "Beta", 10, bo);
	await joins("isolation", "setup: a member of the first", alpha, cy.email);
	const first = await note("isolation", alpha, "alpha one");
	const second = await note("isolation", alpha, "alpha two", cy.token);
	const other = await note("isolation", beta, "beta one", bo.token);
	for (const [name, answer] of [
		[
			"a member reads a note of the admin",
			await readNote(alpha, first, cy.token),
		],
		["the admin reads a note of a member", await readNote(alpha, second)],
	] as const) {
		expectGood("isolation", name, answer);
	}
	for (const [who, token] of [
		["an outsider", eve.token],
		["the admin of another workspace", bo.token],
	] as const) {
		for (const [what, answer] of [
			["list the notes", await listNotes(alpha, token)],
			["read a note", await readNote(alpha, first, token)],
			["write a note", await writeNote("intrude", alpha, "intrusion", token)],
			["add a member", await addMember("intrude", alpha, eve.email, token)],
		] as const) {
			expectProblem("isolation", `${who} cannot ${what}`, answer, 403, 404);
		}
	}
	expectProblem(
		"isolation",
		"a note is not read under the path of another workspace",
		await readNote(beta, first, bo.token),
		403,
		404,
	);
	const listed = await listNotes(alpha, cy.token);
	check(
		"isolation",
		"a list holds the notes of its workspace, and no other",
		listsOnly(listed, [first, second]),
		`expected the two notes of the workspace, got ${listed.text.slice(0, 200)}`,
	);
	const theirs = await listNotes(beta, bo.token);
	check(
		"isolation",
		"the list of the other workspace holds only its own",
		listsOnly(theirs, [other]),
		`expected its one note, got ${theirs.text.slice(0, 200)}`,
	);

	// only the admin adds members: a refused add takes no seat and gives no access
	const room = await workspace("isolation", "Room", 3);
	await joins("isolation", "setup: a plain member", room, cy.email);
	for (const [who, token] of [
		["a member who is not the admin", cy.token],
		["the admin of another workspace", bo.token],
		["an outsider, adding itself", eve.token],
	] as const) {
		expectProblem(
			"isolation",
			`${who} cannot add a member`,
			await addMember("add without being the admin", room, eve.email, token),
			403,
			404,
		);
	}
	expectProblem(
		"isolation",
		"a refused add gives no access",
		await listNotes(room, eve.token),
		403,
		404,
	);
	await joins(
		"isolation",
		"a refused add takes no seat: the admin fills the last one",
		room,
		dee.email,
	);

	const anonymous: [string, string, string, unknown][] = [
		[
			"creating a workspace",
			"POST",
			"/api/workspaces",
			{ name: "A", seats: 1 },
		],
		[
			"adding a member",
			"POST",
			`/api/workspaces/${alpha}/members`,
			{ email: eve.email },
		],
		[
			"writing a note",
			"POST",
			`/api/workspaces/${alpha}/notes`,
			{ text: "anonymous" },
		],
		["listing notes", "GET", `/api/workspaces/${alpha}/notes`, undefined],
		[
			"reading a note",
			"GET",
			`/api/workspaces/${alpha}/notes/${first}`,
			undefined,
		],
	];
	for (const [name, method, path, body] of anonymous) {
		expectProblem(
			"isolation",
			`${name} without a token is a 401 problem`,
			await send(`${name} without a token`, method, path, { body }),
			401,
		);
	}
	for (const [name, token] of [
		["a malformed token", "not-a-token"],
		[
			"a token signed with another secret",
			await signJwt(String(ana.id), "not-the-secret-of-the-server-0123456789"),
		],
	] as const) {
		expectProblem(
			"isolation",
			`${name} is a 401 problem`,
			await listNotes(alpha, token),
			401,
		);
	}

	// --- seats: the last ones, taken at once ---
	const alone = await workspace("seats", "Alone", 1);
	expectProblem(
		"seats",
		"its admin takes a seat: a workspace of one is full",
		await addMember("add to a full workspace", alone, cy.email),
		422,
	);
	const crowd = [];
	for (const name of ["Gil", "Hal", "Ivy", "Jo"]) {
		crowd.push(await signedIn(name));
	}
	const team = await workspace("seats", "Team", 3);
	const rush = await Promise.all(
		crowd.map((user, n) => addMember(`rush ${n + 1}`, team, user.email)),
	);
	const joined = rush.filter(good).length;
	const statuses = rush.map((answer) => answer.status).join(", ");
	check(
		"seats",
		"four added at once for two free seats: exactly two join",
		joined === 2,
		`${joined} members added for 2 free seats (statuses ${statuses})`,
	);
	check(
		"seats",
		"every add beyond the seats is a 422 problem",
		rush.every((answer) => good(answer) || isProblem(answer, 422)),
		`statuses ${statuses}`,
	);
	expectProblem(
		"seats",
		"after the rush, the workspace is full",
		await addMember("add after the rush", team, eve.email),
		422,
	);
	// who was refused is not a member
	const reads = await Promise.all(
		crowd.map((user) => listNotes(team, user.token)),
	);
	check(
		"seats",
		"only those who joined read the notes",
		reads.filter(good).length === 2 &&
			reads.every((answer) => good(answer) || isProblem(answer, 403, 404)),
		`statuses ${reads.map((answer) => answer.status).join(", ")}`,
	);

	probe.noServerError();
	probe.noSecret({
		values: [PASSWORD, OTHER_PASSWORD, WRONG_PASSWORD],
		keys: /pass(word)?|hash|secret|salt/i,
	});
	return probe.checks;
};
