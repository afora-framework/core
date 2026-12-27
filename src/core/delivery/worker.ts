/** Waits `ms` on a timer, or until `signal` aborts. */
export function timerWait(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const end = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", end);
			resolve();
		};
		const timer = setTimeout(end, ms);
		signal.addEventListener("abort", end);
	});
}

/** A loop that runs `tick`, waits, and runs it again. */
export interface Worker {
	/** Ends the wait it is in, so that the next tick runs now. */
	wake(): void;
	/** Runs no other tick. */
	stop(): void;
}

/**
 * Runs `tick` every `every` milliseconds until it is stopped, the first time
 * at once. A tick says what went wrong by itself: it does not reject.
 */
export function workerOf(settings: {
	readonly tick: () => Promise<void>;
	readonly every: number;
	readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}): Worker {
	const { tick, every, wait } = settings;
	let stopped = false;
	let nap = new AbortController();
	const run = async () => {
		while (!stopped) {
			// Made before the tick: a wake while it runs shortens the next wait.
			nap = new AbortController();
			const { signal } = nap;
			await tick();
			if (stopped || signal.aborted) continue;
			await Promise.race([
				wait(every, signal),
				new Promise<void>((resolve) => {
					signal.addEventListener("abort", () => resolve(), { once: true });
				}),
			]);
		}
	};
	void run();
	return {
		wake: () => nap.abort(),
		stop: () => {
			stopped = true;
			nap.abort();
		},
	};
}
