import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { GuaranteeBroken } from "../exceptions";
import { faultyProvider, type ProviderFault } from "./faulty-provider";
import type { GuaranteeCall } from "./types";

/** Refuses what is stored, unless `held`. */
export function holds(held: boolean, reason: string): asserts held {
	if (!held)
		throw new GuaranteeBroken({ source: "guarantees", details: { reason } });
}

/** Refuses `found` unless it is `expected`, compared as JSON. */
export function same(what: string, found: unknown, expected: unknown): void {
	const [is, should] = [JSON.stringify(found), JSON.stringify(expected)];
	holds(is === should, `${what}: expected ${should}, found ${is}.`);
}

/** Runs `call` for each caller, all at once, and waits for every one, refused or not. */
export const together = <Result>(
	callers: number,
	call: (caller: number) => Promise<Result>,
): Promise<PromiseSettledResult<Result>[]> =>
	Promise.allSettled(Array.from({ length: callers }, (_, n) => call(n)));

/**
 * Where `callers` wait for one another, once each: what a careless variant
 * has between its read and its write, so that it always loses the race.
 */
export function meeting(callers: number): () => Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	let arrived = 0;
	return () => {
		arrived += 1;
		if (arrived === callers) resolve();
		return promise;
	};
}

/** Where calls meet: one of `operations` of `entity`. */
export const at =
	(entity: string, ...operations: GuaranteeCall["operation"][]) =>
	(call: GuaranteeCall): boolean =>
		call.entity === entity && operations.includes(call.operation);

/** Where calls meet: a `findOne` of `entity` that found it. */
export const found = (entity: string) => (call: GuaranteeCall) =>
	at(entity, "findOne")(call) && Boolean(call.result);

/** Where calls meet: the start of a transaction. A store that runs one at a time has nothing later they could share. */
export const opening = ({ operation }: GuaranteeCall): boolean =>
	operation === "transaction";

/** The queues a worker of the checks looks at, both at once. */
export const QUEUES = ["default", "events"] as const;

/** Where workers meet: what each one has read of the deliveries that wait, in each of `QUEUES`. */
export const looking = (call: GuaranteeCall): boolean => {
	const { where } = (call.args[0] ?? {}) as { where?: { status?: unknown } };
	return at("Delivery", "findMany")(call) && where?.status === "pending";
};

/** What each call gave. One that was refused stops the check with its error. */
export function succeeded<Result>(
	results: readonly PromiseSettledResult<Result>[],
): Result[] {
	return results.map((result) => {
		if (result.status === "rejected") throw result.reason;
		return result.value;
	});
}

/** Only the refusals named in `expected` are part of a check: any other error stops it. */
export function refusedOnlyBy(
	results: readonly PromiseSettledResult<unknown>[],
	...expected: string[]
): void {
	for (const result of results) {
		if (result.status !== "rejected") continue;
		if (!expected.includes(String(result.reason?.name))) throw result.reason;
	}
}

/**
 * Runs `call` in a process over `provider` that has `fault`, and waits until
 * it happened. A call that ends without it stops the check: it would try
 * nothing.
 */
export async function interrupted(
	provider: IRepositoryProvider,
	fault: ProviderFault,
	call: (provider: IRepositoryProvider) => Promise<unknown>,
): Promise<void> {
	const faulty = faultyProvider(provider, fault);
	const ended = call(faulty.provider).then(
		() => undefined,
		(error: unknown) => error,
	);
	const happened = await Promise.race([
		faulty.happened.then(() => true),
		// What the fault rejects may settle in the same turn it is told.
		ended.then(() => new Promise((resolve) => setTimeout(resolve, 0))),
	]);
	if (happened) return;
	throw new Error("The call ended and the fault did not happen.", {
		cause: await ended,
	});
}
