import type {
	BlueprintField,
	BlueprintInput,
	BlueprintValue,
} from "../../blueprint/types/blueprint.interface";
import type { Kind } from "../../symbols/kind";

/** The value a flag of `Field` gives. @experimental */
export type FlagValueOf<Field extends BlueprintField> =
	BlueprintValue<{ readonly value: Field }> extends {
		readonly value?: infer Value;
	}
		? Value
		: never;

/** What the default of a flag of `Field` is written as. @experimental */
export type FlagInputOf<Field extends BlueprintField> =
	BlueprintInput<{ readonly value: Field }> extends {
		readonly value?: infer Value;
	}
		? Value
		: never;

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
	readonly value: Value;
}

/**
 * The rules of a flag, as data: the first that matches gives the value,
 * else the default of the flag.
 *
 * @experimental
 */
export interface FlagRuleSet<Value = unknown> {
	readonly rules: readonly FlagRule<Value>[];
}
