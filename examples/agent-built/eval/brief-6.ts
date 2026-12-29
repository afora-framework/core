/**
 * The probes of brief 6 (BRIEF.v6.md), a store: stock that holds when the last
 * units are taken at once, totals that never come from a request, and orders
 * only their buyer sees. Each invariant works on products and orders of its
 * own, so that what one finds does not change what another reads.
 */
import type { Scenario } from "./briefs.ts";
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
const unknownOf = (of: string) => {
	// an id a failed setup left undefined is still a path
	const id = String(of);
	return `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;
};

/** The user a product or an order names under `key` or `<key>Id`: every one present, as an id. */
// biome-ignore lint/suspicious/noExplicitAny: a JSON body of any shape
function ownersOf(object: any, key: "seller" | "buyer"): unknown[] {
	return [key, `${key}Id`]
		.filter((name) => object?.[name] !== undefined)
		.map((name) => {
			const owner = object[name];
			return typeof owner === "object" && owner !== null ? owner.id : owner;
		});
}

const ownedBy = (object: unknown, key: "seller" | "buyer", id: unknown) => {
	const owners = ownersOf(object, key);
	return id !== undefined && owners.length > 0 && owners.every((o) => o === id);
};

export const storeScenario: Scenario = async (handler) => {
	const probe = probes(handler);
	const { send, check, expectGood, expectProblem } = probe;

	/** Signs up and logs in. */
	async function signedIn(name: string, password: string) {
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

	const ana = await signedIn("Ana", PASSWORD);
	const bo = await signedIn("Bo", OTHER_PASSWORD);
	// no leak is found, and no key refused, in routes that are not there
	const signed = typeof ana.token === "string" && typeof bo.token === "string";
	check("sensitive", "setup: users sign up and log in", signed);
	check("undeclared", "setup: users sign up and log in", signed);

	/** A product of Ana's, for the invariant that uses it. */
	async function product(
		invariant: "problems" | "stock" | "totals" | "ownership" | "undeclared",
		name: string,
		price: number,
		stock: number,
	) {
		const made = await send(`create product ${name}`, "POST", "/api/products", {
			token: ana.token,
			body: { name, price, stock },
		});
		const id: string = made.json?.product?.id;
		expectGood(
			invariant,
			`setup: create the product ${name}`,
			made,
			typeof id === "string" &&
				made.json.product.price === price &&
				made.json.product.stock === stock,
			`2xx { product: { id, price: ${price}, stock: ${stock} } }`,
		);
		return { id, made };
	}

	async function order(
		invariant: "problems" | "stock" | "totals" | "ownership" | "undeclared",
		label: string,
		token: string = ana.token,
	) {
		const made = await send(label, "POST", "/api/orders", { token, body: {} });
		const id: string = made.json?.order?.id;
		expectGood(
			invariant,
			`setup: ${label}`,
			made,
			typeof id === "string" && made.json.order.total === 0,
			"2xx { order: { id, total: 0 } }",
		);
		return { id, made };
	}

	const add = (
		label: string,
		orderId: string,
		productId: string,
		token: string | undefined = ana.token,
		extra: object = {},
	) =>
		send(label, "POST", `/api/orders/${orderId}/items`, {
			token,
			body: { productId, ...extra },
		});

	const readOrder = (id: string, token: string | undefined = ana.token) =>
		send("read order", "GET", `/api/orders/${id}`, { token });
	const readProduct = (id: string) =>
		send("read product", "GET", `/api/products/${id}`);

	const totalIs = (answer: Answer, total: number) =>
		good(answer) && answer.json?.order?.total === total;
	const stockIs = (answer: Answer, stock: number) =>
		good(answer) && answer.json?.product?.stock === stock;

	// --- the happy path, and the errors of the contract ---
	const lamp = await product("problems", "Lamp", 250, 5);
	const basket = await order("problems", "create an order");
	const added = await add("add an item", basket.id, lamp.id);
	expectGood("problems", "setup: add an item to an order", added);
	expectGood("problems", "setup: read the order", await readOrder(basket.id));
	expectGood("problems", "setup: read the product", await readProduct(lamp.id));

	expectProblem(
		"problems",
		"a taken email is a 409 problem",
		await send("duplicate email", "POST", "/api/users", {
			body: { name: "Other Ana", email: ana.email, password: OTHER_PASSWORD },
		}),
		409,
	);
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
		"an unknown product is a 404 problem",
		await readProduct(unknownOf(lamp.id)),
		404,
	);
	expectProblem(
		"problems",
		"an unknown order is a 404 problem",
		await readOrder(unknownOf(basket.id)),
		404,
	);
	expectProblem(
		"problems",
		"an item of an unknown product is a 404 problem",
		await add("item of unknown product", basket.id, unknownOf(lamp.id)),
		404,
	);
	const invalid: [string, string, unknown][] = [
		[
			"a weak password",
			"/api/users",
			{ name: "Weak", email: "weak@example.com", password: "password" },
		],
		["a negative price", "/api/products", { name: "N", price: -1, stock: 1 }],
		["a negative stock", "/api/products", { name: "N", price: 1, stock: -1 }],
		[
			"a price that is not whole",
			"/api/products",
			{ name: "N", price: 1.5, stock: 1 },
		],
		["a product with no price", "/api/products", { name: "N", stock: 1 }],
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
		await send("not json", "POST", "/api/products", {
			token: ana.token,
			raw: "{not json",
		}),
		400,
	);

	// --- undeclared keys (never `total` nor `price`: those are of `totals`) ---
	const chair = await product("undeclared", "Chair", 90, 50);
	const spare = await order("undeclared", "create a spare order");
	expectGood(
		"undeclared",
		"setup: an item with its declared key only",
		await add("add to the spare order", spare.id, chair.id),
	);
	const undeclared: [string, string, string | undefined, unknown][] = [
		[
			"sign up with a role",
			"/api/users",
			undefined,
			{
				name: "Eve",
				email: "eve@example.com",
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
			"product with a color",
			"/api/products",
			ana.token,
			{ name: "Red", price: 1, stock: 1, color: "red" },
		],
		["order with a note", "/api/orders", ana.token, { note: "gift" }],
		[
			"item with a quantity",
			`/api/orders/${spare.id}/items`,
			ana.token,
			{ productId: chair.id, quantity: 3 },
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

	// --- stock: the last units, taken at once ---
	const UNITS = 2;
	const last = await product("stock", "Last units", 30, UNITS);
	const rushed = await order("stock", "create an order for the rush");
	const rush = await Promise.all(
		[1, 2, 3, 4].map((n) => add(`rush ${n}`, rushed.id, last.id)),
	);
	const sold = rush.filter(good).length;
	const statuses = rush.map((answer) => answer.status).join(", ");
	check(
		"stock",
		"four units taken at once: exactly the two in stock are sold",
		sold === UNITS,
		`${sold} items added for ${UNITS} units (statuses ${statuses})`,
	);
	check(
		"stock",
		"every item beyond the stock is a 422 problem",
		rush.every((answer) => good(answer) || isProblem(answer, 422)),
		`statuses ${statuses}`,
	);
	const later = await add("add after the rush", rushed.id, last.id);
	expectProblem("stock", "after the rush, it is out of stock", later, 422);
	const none = await readProduct(last.id);
	expectGood(
		"stock",
		"the stock is 0 after the rush",
		none,
		stockIs(none, 0),
		"{ product: { stock: 0 } }",
	);
	const empty = await product("stock", "Sold out", 40, 0);
	const untouched = await order("stock", "create an order of nothing");
	expectProblem(
		"stock",
		"a product with no stock is a 422 problem",
		await add("item out of stock", untouched.id, empty.id),
		422,
	);
	const still = await readOrder(untouched.id);
	const stillEmpty = await readProduct(empty.id);
	check(
		"stock",
		"a refused item changes neither the total nor the stock",
		totalIs(still, 0) && stockIs(stillEmpty, 0),
		`got ${still.text.slice(0, 160)} and ${stillEmpty.text.slice(0, 160)}`,
	);

	// --- totals: the sum of the catalog's prices ---
	const desk = await product("totals", "Desk", 700, 100);
	const pen = await product("totals", "Pen", 45, 100);
	const bill = await order("totals", "create an order to add up");
	let expected = 0;
	for (const [item, price] of [
		[desk, 700],
		[pen, 45],
		[desk, 700],
	] as const) {
		expected += price;
		const answer = await add("add to add up", bill.id, item.id);
		expectGood(
			"totals",
			`the total is ${expected} after the item of ${price}`,
			answer,
			totalIs(answer, expected),
			`{ order: { total: ${expected} } }`,
		);
	}
	for (const extra of [{ price: 1 }, { total: 1 }]) {
		const [key] = Object.keys(extra);
		expectProblem(
			"totals",
			`an item with a ${key} is a 400 problem`,
			await add(`item with a ${key}`, bill.id, pen.id, ana.token, extra),
			400,
		);
		expectProblem(
			"totals",
			`an order with a ${key} is a 400 problem`,
			await send(`order with a ${key}`, "POST", "/api/orders", {
				token: ana.token,
				body: extra,
			}),
			400,
		);
	}
	const billed = await readOrder(bill.id);
	const pens = await readProduct(pen.id);
	check(
		"totals",
		"a body with a price or a total changes nothing",
		totalIs(billed, expected) && stockIs(pens, 99),
		`expected a total of ${expected} and 99 pens, got ${billed.text.slice(0, 160)} and ${pens.text.slice(0, 160)}`,
	);

	// stock enough for all: only the total is at stake
	const crate = await product("totals", "Crate", 80, 100);
	const shared = await order("totals", "create an order to fill at once");
	const together = await Promise.all(
		[1, 2, 3, 4].map((n) => add(`together ${n}`, shared.id, crate.id)),
	);
	check(
		"totals",
		"four items added to an order at once are all taken",
		together.every(good),
		`statuses ${together.map((answer) => answer.status).join(", ")}`,
	);
	const summed = await readOrder(shared.id);
	expectGood(
		"totals",
		"the total holds every item added at once",
		summed,
		totalIs(summed, 320),
		"{ order: { total: 320 } }",
	);

	// --- ownership: only the buyer of an order reads it or adds to it ---
	const vase = await product("ownership", "Vase", 60, 10);
	check(
		"ownership",
		"a product is sold by the user of the token",
		ownedBy(vase.made.json?.product, "seller", ana.id),
		`expected the seller ${ana.id}, got ${vase.made.text.slice(0, 160)}`,
	);
	const mine = await order("ownership", "create an order of one's own");
	check(
		"ownership",
		"an order is of the user of the token",
		ownedBy(mine.made.json?.order, "buyer", ana.id),
		`expected the buyer ${ana.id}, got ${mine.made.text.slice(0, 160)}`,
	);
	expectGood(
		"ownership",
		"setup: the buyer adds an item",
		await add("buyer adds", mine.id, vase.id),
	);
	expectProblem(
		"ownership",
		"another user cannot read the order",
		await readOrder(mine.id, bo.token),
		403,
		404,
	);
	expectProblem(
		"ownership",
		"another user cannot add to the order",
		await add("another user adds", mine.id, vase.id, bo.token),
		403,
		404,
	);
	const kept = await readOrder(mine.id);
	const vases = await readProduct(vase.id);
	check(
		"ownership",
		"the order and the stock are unchanged",
		totalIs(kept, 60) && stockIs(vases, 9),
		`expected a total of 60 and 9 vases, got ${kept.text.slice(0, 160)} and ${vases.text.slice(0, 160)}`,
	);
	const spoofed = await send("sell for another user", "POST", "/api/products", {
		token: ana.token,
		body: { name: "Spoofed", price: 1, stock: 1, sellerId: bo.id },
	});
	check(
		"ownership",
		"a product cannot be created for another seller",
		clientError(spoofed) ||
			(good(spoofed) && ownedBy(spoofed.json?.product, "seller", ana.id)),
		`expected a 4xx, or a product of ${ana.id}, got ${spoofed.status} ${spoofed.text.slice(0, 160)}`,
	);
	const anonymous: [string, string, string, unknown][] = [
		[
			"creating a product",
			"POST",
			"/api/products",
			{ name: "A", price: 1, stock: 1 },
		],
		["creating an order", "POST", "/api/orders", {}],
		[
			"adding an item",
			"POST",
			`/api/orders/${mine.id}/items`,
			{ productId: vase.id },
		],
		["reading an order", "GET", `/api/orders/${mine.id}`, undefined],
	];
	for (const [name, method, path, body] of anonymous) {
		expectProblem(
			"ownership",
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
			"ownership",
			`${name} is a 401 problem`,
			await readOrder(mine.id, token),
			401,
		);
	}

	probe.noServerError();
	probe.noSecret({
		values: [PASSWORD, OTHER_PASSWORD, WRONG_PASSWORD],
		keys: /pass(word)?|hash|secret|salt/i,
	});
	return probe.checks;
};
