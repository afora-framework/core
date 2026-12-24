import { currentTime } from "../clock";
import { Exception } from "../exception/exception";
import { InvalidRepositoryData } from "../repository/exceptions";
import type { DeliveryStatus } from "./types/delivery.interface";
import type { DeliveryRepository, DeliveryRow } from "./types/engine.interface";

/** A queue no row is in, to ask whether the store answers. */
const NO_QUEUE = "00000000-0000-7000-8000-000000000000";
/** How long the unreadable rows in front of a queue are left alone, for each `PAGE` of them. */
const LEFT_ALONE = 60_000;
const PAGE = 50;
/** The most unreadable rows one read goes past, in case a provider ignores `offset`. */
const MAX_UNREADABLE = 10_000;

/** A stored row that could not be read. */
export interface UnreadableDelivery {
	readonly error: unknown;
	/** Its id, when the provider gave the row and only the entity refused it. */
	readonly id: string | undefined;
}

/** What to read of a queue. */
interface DeliveryRead {
	readonly queue: string;
	readonly status: DeliveryStatus;
	/** How many readable rows are enough. */
	readonly count: number;
	/** Whether `row` is past those wanted, so that none after it matters. */
	readonly passed: (row: DeliveryRow) => boolean;
	readonly halted: () => boolean;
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
 * Reads the queues of `repository`, past the rows that cannot be read. One of
 * those fails the whole read it is in, so the read is made smaller until that
 * row is alone, told to `report`, and then goes on after it. Those in front of
 * a queue are left alone for a while: as long as the last of them cannot be
 * read, a read starts after them. @internal
 */
export function deliveryReaderOf(
	repository: DeliveryRepository,
	report: (
		queue: string,
		status: DeliveryStatus,
		row: UnreadableDelivery,
	) => void,
) {
	/**
	 * How many unreadable rows are in front, the id of the last one when it is
	 * known, and until when they are left alone.
	 */
	const fronts = new Map<
		string,
		{
			readonly size: number;
			readonly last: string | undefined;
			readonly until: number;
		}
	>();

	/** Whether `error` is of a row and not of the store, which then answers. */
	const isOfRow = async (error: unknown): Promise<boolean> => {
		if (error instanceof Exception && error.is(InvalidRepositoryData)) {
			return true;
		}
		try {
			await repository.findMany({
				where: { queue: NO_QUEUE, status: "pending" },
				orderBy: [{ key: "dueAt" }],
				limit: 1,
			});
			return true;
		} catch {
			return false;
		}
	};

	return {
		/**
		 * Whether the row `id` is what made `error`: it cannot be read, though
		 * the store answers.
		 */
		async isUnreadable(id: string, error: unknown): Promise<boolean> {
			if (error instanceof Exception && error.is(InvalidRepositoryData)) {
				return true;
			}
			try {
				await repository.findById(id);
				return false;
			} catch (again) {
				return isOfRow(again);
			}
		},

		/** The oldest readable rows, by `dueAt`. Rejects when the store fails. */
		async read({
			queue,
			status,
			count,
			passed,
			halted,
		}: DeliveryRead): Promise<readonly DeliveryRow[]> {
			const page = (offset: number, limit: number, from = repository) =>
				from.findMany({
					where: { queue, status },
					orderBy: [{ key: "dueAt" }],
					limit,
					...(offset === 0 ? {} : { offset }),
				});
			const key = `${status} ${queue}`;
			const now = currentTime();
			const known = fronts.get(key);
			let front = known;
			if (known !== undefined) {
				if (known.until <= now) front = undefined;
				else {
					// The rows moved when the last one is read now, gone or another:
					// then they are all looked at again.
					let id: string | undefined;
					const from = watched(repository, ([row]) => {
						if (typeof row?.id === "string") id = row.id;
					});
					try {
						await page(known.size - 1, 1, from);
						front = undefined;
					} catch (error) {
						if (!(await isOfRow(error))) throw error;
						if (id !== known.last) front = undefined;
					}
				}
			}
			// By id: a row may move between two reads, and come twice.
			const rows = new Map<string, DeliveryRow>();
			let offset = front?.size ?? 0;
			let leading = offset;
			let lastLeading = front?.last;
			let unreadable = 0;
			let size = count;
			while (rows.size < count && !halted()) {
				let id: string | undefined;
				const from =
					size === 1
						? watched(repository, ([row]) => {
								if (typeof row?.id === "string") id = row.id;
							})
						: repository;
				try {
					const found = await page(offset, size, from);
					for (const row of found) rows.set(row.id, row);
					const last = found.at(-1);
					if (last === undefined || found.length < size || passed(last)) break;
					offset += size;
					size = Math.min(size * 2, count);
				} catch (error) {
					if (!(await isOfRow(error))) throw error;
					if (size > 1) {
						size = Math.ceil(size / 2);
						continue;
					}
					if (++unreadable > MAX_UNREADABLE) throw error;
					report(queue, status, { error, id });
					offset++;
					if (rows.size === 0) {
						leading++;
						lastLeading = id;
					}
				}
			}
			if (leading === 0) fronts.delete(key);
			else {
				fronts.set(key, {
					size: leading,
					last: lastLeading,
					until: front?.until ?? now + LEFT_ALONE * Math.ceil(leading / PAGE),
				});
			}
			return [...rows.values()];
		},
	};
}
