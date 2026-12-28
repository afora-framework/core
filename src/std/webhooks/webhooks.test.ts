import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createContext, runInContext } from "node:vm";
import { verifyWebhook } from "../../adapters";
import { lastErrorNoteOf as answerOf } from "../../core/delivery/note";
import type { JsonValue } from "../../core/json";
import { signWebhook } from "../../core/output/webhook";
import { memoryTracer } from "../../core/tracing/tracing";
import {
	Delivery,
	deliveriesOf,
	InvalidWebhookEndpoint,
	InvalidWebhookPublisher,
	outboxEvents,
	WebhookEndpoint,
	type WebhookPublisherOptions,
	webhookEndpointOf,
	webhookEndpointsOf,
	webhookPublisher,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	type IEventPublisher,
	inMemoryProvider,
	type PublishedEvent,
	publishEvents,
	repositoryOf,
} from "../../index";
import { matchesTopic } from "./topic";

const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
process.env.WEBHOOKS_TEST_SECRET = SECRET;
process.env.WEBHOOKS_TEST_OLD = "whsec_b2xkLW9sZC1vbGQtb2xkLW9sZC1vbGQ=";

interface Got {
	readonly url: string;
	readonly init: RequestInit;
	readonly headers: Record<string, string>;
	readonly text: string;
	readonly body: {
		id: string;
		type: string;
		occurredAt: string;
		data: Record<string, JsonValue>;
	};
}

/** A `fetch` that keeps what it is asked and answers with what `answer` gives. */
function recorder(
	answer: (got: Got, count: number) => Response = () => new Response(null),
) {
	const got: Got[] = [];
	return {
		got,
		fetch: async (url: string, init: RequestInit) => {
			const text = new TextDecoder().decode(init.body as Uint8Array);
			const each: Got = {
				url,
				init,
				headers: init.headers as Record<string, string>,
				text,
				body: JSON.parse(text),
			};
			got.push(each);
			return answer(each, got.length);
		},
	};
}

const event: PublishedEvent = Object.freeze({
	name: "placed",
	command: "Shop",
	operation: "place",
	entity: { id: "o1", item: "pen", shopId: "s1" },
});
const env = { env: "WEBHOOKS_TEST_SECRET" };
const HOOK = "https://hooks.example.com/in?token=t0ken";
const failureOf = async (work: unknown) => {
	try {
		await work;
	} catch (error) {
		return error as Error & { details: Record<string, unknown> };
	}
	throw new Error("Expected a failure.");
};
const one = (options: Partial<WebhookPublisherOptions>) =>
	webhookPublisher({
		endpoints: { "orders/*": HOOK },
		secret: env,
		...options,
	});

describe("the request of webhookPublisher (#335)", () => {
	test("is a signed POST of { id, type, occurredAt, data }, which verifyWebhook accepts (#335)", async () => {
		const { got, fetch } = recorder();
		await one({ fetch }).publish("orders/o1", event);
		expect(got).toHaveLength(1);
		const { url, init, headers, body } = got[0] as Got;
		expect(url).toBe(HOOK);
		expect(init.method).toBe("POST");
		expect(init.redirect).toBe("manual");
		expect(headers["content-type"]).toBe("application/json");
		expect(Object.keys(body)).toEqual(["id", "type", "occurredAt", "data"]);
		expect(body).toMatchObject({ type: "placed", data: event.entity });
		expect(headers["webhook-id"]).toBe(body.id);
		const check = (secret: string, bytes = init.body as Uint8Array) =>
			verifyWebhook({ scheme: "standard-webhooks", secret: env }, [secret], {
				header: (name) => headers[name],
				body: bytes,
			});
		expect(await check(SECRET)).toBeUndefined();
		expect(await check(process.env.WEBHOOKS_TEST_OLD as string)).toBe(
			"mismatch",
		);
		expect(await check(SECRET, new TextEncoder().encode("{}"))).toBe(
			"mismatch",
		);
	});

	test("signs the reference vector of Standard Webhooks (#335)", async () => {
		expect(
			await signWebhook({ scheme: "standard-webhooks" }, SECRET, {
				id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
				timestamp: 1614265330,
				body: new TextEncoder().encode('{"test": 2432232314}'),
			}),
		).toEqual({
			"webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
			"webhook-timestamp": "1614265330",
			"webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
		});
	});

	test("hmac-sha256 signs the body in a header (#335)", async () => {
		for (const more of [
			{},
			{ encoding: "base64", prefix: "sha256=" },
		] as const) {
			const { got, fetch } = recorder();
			const options = {
				scheme: "hmac-sha256",
				header: "X-Signature",
				...more,
			} as const;
			await one({ fetch, ...options }).publish("orders/o1", event);
			const { headers, init } = got[0] as Got;
			expect(headers["webhook-id"]).toBeUndefined();
			expect(
				await verifyWebhook({ ...options, secret: env }, [SECRET], {
					header: (name) => headers[name],
					body: init.body as Uint8Array,
				}),
			).toBeUndefined();
		}
	});

	test("signs with the first secret that is set, and needs one (#335)", async () => {
		const { got, fetch } = recorder();
		await one({
			fetch,
			secret: { env: ["WEBHOOKS_TEST_NONE", "WEBHOOKS_TEST_SECRET"] },
		}).publish("orders/o1", event);
		const { headers, init } = got[0] as Got;
		expect(
			await verifyWebhook(
				{ scheme: "standard-webhooks", secret: env },
				[SECRET],
				{
					header: (name) => headers[name],
					body: init.body as Uint8Array,
				},
			),
		).toBeUndefined();

		const missing = await failureOf(
			one({ fetch, secret: { env: "WEBHOOKS_TEST_NONE" } }).publish(
				"orders/o1",
				event,
			),
		);
		expect(missing.name).toBe("WebhookSecretMissing");
		expect(missing.message).toContain("WEBHOOKS_TEST_NONE");
		expect(got).toHaveLength(1);
	});

	test("the data of an event with a payload is its payload (#335)", async () => {
		const { got, fetch } = recorder();
		await one({ fetch }).publish("orders/o1", {
			...event,
			entity: null,
			payload: { orderId: "o1" },
		});
		expect(got[0]?.body.data).toEqual({ orderId: "o1" });
	});

	test("goes to the endpoints of the topic, each once (#335)", async () => {
		const { got, fetch } = recorder();
		const publisher = webhookPublisher({
			endpoints: {
				"orders/{id}": ["https://a.example.com", "https://b.example.com/"],
				"orders/*": "https://a.example.com/",
				"*": "https://c.example.com",
			},
			secret: env,
			fetch,
		});
		await publisher.publish("orders/o1", event);
		// sent at the same time, each after it is signed: they arrive in no order
		expect(got.map(({ url }) => url).sort()).toEqual([
			"https://a.example.com/",
			"https://b.example.com/",
		]);
		await publisher.publish("none/of/them", event);
		expect(got).toHaveLength(2);
	});

	test("matches topics segment by segment (#335)", () => {
		const matches = (pattern: string, ...topics: string[]) =>
			topics.map((topic) => matchesTopic(pattern, topic));
		expect(matches("orders/*", "orders/1", "orders/", "orders/1/2")).toEqual([
			true,
			false,
			false,
		]);
		expect(matches("a-{x}.{y}/b", "a-1.2/b", "a-.2/b", "a-1.2/c")).toEqual([
			true,
			false,
			false,
		]);
		expect(matches("a.c", "a.c", "abc")).toEqual([true, false]);
	});

	test("refuses options it cannot use (#335)", () => {
		const bad: Record<string, unknown>[] = [
			{ secret: undefined },
			{ secret: "text" },
			{ scheme: "stripe" },
			{ scheme: "hmac-sha256" },
			{ scheme: "hmac-sha256", header: "Content-Type" },
			{ header: "X-Signature" },
			{ timeout: 0 },
			{ timeout: 300_000 },
			{ maxBytes: 0 },
			{ allowPrivate: "yes" },
			{ endpoints: { a: 1 } },
			{ endpoint: HOOK },
		];
		for (const options of bad) {
			expect(() => one(options as never)).toThrow(InvalidWebhookPublisher);
		}
	});
});

describe("what webhookPublisher refuses (#335)", () => {
	const REFUSED = [
		"http://hooks.example.com",
		"ftp://hooks.example.com",
		"file:///etc/passwd",
		"not a url",
		"https://user:pass@hooks.example.com",
		"https://localhost",
		"https://LOCALHOST.",
		"https://api.localhost",
		"https://intranet",
		"https://127.0.0.1",
		"https://127.255.255.254:8443",
		"https://10.1.2.3",
		"https://172.16.0.1",
		"https://172.31.255.255",
		"https://192.168.1.1",
		"https://169.254.169.254/latest/meta-data",
		"https://0.0.0.0",
		// The spellings of 127.0.0.1 and of 10.0.0.1 that the URL parser reads.
		"https://2130706433",
		"https://0x7f000001",
		"https://0x7f.1",
		"https://0177.0.0.1",
		"https://127.1",
		"https://10.1",
		"https://１２７.0.0.1",
		"https://[::1]",
		"https://[::]",
		"https://[fc00::1]",
		"https://[fd12:3456::1]",
		"https://[fe80::1]",
		"https://[febf::1]",
		"https://[::ffff:127.0.0.1]",
		"https://[::ffff:7f00:1]",
		"https://[::ffff:10.0.0.1]",
		"https://[::ffff:169.254.169.254]",
		"https://[0:0:0:0:0:ffff:192.168.0.1]",
		"https://[64:ff9b::10.0.0.1]",
		`https://hooks.example.com/${"a".repeat(2048)}`,
	];

	test("an address that is not public or not https:, when declared and when called (#335)", async () => {
		const { got, fetch } = recorder();
		for (const url of REFUSED) {
			expect(() => one({ endpoints: { "orders/*": url } })).toThrow(
				InvalidWebhookEndpoint,
			);
			const error = await failureOf(
				one({ endpoints: () => [url], fetch }).publish("orders/o1", event),
			);
			expect([url, error.name]).toEqual([url, "InvalidWebhookEndpoint"]);
		}
		expect(got).toEqual([]);
	});

	test("allowPrivate admits them, and http:, and nothing else (#335)", async () => {
		const { got, fetch } = recorder();
		const local = [
			"http://localhost:3000/in",
			"https://127.0.0.1/",
			"http://[::1]/",
		];
		await one({ allowPrivate: true, endpoints: () => local, fetch }).publish(
			"orders/o1",
			event,
		);
		expect(got.map(({ url }) => url).sort()).toEqual([...local].sort());
		for (const url of ["file:///etc/passwd", "https://a:b@localhost"]) {
			expect(() => one({ allowPrivate: true, endpoints: { a: url } })).toThrow(
				InvalidWebhookEndpoint,
			);
		}
	});

	test("the errors name the host and not the rest of the URL (#335)", async () => {
		const refused = await failureOf(
			one({
				endpoints: () => ["https://10.0.0.1/hook?token=t0ken"],
			}).publish("orders/o1", event),
		);
		const down = await failureOf(
			one({
				fetch: async (url) => {
					throw Object.assign(new Error(`cannot reach ${url}`), {
						code: "ECONNREFUSED",
					});
				},
			}).publish("orders/o1", event),
		);
		expect(down.name).toBe("WebhookDeliveryFailed");
		expect(down.message).toContain("hooks.example.com");
		expect(down.message).toContain("ECONNREFUSED");
		for (const error of [refused, down]) {
			const all = `${error.message} ${JSON.stringify(error)} ${JSON.stringify(error.details)} ${String(error.cause)}`;
			expect(all).not.toContain("t0ken");
			expect(all).not.toContain(SECRET);
		}
	});
});

describe("the answer to a webhook, over HTTP (#335)", () => {
	const seen: string[] = [];
	let sent = 0;
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		idleTimeout: 30,
		fetch: async (request) => {
			const { pathname } = new URL(request.url);
			seen.push(pathname);
			await request.text();
			switch (pathname) {
				case "/redirect":
					return new Response(null, {
						status: 307,
						headers: { location: "/target" },
					});
				case "/slow":
					await Bun.sleep(2000);
					return new Response("late");
				case "/big":
				case "/big-ok":
					return new Response(
						new ReadableStream({
							async pull(controller) {
								await Bun.sleep(1);
								sent += 1024;
								// "~": a signature may start with any letter, and the start of one at the
								// end of a cut answer is removed.
								controller.enqueue(new Uint8Array(1024).fill(126));
							},
						}),
						{ status: pathname === "/big" ? 500 : 200 },
					);
				case "/stalls":
					return new Response(
						new ReadableStream({
							start: (controller) => controller.enqueue(new Uint8Array([97])),
							pull: () => new Promise(() => {}),
						}),
						{
							status: 503,
						},
					);
				case "/encoded":
				case "/encoded-ok":
					return new Response(Bun.gzipSync(Buffer.from("a long answer")), {
						status: pathname === "/encoded" ? 500 : 200,
						headers: { "content-encoding": "gzip" },
					});
				case "/encoded-oddly":
					return new Response("x", {
						status: 500,
						headers: { "content-encoding": "t0ken" },
					});
				case "/identity":
					return new Response("plain", {
						status: 500,
						headers: { "content-encoding": "identity" },
					});
				case "/refuses":
					return new Response("no such order", { status: 422 });
				default:
					return new Response("ok");
			}
		},
	});
	afterAll(() => server.stop(true));
	const to = (path: string, more: Partial<WebhookPublisherOptions> = {}) =>
		one({
			endpoints: { "orders/*": `http://127.0.0.1:${server.port}${path}` },
			allowPrivate: true,
			...more,
		}).publish("orders/o1", event);
	beforeEach(() => {
		seen.length = 0;
		sent = 0;
	});

	test("a 2xx is a delivery (#335)", async () => {
		await to("/ok");
		expect(seen).toEqual(["/ok"]);
	});

	test("a redirect is a failure and is not followed (#335)", async () => {
		const error = await failureOf(to("/redirect"));
		expect(error.name).toBe("WebhookDeliveryFailed");
		expect(error.message).toContain("redirect");
		expect(seen).toEqual(["/redirect"]);
	});

	test("another status is a failure that keeps the status and the answer (#335)", async () => {
		const error = await failureOf(to("/refuses"));
		expect(error.details).toMatchObject({ status: 422 });
		expect(answerOf(error)).toBe("no such order");
		// What logs or prints the exception does not print the answer.
		expect(Bun.inspect(error) + JSON.stringify(error)).not.toContain(
			"no such order",
		);
	});

	test("an answer is read up to maxBytes, and its first KiB kept (#335)", async () => {
		const error = await failureOf(to("/big", { maxBytes: 8192 }));
		expect(answerOf(error)).toBe("~".repeat(1024));
		await to("/big-ok");
		await Bun.sleep(50);
		// What the buffers between the two hold, and not a stream without end.
		const before = sent;
		await Bun.sleep(100);
		expect(sent - before).toBeLessThan(4096);
		const short = await failureOf(to("/big", { maxBytes: 10 }));
		expect(answerOf(short)).toBe("~".repeat(10));
	});

	test("SEC-117: asks for an answer that is not encoded, and leaves an encoded one unread", async () => {
		const { got, fetch } = recorder();
		await one({ fetch }).publish("orders/o1", event);
		expect(got[0]?.headers["accept-encoding"]).toBe("identity");
		expect(got[0]?.init).toMatchObject({ decompress: false });

		const error = await failureOf(to("/encoded"));
		expect(error.details).toMatchObject({ status: 500 });
		expect(answerOf(error)).toBe("(an answer encoded with gzip, not read)");
		// What the receiver writes there is not repeated.
		const odd = await failureOf(to("/encoded-oddly"));
		expect(answerOf(odd)).toBe("(an encoded answer, not read)");
		// A success is one, however it is written.
		await to("/encoded-ok");
		const plain = await failureOf(to("/identity"));
		expect(answerOf(plain)).toBe("plain");
	});

	test("SEC-117: an encoded answer is not inflated before it is counted", async () => {
		let read = 0;
		let cancelled = false;
		const error = await failureOf(
			one({
				fetch: async () =>
					new Response(
						new ReadableStream(
							{
								pull: (controller) => {
									read++;
									controller.enqueue(new Uint8Array(1024));
								},
								cancel: () => {
									cancelled = true;
								},
							},
							{ highWaterMark: 0 },
						),
						{ status: 500, headers: { "content-encoding": "br" } },
					),
			}).publish("orders/o1", event),
		);
		expect(error.details.status).toBe(500);
		expect([read, cancelled]).toEqual([0, true]);
	});

	test("a fetch that ignores the signal is given up on, in its answer too (#335)", async () => {
		const never = await failureOf(
			one({ timeout: 30, fetch: () => new Promise(() => {}) }).publish(
				"orders/o1",
				event,
			),
		);
		expect(never.message).toContain("did not answer in 30 ms");
		const stalled = await failureOf(
			one({
				timeout: 30,
				fetch: async () =>
					new Response(
						new ReadableStream({ pull: () => new Promise(() => {}) }),
						{
							status: 500,
						},
					),
			}).publish("orders/o1", event),
		);
		expect(stalled.details.status).toBe(500);
	});

	test("one that takes too long is a failure, in its answer too (#335)", async () => {
		const error = await failureOf(to("/slow", { timeout: 50 }));
		expect(error.message).toContain("did not answer in 50 ms");
		const stalled = await failureOf(to("/stalls", { timeout: 50 }));
		expect(stalled.details.status).toBe(503);
	});
});

class Order extends entityOf(
	blueprintOf((ctx) => ({
		item: ctx.text,
		shopId: ctx.text,
		pin: ctx.optionalOf(ctx.password),
	})),
	{ name: "Order", onCreate: () => Placed },
) {}
const Placed: EventDefinition = eventOf("placed", Order);

/** A shop whose orders go to `publisher` through the outbox. */
function shopWith(
	publisherOf: (endpoints: object) => IEventPublisher,
	{ tenant = false, outbox = true } = {},
) {
	const Endpoint = tenant
		? class Endpoint extends webhookEndpointOf({ tenant: true }) {}
		: WebhookEndpoint;
	const Orders = repositoryOf({ entity: Order, actions: ["create"] });
	const Deliveries = deliveriesOf();
	const Endpoints = repositoryOf({
		entity: Endpoint as typeof WebhookEndpoint,
		actions: ["create", "findById", "findMany", "update", "delete"],
		deletion: "hard",
	});
	const lines: string[] = [];
	const tracer = memoryTracer();
	const write = (...line: unknown[]) => {
		lines.push(JSON.stringify(line));
	};
	const options = { publisher: "hooks", topic: "orders/{id}" };
	const app = applicationOf({
		name: "shop",
		entities: { Order, Delivery, WebhookEndpoint: Endpoint },
		repositories: { Orders, Deliveries, Endpoints },
		commands: {
			Shop: commandOf({
				name: "Shop",
				useCases: (ctx) => ({ place: ctx.create(Orders) }),
				transaction: true,
				events: outbox
					? outboxEvents(options)
					: publishEvents({ ...options, onPublishError: "throw" }),
			}),
		},
		provider: inMemoryProvider(),
		publishers: { hooks: publisherOf(Endpoints) },
		delivery: { repository: Deliveries },
		log: {
			level: "debug",
			providers: [{ write }],
		},
		trace: tracer,
	});
	const place = (shopId = "s1") =>
		app.commands.Shop.run("place", {
			item: "pen",
			shopId,
			pin: "Hunter2!hunter",
		});
	const rows = async (status: "pending" | "done" | "dead") =>
		app.repositories.Deliveries.findMany({
			where: { queue: "events", status },
			orderBy: [{ key: "dueAt" }],
		});
	/** Makes what waits due now, and drains. */
	const drain = async () => {
		for (const row of await rows("pending")) {
			row.change.dueAt(new Date(0).toISOString());
			await app.repositories.Deliveries.update(row);
		}
		return app.deliveries.drain();
	};
	return {
		app,
		place,
		tracer,
		rows,
		drain,
		lines,
		Endpoints: app.repositories.Endpoints,
	};
}

describe("webhookPublisher with the outbox (#335)", () => {
	const A = "https://a.example.com/in?token=t0ken";
	const B = "https://b.example.com/in";

	test("500, 500 and 200: the same webhook-id three times, delivered once (#335)", async () => {
		const { got, fetch } = recorder(
			(_, count) => new Response("busy", { status: count < 3 ? 500 : 200 }),
		);
		const { place, drain, rows } = shopWith(() =>
			one({ endpoints: { "orders/*": A }, fetch }),
		);
		await place();
		expect(await drain()).toMatchObject({ done: 1, failed: 1 });
		expect((await rows("pending"))[0]?.lastError).toContain("500: busy");
		expect(await drain()).toMatchObject({ done: 0, failed: 1 });
		expect(await drain()).toMatchObject({ done: 1, failed: 0 });
		expect(await drain()).toMatchObject({ done: 0, failed: 0 });
		expect(got).toHaveLength(3);
		expect(new Set(got.map(({ headers }) => headers["webhook-id"])).size).toBe(
			1,
		);
		// The body, its date included, is the same each time.
		expect(new Set(got.map(({ text }) => text)).size).toBe(1);
	});

	test("one row per endpoint, with a key of <id> and a hash of the URL: a failure of one does not send again to the other (#335)", async () => {
		const { got, fetch } = recorder(
			({ url }) => new Response(null, { status: url === A ? 500 : 204 }),
		);
		const { place, drain, rows } = shopWith(() =>
			one({ endpoints: { "orders/*": [A, B] }, fetch }),
		);
		await place();
		await drain();
		const [parent] = (await rows("done")).filter(({ key }) => !key);
		expect((await rows("pending")).map(({ key }) => key)).toEqual([
			`${parent?.id}:${new Bun.CryptoHasher("sha256").update(A).digest("hex")}`,
		]);
		for (const { key } of [
			...(await rows("pending")),
			...(await rows("done")),
		]) {
			expect(key ?? "").not.toContain("t0ken");
		}
		await drain();
		await drain();
		expect(got.filter(({ url }) => url === A)).toHaveLength(3);
		expect(got.filter(({ url }) => url === B)).toHaveLength(1);
	});

	test("no secret, sensitive value or URL reaches a body, the log or lastError (#335)", async () => {
		const { got, fetch } = recorder(() => new Response("no", { status: 500 }));
		const { place, drain, rows, lines, tracer } = shopWith(() =>
			one({ endpoints: { "orders/*": A }, fetch }),
		);
		await place();
		for (let each = 0; each < 10; each++) await drain();
		const [dead] = await rows("dead");
		expect(dead?.attempts).toBe(10);
		expect(lines.join()).toContain("delivery-dead");
		expect(got[0]?.body.data.pin).toBe("********");
		const all = [
			...got.map(({ text }) => text),
			...lines,
			JSON.stringify(tracer.spans),
			dead?.lastError ?? "",
		].join("\n");
		for (const secret of [
			"Hunter2!hunter",
			"argon2",
			SECRET.slice(6),
			"t0ken",
		]) {
			expect(all).not.toContain(secret);
		}
	});

	test("an answer cut in the middle of the token keeps none of it (#335)", async () => {
		const url = "https://a.example.com/hooks/t0ken-of-a-shop?key=v4lue";
		for (let maxBytes = 1; maxBytes < 60; maxBytes++) {
			const error = await failureOf(
				one({
					endpoints: { "orders/*": url },
					maxBytes,
					fetch: async () =>
						new Response("Cannot POST /hooks/t0ken-of-a-shop?key=v4lue", {
							status: 404,
						}),
				}).publish("orders/o1", event),
			);
			expect(answerOf(error) ?? "").not.toMatch(/t0|v4/);
		}
	});

	test("the key of a delivery is short, whatever the URL or the id (#335)", async () => {
		const { got, fetch } = recorder();
		const url = `https://a.example.com/${"a".repeat(2000)}`;
		const { place, drain, rows } = shopWith(() =>
			one({ endpoints: () => [url, { id: "i".repeat(2000), url: B }], fetch }),
		);
		await place();
		await drain();
		expect(got).toHaveLength(2);
		for (const { key } of await rows("done")) {
			expect((key ?? "").length).toBeLessThan(256);
		}
	});

	test("an answer that echoes the request leaves its URL, secret and signature out of lastError, and the log has none of it (#335)", async () => {
		const url =
			"https://a.example.com/hooks/t0ken%2Fpart?key=qu%2Fery-t0ken&plain=v4lue#f";
		const answers = [
			({ url }: Got) => `Cannot POST ${new URL(url).pathname}`,
			({ url }: Got) => `Cannot POST ${decodeURIComponent(url)}`,
			({ url }: Got) => JSON.stringify({ url }).replaceAll("/", "\\/"),
			({ url }: Got) => [...new URL(url).searchParams.values()].join(" "),
			({ headers }: Got) => JSON.stringify(headers),
			() => `your secret is ${SECRET} or ${SECRET.slice(6)}`,
			// Cut in the middle of the token.
			({ url }: Got) => `${"-".repeat(1010)} ${url}`,
			({ url }: Got) => `${"-".repeat(16_350)}${url}`,
		];
		const signatures: string[] = [];
		const { fetch } = recorder((got, count) => {
			signatures.push(got.headers["webhook-signature"] as string);
			const answer = answers[count - 1] as (got: Got) => string;
			return new Response(`refused: ${answer(got)}`, { status: 404 });
		});
		const { place, drain, rows, lines, tracer } = shopWith(() =>
			one({ endpoints: { "orders/*": url }, fetch }),
		);
		await place();
		for (const _ of answers) {
			await drain();
			const [row] = await rows("pending");
			const { lastError = "" } = row ?? {};
			expect(lastError).toContain("answered 404: refused: ");
			expect(new TextEncoder().encode(lastError).length).toBeLessThanOrEqual(
				1024,
			);
			for (const secret of [
				"t0ken",
				"t0k",
				"v4lue",
				SECRET.slice(6),
				(signatures.at(-1) ?? "").slice(3),
			]) {
				expect(lastError).not.toContain(secret);
			}
		}
		const logged = `${lines.join("\n")}${JSON.stringify(tracer.spans)}`;
		expect(logged).toContain("answered 404");
		expect(logged).not.toContain("refused: ");
		expect(logged).not.toContain("t0ken");
	});

	test("an address that is refused is dead at once (#335)", async () => {
		const { got, fetch } = recorder();
		const { place, drain, rows } = shopWith(() =>
			one({ endpoints: () => ["https://169.254.169.254/x"], fetch }),
		);
		await place();
		expect(await drain()).toMatchObject({ dead: 1 });
		expect((await rows("dead"))[0]?.lastError).toContain("not public");
		expect(got).toEqual([]);
	});

	test("without a secret, the event waits and no endpoint is sent to (#335)", async () => {
		const { got, fetch } = recorder();
		const { place, drain, rows } = shopWith(() =>
			one({ secret: { env: "WEBHOOKS_TEST_NONE" }, fetch }),
		);
		await place();
		expect(await drain()).toMatchObject({ done: 0, failed: 1 });
		expect((await rows("pending"))[0]?.lastError).toContain(
			"WebhookSecretMissing",
		);
		expect(got).toEqual([]);
	});

	test("publishEvents alone makes one attempt and follows onPublishError (#335)", async () => {
		const { got, fetch } = recorder(() => new Response(null, { status: 500 }));
		const { place } = shopWith(() => one({ fetch }), { outbox: false });
		expect((await failureOf(place())).name).toBe("CommandEventFailed");
		expect(got).toHaveLength(1);
	});
});

describe("WebhookEndpoint and webhookEndpointsOf (#335)", () => {
	const input = { url: "https://a.example.com/in", topics: ["orders/*"] };

	test("an endpoint has a secret of its own, masked, and a URL that is public (#335)", () => {
		const made = new WebhookEndpoint(input);
		expect(made.toJSON()).toMatchObject({ active: true, failures: 0 });
		expect(made.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
		expect(new WebhookEndpoint(input).secret).not.toBe(made.secret);
		expect(JSON.stringify(made)).not.toContain(made.secret);
		for (const url of [
			"http://a.example.com",
			"https://localhost",
			"https://[::ffff:10.0.0.1]",
			"https://2130706433",
			"https://user:pass@a.example.com/in",
			"https://user@a.example.com",
			"https:/user:pass@a.example.com",
		]) {
			const { issues } = WebhookEndpoint.safeParse({ ...input, url });
			expect([url, issues?.[0]?.path]).toEqual([url, ["url"]]);
		}
		class Local extends webhookEndpointOf({ allowPrivate: true }) {}
		expect(
			Local.safeParse({ ...input, url: "http://user:pass@localhost" }).issues,
		).toMatchObject([{ path: ["url"] }]);
		expect(new Local({ ...input, url: "http://localhost:1" }).active).toBe(
			true,
		);
	});

	test("an event goes to the active endpoints of its topic, signed with the secret of each (#335)", async () => {
		const { got, fetch } = recorder();
		const { Endpoints, place, drain } = shopWith((endpoints) =>
			webhookPublisher({ endpoints: webhookEndpointsOf(endpoints), fetch }),
		);
		const a = await Endpoints.create(input);
		await Endpoints.create({ ...input, topics: ["posts/*"] });
		await Endpoints.create({ ...input, active: false });
		await place();
		await drain();
		expect(got).toHaveLength(1);
		const { headers, init } = got[0] as Got;
		expect(
			await verifyWebhook(
				{ scheme: "standard-webhooks", secret: env },
				[a.secret],
				{ header: (name) => headers[name], body: init.body as Uint8Array },
			),
		).toBeUndefined();
	});

	test("after disableAfter dead deliveries in a row it is inactive (#335)", async () => {
		let status = 500;
		const { fetch } = recorder(() => new Response(null, { status }));
		const { Endpoints, place, drain } = shopWith((endpoints) =>
			webhookPublisher({
				endpoints: webhookEndpointsOf(endpoints, { disableAfter: 2 }),
				fetch,
			}),
		);
		const { id } = await Endpoints.create(input);
		const die = async () => {
			await place();
			for (let each = 0; each < 10; each++) await drain();
			return (await Endpoints.findById(id)) as WebhookEndpoint;
		};
		expect((await die()).toJSON()).toMatchObject({ failures: 1, active: true });
		status = 200;
		await place();
		await drain();
		expect((await Endpoints.findById(id))?.failures).toBe(0);
		status = 500;
		await die();
		const off = await die();
		expect(off.toJSON()).toMatchObject({ failures: 2, active: false });
		// Turned on again, it has all its chances back.
		off.change.active(true);
		await Endpoints.update(off);
		expect((await die()).toJSON()).toMatchObject({ failures: 1, active: true });
	});

	test("an event of one tenant never reaches an endpoint of another (#335)", async () => {
		const { got, fetch } = recorder(
			({ url }) =>
				new Response(null, { status: url.includes("s1") ? 500 : 200 }),
		);
		const { Endpoints, place, drain, rows } = shopWith(
			(endpoints) =>
				webhookPublisher({
					endpoints: webhookEndpointsOf(endpoints, { tenant: "shopId" }),
					fetch,
				}),
			{ tenant: true },
		);
		for (const tenant of ["s1", "s2"]) {
			await Endpoints.create({
				...input,
				url: `https://${tenant}.example.com/`,
				tenant,
			} as never);
		}
		await place("s1");
		await place("s2");
		await place("s3");
		await drain();
		await drain();
		const by = (shop: string) =>
			got.filter(({ body }) => body.data.shopId === shop).map(({ url }) => url);
		expect(new Set(by("s1"))).toEqual(new Set(["https://s1.example.com/"]));
		expect(by("s2")).toEqual(["https://s2.example.com/"]);
		expect(by("s3")).toEqual([]);

		// The endpoint of s1 changes hands before the next attempt, which is
		// made and sends nothing: not to its new owner, nor to anyone else.
		const before = got.length;
		const mine = (await Endpoints.findMany({})).find(({ url }) =>
			url.includes("s1"),
		) as WebhookEndpoint;
		await Endpoints.delete(mine);
		await Endpoints.create({
			...input,
			id: mine.id,
			url: "https://new-owner.example.com/",
			tenant: "s2",
		} as never);
		expect(await rows("pending")).toHaveLength(1);
		expect(await drain()).toMatchObject({ done: 0, failed: 0, dead: 1 });
		const [dead] = await rows("dead");
		expect(dead?.attempts).toBe(3);
		expect(dead?.lastError).toContain("no longer takes this event");
		expect(got).toHaveLength(before);
		// The new owner gets its own events there.
		await place("s2");
		await drain();
		expect(got.slice(before).map(({ url }) => url)).toContain(
			"https://new-owner.example.com/",
		);
	});

	for (const served of [true, false]) {
		test(`SEC-119: an endpoint turned off during an event leaves out no other one${served ? "" : ", where the provider serves no range"}`, async () => {
			const Endpoints = repositoryOf({
				entity: WebhookEndpoint,
				actions: ["create", "findById", "findMany", "update"],
			});
			const base = inMemoryProvider();
			let between: (() => Promise<unknown>) | undefined;
			const { Endpoints: stored } = applicationOf({
				name: "shop",
				entities: { WebhookEndpoint },
				repositories: { Endpoints },
				provider: {
					...base,
					...(served
						? {}
						: { capabilities: { ...base.capabilities, operators: [] } }),
					findMany: async (...args: Parameters<typeof base.findMany>) => {
						const rows = await base.findMany(...args);
						const run = between;
						between = undefined;
						await run?.();
						return rows;
					},
				} as typeof base,
			}).repositories;
			const made: InstanceType<typeof WebhookEndpoint>[] = [];
			for (let i = 0; i < 250; i++) {
				made.push(
					await stored.create({ ...input, url: `https://e${i}.example.com/` }),
				);
			}
			const first = made.toSorted((a, b) => (a.id < b.id ? -1 : 1))[0];
			between = async () => {
				first?.change.active(false);
				await stored.update(first as InstanceType<typeof WebhookEndpoint>);
			};
			const { got, fetch } = recorder();
			await webhookPublisher({
				endpoints: webhookEndpointsOf(stored),
				fetch,
			}).publish("orders/o1", event);

			// Each once; the one turned off may have been read before it was.
			const others = (urls: string[]) =>
				urls.filter((url) => url !== first?.url).toSorted();
			expect(others(got.map(({ url }) => url))).toEqual(
				others(made.map(({ url }) => url)),
			);
		});
	}

	test("an event that names no tenant is refused, and so are endpoints whose tenant nobody says (#335)", async () => {
		const repository = (tenant: boolean, scoped = false) =>
			repositoryOf({
				entity: (tenant
					? class Endpoint extends webhookEndpointOf({ tenant: true }) {}
					: WebhookEndpoint) as never,
				actions: ["findById", "findMany", "update"],
				provider: inMemoryProvider(),
				...(scoped ? { scope: { key: "tenant", context: "shopId" } } : {}),
			} as never) as object;
		const endpoints = webhookEndpointsOf(repository(true), { tenant: "nope" });
		await expect((async () => endpoints("orders/o1", event))()).rejects.toThrow(
			"does not say its tenant",
		);
		const refused = [
			() => webhookEndpointsOf(repository(true)),
			() => webhookEndpointsOf(repository(false), { tenant: "shopId" }),
			() => webhookEndpointsOf(repository(true, true), { tenant: "shopId" }),
			() => webhookEndpointsOf(repository(false), { disableAfter: 0 }),
			() => webhookEndpointsOf({}),
		];
		for (const make of refused) expect(make).toThrow(InvalidWebhookPublisher);
	});
});

test("it runs with the globals of the web alone, as on Workers (#335)", async () => {
	const built = await Bun.build({
		entrypoints: [`${import.meta.dir}/publisher.ts`],
		target: "browser",
		format: "esm",
	});
	const code = (await built.outputs[0]?.text()) ?? "";
	expect(code).not.toMatch(/from\s*"(node:|bun)|require\("node:/);
	const { got, fetch } = recorder();
	const names = [
		"AbortController",
		"TextDecoder",
		"TextEncoder",
		"URL",
		"WeakRef",
		"atob",
		"btoa",
		"clearTimeout",
		"crypto",
		"queueMicrotask",
		"setTimeout",
		"structuredClone",
	] as const;
	const globals: Record<string, unknown> = { fetch, console };
	for (const name of names) globals[name] = globalThis[name];
	const context = createContext(globals);
	const script = code.replace(/export\s*\{([^}]*)\};?/, (_, list: string) => {
		const [name = "", as = name] = (list.trim().split(",")[0] ?? "")
			.trim()
			.split(/\s+as\s+/);
		return `globalThis.${as} = ${name};`;
	});
	runInContext(`(() => {${script}})()`, context);
	expect(
		runInContext("typeof process + typeof Buffer + typeof Bun", context),
	).toBe("undefinedundefinedundefined");
	await (globals.webhookPublisher as typeof webhookPublisher)({
		endpoints: () => [{ id: "e1", url: HOOK, secret: SECRET }],
	}).publish("orders/o1", event);
	const { headers, init } = got[0] as Got;
	expect(
		await verifyWebhook(
			{ scheme: "standard-webhooks", secret: env },
			[SECRET],
			{
				header: (name) => headers[name],
				body: init.body as Uint8Array,
			},
		),
	).toBeUndefined();
});
