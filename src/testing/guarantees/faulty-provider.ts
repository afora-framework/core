import { recordNameOf } from "../../core/record/name";
import { inheritProviderDescription } from "../../core/repository/provider";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import type { ProviderOperation } from "../../core/repository/types/wrap.interface";
import { wrapProvider } from "../../core/repository/wrap";

/** A write a provider is asked for, as `ProviderFault.on` gets it. Experimental. */
export interface ProviderWrite {
	readonly operation: Exclude<
		ProviderOperation,
		"findOne" | "findMany" | "count" | "migrate"
	>;
	/** The name of the entity it writes. */
	readonly entity: string;
	/** The arguments after the context, e.g. the row of an `insert`. */
	readonly args: readonly unknown[];
}

/** Where `faultyProvider` fails, and how. Experimental. */
export interface ProviderFault {
	/**
	 * `before-commit`: everything was written and nothing is kept.
	 * `after-commit`: it is stored, and the caller is not told.
	 * `mid-batch`: some of the writes were sent, and the next one is not. A
	 * commit is the end of a transaction, or a write outside of one.
	 */
	readonly at: "before-commit" | "after-commit" | "mid-batch";
	/**
	 * `stop`: the process ends there. No call through the provider answers any
	 * more, and its open transactions are undone. `error`: the connection
	 * drops, the caller gets an error, and the next calls work.
	 *
	 * @default "stop"
	 */
	readonly as?: "stop" | "error";
	/** The writes that count; a transaction counts when it has one. All of them when left out. */
	readonly on?: (write: ProviderWrite) => boolean;
	/**
	 * Which one fails, from 1: of the commits, or of the writes for
	 * `mid-batch`. The first commit and the second write when left out.
	 */
	readonly nth?: number;
}

/** What `faultyProvider` gives. Experimental. */
export interface FaultyProvider<Provider extends IRepositoryProvider> {
	/** The provider to give to the process that fails. */
	readonly provider: Provider;
	/**
	 * Resolves once the fault happened and what it undoes is undone. The
	 * store can then be read, and the process started again over the provider
	 * given to `faultyProvider`.
	 */
	readonly happened: Promise<void>;
}

const READS = new Set<ProviderOperation>([
	"findOne",
	"findMany",
	"count",
	"migrate",
]);

/** The end of a process as its own code sees it: nothing answers. */
const never = () => new Promise<never>(() => {});

const lost = () => new Error("The connection to the store was lost.");

/** An open transaction. */
interface Open {
	matched: boolean;
	/** The error of a write lost in it: it cannot commit any more. */
	failure?: Error;
	/** Rejects when the process ends, to undo it. */
	readonly dead: Promise<never>;
	kill(): void;
	/** Resolves once it committed or was undone. */
	readonly closed: Promise<void>;
}

/**
 * A provider that fails or stops at a chosen point of what it is asked for,
 * and is `provider` before that. It shows what is left in the store by a
 * process that ended there: run the call, wait for `happened`, then go on
 * over `provider`. A call of a process that stopped never settles, so do not
 * wait for it. Experimental.
 *
 * @example
 * import { blueprintOf, entityOf, inMemoryProvider, repositoryOf } from "@afora/core";
 * import { faultyProvider } from "@afora/core/testing";
 *
 * class Note extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
 * const store = inMemoryProvider();
 * const { provider, happened } = faultyProvider(store, { at: "after-commit" });
 * const notesOver = (over: typeof store) =>
 * 	repositoryOf({ entity: Note, provider: over, actions: ["create", "count"] });
 *
 * void notesOver(provider).create({ title: "a" }); // never answers
 * await happened;
 * await notesOver(store).count(); // 1
 */
export function faultyProvider<Provider extends IRepositoryProvider>(
	provider: Provider,
	fault: ProviderFault,
): FaultyProvider<Provider> {
	const { at, as = "stop", on = () => true } = fault;
	const { nth = at === "mid-batch" ? 2 : 1 } = fault;
	const { promise: happened, resolve } = Promise.withResolvers<void>();
	const open = new Set<Open>();
	/** Once every other open transaction of a process that ended is undone. */
	const tell = (own?: Open) => {
		const undone = ended
			? [...open].filter((other) => other !== own).map(({ closed }) => closed)
			: [];
		void Promise.all(undone).then(() => resolve());
	};
	let counted = 0;
	let ended = false;

	/** Whether this one is the one that fails. */
	const isIt = () => ++counted === nth;
	const end = () => {
		ended = true;
		for (const transaction of open) transaction.kill();
	};

	const wrap = (inner: IRepositoryProvider, within?: Open) => {
		const wrapped = wrapProvider(inner, {
			async around({ operation, context, args }, next) {
				if (ended) return never();
				const counts =
					!READS.has(operation) &&
					on({
						operation: operation as ProviderWrite["operation"],
						entity: recordNameOf(context.entity),
						args,
					});
				if (counts && within) within.matched = true;
				const fails =
					counts && (at === "mid-batch" || within === undefined) && isIt();
				if (fails && at !== "after-commit") {
					if (as === "error") {
						const failure = lost();
						// A transaction tells once it is undone.
						if (within) within.failure = failure;
						else tell();
						throw failure;
					}
					end();
					if (!within) tell();
					return never();
				}
				const result = await next();
				if (ended) return never();
				if (fails) {
					if (as === "stop") end();
					tell();
					if (as === "error") throw lost();
					return never();
				}
				return result;
			},
		});
		const transaction = inner.transaction as
			| ((
					run: (child: IRepositoryProvider) => Promise<unknown>,
					...rest: unknown[]
			  ) => Promise<unknown>)
			| undefined;
		if (!transaction) return wrapped;

		const run = async (
			work: (child: IRepositoryProvider) => Promise<unknown>,
			...rest: unknown[]
		) => {
			if (ended) return never();
			if (within) {
				return transaction.call(
					inner,
					(child) => Promise.race([work(wrap(child, within)), within.dead]),
					...rest,
				);
			}
			const { promise: dead, reject } = Promise.withResolvers<never>();
			dead.catch(() => {});
			const closed = Promise.withResolvers<void>();
			const state: Open = {
				matched: false,
				dead,
				kill: () => reject(lost()),
				closed: closed.promise,
			};
			open.add(state);
			let result: unknown;
			try {
				result = await transaction.call(
					inner,
					async (child) => {
						const value = await Promise.race([work(wrap(child, state)), dead]);
						if (state.failure) throw state.failure;
						if (at === "before-commit" && state.matched && isIt()) {
							state.failure = lost();
							if (as === "stop") end();
							throw state.failure;
						}
						return value;
					},
					...rest,
				);
			} catch (error) {
				if (state.failure || ended) tell(state);
				if (!ended) throw error;
				return never();
			} finally {
				open.delete(state);
				closed.resolve();
			}
			if (ended) return never();
			if (at !== "after-commit" || !state.matched || !isIt()) return result;
			if (as === "stop") end();
			tell();
			if (as === "error") throw lost();
			return never();
		};
		const faulty = Object.freeze(
			Object.defineProperties(
				{},
				{
					...Object.getOwnPropertyDescriptors(wrapped),
					transaction: { value: run, enumerable: true },
				},
			),
		) as IRepositoryProvider;
		inheritProviderDescription(provider, faulty);
		return faulty;
	};
	return { provider: wrap(provider) as Provider, happened };
}
