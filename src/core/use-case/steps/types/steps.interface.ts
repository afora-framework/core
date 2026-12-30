import type {
	FieldDescription,
	FieldsDescription,
} from "../../../application/types/application.interface";
import type {
	AnyBlueprint,
	AnyRecordClass,
	BlueprintField,
} from "../../../blueprint/types/blueprint.interface";
import type { AggregateValue } from "../../../repository/types/aggregate.interface";
import type { AnyRepository } from "../../../repository/types/repository.interface";
import type { AnyView } from "../../../view/types/view.interface";
import type { AnyService, ServiceDeclaration } from "../../service";
import type {
	AnyExceptionClass,
	AnyUseCaseClass,
	UseCaseCollection,
} from "../../use-case";
import type { StepExpression } from "./expression.interface";

/** A reference to a value: `$input.email`, `$context.userId`, `$env.mail`, `$now`, `$saved.tags.0`. */
export type StepReference = `$${string}`;

/**
 * A value of a step: a reference, a JSON literal (`{ literal: x }` for a
 * string that starts with `$`), a mapping of values, or one computed from
 * others (`{ expr: <expression> }`, experimental). Checked at execution.
 */
export type StepValue =
	| StepReference
	| string
	| number
	| boolean
	| null
	| readonly StepValue[]
	| { readonly expr: StepExpression }
	| { readonly [key: string]: StepValue };

/**
 * The value of a `return`: a value, or, in its place or in one of its fields,
 * a view of the value `of` references, or of each item of a list
 * (`{ view: PostView, of: "$post" }`, experimental).
 */
export type StepReturnValue =
	| StepValue
	| { readonly view: AnyView; readonly of: StepReference }
	| readonly StepReturnValue[]
	| { readonly [key: string]: StepReturnValue };

/**
 * The arguments of a `find`, `invoke`, `service` or `run`: a list of values, or one
 * reference to a list, which is spread (`args: "$input.tags"`).
 */
export type StepArgs = readonly StepValue[] | StepReference;

/** The actions of a repository that only read. */
export type StepReadAction =
	| `findBy${string}`
	| `findManyBy${string}`
	| "findMany"
	| "exists"
	| "findPage"
	| "findCursor"
	| "count"
	| "aggregate"
	| "search";

type RepositoryKeys<Dependencies> = {
	[Key in keyof Dependencies & string]: Dependencies[Key] extends AnyRepository
		? Key
		: never;
}[keyof Dependencies & string];

type UseCaseKeys<Dependencies> = {
	[Key in keyof Dependencies &
		string]: Dependencies[Key] extends AnyUseCaseClass ? Key : never;
}[keyof Dependencies & string];

type ActionsOf<Repository> = Repository extends {
	readonly actions: readonly (infer Action)[];
}
	? Action
	: never;

/** `"users.findByEmail"`: a repository dependency and one of its read actions. */
export type StepFindTarget<Dependencies> = {
	[Key in RepositoryKeys<Dependencies>]: `${Key}.${Extract<ActionsOf<Dependencies[Key]>, StepReadAction>}`;
}[RepositoryKeys<Dependencies>];

/** The names of the methods of a service; any name when the type of its value is not known. */
type MethodsOf<Value> = unknown extends Value
	? string
	: {
			[Key in keyof Value & string]: Value[Key] extends (
				...args: never[]
			) => unknown
				? Key
				: never;
		}[keyof Value & string];

/** `"search.index"`: a service dependency and one of its methods. */
type StepServiceTarget<Dependencies> = {
	[Key in keyof Dependencies & string]: Dependencies[Key] extends AnyService
		? Dependencies[Key] extends ServiceDeclaration<infer Value>
			? `${Key}.${MethodsOf<Value>}`
			: never
		: never;
}[keyof Dependencies & string];

/**
 * An include of a `find` step: the children of each entity it gives, or, with
 * `count`, their number, or with `give`, values added up over them.
 *
 * @experimental
 */
export interface StepInclude {
	/** Only the children that match. */
	readonly where?: StepValue;
	readonly orderBy?: StepValue;
	/** At most this many children of each entity. */
	readonly limit?: StepValue;
	readonly count?: true;
	/** What to give of the children in place of them, as `give` of `aggregate`: data, never a reference. */
	readonly give?: Readonly<Record<string, AggregateValue>>;
	/** The key of the children that holds the id, when their `parents` name the repository read by more than one. */
	readonly by?: string;
}

/** The repository dependencies that have the action `Action`. */
export type StepRepositoryWith<Dependencies, Action extends string> = {
	[Key in RepositoryKeys<Dependencies>]: Action extends ActionsOf<
		Dependencies[Key]
	>
		? Key
		: never;
}[RepositoryKeys<Dependencies>];

/**
 * The `ensure` kinds that compare `value` with `other`: structural equality
 * (`equals`, `notEquals`) or order (`lessThan` <, `atMost` <=, `atLeast` >=,
 * `greaterThan` >, between two finite numbers or two `Date`s).
 */
export type StepCompareKind =
	| "equals"
	| "notEquals"
	| "lessThan"
	| "atMost"
	| "atLeast"
	| "greaterThan";

/**
 * What an `ensure` checks. `holds` asks whether the caller has the scope
 * `value`: in the tenant of the call when the use case declares
 * `access.tenant`, everywhere otherwise. Without a caller it fails.
 */
export type StepEnsureKind =
	| "exists"
	| "absent"
	| "true"
	| "false"
	| "holds"
	| StepCompareKind;

/**
 * The value a `change` step reads as none, which clears an optional key: a
 * `null`, or with `empty` (what a form sends for a field left blank) an empty
 * text too. A required key refuses it, as any value it does not take.
 *
 * @experimental
 */
export type StepClear = "null" | "empty";

/**
 * What the errors of a step become, by the name of the exception: each a
 * class made by `exceptionOf`, listed in `errors`, whose message needs no
 * `details`. The original is its `cause`.
 *
 * @experimental
 */
export type StepCatch = Readonly<Record<string, AnyExceptionClass>>;

/**
 * When a step that failed runs again: up to `times` more (1 to 10), `delay`
 * milliseconds apart (0 to 10,000; none by default), for the exceptions named
 * in `when` only.
 *
 * @experimental
 */
export interface StepRetry {
	readonly times: number;
	readonly delay?: number;
	readonly when: readonly string[];
}

/**
 * One entry of the `catch` of a `try`: the steps that follow an error it is
 * for. The first entry whose `on` and `when` match runs, and an entry with
 * neither is for every error.
 *
 * @experimental
 */
export interface StepHandler<
	Dependencies extends UseCaseCollection = UseCaseCollection,
> {
	/** The names of the errors it is for, as `catch` and `retry.when` know them. */
	readonly on?: readonly string[];
	/** Read in the scope around the `try`: what its list bound is not there. */
	readonly when?: StepExpression;
	/** Binds `{ name }`, the name of the error, in `steps` only. */
	readonly as?: string;
	readonly steps: readonly UseCaseStep<Dependencies>[];
}

/**
 * One step of `useCaseOf({ steps })`: plain data, the same in TypeScript and
 * in JSON but for the classes of `build` and `ensure.error` and the function
 * of `run`. TypeScript checks the names of dependencies and actions; the
 * values are checked by the blueprints at execution. With `when`
 * (experimental), a step runs only if the expression is `true`; else its `as`
 * is `undefined`.
 */
export type UseCaseStep<
	Dependencies extends UseCaseCollection = UseCaseCollection,
> =
	| {
			/** `"<repository>.<read action>"`. */
			readonly find: StepFindTarget<Dependencies>;
			readonly args?: StepArgs;
			/** What to load with each entity, by the repository dependency that holds it: `as` is then `{ entity, <include> }`. Experimental. */
			readonly include?: {
				readonly [Key in RepositoryKeys<Dependencies>]?: StepInclude;
			};
			/** Holds the row until the transaction of the call ends; only for `findBy<Key>`. */
			readonly lock?: true;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly ensure: "exists" | "absent" | "true" | "false" | "holds";
			readonly value: StepValue;
			readonly other?: undefined;
			readonly error: AnyExceptionClass;
			readonly details?: StepValue;
			readonly when?: StepExpression;
	  }
	| {
			readonly ensure: StepCompareKind;
			readonly value: StepValue;
			readonly other: StepValue;
			readonly error: AnyExceptionClass;
			readonly details?: StepValue;
			readonly when?: StepExpression;
	  }
	| {
			/** Passes when the expression is `true`. Experimental. */
			readonly ensure: StepExpression;
			readonly value?: undefined;
			readonly other?: undefined;
			readonly error: AnyExceptionClass;
			readonly details?: StepValue;
			readonly when?: StepExpression;
	  }
	| {
			/** A record or entity class. */
			readonly build: AnyRecordClass;
			readonly values: StepValue;
			readonly as: string;
			readonly when?: StepExpression;
	  }
	| {
			/** A reference to a record or entity. */
			readonly change: StepReference;
			readonly key: string;
			readonly value: StepValue;
			/** Skips the step when `value` resolves to `undefined`: a partial update. */
			readonly ifPresent?: boolean;
			/** The value that clears an optional key. Experimental. */
			readonly clear?: StepClear;
			/** Trims a text before it is read. Experimental. */
			readonly trim?: boolean;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			/** A reference to a record or entity. */
			readonly change: StepReference;
			/** An object, or a reference to one, with a value for some of `keys`; the others stay as they are. Experimental. */
			readonly from: StepValue;
			/** The change keys taken from `from`. */
			readonly keys: readonly string[];
			/** The value that clears an optional key. */
			readonly clear?: StepClear;
			/** Trims each text before it is read. */
			readonly trim?: boolean;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			/** A reference to a record or entity. */
			readonly invoke: StepReference;
			readonly method: string;
			readonly args?: StepArgs;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			readonly create: StepRepositoryWith<Dependencies, "create">;
			readonly value: StepValue;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly update: StepRepositoryWith<Dependencies, "update">;
			readonly value: StepValue;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly delete: StepRepositoryWith<Dependencies, "delete">;
			readonly value: StepValue;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** A soft-deleted entity or its id; the repository gives it back alive. */
			readonly restore: StepRepositoryWith<Dependencies, "restore">;
			readonly value: StepValue;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Adds to number keys of a stored entity in one atomic write. Experimental. */
			readonly increment: StepRepositoryWith<Dependencies, "increment">;
			/** The id of the entity, or the entity. */
			readonly id: StepValue;
			/** What to add to each key: a number, or a reference to one. */
			readonly by: { readonly [key: string]: StepValue };
			/** The entity to create when the id holds none; without it, that is `RepositoryEntityNotFound`. */
			readonly create?: StepValue;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Stores keys of an entity in one atomic write that does not read it first. Experimental. */
			readonly patch: StepRepositoryWith<Dependencies, "patch">;
			/** The id of the entity, or the entity. */
			readonly id: StepValue;
			/** The value of each change key it stores: an absent one is left as it is, and `null` clears an optional key. */
			readonly set: { readonly [key: string]: StepValue };
			/** What the stored entity must hold, as in `findMany`, and `null` for a key with no value; when it does not match, nothing is written and `as` is `undefined`. */
			readonly where?: { readonly [key: string]: StepValue };
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Stores the same values in every entity that matches, in one atomic write. Experimental. */
			readonly patchMany: StepRepositoryWith<Dependencies, "patchMany">;
			/** Which entities, as in `findMany`: a condition at least, with its keys written here. */
			readonly where: { readonly [key: string]: StepValue };
			/** The value of each change key it stores: an absent one is left as it is, and `null` clears an optional key. */
			readonly set: { readonly [key: string]: StepValue };
			/** The most rows it may write, from 1 to 10000: when more match, none is written and it throws `RepositoryLimitExceeded`. */
			readonly limit: number;
			/** `{ count }`: how many it wrote. */
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Adds to number keys of every entity that matches, in one atomic write. Experimental. */
			readonly incrementMany: StepRepositoryWith<Dependencies, "incrementMany">;
			/** Which entities, as in `findMany`: a condition at least, with its keys written here. */
			readonly where: { readonly [key: string]: StepValue };
			/** What to add to each key: a number, or a reference to one. */
			readonly by: { readonly [key: string]: StepValue };
			/** The most rows it may write, from 1 to 10000: when more match, none is written and it throws `RepositoryLimitExceeded`. */
			readonly limit: number;
			/** `{ count }`: how many it wrote. */
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Deletes every entity that matches, in one atomic write. Experimental. */
			readonly deleteMany: StepRepositoryWith<Dependencies, "deleteMany">;
			/** Which entities, as in `findMany`: a condition at least, with its keys written here. */
			readonly where: { readonly [key: string]: StepValue };
			/** The most rows it may write, from 1 to 10000: when more match, none is written and it throws `RepositoryLimitExceeded`. */
			readonly limit: number;
			/** `{ count }`: how many it wrote. */
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly call: UseCaseKeys<Dependencies>;
			readonly input: StepValue;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** `"<service>.<method>"`. Experimental. */
			readonly service: StepServiceTarget<Dependencies>;
			readonly args?: StepArgs;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** The name of a job of the application: stored, and run later. */
			readonly enqueue: string;
			readonly input: StepValue;
			/** How long it waits: `{ minutes: 5 }`. Not with `at`. */
			readonly delay?: StepValue;
			/** When it may run: a date with its offset. Not with `delay`. */
			readonly at?: StepValue;
			/** Stores it once: not again while one of the same key is stored. */
			readonly key?: StepValue;
			/** Binds `{ id, stored }`. */
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			readonly run: string;
			// biome-ignore lint/suspicious/noExplicitAny: any function, validated at execution
			readonly fn: (...args: any[]) => unknown;
			readonly args?: StepArgs;
			/**
			 * Checks the `args` at execution: each against the key of the blueprint
			 * at its position; `fn` gets the values as the keys handled them.
			 */
			readonly params?: AnyBlueprint;
			/**
			 * The field the result is, as in a blueprint: a property, a blueprint,
			 * a record or a list. `as` gets the value as it handled it.
			 */
			readonly returns?: BlueprintField;
			readonly as?: string;
			readonly catch?: StepCatch;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| { readonly return: StepReturnValue; readonly when?: StepExpression }
	| {
			/** A reference to the list whose items `steps` run for, in order, one at a time. Experimental. */
			readonly each: StepReference;
			/** The name each item is bound to, in `steps` only. */
			readonly item: string;
			readonly steps: readonly UseCaseStep<Dependencies>[];
			/** What each run gives to the list of `as`; an `undefined` is left out. */
			readonly collect?: StepReference;
			/** The most items: with more, the step throws before it runs any. */
			readonly limit?: number;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			/** Steps that may fail. In a transaction, what they did is undone when they do. Experimental. */
			readonly try: readonly UseCaseStep<Dependencies>[];
			/** What follows a failure: the first entry that is for the error. */
			readonly catch: readonly StepHandler<Dependencies>[];
			readonly when?: StepExpression;
	  }
	| {
			/** A reference to the value that chooses: `present` when it is neither `undefined` nor `null`, else `absent`. Experimental. */
			readonly cases: StepReference;
			readonly present?: readonly UseCaseStep<Dependencies>[];
			readonly absent?: readonly UseCaseStep<Dependencies>[];
			readonly of?: undefined;
			readonly default?: undefined;
			readonly when?: StepExpression;
	  }
	| {
			/** A reference to the value that chooses the list of `of` with its name, else `default`. Experimental. */
			readonly cases: StepReference;
			readonly of: {
				readonly [value: string]: readonly UseCaseStep<Dependencies>[];
			};
			readonly default?: readonly UseCaseStep<Dependencies>[];
			readonly present?: undefined;
			readonly absent?: undefined;
			readonly when?: StepExpression;
	  };

/** A core exception or one registered in the application, by name. */
export type StepErrorDescription = string | { readonly core: string };

/** The `catch` of a step as `describe()` gives it: the exceptions by name. */
type StepCatchDescription = Readonly<Record<string, StepErrorDescription>>;

/** A `StepHandler` as `describe()` gives it. */
type StepHandlerDescription = Omit<StepHandler, "steps"> & {
	readonly steps: readonly UseCaseStepDescription[];
};

/** A `UseCaseStep` as `describe()` gives it: classes by name, functions as `opaque`. */
export type UseCaseStepDescription =
	| {
			readonly find: string;
			readonly args?: StepArgs;
			readonly include?: Readonly<Record<string, StepInclude>>;
			readonly lock?: true;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly ensure: StepEnsureKind;
			readonly value: StepValue;
			readonly other?: StepValue;
			readonly error: StepErrorDescription;
			readonly details?: StepValue;
			readonly when?: StepExpression;
	  }
	| {
			readonly ensure: StepExpression;
			readonly value?: undefined;
			readonly other?: undefined;
			readonly error: StepErrorDescription;
			readonly details?: StepValue;
			readonly when?: StepExpression;
	  }
	| {
			readonly build: string;
			readonly values: StepValue;
			readonly as: string;
			readonly when?: StepExpression;
	  }
	| {
			readonly change: string;
			readonly key: string;
			readonly value: StepValue;
			readonly ifPresent?: boolean;
			readonly clear?: StepClear;
			readonly trim?: boolean;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			readonly change: string;
			readonly from: StepValue;
			readonly keys: readonly string[];
			readonly clear?: StepClear;
			readonly trim?: boolean;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			readonly invoke: string;
			readonly method: string;
			readonly args?: StepArgs;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			readonly create: string;
			readonly value: StepValue;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly update: string;
			readonly value: StepValue;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly delete: string;
			readonly value: StepValue;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly restore: string;
			readonly value: StepValue;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly increment: string;
			readonly id: StepValue;
			readonly by: { readonly [key: string]: StepValue };
			readonly create?: StepValue;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Stores keys of an entity in one atomic write that does not read it first. Experimental. */
			readonly patch: string;
			/** The id of the entity, or the entity. */
			readonly id: StepValue;
			/** The value of each change key it stores: an absent one is left as it is, and `null` clears an optional key. */
			readonly set: { readonly [key: string]: StepValue };
			/** What the stored entity must hold, as in `findMany`, and `null` for a key with no value; when it does not match, nothing is written and `as` is `undefined`. */
			readonly where?: { readonly [key: string]: StepValue };
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Stores the same values in every entity that matches, in one atomic write. Experimental. */
			readonly patchMany: string;
			/** Which entities, as in `findMany`: a condition at least, with its keys written here. */
			readonly where: { readonly [key: string]: StepValue };
			/** The value of each change key it stores: an absent one is left as it is, and `null` clears an optional key. */
			readonly set: { readonly [key: string]: StepValue };
			/** The most rows it may write, from 1 to 10000: when more match, none is written and it throws `RepositoryLimitExceeded`. */
			readonly limit: number;
			/** `{ count }`: how many it wrote. */
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Adds to number keys of every entity that matches, in one atomic write. Experimental. */
			readonly incrementMany: string;
			/** Which entities, as in `findMany`: a condition at least, with its keys written here. */
			readonly where: { readonly [key: string]: StepValue };
			/** What to add to each key: a number, or a reference to one. */
			readonly by: { readonly [key: string]: StepValue };
			/** The most rows it may write, from 1 to 10000: when more match, none is written and it throws `RepositoryLimitExceeded`. */
			readonly limit: number;
			/** `{ count }`: how many it wrote. */
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			/** Deletes every entity that matches, in one atomic write. Experimental. */
			readonly deleteMany: string;
			/** Which entities, as in `findMany`: a condition at least, with its keys written here. */
			readonly where: { readonly [key: string]: StepValue };
			/** The most rows it may write, from 1 to 10000: when more match, none is written and it throws `RepositoryLimitExceeded`. */
			readonly limit: number;
			/** `{ count }`: how many it wrote. */
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly call: string;
			readonly input: StepValue;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly service: string;
			readonly args?: StepArgs;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| {
			readonly enqueue: string;
			readonly input: StepValue;
			readonly delay?: StepValue;
			readonly at?: StepValue;
			readonly key?: StepValue;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			readonly run: string;
			readonly fn: { readonly kind: "opaque" };
			readonly args?: StepArgs;
			readonly params?: FieldsDescription;
			readonly returns?: FieldDescription;
			readonly as?: string;
			readonly catch?: StepCatchDescription;
			readonly retry?: StepRetry;
			readonly when?: StepExpression;
	  }
	| { readonly return: StepValue; readonly when?: StepExpression }
	| {
			/** A reference to the list whose items `steps` run for, in order, one at a time. Experimental. */
			readonly each: StepReference;
			/** The name each item is bound to, in `steps` only. */
			readonly item: string;
			readonly steps: readonly UseCaseStepDescription[];
			/** What each run gives to the list of `as`; an `undefined` is left out. */
			readonly collect?: StepReference;
			/** The most items: with more, the step throws before it runs any. */
			readonly limit?: number;
			readonly as?: string;
			readonly when?: StepExpression;
	  }
	| {
			/** Steps that may fail. In a transaction, what they did is undone when they do. Experimental. */
			readonly try: readonly UseCaseStepDescription[];
			/** What follows a failure: the first entry that is for the error. */
			readonly catch: readonly StepHandlerDescription[];
			readonly when?: StepExpression;
	  }
	| {
			/** A reference to the value that chooses: `present` when it is neither `undefined` nor `null`, else `absent`. Experimental. */
			readonly cases: StepReference;
			readonly present?: readonly UseCaseStepDescription[];
			readonly absent?: readonly UseCaseStepDescription[];
			readonly of?: undefined;
			readonly default?: undefined;
			readonly when?: StepExpression;
	  }
	| {
			/** A reference to the value that chooses the list of `of` with its name, else `default`. Experimental. */
			readonly cases: StepReference;
			readonly of: {
				readonly [value: string]: readonly UseCaseStepDescription[];
			};
			readonly default?: readonly UseCaseStepDescription[];
			readonly present?: undefined;
			readonly absent?: undefined;
			readonly when?: StepExpression;
	  };
