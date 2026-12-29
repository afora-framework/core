/**
 * Runs `start.start()` once for an isolate, whose module is kept across
 * requests. When it fails, the next call tries again.
 */
export function startOnce(
	start: { start(): unknown } | undefined,
): () => Promise<unknown> | undefined {
	let starting: Promise<unknown> | undefined;
	return () => {
		if (start === undefined) return undefined;
		starting ??= Promise.resolve()
			.then(() => start.start())
			.catch((error: unknown) => {
				starting = undefined;
				throw error;
			});
		return starting;
	};
}
