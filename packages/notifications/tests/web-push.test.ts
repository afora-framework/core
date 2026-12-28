import { describe, expect, it } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { NotificationFormulas } from "../src/index";
import { sealPush } from "../src/push-seal";
import { PUSH_TOTAL_MS, webPushChannel } from "../src/web-push";
import {
	device,
	devicesOf,
	ENDPOINT,
	keys,
	pushService,
	RFC,
} from "./web-push.fixtures";

const bytes = (value: string) =>
	new Uint8Array(Buffer.from(value, "base64url"));

const vapid = () => {
	const { publicKey, privateKey } = keys();
	return { publicKey, privateKey, subject: "mailto:push@example.com" };
};

/** Devices held in an array, by owner. */
const held = (...rows: ReturnType<typeof device>[]) => {
	const list = rows.map(({ subscription }) => subscription);
	const removed: string[] = [];
	return {
		removed,
		async of(owner: string) {
			return owner === "ana"
				? list.filter(({ endpoint }) => !removed.includes(endpoint))
				: [];
		},
		async remove(_owner: string, endpoint: string) {
			removed.push(endpoint);
		},
	};
};

const message = (content: object = { title: "Order", body: "42" }) =>
	({
		id: "delivery-1",
		notification: "orderShipped",
		receiver: "ana",
		address: "ana",
		content,
	}) as never;

const nameOf = (call: Promise<unknown>) =>
	call.then(
		() => "resolved",
		(error: Error) => error.name,
	);

describe("the encryption of a push message", () => {
	it("gives the body of the example of RFC 8291 (#372)", async () => {
		const point = bytes(RFC.asPublic);
		const jwk = {
			kty: "EC",
			crv: "P-256",
			x: Buffer.from(point.slice(1, 33)).toString("base64url"),
			y: Buffer.from(point.slice(33)).toString("base64url"),
		};
		const curve = { name: "ECDH", namedCurve: "P-256" };
		const body = await sealPush(
			bytes(RFC.plaintext),
			{ p256dh: RFC.uaPublic, auth: RFC.auth },
			{
				salt: bytes(RFC.salt),
				publicKey: await crypto.subtle.importKey("jwk", jwk, curve, true, []),
				privateKey: await crypto.subtle.importKey(
					"jwk",
					{ ...jwk, d: RFC.asPrivate },
					curve,
					false,
					["deriveBits"],
				),
			},
		);
		expect(Buffer.from(body).toString("base64url")).toBe(RFC.body);
	});
});

describe("the web push channel", () => {
	it("sends each device a message only it reads (#372)", async () => {
		const phone = device(ENDPOINT);
		const laptop = device(
			"https://updates.push.services.mozilla.com/wpush/v2/xyz",
		);
		const service = pushService();
		const channel = webPushChannel({
			vapid: vapid(),
			subscriptions: held(phone, laptop),
			fetch: service.fetch,
		});
		await channel.send(
			message({ title: "Order", body: "42", link: "/orders/42" }),
		);
		// Devices are reached side by side, so in no order.
		const to = (one: typeof phone) =>
			service.requests.find(({ url }) => url === one.subscription.endpoint);
		expect(service.requests).toHaveLength(2);
		const [first, second] = [to(phone), to(laptop)];
		expect(JSON.parse(phone.read(first?.body as Uint8Array))).toEqual({
			id: "delivery-1",
			notification: "orderShipped",
			title: "Order",
			body: "42",
			link: "/orders/42",
		});
		expect(JSON.parse(laptop.read(second?.body as Uint8Array)).title).toBe(
			"Order",
		);
		const headers = new Headers(first?.init.headers);
		expect(headers.get("content-encoding")).toBe("aes128gcm");
		expect(headers.get("ttl")).toBe("86400");
		expect(first?.init.method).toBe("POST");
	});

	it("signs for the origin of each endpoint, for less than a day (#372)", async () => {
		const settings = vapid();
		const service = pushService();
		const channel = webPushChannel({
			vapid: settings,
			subscriptions: held(device(ENDPOINT)),
			fetch: service.fetch,
		});
		await channel.send(message());
		const header = new Headers(service.requests[0]?.init.headers).get(
			"authorization",
		) as string;
		const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(header) ?? [];
		expect(key).toBe(settings.publicKey);
		const [head, claims, signature] = (token as string).split(".") as [
			string,
			string,
			string,
		];
		expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({
			typ: "JWT",
			alg: "ES256",
		});
		const said = JSON.parse(Buffer.from(claims, "base64url").toString());
		expect(said).toMatchObject({
			aud: "https://fcm.googleapis.com",
			sub: "mailto:push@example.com",
		});
		const left = said.exp - Date.now() / 1000;
		expect(left).toBeGreaterThan(0);
		expect(left).toBeLessThanOrEqual(24 * 60 * 60);
		const verifying = await crypto.subtle.importKey(
			"raw",
			bytes(settings.publicKey),
			{ name: "ECDSA", namedCurve: "P-256" },
			false,
			["verify"],
		);
		expect(
			await crypto.subtle.verify(
				{ name: "ECDSA", hash: "SHA-256" },
				verifying,
				bytes(signature),
				new TextEncoder().encode(`${head}.${claims}`),
			),
		).toBe(true);
	});

	it("refuses a payload of more than 3993 bytes (#372)", async () => {
		const service = pushService();
		const phone = device(ENDPOINT);
		const channel = webPushChannel({
			vapid: vapid(),
			subscriptions: held(phone),
			fetch: service.fetch,
		});
		const sized = (total: number) => {
			const empty = JSON.stringify({
				id: "delivery-1",
				notification: "orderShipped",
				title: "t",
				body: "",
			}).length;
			return message({ title: "t", body: "x".repeat(total - empty) });
		};
		await channel.send(sized(3993));
		expect(service.requests[0]?.body.byteLength).toBe(4096);
		expect(await nameOf(channel.send(sized(3994)))).toBe("DeliveryRejected");
		expect(service.requests).toHaveLength(1);
	});

	it("reaches five devices at a time (#372)", async () => {
		const devices = Array.from({ length: 12 }, (_, n) =>
			device(`${ENDPOINT}-${n}`),
		);
		let flying = 0;
		let most = 0;
		let asked = 0;
		const channel = webPushChannel({
			vapid: vapid(),
			subscriptions: held(...devices),
			fetch: async () => {
				asked += 1;
				flying += 1;
				most = Math.max(most, flying);
				await Bun.sleep(10);
				flying -= 1;
				return new Response(null, { status: 201 });
			},
		});
		await channel.send(message());
		expect([asked, most]).toEqual([12, 5]);
	});

	it("gives the whole attempt less than the lease of a delivery (#372)", async () => {
		expect(PUSH_TOTAL_MS).toBe(30_000);
		// The lease of a delivery is 5 minutes unless its target says otherwise.
		expect(PUSH_TOTAL_MS).toBeLessThan(5 * 60_000);
		const devices = Array.from({ length: 20 }, (_, n) =>
			device(`${ENDPOINT}-${n}`),
		);
		let asked = 0;
		const channel = webPushChannel({
			vapid: vapid(),
			subscriptions: held(...devices),
			totalTimeoutMs: 60,
			fetch: (_url, init) => {
				asked += 1;
				return new Promise((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () =>
						reject(new Error("aborted")),
					);
				});
			},
		});
		const started = Date.now();
		expect(await nameOf(channel.send(message()))).toBe("PushDeliveryFailed");
		expect(Date.now() - started).toBeLessThan(1000);
		// Those not reached in time are left for another attempt.
		expect(asked).toBe(5);
	});

	it("removes a subscription that is gone, and gives up when all are (#372)", async () => {
		for (const status of [404, 410]) {
			const gone = device(ENDPOINT);
			const service = pushService();
			service.statuses.set(ENDPOINT, status);
			const subscriptions = held(gone);
			const channel = webPushChannel({
				vapid: vapid(),
				subscriptions,
				fetch: service.fetch,
			});
			expect(await nameOf(channel.send(message()))).toBe("DeliveryRejected");
			expect(subscriptions.removed).toEqual([ENDPOINT]);
		}
	});

	it("is done when one device takes it and another is gone (#372)", async () => {
		const other = device(`${ENDPOINT}-other`);
		const service = pushService();
		service.statuses.set(ENDPOINT, 410);
		const subscriptions = held(device(ENDPOINT), other);
		const channel = webPushChannel({
			vapid: vapid(),
			subscriptions,
			fetch: service.fetch,
		});
		await channel.send(message());
		expect(subscriptions.removed).toEqual([ENDPOINT]);
	});

	it("tries again what may pass, and keeps the subscription (#372)", async () => {
		for (const status of [401, 403, 429, 500, 503]) {
			const service = pushService();
			service.statuses.set(ENDPOINT, status);
			const subscriptions = held(device(ENDPOINT));
			const channel = webPushChannel({
				vapid: vapid(),
				subscriptions,
				fetch: service.fetch,
			});
			expect([status, await nameOf(channel.send(message()))]).toEqual([
				status,
				"PushDeliveryFailed",
			]);
			expect(subscriptions.removed).toEqual([]);
		}
	});

	it("has nothing to do for who has no device (#372)", async () => {
		const service = pushService();
		const channel = webPushChannel({
			vapid: vapid(),
			subscriptions: held(),
			fetch: service.fetch,
		});
		await channel.send(message());
		expect(service.requests).toHaveLength(0);
	});

	it("refuses keys and a subject that cannot sign (#372)", () => {
		const settings = vapid();
		for (const wrong of [
			{ ...settings, subject: "push@example.com" },
			{ ...settings, publicKey: "abc" },
			{ ...settings, privateKey: "abc" },
		]) {
			expect(() =>
				webPushChannel({ vapid: wrong, subscriptions: held() }),
			).toThrow();
		}
	});
});

describe("the subscriptions of push", () => {
	const phone = device(ENDPOINT).subscription;

	it("keeps each device once, for its owner (#372)", async () => {
		const app = devicesOf();
		await app.run("pushSubscribe", phone);
		await app.run("pushSubscribe", phone);
		expect(await app.stored.of("ana", 20)).toEqual([phone]);
		expect(await app.stored.of("bia", 20)).toEqual([]);
	});

	it("takes two subscriptions of one new device at once (#372)", async () => {
		const app = devicesOf();
		expect(
			await Promise.all([
				app.run("pushSubscribe", phone),
				app.run("pushSubscribe", phone),
			]),
		).toEqual([{ ok: true }, { ok: true }]);
		expect(await app.stored.of("ana", 20)).toHaveLength(1);
	});

	it("answers with no key and no endpoint (#372)", async () => {
		const app = devicesOf();
		const answer = await app.run("pushSubscribe", phone);
		const page = await app.run("list", {});
		for (const secret of Object.values(phone)) {
			expect(JSON.stringify([answer, page])).not.toContain(secret);
		}
	});

	it("moves a device to who signs in on it, and only with its keys (#372)", async () => {
		const app = devicesOf();
		await app.run("pushSubscribe", phone);
		const stolen = { ...phone, p256dh: keys().publicKey };
		const refused = await app.run("pushSubscribe", stolen, "eva").then(
			() => undefined,
			(error: Error) => error,
		);
		expect(statusOf(refused)).toBe(409);
		expect(await app.stored.of("ana", 20)).toEqual([phone]);
		await app.run("pushSubscribe", phone, "bia");
		expect(await app.stored.of("ana", 20)).toEqual([]);
		expect(await app.stored.of("bia", 20)).toEqual([phone]);
	});

	it("answers the newest twenty, whatever is stored (#372)", async () => {
		const app = devicesOf();
		const at = (n: number) => `2026-01-01T00:00:${String(n).padStart(2, "0")}Z`;
		// Stored oldest last, so that no order of arrival gives the answer.
		for (let n = 23; n >= 0; n--) {
			await app.keep({ ...phone, endpoint: `${ENDPOINT}-${n}` }, at(n));
		}
		const reached = await app.stored.of("ana", 20);
		expect(reached.map(({ endpoint }) => endpoint)).toEqual(
			Array.from({ length: 20 }, (_, i) => `${ENDPOINT}-${23 - i}`),
		);
		await app.run("pushSubscribe", { ...phone, endpoint: `${ENDPOINT}-new` });
		expect(await app.stored.of("ana", 100)).toHaveLength(20);
	});

	it("is of a person, not of a tenant: a scoped repository is refused (#372)", () => {
		class Scoped extends entityOf(
			blueprintOf((ctx) => ({ teamId: ctx.string })),
			{
				name: "Scoped",
				formulas: [NotificationFormulas.context.pushSubscriptions({})],
			},
		) {}
		const Devices = repositoryOf({
			entity: Scoped,
			actions: ["findByEndpoint", "findMany", "create", "delete"],
			scope: { key: "teamId", context: "teamId" },
		});
		expect(() =>
			commandOf({
				name: "Phone",
				useCases: resourceOf(Devices, { path: "/devices", actions: [] }),
			}),
		).toThrow(/no scope/);
	});

	it("is left by its owner only (#372)", async () => {
		const app = devicesOf();
		await app.run("pushSubscribe", phone);
		await app.run("pushUnsubscribe", { endpoint: phone.endpoint }, "bia");
		expect(await app.stored.of("ana", 20)).toHaveLength(1);
		await app.stored.remove("bia", phone.endpoint);
		expect(await app.stored.of("ana", 20)).toHaveLength(1);
		await app.run("pushUnsubscribe", { endpoint: phone.endpoint });
		expect(await app.stored.of("ana", 20)).toEqual([]);
	});

	it("keeps the newest twenty devices of an owner (#372)", async () => {
		const app = devicesOf();
		for (let n = 0; n < 22; n++) {
			await app.run("pushSubscribe", {
				...phone,
				endpoint: `${ENDPOINT}-${n}`,
			});
			await Bun.sleep(2);
		}
		const kept = await app.stored.of("ana", 100);
		expect(kept).toHaveLength(20);
		expect(kept.map(({ endpoint }) => endpoint)).not.toContain(`${ENDPOINT}-0`);
	});
});
