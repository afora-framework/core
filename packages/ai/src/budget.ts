/** The limits per caller of a model, and where their counts live. */
import { type EntityDuration, Forbidden } from "@afora/core";
import {
	InvalidModelDeclaration,
	ModelAborted,
	ModelLimitReached,
} from "./exceptions";
import type {
	ModelBudget,
	ModelCaller,
	ModelCallerLimit,
	ModelCallerLimits,
	ModelLimitPer,
	ModelReply,
	ModelRequest,
} from "./types";

const SOURCE = "modelOf";
const UNITS: Readonly<Record<string, number>> = {
	days: 86_400_000,
	hours: 3_600_000,
	minutes: 60_000,
	seconds: 1000,
};
const SHORTEST = 1000;
/** A year with a day to spare, as the `limits` of a use case. */
const LONGEST = 366 * 86_400_000;
const SWEEP = 60_000;
/** Latin-1 characters taken as one token, before the provider says. */
const PER_TOKEN = 3;
const KINDS = ["calls", "tokens"] as const;

/**
 * A budget in the memory of this process: the default one, shared by every
 * model that declares `limits` and gives no `budget`. Several instances of an
 * application each count on their own, so give them a shared one instead. A
 * window starts at its first reserve.
 *
 * @experimental
 */
export function memoryModelBudget(): ModelBudget {
	const windows = new Map<string, { used: number; resetsAt: number }>();
	let sweepAt = 0;
	const openOf = (key: string, now: number) => {
		const window = windows.get(key);
		return window !== undefined && window.resetsAt > now ? window : undefined;
	};
	return Object.freeze({
		// Nothing is awaited between the read and the write: atomic.
		async reserve(key: string, amount: number, windowMs: number, max: number) {
			const now = Date.now();
			if (now >= sweepAt) {
				for (const [held, { resetsAt }] of windows) {
					if (resetsAt <= now) windows.delete(held);
				}
				sweepAt = now + SWEEP;
			}
			const open = openOf(key, now);
			const window = open ?? { used: 0, resetsAt: now + windowMs };
			const ok = window.used + amount <= max;
			if (ok) {
				window.used += amount;
				windows.set(key, window);
			}
			return { ok, resetsAt: window.resetsAt };
		},
		async settle(key: string, resetsAt: number, delta: number) {
			const window = openOf(key, Date.now());
			// A window that ends at another time did not take the reserve.
			if (window?.resetsAt !== resetsAt) return;
			window.used = Math.max(0, window.used + delta);
		},
	});
}

let ofProcess: ModelBudget | undefined;

/** A limit of a declaration, checked. */
interface Limit {
	readonly kind: (typeof KINDS)[number];
	readonly max: number;
	readonly windowMs: number;
	readonly paths: readonly ModelLimitPer[];
}

const refused = (reason: string) =>
	new InvalidModelDeclaration({ source: SOURCE, details: { reason } });

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function windowMsOf(window: unknown): number | undefined {
	if (!isObject(window)) return undefined;
	let total = 0;
	for (const [unit, amount] of Object.entries(window as EntityDuration)) {
		const size = Object.hasOwn(UNITS, unit) ? UNITS[unit] : undefined;
		if (size === undefined || !(Number.isFinite(amount) && amount > 0)) {
			return undefined;
		}
		total += amount * size;
	}
	return total >= SHORTEST && total <= LONGEST ? total : undefined;
}

const isPer = (path: unknown): path is ModelLimitPer =>
	path === "subject" ||
	(typeof path === "string" && /^context\.[^.]+$/.test(path));

function limitOf(kind: Limit["kind"], given: ModelCallerLimit): Limit {
	const { max, per, window } = given ?? {};
	const paths: readonly unknown[] = Array.isArray(per) ? per : [per];
	const windowMs = windowMsOf(window);
	if (!Number.isSafeInteger(max) || max <= 0) {
		throw refused(
			`Expected \`limits.${kind}.max\` to be a whole number above 0.`,
		);
	}
	if (paths.length === 0 || !paths.every(isPer)) {
		throw refused(
			`Expected \`limits.${kind}.per\` to be "subject", "context.<key>" or a list of them.`,
		);
	}
	if (windowMs === undefined) {
		throw refused(
			`Expected \`limits.${kind}.window\` to be a duration from 1 second to 366 days.`,
		);
	}
	return { kind, max, windowMs, paths };
}

/** What `values` of a caller are counted under: nothing of them but a digest. */
async function keyOf(
	name: string,
	{ kind, windowMs, paths }: Limit,
	values: readonly string[],
): Promise<string> {
	// JSON keeps each part apart, whatever it holds.
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(
			JSON.stringify(["ai", name, kind, windowMs, paths, values]),
		),
	);
	const hex = [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	return `ai:${name}:${kind}:${hex}`;
}

/** The values `path` has for `caller`; `Forbidden` when it has none. */
function valuesOf(caller: ModelCaller, path: ModelLimitPer): string[] {
	const value =
		path === "subject"
			? caller.principal?.subject
			: isObject(caller.context) &&
					Object.hasOwn(caller.context, path.slice("context.".length))
				? caller.context[path.slice("context.".length)]
				: undefined;
	if (
		!(typeof value === "string" && value.trim() !== "") &&
		!(typeof value === "number" && Number.isFinite(value))
	) {
		// Never counted with others.
		throw new Forbidden({ source: SOURCE, details: { reason: "limit" } });
	}
	// Two issuers may name two people the same.
	return path === "subject"
		? [String(value), String(caller.principal?.claims?.iss ?? "none")]
		: [String(value)];
}

/**
 * An estimate of the input tokens of `request`, before the provider says.
 * Other writings, such as CJK, spend about a token each.
 */
const inputOf = <Entry>({
	system,
	messages,
	tools,
	schema,
}: ModelRequest<Entry>) => {
	let narrow = 0;
	let wide = 0;
	for (const character of JSON.stringify([system, messages, tools, schema])) {
		if ((character.codePointAt(0) as number) > 0xff) wide++;
		else narrow++;
	}
	return wide + Math.ceil(narrow / PER_TOKEN);
};

/**
 * Sends one request under the limits of a caller: it reserves before `send`
 * and settles with the usage of the reply after it. `admitted` runs once the
 * limits let the request through, before `send`: one that fails sends nothing
 * and reserves nothing.
 */
export type Meter = <Entry>(
	request: ModelRequest<Entry>,
	send: () => Promise<ModelReply>,
	admitted?: () => Promise<void>,
) => Promise<ModelReply>;

/**
 * An option of `stream` for the formulas of this package, outside of its
 * type: the `admitted` of each request. A `ModelService` written by hand does
 * not read it.
 */
export const Admitted = Symbol("afora.ai.admitted");

/** The meter of the calls of one call of a model: its keys are made once. */
export type MeterOf = () => Promise<Meter>;

const unmetered: Meter = async (_, send, admitted) => {
	await admitted?.();
	return send();
};

/**
 * The meter of a declaration.
 *
 * @throws {@link InvalidModelDeclaration} for a limit that cannot hold, for
 * limits without the `scope` of the caller, or a budget that is none.
 */
export function meterOf(
	name: string,
	limits: ModelCallerLimits | undefined,
	budget: ModelBudget | undefined,
	scope: ModelCaller | undefined,
): MeterOf {
	if (limits === undefined) return async () => unmetered;
	if (
		!isObject(limits) ||
		Object.keys(limits).length === 0 ||
		Object.keys(limits).some((key) => !KINDS.includes(key as "calls"))
	) {
		throw refused("Expected `limits` to hold calls, tokens or both.");
	}
	const declared = KINDS.filter((kind) => kind in limits).map((kind) =>
		limitOf(kind, limits[kind] as ModelCallerLimit),
	);
	if (!isObject(scope)) {
		throw refused(
			"`limits` need `scope`, the scope of the service: it says who calls.",
		);
	}
	ofProcess ??= memoryModelBudget();
	const store = budget ?? ofProcess;
	if (
		typeof store?.reserve !== "function" ||
		typeof store.settle !== "function"
	) {
		throw refused("Expected `budget` to have `reserve` and `settle`.");
	}

	/** A settle that fails leaves the reserve until the window ends. */
	const settle = async (key: string, resetsAt: number, delta: number) => {
		if (delta === 0) return;
		try {
			await store.settle(key, resetsAt, delta);
		} catch {}
	};

	return async () => {
		const keyed = await Promise.all(
			declared.map(async (limit) => ({
				...limit,
				key: await keyOf(
					name,
					limit,
					limit.paths.flatMap((path) => valuesOf(scope, path)),
				),
			})),
		);
		return async (request, send, admitted) => {
			const taken: {
				kind: Limit["kind"];
				key: string;
				resetsAt: number;
				amount: number;
			}[] = [];
			try {
				for (const { kind, key, max, windowMs } of keyed) {
					const amount =
						kind === "calls" ? 1 : inputOf(request) + request.maxTokens;
					const given = await store.reserve(key, amount, windowMs, max);
					// Compared as it is: anything but `true` refuses.
					if (given.ok !== true) {
						const { resetsAt } = given;
						const left = resetsAt - Date.now();
						throw new ModelLimitReached({
							source: SOURCE,
							details: {
								limit: kind,
								resetsAt,
								retryAfter: Math.max(
									1,
									Math.ceil((Number.isFinite(left) ? left : windowMs) / 1000),
								),
							},
						});
					}
					taken.push({ kind, key, resetsAt: given.resetsAt, amount });
				}
				await admitted?.();
				if (request.signal?.aborted) {
					throw new ModelAborted({ source: SOURCE });
				}
			} catch (error) {
				// Nothing was sent: nothing was spent.
				for (const { key, resetsAt, amount } of taken) {
					await settle(key, resetsAt, -amount);
				}
				throw error;
			}
			// From here, without a reply, nobody knows what was spent: it stays.
			const reply = await send();
			const { inputTokens, outputTokens } = reply.usage;
			// An answer that cost no output tokens is one whose usage is unknown.
			const uncounted =
				outputTokens === 0 && (reply.text !== "" || reply.toolCalls.length > 0);
			for (const { kind, key, resetsAt, amount } of taken) {
				if (kind === "tokens") {
					const delta = inputTokens + outputTokens - amount;
					await settle(key, resetsAt, uncounted ? Math.max(0, delta) : delta);
				}
			}
			return reply;
		};
	};
}
