import type { ILogger } from "@afora/core";

/**
 * A crash is told and ends the process, for the platform to start it again.
 * The line names the error and where it was thrown, never its message, which
 * can hold a value.
 */
export function tellCrashes(logger: Pick<ILogger, "error">): void {
	const crash = (error: unknown) => {
		const thrown = error instanceof Error ? error : undefined;
		logger.error("crash", {
			error: thrown?.name ?? typeof error,
			at: thrown?.stack?.match(/^\s+at .+$/gm)?.map((line) => line.trim()),
		});
		process.exit(1);
	};
	process.on("uncaughtException", crash);
	process.on("unhandledRejection", crash);
}
