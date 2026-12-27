import type { LiveLink, LiveLinkRequest } from "./types/live.interface";

/** The longest wait before another connection. */
const MAX_RETRY_MS = 30_000;
/** A connection that held this long was a good one: the waits start again. */
const STEADY_MS = 10_000;

interface Follow<Answer>
	extends Omit<LiveLinkRequest, "signal" | "ready" | "changed"> {
	readonly link: LiveLink;
	readonly signal: AbortSignal | undefined;
	/** The normal call. */
	readonly read: (signal: AbortSignal) => Promise<Answer>;
	/** The error a call raises for a problem the server answered with. */
	readonly refusedBy: (problem: unknown) => unknown;
	/** The error a call raises when its transport fails. */
	readonly failedBy: (cause: unknown) => unknown;
	/** Whether a call that failed so may answer when made again. */
	readonly mayPass: (error: unknown) => boolean;
}

/** Whether a server that answered with `problem` may answer otherwise later. */
const isPassing = (problem: { readonly status?: number }): boolean =>
	problem.status !== undefined &&
	(problem.status >= 500 || problem.status === 429);

/**
 * The answers of a live query: read once the server follows it, and again
 * each time it says that the answer changed or the connection was made again.
 * Changes that come while an answer is read or used give one more. It ends
 * when `signal` is aborted or the reader stops, and throws what a call would
 * when the query is refused.
 */
export async function* answersOf<Answer>({
	link,
	signal,
	read,
	refusedBy,
	failedBy,
	mayPass,
	...request
}: Follow<Answer>): AsyncGenerator<Answer, void, undefined> {
	const over = new AbortController();
	let wake = () => {};
	let stale = false;
	let failure: { readonly error: unknown } | undefined;
	const stop = () => {
		over.abort();
		wake();
	};
	const changed = () => {
		stale = true;
		wake();
	};
	const wait = (ms: number) =>
		new Promise<void>((resolve) => {
			const done = () => {
				clearTimeout(timer);
				over.signal.removeEventListener("abort", done);
				resolve();
			};
			const timer = setTimeout(done, ms);
			over.signal.addEventListener("abort", done);
			if (over.signal.aborted) done();
		});
	const retryMs = link.retryMs ?? 1000;
	/** Between half and the whole of the wait, so that clients do not come back together. */
	const backoff = (failures: number) =>
		wait(
			Math.min(retryMs * 2 ** Math.min(failures, 10), MAX_RETRY_MS) *
				(0.5 + Math.random() / 2),
		);

	const connect = async () => {
		let failures = 0;
		let known = false;
		while (!over.signal.aborted) {
			let since: number | undefined;
			let error: { readonly error: unknown } | undefined;
			try {
				const problem = await link.follow({
					...request,
					signal: over.signal,
					ready() {
						known = true;
						since ??= performance.now();
						changed();
					},
					changed,
				});
				if (problem) {
					error = { error: refusedBy(problem) };
					if (!isPassing(problem)) known = false;
				}
			} catch (cause) {
				error = { error: failedBy(cause) };
			}
			if (over.signal.aborted) return;
			if (error && !known) {
				failure = error;
				return wake();
			}
			if (since !== undefined && performance.now() - since > STEADY_MS)
				failures = 0;
			await backoff(failures++);
		}
	};

	signal?.addEventListener("abort", stop);
	if (signal?.aborted) stop();
	try {
		void connect();
		let answered = false;
		let failures = 0;
		for (;;) {
			while (!stale && !failure && !over.signal.aborted) {
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
			}
			if (over.signal.aborted) return;
			if (failure) throw failure.error;
			stale = false;
			let answer: Answer;
			try {
				answer = await read(over.signal);
			} catch (error) {
				if (over.signal.aborted) return;
				if (!answered || !mayPass(error)) throw error;
				await backoff(failures++);
				stale = true;
				continue;
			}
			answered = true;
			failures = 0;
			yield answer;
		}
	} finally {
		signal?.removeEventListener("abort", stop);
		stop();
	}
}
