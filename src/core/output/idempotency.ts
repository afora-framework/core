import type { AnyBlueprint } from "../blueprint/types/blueprint.interface";
import { currentTime } from "../clock";
import {
	boundIdempotency,
	type CallOutcome,
	type IdempotencyRepository,
	type IdempotencyRow,
	type IdempotencyStore,
} from "../command/idempotency";
import { isStale, scopedTo } from "../delivery/write";
import { Exception } from "../exception/exception";
import { writeLog } from "../logger/logger";
import { MAX_VALUE_DEPTH, TOO_DEEP_MESSAGE } from "../parse/depth";
import { RepositoryUniqueViolation } from "../repository/exceptions";
import { runtimeOfRepository } from "../repository/state";
import { withApplicationRuntime } from "../runtime-scope";
import type { ITraceSpan } from "../tracing/tracing";
import {
	type AnyUseCaseResponse,
	respondedWith,
	responseJsonOf,
	servedValueOf,
} from "../use-case/response";
import {
	CallerSpanKey,
	type CallOrigin,
	OriginKey,
	SettleKey,
} from "../use-case/scope";
import { withStatus } from "../use-case/status";
import { invalidUseCaseValue } from "../use-case/use-case";
import {
	IdempotencyKeyInUse,
	IdempotencyKeyReused,
	InvalidIdempotencyKey,
	InvalidOutputStage,
} from "./exceptions";

/** For how long a call holds its key: a process that dies frees it after this. */
const LEASE = 60_000;
/** For how long a call waits for the one that holds its key. */
const WAIT_LIMIT = 10_000;
const FIRST_PAUSE = 25;
const LONGEST_PAUSE = 500;

/** Visible ASCII, so that it goes in a header as it is. */
const KEY = /^[\x21-\x7e]{1,255}$/;
/** The shortest key of a caller nobody authenticated, whom only the key tells apart. */
const ANONYMOUS_KEY_LENGTH = 16;

const encoder = new TextEncoder();

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** The SHA-256 of `value` as JSON, in hexadecimal. @internal */
export const digestOf = (value: unknown): Promise<string> =>
	sha256(encoder.encode(JSON.stringify(value)));

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` as plain data: a record or a date gives its JSON. */
function plainOf(value: unknown): unknown {
	if (typeof value !== "object" || value === null || value instanceof Blob) {
		return value;
	}
	const toJSON = (value as { readonly toJSON?: unknown }).toJSON;
	return typeof toJSON === "function" ? toJSON.call(value) : value;
}

/** `sent` in one form, whatever the order of its keys. A file is its name, type and a digest of its bytes. */
async function canonicalOf(sent: unknown, depth = 0): Promise<unknown> {
	if (depth > MAX_VALUE_DEPTH) throw TOO_DEEP;
	if (sent instanceof Blob) {
		return {
			file: await sha256(new Uint8Array(await sent.arrayBuffer())),
			name: (sent as { readonly name?: string }).name,
			type: sent.type,
		};
	}
	const value = plainOf(sent);
	if (typeof value === "bigint") return String(value);
	if (Array.isArray(value)) {
		const items: unknown[] = [];
		for (const item of value) items.push(await canonicalOf(item, depth + 1));
		return items;
	}
	if (!isObject(value)) return value;
	// Pairs, so that the order is kept for every key, "1" included.
	const entries: [string, unknown][] = [];
	for (const key of Object.keys(value).sort()) {
		if (value[key] === undefined) continue;
		entries.push([key, await canonicalOf(value[key], depth + 1)]);
	}
	return { entries };
}

/** Thrown by the walks below for a value nested deeper than `MAX_VALUE_DEPTH`. */
const TOO_DEEP: object = Object.freeze({});

/** The fingerprint of `parsed`, or the 400 of a value nested too deeply. */
async function boundedFingerprintOf(
	parsed: unknown,
	given: unknown,
	source: string,
	phase: "input" | "context",
): Promise<unknown> {
	try {
		return await fingerprintOf(parsed, given);
	} catch (error) {
		if (error !== TOO_DEEP) throw error;
		return invalidUseCaseValue(
			[{ code: "invalid_value", path: [], source, message: TOO_DEEP_MESSAGE }],
			source,
			phase,
		);
	}
}

const keysOf = (value: Readonly<Record<string, unknown>>) =>
	Object.keys(value)
		.filter((key) => value[key] !== undefined)
		.sort();

/**
 * What tells `parsed` from another input: its values, in one form. Parsing
 * may add a key (the id of a nested entity is new each time), rename one or
 * leave one out. Where the keys of an object are not those of `given`, at any
 * depth, the ones it added are left out and what was sent stands beside the
 * rest: no content that came in is missing.
 */
async function fingerprintOf(
	parsed: unknown,
	given: unknown,
	depth = 0,
): Promise<unknown> {
	if (depth > MAX_VALUE_DEPTH) throw TOO_DEEP;
	const value = plainOf(parsed);
	const sent = plainOf(given);
	if (Array.isArray(value)) {
		if (!Array.isArray(sent) || sent.length !== value.length) {
			return { sent: await canonicalOf(sent, depth) };
		}
		const items: unknown[] = [];
		for (const [index, item] of value.entries()) {
			items.push(await fingerprintOf(item, sent[index], depth + 1));
		}
		return items;
	}
	if (!isObject(value) || value instanceof Blob) {
		// An object that became a value of its own says less than it did.
		return isObject(sent) && !(sent instanceof Blob)
			? { sent: await canonicalOf(sent, depth) }
			: canonicalOf(value, depth);
	}
	if (!isObject(sent)) return { sent: await canonicalOf(sent, depth) };
	const keys = keysOf(value);
	const common = keys.filter((key) => sent[key] !== undefined);
	const entries: [string, unknown][] = [];
	for (const key of common) {
		entries.push([key, await fingerprintOf(value[key], sent[key], depth + 1)]);
	}
	return common.length === keys.length && common.length === keysOf(sent).length
		? { entries }
		: { entries, sent: await canonicalOf(sent, depth) };
}

/** The options of a call as `command.run` takes them, with its key. */
export type KeyedRunOptions =
	| {
			readonly context?: unknown;
			readonly idempotencyKey?: string;
			readonly [OriginKey]?: CallOrigin;
			readonly [CallerSpanKey]?: ITraceSpan;
	  }
	| undefined;

type Run = (
	op: string,
	input: unknown,
	options?: KeyedRunOptions,
) => Promise<unknown>;

/** What {@link idempotentRunOf} needs to know of an operation. */
export interface IdempotentOperation {
	/** The operation id, `"Orders.place"`. */
	readonly id: string;
	readonly command: object;
	readonly input: AnyBlueprint;
	readonly context: AnyBlueprint | undefined;
	readonly response: AnyUseCaseResponse;
	/** The keys of the context that say in which tenant it runs. */
	readonly tenantKeys: readonly string[];
}

/** Who a key belongs to, beside its operation: one caller never sees the answer of another. */
function ownerOf(
	operation: IdempotentOperation,
	options: KeyedRunOptions,
	context: unknown,
): {
	readonly subject: string | null;
	readonly issuer: string | null;
	readonly tenant: readonly (readonly [string, unknown])[];
} {
	const values = isObject(context) ? context : {};
	const principal = options?.[OriginKey]?.principal;
	const issuer = principal?.claims?.iss;
	return {
		subject: principal?.subject ?? null,
		issuer: typeof issuer === "string" ? issuer : null,
		tenant: [...operation.tenantKeys]
			.sort()
			.map((key) => [key, values[key] ?? null] as const),
	};
}

const invalidKey = (source: string, reason: string) =>
	new InvalidIdempotencyKey({ source, details: { reason } });

/** `key` when it can be one; it throws otherwise. */
function checkKey(source: string, key: unknown, anonymous: boolean): string {
	if (typeof key !== "string" || !KEY.test(key)) {
		throw invalidKey(
			source,
			"An idempotency key is 1 to 255 visible ASCII characters, without spaces.",
		);
	}
	if (anonymous && key.length < ANONYMOUS_KEY_LENGTH) {
		throw invalidKey(
			source,
			`The idempotency key of a caller who is not authenticated has ${ANONYMOUS_KEY_LENGTH} characters at least: send a random one, such as a UUID.`,
		);
	}
	return key;
}

const dateOf = (time: number) => new Date(time).toISOString();
const timerWait = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readRow(
	repository: IdempotencyRepository,
	id: string,
): Promise<IdempotencyRow | undefined> {
	const [row] = await repository.findMany({
		where: { id },
		limit: 1,
		withExpired: true,
	});
	return row;
}

/**
 * Takes the key stored as `id`, or gives the answer it holds. One call wins
 * the insert; the others wait for its answer, up to `WAIT_LIMIT`.
 */
async function claim(
	store: IdempotencyStore,
	call: {
		readonly id: string;
		readonly operation: string;
		readonly fingerprint: string;
		readonly claimedBy: string;
	},
): Promise<{ readonly row: IdempotencyRow; readonly own: boolean }> {
	const { repository, retentionMs, wait = timerWait } = store;
	const { id, operation, fingerprint, claimedBy } = call;
	let waited = 0;
	let pause = FIRST_PAUSE;
	const pauseOnce = async () => {
		if (waited >= WAIT_LIMIT) {
			throw new IdempotencyKeyInUse({ source: operation });
		}
		await wait(pause);
		waited += pause;
		pause = Math.min(pause * 2, LONGEST_PAUSE);
	};
	let row: IdempotencyRow | undefined;
	for (;;) {
		const now = currentTime();
		const leaseUntil = dateOf(now + LEASE);
		const keptUntil = dateOf(now + retentionMs);
		if (row === undefined) {
			try {
				const created = await repository.create({
					id,
					operation,
					fingerprint,
					status: "running",
					claimedBy,
					leaseUntil,
					keptUntil,
				});
				return { row: created, own: true };
			} catch (error) {
				if (
					!(error instanceof Exception) ||
					!error.is(RepositoryUniqueViolation)
				) {
					throw error;
				}
			}
			row = await readRow(repository, id);
			// Deleted in between, or not read yet: tried again after a pause.
			if (row === undefined) await pauseOnce();
			continue;
		}
		const isFree = Date.parse(row.keptUntil) <= now;
		if (!isFree && row.fingerprint !== fingerprint) {
			throw new IdempotencyKeyReused({ source: operation });
		}
		if (!isFree && row.status === "done") return { row, own: false };
		if (isFree || Date.parse(row.leaseUntil) <= now) {
			row.change.fingerprint(fingerprint);
			row.change.status("running");
			row.change.claimedBy(claimedBy);
			row.change.leaseUntil(leaseUntil);
			row.change.keptUntil(keptUntil);
			row.change.httpStatus(undefined);
			row.change.answer(undefined);
			try {
				await repository.update(row);
				return { row, own: true };
			} catch (error) {
				// Another call took it first.
				if (!isStale(error)) throw error;
			}
		} else {
			await pauseOnce();
		}
		row = await readRow(repository, id);
	}
}

/** Frees the key of a call that failed, unless its answer was stored or another call holds it. */
async function release(
	repository: IdempotencyRepository,
	id: string,
	claimedBy: string,
): Promise<void> {
	try {
		const row = await readRow(repository, id);
		if (row?.status !== "running" || row.claimedBy !== claimedBy) return;
		row.change.keptUntil(dateOf(currentTime()));
		await repository.update(row);
	} catch {
		// The lease frees it; what the caller gets is why the call failed.
	}
}

/**
 * `run` answering a repeated call once: with a key in its options, the first
 * call runs and what it gives, as a sink sends it, is stored; the next ones
 * get that. The answer is written before the transaction of the call
 * commits, in it, so that both are kept or neither. @internal
 */
export function idempotentRunOf(operation: IdempotentOperation, run: Run): Run {
	const { id: source, command, input: blueprint, response } = operation;
	return async (op, input, options) => {
		if (options?.idempotencyKey === undefined) return run(op, input, options);
		const { idempotencyKey, ...others } = options;
		const key = checkKey(
			source,
			idempotencyKey,
			options[OriginKey]?.principal?.subject === undefined,
		);
		const store = boundIdempotency(command);
		if (store === undefined) {
			throw new InvalidOutputStage({
				source,
				details: {
					reason: `${source} is idempotent: serve it from an application that says where its answers are kept, applicationOf({ idempotency: { repository } }).`,
				},
			});
		}
		// An input or a context that is not valid is the command's to refuse.
		const parsed = blueprint.safeParse(input);
		const context = operation.context?.safeParse(options.context);
		if (parsed.issues || context?.issues) return run(op, input, others);

		const answered = async (): Promise<unknown> => {
			const { subject, issuer, tenant } = ownerOf(
				operation,
				options,
				context?.value,
			);
			const id = await digestOf([
				store.application,
				source,
				issuer,
				subject,
				tenant,
				key,
			]);
			const fingerprint = await digestOf([
				await boundedFingerprintOf(parsed.value, input, source, "input"),
				// What else the answer depends on, and who calls when only it says so.
				await boundedFingerprintOf(
					context?.value,
					options.context,
					source,
					"context",
				),
			]);
			const claimedBy = crypto.randomUUID();
			const { row, own } = await claim(store, {
				id,
				operation: source,
				fingerprint,
				claimedBy,
			});
			if (!own) {
				const body = servedValueOf(JSON.parse(row.answer ?? "null"));
				return row.httpStatus === undefined || row.httpStatus === null
					? body
					: withStatus(row.httpStatus, body as object);
			}
			const settle = async (outcome: CallOutcome) => {
				const { value, status, transaction, logger } = outcome;
				if (transaction === undefined && (status ?? 0) >= 500) {
					// It asks to be tried again, and no change is bound to it.
					await release(store.repository, id, claimedBy);
					return;
				}
				row.change.status("done");
				row.change.httpStatus(status);
				row.change.answer(
					JSON.stringify(responseJsonOf(respondedWith(response, value))) ??
						"null",
				);
				row.change.keptUntil(dateOf(currentTime() + store.retentionMs));
				if (transaction !== undefined) {
					try {
						await scopedTo(store.repository, transaction).update(row);
					} catch (error) {
						// Its lease ended and another call took the key: that one answers.
						if (isStale(error)) throw new IdempotencyKeyInUse({ source });
						throw error;
					}
					return;
				}
				try {
					await store.repository.update(row);
				} catch (error) {
					// The change was made: it is answered, and the key is free once
					// the lease ends. The message may hold a value: only its name.
					writeLog(logger, "warn", "idempotency-not-stored", {
						operation: source,
						error: error instanceof Error ? error.name : "unknown",
					});
				}
			};
			try {
				return await run(op, input, {
					...others,
					[SettleKey]: settle,
				} as never);
			} catch (error) {
				await release(store.repository, id, claimedBy);
				throw error;
			}
		};
		// The clock of the application says when a lease ends.
		const runtime = runtimeOfRepository(store.repository);
		return runtime === undefined
			? answered()
			: withApplicationRuntime(runtime, answered);
	};
}
