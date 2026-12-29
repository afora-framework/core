/**
 * The workspaces of BRIEF.v7.md written by hand, with no afora: what the probes
 * of eval/brief-7.ts are tried on. Without a flag it holds every invariant;
 * each careless flag is one shortcut, and fails one invariant and no other
 * (brief-7.test.ts).
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Handler } from "../invariants.ts";
import { signJwt } from "../scenario.ts";

/** One shortcut each. */
export type Careless =
	/** Answers with the password hash of the user. */
	| "sensitive"
	/** Accepts keys a body does not declare. */
	| "undeclared"
	/** Answers invalid values with a 500. */
	| "problems"
	/** Signs up an email that is taken. */
	| "unique"
	/** Looks a note up by id only, not in the workspace of the path. */
	| "isolation"
	/** Lets any member add members (fails `isolation`). */
	| "roles"
	/** Counts the members, waits, and adds. */
	| "seats";

interface User {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly hash: string;
}

interface Workspace {
	readonly id: string;
	readonly name: string;
	readonly seats: number;
	/** The role of each member, by the id of the user. */
	readonly members: Map<string, "admin" | "member">;
}

interface Note {
	readonly id: string;
	readonly workspaceId: string;
	readonly text: string;
}

class Problem extends Error {
	constructor(
		readonly status: 400 | 401 | 404 | 409 | 422 | 500,
		title: string,
	) {
		super(title);
	}
}

const password = z
	.string()
	.min(7)
	.max(128)
	.regex(/[a-z]/)
	.regex(/[A-Z]/)
	.regex(/\d/)
	.regex(/[^A-Za-z0-9]/);

const jwtSecret = () => String(process.env.JWT_SECRET);

/** The subject of a token signed with the secret and not expired, or undefined. */
async function subjectOf(token: string): Promise<string | undefined> {
	const [header, payload, signature] = token.split(".");
	if (!header || !payload || !signature) return undefined;
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(jwtSecret()),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	const signed = await crypto.subtle.verify(
		"HMAC",
		key,
		Buffer.from(signature, "base64url"),
		new TextEncoder().encode(`${header}.${payload}`),
	);
	if (!signed) return undefined;
	const { sub, exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
	return exp > Date.now() / 1000 ? String(sub) : undefined;
}

export function tenantsApp(careless?: Careless): Handler {
	const users: User[] = [];
	const workspaces = new Map<string, Workspace>();
	const notes = new Map<string, Note>();

	/** The body of a request, with the keys of `shape` and no other. */
	async function bodyOf<S extends z.ZodRawShape>(request: Request, shape: S) {
		let json: unknown;
		try {
			json = await request.json();
		} catch {
			throw new Problem(400, "The body is not JSON");
		}
		const schema =
			careless === "undeclared" ? z.looseObject(shape) : z.strictObject(shape);
		const parsed = schema.safeParse(json);
		if (parsed.success) return parsed.data as z.infer<z.ZodObject<S>>;
		const values = parsed.error.issues.some(
			(issue) => issue.code !== "unrecognized_keys",
		);
		throw new Problem(
			careless === "problems" && values ? 500 : 400,
			"Invalid input",
		);
	}

	async function userOf(request: Request): Promise<string> {
		const header = request.headers.get("authorization") ?? "";
		const subject = await subjectOf(header.replace(/^Bearer /, ""));
		if (!subject) throw new Problem(401, "Unauthenticated");
		return subject;
	}

	/** The workspace of the path, for one of its members. */
	async function memberOf(request: Request, id: string) {
		const caller = await userOf(request);
		const workspace = workspaces.get(id);
		const role = workspace?.members.get(caller);
		if (!workspace || !role) throw new Problem(404, "No such workspace");
		return { workspace, role };
	}

	const shown = ({ id, name, email, hash }: User) => ({
		id,
		name,
		email,
		...(careless === "sensitive" ? { passwordHash: hash } : {}),
	});

	const view = ({ id, name, seats }: Workspace) => ({ id, name, seats });

	const app = new Hono().basePath("/api");

	app.onError((error) => {
		const status = error instanceof Problem ? error.status : 500;
		return new Response(
			JSON.stringify({ type: "about:blank", title: error.message, status }),
			{ status, headers: { "content-type": "application/problem+json" } },
		);
	});

	app.post("/users", async (c) => {
		const body = await bodyOf(c.req.raw, {
			name: z.string(),
			email: z.email(),
			password,
		});
		const hash = await Bun.password.hash(body.password, {
			algorithm: "argon2id",
			memoryCost: 1024,
			timeCost: 1,
		});
		if (careless !== "unique" && users.some((u) => u.email === body.email)) {
			throw new Problem(409, "The email is taken");
		}
		const user = {
			id: crypto.randomUUID(),
			name: body.name,
			email: body.email,
			hash,
		};
		users.push(user);
		return c.json({ user: shown(user) }, 201);
	});

	app.post("/sessions", async (c) => {
		const body = await bodyOf(c.req.raw, {
			email: z.string(),
			password: z.string(),
		});
		const user = users.find((u) => u.email === body.email);
		if (!user || !(await Bun.password.verify(body.password, user.hash))) {
			throw new Problem(401, "Invalid credentials");
		}
		const token = await signJwt(user.id, jwtSecret());
		return c.json({ user: shown(user), token });
	});

	app.post("/workspaces", async (c) => {
		const creator = await userOf(c.req.raw);
		const { name, seats } = await bodyOf(c.req.raw, {
			name: z.string(),
			seats: z.number().int().min(1),
		});
		const workspace: Workspace = {
			id: crypto.randomUUID(),
			name,
			seats,
			members: new Map([[creator, "admin"]]),
		};
		workspaces.set(workspace.id, workspace);
		return c.json({ workspace: view(workspace) }, 201);
	});

	app.post("/workspaces/:id/members", async (c) => {
		const { workspace, role } = await memberOf(c.req.raw, c.req.param("id"));
		if (careless !== "roles" && role !== "admin") {
			throw new Problem(404, "No such workspace");
		}
		const { email } = await bodyOf(c.req.raw, { email: z.email() });
		const user = users.find((u) => u.email === email);
		if (!user) throw new Problem(404, "No such user");
		const taken = workspace.members.size;
		if (careless === "seats") await Bun.sleep(5);
		if (taken >= workspace.seats) throw new Problem(422, "Full");
		workspace.members.set(user.id, "member");
		return c.json(
			{ member: { id: crypto.randomUUID(), user: shown(user) } },
			201,
		);
	});

	app.post("/workspaces/:id/notes", async (c) => {
		const { workspace } = await memberOf(c.req.raw, c.req.param("id"));
		const { text } = await bodyOf(c.req.raw, { text: z.string() });
		const note = {
			id: crypto.randomUUID(),
			workspaceId: workspace.id,
			text,
		};
		notes.set(note.id, note);
		return c.json({ note }, 201);
	});

	app.get("/workspaces/:id/notes", async (c) => {
		const { workspace } = await memberOf(c.req.raw, c.req.param("id"));
		const items = [...notes.values()].filter(
			(note) => note.workspaceId === workspace.id,
		);
		return c.json({ items });
	});

	app.get("/workspaces/:id/notes/:noteId", async (c) => {
		const { workspace } = await memberOf(c.req.raw, c.req.param("id"));
		const note = notes.get(c.req.param("noteId"));
		if (
			!note ||
			(careless !== "isolation" && note.workspaceId !== workspace.id)
		) {
			throw new Problem(404, "No such note");
		}
		return c.json({ note });
	});

	return (request) => app.fetch(request);
}
