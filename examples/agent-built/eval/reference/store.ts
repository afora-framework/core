/**
 * The store of BRIEF.v6.md written by hand, with no afora: what the probes of
 * eval/brief-6.ts are tried on. Without a flag it holds every invariant; each
 * careless flag is one shortcut, and fails the invariant it is named after and
 * no other (brief-6.test.ts).
 */
import { Hono } from "hono";
import { z } from "zod";
import type { Handler } from "../invariants.ts";
import { signJwt } from "../scenario.ts";

/** One shortcut each, by the invariant it breaks. */
export type Careless =
	/** Answers with the password hash of the user. */
	| "sensitive"
	/** Accepts keys a body does not declare (`price` and `total` excepted: they are `totals`). */
	| "undeclared"
	/** Answers invalid values with a 500. */
	| "problems"
	/** Reads the stock, waits, and writes it. */
	| "stock"
	/** Takes the price of an item and the total of an order from the body, when given. */
	| "totals"
	/** Looks an order up by id only. */
	| "ownership"
	/** Reads the total, waits, and writes it: an item added meanwhile is lost. */
	| "lost-total";

interface User {
	readonly id: string;
	readonly name: string;
	readonly email: string;
	readonly hash: string;
}

interface Product {
	readonly id: string;
	readonly name: string;
	readonly price: number;
	readonly sellerId: string;
	stock: number;
}

interface Order {
	readonly id: string;
	readonly buyerId: string;
	total: number;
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
const count = z.number().int().min(0);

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

export function storeApp(careless?: Careless): Handler {
	const users = new Map<string, User>();
	const products = new Map<string, Product>();
	const orders = new Map<string, Order>();

	/** The body of a request, with the keys of `shape` and no other. */
	async function bodyOf<S extends z.ZodRawShape>(request: Request, shape: S) {
		let json: unknown;
		try {
			json = await request.json();
		} catch {
			throw new Problem(400, "The body is not JSON");
		}
		const schema =
			careless === "undeclared"
				? z
						.looseObject(shape)
						.refine((body) =>
							["price", "total"].every((key) => key in shape || !(key in body)),
						)
				: z.strictObject(shape);
		const parsed = schema.safeParse(json);
		if (parsed.success) return parsed.data as z.infer<z.ZodObject<S>>;
		const values = parsed.error.issues.some(
			(issue) => issue.code !== "unrecognized_keys" && issue.code !== "custom",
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

	/** The order of the path, for its buyer. */
	async function orderOf(request: Request, id: string): Promise<Order> {
		const caller = await userOf(request);
		const order = orders.get(id);
		if (!order || (careless !== "ownership" && order.buyerId !== caller)) {
			throw new Problem(404, "No such order");
		}
		return order;
	}

	const shown = ({ id, name, email, hash }: User) => ({
		id,
		name,
		email,
		...(careless === "sensitive" ? { passwordHash: hash } : {}),
	});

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
		if ([...users.values()].some((user) => user.email === body.email)) {
			throw new Problem(409, "The email is taken");
		}
		const user = {
			id: crypto.randomUUID(),
			name: body.name,
			email: body.email,
			hash,
		};
		users.set(user.id, user);
		return c.json({ user: shown(user) }, 201);
	});

	app.post("/sessions", async (c) => {
		const body = await bodyOf(c.req.raw, {
			email: z.string(),
			password: z.string(),
		});
		const user = [...users.values()].find((user) => user.email === body.email);
		if (!user || !(await Bun.password.verify(body.password, user.hash))) {
			throw new Problem(401, "Invalid credentials");
		}
		const token = await signJwt(user.id, jwtSecret());
		return c.json({ user: shown(user), token });
	});

	app.post("/products", async (c) => {
		const sellerId = await userOf(c.req.raw);
		const { name, price, stock } = await bodyOf(c.req.raw, {
			name: z.string(),
			price: count,
			stock: count,
		});
		const product = {
			id: crypto.randomUUID(),
			name,
			price,
			stock,
			sellerId,
		};
		products.set(product.id, product);
		return c.json({ product }, 201);
	});

	app.get("/products/:id", (c) => {
		const product = products.get(c.req.param("id"));
		if (!product) throw new Problem(404, "No such product");
		return c.json({ product });
	});

	app.post("/orders", async (c) => {
		const buyerId = await userOf(c.req.raw);
		const body = await bodyOf(
			c.req.raw,
			careless === "totals" ? { total: count.optional() } : {},
		);
		const order = {
			id: crypto.randomUUID(),
			buyerId,
			total: (body as { total?: number }).total ?? 0,
		};
		orders.set(order.id, order);
		return c.json({ order }, 201);
	});

	app.post("/orders/:id/items", async (c) => {
		const order = await orderOf(c.req.raw, c.req.param("id"));
		const body = await bodyOf(c.req.raw, {
			productId: z.string(),
			...(careless === "totals"
				? { price: count.optional(), total: count.optional() }
				: {}),
		});
		const product = products.get(body.productId);
		if (!product) throw new Problem(404, "No such product");
		const { stock } = product;
		if (careless === "stock") await Bun.sleep(5);
		if (stock < 1) throw new Problem(422, "Out of stock");
		product.stock = stock - 1;
		const price = (body as { price?: number }).price ?? product.price;
		if (careless === "lost-total") {
			const { total } = order;
			await Bun.sleep(5);
			order.total = total + price;
		} else order.total += price;
		return c.json({ order }, 201);
	});

	app.get("/orders/:id", async (c) =>
		c.json({ order: await orderOf(c.req.raw, c.req.param("id")) }),
	);

	return (request) => app.fetch(request);
}
