import type { ILogger } from "../logger/logger";
import type { ExecutionScope } from "../use-case/scope";

/** A key a caller sent, as the repository of `idempotency` holds it. */
export interface IdempotencyRow {
	readonly id: string;
	readonly fingerprint: string;
	readonly status: "running" | "done";
	readonly claimedBy: string;
	readonly leaseUntil: string;
	readonly keptUntil: string;
	readonly httpStatus?: number | undefined;
	readonly answer?: string | undefined;
	readonly change: {
		fingerprint(value: string): unknown;
		status(value: "running" | "done"): unknown;
		claimedBy(value: string): unknown;
		leaseUntil(value: string): unknown;
		keptUntil(value: string): unknown;
		httpStatus(value: number | undefined): unknown;
		answer(value: string | undefined): unknown;
	};
}

/** The part of the repository of `idempotency` that an operation uses. */
export interface IdempotencyRepository {
	create(input: {
		readonly id: string;
		readonly operation: string;
		readonly fingerprint: string;
		readonly status: "running";
		readonly claimedBy: string;
		readonly leaseUntil: string;
		readonly keptUntil: string;
	}): Promise<IdempotencyRow>;
	findMany(query: {
		readonly where: { readonly id: string };
		readonly limit: 1;
		readonly withExpired: true;
	}): Promise<readonly IdempotencyRow[]>;
	/** Writes only when the stored version is the one `row` was read with. */
	update(row: IdempotencyRow): Promise<unknown>;
}

/** Where the answers of the `idempotent` operations of a command are kept, and for how long. */
export interface IdempotencyStore {
	readonly repository: IdempotencyRepository;
	/** The name of the application: others may share the table. */
	readonly application: string;
	/** How long an answer is kept, in milliseconds. */
	readonly retentionMs: number;
	/** Waits `ms` before it looks again at a key another call holds; a timer by default. */
	readonly wait?: ((ms: number) => Promise<void>) | undefined;
}

/** What a use case gave, before its transaction commits. */
export interface CallOutcome {
	readonly value: unknown;
	/** The status it chose with `withStatus`. */
	readonly status: number | undefined;
	/** The providers of the transaction; `undefined` without one. */
	readonly transaction: ExecutionScope | undefined;
	readonly logger: ILogger | undefined;
}

const stores = new WeakMap<object, IdempotencyStore>();

/**
 * Gives `command` where the answers of its `idempotent` operations are kept.
 * Before `verifyCommand`: its provider must be that of the transaction. @internal
 */
export function bindIdempotency(
	command: object,
	store: IdempotencyStore,
): void {
	stores.set(command, store);
}

/** What `bindIdempotency` gave `command`, if an application bound it. @internal */
export function boundIdempotency(
	command: object,
): IdempotencyStore | undefined {
	return stores.get(command);
}
