import { deliveryEngineOf } from "../delivery/engine";
import { InvalidDeliveryRequest } from "../delivery/engine-exceptions";
import { publishTargetOf } from "../delivery/publish";
import type {
	DeliveryEngine,
	DeliveryEngineSettings,
	DeliveryQueueSettings,
	DeliveryRepository,
} from "../delivery/types/engine.interface";
import { eventPolicyDescriptionOf } from "../event-policy/event-policy";
import type { Publishers } from "../event-policy/publishers";
import { silentLogger } from "../logger/logger";
import { type RuntimeServices, withApplicationRuntime } from "../runtime-scope";

/** What an application gives the engine of its deliveries. */
export interface ApplicationDeliveriesSettings
	extends Partial<Pick<DeliveryEngineSettings, "logger" | "tracer">> {
	/** The name of the application. */
	readonly source: string;
	/** The repository of its `delivery`, as it bound it. */
	readonly repository: DeliveryRepository;
	/** The milliseconds a finished delivery is kept. */
	readonly retention: number;
	readonly publishers: Publishers;
	/** The queues its `delivery` declares. */
	readonly declared:
		| Readonly<Record<string, DeliveryQueueSettings>>
		| undefined;
	/** Its commands: the queues their event policies name are worked too. */
	readonly commands: Iterable<{ readonly events: unknown }>;
	readonly runtime: RuntimeServices | undefined;
}

/** Why `queues` cannot be the `queues` of a `delivery`, or `undefined`. */
export function deliveryQueuesProblem(queues: unknown): string | undefined {
	if (queues === undefined) return undefined;
	const plain = (value: unknown): value is object =>
		typeof value === "object" && value !== null && !Array.isArray(value);
	if (!plain(queues)) {
		return "Expected delivery.queues to be an object of queues by name, e.g. { mail: { concurrency: 2 } }.";
	}
	for (const [name, queue] of Object.entries(queues)) {
		if (name === "") return "Expected the name of a queue in delivery.queues.";
		const unknown = plain(queue)
			? Object.keys(queue).find((key) => key !== "concurrency")
			: undefined;
		if (!plain(queue) || unknown !== undefined) {
			return `Expected delivery.queues.${name} to be { concurrency? }.`;
		}
		const { concurrency } = queue as { readonly concurrency?: unknown };
		if (
			concurrency !== undefined &&
			(!Number.isSafeInteger(concurrency) || (concurrency as number) < 1)
		) {
			return `Expected delivery.queues.${name}.concurrency to be a positive integer.`;
		}
	}
	return undefined;
}

/** The queues every application has, those its event policies store in, and those it declares. */
function queuesOf({
	commands,
	declared,
}: Pick<ApplicationDeliveriesSettings, "commands" | "declared">): Readonly<
	Record<string, DeliveryQueueSettings>
> {
	const queues = new Map<string, DeliveryQueueSettings>([
		["default", {}],
		["events", {}],
	]);
	for (const { events } of commands) {
		const queue = eventPolicyDescriptionOf(events)?.options.queue;
		if (typeof queue === "string") queues.set(queue, {});
	}
	for (const [name, queue] of Object.entries(declared ?? {})) {
		queues.set(name, queue);
	}
	return Object.fromEntries(queues);
}

/**
 * `app.deliveries`: the engine over the repository of the `delivery` of an
 * application, with its publishers, its log, its tracer and, in every call,
 * its runtime services.
 */
export function applicationDeliveriesOf(
	settings: ApplicationDeliveriesSettings,
): DeliveryEngine {
	const { source, repository, retention, publishers, runtime } = settings;
	const engine = deliveryEngineOf({
		source,
		repository,
		retention,
		queues: queuesOf(settings),
		targetOf: (kind, target) => {
			const publisher =
				kind === "publish" && Object.hasOwn(publishers, target)
					? publishers[target]
					: undefined;
			return publisher === undefined ? undefined : publishTargetOf(publisher);
		},
		logger: settings.logger ?? silentLogger,
		tracer: settings.tracer,
	});
	if (runtime === undefined) return Object.freeze(engine);
	const inRuntime = <Value>(run: () => Value): Value =>
		withApplicationRuntime(runtime, run);
	return Object.freeze({
		drain: (options) => inRuntime(() => engine.drain(options)),
		start: (options) => inRuntime(() => engine.start(options)),
		stop: (options) => inRuntime(() => engine.stop(options)),
		retry: (id) => inRuntime(() => engine.retry(id)),
		discard: (id) => inRuntime(() => engine.discard(id)),
	} satisfies DeliveryEngine);
}

/** `app.deliveries` of an application without a `delivery`: says so when used. */
export function withoutDeliveries(source: string): DeliveryEngine {
	const missing = (): never => {
		throw new InvalidDeliveryRequest({
			source,
			details: {
				reason:
					"The application stores no deliveries: declare where with applicationOf({ delivery: { repository } }).",
			},
		});
	};
	return Object.freeze({
		drain: async () => missing(),
		start: missing,
		stop: async () => {},
		retry: async () => missing(),
		discard: async () => missing(),
	} satisfies DeliveryEngine);
}
