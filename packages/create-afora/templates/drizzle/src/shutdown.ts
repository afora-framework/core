/**
 * Ends the process when the platform asks it to (SIGTERM, or Ctrl-C): `close`
 * stops taking requests and resolves once the open ones ended, `stop` then
 * stops the application, and the process exits. After `timeoutMs` it exits
 * anyway, with code 1: keep it under the grace period of the platform.
 */
export function shutdownOn(
	close: () => unknown,
	stop: () => unknown,
	timeoutMs = Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10_000,
): void {
	let stopping = false;
	const shutdown = async () => {
		if (stopping) return;
		stopping = true;
		setTimeout(() => process.exit(1), timeoutMs).unref();
		try {
			await close();
			await stop();
		} catch (error) {
			console.error(error);
			process.exit(1);
		}
		process.exit(0);
	};
	process.on("SIGTERM", shutdown);
	process.on("SIGINT", shutdown);
}
