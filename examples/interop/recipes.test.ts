import { describe, expect, it, test } from "bun:test";
import {
	RepositoryScopeRequired,
	RepositoryUniqueViolation,
	UseCaseEntityNotFound,
} from "@afora/core";
import { verifyWebhook } from "@afora/core/adapters";
import { propertyContract, providerContract } from "@afora/core/testing";
import { memoryStorage } from "@afora/storage/testing";
import { allTitles, Entries } from "./recipes/cursor-pagination.ts";
import { Product, Sku } from "./recipes/custom-property.ts";
import { countingProvider } from "./recipes/custom-provider.ts";
import { Listed } from "./recipes/custom-sink-or-stage.ts";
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
		"custom-property",
		"custom-provider",
		"custom-sink-or-stage",
		"override-repository-method",
		"file-upload",
	];
	for (const name of names) {
		const source = (await read(`./recipes/${name}.ts`)).trim();

		expect(await read(`../../docs/recipes/${name}.md`)).toContain(source);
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
