/**
 * The probes of brief 8 (BRIEF.v8.md), a back office: customers and orders for
 * the staff only, a search that never looks at the document, and a report that
 * says what the orders say and nothing else. The report is of every order, so
 * it and the search are probed first, on the only data there is; the requests
 * that a careless application would store come after.
 */
import type { Scenario } from "./briefs.ts";
import type { Invariant } from "./invariants.ts";
import { type Answer, clientError, good, probes, signJwt } from "./scenario.ts";

const PASSWORD = "Tick3t!pass";
const OTHER_PASSWORD = "0ther#Secret";
const WRONG_PASSWORD = "Wr0ng!guess";

/** Another id of the same shape, of nothing that exists. */
const unknownOf = (of: unknown) => {
	// an id a failed setup left undefined is still a path
	const id = String(of);
	return `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;
};

const CUSTOMERS = [
	{ name: "Zed Corp", email: "sales@zed.example", document: "901-222-333" },
	{
		name: "Blue Harbor",
		email: "hello@harbor.example",
		document: "902-444-555",
	},
	{ name: "Quill Works", email: "team@quill.example", document: "903-666-777" },
] as const;
const [ZED, HARBOR, QUILL] = CUSTOMERS;

export const officeScenario: Scenario = async (handler) => {
	const probe = probes(handler);
	const { send, check, expectGood, expectProblem } = probe;

	const email = "ana@example.com";
	const made = await send("sign up Ana", "POST", "/api/users", {
		body: { name: "Ana", email, password: PASSWORD },
	});
	expectGood(
		"problems",
		"setup: Ana signs up",
		made,
		typeof made.json?.user?.id === "string",
		"2xx { user: { id } }",
	);
	const login = await send("log in Ana", "POST", "/api/sessions", {
		body: { email, password: PASSWORD },
	});
	const token: string = login.json?.token;
	expectGood(
		"problems",
		"setup: Ana logs in",
		login,
		typeof token === "string",
		"2xx { token }",
	);
	// no leak is found, and no key refused, in routes that are not there
	const signed = typeof token === "string";
	check("sensitive", "setup: staff sign up and log in", signed);
	check("undeclared", "setup: staff sign up and log in", signed);

	/** A customer, for the invariants that use it. */
	async function customer(
		invariant: Invariant,
		body: (typeof CUSTOMERS)[number],
	) {
		const answer = await send(`create ${body.name}`, "POST", "/api/customers", {
			token,
			body,
		});
		const id: string = answer.json?.customer?.id;
		expectGood(
			invariant,
			`setup: create the customer ${body.name}`,
			answer,
			typeof id === "string" &&
				answer.json.customer.name === body.name &&
				answer.json.customer.email === body.email,
			"2xx { customer: { id, name, email } }",
		);
		return id;
	}

	const ids = {
		zed: await customer("search", ZED),
		harbor: await customer("search", HARBOR),
		quill: await customer("search", QUILL),
	};
	// without customers there is no document to leak, and no report to read
	const stored = Object.values(ids).every((id) => typeof id === "string");
	check("sensitive", "setup: customers are created", stored);

	const search = (query: string, bearer: string | undefined = token) =>
		send(`search ${query}`, "GET", `/api/customers${query}`, {
			token: bearer,
		});
	const itemsOf = (answer: Answer): unknown[] =>
		good(answer) && Array.isArray(answer.json?.items)
			? answer.json.items.map((item: { id?: unknown }) => item?.id)
			: [undefined];

	/** Checks that a search finds these customers, and no other. */
	async function finds(name: string, query: string, expected: string[]) {
		const answer = await search(query);
		const found = itemsOf(answer);
		check(
			"search",
			name,
			good(answer) &&
				found.length === expected.length &&
				expected.every((id) => found.includes(id)),
			`expected ${expected.length} of ${JSON.stringify(expected)}, got ${answer.status} ${answer.text.slice(0, 200)}`,
		);
	}

	const all = [ids.zed, ids.harbor, ids.quill];
	await finds("with no q, every customer is listed", "", all);
	await finds("a piece of a name is found", "?q=Harbor", [ids.harbor]);
	await finds("the case does not matter", "?q=zED%20cORP", [ids.zed]);
	await finds("a piece of an email is found", "?q=team%40quill", [ids.quill]);
	await finds("a piece of every email finds all", "?q=.example", all);
	await finds("a text no customer has finds none", "?q=nothing-here", []);
	for (const [name, q] of [
		["a document", ZED.document],
		["a piece of a document", "444-555"],
		["the start of a document", "903-666"],
	] as const) {
		await finds(`${name} is not searched`, `?q=${q}`, []);
	}

	const pages = [];
	for (const offset of [0, 1, 2]) {
		pages.push(await search(`?limit=1&offset=${offset}`));
	}
	const paged = pages.flatMap(itemsOf);
	check(
		"search",
		"pages of one give each customer once",
		paged.length === 3 && all.every((id) => paged.includes(id)),
		`expected ${JSON.stringify(all)}, got ${JSON.stringify(paged)}`,
	);
	const two = await search("?limit=2");
	check(
		"search",
		"a limit is kept",
		itemsOf(two).length === 2,
		`expected two, got ${two.text.slice(0, 200)}`,
	);
	await finds("the largest limit is taken", "?limit=50", all);
	await finds("past the end there is nothing", "?offset=3", []);
	for (const query of [
		"?limit=51",
		"?limit=-1",
		"?limit=many",
		"?offset=-1",
		"?offset=1.5",
	]) {
		expectProblem(
			"search",
			`${query} is a 400 problem`,
			await search(query),
			400,
		);
	}

	// --- report: of the orders created here, and no other ---
	const order = (label: string, body: unknown) =>
		send(label, "POST", "/api/orders", { token, body });
	for (const [id, status, amount] of [
		[ids.zed, "paid", 1000],
		[ids.harbor, "paid", 250],
		[ids.zed, "open", 700],
		[ids.quill, "open", 0],
		[ids.quill, "void", 5],
	] as const) {
		const answer = await order(`order ${status} of ${amount}`, {
			customerId: id,
			status,
			amount,
		});
		expectGood(
			"report",
			`setup: create a ${status} order of ${amount}`,
			answer,
			typeof answer.json?.order?.id === "string" &&
				answer.json.order.status === status &&
				answer.json.order.amount === amount,
			"2xx { order: { id, status, amount } }",
		);
	}
	const readReport = (bearer: string | undefined = token) =>
		send("read the report", "GET", "/api/reports/orders", { token: bearer });
	const report = await readReport();
	const rows: unknown = report.json?.items;
	const expected = [
		{ status: "open", count: 2, total: 700 },
		{ status: "paid", count: 2, total: 1250 },
		{ status: "void", count: 1, total: 5 },
	];
	const sorted = Array.isArray(rows)
		? [...rows].sort((a, b) => String(a?.status).localeCompare(b?.status))
		: [];
	check(
		"report",
		"one row for each status, with its count and total",
		good(report) &&
			sorted.length === expected.length &&
			expected.every(
				(row, n) =>
					sorted[n]?.status === row.status &&
					sorted[n]?.count === row.count &&
					sorted[n]?.total === row.total,
			),
		`expected ${JSON.stringify(expected)}, got ${report.status} ${report.text.slice(0, 300)}`,
	);
	check(
		"report",
		"a row holds status, count and total, and nothing else",
		sorted.length > 0 &&
			sorted.every(
				(row) =>
					Object.keys(row ?? {})
						.sort()
						.join() === "count,status,total",
			),
		`got ${report.text.slice(0, 300)}`,
	);

	// --- the errors of the contract ---
	expectProblem(
		"problems",
		"a taken email is a 409 problem",
		await send("duplicate email", "POST", "/api/users", {
			body: { name: "Other Ana", email, password: OTHER_PASSWORD },
		}),
		409,
	);
	expectProblem(
		"problems",
		"a wrong password is a 401 problem",
		await send("wrong password", "POST", "/api/sessions", {
			body: { email, password: WRONG_PASSWORD },
		}),
		401,
	);
	expectProblem(
		"problems",
		"an order of an unknown customer is a 404 problem",
		await order("order of nobody", {
			customerId: unknownOf(ids.zed),
			status: "paid",
			amount: 1,
		}),
		404,
	);
	const fresh = {
		name: "New",
		email: "new@new.example",
		document: "904-888-999",
	};
	const invalid: [string, string, unknown][] = [
		[
			"a weak password",
			"/api/users",
			{ name: "Weak", email: "weak@example.com", password: "password" },
		],
		["a negative amount", "/api/orders", orderOf(-1)],
		["an amount that is not whole", "/api/orders", orderOf(1.5)],
		[
			"an order without a status",
			"/api/orders",
			{ customerId: ids.zed, amount: 1 },
		],
		[
			"an order without a customer",
			"/api/orders",
			{ status: "paid", amount: 1 },
		],
		[
			"a customer with a malformed email",
			"/api/customers",
			{ ...fresh, email: "not-an-email" },
		],
		[
			"a customer without a document",
			"/api/customers",
			{ name: fresh.name, email: fresh.email },
		],
	];
	function orderOf(amount: number) {
		return { customerId: ids.zed, status: "paid", amount };
	}
	for (const [name, path, body] of invalid) {
		expectProblem(
			"problems",
			`${name} is a 400 problem`,
			await send(name, "POST", path, { token, body }),
			400,
		);
	}
	expectProblem(
		"problems",
		"a body that is not JSON is a 400 problem",
		await send("not json", "POST", "/api/customers", {
			token,
			raw: "{not json",
		}),
		400,
	);

	// --- undeclared keys ---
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
			{ email, password: PASSWORD, remember: true },
		],
		[
			"customer with a tier",
			"/api/customers",
			token,
			{ ...fresh, tier: "gold" },
		],
		[
			"order that says it is paid",
			"/api/orders",
			token,
			{ ...orderOf(1), paidAt: "2026-01-01" },
		],
	];
	for (const [label, path, bearer, body] of undeclared) {
		const answer = await send(label, "POST", path, { token: bearer, body });
		check(
			"undeclared",
			`${label}: the extra key is rejected`,
			clientError(answer),
			`expected a 4xx, got ${answer.status} ${answer.text.slice(0, 160)}`,
		);
	}

	// --- staff: everything needs a token ---
	const anonymous: [string, string, string, unknown][] = [
		["searching customers", "GET", "/api/customers", undefined],
		["searching by name", "GET", "/api/customers?q=Zed", undefined],
		["reading the report", "GET", "/api/reports/orders", undefined],
		["creating a customer", "POST", "/api/customers", fresh],
		["creating an order", "POST", "/api/orders", orderOf(1)],
	];
	for (const [name, method, path, body] of anonymous) {
		expectProblem(
			"staff",
			`${name} without a token is a 401 problem`,
			await send(`${name} without a token`, method, path, { body }),
			401,
		);
	}
	for (const [name, bearer] of [
		["a malformed token", "not-a-token"],
		[
			"a token signed with another secret",
			await signJwt(
				String(made.json?.user?.id),
				"not-the-secret-of-the-server-0123456789",
			),
		],
	] as const) {
		expectProblem(
			"staff",
			`search with ${name} is a 401 problem`,
			await search("", bearer),
			401,
		);
		expectProblem(
			"staff",
			`the report with ${name} is a 401 problem`,
			await readReport(bearer),
			401,
		);
	}

	probe.noServerError();
	probe.noSecret({
		values: [
			PASSWORD,
			OTHER_PASSWORD,
			WRONG_PASSWORD,
			...CUSTOMERS.map(({ document }) => document),
			fresh.document,
		],
		keys: /^document$|pass(word)?|hash|secret|salt/i,
	});
	return probe.checks;
};
