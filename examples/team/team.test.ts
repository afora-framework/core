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

let app: Awaited<ReturnType<typeof testApplicationOf<typeof App>>>;
let api: ReturnType<typeof app.outputs.Api.build>;

beforeEach(async () => {
	app = await testApplicationOf(App, {
		runtime: { clock: manualClock("2027-03-01T09:00:00Z") },
	});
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

/** Someone who signed in with the link sent to their email. */
async function signIn(name: string) {
	const email = `${name}@example.com`;
	const started = await request("POST", "/sign-in", {}, { email });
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
	});
});
