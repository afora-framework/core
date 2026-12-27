import { currentTime } from "../clock";
import { clock } from "../logger/logger";
import { queueBackendOf } from "./queue";
import type {
	OutgoingQueueMessage,
	QueueBackend,
	QueueCapabilities,
	QueueMessage,
} from "./types/queue.interface";
import { timerWait } from "./worker";

/** What {@link memoryQueue} takes. */
export interface MemoryQueueOptions extends Partial<QueueCapabilities> {
	/**
	 * How long a message is held once received, in milliseconds.
	 *
	 * @default 30000
	 */
	readonly heldFor?: number;
	/**
	 * How many times a message is received before it is dead.
	 *
	 * @default 10
	 */
	readonly maxAttempts?: number;
}

/** A queue in the memory of the process, with what a test looks at. */
export interface MemoryQueue extends QueueBackend {
	/** The messages it still has, held ones included. */
	readonly waiting: readonly OutgoingQueueMessage[];
	/** Its dead messages. */
	readonly dead: readonly OutgoingQueueMessage[];
}

interface Kept {
	readonly message: OutgoingQueueMessage;
	/** A random one: an id is never that of a message of another queue, or of an earlier process. */
	readonly id: string;
	dueAt: number;
	attempt: number;
	/** The receipt of the last time it was received: an older one settles nothing. */
	receipt: string;
}

/** 100 years, the longest delay of a job. */
const LONGEST = 36_500 * 86_400_000;

/**
 * A queue backend in memory, for tests: it holds, gives again and buries
 * messages as a broker does, by the clock of the application. Nothing of it
 * survives the process.
 */
export function memoryQueue(options: MemoryQueueOptions = {}): MemoryQueue {
	const {
		heldFor = 30_000,
		maxAttempts = 10,
		maxDelay = LONGEST,
		uniqueKeys = false,
		ordering = false,
		maxBytes = 1_048_576,
	} = options;
	const kept: Kept[] = [];
	const dead: OutgoingQueueMessage[] = [];
	let arrived = new AbortController();

	const wake = () => {
		arrived.abort();
		arrived = new AbortController();
	};
	const held = (message: QueueMessage): Kept | undefined =>
		kept.find(({ receipt }) => receipt === message.receipt);
	const remove = (one: Kept) => {
		kept.splice(kept.indexOf(one), 1);
	};
	const take = (max: number): QueueMessage[] => {
		const now = currentTime();
		const taken: QueueMessage[] = [];
		for (const one of [...kept].sort((a, b) => a.dueAt - b.dueAt)) {
			if (taken.length === max || one.dueAt > now) break;
			if (one.attempt >= maxAttempts) {
				remove(one);
				dead.push(one.message);
				continue;
			}
			one.attempt++;
			one.dueAt = now + heldFor;
			one.receipt = `${one.id}:${one.attempt}`;
			taken.push({
				id: one.id,
				body: one.message.body,
				attempt: one.attempt,
				receipt: one.receipt,
				heldFor,
			});
		}
		return taken;
	};

	const backend = queueBackendOf({
		name: "memory",
		// Its messages are in this process: nothing else can name it.
		opaque: true,
		capabilities: { maxDelay, uniqueKeys, ordering, maxBytes },
		async send(message) {
			const same =
				uniqueKeys && message.key !== undefined
					? kept.find((one) => one.message.key === message.key)
					: undefined;
			if (same !== undefined) return same.message.id;
			kept.push({
				message,
				id: crypto.randomUUID(),
				dueAt: currentTime() + (message.delay ?? 0),
				attempt: 0,
				receipt: "",
			});
			wake();
			return undefined;
		},
		async receive({ max, wait, signal }) {
			const until = clock() + wait;
			for (;;) {
				if (signal.aborted) return [];
				const taken = take(max);
				const left = until - clock();
				if (taken.length > 0 || left <= 0) return taken;
				const next = Math.min(...kept.map(({ dueAt }) => dueAt));
				await timerWait(
					Math.max(1, Math.min(left, next - currentTime())),
					AbortSignal.any([signal, arrived.signal]),
				);
			}
		},
		async extend(message) {
			const one = held(message);
			if (one !== undefined) one.dueAt = currentTime() + heldFor;
		},
		async done(message) {
			const one = held(message);
			if (one !== undefined) remove(one);
		},
		async release(message) {
			const one = held(message);
			if (one === undefined) return;
			one.dueAt = currentTime();
			wake();
		},
		async reject(message) {
			const one = held(message);
			if (one !== undefined) {
				remove(one);
				dead.push(one.message);
			}
			return true;
		},
		messagesOf: () => undefined,
	});
	return Object.freeze({
		...backend,
		get waiting() {
			return kept.map(({ message }) => message);
		},
		get dead() {
			return [...dead];
		},
	});
}
