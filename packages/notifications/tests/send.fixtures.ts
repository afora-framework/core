import {
	applicationOf,
	blueprintOf,
	commandOf,
	inMemoryProvider,
	useCaseOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { Delivery, deliveriesOf, recentTracer } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import {
	type NotificationChannel,
	NotificationChannels,
	notificationOf,
	notifierOf,
	Recipients,
} from "../src/index";
import { memoryNotifications } from "../src/testing";

export const Shipped = notificationOf({
	name: "orderShipped",
	blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
	channels: {
		mail: { subject: "Order {{orderId}}", text: "It left." },
		sms: { text: "Order {{orderId}}" },
		push: { title: "Order", body: "{{orderId}}" },
	},
});

/** An application that tells of a shipped order, with what it delivers in memory. */
export function shopOf({
	notification = Shipped,
	provider = inMemoryProvider() as IRepositoryProvider,
	logger,
	push,
}: {
	notification?: typeof Shipped;
	provider?: IRepositoryProvider;
	logger?: { write(entry: unknown): void };
	push?: NotificationChannel<"push">;
} = {}) {
	const memory = memoryNotifications();
	/** The channels that fail now, and the subjects with no address. */
	const failing = new Map<string, Error>();
	const unknown = new Set<string>();
	const attempts: string[] = [];
	const hanging = new Set<string>();
	const channel = <Name extends "mail" | "sms" | "push">(name: Name) => ({
		name,
		async send(message: Parameters<(typeof memory)[Name]["send"]>[0]) {
			attempts.push(`${name}:${message.receiver}`);
			const error = failing.get(name);
			if (error) throw error;
			if (hanging.has(name)) await new Promise(() => {});
			await memory[name].send(message as never);
		},
	});
	const notifier = notifierOf(notification);
	const inputs = blueprintOf((ctx) => ({
		orderId: ctx.string,
		to: ctx.listOf(ctx.string),
		key: ctx.optional.string,
		fail: ctx.optional.boolean,
	}));
	const Done = blueprintOf((ctx) => ({
		queued: ctx.integer,
		skipped: ctx.integer,
	}));
	class ShipOrder extends useCaseOf({
		name: "ShipOrder",
		blueprint: inputs,
		response: Done,
		dependencies: { notify: notifier.Send },
	}) {
		async execute({ notify } = this.dependencies) {
			const { orderId, to, key, fail } = this.input;
			const done = await notify({
				to,
				data: { orderId },
				...(key === undefined ? {} : { key }),
			});
			if (fail) throw new Error("after the notice");
			return done;
		}
	}
	class ShipBySteps extends useCaseOf({
		name: "ShipBySteps",
		blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
		response: Done,
		dependencies: { notify: notifier.Send },
		steps: [
			{
				call: "notify",
				input: { to: ["ana"], data: { orderId: "$input.orderId" } },
				as: "done",
			},
			{ return: "$done" },
		],
	}) {}
	const Deliveries = deliveriesOf();
	const spans = recentTracer();
	const clock = manualClock();
	const App = applicationOf({
		name: "shop",
		provider,
		entities: { Delivery },
		repositories: { Deliveries },
		useCases: { ...notifier.useCases, ShipOrder, ShipBySteps },
		commands: {
			Shop: commandOf({
				name: "Shop",
				transaction: true,
				useCases: { ship: ShipOrder, steps: ShipBySteps },
			}),
		},
		delivery: { repository: Deliveries },
		jobs: notifier.jobs(),
		services: {
			[NotificationChannels.name]: () => ({
				mail: channel("mail"),
				sms: channel("sms"),
				push: push ?? channel("push"),
			}),
			[Recipients.name]: () => ({
				addressOf: async (subject: string, name: string) =>
					unknown.has(`${name}:${subject}`) ? undefined : `${subject}@x.test`,
			}),
		},
		runtime: { clock },
		...(logger ? { log: { providers: [logger], level: "debug" } } : {}),
		trace: spans,
	} as never);
	const run = (operation: "ship" | "steps", input: object) =>
		// biome-ignore lint/suspicious/noExplicitAny: the operations of the fixture
		(App as any).commands.Shop.run(operation, input) as Promise<{
			queued: number;
			skipped: number;
		}>;
	return {
		// biome-ignore lint/suspicious/noExplicitAny: an application made as never
		App: App as any,
		run,
		ship: (to: string[], more: object = {}) =>
			run("ship", { orderId: "42", to, ...more }),
		drain: () =>
			// biome-ignore lint/suspicious/noExplicitAny: an application made as never
			(App as any).deliveries.drain() as Promise<Record<string, number>>,
		/** The deliveries stored, of every status. */
		async rows() {
			const found = await Promise.all(
				["pending", "done", "dead"].map((status) =>
					// biome-ignore lint/suspicious/noExplicitAny: the repository as bound
					(App as any).repositories.Deliveries.findMany({
						where: { queue: "default", status },
						limit: 100,
					}),
				),
			);
			return found.flat() as {
				key?: string;
				status: string;
				payload: unknown;
				attempts: number;
				lastError?: string;
			}[];
		},
		memory,
		failing,
		unknown,
		attempts,
		hanging,
		clock,
		spans,
		notifier,
	};
}
