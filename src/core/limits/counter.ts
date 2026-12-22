import { currentTime } from "../clock";
import { activeRuntime, DefaultCounterKey } from "../runtime-scope";
import type { LimitCounter } from "./types/counter.interface";

/** What {@link memoryCounter} takes. */
export interface MemoryCounterOptions {
	/**
	 * How many keys it holds at once. Past it, the keys with the lowest counts
	 * are forgotten first, so that a flood of new keys does not lift a block.
	 *
	 * @default 50000
	 */
	readonly maxKeys?: number;
}

const MAX_KEYS = 50_000;
/** How often the windows that ended are forgotten, in milliseconds. */
const SWEEP = 60_000;

interface Window {
	count: number;
	resetsAt: number;
}

/**
 * A counter in the memory of this process: the default one. Several instances
 * each count on their own, so give them a shared counter instead.
 *
 * @throws {TypeError} when `maxKeys` is not a whole number above 0.
 */
export function memoryCounter(
	options: MemoryCounterOptions = {},
): LimitCounter {
	const { maxKeys = MAX_KEYS } = options;
	if (!Number.isInteger(maxKeys) || maxKeys < 1) {
		throw new TypeError("Expected maxKeys to be a whole number above 0.");
	}
	const windows = new Map<string, Window>();
	let sweepAt = 0;

	const sweep = (now: number): void => {
		for (const [key, { resetsAt }] of windows) {
			if (resetsAt <= now) windows.delete(key);
		}
		sweepAt = now + SWEEP;
	};
	/** Makes room for one more key; a tenth at a time, so that a flood does not sort on every call. */
	const makeRoom = (now: number): void => {
		sweep(now);
		if (windows.size < maxKeys) return;
		const kept = Math.min(maxKeys - 1, Math.floor(maxKeys * 0.9));
		const lowest = [...windows].sort(([, a], [, b]) => a.count - b.count);
		for (const [key] of lowest.slice(0, windows.size - kept)) {
			windows.delete(key);
		}
	};
	const openOf = (key: string, now: number): Window | undefined => {
		const window = windows.get(key);
		return window !== undefined && window.resetsAt > now ? window : undefined;
	};

	return Object.freeze({
		add(key: string, windowMs: number) {
			const now = currentTime();
			// The second test is for a clock that went back.
			if (now >= sweepAt || sweepAt - now > SWEEP) sweep(now);
			let window = openOf(key, now);
			if (window === undefined) {
				if (!windows.has(key) && windows.size >= maxKeys) makeRoom(now);
				window = { count: 0, resetsAt: now + windowMs };
				windows.set(key, window);
			}
			window.count++;
			window.resetsAt = Math.min(window.resetsAt, now + windowMs);
			return { count: window.count, resetsAt: window.resetsAt };
		},
		undo(key: string, resetsAt: number) {
			const window = openOf(key, currentTime());
			// A window that ends later is not the one that counted it.
			if (window === undefined || window.resetsAt > resetsAt) return;
			if (window.count > 0) window.count--;
		},
		reset(key: string) {
			windows.delete(key);
		},
	});
}

/** The counter `configure` gave, and the one of the calls no application runs. */
let configured: LimitCounter | undefined;
let ofProcess: LimitCounter | undefined;

/** Replaces the counter of the process; `undefined` restores the default one, empty. @internal */
export function setCounter(counter: LimitCounter | undefined): void {
	configured = counter;
	ofProcess = undefined;
}

/**
 * The counter in use: that of the `withRuntime` or of the application running
 * the call, else the configured one, else one in memory, of that application
 * or of the process. @internal
 */
export function currentCounter(): LimitCounter {
	const runtime = activeRuntime();
	const given =
		runtime?.counter ?? configured ?? runtime?.application?.[DefaultCounterKey];
	if (given !== undefined) return given;
	ofProcess ??= memoryCounter();
	return ofProcess;
}
