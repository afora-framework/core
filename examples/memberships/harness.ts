import { inMemoryProvider, type Principal } from "@afora/core";
import { type IRepositoryProvider, jwtOf } from "@afora/core/adapters";
import {
	manualClock,
	sequentialIds,
	testApplicationOf,
} from "@afora/core/testing";
import { type MemoryMail, memoryMail } from "@afora/mail/testing";
import type {
	PaymentEvent,
	PaymentWebhookRequest,
	Subscription,
} from "@afora/payments";
import { type MemoryGateway, memoryGateway } from "@afora/payments/testing";
import { App } from "./src/domain";
import { sessionOf } from "./src/live.ts";
import { addWriter } from "./src/seed.ts";

export const SECRET = "a-test-secret-of-at-least-32-characters";
const WEBHOOK_SECRET = `whsec_${btoa("a-webhook-secret-of-the-test-only")}`;
process.env.JWT_SECRET = SECRET;
process.env.PAYMENTS_WEBHOOK_SECRET = WEBHOOK_SECRET;
const jwt = jwtOf({ secret: SECRET });

/**
 * argon2id as in production, at a small cost: the tests sign many accounts up
 * and in, and what they look at is that no password or hash goes out, not how
 * long a hash takes.
 */
const hasher = {
	hash: (plain: string) =>
		Bun.password.hash(plain, {
			algorithm: "argon2id",
			memoryCost: 1024,
			timeCost: 1,
		}),
	verify: (plain: string, hash: string) => Bun.password.verify(plain, hash),
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON body, read by the tests
export type Json = any;

export interface Answer {
	readonly status: number;
	readonly body: Json;
	readonly text: string;
	/** The content type of the response. */
	readonly type: string;
}

type Replace = Parameters<typeof App.with>[0];

/**
 * An application of its own for one test: an empty store, a gateway and a
 * clock of its own, and `fetch` for the API. The clock starts now, as the
 * memory gateway dates its periods by the clock of the process.
 */
export async function worldOf({
	replace,
	around = (gateway) => gateway,
	mails = memoryMail(),
	atomic = true,
	store = inMemoryProvider(),
}: {
	replace?: Replace;
	/** Wraps the gateway the application calls: one that waits or fails. */
	around?: (gateway: MemoryGateway) => MemoryGateway;
	/** The mail service of the application. */
	mails?: MemoryMail;
	/** `false`: what a commit that fails had written stays, as with no transaction. */
	atomic?: boolean;
	/** The store of the application, such as `databaseOf(":memory:")`. */
	store?: IRepositoryProvider;
} = {}) {
	const gateway: MemoryGateway = memoryGateway({
		webhookSecret: WEBHOOK_SECRET,
	});
	// What the gateway says of a subscription in place of what it holds.
	const changed = new Map<string, Partial<Subscription>>();
	const given = around({
		...gateway,
		findSubscription: async (id) => ({
			...(await gateway.findSubscription(id)),
			...changed.get(id),
		}),
	});
	let down = false;
	let hidden: string | undefined;
	// The gateway of the test, which can stop answering.
	const called: MemoryGateway = {
		...given,
		findSubscription: async (id) => {
			if (down) throw new Error("The gateway is down.");
			// As a gateway that does not show what it just made yet.
			return given.findSubscription(id === hidden ? `${id}-not-yet` : id);
		},
	};
	const clock = manualClock(Date.now());
	let failing = false;
	// The store, with a commit that fails when the test asks.
	const transaction = store.transaction?.bind(store);
	if (transaction === undefined) throw new Error("No transactions in it.");
	const provider: IRepositoryProvider = {
		...store,
		transaction: (run, ...options) => {
			const failed = async (inside: Parameters<typeof run>[0]) => {
				const result = await run(inside);
				if (failing) {
					failing = false;
					throw new Error("The commit failed.");
				}
				return result;
			};
			return failing && !atomic
				? failed(store)
				: transaction(failed, ...options);
		},
	};
	const app = await testApplicationOf(
		App.with({
			...replace,
			services: {
				payments: () => called,
				mail: () => mails,
				...replace?.services,
			},
		}),
		{ provider, runtime: { clock, hasher, idGenerator: sequentialIds() } },
	);
	// Creates the tables of a database that needs them.
	await app.migrate({ mode: "apply" });
	// The same store with nothing replaced, to see what is in it.
	const { repositories: stored } = await testApplicationOf(App, {
		provider,
		runtime: { clock, hasher, idGenerator: sequentialIds() },
	});
	const api = app.outputs.Api.build();
	// A schedule new to the store runs at once. It runs here, so that a later
	// drain counts what the test queued and what the time it moved brought.
	await app.deliveries.drain();

	/** Calls `path` under `/api`, with the token when there is one. */
	async function fetch(
		method: string,
		path: string,
		{
			body,
			token,
			raw = body === undefined ? undefined : JSON.stringify(body),
		}: { body?: unknown; token?: string; raw?: string } = {},
	): Promise<Answer> {
		const response = await api.request(`/api${path}`, {
			method,
			headers: {
				...(token !== undefined && { authorization: `Bearer ${token}` }),
				...(raw !== undefined && { "content-type": "application/json" }),
			},
			...(raw !== undefined && { body: raw }),
		});
		const text = await response.text();
		const type = response.headers.get("content-type") ?? "";
		return {
			status: response.status,
			body: type.includes("json") ? JSON.parse(text) : undefined,
			text,
			type,
		};
	}

	/** Sends a webhook as the gateway signed it, to the route of `Billing.receive`. */
	async function webhook({ header, body }: PaymentWebhookRequest) {
		const signed = ["webhook-id", "webhook-timestamp", "webhook-signature"];
		const response = await api.request("/api/billing/webhook", {
			method: "post",
			headers: {
				"content-type": "application/json",
				...Object.fromEntries(signed.map((name) => [name, header(name) ?? ""])),
			},
			body: new Uint8Array(body),
		});
		const text = await response.text();
		return {
			status: response.status,
			text,
			body: JSON.parse(text) as Json,
			type: response.headers.get("content-type") ?? "",
		};
	}

	/** Signs `events` as the gateway does and sends them. */
	async function deliver(...events: PaymentEvent[]) {
		return webhook(await gateway.webhookOf(events));
	}

	/** A reader opens the checkout of a plan and pays it at the gateway. */
	async function checkout(planId: string, token: string) {
		const opened = await fetch("POST", "/memberships/subscribe", {
			token,
			body: { planId },
		});
		return gateway.completeCheckout(opened.body.redirectUrl.split("/").at(-1));
	}

	let plan: Promise<string> | undefined;

	/** The one plan of the world, added by a writer the first time it is asked. */
	function planId() {
		plan ??= writer().then(async ({ token }) => {
			const added = await fetch("POST", "/plans", {
				token,
				body: { name: "Monthly", price: 1900, gatewayPlanId: "plan_monthly" },
			});
			return added.body.plan.id as string;
		});
		return plan;
	}

	/** A new reader who paid a plan at the gateway, and the event that says it. */
	async function subscriber(name = "ana") {
		const chosen = await planId();
		const who = await reader(name);
		const subscription = await checkout(chosen, who.token);
		const event = gateway.raise("subscription.started", subscription.id);
		return { reader: who, planId: chosen, subscription, event };
	}

	/** Runs what is queued, and what that queues, until nothing is left to run now. */
	async function drain() {
		const total = { done: 0, failed: 0, dead: 0 };
		for (;;) {
			const report = await app.deliveries.drain();
			total.done += report.done;
			total.failed += report.failed;
			total.dead += report.dead;
			if (report.done + report.failed + report.dead === 0) return total;
		}
	}

	/** A reader whose first payment was delivered and applied. */
	async function member(name?: string) {
		const paid = await subscriber(name);
		await deliver(paid.event);
		await drain();
		return paid;
	}

	/** The stored membership of a reader. */
	async function membershipOf(id: string) {
		const found = await app.repositories.Memberships.findById(id);
		if (found === undefined) throw new Error(`No membership ${id}.`);
		return found;
	}

	/**
	 * A socket of `principal`, or of no one: `send` answers the reply to a
	 * message, and `frames` holds all it was sent.
	 */
	function connect(principal: Principal | null) {
		const frames: Json[] = [];
		const session = sessionOf(
			app.outputs.Live.build(),
			{ send: (text) => void frames.push(JSON.parse(text)) },
			principal,
		);
		return {
			frames,
			async send(message: object): Promise<Json> {
				await session.message(JSON.stringify({ id: 1, ...message }));
				return frames.at(-1);
			},
		};
	}

	/** What a socket of a reader, following their membership, is pushed from now on. */
	async function follow(id: string) {
		const socket = connect({ subject: id, scopes: [] });
		await socket.send({ subscribe: `memberships/${id}` });
		socket.frames.length = 0;
		return socket.frames;
	}

	/** Signs a reader up and in. */
	async function reader(name: string) {
		const account = {
			name,
			email: `${name}@example.com`,
			password: `${name}-S3cret-pass!`,
		};
		const registered = await fetch("POST", "/register", { body: account });
		const signed = await fetch("POST", "/login", {
			body: { email: account.email, password: account.password },
		});
		return {
			...account,
			id: registered.body.user.id as string,
			token: signed.body.token as string,
		};
	}

	/** A token of a writer the seed added. */
	async function writer(name = "writer") {
		const user = await addWriter(app, {
			name,
			email: `${name}@example.com`,
			password: `${name}-S3cret-pass!`,
		});
		return {
			id: user.id,
			token: await jwt.sign({ subject: user.id, scopes: ["writer"] }),
		};
	}

	return {
		app,
		stored,
		fetch,
		reader,
		writer,
		gateway,
		/** While `true`, the gateway answers no question about a subscription. */
		outage: (is: boolean) => {
			down = is;
		},
		/** From now on the gateway answers `fields` for this subscription. */
		says: (id: string, fields: Partial<Subscription>) => {
			changed.set(id, fields);
		},
		/** What the gateway answers the application. */
		ask: (id: string) => called.findSubscription(id),
		/** The gateway does not know this subscription, until told otherwise. */
		hide: (id: string | undefined) => {
			hidden = id;
		},
		mails,
		webhook,
		deliver,
		checkout,
		subscriber,
		member,
		membershipOf,
		connect,
		follow,
		/** The next transaction of the store rolls back instead of committing. */
		failNextCommit: () => {
			failing = true;
		},
		drain,
		now: () => clock.now(),
		advance: (ms: number) => clock.advance(ms),
	};
}
