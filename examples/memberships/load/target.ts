/**
 * The application under load, a process of its own so that its memory and its
 * processor time are its own. It starts as `server.ts` does, on a memory
 * gateway that can be slowed and a mail that counts and drops, and answers
 * what the run asks over IPC. The payer is here, in the process of the
 * gateway: no route simulates a payment.
 */

import { Password } from "@afora/core";
import { memoryMail } from "@afora/mail/testing";
import { App, User } from "../src/domain";
import { gateway } from "../src/gateway.ts";
import { Membership } from "../src/handlers/membership";
import { serve } from "../src/serve.ts";
import "../src/register.ts";
import type { Change, Variant } from "./variants.ts";

const option = (name: string) => {
	const at = process.argv.indexOf(name);
	return at === -1 ? undefined : process.argv[at + 1];
};
const flag = (name: string) => process.argv.includes(name);

const variant = option("--variant") as Variant | undefined;
// Loaded only when asked for: a run of the application has nothing of them.
const change: Change = variant
	? (await import("./variants.ts")).CHANGES[variant]()
	: {};

const delays = { gateway: 0, mail: 0 };
const wait = (ms: number) => (ms > 0 ? Bun.sleep(ms) : undefined);

/** The mails sent since the run last asked: to whom, of what, and when. */
let sent: Array<[string, string, number]> = [];

const paying = gateway();
const slowed = {
	...paying,
	subscriptionCheckout: async (
		request: Parameters<typeof paying.subscriptionCheckout>[0],
	) => {
		await wait(delays.gateway);
		return paying.subscriptionCheckout(request);
	},
	findSubscription: async (id: string) => {
		await wait(delays.gateway);
		return paying.findSubscription(id);
	},
};
const called = change.payments?.(slowed) ?? slowed;
const mails = {
	...memoryMail(),
	send: async (message: { to: unknown; subject: string }) => {
		await wait(delays.mail);
		sent.push([String(message.to), message.subject, Date.now()]);
		return { id: `${sent.length}` };
	},
};

const app = await (change.application ?? App)
	.with({
		services: {
			payments: () => called,
			mail: () => change.mail?.(mails) ?? mails,
		},
	})
	.start();
await app.migrate({ mode: "apply" });
// A run that measures the cost of requests has no work behind them.
if (!flag("--cost")) app.deliveries.start();

const served = change.served?.(app) ?? app;
const server = serve(served, 0);

const account = async (name: string, roles: string[]) =>
	app.repositories.Users.create(
		new User({
			name,
			email: `${name}@example.com`,
			// No one logs in here: argon2 and the limit of attempts stay out.
			password: (await dummy).toString(),
			roles,
		}),
	);
const dummy = Password.hash("No-one-uses-this-passw0rd").then(
	(password) => password.value as string,
);

const asked = {
	/** One writer and `readers` readers. */
	async setup({ readers }: { readers: number }) {
		const writer = await account("writer", ["writer"]);
		const made: string[] = [];
		for (let n = 0; n < readers; n++) {
			made.push((await account(`reader-${n}`, ["reader"])).id);
		}
		return { writer: writer.id, readers: made };
	},
	/** Memberships as paid ones, for a run with no worker to apply a payment. */
	async members({ ids, planId }: { ids: string[]; planId: string }) {
		for (const id of ids) {
			await app.repositories.Memberships.create(
				new Membership({
					id,
					planId,
					status: "active",
					subscriptionId: `sub_${id}`,
					revision: 1,
				}),
			);
		}
	},
	/** The reader pays at the gateway, which gives the event that tells it. */
	async pay({ checkout }: { checkout: string }) {
		const subscription = paying.completeCheckout(checkout);
		return paying.raise("subscription.started", subscription.id);
	},
	async delay(given: { gateway?: number; mail?: number }) {
		Object.assign(delays, given);
	},
	async mails() {
		const since = sent;
		sent = [];
		return since;
	},
	async sample() {
		Bun.gc(true);
		const { heapUsed, rss } = process.memoryUsage();
		return { heap: heapUsed, rss };
	},
	async cpu() {
		const { user, system } = process.cpuUsage();
		return user + system;
	},
};
export type Asked = typeof asked;

process.on("message", async (message: unknown) => {
	const { id, op, input } = message as {
		id: number;
		op: keyof Asked;
		input: never;
	};
	try {
		process.send?.({ id, result: await asked[op](input) });
	} catch (error) {
		process.send?.({ id, error: Bun.inspect(error) });
	}
});

// As `server.ts` stops. It then tells the mails it sent and lets go of the
// run; the process has to end by itself.
process.once("SIGTERM", async () => {
	await server.stop();
	await app.stop();
	process.send?.({ last: sent });
	process.disconnect?.();
});

process.send?.({ url: server.url.href });
