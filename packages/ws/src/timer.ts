/** The longest wait a timer takes. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** A timer that does not keep the process running, and what stops it. */
export function after(ms: number, run: () => void): () => void {
	const timer = setTimeout(run, ms);
	(timer as { unref?: () => void }).unref?.();
	return () => clearTimeout(timer);
}
