import { deliveryEngineOf } from "../delivery/engine";
import { InvalidDeliveryRequest } from "../delivery/engine-exceptions";
import { publishTargetOf } from "../delivery/publish";
import type { DeliveryKind } from "../delivery/types/delivery.interface";
import type {
	DeliveryEngine,
	DeliveryEngineSettings,
	DeliveryQueueSettings,
	DeliveryRepository,
	DeliveryTarget,
} from "../delivery/types/engine.interface";
import { eventPolicyDescriptionOf } from "../event-policy/event-policy";
import type { Publishers } from "../event-policy/publishers";
import { silentLogger } from "../logger/logger";
import { type RuntimeServices, withApplicationRuntime } from "../runtime-scope";
import { developmentTracer } from "../tracing/recent";

/** Finds what handles a target, by the kind of its deliveries. */
type DeliveryTargets = {
	readonly [Kind in Exclude<DeliveryKind, "publish">]?: (
		target: string,
	) => DeliveryTarget | undefined;
};

/** What an application gives the engine of its deliveries. */
export interface ApplicationDeliveriesSettings
	extends Partial<
		Pick<DeliveryEngineSettings, "logger" | "tracer" | "beforeDrain">
	> {
	/** The name of the application. */
	readonly source: string;
	/** The repository of its `delivery`, as it bound it. */
	readonly repository: DeliveryRepository;
	/** The milliseconds a finished delivery is kept. */
	readonly retention: number;
	readonly publishers: Publishers;
	/** What handles the deliveries of each other kind, by target. */
	readonly targets?: DeliveryTargets;
	/** The queues its `delivery` declares. */
	readonly declared:
		| Readonly<Record<string, DeliveryQueueSettings>>
		| undefined;
	/** Its commands: the queues their event policies name are worked too. */
	readonly commands: Iterable<{ readonly events: unknown }>;
	readonly runtime: RuntimeServices | undefined;
	/** Whether the application is stopping: nothing new runs until it stopped. */
	readonly isStopping: () => boolean;
	/** Throws for what the application cannot run yet, before anything is worked. */
	readonly checkReady: () => void;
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
			if (kind !== "publish") return settings.targets?.[kind]?.(target);
			const publisher = Object.hasOwn(publishers, target)
				? publishers[target]
				: undefined;
			return publisher === undefined
				? undefined
				: publishTargetOf(publisher, repository);
		},
		logger: settings.logger ?? silentLogger,
		tracer: settings.tracer ?? developmentTracer(),
		...(settings.beforeDrain === undefined
			? {}
			: { beforeDrain: settings.beforeDrain }),
	});
	const inRuntime = <Value>(run: () => Value): Value =>
		runtime === undefined ? run() : withApplicationRuntime(runtime, run);
	/** Throws while the application stops: its providers are about to close. */
	const checkRunning = () => {
		if (!settings.isStopping()) return;
		throw new InvalidDeliveryRequest({
			source,
			details: {
				reason:
					"The application is stopping: call it once app.start() resolves again.",
			},
		});
	};
	return Object.freeze({
		drain: async (options) => {
			settings.checkReady();
			checkRunning();
			return inRuntime(() => engine.drain(options));
		},
		start: (options) => {
			settings.checkReady();
			checkRunning();
			inRuntime(() => engine.start(options));
		},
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
