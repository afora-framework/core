import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	test,
} from "bun:test";
import {
	RepositoryScopeRequired,
	RepositoryUniqueViolation,
	UseCaseEntityNotFound,
} from "@afora/core";
import { jwtOf, verifyWebhook } from "@afora/core/adapters";
import {
	manualClock,
	propertyContract,
	providerContract,
	testApplicationOf,
} from "@afora/core/testing";
import { s3Storage } from "@afora/storage/std";
import { memoryStorage } from "@afora/storage/testing";
import {
	fakeS3,
	TEST_CREDENTIALS,
} from "../../packages/storage/tests/fixtures/s3-server.ts";
import { allTitles, Entries } from "./recipes/cursor-pagination.ts";
import { Product, Sku } from "./recipes/custom-property.ts";
import { countingProvider } from "./recipes/custom-provider.ts";
import { Listed } from "./recipes/custom-sink-or-stage.ts";
import { upload as uploadFrom } from "./recipes/direct-upload.browser.ts";
import { appWith as directWith, Upload } from "./recipes/direct-upload.ts";
import { appWith } from "./recipes/domain-events.ts";
import { appWith as uploadsWith } from "./recipes/file-upload.ts";
import { appWith as outboxWith } from "./recipes/outbox.ts";
import { appWith as webhooksWith } from "./recipes/outgoing-webhooks.ts";
import {
	EmailTaken,
	fakeMembers,
	Join,
	Member,
} from "./recipes/override-repository-method.ts";
import { appWith as catalogWith } from "./recipes/parse-another-api.ts";
import { archiveAndBring } from "./recipes/soft-delete.ts";
import { as, Pages, Site } from "./recipes/tenant-uniqueness.ts";

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();

test("recipes: each page shows the code of its file", async () => {
	const names = [
		"soft-delete",
		"cursor-pagination",
		"tenant-uniqueness",
		"domain-events",
		"outbox",
		"outgoing-webhooks",
		"parse-another-api",
		"custom-property",
		"custom-provider",
		"custom-sink-or-stage",
		"override-repository-method",
		"file-upload",
		"direct-upload",
	];
	for (const name of names) {
		const source = (await read(`./recipes/${name}.ts`)).trim();

		expect(await read(`../../docs/recipes/${name}.md`)).toContain(source);
	}
	const page = await read("../../docs/recipes/direct-upload.md");
	for (const file of ["browser.ts", "afora.json"]) {
		const source = await read(`./recipes/direct-upload.${file}`);
		expect(page).toContain(source.trim());
	}
});

test("soft delete: reads skip the row, withDeleted sees it, restore brings it back", async () => {
	const { hidden, all, back } = await archiveAndBring("first");

	expect(hidden).toBeUndefined();
	expect(all).toHaveLength(1);
	expect(all[0]?.isDeleted).toBe(true);
	expect(back.isDeleted).toBe(false);
	expect(back.title).toBe("first");
});

test("cursor pagination: every page, none repeated, the last has no next", async () => {
	for (const title of ["c", "a", "b", "e", "d"]) {
		await Entries.create({ title });
	}

	expect(await allTitles(2)).toEqual(["a", "b", "c", "d", "e"]);
	const last = await Entries.findCursor({
		orderBy: [{ key: "title" }],
		limit: 10,
	});
	expect(last.next).toBeUndefined();
	const first = await Entries.findCursor({
		orderBy: [{ key: "title" }],
		limit: 2,
	});
	expect(first.items.map((entry) => entry.title)).toEqual(["a", "b"]);
	expect(first.next).toBeString();
});

test("tenant uniqueness: the same slug in two tenants, not twice in one (#352)", async () => {
	const home = { slug: "home", title: "Home" };
	const { item } = await Site.run("create", home, as("t1"));
	await Site.run("create", home, as("t2"));

	const duplicate = await Site.run("create", home, as("t1")).catch(
		(error) => error,
	);
	expect(duplicate).toBeInstanceOf(RepositoryUniqueViolation);
	expect(duplicate.details.key).toBe("slug");
	expect(item.tenantId).toBe("t1");
	expect((await Site.run("list", {}, as("t1"))).total).toBe(1);
	const foreign = await Site.run("get", { id: item.id }, as("t2")).catch(
		(error) => error,
	);
	expect(foreign).toBeInstanceOf(UseCaseEntityNotFound);
	// Outside a call there is no tenant, so nothing is read.
	const outside = await Pages.findById(item.id).catch((error) => error);
	expect(outside).toBeInstanceOf(RepositoryScopeRequired);
});

test("domain events: the event reaches the publisher after the call", async () => {
	const published: { topic: string; event: unknown }[] = [];
	const app = appWith({
		publish(topic, event) {
			published.push({ topic, event });
		},
	});
	await app.start({ replace: true });

	await app.commands.Shop.run("place", { item: "mug" });

	expect(published).toHaveLength(1);
	expect(published[0]?.topic).toBe("Shop/order.placed");
	expect(published[0]?.event).toMatchObject({
		name: "order.placed",
		command: "Shop",
		operation: "place",
	});
});

test("custom property: normalizes, rejects and is unique", () => {
	expect(Product.safeParse({ sku: " mug-0001 ", name: "Mug" })).toEqual({
		value: { sku: "MUG-0001", name: "Mug" },
	});
	const bad = Product.safeParse({ sku: "mug", name: "Mug" });
	expect(bad.issues?.[0]?.path).toEqual(["sku"]);
	expect(Sku.demo().value).toBe("MUG-0001");
});

describe("custom property: its contract (#323)", () => {
	// The contract of a property: what docs/recipes/custom-property.md runs
	propertyContract({ describe, it, expect }, Sku, {
		valid: ["MUG-0001", " cup-1234 "],
		invalid: [undefined, "MUG-1", 42],
		stored: [[" cup-1234 ", "CUP-1234"]],
	});
});

describe("custom provider", () => {
	it("counts what the repository asks of it", async () => {
		const { provider, calls } = countingProvider();
		const { blueprintOf, entityOf, repositoryOf } = await import("@afora/core");
		class Tag extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.text })),
			{ unique: ["name"] },
		) {}
		const Tags = repositoryOf({
			entity: Tag,
			actions: ["create", "findById"],
			provider,
		});

		const tag = await Tags.create({ name: "bun" });
		await Tags.findById(tag.id);

		expect(calls.insert).toBe(1);
		expect(calls.findOne).toBe(1);
	});

	// The contract of a provider: what a provider author runs
	providerContract({ describe, it, expect }, () => countingProvider().provider);
});

test("custom stage and sink: the transform labels, the sink lists", () => {
	const built = Listed.build();

	expect(built.output).toBe("Listed");
	expect(built.labels).toEqual([
		"todo:Todo.create",
		"todo:Todo.get",
		"todo:Todo.list",
		"todo:Todo.update",
		"todo:Todo.delete",
	]);
});

describe("override a repository method in a test", () => {
	const input = { name: "Ana", email: "ana@example.com" };

	it("a fake that finds a member makes Join refuse", async () => {
		const error = await new Join(input)
			.execute({ members: fakeMembers(new Member(input)) })
			.catch((caught) => caught);

		expect(error.is(EmailTaken)).toBe(true);
	});

	it("a fake that finds none lets Join create", async () => {
		const { member } = await new Join(input).execute({
			members: fakeMembers(),
		});

		expect(member.email).toBe("ana@example.com");
	});
});

describe("file upload to a storage service", () => {
	const storage = memoryStorage();
	const api = uploadsWith(storage).outputs.Api.build();
	const upload = (file: File) => {
		const form = new FormData();
		form.set("avatar", file);
		return api.request("/avatars", { method: "POST", body: form });
	};

	it("stores the file through @afora/storage under a key of its own, and reads it back", async () => {
		const png = new Uint8Array(40);
		png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const response = await upload(
			new File([png], "../../me.png", { type: "image/png" }),
		);

		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.bytes).toBe(40);
		expect(body.url).toBeUndefined();
		expect(body.key).toMatch(/^avatars\/[0-9a-f-]{36}\.png$/);
		expect(body.key).not.toContain("me");
		const stored = await storage.get(body.key);
		expect(new Uint8Array(await (stored as Blob).arrayBuffer())).toEqual(png);
		expect(stored?.type).toBe("image/png");
	});

	it("refuses another type, and a file that only claims to be a PNG", async () => {
		const before = storage.keys().length;
		const text = await upload(
			new File(["hello"], "a.txt", { type: "text/plain" }),
		);
		const disguised = await upload(
			new File(["hello"], "me.png", { type: "image/png" }),
		);

		expect(text.status).toBe(400);
		expect(disguised.status).toBe(400);
		expect((await disguised.json()).title).toBe("InvalidFileContent");
		expect(storage.keys().length).toBe(before);
	});
});

test("outbox: the event is stored with the order, and not published by the call (#334)", async () => {
	const published: string[] = [];
	const app = outboxWith({
		publish: (topic) => {
			published.push(topic);
		},
	});
	const { item: order } = await app.commands.Shop.run("place", {
		item: "pen",
	});
	const stored = await app.repositories.Deliveries.findMany({
		where: { queue: "events", status: "pending" },
		orderBy: [{ key: "dueAt" }],
	});

	expect(stored.map((row) => [row.target, row.payload])).toEqual([
		[
			"broker",
			{
				topic: `orders/${order.id}`,
				event: {
					name: "order.placed",
					command: "Shop",
					operation: "place",
					entity: JSON.parse(JSON.stringify(order)),
				},
			},
		],
	]);
	expect(published).toEqual([]);
});

test("outgoing webhooks: each shop gets its own orders, signed with its own secret (#335)", async () => {
	const sent: { url: string; headers: Headers; body: Uint8Array }[] = [];
	const app = webhooksWith((async (url: string, init: RequestInit) => {
		sent.push({
			url,
			headers: new Headers(init.headers),
			body: init.body as Uint8Array,
		});
		return new Response(null, { status: 204 });
	}) as unknown as typeof fetch);
	const of = (shopId: string) => ({ context: { shopId } });
	const secrets = new Map<string, string>();
	for (const shopId of ["ana", "bia"]) {
		const { secret } = await app.commands.Shop.run(
			"addEndpoint",
			{ url: `https://${shopId}.example.com/hooks` },
			of(shopId),
		);
		secrets.set(shopId, secret);
	}
	const { item: order } = await app.commands.Shop.run(
		"place",
		{ item: "pen", note: "for a friend" },
		of("ana"),
	);
	await app.deliveries.drain();

	expect(sent.map(({ url }) => url)).toEqual(["https://ana.example.com/hooks"]);
	const { headers, body } = sent[0] as (typeof sent)[number];
	expect(JSON.parse(new TextDecoder().decode(body))).toMatchObject({
		type: "order.placed",
		data: { orderId: order.id, shopId: "ana", item: "pen" },
	});
	const check = (shopId: string) =>
		verifyWebhook(
			{ scheme: "standard-webhooks", secret: { env: "unused" } },
			[secrets.get(shopId) as string],
			{ header: (name) => headers.get(name) ?? undefined, body },
		);
	expect(await check("ana")).toBeUndefined();
	expect(await check("bia")).toBe("mismatch");
});

test("SEC-118: outgoing webhooks: the shop of an order is that of who calls", async () => {
	const sent: string[] = [];
	const app = webhooksWith((async (url: string) => {
		sent.push(url);
		return new Response(null, { status: 204 });
	}) as unknown as typeof fetch);
	const of = (shopId: string) => ({ context: { shopId } });
	for (const shopId of ["ana", "bia"]) {
		await app.commands.Shop.run(
			"addEndpoint",
			{ url: `https://${shopId}.example.com/hooks` },
			of(shopId),
		);
	}
	const order = { item: "pen", note: "for a friend" };
	await app.commands.Shop.run(
		"place",
		{ ...order, shopId: "ana" } as typeof order,
		of("bia"),
	).catch(() => {});
	await app.commands.Shop.run("place", order, of("bia"));
	await app.deliveries.drain();

	expect(new Set(sent)).toEqual(new Set(["https://bia.example.com/hooks"]));
});

describe("direct upload", () => {
	const secret = "a-secret-of-at-least-32-characters";
	const realFetch = globalThis.fetch;
	const savedSecret = process.env.JWT_SECRET;
	const png = (text: string) =>
		new File([text], "me.png", { type: "image/png" });

	/** The application on a fake S3; `fetch` reaches both, as a browser would. */
	const start = async () => {
		process.env.JWT_SECRET = secret;
		const server = fakeS3();
		const storage = s3Storage({
			bucket: "uploads",
			region: "us-east-1",
			credentials: TEST_CREDENTIALS,
			fetch: server.fetch,
		});
		const clock = manualClock("2027-01-01T00:00:30Z");
		const app = await testApplicationOf(directWith(storage), {
			runtime: { clock },
		});
		const api = app.outputs.Api.build();
		const urls: string[] = [];
		const lose = { answer: false };
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			if (url.startsWith("https://api.example")) return api.request(url, init);
			urls.push(url);
			expect(new Headers(init.headers).has("authorization")).toBe(false);
			if (lose.answer) await server.fetch(url, init); // stored, and the client never knew
			return server.fetch(url, init);
		}) as typeof fetch;
		const tokenOf = (subject: string) =>
			jwtOf({ secret }).sign({ subject }, { expiresIn: 3600 });
		const post = async (path: string, who: string, body = {}) =>
			api.request(`https://api.example${path}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${await tokenOf(who)}`,
					"content-type": "application/json",
				},
				body: JSON.stringify(body),
			});
		const send = async (file: File, who: string) =>
			uploadFrom(file, "https://api.example", await tokenOf(who));
		return { app, server, clock, post, send, urls, lose };
	};
	afterEach(() => {
		globalThis.fetch = realFetch;
		if (savedSecret === undefined) delete process.env.JWT_SECRET;
		else process.env.JWT_SECRET = savedSecret;
	});

	test("the browser sends the file to the storage, and a second upload to its URL changes nothing (#487)", async () => {
		const { server, post, send, urls } = await start();
		const id = await send(png("photo"), "ana");

		const [[key, stored] = []] = server.objects;
		expect(key).toMatch(/^uploads\/[0-9a-f-]{36}\.png$/);
		const again = await server.fetch(urls[0] as string, {
			method: "PUT",
			headers: { "content-type": "image/png", "if-none-match": "*" },
			body: "other",
		});
		expect(again.status).toBe(412);
		expect(new TextDecoder().decode(stored?.bytes)).toBe("photo");
		// Confirmed again, at once: the same answer
		const both = await Promise.all([
			post(`/uploads/${id}/confirm`, "ana"),
			post(`/uploads/${id}/confirm`, "ana"),
		]);
		expect(both.map(({ status }) => status)).toEqual([200, 200]);
	});

	test("an answer of the storage that was lost is not a failure (#487)", async () => {
		const { send, lose, server } = await start();
		lose.answer = true;
		await send(png("photo"), "ana");
		expect(server.objects.size).toBe(1);
	});

	test("what did not arrive, or is of another user, is not confirmed (#487)", async () => {
		const { post, server } = await start();
		const asked = await post("/uploads", "ana", {
			contentType: "image/png",
			bytes: 5,
		});
		expect(asked.status).toBe(201);
		const { id, url, headers } = (await asked.json()) as {
			id: string;
			url: string;
			headers: Record<string, string>;
		};
		expect((await post(`/uploads/${id}/confirm`, "ana")).status).toBe(409);
		expect((await post(`/uploads/${id}/confirm`, "bia")).status).toBe(404);
		await server.fetch(url, {
			method: "PUT",
			headers: { ...headers, "content-encoding": "gzip" },
			body: "photo",
		});
		expect((await post(`/uploads/${id}/confirm`, "ana")).status).toBe(409);
		const html = { contentType: "text/html", bytes: 5 };
		expect((await post("/uploads", "ana", html)).status).toBe(400);
	});

	test("the schedule removes the uploads never confirmed, with their objects, and no other (#487)", async () => {
		const { app, server, clock, post, send } = await start();
		const kept = await send(png("photo"), "ana");
		const asked = await post("/uploads", "ana", {
			contentType: "image/png",
			bytes: 5,
		});
		const left = (await asked.json()) as {
			id: string;
			url: string;
			headers: Record<string, string>;
		};
		await server.fetch(left.url, {
			method: "PUT",
			headers: left.headers,
			body: "stale",
		});
		expect(server.objects.size).toBe(2);

		clock.set("2027-01-01T23:00:00Z");
		await app.deliveries.drain();
		expect(server.objects.size).toBe(2);
		clock.set("2027-01-02T01:00:00Z");
		await app.deliveries.drain();

		expect(server.objects.size).toBe(1);
		// The token was signed by the real clock, so ask the repository
		const rows = await app.repositories.AllUploads.findMany({});
		expect(rows.map((row) => [row.id, row.status])).toEqual([[kept, "ready"]]);
		expect(rows[0]).toBeInstanceOf(Upload);
	});
});

describe("parse another API", () => {
	test("parse another API: the page shows the code and use-cases.md links it (#274)", async () => {
		const source = await read("./recipes/parse-another-api.ts");

		expect(await read("../../docs/recipes/parse-another-api.md")).toContain(
			source.trim(),
		);
		expect(await read("../../docs/use-cases.md")).toContain(
			"(recipes/parse-another-api.md)",
		);
	});
	const key = "catalog-key-that-must-not-leak";
	const savedKey = process.env.CATALOG_API_KEY;
	beforeAll(() => {
		process.env.CATALOG_API_KEY = key;
	});
	afterAll(() => {
		if (savedKey === undefined) delete process.env.CATALOG_API_KEY;
		else process.env.CATALOG_API_KEY = savedKey;
	});

	const good = {
		id: "mug-1",
		name: "Mug",
		image: "https://cdn.example.com/mug.png",
		tags: ["kitchen"],
	};
	const detail = "The catalog gave an answer that cannot be used.";

	/** The application on a catalog that answers as `answer` says, and what it was sent. */
	const start = (answer: () => Response | Promise<Response>) => {
		const sent: { url: URL; init: RequestInit }[] = [];
		const { app, api } = catalogWith(async (url, init) => {
			sent.push({ url, init });
			return answer();
		});
		const get = async (id = "mug-1") => {
			const response = await api.request(`/products/${id}`);
			const text = await response.text();
			expect(text).not.toContain(key);
			const body: Record<string, unknown> = JSON.parse(text);
			return { status: response.status, body };
		};
		return { app, get, sent };
	};
	const json = (value: unknown, init?: ResponseInit) => () =>
		new Response(JSON.stringify(value), init);

	/** The 502 of the recipe: the fixed detail, and nothing the catalog sent. */
	const refused = async (answer: () => Response | Promise<Response>) => {
		const { get } = start(answer);
		const { status, body } = await get();
		expect(status).toBe(502);
		expect(body).toMatchObject({
			title: "CatalogAnswerRejected",
			layer: "service",
			detail,
		});
		expect(body.issues).toBeUndefined();
		expect(body.details).toBeUndefined();
	};

	test("parse another API: a good answer is given as declared (#274)", async () => {
		const { get, sent } = start(json(good));

		const { status, body } = await get();

		expect(status).toBe(200);
		expect(body).toEqual(good);
		expect(new Headers(sent[0]?.init.headers).get("authorization")).toBe(
			`Bearer ${key}`,
		);
	});

	test("parse another API: an extra key, a private or non-https URL and an over-long text are a 502 with a fixed detail (#274)", async () => {
		const bad: unknown[] = [
			{ ...good, leaked: "S3CR3T" },
			{ ...good, tags: [{ leaked: "S3CR3T" }] },
			{ id: good.id, name: good.name, image: good.image },
			{ ...good, name: 5 },
			null,
			[],
			"S3CR3T",
			{ ...good, image: "http://cdn.example.com/S3CR3T" },
			{ ...good, image: "javascript:alert('S3CR3T')" },
			{ ...good, image: "https://127.0.0.1/S3CR3T" },
			{ ...good, name: "S3CR3T".padEnd(121, "x") },
			{ ...good, tags: Array(11).fill("S3CR3T") },
		];
		for (const value of bad) {
			await refused(json(value));
		}
		const proto = JSON.stringify(good).replace("{", '{"__proto__":{"x":1},');
		await refused(() => new Response(proto));
		expect(({} as { x?: unknown }).x).toBeUndefined();

		for (const value of [good, { ...good, leaked: "S3CR3T" }]) {
			const { app } = start(
				json(value, { status: value === good ? 500 : 200 }),
			);
			const error = await app.commands.Catalog.run("get", {
				id: "mug-1",
			}).catch((caught) => caught);
			const all = `${Bun.inspect(error)} ${JSON.stringify(error.details)}`;
			expect(error.name).toBe("CatalogAnswerRejected");
			expect(all).not.toContain(key);
			expect(all).not.toContain("S3CR3T");
		}
	});

	test("parse another API: a key name of the other side cannot forge a log line (#274)", async () => {
		const { app } = start(json({ ...good, "x\r\nINFO \u001b\u2028forged": 1 }));

		const error = await app.commands.Catalog.run("get", { id: "mug-1" }).catch(
			(caught) => caught,
		);

		expect(error.details.reason).toBe("x??INFO???forged: undeclared_key");
	});

	test("parse another API: an oversized, non-JSON, non-2xx or failed call is a 502 (#274)", async () => {
		let cancelled = false;
		let pulled = 0;
		// Endless, and with no content-length
		await refused(
			() =>
				new Response(
					new ReadableStream({
						pull(controller) {
							pulled++;
							controller.enqueue(new Uint8Array(16 * 1024).fill(32));
						},
						cancel() {
							cancelled = true;
						},
					}),
				),
		);
		expect(cancelled).toBe(true);
		expect(pulled).toBeLessThan(10);
		await refused(
			() => new Response(JSON.stringify(good) + " ".repeat(64 * 1024)),
		);
		await refused(() => new Response(null));
		await refused(() => new Response("<html></html>"));
		await refused(() => new Response('{"id":'));
		await refused(json(good, { status: 404 }));
		await refused(json(good, { status: 500 }));
		await refused(() => Promise.reject(new TypeError(`reset ${key}`)));
		await refused(() =>
			Promise.reject(new DOMException("timed out", "TimeoutError")),
		);
		// Fails after the headers, while the body is read
		await refused(
			() =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.error(new Error("reset"));
						},
					}),
				),
		);
	});

	test("parse another API: the call follows no redirect, has a timeout and encodes the id (#274)", async () => {
		const redirect = start(
			() =>
				new Response(null, {
					status: 302,
					headers: { location: "https://elsewhere.example.com/" },
				}),
		);

		expect((await redirect.get()).status).toBe(502);

		expect(redirect.sent).toHaveLength(1);
		const [{ url, init } = {} as (typeof redirect.sent)[number]] =
			redirect.sent;
		expect(url.href).toBe("https://catalog.example.com/v1/products/mug-1");
		expect(init.redirect).toBe("manual");
		expect(init.signal).toBeInstanceOf(AbortSignal);
		for (const id of ["A_B", "a%2Fb", "a%3Fc"]) {
			const { get, sent } = start(json(good));
			expect((await get(id)).status).toBe(400);
			expect(sent).toEqual([]);
		}
	});
});
