import type { JsonValue } from "../../json";
import type { Kind } from "../../symbols/kind";

/**
 * What a queue backend can do. What it cannot is refused, never ignored: when
 * the application is declared, or when the job is enqueued if it is only known
 * then.
 */
export interface QueueCapabilities {
	/** The longest delay of a message, in milliseconds; 0 when it takes none. */
	readonly maxDelay: number;
	/**
	 * Whether it keeps a second message with the `key` of one it still has from
	 * being stored, for as long as it has that one.
	 */
	readonly uniqueKeys: boolean;
	/** Whether messages arrive in the order they were sent. */
	readonly ordering: boolean;
	/** The most bytes the body of a message may have, in UTF-8. */
	readonly maxBytes: number;
}

/** A message to send. */
export interface OutgoingQueueMessage {
	/** The id of the delivery, which the body holds too. */
	readonly id: string;
	readonly body: string;
	/** How long it waits before it may be received, in milliseconds; at most `maxDelay`. */
	readonly delay?: number;
	/** Only with `uniqueKeys`. */
	readonly key?: string;
}

/** A message a backend received, held for whoever received it. */
export interface QueueMessage {
	/** What the backend calls it. */
	readonly id: string;
	/** As it was sent, by this application or by another system. */
	readonly body: string;
	/** How many times it was received, this one included. */
	readonly attempt: number;
	/** What the backend settles it by. */
	readonly receipt: string;
	/** For how long it is held, in milliseconds; 0 when it cannot be told, and then it is not extended. */
	readonly heldFor: number;
}

/** What `receive` takes. */
export interface QueueReceiveOptions {
	/** The most messages wanted, 1 at least; it may give fewer. */
	readonly max: number;
	/** How long to wait for one when there is none, in milliseconds; 0 for what is there now. */
	readonly wait: number;
	/** Aborted when whoever asked stops. */
	readonly signal: AbortSignal;
}

/**
 * How messages travel through a queue outside the database. It carries text
 * and knows nothing of jobs. It owns the attempts: a message that is neither
 * `done` nor `reject`ed comes back when it is no longer held, and goes to the
 * dead messages of the backend once it came back too often.
 */
export interface QueueTransport {
	/**
	 * Resolves once the backend keeps the message. With `uniqueKeys`, gives the
	 * id of the one that has its `key` already, when it keeps that one instead.
	 */
	send(message: OutgoingQueueMessage): Promise<string | undefined>;
	receive(options: QueueReceiveOptions): Promise<readonly QueueMessage[]>;
	/** Holds the message for `heldFor` more, from now. */
	extend(message: QueueMessage): Promise<void>;
	/** Removes a message that was handled. */
	done(message: QueueMessage): Promise<void>;
	/** Gives back at once a message that was not started. */
	release(message: QueueMessage): Promise<void>;
	/**
	 * Moves to the dead messages one that no attempt can handle. `false` when
	 * the backend has nowhere to keep it: it then stays, and is never removed
	 * without being kept.
	 */
	reject(message: QueueMessage): Promise<boolean>;
	/**
	 * The messages of an event a platform calls the application with (a batch
	 * of a function), or `undefined` when the event is not of this queue. The
	 * platform removes those that did not fail.
	 */
	messagesOf?(event: unknown): readonly QueueMessage[] | undefined;
}

/** What `queueBackendOf` takes. */
export interface QueueBackendSettings extends QueueTransport {
	/** What `"use"` names in an `afora.json`: an identifier. */
	readonly name: string;
	/**
	 * The JSON options it was made with, which `describe()` gives. They are
	 * public: never a credential.
	 */
	readonly options?: object;
	/**
	 * Whether it was given what JSON cannot say, such as a function: an
	 * `afora.json` then imports it instead of naming it.
	 *
	 * @default false
	 */
	readonly opaque?: boolean;
	/**
	 * What tells the queue from any other of the backend, such as its URL: an
	 * application is refused two queues with one address. Never a credential.
	 */
	readonly address?: string;
	readonly capabilities: QueueCapabilities;
}

/** A queue outside the database, made by `queueBackendOf`: the `backend` of one of `queues`. */
export interface QueueBackend extends QueueTransport {
	readonly [Kind]: "queue-backend";
	readonly name: string;
	readonly options: Readonly<Record<string, JsonValue>>;
	readonly opaque: boolean;
	readonly address?: string;
	readonly capabilities: QueueCapabilities;
}

/** What `app.queues.start` takes. */
export interface QueueStartOptions {
	/** The queues to work; every one with a backend by default. */
	readonly queues?: readonly string[];
}

/** What `app.queues.drain` takes. */
export interface QueueDrainOptions extends QueueStartOptions {
	/** Receives nothing from then on: a date, epoch milliseconds, or a function that says when to stop. */
	readonly until?: Date | number | (() => boolean);
}

/** What `app.queues.deliver` takes. */
export interface QueueDeliverOptions {
	/**
	 * Answers then: starts no more messages, and gives as failed those not
	 * started and those that still run. One of these may end well, and runs
	 * again.
	 */
	readonly until?: QueueDrainOptions["until"];
}

/** What a pass over the queues did. */
export interface QueueReport {
	readonly done: number;
	/** Failed: the backend gives them again, or keeps them as dead. */
	readonly failed: number;
	/** Moved to the dead messages at once, as no attempt could handle them. */
	readonly rejected: number;
}

/** What became of the messages of an event of a platform. */
export interface QueueBatchResult {
	/** What the backend calls those to deliver again. */
	readonly failed: readonly string[];
}

/** Runs the messages of the queues that have a `backend`: `app.queues`. */
export interface QueueConsumer {
	/**
	 * Receives in the background until `stop()`, or the `stop()` of the
	 * application. For a process that stays up; does nothing when no queue has
	 * a backend.
	 */
	start(options?: QueueStartOptions): void;
	/** Receives nothing more, gives back what was not started, and waits for what runs. */
	stop(options?: {
		/**
		 * Milliseconds to wait for the messages that are running.
		 *
		 * @default 25000
		 */
		readonly grace?: number;
	}): Promise<void>;
	/** Runs what is in the queues now, and says what it did. For a cron, or a test. */
	drain(options?: QueueDrainOptions): Promise<QueueReport>;
	/**
	 * Runs the messages of an event of a platform that receives them itself, as
	 * AWS Lambda does, and gives those that failed.
	 */
	deliver(
		event: unknown,
		options?: QueueDeliverOptions,
	): Promise<QueueBatchResult>;
}
