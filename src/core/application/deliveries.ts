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

const QUEUE: DeliveryQueueSettings = Object.freeze({ concurrency: 5 });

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
	/** Its commands: the queues their event policies name are worked too. */
	readonly commands: Iterable<{ readonly events: unknown }>;
	readonly runtime: RuntimeServices | undefined;
}

/** The queues every application has, and those the policies of `commands` store in. */
function queuesOf(
	commands: ApplicationDeliveriesSettings["commands"],
): Readonly<Record<string, DeliveryQueueSettings>> {
	const names = new Set(["default", "events"]);
	for (const { events } of commands) {
		const queue = eventPolicyDescriptionOf(events)?.options.queue;
		if (typeof queue === "string") names.add(queue);
	}
	return Object.fromEntries([...names].map((name) => [name, QUEUE]));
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
		queues: queuesOf(settings.commands),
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
