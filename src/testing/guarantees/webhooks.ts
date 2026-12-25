import { applicationOf } from "../../core/application/application";
import { commandOf } from "../../core/command/command";
import { DEFAULT_ATTEMPTS } from "../../core/delivery/backoff";
import { outboxEvents } from "../../core/event-policy/outbox";
import { publishEvents } from "../../core/event-policy/publish";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { useCaseOf } from "../../core/use-case/use-case";
import { blueprintOf } from "../../std/blueprint";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { webhookPublisher } from "../../std/webhooks/publisher";
import { type ManualClock, manualClock } from "../clock";
import { Effect, Order } from "./entities";
import { testSecret } from "./secret";
import {
	holds,
	interrupted,
	looking,
	opening,
	QUEUES,
	same,
	succeeded,
	together,
} from "./support";
import type { Guarantee } from "./types";

const STEADY = "https://steady.example.com/hooks";
const FAILING = "https://failing.example.com/hooks";
const HOUR = 3_600_000;

const requestsOf = (store: IRepositoryProvider) =>
	repositoryOf({
		entity: Effect,
		provider: store,
		actions: ["create", "findMany"],
	});

/** The requests the endpoints got: `<url> <status> <id of the delivery>`. */
const requestsIn = async (store: IRepositoryProvider) =>
	(await requestsOf(store).findMany()).map(({ of }) => {
		const [url, status, id] = of.split(" ");
		return { url, status, id };
	});

/**
 * A process that sends its orders to two endpoints. What they get is kept in
 * `store`, which no fault of `provider` reaches. `failing` refuses the first
 * request of each delivery to the second one.
 */
function shopOf(
	provider: IRepositoryProvider,
	store: IRepositoryProvider,
	{
		clock,
		outbox,
		failing = false,
		onRequest,
	}: {
		readonly clock: ManualClock;
		readonly outbox: boolean;
		readonly failing?: boolean;
		readonly onRequest?: () => void;
	},
) {
	const Orders = repositoryOf({ entity: Order, actions: ["create"] });
	const Deliveries = deliveriesOf();
	const hooks = webhookPublisher({
		endpoints: { "orders/*": [STEADY, FAILING] },
		secret: testSecret("AFORA_GUARANTEES_WEBHOOK"),
		fetch: async (url: string | URL, init: RequestInit) => {
			const headers = new Headers(init.headers);
			const id = headers.get("webhook-id") ?? "";
			const before = (await requestsIn(store)).some(
				(request) => request.id === id && request.url === FAILING,
			);
			const refused = failing && String(url) === FAILING && !before;
			const status = refused ? 500 : 204;
			await requestsOf(store).create({ of: `${url} ${status} ${id}` });
			onRequest?.();
			return new Response(null, { status });
		},
	} as never);
	class Place extends useCaseOf({
		name: "GuaranteePlaceOrder",
		blueprint: blueprintOf((ctx) => ({ item: ctx.string })),
		response: blueprintOf(() => ({})),
		dependencies: { orders: Orders },
	}) {
		override async execute({ orders } = this.dependencies) {
			await orders.create({ item: this.input.item });
			return {};
		}
	}
	const to = { publisher: "hooks", topic: "orders/{id}" };
	const Shop = commandOf({
		name: "GuaranteeHookShop",
		useCases: { place: Place },
		transaction: true,
		events: outbox
			? outboxEvents(to)
			: publishEvents({ ...to, onPublishError: "log" }),
	});
	const app = applicationOf({
		name: "guarantee-hooks",
		provider,
		entities: { GuaranteeOrder: Order, Delivery },
		repositories: { Orders, Deliveries },
		commands: { GuaranteeHookShop: Shop },
		publishers: { hooks },
		delivery: { repository: Deliveries },
		runtime: { clock },
		// The requests refused on purpose are not worth a line each.
		log: { providers: [] },
	} as never);
	const { GuaranteeHookShop } = app.commands as unknown as {
		GuaranteeHookShop: {
			run(operation: string, input: unknown): Promise<unknown>;
		};
	};
	return {
		place: (item: string) => GuaranteeHookShop.run("place", { item }),
		drain: () => app.deliveries.drain(),
	};
}

/** Runs what waits in several processes at once, until nothing is left to send. */
async function drained(
	clock: ManualClock,
	processes: readonly { drain(): Promise<unknown> }[],
) {
	for (let pass = 0; pass < 4; pass++) {
		succeeded(
			await together(processes.length, async (n) => processes[n]?.drain()),
		);
		clock.advance(HOUR);
	}
}

const acceptedBy = (
	requests: Awaited<ReturnType<typeof requestsIn>>,
	endpoint: string,
) =>
	requests
		.filter(({ url, status }) => url === endpoint && status === "204")
		.map(({ id }) => id as string);

export const webhookGuarantees: readonly Guarantee[] = [
	{
		id: "webhooks",
		states:
			"With the outbox, each endpoint of a webhook accepts each event at least once, with one id on every attempt.",
		docs: "commands.md#webhooks",
		needs: ["transactions", "versioning"],
		limits: "deliveries.md#where-they-are-stored",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"With orders placed and sent by several processes at once, an endpoint that refuses its first request of each event accepts it later with the same id, and the other one gets each once.",
				careless: "publishes after the commit, without the outbox",
				async run({ provider, crowd, callers, careless }) {
					const clock = manualClock("2027-01-01T12:00:00Z");
					const settings = { clock, outbox: !careless, failing: true };
					const workers = crowd(looking, { callers: 3 * QUEUES.length });
					const over = crowd(opening, { over: workers });
					const shops = [1, 2, 3].map(() => shopOf(over, provider, settings));
					succeeded(
						await together(callers, async (n) =>
							shops[n % shops.length]?.place(`item-${n}`),
						),
					);
					await drained(clock, shops);
					const requests = await requestsIn(provider);
					const steady = acceptedBy(requests, STEADY);
					same("requests to the steady endpoint", steady.length, callers);
					same("events it accepted", new Set(steady).size, callers);
					const accepted = acceptedBy(requests, FAILING).sort();
					const refused = requests
						.filter(({ status }) => status === "500")
						.map(({ id }) => id)
						.sort();
					same("events refused once", refused.length, callers);
					same("events accepted after it", accepted, refused);
				},
			},
			{
				id: "stopped-before-the-mark",
				kind: "failure",
				holds:
					"A process that stops after an endpoint accepted an event, before it marked it, leaves it to be sent again with the same id, and the other endpoint gets it too.",
				careless: "publishes after the commit, and the process stops there",
				async run({ provider, careless }) {
					const clock = manualClock("2027-01-01T12:00:00Z");
					const settings = { clock, outbox: !careless };
					if (careless) {
						await interrupted(
							provider,
							{
								at: "after-commit",
								on: ({ entity }) => entity === "GuaranteeOrder",
							},
							(over) => shopOf(over, provider, settings).place("tea"),
						);
					} else {
						const shop = shopOf(provider, provider, settings);
						await shop.place("tea");
						let sent = false;
						await interrupted(
							provider,
							{
								at: "before-commit",
								on: ({ entity, args }) =>
									sent &&
									entity === "Delivery" &&
									(args[0] as { status?: string })?.status === "done",
							},
							(over) =>
								shopOf(over, provider, {
									...settings,
									onRequest: () => {
										sent = true;
									},
								}).drain(),
						);
					}
					clock.advance(DEFAULT_ATTEMPTS.lease);
					await drained(clock, [shopOf(provider, provider, settings)]);
					const requests = await requestsIn(provider);
					for (const endpoint of [STEADY, FAILING]) {
						const ids = acceptedBy(requests, endpoint);
						same(`ids at ${endpoint}`, new Set(ids).size, 1);
					}
					holds(requests.length > 2, "No request was sent again.");
				},
			},
		],
	},
];
