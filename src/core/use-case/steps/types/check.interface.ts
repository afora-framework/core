/**
 * The compile-time checking of `useCaseOf({ steps })`: the steps are inferred
 * as a tuple and folded in order. Each step sees the values in scope (the
 * input, the context, the environments and the names bound by the earlier
 * steps with `as`); its references must name a path of one of them, and its
 * `args`, `values`, `value` or `input` must fit what the called function,
 * record, repository or use case takes. A reference that does not fit is
 * replaced by the references that would, which is the error TypeScript shows
 * and what the editor offers inside a `"$…"` string.
 *
 * The list of the paths of the scope is computed only for a reference that
 * does not fit, so that right steps cost little to check. The conditionals on
 * the steps are not distributive (`[Step] extends [...]`): TypeScript then
 * never evaluates them with the constraint of the steps while it infers them.
 */
import type {
	AnyBlueprintList,
	BlueprintInput,
	BlueprintValue,
	IBlueprint,
	IBlueprintCollection,
} from "../../../blueprint/types/blueprint.interface";
import type { CurrentDeliveryInfo } from "../../../delivery/current";
import type { DeliveryReceipt } from "../../../delivery/types/delivery.interface";
import type {
	AnyEnvironment,
	EnvironmentValue,
} from "../../../environment/environment";
import type { AnyFlag, FlagValues } from "../../../flags/types/flags.interface";
import type { AggregateRow } from "../../../repository/types/aggregate.interface";
import type { WithIncludes } from "../../../repository/types/include.interface";
import type { RepositoryManyResult } from "../../../repository/types/many.interface";
import type { RepositoryAggregate } from "../../../repository/types/repository.interface";
import type { StandardSchemaV1 } from "../../../standard/standard-schema";
import type { Meta } from "../../../symbols/meta";
import type { AnyView, ViewSourceOf } from "../../../view/types/view.interface";
import type { ServiceDeclaration } from "../../service";
import type {
	AnyUseCaseClass,
	UseCaseInput,
	UseCaseResponse,
} from "../../use-case";

/** The values the first step can reference: the input, the context (if declared) and the environments. */
export type StepsInitialScope<
	Input extends IBlueprintCollection,
	Context extends IBlueprintCollection | undefined,
	Dependencies,
> = {
	readonly input: BlueprintValue<Input>;
	readonly env: {
		readonly [Key in keyof Dependencies as Dependencies[Key] extends AnyEnvironment
			? Key
			: never]: Dependencies[Key] extends AnyEnvironment
			? EnvironmentValue<Dependencies[Key]>
			: never;
	};
} & (Context extends IBlueprintCollection
	? { readonly context: BlueprintValue<Context> }
	: unknown);

/** `$flags`, when the use case declares some. */
type FlagsScope<Flags extends readonly AnyFlag[]> = [Flags] extends [
	readonly [],
]
	? unknown
	: { readonly flags: FlagValues<Flags> };

// ---------------------------------------------------------------- references

type Split<Path extends string> = Path extends `${infer Head}.${infer Tail}`
	? [Head, ...Split<Tail>]
	: [Path];

/** `Value[Key]` for a value that is not `null` or `undefined`: by index (or `length`) in a list; `never` when absent. */
type GetDefined<Value, Key extends string> = Value extends readonly unknown[]
	? Key extends `${number}`
		? Key extends keyof Value
			? // An item found to exist is still one of the list.
				Value[number] & Value[Key]
			: Value[number]
		: Key extends "length"
			? number
			: never
	: Key extends keyof Value
		? Value[Key]
		: never;

/**
 * `Value[Key]` as `followPath` reads it: `undefined` through a value that
 * may be `undefined` or `null`, and `never` when no value of the type has
 * the key; `unknown` stays `unknown`.
 */
type Get<Value, Key extends string> = unknown extends Value
	? unknown
	: [GetDefined<NonNullable<Value>, Key>] extends [infer Found]
		? [Found] extends [never]
			? never
			: Found | (Value extends null | undefined ? undefined : never)
		: never;

type Walk<Value, Path extends readonly string[]> = Path extends readonly [
	infer Key extends string,
	...infer Rest extends string[],
]
	? Walk<Get<Value, Key>, Rest>
	: Value;

/** The type of the value the reference `$root.a.b` stands for in `Scope`; `never` when it names nothing. */
export type StepReferenceType<Scope, Reference> = [Reference] extends [
	`$${infer Path}`,
]
	? Split<Path> extends [
			infer Root extends string,
			...infer Rest extends string[],
		]
		? Root extends "env"
			? Rest extends [string, ...string[]]
				? Walk<Get<Scope, Root>, Rest>
				: never
			: Root extends "delivery"
				? // The delivery of the call, unless a step binds the name.
					Walk<
						Root extends keyof Scope
							? Scope[Root]
							: CurrentDeliveryInfo | undefined,
						Rest
					>
				: Root extends "now"
					? // The time of the call, a text: not among the suggestions.
						Rest extends []
						? string
						: never
					: Walk<Get<Scope, Root>, Rest>
		: never
	: never;

/** What a path walks into: the value of a record, not its methods. */
type DataOf<Value> = Value extends {
	readonly [Meta]: { readonly blueprint: IBlueprint<infer Properties> };
}
	? BlueprintValue<Properties>
	: Value;

type Leaf =
	| string
	| number
	| boolean
	| bigint
	| symbol
	| null
	| undefined
	| Date
	| readonly unknown[]
	// biome-ignore lint/suspicious/noExplicitAny: any function
	| ((...args: any[]) => unknown);

type Below<
	Value,
	Prefix extends string,
	Expected,
	Depth extends unknown[],
> = Depth["length"] extends 3
	? never
	: DataOf<NonNullable<Value>> extends infer Data
		? Data extends Leaf
			? never
			: {
					[Key in keyof Data & string]-?: PathsFrom<
						Data[Key] | (Value extends null | undefined ? undefined : never),
						`${Prefix}.${Key}`,
						Expected,
						[...Depth, 0]
					>;
				}[keyof Data & string]
		: never;

// The conditionals on `Path` and `Scope` keep the union from being shown
// under the name of the alias.
type PathsFrom<
	Value,
	Path extends string,
	Expected,
	Depth extends unknown[],
> = Path extends unknown
	?
			| ([Value] extends [Expected] ? Path : never)
			| Below<Value, Path, Expected, Depth>
	: never;

/** Every reference of `Scope` whose value fits `Expected` (three keys deep at most). */
export type StepReferencesOf<Scope, Expected = unknown> = Scope extends unknown
	? {
			[Root in keyof Scope & string]-?: Root extends "env"
				? Below<Scope[Root], `$${Root}`, Expected, [0]>
				: PathsFrom<Scope[Root], `$${Root}`, Expected, []>;
		}[keyof Scope & string]
	: never;

/**
 * The references of `Scope` that fit `Expected`, or `Expected` itself when
 * none does, so that the error names the type that is taken rather than `never`.
 */
type Suggested<Expected, Scope> = [StepReferencesOf<Scope, Expected>] extends [
	infer References,
]
	? [References] extends [never]
		? Expected
		: References
	: never;

declare const Exact: unique symbol;

/** `Scope`, for values a function gets as they are: no step parses them. */
type Exactly<Scope> = Scope & { readonly [Exact]: true };

/** Marks the scope of a `return`: the answer is read, so a `readonly` list is taken where a list is. */
declare const Answered: unique symbol;

/** `Expected`, each list of it as a `readonly` one. */
type ReadonlyList<Expected> = Expected extends (infer Item)[]
	? readonly Item[]
	: Expected;

/** `Expected`, and the id of another entity (`OwnerId`, a text or a number) where it takes one of the two. */
type OrOwnerId<Expected> = [string] extends [Expected]
	? Expected | number
	: [number] extends [Expected]
		? Expected | string
		: Expected;

/**
 * `Reference` when it names a value of `Scope` that fits `Expected`; else the
 * references that would, and, when it only fails because it may be
 * `undefined`, a hint to ensure it exists first.
 */
type CheckReference<Reference, Expected, Scope> = [
	StepReferenceType<Scope, Reference>,
] extends [infer Type]
	? [Type] extends [never]
		? Suggested<Expected, Scope>
		: [Type] extends [Expected]
			? Reference
			: [Scope, Type] extends [
						{ readonly [Answered]: true },
						ReadonlyList<Expected>,
					]
				? Reference
				: [string | number] extends [Type]
					? // An `OwnerId` is parsed, or looked up, as the id of any strategy.
						[Scope] extends [{ readonly [Exact]: true }]
						? CheckMissing<Reference, Type, Expected, Expected, Scope>
						: [Type] extends [OrOwnerId<Expected>]
							? Reference
							: CheckMissing<
									Reference,
									Type,
									OrOwnerId<Expected>,
									Expected,
									Scope
								>
					: CheckMissing<Reference, Type, Expected, Expected, Scope>
	: never;

/** The error of a `Reference` of `Type`, which would be right when `Taken` takes it without `undefined`. */
type CheckMissing<Reference, Type, Taken, Expected, Scope> = [
	NonNullable<Type>,
] extends [Taken]
	?
			| Suggested<Expected, Scope>
			| `${Reference & string} may be undefined: ensure it exists first`
	: Suggested<Expected, Scope>;

// -------------------------------------------------------------------- values

type Primitive = string | number | boolean | null;

/** The type of the key `Key` in what `Expected` takes, over each object of it. */
type ExpectedAt<Expected, Key> = Expected extends object
	? Key extends keyof Expected
		? Expected[Key]
		: never
	: never;

/** The keys `Expected` takes in a mapping. */
type KnownKeys<Expected> = Expected extends object ? keyof Expected : never;

/** The keys the plain objects of `Expected` require (a record instance is not built from a mapping). */
type RequiredKeys<Expected> = Expected extends { readonly [Meta]: unknown }
	? never
	: Expected extends object
		? {
				[Key in keyof Expected]-?: undefined extends Expected[Key]
					? never
					: Key;
			}[keyof Expected]
		: never;

/** The keys of `Value` that `Expected` takes, each checked; the others are excess properties. */
// The conditional keeps the mapping from being shown under the name of the alias.
type CheckKeys<Value, Expected, Scope> = Value extends unknown
	? [keyof Value & KnownKeys<Expected>] extends [never]
		? { readonly [Key in keyof Value]: never }
		: {
				readonly [Key in keyof Value as Key extends KnownKeys<Expected>
					? Key
					: never]: StepValueCheck<
					Value[Key],
					ExpectedAt<Expected, Key>,
					Scope
				>;
			}
	: never;

/** The objects of `Expected` that have a key of `Value`. */
type SharingKeys<Value, Expected> = Expected extends object
	? [keyof Value & keyof Expected] extends [never]
		? never
		: Expected
	: never;

/**
 * `true` when `Value` has every key of one of the objects of `Expected`: a
 * range is no `{ in }`, and `{ contains, exact }` is no `{ startsWith, exact }`.
 */
type IsWhole<Value, Expected> = true extends (
	Expected extends unknown
		? [Exclude<RequiredKeys<Expected>, keyof Value>] extends [never]
			? true
			: false
		: never
)
	? true
	: false;

type CheckMapping<Value, Expected, Scope> = unknown extends Expected
	? {
			readonly [Key in keyof Value]: StepValueCheck<Value[Key], unknown, Scope>;
		}
	: [Exclude<RequiredKeys<Expected>, keyof Value>] extends [never]
		? CheckKeys<Value, Expected, Scope>
		: IsWhole<Value, SharingKeys<Value, Expected>> extends true
			? CheckKeys<Value, Expected, Scope>
			: CheckKeys<Value, Expected, Scope> & {
					readonly [Key in Exclude<
						RequiredKeys<Expected>,
						keyof Value
					>]: ExpectedAt<Expected, Key>;
				};

type ElementAt<Expected, Index> = unknown extends Expected
	? unknown
	: Expected extends readonly unknown[]
		? Index extends keyof Expected
			? Expected[Index]
			: Expected[number]
		: never;

/**
 * What the step value `Value` must be where `Expected` is taken: itself when
 * it fits; else, for a reference, the references that would fit, and for a
 * literal, `Expected`. A mapping is checked key by key, a list item by item,
 * and `{ expr }` by its operands and by what it gives.
 */
export type StepValueCheck<Value, Expected, Scope> = [Value] extends [
	`$${string}`,
]
	? CheckReference<Value, Expected, Scope>
	: [Value] extends [Primitive]
		? [Value] extends [Expected]
			? Value
			: Expected
		: [Value] extends [{ readonly literal: unknown }]
			? Value
			: [Value] extends [readonly unknown[]]
				? {
						readonly [Index in keyof Value]: StepValueCheck<
							Value[Index],
							ElementAt<Expected, Index>,
							Scope
						>;
					}
				: [Value] extends [Computed<infer Expression>]
					? [keyof Value] extends ["expr"]
						? [ComputedType<Expression, Scope>] extends [Expected]
							? { readonly expr: CheckExpression<Expression, Scope> }
							: Expected
						: CheckMapping<Value, Expected, Scope>
					: [Value] extends [{ readonly view: infer Viewed extends AnyView }]
						? CheckView<Value, Viewed, Expected, Scope>
						: [Value] extends [object]
							? CheckMapping<Value, Expected, Scope>
							: Value;

/** `{ view, of }`: `of` is a value the view takes, or a list of them, and what it gives is taken. */
type CheckView<Value, Viewed, Expected, Scope> = Value extends {
	readonly of: infer Reference;
}
	? NonNullable<StepReferenceType<Scope, Reference>> extends readonly unknown[]
		? [readonly ViewOutput<Viewed>[]] extends [Readonly<Expected>]
			? CheckViewed<
					Viewed,
					Reference,
					readonly ViewSourceOf<Viewed>[],
					Extract<Expected, undefined>,
					Scope
				>
			: Expected
		: [ViewOutput<Viewed>] extends [Expected]
			? CheckViewed<
					Viewed,
					Reference,
					ViewSourceOf<Viewed>,
					Extract<Expected, undefined>,
					Scope
				>
			: Expected
	: { readonly view: Viewed; readonly of: StepReferencesOf<Scope> };

/** `Lacking` is `undefined` where what the view gives may be left out: so may its source. */
type CheckViewed<Viewed, Reference, Source, Lacking, Scope> = {
	readonly view: Viewed;
	readonly of: CheckReference<Reference, Source | Lacking, Scope>;
};

type ViewOutput<Viewed> = Viewed extends {
	readonly properties: infer Properties extends IBlueprintCollection;
}
	? BlueprintValue<Properties>
	: never;

/** The parameter `Index` of a function whose parameters are `Parameters`. */
type ParameterAt<
	Parameters extends readonly unknown[],
	Index,
> = Index extends keyof Parameters
	? Parameters[Index]
	: number extends Parameters["length"]
		? Parameters[number]
		: undefined;

/** What the `args` of a call must be: each against its parameter, or one reference to a list. */
type CheckArgs<Args, Parameters extends readonly unknown[], Scope> = [
	Args,
] extends [`$${string}`]
	? CheckReference<Args, readonly unknown[], Scope>
	: {
			readonly [Index in keyof Args]: StepValueCheck<
				Args[Index],
				ParameterAt<Parameters, Index>,
				Scope
			>;
		};

// --------------------------------------------------------------------- steps

// biome-ignore lint/suspicious/noExplicitAny: any function
type Fn = (...args: any[]) => unknown;

type ParametersOf<Value> = [Value] extends [Fn] ? Parameters<Value> : unknown[];
type FirstParameter<Value> = [Value] extends [never]
	? unknown
	: [Value] extends [Fn]
		? Parameters<Value>[0]
		: unknown;
type ResultOf<Value> = [Value] extends [Fn]
	? Awaited<ReturnType<Value>>
	: unknown;

/** `Dependencies[Key][Member]`, or `unknown`. */
type MemberOf<Dependencies, Key, Member> = Key extends keyof Dependencies
	? Member extends keyof Dependencies[Key]
		? Dependencies[Key][Member]
		: unknown
	: unknown;

/** The method `"users.findByEmail"` names among `Dependencies`. */
type FindMethod<Dependencies, Target> =
	Target extends `${infer Repository}.${infer Action}`
		? MemberOf<Dependencies, Repository, Action>
		: unknown;

/** The method `"search.index"` names of the service among `Dependencies`. */
type ServiceMethod<Dependencies, Target> =
	Target extends `${infer Key}.${infer Method}`
		? Key extends keyof Dependencies
			? MemberOf<
					{
						readonly value: Dependencies[Key] extends ServiceDeclaration<
							infer Value
						>
							? Value
							: unknown;
					},
					"value",
					Method
				>
			: unknown
		: unknown;

/** The members of a record no `invoke` may call. */
type ForbiddenMethod =
	| "set"
	| "emit"
	| "constructor"
	| "toLocaleString"
	| "valueOf"
	| "hasOwnProperty"
	| "isPrototypeOf"
	| "propertyIsEnumerable";

/** The public methods of the record `Record`: what `invoke.method` names. */
type StepInvokeMethod<Record> = Record extends unknown
	? {
			[Key in keyof Record & string]-?: Record[Key] extends Fn ? Key : never;
		}[Exclude<keyof Record & string, ForbiddenMethod>]
	: never;

type ChangeOf<Record> = Record extends { readonly change: infer Change }
	? Change
	: never;

type UseCaseOf<Dependencies, Key> = Key extends keyof Dependencies
	? Dependencies[Key] extends AnyUseCaseClass
		? Dependencies[Key]
		: never
	: never;

/** A step that calls `Method` with its `args`: `[checked step, result]`. */
type CallStep<Step, Method, Scope> = [
	{
		readonly [Key in keyof Step]: Key extends "args"
			? CheckArgs<Step[Key], ParametersOf<Method>, Scope>
			: Step[Key];
	},
	ResultOf<Method>,
];

/** How many `args` a step gives: `number` for a reference to a list. */
type CountOfArgs<Step> = [Step] extends [{ readonly args: infer Args }]
	? Args extends readonly unknown[]
		? Args["length"]
		: number
	: 0;

/** What the function of a `run` gets after its `args`: a type, as a `Record<string, unknown>` does not take an interface. */
type RunExtra = {
	// biome-ignore lint/suspicious/noExplicitAny: a function may type what it reads of them
	readonly context: any;
	// biome-ignore lint/suspicious/noExplicitAny: a function may type what it reads of them
	readonly dependencies: any;
};

/** A `run`, whose function must take what it gets after the `args` when it has a parameter there. */
type RunStep<Step, Run, Scope> =
	number extends CountOfArgs<Step>
		? CallStep<Step, Run, Exactly<Scope>>
		: [ParameterAt<ParametersOf<Run>, `${CountOfArgs<Step>}`>] extends [
					infer After,
				]
			? [After] extends [undefined]
				? CallStep<Step, Run, Exactly<Scope>>
				: [RunExtra] extends [After]
					? CallStep<Step, Run, Exactly<Scope>>
					: [
							Omit<Step, "fn"> & {
								readonly fn: "the parameter after the args gets { context, dependencies }, which it does not take: give its arg, or wrap the function";
							},
							ResultOf<Run>,
						]
			: never;

/**
 * A call of a method of a service. With another number of `args` than it
 * takes, it needs its parameters: no blueprint checks the call when it runs.
 */
type ServiceStep<Step, Method, Scope> =
	number extends CountOfArgs<Step>
		? CallStep<Step, Method, Exactly<Scope>>
		: [CountOfArgs<Step>] extends [ParametersOf<Method>["length"]]
			? CallStep<Step, Method, Exactly<Scope>>
			: [
					Omit<Step, "args"> & { readonly args: ParametersOf<Method> },
					ResultOf<Method>,
				];

/** The repositories of the includes of a step, as a read in code names them. */
type IncludesOf<Includes, Dependencies> = {
	readonly [Name in keyof Includes]: {
		readonly repository: Name extends keyof Dependencies
			? Dependencies[Name]
			: never;
	} & (Includes[Name] extends { readonly count: true }
		? { readonly count: true }
		: unknown) &
		(Includes[Name] extends { readonly give: infer Give }
			? { readonly give: Give }
			: unknown);
};

/**
 * `Includes` with only what changes what a read gives. Without it, Bun's
 * checker does not read `count: true` in an include that holds another key.
 */
type ResultKeys<Includes> = {
	readonly [Name in keyof Includes]: Pick<
		Includes[Name],
		Extract<keyof Includes[Name], "count" | "give">
	>;
};

/** What a read that gives `Result` gives with `Includes`. */
type IncludedIn<Result, Includes> = Result extends undefined
	? undefined
	: Result extends readonly (infer Entity)[]
		? WithIncludes<Entity, Includes>[]
		: Result extends { readonly items: readonly (infer Entity)[] }
			? Omit<Result, "items"> & {
					readonly items: readonly WithIncludes<Entity, Includes>[];
				}
			: WithIncludes<Result, Includes>;

/** What an `aggregate` gives, of the `by` and `give` its step writes, as a call in code does. */
type AggregatedBy<Step, Repository> = [Step, Repository] extends [
	{ readonly args: readonly [infer Options] },
	RepositoryAggregate<infer Entity>,
]
	? Options extends { readonly give: infer Give }
		? AggregateRow<
				Entity,
				Options extends { readonly by: infer By extends readonly unknown[] }
					? By
					: readonly [],
				Give
			>[]
		: never
	: never;

/** A `find` of `aggregate`: `[checked step, result]`. */
type AggregateStep<Step, Repository, Method, Scope> =
	CallStep<Step, Method, Scope> extends [infer Checked, infer Result]
		? [
				Checked,
				[AggregatedBy<Step, Repository>] extends [never]
					? Result
					: AggregatedBy<Step, Repository>,
			]
		: never;

/** A `find` with `include`: `[checked step, result]`. */
type IncludeStep<Step, Includes, Method, Dependencies, Scope> =
	CallStep<Step, Method, Scope> extends [infer Checked, infer Result]
		? [
				{
					readonly [Key in keyof Checked]: Key extends "include"
						? StepValueCheck<Checked[Key], unknown, Scope>
						: Checked[Key];
				},
				IncludedIn<Result, IncludesOf<ResultKeys<Includes>, Dependencies>>,
			]
		: never;

/** A step whose `Field` is checked against `Expected`: `[checked step, result]`. */
type ValueStep<Step, Field, Expected, Result, Scope> = [
	{
		readonly [Key in keyof Step]: Key extends Field
			? StepValueCheck<Step[Key], Expected, Scope>
			: Step[Key];
	},
	Result,
];

/** The value `{ expr: Expression }`; what holds a list or a `literal` is a mapping. */
type Computed<Expression extends object> = {
	readonly expr: Expression extends
		| readonly unknown[]
		| { readonly literal: unknown }
		? never
		: Expression;
};

/** The type of what `Expression` gives: a boolean for every operator but `coalesce` and `concat`. */
type ComputedType<Expression, Scope> = [Expression] extends [
	{ readonly coalesce: infer Operands extends readonly unknown[] },
]
	? FirstThere<Operands, Scope>
	: [Expression] extends [{ readonly concat: readonly (infer Each)[] }]
		? [Each extends unknown ? OperandType<Each, Scope> : never] extends [
				string | number,
			]
			? string
			: string | undefined
		: boolean;

/** The type of the first of `Operands` that is neither `undefined` nor `null`, else of the last. */
type FirstThere<
	Operands extends readonly unknown[],
	Scope,
> = Operands extends readonly [infer First, ...infer Rest]
	? OperandType<First, Scope> extends infer Type
		? Rest extends readonly []
			? Type
			: [Type] extends [NonNullable<Type>]
				? Type
				: NonNullable<Type> | FirstThere<Rest, Scope>
		: never
	: unknown;

type OperandType<Operand, Scope> = [Operand] extends [`$${string}`]
	? StepReferenceType<Scope, Operand>
	: [Operand] extends [Primitive]
		? Operand
		: [Operand] extends [{ readonly literal: infer Literal }]
			? Literal
			: [Operand] extends [readonly unknown[]]
				? {
						readonly [Index in keyof Operand]: OperandType<
							Operand[Index],
							Scope
						>;
					}
				: ComputedType<Operand, Scope>;

/** What an ordering operator compares, and `concat` joins; anything else gives `false`, or `undefined`, so a value that may be absent is taken. */
type Ordered = string | number | null | undefined;

/** An operand of an expression: a reference to something in scope, a literal, a list or an expression. */
type CheckOperand<Operand, Expected, Scope> = [Operand] extends [`$${string}`]
	? CheckReference<Operand, Expected, Scope>
	: [Operand] extends [Primitive]
		? [Operand] extends [Expected]
			? Operand
			: Expected
		: [Operand] extends [{ readonly literal: unknown }]
			? Operand
			: [Operand] extends [readonly unknown[]]
				? CheckOperands<Operand, unknown, Scope>
				: CheckExpression<Operand, Scope>;

type CheckOperands<Operands, Expected, Scope> = {
	readonly [Index in keyof Operands]: CheckOperand<
		Operands[Index],
		Expected,
		Scope
	>;
};

/** An expression with each of its operands checked. */
type CheckExpression<Expression, Scope> = {
	readonly [Operator in keyof Expression]: [Expression[Operator]] extends [
		readonly unknown[],
	]
		? CheckOperands<
				Expression[Operator],
				Operator extends "lt" | "lte" | "gt" | "gte" | "concat"
					? Ordered
					: unknown,
				Scope
			>
		: CheckOperand<Expression[Operator], unknown, Scope>;
};

/** A step whose `Field` is an expression. */
type ExpressionStep<Step, Field, Scope> = [
	{
		readonly [Key in keyof Step]: Key extends Field
			? CheckExpression<Step[Key], Scope>
			: Key extends "details"
				? StepValueCheck<Step[Key], unknown, Scope>
				: Step[Key];
	},
	unknown,
];

/** An `ensure` of a scope of the caller, whose `value` is a text. */
type HoldsStep<Step, Scope> = [
	{
		readonly [Key in keyof Step]: Key extends "value"
			? StepValueCheck<Step[Key], string, Scope>
			: Key extends "details"
				? StepValueCheck<Step[Key], unknown, Scope>
				: Step[Key];
	},
	unknown,
];

type InvokeStep<Step, Record, Scope> = [Record] extends [never]
	? ValueStep<Step, "invoke", object, unknown, Scope>
	: [Step] extends [{ readonly method: infer Method }]
		? Method extends keyof Record
			? CallStep<Step, Record[Method], Exactly<Scope>>
			: [
					{
						readonly [Key in keyof Step]: Key extends "method"
							? StepInvokeMethod<Record>
							: Step[Key];
					},
					unknown,
				]
		: [Step, unknown];

/** `Type`, and `null` too for a step with `clear`. */
type OrCleared<Step, Type> = [Step] extends [{ readonly clear: string }]
	? Type | null
	: Type;

/** A list of names, each of `Allowed`. */
type CheckNames<Names, Allowed> = {
	readonly [Index in keyof Names]: Names[Index] extends Allowed
		? Names[Index]
		: Allowed;
};

/** A `change` of the `keys` that `from` gives, each against its change method. */
type ChangeFromStep<Step, Name, Record, Scope> = [
	{
		readonly [Key in keyof Step]: Key extends "keys"
			? CheckNames<Step[Key], keyof ChangeOf<Record> & string>
			: Key extends "from"
				? StepValueCheck<
						Step[Key],
						{
							readonly [Change in Name & keyof ChangeOf<Record>]?:
								| OrCleared<Step, FirstParameter<ChangeOf<Record>[Change]>>
								| undefined;
						},
						Scope
					>
				: Step[Key];
	},
	Record,
];

type ChangeStep<Step, Record, Scope> = [Record] extends [never]
	? ValueStep<Step, "change", object, unknown, Scope>
	: [Step] extends [{ readonly keys: readonly (infer Name)[] }]
		? ChangeFromStep<Step, Name, Record, Scope>
		: ChangeKeyStep<Step, Record, Scope>;

/** A `change` of one key. */
type ChangeKeyStep<Step, Record, Scope> = [Step] extends [
	{ readonly key: infer Name },
]
	? Name extends keyof ChangeOf<Record>
		? ValueStep<
				Step,
				"value",
				// With `ifPresent: true`, an absent value skips the change.
				[Step] extends [{ readonly ifPresent: true }]
					? OrCleared<Step, FirstParameter<ChangeOf<Record>[Name]>> | undefined
					: OrCleared<Step, FirstParameter<ChangeOf<Record>[Name]>>,
				Record,
				Scope
			>
		: [
				{
					readonly [Key in keyof Step]: Key extends "key"
						? keyof ChangeOf<Record> & string
						: Step[Key];
				},
				Record,
			]
	: [Step, Record];

/** `[what Step must be, what it gives to its as]`, read against `Scope`; with a `when`, what the condition finds to exist does. */
type CheckStep<Step, Dependencies, Scope, Response> = [Step] extends [
	{ readonly when: infer Condition },
]
	? CheckKind<
			Step,
			Dependencies,
			Scope & Existing<Condition, Scope>,
			Response
		> extends [infer Checked, infer Result]
		? [
				{
					readonly [Key in keyof Checked]: Key extends "when"
						? CheckExpression<Condition, Scope>
						: Checked[Key];
				},
				Result | undefined,
			]
		: never
	: CheckKind<Step, Dependencies, Scope, Response>;

/** `CheckStep`, by the kind of the step. */
type CheckKind<Step, Dependencies, Scope, Response> = [Step] extends [
	{ readonly patch: infer Repository },
]
	? PatchStep<Step, MemberOf<Dependencies, Repository, "patch">, Scope>
	: [Step] extends [ManyStepShape]
		? ManyStep<Step, Dependencies, Scope>
		: [Step] extends [{ readonly find: infer Target }]
			? [Step] extends [{ readonly include: infer Includes }]
				? IncludeStep<
						Step,
						Includes,
						FindMethod<Dependencies, Target>,
						Dependencies,
						Scope
					>
				: Target extends `${infer Repository}.aggregate`
					? AggregateStep<
							Step,
							Dependencies[Repository & keyof Dependencies],
							FindMethod<Dependencies, Target>,
							Scope
						>
					: CallStep<Step, FindMethod<Dependencies, Target>, Scope>
			: [Step] extends [{ readonly run: unknown; readonly fn: infer Run }]
				? RunStep<Step, Run, Scope>
				: [Step] extends [{ readonly service: infer Target }]
					? ServiceStep<Step, ServiceMethod<Dependencies, Target>, Scope>
					: [Step] extends [{ readonly invoke: infer Reference }]
						? InvokeStep<
								Step,
								NonNullable<StepReferenceType<Scope, Reference>>,
								Scope
							>
						: [Step] extends [{ readonly change: infer Reference }]
							? ChangeStep<
									Step,
									NonNullable<StepReferenceType<Scope, Reference>>,
									Scope
								>
							: [Step] extends [
										{
											readonly build: abstract new (
												value: infer Input,
											) => infer Built;
										},
									]
								? ValueStep<Step, "values", Input, Built, Scope>
								: [Step] extends [{ readonly call: infer Name }]
									? ValueStep<
											Step,
											"input",
											UseCaseInput<UseCaseOf<Dependencies, Name>>,
											UseCaseResponse<UseCaseOf<Dependencies, Name>>,
											Scope
										>
									: [Step] extends [{ readonly increment: infer Repository }]
										? // Before create, which it holds too.
											IncrementStep<
												Step,
												MemberOf<Dependencies, Repository, "increment">,
												Scope
											>
										: [Step] extends [{ readonly create: infer Repository }]
											? WriteStep<
													Step,
													MemberOf<Dependencies, Repository, "create">,
													Scope
												>
											: [Step] extends [{ readonly update: infer Repository }]
												? WriteStep<
														Step,
														MemberOf<Dependencies, Repository, "update">,
														Scope
													>
												: [Step] extends [{ readonly delete: infer Repository }]
													? WriteStep<
															Step,
															MemberOf<Dependencies, Repository, "delete">,
															Scope
														>
													: [Step] extends [
																{ readonly restore: infer Repository },
															]
														? WriteStep<
																Step,
																MemberOf<Dependencies, Repository, "restore">,
																Scope
															>
														: [Step] extends [{ readonly return: unknown }]
															? ValueStep<
																	Step,
																	"return",
																	ResponseInput<Response>,
																	unknown,
																	Scope & { readonly [Answered]: true }
																>
															: [Step] extends [{ readonly enqueue: unknown }]
																? ValueStep<
																		Step,
																		"input" | "delay" | "at" | "key",
																		unknown,
																		DeliveryReceipt,
																		Scope
																	>
																: [Step] extends [{ readonly ensure: "holds" }]
																	? HoldsStep<Step, Scope>
																	: [Step] extends [{ readonly ensure: object }]
																		? ExpressionStep<Step, "ensure", Scope>
																		: [Step] extends [
																					{ readonly cases: infer Chooser },
																				]
																			? [
																					CheckCases<
																						Step,
																						Chooser,
																						Dependencies,
																						Scope,
																						Response
																					>,
																					unknown,
																				]
																			: [Step] extends [
																						{
																							readonly each: infer List;
																							readonly item: infer Item extends
																								string;
																							readonly steps: infer Steps;
																						},
																					]
																				? EachStep<
																						Step,
																						Steps,
																						Dependencies,
																						Scope,
																						Scope & {
																							readonly [Name in Item]: ItemOf<
																								StepReferenceType<Scope, List>
																							>;
																						},
																						Response
																					>
																				: [Step] extends [
																							{
																								readonly try: infer Tried;
																								readonly catch: infer Handlers;
																							},
																						]
																					? [
																							CheckTry<
																								Step,
																								Tried,
																								Handlers,
																								Dependencies,
																								Scope,
																								Response
																							>,
																							unknown,
																						]
																					: // ensure: references only
																						ValueStep<
																							Step,
																							"value" | "other" | "details",
																							unknown,
																							unknown,
																							Scope
																						>;

/** What the response `Response` takes (the fields of a blueprint, or a list), or anything when it is not known. */
type ResponseInput<Response> = [Response] extends [IBlueprintCollection]
	? BlueprintInput<Response>
	: [Response] extends [AnyBlueprintList]
		? StandardSchemaV1.InferInput<Response>
		: unknown;

type WriteStep<Step, Method, Scope> = ValueStep<
	Step,
	"value",
	FirstParameter<Method>,
	ResultOf<Method>,
	Scope
>;

/** An `increment`: its `id`, `by` and `create` against what the method takes. */
type IncrementStep<Step, Method, Scope> =
	ParametersOf<Method> extends [infer Id, infer Deltas, (infer Options)?]
		? [
				{
					readonly [Key in keyof Step]: Key extends "id"
						? StepValueCheck<Step[Key], Id, Scope>
						: Key extends "by"
							? StepValueCheck<Step[Key], Deltas, Scope>
							: Key extends "create"
								? StepValueCheck<
										Step[Key],
										ExpectedAt<NonNullable<Options>, "create">,
										Scope
									>
								: Step[Key];
				},
				ResultOf<Method>,
			]
		: ValueStep<Step, "id" | "by" | "create", unknown, unknown, Scope>;

/** A `patch`: its `id`, `set` and `where` against what the method takes. */
type PatchStep<Step, Method, Scope> =
	ParametersOf<Method> extends [infer Id, infer Set, (infer Options)?]
		? [
				{
					readonly [Key in keyof Step]: Key extends "id"
						? StepValueCheck<Step[Key], Id, Scope>
						: Key extends "set"
							? StepValueCheck<Step[Key], Set, Scope>
							: Key extends "where"
								? StepValueCheck<
										Step[Key],
										ExpectedAt<NonNullable<Options>, "where">,
										Scope
									>
								: Step[Key];
				},
				ResultOf<Method>,
			]
		: ValueStep<Step, "id" | "set" | "where", unknown, unknown, Scope>;

/** The steps that write many rows. */
type ManyStepShape =
	| { readonly patchMany: unknown }
	| { readonly incrementMany: unknown }
	| { readonly deleteMany: unknown };

/** One of them: its `where`, `set` and `by` against what the method takes. */
type ManyStep<Step, Dependencies, Scope> = Step extends {
	readonly [Kind in
		| "patchMany"
		| "incrementMany"
		| "deleteMany" as Kind extends keyof Step ? Kind : never]: infer Repository;
}
	? FirstParameter<
			MemberOf<
				Dependencies,
				Repository,
				Extract<keyof Step, "patchMany" | "incrementMany" | "deleteMany">
			>
		> extends infer Options
		? [
				{
					readonly [Key in keyof Step]: Key extends "where" | "set" | "by"
						? StepValueCheck<Step[Key], ExpectedAt<Options, Key>, Scope>
						: Step[Key];
				},
				RepositoryManyResult,
			]
		: never
	: never;

/** `{ a: { b: {} } }` for `"a.b"`: with a scope, that value without `undefined` and `null`. */
type AtPath<Path extends string, Scope> = Path extends `delivery.${string}`
	? // One value of the delivery is there when the call runs for one.
		"delivery" extends keyof Scope
		? unknown
		: { readonly delivery: CurrentDeliveryInfo }
	: Path extends `${infer Head}.${infer Tail}`
		? { readonly [Key in Head]: AtPath<Tail, never> }
		: // biome-ignore lint/complexity/noBannedTypes: what is neither undefined nor null
			{ readonly [Key in Path]: {} };

/** What `Scope` holds for sure when `Expression` is `true`: what it says `exists`, alone or in an `and`. */
type Existing<Expression, Scope> = [Expression] extends [
	{ readonly exists: `$${infer Path}` },
]
	? AtPath<Path, Scope>
	: [Expression] extends [{ readonly and: readonly (infer Each)[] }]
		? // Each as a parameter, so that one that says nothing does not hide the rest.
			(
				Each extends unknown
					? (value: Existing<Each, Scope>) => void
					: never
			) extends (value: infer All) => void
			? All
			: never
		: unknown;

/** What `Scope` holds for sure after a `return` that ran only when `Expression` is `true`. */
type Remaining<Expression, Scope> = [Expression] extends [
	{ readonly not: infer Negated },
]
	? Existing<Negated, Scope>
	: unknown;

/** The scope after `Step`: its result bound to its `as`, a value it ensures exists, or what its cases bind. */
type ScopeAfter<Step, Result, Dependencies, Scope, Response> = [Step] extends [
	{ readonly as: infer Name extends string },
]
	? Scope & { readonly [Key in Name]: Result }
	: [Step] extends [{ readonly when: infer Condition }]
		? [Step] extends [{ readonly return: unknown }]
			? Scope & Remaining<Condition, Scope>
			: Scope
		: [Step] extends [
					{ readonly ensure: "exists"; readonly value: `$${infer Name}` },
				]
			? Scope & AtPath<Name, Scope>
			: [Step] extends [{ readonly ensure: infer Expression extends object }]
				? Scope & Existing<Expression, Scope>
				: [Step] extends [{ readonly cases: infer Chooser }]
					? ScopeAfterCases<
							EndOfCases<Step, Chooser, Dependencies, Scope, Response>,
							Scope
						>
					: [Step] extends [
								{ readonly try: infer Tried; readonly catch: infer Handlers },
							]
						? ScopeAfterCases<
								| EndOf<Tried, Dependencies, Scope, Response>
								| EndOfHandlers<Handlers, Dependencies, Scope, Response>,
								Scope
							>
						: Scope;

// --------------------------------------------------------------------- cases

/** The scope of a list of a `cases` step: in `present`, the value that chose it is there. */
type ScopeIn<Field, Chooser, Scope> = Field extends "present"
	? Chooser extends `$${infer Path}`
		? Scope & AtPath<Path, Scope>
		: Scope
	: Scope;

/** The lists of a `cases` step, each checked in a scope of its own. */
type CheckCases<Step, Chooser, Dependencies, Scope, Response> = {
	readonly [Field in keyof Step]: Field extends "cases"
		? CheckReference<Step[Field], unknown, Scope>
		: Field extends "of"
			? {
					readonly [Name in keyof Step[Field]]: CheckBranch<
						Step[Field][Name],
						Dependencies,
						Scope,
						Response
					>;
				}
			: Field extends "present" | "absent" | "default"
				? CheckBranch<
						Step[Field],
						Dependencies,
						ScopeIn<Field, Chooser, Scope>,
						Response
					>
				: Step[Field];
};

type CheckBranch<Steps, Dependencies, Scope, Response> = [Steps] extends [
	readonly unknown[],
]
	? CheckSteps<Steps, Dependencies, Scope, Response>
	: Steps;

/** The scope a list ends with; `never` when it returns, as no step reads it then. */
type EndOf<Steps, Dependencies, Scope, Response> = [Steps] extends [
	readonly [infer Step, ...infer Rest],
]
	? [Step] extends [{ readonly return: unknown }]
		? [Step] extends [{ readonly when: unknown }]
			? EndOfRest<Step, Rest, Dependencies, Scope, Response>
			: never
		: EndOfRest<Step, Rest, Dependencies, Scope, Response>
	: Scope;

type EndOfRest<Step, Rest, Dependencies, Scope, Response> =
	CheckStep<Step, Dependencies, Scope, Response> extends [unknown, infer Result]
		? EndOf<
				Rest,
				Dependencies,
				ScopeAfter<Step, Result, Dependencies, Scope, Response>,
				Response
			>
		: never;

/** The scopes the lists of a `cases` step may end with, and `Scope` itself when some value has no list. */
type EndOfCases<Step, Chooser, Dependencies, Scope, Response> = [Step] extends [
	{ readonly of: infer Of },
]
	?
			| {
					[Name in keyof Of]: EndOf<Of[Name], Dependencies, Scope, Response>;
			  }[keyof Of]
			| ([Step] extends [{ readonly default: infer Steps }]
					? EndOf<Steps, Dependencies, Scope, Response>
					: Scope)
	:
			| ([Step] extends [{ readonly present: infer Steps }]
					? EndOf<
							Steps,
							Dependencies,
							ScopeIn<"present", Chooser, Scope>,
							Response
						>
					: // Left out, it is a list with no steps.
						ScopeIn<"present", Chooser, Scope>)
			| ([Step] extends [{ readonly absent: infer Steps }]
					? EndOf<Steps, Dependencies, Scope, Response>
					: Scope);

/** `Scope` with the names every one of `Ends` binds, and what every one of them found to exist. */
type ScopeAfterCases<Ends, Scope> = [Ends] extends [never]
	? Scope
	: Scope & {
			// Not a mapping of each end on its own, which would keep what only one binds.
			readonly [Name in Extract<keyof Ends, string>]: Ends[Name];
		};

// ----------------------------------------------------------------------- try

/** The lists of a `try`, each checked in a scope of its own: that of its `catch` does not have what it bound. */
type CheckTry<Step, Tried, Handlers, Dependencies, Scope, Response> = {
	readonly [Field in keyof Step]: Field extends "try"
		? CheckBranch<Tried, Dependencies, Scope, Response>
		: Field extends "catch"
			? {
					readonly [Index in keyof Handlers]: CheckHandler<
						Handlers[Index],
						Dependencies,
						Scope,
						Response
					>;
				}
			: Step[Field];
};

type CheckHandler<Handler, Dependencies, Scope, Response> = [Handler] extends [
	{ readonly steps: infer Steps },
]
	? {
			readonly [Field in keyof Handler]: Field extends "steps"
				? CheckBranch<
						Steps,
						Dependencies,
						HandlerScope<Handler, Scope>,
						Response
					>
				: Field extends "when"
					? CheckExpression<Handler[Field], Scope>
					: Handler[Field];
		}
	: Handler;

/** The scope of the steps of a handler: what its `when` finds to exist does, and its `as` has the name of the error. */
type HandlerScope<Handler, Scope> = Scope &
	([Handler] extends [{ readonly when: infer Condition }]
		? Existing<Condition, Scope>
		: unknown) & {
		readonly [Name in HandlerName<Handler>]: { readonly name: string };
	};

type HandlerName<Handler> = [Handler] extends [
	{ readonly as: infer Name extends string },
]
	? Name
	: never;

/** The scopes the handlers of a `try` may end with, each without the error. */
type EndOfHandlers<Handlers, Dependencies, Scope, Response> =
	Handlers extends readonly (infer Handler)[]
		? Handler extends { readonly steps: infer Steps }
			? EndOf<
					Steps,
					Dependencies,
					HandlerScope<Handler, Scope>,
					Response
				> extends infer End
				? [End] extends [never]
					? never
					: {
							readonly [Name in Exclude<
								keyof End,
								HandlerName<Handler>
							>]: End[Name];
						}
				: never
			: never
		: never;

// ---------------------------------------------------------------------- each

type ItemOf<List> = List extends readonly (infer Item)[] ? Item : unknown;

/** An `each`, its steps and `collect` read against `Inner`, the scope with the item; it gives the list of what they collect. */
type EachStep<Step, Steps, Dependencies, Scope, Inner, Response> = [
	{
		readonly [Field in keyof Step]: Field extends "each"
			? CheckReference<Step[Field], readonly unknown[], Scope>
			: Field extends "steps"
				? CheckBranch<Steps, Dependencies, Inner, Response>
				: Field extends "collect"
					? CheckReference<
							Step[Field],
							unknown,
							EndOf<Steps, Dependencies, Inner, Response>
						>
					: Step[Field];
	},
	[Step] extends [{ readonly collect: infer Collect }]
		? Exclude<
				StepReferenceType<EndOf<Steps, Dependencies, Inner, Response>, Collect>,
				undefined
			>[]
		: unknown,
];

/** The steps folded in order, each checked against the scope the earlier ones built. */
type CheckSteps<
	Steps extends readonly unknown[],
	Dependencies,
	Scope,
	Response,
	Checked extends readonly unknown[] = [],
> = [Steps] extends [readonly [infer Step, ...infer Rest]]
	? CheckStep<Step, Dependencies, Scope, Response> extends [
			infer Current,
			infer Result,
		]
		? CheckSteps<
				Rest,
				Dependencies,
				ScopeAfter<Step, Result, Dependencies, Scope, Response>,
				Response,
				[...Checked, Current]
			>
		: never
	: readonly [...Checked];

/**
 * What `useCaseOf` takes as `steps`: the steps, inferred as a tuple, each
 * checked against the values in scope, and the `return` against what the
 * response (the collection `Response`, or a list) takes. Steps that are not a tuple (built at
 * run time) are checked only when the use case is declared.
 */
export type CheckedSteps<
	Steps,
	Input extends IBlueprintCollection,
	Context extends IBlueprintCollection | undefined,
	Dependencies,
	Response extends
		| IBlueprintCollection
		| AnyBlueprintList
		| undefined = undefined,
	Flags extends readonly AnyFlag[] = readonly [],
> = [Steps] extends [readonly [unknown, ...unknown[]]]
	? CheckSteps<
			Steps,
			Dependencies,
			StepsInitialScope<Input, Context, Dependencies> & FlagsScope<Flags>,
			Response
		>
	: Steps;
