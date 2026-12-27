import type { ProviderOperation } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import {
	hasEnded,
	type OpenNested,
	openNested,
	runNested,
} from "./open-nested";
import { innermost, type Place, placeNow, runIn } from "./place";

/** `transaction` of a provider. */
export type Transaction = NonNullable<IRepositoryProvider["transaction"]>;

/**
 * The provider of a transaction, with every operation a repository calls, so
 * that one added to `IRepositoryProvider` does not compile until it is here.
 * `migrate` is not one: it runs in no transaction.
 */
type TransactionProvider = IRepositoryProvider &
	Required<
		Pick<
			IRepositoryProvider,
			Exclude<ProviderOperation, "migrate"> | "transaction"
		>
	>;

/** What a transaction gives to the ones nested in it. */
interface Scope extends Place {
	readonly outer: Scope | undefined;
	/** Why the transaction, or one around it, is over before its end. */
	lost(): { readonly error: unknown } | undefined;
	/** Throws once the transaction ended, or lost its connection. */
	check(): void;
	/** Begins the transaction, once, and gives its provider. */
	open(): Promise<IRepositoryProvider>;
	/** Makes the end of the transaction wait for `operation`, which never rejects. */
	track(operation: Promise<void>): void;
	/** Runs `work` in the transaction, once it began. */
	operate<Value>(
		work: (provider: IRepositoryProvider) => Promise<Value>,
	): Promise<Value>;
	/** Rejects when the connection is lost, which leaves what waits for its turn waiting. */
	readonly broken: Promise<never>;
	/** The transactions open in it. */
	readonly nested: OpenNested;
}

const nothing = (): void => {};

/**
 * A transaction that begins at its first operation: until then it holds no
 * connection, and one without an operation is never sent. `begin` gives the
 * transaction to run then. A nested one is a savepoint made the same way, at
 * its own first operation, over the transaction around it (`outer`).
 */
export function lazyTransactions(
	begin: () => Promise<Transaction>,
	capabilities: IRepositoryProvider["capabilities"],
	outer?: Scope,
): Transaction {
	const transact = async <Result>(
		run: (provider: IRepositoryProvider) => Promise<Result>,
		stopped: Promise<never>,
	): Promise<Result> => {
		let ended = false;
		/** Why this one is over, when it did not begin or lost its connection. */
		let lost: { readonly error: unknown } | undefined;
		let opened: Promise<IRepositoryProvider> | undefined;
		/** Settles once the transaction committed or rolled back. */
		let closed: Promise<void> | undefined;
		const running = new Set<Promise<void>>();
		/** Resolved to commit, rejected to roll back. */
		const end = Promise.withResolvers<void>();
		/** Rejects when a transaction that began is over before its end. */
		const broken = Promise.withResolvers<never>();
		// Either may reject while nothing waits for it.
		end.promise.catch(nothing);
		broken.promise.catch(nothing);

		const scope: Scope = {
			outer,
			around: placeNow(),
			alive: () => !ended,
			broken: outer?.broken ?? broken.promise,
			nested: openNested(),
			lost: () => lost ?? outer?.lost(),
			check() {
				const over = scope.lost();
				if (over) throw over.error;
				if (ended) throw hasEnded();
				outer?.check();
			},
			open() {
				opened ??= new Promise((resolve, reject) => {
					let begun = false;
					closed = begin().then((transaction) =>
						transaction(async (provider) => {
							begun = true;
							resolve(provider);
							await end.promise;
						}),
					);
					closed.catch((error: unknown) => {
						lost ??= { error };
						reject(error);
						// The driver is done with the connection: `end` stays pending, as
						// settling it would send a ROLLBACK over a closed one.
						if (begun) broken.reject(error);
					});
				});
				return opened;
			},
			track(operation) {
				running.add(operation);
				operation.then(() => running.delete(operation));
				outer?.track(operation);
			},
			operate(work) {
				const operation = (async () => {
					scope.check();
					const provider = await scope.open();
					return Promise.race([work(provider), scope.broken]);
				})();
				scope.track(operation.then(nothing, nothing));
				return operation;
			},
		};

		const operate: Scope["operate"] = (work) => innermost(scope).operate(work);

		const provider: TransactionProvider = {
			capabilities,
			findOne: (...args) => operate((tx) => tx.findOne(...args)),
			findMany: (...args) => operate((tx) => tx.findMany(...args)),
			count: (...args) => operate((tx) => tx.count(...args)),
			insert: (...args) => operate((tx) => tx.insert(...args)),
			update: (...args) => operate((tx) => tx.update(...args)),
			remove: (...args) => operate((tx) => tx.remove(...args)),
			increment: (...args) =>
				operate((tx) =>
					(tx.increment as NonNullable<IRepositoryProvider["increment"]>)(
						...args,
					),
				),
			aggregate: (...args) =>
				operate((tx) =>
					(tx.aggregate as NonNullable<IRepositoryProvider["aggregate"]>)(
						...args,
					),
				),
			patch: (...args) =>
				operate((tx) =>
					(tx.patch as NonNullable<IRepositoryProvider["patch"]>)(...args),
				),
			writeMany: (...args) =>
				operate((tx) =>
					(tx.writeMany as NonNullable<IRepositoryProvider["writeMany"]>)(
						...args,
					),
				),
			transaction: async (nested) => {
				const at = innermost(scope);
				at.check();
				return lazyTransactions(
					async () => (await at.open()).transaction as Transaction,
					capabilities,
					at,
				)(nested);
			},
		};

		let failure: { readonly error: unknown } | undefined;
		let value: Result | undefined;
		try {
			value = await Promise.race([
				runIn(scope, () => run(provider)),
				broken.promise,
				stopped,
			]);
		} catch (error) {
			failure = { error };
		}
		ended = true;
		// What nobody waited for ends within the transaction, never after it: an
		// operation is waited for, and a nested transaction is rolled back.
		const nested = scope.nested.end(scope.lost()?.error ?? hasEnded());
		await Promise.race([
			Promise.all([nested, ...running]),
			broken.promise,
		]).catch(nothing);
		const over = scope.lost();
		if (over) throw (failure ?? over).error;
		if (closed !== undefined) {
			if (failure) end.reject(failure.error);
			else end.resolve();
			await closed;
		}
		if (failure) throw failure.error;
		return value as Result;
	};
	return (run) => runNested(outer?.nested, (stopped) => transact(run, stopped));
}
