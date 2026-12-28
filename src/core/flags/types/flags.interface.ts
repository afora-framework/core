import type {
	BlueprintField,
	BlueprintInput,
	BlueprintValue,
} from "../../blueprint/types/blueprint.interface";
import type { Kind } from "../../symbols/kind";

/** The value of the key `value`, `undefined` included for an optional field. */
type ValueIn<Held> = Held extends { readonly value?: unknown }
	? Held["value"]
	: never;

/** The value a flag of `Field` gives. @experimental */
export type FlagValueOf<Field extends BlueprintField> = ValueIn<
	BlueprintValue<{ readonly value: Field }>
>;

/** What the default of a flag of `Field` is written as. @experimental */
export type FlagInputOf<Field extends BlueprintField> = ValueIn<
	BlueprintInput<{ readonly value: Field }>
>;

/**
 * A flag, made by `flagOf`: a name, what its value must be and the value it
 * has when no rule gives one.
 *
 * @experimental
 */
export interface Flag<
	Name extends string = string,
	Field extends BlueprintField = BlueprintField,
> {
	readonly [Kind]: "flag";
	readonly name: Name;
	readonly field: Field;
	readonly default: FlagValueOf<Field>;
	/** Whether a client may be told of it. */
	readonly visible: boolean;
}

/** Any flag made by `flagOf`, its value untyped. @experimental */
export interface AnyFlag {
	readonly [Kind]: "flag";
	readonly name: string;
	readonly field: BlueprintField;
	readonly default: unknown;
	readonly visible: boolean;
}

/** A value a claim is compared with. @experimental */
export type FlagClaimValue = string | number | boolean;

/**
 * Who a rule is for. Every condition given must hold; within one, any of its
 * values is enough.
 *
 * @experimental
 */
export interface FlagCondition {
	/** The subject of the caller is one of these. */
	readonly subjects?: readonly string[];
	/** The caller holds one of these scopes, everywhere or in the tenant. */
	readonly scopes?: readonly string[];
	/** The tenant of the call is one of these. */
	readonly tenants?: readonly (string | number)[];
	/** Each claim named is one of the values given for it. */
	readonly claims?: {
		readonly [claim: string]: FlagClaimValue | readonly FlagClaimValue[];
	};
}

/** One rule: who it is for, and the value they get. @experimental */
export interface FlagRule<Value = unknown> {
	readonly when?: FlagCondition;
	/**
	 * Only this share of the subjects, 0 to 100 with at most two decimals, by
	 * a stable hash: a call with no subject never matches.
	 */
	readonly percent?: number;
	readonly value: Value;
}

/**
 * The rules of a flag, as data: the first that matches gives the value,
 * else the default of the flag.
 *
 * @experimental
 */
export interface FlagRuleSet<Value = unknown> {
	/** Changes which subjects a `percent` takes. `""` without one. */
	readonly salt?: string;
	readonly rules: readonly FlagRule<Value>[];
}

/** Where the rules of the flags are read from. @experimental */
export interface FlagProvider {
	/**
	 * The rules of the flag `name` for a tenant: those saved for it, else
	 * those of every tenant; `undefined` without any.
	 */
	rulesOf(
		name: string,
		options: { readonly tenant?: string | number },
	): Promise<FlagRuleSet | undefined>;
}

/** A provider that also keeps the rules: it refuses a bad rule. @experimental */
export interface FlagStore extends FlagProvider {
	/**
	 * Keeps the rules of `flag`, for one tenant or for every tenant.
	 *
	 * @throws {@link InvalidFlagRules} when they do not pass the flag.
	 */
	save(
		flag: AnyFlag,
		rules: unknown,
		options?: { readonly tenant?: string | number },
	): Promise<void>;
}

/**
 * What `repositoryFlags` asks of a repository: `findMany`, `create` and
 * `update` of an entity with a unique text `key` and a JSON `rules`, which it
 * can change.
 *
 * @experimental
 */
export interface FlagRulesRepository {
	// Method parameters typed `never`, so that the repository of any entity fits.
	readonly entity: unknown;
	findMany(query: never): Promise<readonly unknown[]>;
	create(entity: never): Promise<unknown>;
	update(entity: never): Promise<unknown>;
}

/** What `this.flags` gives for the flags a use case declares. @experimental */
export type FlagValues<Flags extends readonly AnyFlag[]> = {
	readonly [F in Flags[number] as F["name"]]: FlagValueOf<F["field"]>;
};
