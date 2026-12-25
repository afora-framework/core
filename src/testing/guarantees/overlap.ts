import { recordNameOf } from "../../core/record/name";
import { inheritProviderDescription } from "../../core/repository/provider";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { wrapProvider } from "../../core/repository/wrap";
import type { GuaranteeCall, GuaranteeWorld } from "./types";

/** How long callers wait since the last one came: one that never comes is not part of a race. */
const PATIENCE = 2_000;

const READS: readonly string[] = ["findOne", "findMany", "count"];

/** A place where calls had to meet: why they did not, once the check ended. */
type Meeting = () => string | undefined;

/** `inner`, with `around` for each operation and for the start of a transaction. */
function watched(
	inner: IRepositoryProvider,
	around: (
		call: GuaranteeCall,
		next: () => Promise<unknown>,
	) => Promise<unknown>,
): IRepositoryProvider {
	const wrapped = wrapProvider(inner, {
		around: async ({ operation, context, args }, next) => {
			const entity =
				operation === "migrate" ? "" : recordNameOf(context.entity);
			return (await around({ operation, entity, args }, next)) as never;
		},
	});
	const { transaction } = wrapped;
	if (!transaction) return wrapped;
	const run = (...args: Parameters<typeof transaction>) =>
		around({ operation: "transaction", entity: "", args: [] }, () =>
			transaction.apply(wrapped, args),
		);
	const provider = Object.freeze(
		Object.defineProperties(
			{},
			{
				...Object.getOwnPropertyDescriptors(wrapped),
				transaction: { value: run, enumerable: true },
			},
		),
	) as IRepositoryProvider;
	inheritProviderDescription(inner, provider);
	return provider;
}

/**
 * What a check runs in, and why its calls did not overlap, once it ended. The
 * careless variant makes its callers meet by itself: here it gets the provider
 * as it is. @internal
 */
export function worldOf(
	provider: IRepositoryProvider,
	callers: number,
	careless: boolean,
): { readonly world: GuaranteeWorld; alone(): string | undefined } {
	const meetings: Meeting[] = [];

	const gate = (expected: number) => {
		const { promise, resolve } = Promise.withResolvers<void>();
		let arrived = 0;
		let open = false;
		let early = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const opens = () => {
			open = true;
			clearTimeout(timer);
			resolve();
		};
		meetings.push(() => {
			if (early) return "One of them wrote before all had read.";
			return arrived < expected
				? `Of ${expected} callers, ${arrived} met.`
				: undefined;
		});
		return {
			isOpen: () => open,
			/** Something was written while the others were awaited. */
			wrote: () => {
				early ||= arrived > 0 && !open;
			},
			arrive: async () => {
				if (open) return;
				arrived += 1;
				if (arrived === expected) opens();
				else {
					clearTimeout(timer);
					timer = setTimeout(opens, PATIENCE);
				}
				await promise;
			},
		};
	};

	const world: GuaranteeWorld = {
		provider,
		callers,
		careless,
		meet: (expected = callers) =>
			careless ? async () => {} : gate(expected).arrive,
		crowd: (on, { callers: expected = callers, over = provider } = {}) => {
			if (careless) return over;
			const { arrive, isOpen, wrote } = gate(expected);
			const entities = new Set<string>();
			return watched(over, async (call, next) => {
				if (isOpen()) return next();
				if (READS.includes(call.operation)) {
					const result = await next();
					if (on({ ...call, result })) {
						entities.add(call.entity);
						await arrive();
					}
					return result;
				}
				if (on(call)) {
					entities.add(call.entity);
					await arrive();
				} else if (entities.has(call.entity)) wrote();
				return next();
			});
		},
		between: (on, act) => {
			if (careless) return provider;
			let acted = false;
			let ended = false;
			meetings.push(() =>
				ended ? undefined : "Nothing ran between the read and the write.",
			);
			return watched(provider, async (call, next) => {
				if (!acted && !READS.includes(call.operation) && on(call)) {
					acted = true;
					await act();
					ended = true;
				}
				return next();
			});
		},
	};
	return {
		world,
		alone: () => {
			if (meetings.length === 0) return "It has no place where they meet.";
			return meetings.map((why) => why()).find((why) => why !== undefined);
		},
	};
}
