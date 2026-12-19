import { Exception } from "../exception/exception";
import { InvalidRepositoryData } from "../repository/exceptions";
import type { DeliveryStatus } from "./types/delivery.interface";
import type { DeliveryRepository, DeliveryRow } from "./types/engine.interface";

/** An id no row has, to ask whether the store answers. */
const NO_ID = "00000000-0000-7000-8000-000000000000";
/** How many rows in a row may fail, with none read, before the read itself is at fault. */
const MAX_STRANGE = 8;

/** A stored row that could not be read. */
export interface UnreadableDelivery {
	readonly error: unknown;
	/** Its id, when the provider gave the row and only the entity refused it. */
	readonly id: string | undefined;
}

/** What a read of a queue gave. */
export interface DeliveryPage {
	readonly rows: readonly DeliveryRow[];
	readonly unreadable: readonly UnreadableDelivery[];
}

/** Whether `error` says that a stored row is not one its entity accepts. @internal */
export function isUnreadable(error: unknown): boolean {
	return error instanceof Exception && error.is(InvalidRepositoryData);
}

/**
 * `repository`, telling `see` the rows its provider gives before the entity
 * reads them; itself when it has no provider to look at.
 */
function watched(
	repository: DeliveryRepository,
	see: (rows: readonly { readonly id?: unknown }[]) => void,
): DeliveryRepository {
	const { provider } = repository as {
		readonly provider?: {
			findMany(...args: unknown[]): Promise<{ readonly id?: unknown }[]>;
		};
	};
	if (provider === undefined) return repository;
	return Object.create(repository, {
		provider: {
			value: Object.create(provider, {
				findMany: {
					value: async (...args: unknown[]) => {
						const rows = await provider.findMany(...args);
						see(rows);
						return rows;
					},
				},
			}),
		},
	}) as DeliveryRepository;
}

/**
 * The first `limit` rows of `queue` in `status`, by `dueAt`. One row that
 * cannot be read fails the whole read, so then it is split until that row is
 * alone, and the others are given. `expected` is how many were unreadable
 * last time: they are the oldest in most cases, so the first split is there.
 * Rejects when the store does not answer. @internal
 */
export async function readDeliveries(
	repository: DeliveryRepository,
	{
		queue,
		status,
		limit,
		expected,
	}: {
		readonly queue: string;
		readonly status: DeliveryStatus;
		readonly limit: number;
		readonly expected: number;
	},
): Promise<DeliveryPage> {
	const page = (offset: number, count: number, from = repository) =>
		from.findMany({
			where: { queue, status },
			orderBy: [{ key: "dueAt" }],
			limit: count,
			...(offset === 0 ? {} : { offset }),
		});
	let first: unknown;
	try {
		return { rows: await page(0, limit), unreadable: [] };
	} catch (error) {
		first = error;
	}
	/** Rejects when `error` is of the store and not of a row. */
	const check = async (error: unknown) => {
		if (!isUnreadable(error)) await repository.findById(NO_ID);
	};
	// By id: a row may move between two reads, and come twice.
	const rows = new Map<string, DeliveryRow>();
	const unreadable: UnreadableDelivery[] = [];

	/** Reads `count` rows from `offset`; `false` once there is nothing after them. */
	const walk = async (
		offset: number,
		count: number,
		split = Math.ceil(count / 2),
	): Promise<boolean> => {
		let id: string | undefined;
		const from =
			count === 1
				? watched(repository, ([row]) => {
						if (typeof row?.id === "string") id = row.id;
					})
				: repository;
		try {
			const found = await page(offset, count, from);
			for (const row of found) rows.set(row.id, row);
			return found.length === count;
		} catch (error) {
			await check(error);
			if (count === 1) {
				unreadable.push({ error, id });
				if (
					rows.size === 0 &&
					unreadable.length >= MAX_STRANGE &&
					!unreadable.some((each) => isUnreadable(each.error))
				) {
					throw first;
				}
				return true;
			}
		}
		return (
			(await walk(offset, split)) && (await walk(offset + split, count - split))
		);
	};

	try {
		await check(first);
	} catch {
		throw first;
	}
	const split =
		expected > 0 && expected < limit ? expected : Math.ceil(limit / 2);
	if (limit === 1) await walk(0, 1);
	else if (await walk(0, split)) await walk(split, limit - split);
	return { rows: [...rows.values()], unreadable };
}
