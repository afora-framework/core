import { describe, expect, it } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { PUSH_TIMEOUT_MS, webPushChannel } from "../src/web-push";
import { shopOf } from "./send.fixtures";
import {
	device,
	devicesOf,
	ENDPOINT,
	keys,
	pushService,
} from "./web-push.fixtures";

const vapid = () => {
	const { publicKey, privateKey } = keys();
	return { publicKey, privateKey, subject: "mailto:push@example.com" };
};

/** Sends one message to a device at `endpoint`, however it came to be stored. */
async function reach(endpoint: string, hosts?: string[]) {
	const service = pushService();
	const removed: string[] = [];
	const channel = webPushChannel({
		vapid: vapid(),
		subscriptions: {
			of: async () => [device(endpoint).subscription],
			remove: async (_owner, gone) => void removed.push(gone),
		},
		fetch: service.fetch,
		...(hosts ? { hosts } : {}),
	});
	const outcome = await channel
		.send({
			id: "1",
			notification: "n",
			receiver: "ana",
			address: "ana",
			content: { title: "t", body: "b" },
		})
		.then(
			() => "sent",
			(error: Error) => error.name,
		);
	return { outcome, urls: service.requests.map(({ url }) => url) };
}

const REFUSED: Readonly<Record<string, readonly string[]>> = {
	"another scheme": [
		"http://fcm.googleapis.com/x",
		"ftp://fcm.googleapis.com/x",
		"file:///etc/passwd",
	],
	userinfo: [
		"https://ana@fcm.googleapis.com/x",
		"https://ana:pw@fcm.googleapis.com/x",
		"https://fcm.googleapis.com@evil.example/x",
	],
	"a port": [
		"https://fcm.googleapis.com:8443/x",
		"https://fcm.googleapis.com:80/x",
	],
	"a host out of the list": [
		"https://evil.example/x",
		"https://127.0.0.1/x",
		"https://2130706433/x",
		"https://[::1]/x",
		"https://169.254.169.254/latest/meta-data",
		"https://localhost/x",
		"https://EVIL.example/x",
		"https://fcm.googleapis.com.evil.example/x",
		"https://evilfcm.googleapis.com/x",
		"https://push.apple.com/x",
		"https://evilpush.apple.com/x",
		"https://push.services.mozilla.com/x",
		"https://evil.example/https://fcm.googleapis.com/",
		"https://evil.example\\@fcm.googleapis.com/x",
	],
	"a name with a trailing dot": [
		"https://fcm.googleapis.com./x",
		"https://a.notify.windows.com./x",
		"https://web.push.apple.com./x",
	],
	"no URL": ["", "fcm.googleapis.com/x", "//fcm.googleapis.com/x"],
};

const ALLOWED = [
	"https://fcm.googleapis.com/fcm/send/a",
	"https://updates.push.services.mozilla.com/wpush/v2/a",
	"https://wns2-par02p.notify.windows.com/w/?token=a",
	"https://web.push.apple.com/a",
	"https://api.sandbox.push.apple.com/a",
	"https://FCM.GoogleAPIs.COM/fcm/send/a",
	"https://fcm.googleapis.com:443/fcm/send/a",
];

describe("where a push message may go", () => {
	for (const [what, endpoints] of Object.entries(REFUSED)) {
		it(`is never ${what} (#372)`, async () => {
			for (const endpoint of endpoints) {
				expect([endpoint, await reach(endpoint)]).toEqual([
					endpoint,
					{ outcome: "DeliveryRejected", urls: [] },
				]);
			}
		});
	}

	it("is a host of a push service, whatever its case (#372)", async () => {
		for (const endpoint of ALLOWED) {
			const { outcome, urls } = await reach(endpoint);
			expect([endpoint, outcome, urls]).toEqual([
				endpoint,
				"sent",
				[new URL(endpoint).href],
			]);
		}
	});

	it("may be a host the application adds, and no wider pattern (#372)", async () => {
		const hosts = ["Push.Example.com", "*.push.example.org"];
		expect((await reach("https://push.example.com/x", hosts)).outcome).toBe(
			"sent",
		);
		expect((await reach("https://a.push.example.org/x", hosts)).outcome).toBe(
			"sent",
		);
		expect((await reach("https://push.example.org/x", hosts)).outcome).toBe(
			"DeliveryRejected",
		);
		for (const wide of ["*", "*.com", "a.*.com", "https://a.example.com"]) {
			await expect(reach("https://a.example.com/x", [wide])).rejects.toThrow(
				/host/,
			);
		}
	});

	it("follows no redirect (#372)", async () => {
		const seen: string[] = [];
		// A server that would send the request elsewhere.
		const elsewhere = Bun.serve({
			port: 0,
			fetch: (request) => {
				const { pathname } = new URL(request.url);
				seen.push(pathname);
				return pathname === "/push"
					? Response.redirect("/inside", 307)
					: new Response("reached");
			},
		});
		try {
			const channel = webPushChannel({
				vapid: vapid(),
				subscriptions: {
					of: async () => [device(ENDPOINT).subscription],
					remove: async () => {},
				},
				// The allow list stands: only where the request lands is changed.
				fetch: (_url, init) =>
					fetch(new URL("/push", elsewhere.url), init as RequestInit),
			});
			const outcome = await channel
				.send({
					id: "1",
					notification: "n",
					receiver: "ana",
					address: "ana",
					content: { title: "t", body: "b" },
				})
				.then(
					() => "sent",
					(error: Error) => error.name,
				);
			expect(outcome).toBe("DeliveryRejected");
			expect(seen).toEqual(["/push"]);
		} finally {
			elsewhere.stop(true);
		}
	});

	it("is waited for ten seconds, and no more than asked (#372)", async () => {
		expect(PUSH_TIMEOUT_MS).toBe(10_000);
		const channel = webPushChannel({
			vapid: vapid(),
			subscriptions: {
				of: async () => [device(ENDPOINT).subscription],
				remove: async () => {},
			},
			timeoutMs: 30,
			fetch: (_url, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () =>
						reject(new Error("aborted")),
					);
				}),
		});
		const started = Date.now();
		await expect(
			channel.send({
				id: "1",
				notification: "n",
				receiver: "ana",
				address: "ana",
				content: { title: "t", body: "b" },
			}),
		).rejects.toThrow(/push service/);
		expect(Date.now() - started).toBeLessThan(2000);
	});

	it("answers without its body being read (#372)", async () => {
		let pulled = 0;
		let cancelled = false;
		const body = new ReadableStream(
			{
				pull() {
					pulled += 1;
				},
				cancel() {
					cancelled = true;
				},
			},
			{ highWaterMark: 0 },
		);
		const channel = webPushChannel({
			vapid: vapid(),
			subscriptions: {
				of: async () => [device(ENDPOINT).subscription],
				remove: async () => {},
			},
			fetch: async () => new Response(body, { status: 201 }),
		});
		await channel.send({
			id: "1",
			notification: "n",
			receiver: "ana",
			address: "ana",
			content: { title: "t", body: "b" },
		});
		expect([pulled, cancelled]).toEqual([0, true]);
	});
});

describe("the endpoint and the keys of a device", () => {
	const phone = device(`${ENDPOINT}-s3cr3tendpoint`).subscription;
	const secrets = ["s3cr3tendpoint", phone.p256dh, phone.auth];

	it("are in no error of a refused subscription (#372)", async () => {
		const lines: unknown[] = [];
		const app = devicesOf({ write: (entry) => void lines.push(entry) });
		const subscribe = (input: unknown) => app.run("pushSubscribe", input);
		const told: string[] = [];
		for (const wrong of [
			{ ...phone, endpoint: "https://evil.example/s3cr3tendpoint" },
			{ ...phone, p256dh: `${phone.p256dh}x` },
			{ ...phone, auth: `${phone.auth}x` },
		]) {
			const error = (await subscribe(wrong).then(
				() => undefined,
				(thrown: unknown) => thrown,
			)) as Error & { details?: unknown; cause?: unknown };
			expect(statusOf(error)).toBe(400);
			told.push(
				JSON.stringify([error.message, error.details, String(error.cause)]),
			);
		}
		await subscribe(phone);
		const all = told.join() + JSON.stringify(lines);
		for (const secret of secrets) expect(all).not.toContain(secret);
	});

	it("are in no delivery row, log, span or error of a failed send (#372)", async () => {
		const lines: unknown[] = [];
		const push = webPushChannel({
			vapid: vapid(),
			subscriptions: {
				of: async () => [phone],
				remove: async () => {},
			},
			// What a fetch of a runtime throws names the URL.
			fetch: async (url) => {
				throw Object.assign(new TypeError(`fetch failed: ${url}`), {
					path: String(url),
				});
			},
		});
		const shop = shopOf({
			logger: { write: (entry: unknown) => void lines.push(entry) },
			push,
		});
		await shop.ship(["ana"]);
		await shop.drain();
		const rows = await shop.rows();
		expect(
			rows.some((row) => row.lastError?.includes("PushDeliveryFailed")),
		).toBe(true);
		const all = JSON.stringify([rows, lines, shop.spans.requests]);
		for (const secret of secrets) expect(all).not.toContain(secret);
	});
});
