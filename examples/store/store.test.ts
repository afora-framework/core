import { beforeEach, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { generate, loadSpec } from "@afora/codegen";
import { jwtOf } from "@afora/core/adapters";
import { manualClock, testApplicationOf } from "@afora/core/testing";
import { formulas, stages } from "./catalogs.ts";
import { App } from "./src/domain";
import { gateway } from "./src/gateway.ts";

const SECRET = "a-test-secret-of-at-least-32-characters";
process.env.JWT_SECRET = SECRET;
// The one `memoryGateway` signs its webhooks with.
process.env.PAYMENTS_WEBHOOK_SECRET = `whsec_${btoa("afora-memory-gateway-webhook-key")}`;
const jwt = jwtOf({ secret: SECRET });

// biome-ignore lint/suspicious/noExplicitAny: test helper reading JSON bodies
type Json = any;

let app: Awaited<ReturnType<typeof testApplicationOf<typeof App>>>;
let api: ReturnType<typeof app.outputs.Api.build>;
let clock: ReturnType<typeof manualClock>;

beforeEach(async () => {
	clock = manualClock();
	app = await testApplicationOf(App, { runtime: { clock } });
	api = app.outputs.Api.build();
});

async function call(
	path: string,
	{
		method = "POST",
		body,
		headers,
	}: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Json }> {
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
	};
}

/** What someone signed in calls with; with `staff`, who runs the store. */
async function person(subject: string, ...scopes: string[]) {
	const token = await jwt.sign({ subject, scopes });
	const authorization = `Bearer ${token}`;
	return (
		method: string,
		path: string,
		body?: unknown,
		headers: Record<string, string> = {},
	) => call(path, { method, body, headers: { authorization, ...headers } });
}
type Person = Awaited<ReturnType<typeof person>>;

async function mugOf(staff: Person, stock = 3): Promise<string> {
	const made = await staff("POST", "/products", {
		name: "Mug",
		price: 4500,
		stock,
	});
	expect(made.status).toBe(201);
	const { id } = made.body.item;
	expect((await staff("POST", `/products/${id}/offer`)).status).toBe(200);
	return id;
}

/** Sends a webhook as the gateway does, signed; `secret` signs it with another. */
async function webhook(paymentId: string, secret?: string) {
	const { amount, method } = await gateway.find(paymentId);
	const request = await gateway.webhookOf(
		[{ type: "paid", id: `evt_${paymentId}`, method, paymentId, amount }],
		secret === undefined ? {} : { secret },
	);
	const headers = Object.fromEntries(
		["webhook-id", "webhook-timestamp", "webhook-signature"].map((name) => [
			name,
			request.header(name) ?? "",
		]),
	);
	const response = await api.request("/orders/webhook", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: request.body as Uint8Array<ArrayBuffer>,
	});
	return { status: response.status, body: (await response.json()) as Json };
}

/** The payment of an order: what the gateway knows it by. */
const paymentOf = async (person: Person, id: string): Promise<string> =>
	(await person("GET", `/orders/mine/${id}`)).body.item.paymentId;

describe("the store", () => {
	test("is a spec with no use case written by hand, and the code is what it gives (#656)", async () => {
		const { spec, extended } = await loadSpec(
			join(import.meta.dir, "afora.json"),
		);
		expect(Object.keys(spec)).not.toContain("useCases");
		const files = generate(spec, extended, { stages, formulas });
		const dir = join(import.meta.dir, "src/domain");
		expect(files.map((file) => file.path.split("/").pop()).sort()).toEqual(
			(await readdir(dir)).sort(),
		);
		for (const file of files) {
			const name = file.path.split("/").pop() as string;
			expect(await readFile(join(dir, name), "utf8")).toBe(file.contents);
		}
	});

	test("browse, fill a cart, sign in, order, pay by a webhook sent twice, refund (#656)", async () => {
		const staff = await person("sam", "staff");
		const ana = await person("ana");
		const id = await mugOf(staff);

		// Anyone browses, and fills a cart before signing in.
		const list = await call("/products", { method: "GET" });
		expect(list.body.items).toMatchObject([{ id, name: "Mug", price: 4500 }]);
		const opened = await call("/cart/guest");
		expect(opened.status).toBe(201);
		const key = { "cart-key": opened.body.key };
		const filled = await call(`/cart/guest/items/${id}`, {
			method: "PUT",
			headers: key,
			body: { quantity: 2 },
		});
		expect(filled.body).toMatchObject({ total: 9000, currency: "BRL" });

		// The cart goes with whoever signs in, once.
		expect((await ana("POST", "/cart/claim", {}, key)).body.total).toBe(9000);
		expect(
			(await call("/cart/guest", { method: "GET", headers: key })).status,
		).toBe(404);

		const placed = await ana("POST", "/orders", { address: "1 Main St" });
		expect(placed.status).toBe(201);
		const order = placed.body.item;
		expect(order).toMatchObject({ number: 1, total: 9000, status: "pending" });
		expect((await ana("GET", "/cart")).body.items).toEqual([]);
		expect(
			(await call(`/products/${id}`, { method: "GET" })).body.item.stock,
		).toBe(1);

		const paying = await ana("POST", `/orders/${order.id}/pay`);
		expect(paying.body.instructions.redirectUrl).toStartWith("https://");
		const paymentId = await paymentOf(ana, order.id);
		gateway.pay(paymentId);

		// A webhook nobody signed, or signed by another, does not get in.
		expect(
			(await call("/orders/webhook", { body: { events: [{ paymentId }] } }))
				.status,
		).toBe(401);
		expect((await webhook(paymentId, `whsec_${btoa("another")}`)).status).toBe(
			401,
		);
		expect(
			(await ana("GET", `/orders/mine/${order.id}`)).body.item.status,
		).toBe("pending");
		const first = await webhook(paymentId);
		const second = await webhook(paymentId);
		expect([first, second]).toEqual([
			{ status: 200, body: { outcomes: ["paid"] } },
			{ status: 200, body: { outcomes: ["none"] } },
		]);
		expect(
			(await ana("GET", `/orders/mine/${order.id}`)).body.item.status,
		).toBe("paid");

		// The store refunds, not the customer.
		expect((await ana("POST", `/orders/${order.id}/refund`, {})).status).toBe(
			403,
		);
		const refunded = await staff("POST", `/orders/${order.id}/refund`, {
			restock: true,
		});
		expect(refunded.status).toBe(200);
		await app.deliveries.drain();
		expect(
			(await ana("GET", `/orders/mine/${order.id}`)).body.item.status,
		).toBe("refunded");
		expect((await gateway.find(paymentId)).status).toBe("refunded");
		expect(
			(await call(`/products/${id}`, { method: "GET" })).body.item.stock,
		).toBe(3);
	});

	test("of ten buyers of the last mug one gets it, and the others a 409 (#656)", async () => {
		const id = await mugOf(await person("sam", "staff"), 1);
		const buyers = await Promise.all(
			Array.from({ length: 10 }, (_, index) => person(`buyer-${index}`)),
		);
		for (const buyer of buyers) {
			await buyer("PUT", `/cart/items/${id}`, { quantity: 1 });
		}
		const answers = await Promise.all(
			buyers.map((buyer) => buyer("POST", "/orders", { address: "1 Main St" })),
		);
		expect(answers.map(({ status }) => status).sort()).toEqual([
			201,
			...Array(9).fill(409),
		]);
		expect(
			(await call(`/products/${id}`, { method: "GET" })).body.item.stock,
		).toBe(0);
	});

	test("an order cannot name its total, and belongs to who placed it (#656)", async () => {
		const id = await mugOf(await person("sam", "staff"));
		const ana = await person("ana");
		const bia = await person("bia");
		await ana("PUT", `/cart/items/${id}`, { quantity: 1 });
		const address = "1 Main St";
		expect((await ana("POST", "/orders", { address, total: 1 })).status).toBe(
			400,
		);
		const { item } = (await ana("POST", "/orders", { address })).body;
		expect(item.total).toBe(4500);
		expect((await bia("GET", `/orders/mine/${item.id}`)).status).toBe(404);
		expect((await bia("POST", `/orders/${item.id}/cancel`)).status).toBe(404);
		expect((await call("/orders/mine", { method: "GET" })).status).toBe(401);
	});

	test("an order nobody pays gives its mugs back after half an hour (#656)", async () => {
		const id = await mugOf(await person("sam", "staff"));
		const ana = await person("ana");
		await ana("PUT", `/cart/items/${id}`, { quantity: 3 });
		const { item } = (await ana("POST", "/orders", { address: "1 Main St" }))
			.body;
		clock.advance({ minutes: 31 });
		await app.deliveries.drain();
		expect((await ana("GET", `/orders/mine/${item.id}`)).body.item.status).toBe(
			"cancelled",
		);
		expect(
			(await call(`/products/${id}`, { method: "GET" })).body.item.stock,
		).toBe(3);
	});
});
