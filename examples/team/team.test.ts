import { beforeEach, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { generate, loadSpec } from "@afora/codegen";
import { manualClock, testApplicationOf } from "@afora/core/testing";
import { stages } from "./catalogs.ts";
import { App } from "./src/domain";
import { outbox } from "./src/mail.ts";

process.env.JWT_SECRET = "a-test-secret-of-at-least-32-characters";

// biome-ignore lint/suspicious/noExplicitAny: test helper reading JSON bodies
type Json = any;
type Reply = { status: number; body: Json; cookie: string };

let clock: ReturnType<typeof manualClock>;
let addresses = 0;
let app: Awaited<ReturnType<typeof testApplicationOf<typeof App>>>;
let api: ReturnType<typeof app.outputs.Api.build>;

beforeEach(async () => {
	clock = manualClock("2027-03-01T09:00:00Z");
	app = await testApplicationOf(App, { runtime: { clock } });
	api = app.outputs.Api.build();
	outbox.length = 0;
});

async function request(
	method: string,
	path: string,
	headers: Record<string, string>,
	body?: unknown,
): Promise<Reply> {
	const response = await api.request(path, {
		method,
		headers: {
			...headers,
			...(body !== undefined && { "content-type": "application/json" }),
		},
		...(body !== undefined && { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	return {
		status: response.status,
		body: text ? JSON.parse(text) : undefined,
		cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] as string,
	};
}

/** The token in the last link mailed to an address: what follows `#token=`. */
async function mailed(email: string): Promise<string> {
	await app.deliveries.drain();
	const message = outbox.findLast((sent) => sent.to === email);
	const token = /#token=([^\s]+)/.exec(message?.text ?? "")?.[1];
	if (!token) throw new Error(`no link was mailed to ${email}`);
	return token;
}

/** Asks for a sign-in link; `address` is what the proxy writes. */
const askForLink = (email: string, address = `10.0.0.${++addresses}`) =>
	request("POST", "/sign-in", { "x-real-ip": address }, { email });

/** Someone who signed in with the link sent to their email. */
async function signIn(name: string) {
	const email = `${name}@example.com`;
	const started = await askForLink(email);
	expect(started.status).toBe(202);
	const finished = await request(
		"POST",
		"/sign-in/finish",
		{ cookie: started.cookie },
		{ token: await mailed(email) },
	);
	expect(finished.status).toBe(200);
	const bearer = { authorization: `Bearer ${finished.body.token}` };
	return {
		email,
		id: finished.body.item.id as string,
		bearer,
		refreshToken: finished.body.refreshToken as string,
		call: (method: string, path: string, body?: unknown, workspace?: string) =>
			request(
				method,
				path,
				{ ...bearer, ...(workspace && { "x-workspace": workspace }) },
				body,
			),
	};
}
type Person = Awaited<ReturnType<typeof signIn>>;

/** A request made by a program with an API key. */
const program = (
	key: string,
	method: string,
	path: string,
	workspace: string,
	body?: unknown,
) =>
	request(
		method,
		path,
		{ authorization: `Bearer ${key}`, "x-workspace": workspace },
		body,
	);

async function workspace(
	owner: Person,
	title = "Field notes",
): Promise<string> {
	const made = await owner.call("POST", "/workspaces", { title });
	expect(made.status).toBe(201);
	return made.body.item.id;
}

async function invite(by: Person, to: string, role: string, team: string) {
	const sent = await by.call("POST", "/invitations", { email: to, role }, team);
	expect(sent.status).toBe(201);
}

/** A person invited to the workspace who accepted by the link. */
async function member(name: string, role: string, owner: Person, team: string) {
	const person = await signIn(name);
	await invite(owner, person.email, role, team);
	const joined = await person.call("POST", "/join", {
		token: await mailed(person.email),
	});
	expect(joined.status).toBe(200);
	return person;
}

const write = (person: Person, team: string, title = "Plan") =>
	person.call("POST", "/documents", { title, body: "..." }, team);

const read = (person: Person, team: string) =>
	person.call("GET", "/documents", undefined, team);

async function makeKey(by: Person, team: string, scopes: string[]) {
	const made = await by.call("POST", "/keys", { name: "sync", scopes }, team);
	expect(made.status).toBe(201);
	return made.body as { key: string; item: { id: string } };
}

describe("generated code", () => {
	test("src/domain equals what afora.json generates (no drift)", async () => {
		const { spec, extended } = await loadSpec(
			join(import.meta.dir, "afora.json"),
		);
		const files = generate(spec, extended, { stages });
		const domain = join(import.meta.dir, "src/domain");
		expect(files.map((file) => file.path.split("/").pop()).sort()).toEqual(
			(await readdir(domain)).sort(),
		);
		for (const file of files) {
			const name = file.path.split("/").pop() as string;
			expect(await readFile(join(domain, name), "utf8")).toBe(file.contents);
		}
	});
});

describe("the whole path (#642)", () => {
	test("sign in, make a workspace, invite, join, write and read (#642)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const bruno = await member("bruno", "editor", ana, team);

		expect((await write(bruno, team)).status).toBe(201);
		const listed = await read(ana, team);
		expect(listed.status).toBe(200);
		expect(listed.body.items.map((d: Json) => d.title)).toEqual(["Plan"]);

		const members = await ana.call("GET", "/members", undefined, team);
		expect(members.body.items.map((m: Json) => m.role).sort()).toEqual([
			"editor",
			"owner",
		]);
	});

	test("accept from the list of invitations (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana, "Atlas");
		const carla = await signIn("carla");
		await invite(ana, carla.email, "reader", team);

		const mine = await carla.call("GET", "/my-invitations");
		expect(mine.status).toBe(200);
		const [first] = mine.body.items;
		expect(JSON.stringify(first)).toContain("Atlas");

		const joined = await carla.call("POST", "/join", { id: first.id });
		expect(joined.status).toBe(200);
		expect((await read(carla, team)).status).toBe(200);
		expect((await write(carla, team)).status).toBe(403);
	});

	test("the mail says who invites, to what and as what (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana, "Atlas\r\nsee https://other.example/x");
		const carla = await signIn("carla");
		await invite(ana, carla.email, "reader", team);
		await mailed(carla.email);

		const sent = outbox.findLast(({ to }) => to === carla.email);
		// The title is one line, and no link but that of the invitation.
		const title = "Atlas see https other. example/x";
		expect(sent?.subject).toBe(`${ana.email} invites you to ${title}`);
		expect(sent?.text).toStartWith(
			`${ana.email} invites you to the workspace ${title}, as reader.\n`,
		);
		expect(sent?.text.match(/https:\/\//g)).toHaveLength(1);
	});

	test("the list of invitations comes in pages (#643)", async () => {
		const carla = await signIn("carla");
		const titles = ["Atlas", "Borealis", "Cygnus"];
		for (const title of titles) {
			const owner = await signIn(`owner-of-${title.toLowerCase()}`);
			const team = await workspace(owner, title);
			await invite(owner, carla.email, "reader", team);
		}

		const seen: string[] = [];
		let after: string | undefined;
		let pages = 0;
		do {
			const query = after ? `&after=${encodeURIComponent(after)}` : "";
			const page = await carla.call("GET", `/my-invitations?limit=1${query}`);
			expect(page.status).toBe(200);
			expect(page.body.items.length).toBeLessThanOrEqual(1);
			seen.push(...page.body.items.map((item: Json) => item.team.title));
			after = page.body.next;
			pages += 1;
		} while (after !== undefined && pages < 10);
		expect(after).toBeUndefined();
		expect(seen.sort()).toEqual(titles);
	});

	test("an invitation revoked by a manager cannot be accepted (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const carla = await signIn("carla");
		await invite(ana, carla.email, "reader", team);
		const token = await mailed(carla.email);
		const open = await ana.call("GET", "/invitations", undefined, team);
		const revoked = await ana.call(
			"DELETE",
			`/invitations/${open.body.items[0].id}`,
			undefined,
			team,
		);
		expect(revoked.status).toBeLessThan(300);

		expect((await carla.call("POST", "/join", { token })).status).toBe(404);
	});

	test("a link that another account holds does not work (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const bruno = await signIn("bruno");
		await invite(ana, bruno.email, "editor", team);
		const token = await mailed(bruno.email);
		const mallory = await signIn("mallory");

		expect((await mallory.call("POST", "/join", { token })).status).toBe(404);
		expect((await read(mallory, team)).status).toBe(403);
		expect((await bruno.call("POST", "/join", { token })).status).toBe(200);
	});
});

describe("roles (#642)", () => {
	test("a role that changes counts on the next request (#642)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const bruno = await member("bruno", "editor", ana, team);
		expect((await write(bruno, team)).status).toBe(201);

		const changed = await ana.call(
			"POST",
			"/members/role",
			{ memberId: bruno.id, role: "reader" },
			team,
		);
		expect(changed.status).toBe(200);

		// The same token as before.
		expect((await write(bruno, team)).status).toBe(403);
		expect((await read(bruno, team)).status).toBe(200);
	});

	test("only who manages members invites and changes roles (#642)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const bruno = await member("bruno", "editor", ana, team);

		const invited = await bruno.call(
			"POST",
			"/invitations",
			{ email: "carla@example.com", role: "reader" },
			team,
		);
		expect(invited.status).toBe(403);
		const promoted = await bruno.call(
			"POST",
			"/members/role",
			{ memberId: bruno.id, role: "owner" },
			team,
		);
		expect(promoted.status).toBe(403);
	});

	test("the last owner cannot leave or step down (#642)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);

		const left = await ana.call(
			"POST",
			"/members/removal",
			{ memberId: ana.id },
			team,
		);
		expect(left.status).toBe(409);
		const down = await ana.call(
			"POST",
			"/members/role",
			{ memberId: ana.id, role: "editor" },
			team,
		);
		expect(down.status).toBe(409);

		const bruno = await member("bruno", "owner", ana, team);
		const after = await ana.call(
			"POST",
			"/members/removal",
			{ memberId: ana.id },
			team,
		);
		expect(after.status).toBe(200);
		expect((await read(ana, team)).status).toBe(403);
		expect((await read(bruno, team)).status).toBe(200);
	});

	test("a workspace is closed to who is not in it (#642)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const mallory = await signIn("mallory");

		expect((await read(mallory, team)).status).toBe(403);
		expect((await write(mallory, team)).status).toBe(403);
		expect((await read(ana, "")).status).toBe(403);
	});

	test("a document of another workspace is not there (#642)", async () => {
		const ana = await signIn("ana");
		const mine = await workspace(ana);
		const other = await workspace(ana, "Other");
		const { body } = await write(ana, mine);

		const removed = await ana.call(
			"DELETE",
			`/documents/${body.item.id}`,
			undefined,
			other,
		);
		expect(removed.status).toBe(404);
	});
});

describe("leaving (#642)", () => {
	test("a member leaves on their own, and removes nobody else (#642)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const carla = await member("carla", "reader", ana, team);

		const other = await carla.call(
			"POST",
			"/members/removal",
			{ memberId: ana.id },
			team,
		);
		expect(other.status).toBe(403);
		const left = await carla.call(
			"POST",
			"/members/removal",
			{ memberId: carla.id },
			team,
		);
		expect(left.status).toBe(200);
		expect((await read(carla, team)).status).toBe(403);
	});
});

describe("API keys (#643)", () => {
	test("a program reads and writes with a key of the workspace (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const { key, item } = await makeKey(ana, team, [
			"documents:read",
			"documents:write",
		]);

		const written = await program(key, "POST", "/documents", team, {
			title: "From a script",
			body: "...",
		});
		expect(written.status).toBe(201);
		expect((await program(key, "GET", "/documents", team)).status).toBe(200);

		const listed = await ana.call("GET", "/keys", undefined, team);
		expect(listed.body.items).toHaveLength(1);
		expect(JSON.stringify(listed.body)).not.toContain(key);

		const revoked = await ana.call(
			"POST",
			`/keys/${item.id}/revoke`,
			undefined,
			team,
		);
		expect(revoked.status).toBe(200);
		expect((await program(key, "GET", "/documents", team)).status).toBe(401);
	});

	test("a key holds its scopes in its own workspace only (#643)", async () => {
		const ana = await signIn("ana");
		const mine = await workspace(ana);
		const other = await workspace(ana, "Other");
		const { key } = await makeKey(ana, mine, ["documents:read"]);

		expect((await program(key, "GET", "/documents", mine)).status).toBe(200);
		expect((await program(key, "GET", "/documents", other)).status).toBe(403);
		const written = await program(key, "POST", "/documents", mine, {
			title: "No",
			body: "...",
		});
		expect(written.status).toBe(403);
	});

	test("the key of a removed member stops (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const bruno = await member("bruno", "editor", ana, team);
		const { key } = await makeKey(bruno, team, ["documents:write"]);

		const removed = await ana.call(
			"POST",
			"/members/removal",
			{ memberId: bruno.id },
			team,
		);
		expect(removed.status).toBe(200);
		const written = await program(key, "POST", "/documents", team, {
			title: "No",
			body: "...",
		});
		expect(written.status).toBe(401);
	});

	test("a role that loses a scope ends the keys that had it (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const bruno = await member("bruno", "editor", ana, team);
		const { key } = await makeKey(bruno, team, ["documents:write"]);

		await ana.call(
			"POST",
			"/members/role",
			{ memberId: bruno.id, role: "reader" },
			team,
		);

		expect((await program(key, "GET", "/documents", team)).status).toBe(401);
	});

	test("nobody makes a key stronger than their role (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const carla = await member("carla", "reader", ana, team);

		const made = await carla.call(
			"POST",
			"/keys",
			{ name: "no", scopes: ["documents:write"] },
			team,
		);
		expect(made.status).toBe(403);
		// Nor a key that only reads, which needs `keys:manage`.
		const reads = await carla.call(
			"POST",
			"/keys",
			{ name: "no", scopes: ["documents:read"] },
			team,
		);
		expect(reads.status).toBe(403);
	});
});

describe("who may do what (#642)", () => {
	const actors = [
		"nobody",
		"outsider",
		"former",
		"key",
		"reader",
		"editor",
		// Last, since what an owner does may take away what the others call.
		"owner",
	] as const;
	type Actor = (typeof actors)[number];
	type As = (method: string, path: string, body?: unknown) => Promise<Reply>;

	async function cast() {
		const owner = await signIn("olga");
		const team = await workspace(owner);
		const editor = await member("edu", "editor", owner, team);
		const reader = await member("rita", "reader", owner, team);
		const target = await member("tom", "reader", owner, team);
		const former = await member("fabio", "editor", owner, team);
		await owner.call("POST", "/members/removal", { memberId: former.id }, team);
		const outsider = await signIn("otto");
		const { key } = await makeKey(owner, team, [
			"documents:read",
			"documents:write",
		]);
		const person =
			(who: Person): As =>
			(method, path, body) =>
				who.call(method, path, body, team);
		const as: Record<Actor, As> = {
			nobody: (method, path, body) =>
				request(method, path, { "x-workspace": team }, body),
			outsider: person(outsider),
			former: person(former),
			key: (method, path, body) => program(key, method, path, team, body),
			reader: person(reader),
			editor: person(editor),
			owner: person(owner),
		};
		return { owner, team, target, as };
	}
	type Cast = Awaited<ReturnType<typeof cast>>;

	const document = async ({ owner, team }: Cast) =>
		(await write(owner, team)).body.item.id as string;
	const invitation = async ({ owner, team }: Cast) => {
		const sent = await owner.call(
			"POST",
			"/invitations",
			{ email: "guest@example.com", role: "reader" },
			team,
		);
		return sent.body.item.id as string;
	};

	// The expected status of each operation, in the order of `actors`.
	const table: [string, number[], (as: As, world: Cast) => Promise<Reply>][] = [
		[
			"list documents",
			[401, 403, 403, 200, 200, 200, 200],
			(as) => as("GET", "/documents"),
		],
		[
			"write a document",
			[401, 403, 403, 201, 403, 201, 201],
			(as) => as("POST", "/documents", { title: "t", body: "b" }),
		],
		[
			"delete a document",
			[401, 403, 403, 200, 403, 200, 200],
			async (as, world) => as("DELETE", `/documents/${await document(world)}`),
		],
		[
			"list members",
			[401, 403, 403, 403, 200, 200, 200],
			(as) => as("GET", "/members"),
		],
		[
			"change a role",
			[401, 403, 403, 403, 403, 403, 200],
			(as, { target }) =>
				as("POST", "/members/role", { memberId: target.id, role: "reader" }),
		],
		[
			"remove another member",
			[401, 403, 403, 403, 403, 403, 200],
			(as, { target }) =>
				as("POST", "/members/removal", { memberId: target.id }),
		],
		[
			"invite",
			[401, 403, 403, 403, 403, 403, 201],
			(as) =>
				as("POST", "/invitations", { email: "n@example.com", role: "reader" }),
		],
		[
			"list invitations",
			[401, 403, 403, 403, 403, 403, 200],
			(as) => as("GET", "/invitations"),
		],
		[
			"revoke an invitation",
			[401, 403, 403, 403, 403, 403, 200],
			async (as, world) =>
				as("DELETE", `/invitations/${await invitation(world)}`),
		],
		[
			"make a key",
			[401, 403, 403, 403, 403, 201, 201],
			(as) => as("POST", "/keys", { name: "n", scopes: ["documents:read"] }),
		],
		[
			"list keys",
			[401, 403, 403, 403, 403, 200, 200],
			(as) => as("GET", "/keys"),
		],
		[
			"revoke a key",
			[401, 403, 403, 403, 403, 200, 200],
			async (as, { owner, team }) => {
				const { item } = await makeKey(owner, team, ["documents:read"]);
				return as("POST", `/keys/${item.id}/revoke`);
			},
		],
		[
			"list one's own workspaces",
			[401, 200, 200, 200, 200, 200, 200],
			(as) => as("GET", "/my-workspaces"),
		],
		[
			"make a workspace",
			[401, 201, 201, 403, 201, 201, 201],
			(as) => as("POST", "/workspaces", { title: "New" }),
		],
	];

	test.each(table)("%s (#642)", async (_, expected, operation) => {
		const world = await cast();
		const got: Partial<Record<Actor, number>> = {};
		for (const actor of actors) {
			got[actor] = (await operation(world.as[actor], world)).status;
		}
		expect(got).toEqual(
			Object.fromEntries(actors.map((actor, i) => [actor, expected[i]])),
		);
	});
});

describe("sessions (#642)", () => {
	test("after a new sign-in the workspaces are found again (#642)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		await signIn("bruno");

		const again = await signIn("ana");
		const mine = await again.call("GET", "/my-workspaces");
		expect(mine.body.items.map((m: Json) => [m.teamId, m.role])).toEqual([
			[team, "owner"],
		]);
		const { key } = await makeKey(again, team, ["documents:read"]);
		const none = await program(key, "GET", "/my-workspaces", team);
		expect(none.body.items).toEqual([]);
	});

	test("a session is renewed until it is signed out (#642)", async () => {
		const ana = await signIn("ana");
		const renewed = await request(
			"POST",
			"/sign-in/refresh",
			{},
			{ refreshToken: ana.refreshToken },
		);
		expect(renewed.status).toBe(200);
		const { refreshToken } = renewed.body;

		const out = await request("POST", "/sign-out", {}, { refreshToken });
		expect(out.status).toBe(200);
		const after = await request(
			"POST",
			"/sign-in/refresh",
			{},
			{ refreshToken },
		);
		expect(after.status).toBe(401);
	});
});

describe("limits (#643)", () => {
	test("a key lives 90 days at most (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		const long = await ana.call(
			"POST",
			"/keys",
			{
				name: "long",
				scopes: ["documents:read"],
				expiresAt: "2027-07-01T00:00:00Z",
			},
			team,
		);
		expect(long.status).toBe(400);
		const { key } = await makeKey(ana, team, ["documents:read"]);

		clock.advance({ days: 89 });
		expect((await program(key, "GET", "/documents", team)).status).toBe(200);
		clock.advance({ days: 2 });
		expect((await program(key, "GET", "/documents", team)).status).toBe(401);
	});

	test("who manages sends 20 invitations an hour (#643)", async () => {
		const ana = await signIn("ana");
		const team = await workspace(ana);
		for (let n = 0; n < 20; n++) {
			await invite(ana, `p${n}@example.com`, "reader", team);
		}
		const over = await ana.call(
			"POST",
			"/invitations",
			{ email: "one-more@example.com", role: "reader" },
			team,
		);
		expect(over.status).toBe(429);
	});

	test("five links for an email, from any address (#643)", async () => {
		for (let n = 0; n < 5; n++) {
			expect((await askForLink("ana@example.com")).status).toBe(202);
		}
		expect((await askForLink("ana@example.com")).status).toBe(429);
	});

	test("five links from an address, for any email (#643)", async () => {
		for (let n = 0; n < 5; n++) {
			const asked = await askForLink(`p${n}@example.com`, "192.0.2.1");
			expect(asked.status).toBe(202);
		}
		expect((await askForLink("p5@example.com", "192.0.2.1")).status).toBe(429);
	});
});
