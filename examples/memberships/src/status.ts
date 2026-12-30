// What the status page is made of: per-minute counts from the traces of the
// application, one JSON line each in a file.
import {
	appendFileSync,
	existsSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { type RecentRequest, recentTracer } from "@afora/core/experimental";

/** The upper bounds of the latency buckets, in ms; one more holds the rest. */
export const BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000];

const MINUTE = 60_000;
const RETENTION = 90 * 24 * 60 * MINUTE;

/** Of one operation in one minute: requests, errors, unexpected, latencies. */
export type Count = [
	requests: number,
	errors: number,
	unexpected: number,
	latencies: number[],
];

export interface Line {
	/** The start of the minute, in ms since the epoch. */
	readonly t: number;
	/** The version that ran. */
	readonly v: string;
	/** By operation: the method and the route template. */
	readonly o: Readonly<Record<string, Count>>;
}

const isCount = (value: unknown): boolean =>
	Array.isArray(value) &&
	value.length === 4 &&
	value.slice(0, 3).every(Number.isFinite) &&
	Array.isArray(value[3]) &&
	value[3].every(Number.isFinite);

/** The line `text` holds; `undefined` for one torn by a kill. */
function lineOf(text: string): Line | undefined {
	try {
		const line = JSON.parse(text) as Line;
		return Number.isFinite(line?.t) &&
			typeof line.v === "string" &&
			typeof line.o === "object" &&
			line.o !== null &&
			Object.values(line.o).every(isCount)
			? line
			: undefined;
	} catch {
		return undefined;
	}
}

const linesOf = (file: string): Line[] =>
	existsSync(file)
		? readFileSync(file, "utf8")
				.split("\n")
				.flatMap((text) => lineOf(text) ?? [])
		: [];

/** The lines of a status file, without the bad ones. */
export const readStatus = async (file: string): Promise<Line[]> =>
	linesOf(file);

/**
 * Keeps, of each request of the API, the method, the route template, whether it
 * failed and how long it took. Nothing else of a request is read: no address,
 * header, body, id or message.
 */
export function statusOf({ now = Date.now }: { now?: () => number } = {}) {
	const minute = () => Math.floor(now() / MINUTE) * MINUTE;
	let file: string | undefined;
	let version = "";
	let current = 0;
	let counts: Record<string, Count> = {};
	let timer: ReturnType<typeof setInterval> | undefined;

	const write = () => {
		if (file === undefined) return;
		const line: Line = { t: current, v: version, o: counts };
		try {
			appendFileSync(file, `${JSON.stringify(line)}\n`);
		} catch {
			// A full disk must not stop the application: the minute counts as down.
			console.warn("The status file cannot be written.");
		}
		counts = {};
	};

	/** Writes the minute that ended, if one did. */
	const roll = () => {
		if (file === undefined || minute() === current) return;
		write();
		current = minute();
	};

	const count = ({ attributes, status, ms = 0 }: RecentRequest) => {
		// The probes of the platform and the socket are not requests of a user.
		if (attributes["afora.output"] !== "Api") return;
		const method = attributes["http.request.method"];
		const route = attributes["http.route"];
		if (typeof method !== "string" || typeof route !== "string") return;
		roll();
		const name = `${method} ${route}`;
		counts[name] ??= [0, 0, 0, new Array(BUCKETS.length + 1).fill(0)];
		const found = counts[name];
		found[0] += 1;
		if (status === "error") found[1] += 1;
		if (attributes["afora.exception.unexpected"] === true) found[2] += 1;
		const bucket = BUCKETS.findIndex((bound) => ms <= bound);
		const at = bucket === -1 ? BUCKETS.length : bucket;
		found[3][at] = (found[3][at] ?? 0) + 1;
	};

	return {
		tracer: recentTracer({ limit: 1, maxSpans: 1, onRequest: count }),
		/** Drops what is older than 90 days and starts writing to `path`. */
		start(path: string, running: string) {
			const kept = linesOf(path).filter((line) => line.t >= now() - RETENTION);
			// Whole or not at all: a kill here leaves the file as it was.
			writeFileSync(
				`${path}.new`,
				kept.map((line) => `${JSON.stringify(line)}\n`).join(""),
			);
			renameSync(`${path}.new`, path);
			file = path;
			version = running;
			current = minute();
			counts = {};
			timer = setInterval(roll, 1000);
		},
		roll,
		/** Writes the minute that is running and stops. */
		stop() {
			clearInterval(timer);
			roll();
			write();
			file = undefined;
		},
	};
}

/** The status of this process. */
export const status = statusOf();

/** What afora.json names as `trace`: with no `STATUS_FILE`, nothing is traced. */
export const tracer = process.env.STATUS_FILE ? status.tracer : undefined;
