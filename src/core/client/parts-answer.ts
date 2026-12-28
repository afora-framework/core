import type { PartsAnswer } from "./types/client.interface";

/** What a call with parts yields, then returns. */
export type PartsSource = (
	signal: AbortSignal,
) => AsyncGenerator<unknown, unknown, undefined>;

const ignore = (): void => {};

/**
 * The parts `source` yields, to iterate once, and `result`, what it returns.
 * It is read as the parts are asked for; `result` asked of a call nothing
 * iterates reads it to the end, keeping the parts. Leaving the loop, or the
 * abort of `signal`, aborts the call. `aborted` is what a call that was left
 * fails with.
 */
export function partsAnswer(
	source: PartsSource,
	signal: AbortSignal | undefined,
	aborted: (cause: unknown) => unknown,
): PartsAnswer<unknown, unknown> {
	const aborter = new AbortController();
	const leave = () => aborter.abort(signal?.reason);
	if (signal?.aborted) leave();
	else signal?.addEventListener("abort", leave);

	const generator = source(aborter.signal);
	const queue: unknown[] = [];
	let settled: { readonly error?: unknown } | undefined;
	let resolve: (value: unknown) => void = ignore;
	let reject: (error: unknown) => void = ignore;
	const result = new Promise<unknown>((done, failed) => {
		resolve = done;
		reject = failed;
	});
	// What fails is told to the iteration too: nobody has to await `result`.
	result.catch(ignore);
	const finish = (outcome: { readonly error?: unknown }) => {
		settled ??= outcome;
		signal?.removeEventListener("abort", leave);
	};

	/** One step of the source at a time. */
	let pumping: Promise<void> | undefined;
	const pull = (): Promise<void> => {
		pumping ??= generator
			.next()
			.then(
				(step) => {
					if (step.done) {
						finish({});
						resolve(step.value);
					} else queue.push(step.value);
				},
				(error: unknown) => {
					finish({ error });
					reject(error);
				},
			)
			.finally(() => {
				pumping = undefined;
			});
		return pumping;
	};
	const drain = async () => {
		while (settled === undefined) await pull();
	};
	// An abort is heard even while nothing is read.
	aborter.signal.addEventListener("abort", () => void pull());

	let iterating = false;
	let left = false;
	const over = { done: true, value: undefined } as const;
	const iterator: AsyncIterableIterator<unknown> = {
		async next() {
			for (;;) {
				if (left) return over;
				if (queue.length > 0) return { done: false, value: queue.shift() };
				if (settled !== undefined) {
					if ("error" in settled) throw settled.error;
					return over;
				}
				await pull();
			}
		},
		async return() {
			left = true;
			queue.length = 0;
			if (settled === undefined) {
				const error = aborted(new DOMException("Left.", "AbortError"));
				finish({ error });
				reject(error);
				aborter.abort();
				// Cancels what it reads, which is not waited for.
				void generator.return(undefined).catch(ignore);
			}
			return over;
		},
		[Symbol.asyncIterator]() {
			return this;
		},
	};
	return Object.freeze({
		[Symbol.asyncIterator]() {
			iterating = true;
			return iterator;
		},
		get result() {
			// A loop that starts in this tick reads the parts itself.
			queueMicrotask(() => {
				if (!iterating) void drain();
			});
			return result;
		},
	});
}
