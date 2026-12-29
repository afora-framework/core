/** The requests and sockets of the run, and the three phases that are served. */
import { jwtOf } from "@afora/core/adapters";
import type { PaymentEvent } from "@afora/payments";
import { memoryGateway } from "@afora/payments/testing";
import { type Child, type Mail, type Secrets, within } from "./child.ts";

// biome-ignore lint/suspicious/noExplicitAny: a JSON body, read by the run
type Json = any;

export interface Reader {
	readonly id: string;
	readonly token: string;
	/** How many `activated` frames the socket of the reader got. */
	activated: number;
	socket?: WebSocket;
}

/** What the phases saw, added to as they go. */
export function record() {
	return {
		latencies: {} as Record<string, number[]>,
		/** Responses of another status than the right one. */
		unexpected: [] as string[],
		/** Claims about an answer that did not hold. */
		broken: new Set<string>(),
		/** Editions a writer was told are kept, and those scheduled. */
		drafts: 0,
		editions: [] as string[],
		events: [] as PaymentEvent[],
		payToFrame: [] as number[],
		mails: [] as Mail[],
		waiting: [] as number[],
		heap: [] as number[],
		rss: [] as number[],
		connections: { peak: 0, idle: 0, held: 0 },
	};
}
export type Seen = ReturnType<typeof record>;

export async function clientOf(
	child: Pick<Child, "url">,
	secrets: Secrets,
	seen: Seen,
	/** How long a socket has to follow its membership, in ms. */
	limit = 30_000,
) {
	const jwt = jwtOf({ secret: secrets.JWT_SECRET });
	const signer = memoryGateway({
		webhookSecret: secrets.PAYMENTS_WEBHOOK_SECRET,
	});
	const token = (subject: string, scopes: string[]) =>
		jwt.sign({ subject, scopes }, { expiresIn: 86_400 });

	/** A request that does not answer, or not in 30 s, is a wrong answer. */
	async function ask(operation: string, url: URL, init: RequestInit) {
		try {
			const response = await fetch(url, {
				...init,
				signal: AbortSignal.timeout(30_000),
			});
			return { response, text: await response.text() };
		} catch (error) {
			seen.unexpected.push(`${operation} ${(error as Error).name}`);
			return undefined;
		}
	}

	async function call(
		operation: string,
		method: string,
		path: string,
		right: number,
		{
			token: bearer,
			body,
			fresh,
		}: {
			token?: string;
			body?: unknown;
			/** On a connection of its own, as one that was idle may be closing. */
			fresh?: boolean;
		} = {},
	): Promise<Json> {
		const from = performance.now();
		const answered = await ask(operation, new URL(`/api${path}`, child.url), {
			method,
			headers: {
				...(bearer && { authorization: `Bearer ${bearer}` }),
				...(body !== undefined && { "content-type": "application/json" }),
			},
			...(body !== undefined && { body: JSON.stringify(body) }),
			...(fresh && { keepalive: false }),
		});
		if (!answered) return undefined;
		const { response, text } = answered;
		seen.latencies[operation] ??= [];
		seen.latencies[operation].push(performance.now() - from);
		if (response.status !== right) {
			seen.unexpected.push(`${operation} ${response.status}`);
			return undefined;
		}
		// No answer holds a password hash or the id of a subscription.
		if (text.includes("$argon2") || text.includes("sub_memory")) {
			seen.broken.add(`sensitive: ${operation} answered a secret`);
		}
		return JSON.parse(text);
	}

	/** A webhook signed now, as the gateway signs it. */
	async function webhook(
		operation: string,
		event: PaymentEvent,
		right: number,
		tamper = false,
	): Promise<Json> {
		const { header, body } = await signer.webhookOf([event]);
		const from = performance.now();
		const answered = await ask(
			operation,
			new URL("/api/billing/webhook", child.url),
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					"webhook-id": header("webhook-id") ?? "",
					"webhook-timestamp": header("webhook-timestamp") ?? "",
					"webhook-signature": header("webhook-signature") ?? "",
				},
				body: tamper
					? `${new TextDecoder().decode(body)} `
					: new Uint8Array(body),
			},
		);
		if (!answered) return undefined;
		const { response, text } = answered;
		seen.latencies[operation] ??= [];
		seen.latencies[operation].push(performance.now() - from);
		if (response.status !== right) {
			seen.unexpected.push(`${operation} ${response.status}`);
		}
		if (
			right >= 400 &&
			!response.headers.get("content-type")?.includes("problem+json")
		) {
			seen.broken.add(`problems: ${operation} is not problem+json`);
		}
		return JSON.parse(text);
	}

	/** Opens the socket of a reader and follows their membership. */
	async function follow(reader: Reader) {
		const socket = new WebSocket(
			new URL("/ws", child.url.replace("http", "ws")),
			{
				headers: { authorization: `Bearer ${reader.token}` },
			},
		);
		const named = `the socket of reader ${reader.id}`;
		const followed = new Promise<void>((resolve, reject) => {
			const fail = (how: string) => reject(new Error(`${named} ${how}.`));
			socket.onerror = () => fail("was refused");
			socket.onclose = () => fail("was closed");
			socket.onmessage = ({ data }) => {
				const frame = JSON.parse(String(data));
				if (frame.subscribed) resolve();
				else if (frame.event?.name === "activated") reader.activated += 1;
				else if (frame.problem) {
					seen.broken.add("access: a topic was refused");
					fail(`was refused its topic with ${frame.problem.status}`);
				}
			};
			socket.onopen = () =>
				socket.send(
					JSON.stringify({ id: 1, subscribe: `memberships/${reader.id}` }),
				);
		});
		// A handshake or a reply that never comes ends here, by name.
		await within(limit, named, followed).catch((error: unknown) => {
			socket.close();
			throw error;
		});
		reader.socket = socket;
	}

	return { token, call, webhook, follow };
}
export type Client = Awaited<ReturnType<typeof clientOf>>;

/** Waits until `done`, looking every 50 ms, for at most `ms`. */
export async function until(
	done: () => boolean | Promise<boolean>,
	ms: number,
) {
	const end = performance.now() + ms;
	while (!(await done())) {
		if (performance.now() > end) return false;
		await Bun.sleep(50);
	}
	return true;
}

const checkoutOf = (answer: Json) =>
	String(answer?.redirectUrl).split("/").at(-1) as string;

/** Every reader subscribes, pays and is told on their socket. */
export async function pay(
	child: Child,
	client: Client,
	seen: Seen,
	readers: readonly Reader[],
	planId: string,
) {
	const paid = new Map<Reader, number>();
	for (const reader of readers) {
		await client.follow(reader);
		const opened = await client.call(
			"subscribe",
			"POST",
			"/memberships/subscribe",
			200,
			{ token: reader.token, body: { planId } },
		);
		const event = await child.ask("pay", { checkout: checkoutOf(opened) });
		seen.events.push(event);
		paid.set(reader, performance.now());
		await client.webhook("webhook", event, 200);
	}
	await until(() => {
		for (const [reader, from] of paid) {
			if (reader.activated > 0) {
				seen.payToFrame.push(performance.now() - from);
				paid.delete(reader);
			}
		}
		return paid.size === 0;
	}, 30_000);
	// A webhook that is not signed by the gateway records nothing.
	const forged = { ...seen.events[0], id: "forged" } as PaymentEvent;
	await client.webhook("forged", forged, 401, true);
}

/** Draws of the fixed mix, the same on each run. */
function drawsOf(seed: number) {
	let state = seed;
	return (below: number) => {
		state = (state * 48_271) % 2_147_483_647;
		return state % below;
	};
}

/** Writes a draft and schedules it to be sent at once, named by its time. */
async function send(client: Client, seen: Seen, writer: string) {
	const sendAt = Date.now() + 200;
	const written = await client.call("edition", "POST", "/editions", 200, {
		token: writer,
		body: { title: `load ${sendAt}`, body: "Hello, members." },
		fresh: true,
	});
	const id = written?.edition.id as string | undefined;
	if (!id) return;
	seen.editions.push(id);
	await client.call("schedule", "POST", `/editions/${id}/schedule`, 200, {
		token: writer,
		body: { sendAt: new Date(sendAt).toISOString() },
		fresh: true,
	});
}

/**
 * Eight callers with no wait between their requests, for `ms`: half read their
 * membership, a fifth the plans, 15 % write a draft, a tenth is a webhook sent
 * again and the rest closes a socket and opens it again. An edition is sent at
 * the start and every `every` ms.
 */
export async function steady(
	child: Child,
	client: Client,
	seen: Seen,
	readers: readonly Reader[],
	writer: string,
	{ ms, every = 10_000 }: { ms: number; every?: number },
) {
	const end = performance.now() + ms;
	const sockets = [...readers];

	async function caller(n: number) {
		const draw = drawsOf(n + 1);
		while (performance.now() < end) {
			const at = draw(100);
			const reader = readers[draw(readers.length)] as Reader;
			if (at < 50) {
				const answer = await client.call(
					"mine",
					"GET",
					"/memberships/mine",
					200,
					{ token: reader.token },
				);
				if (answer && answer.membership.id !== reader.id) {
					seen.broken.add("access: a reader was given another membership");
				}
				if (answer && answer.membership.status !== "active") {
					seen.broken.add("paying: a member who paid is not active");
				}
			} else if (at < 70) {
				await client.call("plans", "GET", "/plans", 200);
			} else if (at < 85) {
				const written = await client.call("draft", "POST", "/editions", 200, {
					token: writer,
					body: { title: "Draft", body: "Not sent." },
				});
				if (written) seen.drafts += 1;
			} else if (at < 95) {
				const event = seen.events[draw(seen.events.length)] as PaymentEvent;
				const answer = await client.webhook("again", event, 200);
				if (answer?.outcomes?.[0] !== "recorded") {
					seen.broken.add("once: an event sent again was not known");
				}
			} else {
				// One caller at a time has a socket in hand.
				const own = sockets.shift();
				if (!own) continue;
				const from = performance.now();
				own.socket?.close();
				await client.follow(own);
				seen.latencies.socket ??= [];
				seen.latencies.socket.push(performance.now() - from);
				sockets.push(own);
			}
		}
	}

	async function editions() {
		while (performance.now() < end) {
			await send(client, seen, writer);
			await Bun.sleep(Math.min(every, Math.max(0, end - performance.now())));
		}
	}

	async function samples() {
		while (performance.now() < end) {
			await Bun.sleep(Math.min(every, Math.max(0, end - performance.now())));
			const { heap, rss } = await child.ask("sample");
			seen.heap.push(heap);
			seen.rss.push(rss);
			seen.mails.push(...(await child.ask("mails")));
		}
	}

	await Promise.all([
		...Array.from({ length: 8 }, (_, n) => caller(n)),
		editions(),
		samples(),
	]);
}

/**
 * The gateway takes `delay` ms while `readers` subscribe at once, and drafts
 * are written one after another: none should wait for the gateway.
 */
export async function slow(
	child: Child,
	client: Client,
	seen: Seen,
	readers: readonly Reader[],
	writer: string,
	planId: string,
	delay: number,
) {
	await child.ask("delay", { gateway: delay });
	let waiting = true;
	const subscribed = Promise.all(
		readers.map((reader) =>
			client.call("slow subscribe", "POST", "/memberships/subscribe", 200, {
				token: reader.token,
				body: { planId },
			}),
		),
	).finally(() => {
		waiting = false;
	});
	await Bun.sleep(50);
	do {
		const from = performance.now();
		const written = await client.call(
			"draft while slow",
			"POST",
			"/editions",
			200,
			{ token: writer, body: { title: "Draft", body: "Not sent." } },
		);
		if (written) seen.drafts += 1;
		seen.waiting.push(performance.now() - from);
		await Bun.sleep(20);
	} while (waiting);
	await subscribed;
	await child.ask("delay", { gateway: 0 });
}
