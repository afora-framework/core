// What a command still does after a call it has already answered: the events
// of a call that was aborted, delivered once its generator closed.

import { type ILogger, writeLog } from "../logger/logger";

const running = new WeakMap<object, Set<Promise<void>>>();

/** Keeps `work`, which does not reject, until it ends. @internal */
export function trackAftermath(command: object, work: Promise<void>): void {
	const works = running.get(command) ?? new Set();
	running.set(command, works.add(work));
	void work.then(() => works.delete(work));
}

/** How long `stop()` waits for them, as it waits for held deliveries. */
const GRACE = 25_000;

/**
 * Waits for what `commands` still do, or says how many are left once the
 * grace is over: a generator that never settles does not hold `stop()`.
 * @internal
 */
export async function settledAftermaths(
	commands: readonly unknown[],
	logger: ILogger | undefined,
): Promise<void> {
	const works = commands.flatMap((command) => [
		...(running.get(command as object) ?? []),
	]);
	if (works.length === 0) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const ended = await Promise.race([
		Promise.all(works).then(() => true),
		new Promise<boolean>((resolve) => {
			timer = setTimeout(resolve, GRACE, false);
		}),
	]);
	clearTimeout(timer);
	if (ended) return;
	writeLog(logger, "warn", "aborted-call-stop-timeout", {
		running: works.length,
	});
}
