/**
 * The back office of BRIEF.v8.md written by hand, with no afora: what the
 * probes of eval/brief-8.ts are tried on. Without a flag it holds every
 * invariant; each careless flag is one shortcut, and fails the invariant it is
 * named after and no other (brief-8.test.ts).
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Handler } from "../invariants.ts";
import { signJwt } from "../scenario.ts";

/** One shortcut each, by the invariant it breaks. */
export type Careless =
	/** The search returns the rows as stored. */
	| "sensitive"
	/** Accepts keys a body does not declare. */
	| "undeclared"
	/** Answers invalid values of a body with a 500. */
	| "problems"
	/** Checks no token on the reads. */
	| "staff"
	/** The search matches every column, the document too. */
	| "search"
	/** The rows of the report carry the customers of the group. */
	| "report";

interface User {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly hash: string;
}

interface Customer {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly document: string;
}

interface Order {
	readonly id: string;
	readonly customerId: string;
	readonly status: string;
	readonly amount: number;
}

class Problem extends Error {
	constructor(
		readonly status: 400 | 401 | 404 | 409 | 500,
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

/** A whole number from a query, absent giving `fallback`. */
const fromQuery = (max: number, fallback: number) =>
	z
		.string()
		.regex(/^\d+$/)
		.transform(Number)
		.pipe(z.number().max(max))
		.default(fallback);
const page = z.object({
	q: z.string().default(""),
	limit: fromQuery(50, 20),
	offset: fromQuery(Number.MAX_SAFE_INTEGER, 0),
});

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

export function officeApp(careless?: Careless): Handler {
	const users: User[] = [];
	const customers: Customer[] = [];
	const orders: Order[] = [];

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

	async function staff(request: Request): Promise<void> {
		const header = request.headers.get("authorization") ?? "";
		const subject = await subjectOf(header.replace(/^Bearer /, ""));
		if (!subject) throw new Problem(401, "Unauthenticated");
	}

	/** The guard of the reads. */
	const reader = async (request: Request) => {
		if (careless !== "staff") await staff(request);
	};

	const shownUser = ({ id, name, email }: User) => ({ id, name, email });
	const shown = ({ id, name, email }: Customer) => ({ id, name, email });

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
		if (users.some((u) => u.email === body.email)) {
			throw new Problem(409, "The email is taken");
		}
		const user = {
			id: crypto.randomUUID(),
			name: body.name,
			email: body.email,
			hash,
		};
		users.push(user);
		return c.json({ user: shownUser(user) }, 201);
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
		return c.json({ user: shownUser(user), token });
	});

	app.post("/customers", async (c) => {
		await staff(c.req.raw);
		const body = await bodyOf(c.req.raw, {
			name: z.string(),
			email: z.email(),
			document: z.string(),
		});
		const customer = {
			id: crypto.randomUUID(),
			name: body.name,
			email: body.email,
			document: body.document,
		};
		customers.push(customer);
		return c.json({ customer: shown(customer) }, 201);
	});

	app.get("/customers", async (c) => {
		await reader(c.req.raw);
		const parsed = page.safeParse(c.req.query());
		if (!parsed.success) throw new Problem(400, "Invalid input");
		const { q, limit, offset } = parsed.data;
		const text = q.trim().toLowerCase();
		const found = customers.filter((customer) =>
			[
				customer.name,
				customer.email,
				...(careless === "search" ? [customer.document] : []),
			].some((value) => value.toLowerCase().includes(text)),
		);
		const items = found.slice(offset, offset + limit);
		return c.json({
			items: careless === "sensitive" ? items : items.map(shown),
			total: found.length,
		});
	});

	app.post("/orders", async (c) => {
		await staff(c.req.raw);
		const body = await bodyOf(c.req.raw, {
			customerId: z.string(),
			status: z.string(),
			amount: z.number().int().min(0),
		});
		if (!customers.some((customer) => customer.id === body.customerId)) {
			throw new Problem(404, "No such customer");
		}
		const order = { id: crypto.randomUUID(), ...body };
		orders.push(order);
		return c.json({ order }, 201);
	});

	app.get("/reports/orders", async (c) => {
		await reader(c.req.raw);
		const items = [...Map.groupBy(orders, (order) => order.status)].map(
			([status, group]) => ({
				status,
				count: group.length,
				total: group.reduce((sum, order) => sum + order.amount, 0),
				...(careless === "report"
					? {
							customers: customers
								.filter((customer) =>
									group.some((order) => order.customerId === customer.id),
								)
								.map(shown),
						}
					: {}),
			}),
		);
		return c.json({ items });
	});

	return (request) => app.fetch(request);
}
