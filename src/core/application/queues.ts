import { currentTime } from "../clock";
import type { AnyCommand } from "../command/types/command.interface";
import { DEFAULT_ATTEMPTS } from "../delivery/backoff";
import { millisecondsOf } from "../delivery/duration";
import { InvalidDeliveryRequest } from "../delivery/engine-exceptions";
import { DeliveryRejected } from "../delivery/exceptions";
import { memoryQueue } from "../delivery/memory-queue";
import { bytesOf, jobBodyOf, jobMessageOf } from "../delivery/queue";
import {
	type QueueConsumerSettings,
	queueConsumerOf,
} from "../delivery/queue-consumer";
import type { DeliveryReceipt } from "../delivery/types/delivery.interface";
import type {
	DeliveryRepository,
	DeliveryTarget,
} from "../delivery/types/engine.interface";
import type {
	QueueBackend,
	QueueConsumer,
} from "../delivery/types/queue.interface";
import { eventPolicyDescriptionOf } from "../event-policy/event-policy";
import { EVENTS_QUEUE } from "../event-policy/outbox";
import type { JsonValue } from "../json";
import { silentLogger } from "../logger/logger";
import { messageHandlerOf } from "../output/messages";
import { stageDescriptionOf } from "../output/stage";
import type { AnyOutput } from "../output/types/output.interface";
import { type RuntimeServices, withApplicationRuntime } from "../runtime-scope";
import { developmentTracer } from "../tracing/recent";
import { type ITraceSpan, spanIdOf } from "../tracing/tracing";
import type { QueueDescription, QueueSettings } from "./types/jobs.interface";

/** The settings of the queues of an application, by name. */
type Queues = Readonly<Record<string, QueueSettings>>;

/** The backend of `queue`, `undefined` for one of the database. */
export function backendOf(
	queues: Queues,
	queue: string,
): QueueBackend | undefined {
	return Object.hasOwn(queues, queue) ? queues[queue]?.backend : undefined;
}

// ---------------------------------------------------------------- declaring

/** What a job of a queue with a backend cannot say: the backend owns its attempts. */
const RETRY_KEYS = ["maxAttempts", "lease", "backoff"] as const;

/** Why `job` cannot wait in its queue, which `backend` holds. */
export function queuedJobProblem(
	name: string,
	job: {
		readonly queue: string;
		readonly settings: {
			readonly [Key in (typeof RETRY_KEYS)[number]]?: unknown;
		};
	},
	backend: QueueBackend,
): string | undefined {
	const key = RETRY_KEYS.find((one) => job.settings[one] !== undefined);
	return key === undefined
		? undefined
		: `jobs.${name}.${key} is not used: the queue "${job.queue}" is on "${backend.name}", which owns the attempts of its messages. Set them there, and leave ${key} out.`;
}

/** Why two of `queues` cannot be: they are one queue outside, where each would receive the jobs of the other. */
export function sharedQueueOf(queues: Queues): string | undefined {
	const seen = new Map<unknown, string>();
	for (const [name, { backend }] of Object.entries(queues)) {
		if (backend === undefined) continue;
		const key =
			backend.address === undefined
				? backend
				: JSON.stringify([backend.name, backend.address]);
		const other = seen.get(key);
		if (other !== undefined) {
			return `The queues "${other}" and "${name}" are the same one of "${backend.name}", and each would receive the jobs of the other: give each a queue of its own.`;
		}
		seen.set(key, name);
	}
	return undefined;
}

/** Why the backend of the queue of `job` cannot do what an `enqueue` step asks. */
export function enqueueStepProblem(
	job: string,
	step: { readonly key?: unknown; readonly delay?: unknown },
	backend: QueueBackend,
): string | undefined {
	const { uniqueKeys, maxDelay } = backend.capabilities;
	if (step.key !== undefined && !uniqueKeys) return noKeysOf(job, backend);
	const delay = millisecondsOf(step.delay);
	return delay !== undefined && delay > maxDelay
		? tooLateOf(job, backend)
		: undefined;
}

const noKeysOf = (job: string, { name }: QueueBackend): string =>
	`The job "${job}" takes no key: its queue is on "${name}", which has no unique keys.`;
const tooLateOf = (job: string, { name, capabilities }: QueueBackend): string =>
	`The job "${job}" can wait ${capabilities.maxDelay / 1000} seconds at most: its queue is on "${name}", which has no longer delay.`;

/** Refuses an event policy or a subscription whose deliveries would wait in a queue with a backend, which holds jobs only. */
export function checkEventQueues(
	queues: Queues,
	commands: Iterable<AnyCommand>,
	subscriptions: Iterable<{ readonly name: string; readonly queue: string }>,
	refuse: (reason: string) => never,
): void {
	const check = (holder: string, queue: string) => {
		const backend = backendOf(queues, queue);
		if (backend === undefined) return;
		refuse(
			`${holder} stores events in the queue "${queue}", which is on "${backend.name}": a queue with a backend holds jobs only. Name another queue.`,
		);
	};
	check("The application", EVENTS_QUEUE);
	for (const command of commands) {
		const queue = eventPolicyDescriptionOf(command.events)?.options.queue;
		if (typeof queue === "string")
			check(`The command "${command.commandName}"`, queue);
	}
	for (const { name, queue } of subscriptions) {
		check(`The subscription "${name}"`, queue);
	}
}

/** The backends `testQueuesOf` made: an application that extends a test one shares them. */
const testBackends = new WeakSet<QueueBackend>();

/** `settings` for a test: its backend is a queue in memory with the same capabilities. */
export function testQueueOf(settings: QueueSettings): QueueSettings {
	const { backend } = settings;
	if (backend === undefined || testBackends.has(backend)) return settings;
	const replaced = memoryQueue(backend.capabilities);
	testBackends.add(replaced);
	return Object.freeze({ ...settings, backend: replaced });
}

/** How `describe` gives the settings of a queue. */
export function describedQueue({
	concurrency,
	backend,
}: QueueSettings): Omit<QueueDescription, "from"> {
	return {
		...(concurrency === undefined ? {} : { concurrency }),
		...(backend === undefined
			? {}
			: {
					backend: {
						use: backend.name,
						options: structuredClone(backend.options),
						...(backend.opaque ? { opaque: true as const } : {}),
						capabilities: { ...backend.capabilities },
					},
				}),
	};
}

/** What runs the messages of another system in a queue. */
type MessageHandler = NonNullable<ReturnType<typeof messageHandlerOf>>;

/** The queues the outputs of an application read, with what runs their messages. */
export type MessageQueues = ReadonlyMap<
	string,
	{ readonly operation: string; readonly handle: MessageHandler }
>;

/** Finds the outputs that end in the `messages` sink, and refuses those whose queue cannot give them messages. */
export function messageQueuesOf(
	outputs: Iterable<readonly [string, AnyOutput]>,
	queues: Queues,
	jobs: Iterable<{ readonly name: string; readonly queue: string }>,
	refuse: (reason: string) => never,
): MessageQueues {
	const found = new Map<
		string,
		{ operation: string; handle: MessageHandler; output: string }
	>();
	const waiting = new Map([...jobs].map(({ name, queue }) => [queue, name]));
	for (const [name, output] of outputs) {
		const sink = output.stages.at(-1);
		if (sink?.kind !== "sink") continue;
		const described = stageDescriptionOf(sink);
		if (described.kind !== "sink" || described.name !== "messages") continue;
		const endpoint = output.build();
		const handle = messageHandlerOf(endpoint);
		if (handle === undefined) continue;
		const { queue, operation } = endpoint as {
			readonly queue: string;
			readonly operation: string;
		};
		if (backendOf(queues, queue) === undefined) {
			refuse(
				`The output "${name}" reads the queue "${queue}", which has no backend: another system cannot write to it. Declare it in \`queues\` with a backend, such as sqsQueue of @afora/sqs.`,
			);
		}
		const job = waiting.get(queue);
		if (job !== undefined) {
			refuse(
				`The output "${name}" reads the queue "${queue}", where the job "${job}" waits: whoever writes the messages could run the job. Give each a queue of its own.`,
			);
		}
		const other = found.get(queue);
		if (other !== undefined) {
			refuse(
				`The outputs "${other.output}" and "${name}" read the queue "${queue}", and only one gets each message: give each a queue of its own.`,
			);
		}
		found.set(queue, { operation, handle, output: name });
	}
	return found;
}

// ---------------------------------------------------------------- sending

/** The longest id and trace a message has: what is accepted fits on both ways to the queue. */
const LONGEST_ID = "x".repeat(128);
const LONGEST_TRACE = "x".repeat(256);

/** What asks for a job. */
interface Asked {
	readonly dueAt?: string;
	readonly key?: string;
}

/** What `backend` refuses of a job, before anything is stored or sent. */
export function checkSend(
	job: string,
	input: JsonValue,
	{ dueAt, key }: Asked,
	backend: QueueBackend,
	fail: (reason: string) => never,
): void {
	const { uniqueKeys, maxDelay, maxBytes } = backend.capabilities;
	if (key !== undefined && !uniqueKeys) fail(noKeysOf(job, backend));
	if (dueAt !== undefined && Date.parse(dueAt) - currentTime() > maxDelay) {
		fail(tooLateOf(job, backend));
	}
	const body = jobBodyOf({
		id: LONGEST_ID,
		job,
		input,
		trace: LONGEST_TRACE,
	});
	const bytes = bytesOf(body);
	if (bytes > maxBytes) {
		fail(
			`The input of the job "${job}" makes a message of ${bytes} bytes, and "${backend.name}" takes ${maxBytes}: store it, and give the job its id.`,
		);
	}
}

/** Sends a job at once, with the id a stored one would have. */
export async function sendJob(
	{
		job,
		queue,
		input,
		dueAt,
		key,
	}: Asked & {
		readonly job: string;
		readonly queue: string;
		readonly input: JsonValue;
	},
	backend: QueueBackend,
	repository: DeliveryRepository,
	span: ITraceSpan | undefined,
): Promise<DeliveryReceipt> {
	const { entity: Row } = repository as unknown as {
		readonly entity: new (input: object) => { readonly id: string };
	};
	const now = currentTime();
	const { id } = new Row({
		kind: "job",
		queue,
		target: job,
		payload: input,
		status: "pending",
		dueAt: new Date(now).toISOString(),
		attempts: 0,
	});
	const trace = spanIdOf(span);
	const delay = dueAt === undefined ? 0 : Date.parse(dueAt) - now;
	const other = await backend.send({
		id,
		body: jobBodyOf({
			id,
			job,
			input,
			...(trace === undefined ? {} : { trace }),
		}),
		...(delay > 0 ? { delay } : {}),
		...(key === undefined ? {} : { key }),
	});
	return Object.freeze(
		other === undefined ? { id, stored: true } : { id: other, stored: false },
	);
}

/** What the engine does with a stored job of a queue with a backend: it sends it, with the id it was stored with. */
export function relayTargetOf(
	job: string,
	backend: QueueBackend,
): DeliveryTarget {
	return {
		...DEFAULT_ATTEMPTS,
		sentTo: backend.name,
		handle: async ({ id, payload, key }, span) => {
			const trace = spanIdOf(span);
			await backend.send({
				id,
				body: jobBodyOf({
					id,
					job,
					input: payload,
					...(trace === undefined ? {} : { trace }),
				}),
				...(key === undefined || !backend.capabilities.uniqueKeys
					? {}
					: { key }),
			});
		},
	};
}

// ---------------------------------------------------------------- receiving

/** What `applicationQueuesOf` takes. */
export interface ApplicationQueuesSettings
	extends Partial<Pick<QueueConsumerSettings, "logger" | "tracer">> {
	/** The name of the application. */
	readonly source: string;
	readonly queues: Queues;
	/** Runs a job of `queue`; `undefined` when the application has none of that name in it. */
	readonly runOf: (
		queue: string,
		job: string,
	) =>
		| ((
				input: JsonValue,
				delivery: { readonly id: string; readonly attempt: number },
				span: ITraceSpan | undefined,
		  ) => Promise<unknown>)
		| undefined;
	/** What runs the messages of another system, by queue. */
	readonly messages: MessageQueues;
	readonly runtime: RuntimeServices | undefined;
	/** Whether the application is stopping: nothing new runs until it stopped. */
	readonly isStopping: () => boolean;
	/** Throws for what the application cannot run yet. */
	readonly checkReady: () => void;
}

/** `app.queues`: what runs the messages of the queues that have a backend. */
export function applicationQueuesOf(
	settings: ApplicationQueuesSettings,
): QueueConsumer {
	const { source, runtime, runOf } = settings;
	const consumer = queueConsumerOf({
		source,
		queues: new Map(
			Object.entries(settings.queues).flatMap(
				([name, { backend, concurrency }]) =>
					backend === undefined
						? []
						: [
								[
									name,
									{
										backend,
										...(concurrency === undefined ? {} : { concurrency }),
									},
								] as const,
							],
			),
		),
		workOf: (queue, received) => {
			const { body } = received;
			const theirs = settings.messages.get(queue);
			if (theirs !== undefined) {
				const { operation, handle } = theirs;
				const { id } = received;
				return {
					kind: "message",
					id,
					target: operation,
					run: async (attempt, span) => {
						const most = backendOf(settings.queues, queue)?.capabilities
							.maxBytes;
						const bytes = bytesOf(body);
						if (most !== undefined && bytes > most) {
							throw new DeliveryRejected({
								source,
								details: {
									reason: `The message has ${bytes} bytes, and the queue takes ${most}.`,
								},
							});
						}
						await handle({ id, body, attempt }, span);
					},
				};
			}
			const message = jobMessageOf(body);
			if (message === undefined) {
				throw new DeliveryRejected({
					source,
					details: { reason: "The message does not carry a job." },
				});
			}
			const { id, job, input, trace } = message;
			const run = runOf(queue, job);
			return run === undefined
				? undefined
				: {
						kind: "job",
						id,
						target: job,
						...(trace === undefined ? {} : { trace }),
						run: (attempt, span) =>
							run(input, Object.freeze({ id, attempt }), span),
					};
		},
		logger: settings.logger ?? silentLogger,
		tracer: settings.tracer ?? developmentTracer(),
	});
	const inRuntime = <Value>(run: () => Value): Value =>
		runtime === undefined ? run() : withApplicationRuntime(runtime, run);
	const checkRunning = () => {
		settings.checkReady();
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
		start: (options) => {
			checkRunning();
			inRuntime(() => consumer.start(options));
		},
		stop: (options) => inRuntime(() => consumer.stop(options)),
		drain: async (options) => {
			checkRunning();
			return inRuntime(() => consumer.drain(options));
		},
		deliver: async (event, options) => {
			checkRunning();
			return inRuntime(() => consumer.deliver(event, options));
		},
	} satisfies QueueConsumer);
}
