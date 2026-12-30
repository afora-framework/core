/**
 * Ends the process when the platform asks it to (SIGTERM, or Ctrl-C): the
 * server stops taking requests and the open ones end, then the application
 * stops and the process exits. Open requests get part of the time; after it
 * their connections are closed, so the application always gets to stop. After
 * the whole time the process calls `onGiveUp` and exits anyway, with code 1:
 * keep it under the grace period of the platform.
 */
import type { Server } from "node:http";

/** A server that can be closed. */
export interface Closable {
	/** Stops taking requests; resolves once the open ones ended. */
	close(): Promise<unknown>;
	/** Closes every connection, whatever it is doing. */
	force(): unknown;
}

/** The part of the time the open requests get before their connections are closed. */
const REQUESTS = 0.6;

export const bunServer = (server: {
	stop(force?: boolean): unknown;
}): Closable => ({
	close: async () => server.stop(),
	force: () => server.stop(true),
});

export function nodeServer(server: Server): Closable {
	return {
		close: () =>
			new Promise<void>((resolve, reject) => {
				// A client that keeps sending would keep its connection open.
				server.prependListener("request", (_, response) => {
					response.setHeader("connection", "close");
				});
				const idle = setInterval(() => server.closeIdleConnections(), 50);
				server.close((error) => {
					clearInterval(idle);
					if (error) reject(error);
					else resolve();
				});
			}),
		force: () => server.closeAllConnections(),
	};
}

/**
 * Listens for the signals, and gives what says which server to close and how
 * to stop the application. Call it before the application starts: a signal
 * that arrives meanwhile is kept until then.
 */
export function onStopSignal(
	timeoutMs = Number(process.env.SHUTDOWN_TIMEOUT_MS) || 9000,
	onGiveUp: () => void = () => {},
): (server: Closable, stop: () => unknown) => void {
	let signalled = false;
	let shutdown: (() => Promise<void>) | undefined;
	const signal = () => {
		if (signalled) return;
		signalled = true;
		setTimeout(() => {
			onGiveUp();
			process.exit(1);
		}, timeoutMs);
		void shutdown?.();
	};
	process.on("SIGTERM", signal);
	process.on("SIGINT", signal);
	return (server, stop) => {
		shutdown = async () => {
			try {
				let timer: ReturnType<typeof setTimeout> | undefined;
				const cut = new Promise<void>((resolve) => {
					timer = setTimeout(() => {
						console.warn("Closing the requests still open.");
						server.force();
						resolve();
					}, timeoutMs * REQUESTS);
				});
				await Promise.race([server.close(), cut]);
				clearTimeout(timer);
				await stop();
			} catch (error) {
				console.error(error);
				process.exit(1);
			}
			process.exit(0);
		};
		if (signalled) void shutdown();
	};
}
