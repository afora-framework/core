import type { QueryOperator } from "../../core/repository/conditions";
import type { ProviderCapabilities } from "../../core/repository/types/query.interface";
import type {
	AnyRepositoryEntity,
	IRepositoryProvider,
} from "../../core/repository/types/repository.interface";
import type { ProviderOperation } from "../../core/repository/types/wrap.interface";

/** What a check of a guarantee runs with. Experimental. */
export interface GuaranteeWorld {
	/** A provider with nothing stored, that every caller shares. */
	readonly provider: IRepositoryProvider;
	/** How many callers run at once. */
	readonly callers: number;
	/**
	 * Runs the careless variant instead: the same calls, over code that does
	 * not keep the guarantee. The check has to find it broken.
	 */
	readonly careless: boolean;
	/**
	 * A provider whose first `callers` calls that match `on` wait for one
	 * another: a read once it was answered, so that every caller has read
	 * before one writes, and a write or a transaction before it is sent. The
	 * careless variant gets the provider as it is.
	 */
	crowd(
		on: (call: GuaranteeCall) => boolean,
		options?: {
			/** How many calls meet; `callers` when left out. */
			readonly callers?: number;
			/** What it wraps; `provider` when left out. */
			readonly over?: IRepositoryProvider;
		},
	): IRepositoryProvider;
	/**
	 * A provider that runs `act` right before its first write that matches
	 * `on`, and after what the call had read. The careless variant gets the
	 * provider as it is.
	 */
	between(
		on: (call: GuaranteeCall) => boolean,
		act: () => Promise<unknown>,
	): IRepositoryProvider;
	/** Where calls that ask nothing of the provider wait for one another, once each. */
	meet(callers?: number): () => Promise<void>;
}

/** What a provider is asked for, as `crowd` and `between` see it. Experimental. */
export interface GuaranteeCall {
	readonly operation: ProviderOperation | "transaction";
	/** The name of the entity; empty for a transaction. */
	readonly entity: string;
	/** The arguments after the context, e.g. the row of an `insert`. */
	readonly args: readonly unknown[];
	/** What a read gave. */
	readonly result?: unknown;
}

/**
 * One way to try a guarantee: with calls at once, or with a process that
 * stops halfway. Experimental.
 */
export interface GuaranteeCheck {
	/** Its name inside the guarantee, e.g. `"race"`. */
	readonly id: string;
	/**
	 * What makes it hard: calls at once, or a failure at a chosen point. One
	 * with calls at once has to make them meet, with `crowd`, `between` or
	 * `meet`: when they did not, it shows nothing and is `blind`.
	 */
	readonly kind: "concurrency" | "failure";
	/** The operators of `where` it asks for: a provider without one does not run it. */
	readonly operators?: readonly QueryOperator[];
	/** What must hold in the store once it ends. */
	readonly holds: string;
	/** What the careless variant does instead. */
	readonly careless: string;
	/** The capabilities of the provider it needs, besides those of the guarantee. */
	readonly needs?: readonly (keyof ProviderCapabilities)[];
	/** @throws {@link GuaranteeBroken} when the store does not hold it. */
	run(world: GuaranteeWorld): Promise<void>;
}

/** Something afora states, and the checks that try it. Experimental. */
export interface Guarantee {
	/** Its name, e.g. `"unique-keys"`. */
	readonly id: string;
	/** What afora states, in one sentence. */
	readonly states: string;
	/** The page that states it, from `docs/`. */
	readonly docs: string;
	/** The capabilities of the provider without which it is not offered. */
	readonly needs?: readonly (keyof ProviderCapabilities)[];
	/** The page that says what is left on a provider that lacks a capability, from `docs/`. */
	readonly limits?: string;
	readonly checks: readonly GuaranteeCheck[];
}

/** An entity the checks store, for a provider with a table for each. Experimental. */
export interface GuaranteeEntity {
	/** The name of the entity, and of its table. */
	readonly name: string;
	readonly entity: AnyRepositoryEntity;
	/** The key that holds the tenant: its unique keys hold in each one. */
	readonly scope?: string;
	/** The indexes its repository declares. */
	readonly indexes?: Readonly<
		Record<
			string,
			{ readonly where: readonly string[]; readonly orderBy?: string }
		>
	>;
}

/** What `guaranteesContract` and `runGuarantees` take besides the provider. Experimental. */
export interface GuaranteesOptions {
	/**
	 * How many callers run at once.
	 *
	 * @default 8
	 */
	readonly callers?: number;
	/** The guarantees to run, by id; all of them when left out. */
	readonly only?: readonly string[];
}

/** How a check ended on a provider. Experimental. */
export interface GuaranteeCheckReport {
	readonly id: string;
	/**
	 * `not-offered`: the provider lacks a capability it needs. `broken`: the
	 * store did not hold it, or the check could not run. `blind`: it held, and
	 * shows nothing: so did the careless variant, or its calls at once did not
	 * overlap.
	 */
	readonly state: "holds" | "not-offered" | "broken" | "blind";
	/** Why, unless it holds. */
	readonly reason?: string;
}

/** How a guarantee ended on a provider. Experimental. */
export interface GuaranteeReport {
	readonly id: string;
	/**
	 * `holds`: every check does. `limited`: those the provider can run do, and
	 * it lacks a capability for the others. `not-offered`: it can run none.
	 * `broken`: a check did not hold, or cannot tell.
	 */
	readonly state: "holds" | "limited" | "not-offered" | "broken";
	readonly checks: readonly GuaranteeCheckReport[];
}
