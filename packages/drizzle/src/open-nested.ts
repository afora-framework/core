import { InvalidRepositoryDeclaration } from "@afora/core";

/** The error of what uses a transaction after its end. */
export const hasEnded = () =>
	new InvalidRepositoryDeclaration({
		source: "drizzle",
		details: {
			reason: "The transaction has ended; its provider cannot be used.",
		},
	});

/** A transaction nested in another, while it is open. */
interface Nested {
	/** Rejects it with `error`, whatever its work is doing. */
	stop(error: unknown): void;
	/** Settles once it committed or rolled back; never rejects. */
	readonly closed: Promise<void>;
}

/** The transactions open in one: none may outlive it, as they share its connection. */
export interface OpenNested {
	add(nested: Nested): void;
	/** Stops the ones still open, and waits for them to roll back. */
	end(error: unknown): Promise<void>;
}

const nothing = (): void => {};

export function openNested(): OpenNested {
	const open = new Set<Nested>();
	return {
		add(nested) {
			open.add(nested);
			nested.closed.then(() => open.delete(nested));
		},
		async end(error) {
			for (const nested of open) nested.stop(error);
			await Promise.all([...open].map(({ closed }) => closed));
		},
	};
}

/**
 * Runs `transaction` as one nested in the transaction of `outer`, if any:
 * `stopped` rejects when that one ends first.
 */
export async function runNested<Result>(
	outer: OpenNested | undefined,
	transaction: (stopped: Promise<never>) => Promise<Result>,
): Promise<Result> {
	const stopped = Promise.withResolvers<never>();
	const closed = Promise.withResolvers<void>();
	// It rejects while nothing waits for it, when the transaction is closing.
	stopped.promise.catch(nothing);
	outer?.add({ stop: stopped.reject, closed: closed.promise });
	try {
		return await transaction(stopped.promise);
	} finally {
		closed.resolve();
	}
}
