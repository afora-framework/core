import { currentTime } from "../clock";
import { Exception } from "../exception/exception";
import {
	RepositoryConcurrencyConflict,
	RepositoryDeadlock,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
} from "../repository/exceptions";
import {
	providerOfRepository,
	runtimeOfRepository,
	stateOf,
} from "../repository/state";
import { callProviderOf } from "../repository/tenant";
import type { IRepositoryProvider } from "../repository/types/repository.interface";
import { withApplicationRuntime } from "../runtime-scope";
import { type ITraceSpan, spanIdOf } from "../tracing/tracing";
import {
	type ExecutionScope,
	ScopeKey,
	scopedProvider,
} from "../use-case/scope";
import type {
	DeliveryDraft,
	DeliveryReceipt,
	DeliveryWriter,
} from "./types/delivery.interface";
import type {
	DeliveryRepository,
	DeliveryRow,
	DeliveryRowInput,
} from "./types/engine.interface";

/** `repository` reading and writing through the providers of `scope`. @internal */
/** The times a keyed delivery is inserted before its deadlock is told. */
const DEADLOCK_ATTEMPTS = 5;

export function scopedTo<Repository extends object>(
	repository: Repository,
	scope: ExecutionScope,
): Repository {
	const provider = providerOfRepository(repository);
	return Object.create(repository, {
		[ScopeKey]: { value: scope },
		...(provider === undefined
			? {}
			: {
					provider: {
						value: callProviderOf(stateOf(repository), scope),
					},
				}),
	}) as Repository;
}

/** Whether `error` says that the stored row is not the one that was read. @internal */
export function isStale(error: unknown): boolean {
	return (
		error instanceof Exception &&
		(error.is(RepositoryConcurrencyConflict) ||
			error.is(RepositoryEntityNotFound))
	);
}

/**
 * Lets the delivery `id` run, when it waits for the one before it in its
 * chain; does nothing when it was let go already, or is gone. @internal
 *
 * @returns the delivery, when it was this call that let it go.
 */
export async function openDelivery(
	repository: DeliveryRepository,
	id: string,
): Promise<DeliveryRow | undefined> {
	const row = await repository.findById(id);
	if (row?.status !== "held") return undefined;
	row.change.status("pending");
	try {
		await repository.update(row);
		return row;
	} catch (error) {
		// Only opening changes a held delivery: someone else just did.
		if (isStale(error)) return undefined;
		throw error;
	}
}

/** Creates a delivery with a `key`; gives the one that holds it when there is one. */
async function createOnce(
	repository: DeliveryRepository,
	scope: ExecutionScope | undefined,
	input: DeliveryRowInput & { readonly key: string },
): Promise<{ readonly row: DeliveryRow; readonly stored: boolean }> {
	const found = await repository.findByKey(input.key);
	if (found !== undefined) return { row: found, stored: false };
	const root = providerOfRepository(repository);
	const current =
		scope === undefined || root === undefined
			? undefined
			: scopedProvider<IRepositoryProvider>(scope, root);
	const transaction = current?.transaction;
	// With no transaction of the call, the insert is one of its own, and can be
	// made again when the database ends it to break a deadlock.
	const attempts = current === root ? DEADLOCK_ATTEMPTS : 1;
	const insert = () =>
		scope === undefined || root === undefined || transaction === undefined
			? repository.create(input)
			: transaction((nested) =>
					scopedTo(repository, {
						...scope,
						providers: new Map([...scope.providers, [root, nested]]),
					}).create(input),
				);
	try {
		// In a transaction, the insert has one of its own (a savepoint): a key
		// taken meanwhile would otherwise abort everything the call wrote.
		let row: DeliveryRow;
		for (let attempt = 1; ; attempt++) {
			try {
				row = await insert();
				break;
			} catch (error) {
				const deadlock =
					error instanceof Exception && error.is(RepositoryDeadlock);
				if (!deadlock || attempt >= attempts) throw error;
			}
		}
		return { row, stored: true };
	} catch (error) {
		if (!(error instanceof Exception) || !error.is(RepositoryUniqueViolation)) {
			throw error;
		}
		const taken = await repository.findByKey(input.key);
		if (taken === undefined) throw error;
		return { row: taken, stored: false };
	}
}

/** Whether the entity of `repository` has a `trace`: one without it stores what it did. */
function keepsTrace(repository: DeliveryRepository): boolean {
	const entity = (repository as { readonly entity?: unknown }).entity as
		| { readonly blueprint?: { readonly properties: object } }
		| undefined;
	return Object.hasOwn(entity?.blueprint?.properties ?? {}, "trace");
}

/**
 * Stores deliveries in `repository`; with `scope`, through the provider of
 * the transaction of the call, so that they are kept only if it commits.
 *
 * The drafts of a chain are linked: only the first may run, and each lets
 * the next one go when it ends. The last one is stored first, so that a
 * worker never finds one that points to a delivery not stored yet.
 *
 * `span` is the one that stores them, which each is stored with when the entity
 * of the repository has the key `trace`, as `Delivery` does.
 */
export function deliveryWriterOf(
	repository: DeliveryRepository,
	scope?: ExecutionScope,
	span: ITraceSpan | undefined = scope?.span,
): DeliveryWriter {
	const trace = keepsTrace(repository) ? spanIdOf(span) : undefined;
	const target = scope === undefined ? repository : scopedTo(repository, scope);
	const write: DeliveryWriter["write"] = async (drafts) => {
		const now = new Date(currentTime()).toISOString();
		const receipts: DeliveryReceipt[] = [];
		const chains = new Map<unknown, (readonly [number, DeliveryDraft])[]>();
		for (const [index, draft] of drafts.entries()) {
			const chain = draft.chain ?? Symbol("alone");
			const links = chains.get(chain) ?? [];
			links.push([index, draft]);
			chains.set(chain, links);
		}
		for (const links of chains.values()) {
			let next: string | undefined;
			let first: DeliveryReceipt | undefined;
			for (const [position, [index, draft]] of [...links.entries()].reverse()) {
				const { kind, queue, target: name, payload, dueAt, key } = draft;
				const input: DeliveryRowInput = {
					kind,
					queue,
					target: name,
					payload,
					status: position === 0 ? "pending" : "held",
					// Dates are compared as text: one form for all of them.
					dueAt: dueAt === undefined ? now : new Date(dueAt).toISOString(),
					attempts: 0,
					...(next === undefined ? {} : { next }),
					...(trace === undefined ? {} : { trace }),
				};
				const { row, stored } =
					key === undefined
						? { row: await target.create(input), stored: true }
						: await createOnce(target, scope, { ...input, key });
				first = { id: row.id, stored };
				receipts[index] = first;
				if (stored) next = row.id;
			}
			// The first was there already: what follows it has nothing to wait for.
			if (first?.stored === false && next !== undefined) {
				await openDelivery(target, next);
			}
		}
		return receipts;
	};
	// The clock of the application says when a delivery is due, as it does for
	// the engine that reads it.
	const runtime = runtimeOfRepository(repository);
	return {
		write: (drafts) =>
			runtime === undefined
				? write(drafts)
				: withApplicationRuntime(runtime, () => write(drafts)),
	};
}
