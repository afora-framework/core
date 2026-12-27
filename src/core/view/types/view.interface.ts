import type { TInteger, TOptional, TSchema, TUnknown } from "typebox";
import type {
	AnyBlueprint,
	AnyRecordClass,
	BlueprintField,
	BlueprintValue,
	IBlueprint,
	IBlueprintCollection,
	IBlueprintList,
	OptionalProperties,
} from "../../blueprint/types/blueprint.interface";
import type { PropertyClass } from "../../property/property";
import type { StoredField } from "../../property/types/property-options.interface";
import type { IPropertyType } from "../../property/types/property-type.interface";
import type { JsonFieldOf } from "../../record/types/json-blueprint.interface";

/** What a view is declared over: a record, an entity or a blueprint. */
export type ViewSource = AnyRecordClass | AnyBlueprint;

/**
 * The children of a view whose source is the result of a read with `include`,
 * by the name of each include: the class of the children, or `{ count: true }`
 * for their number.
 */
export type ViewIncludes = Readonly<
	Record<string, AnyRecordClass | { readonly count: true }>
>;

/** A path of the source of a view: `$.name`, `$.author.name`, or `$` for the source itself. */
export type ViewPath = `$${string}`;

/** A field of a view that is another view, of a value of the source or of each item of a list. */
export interface NestedView {
	readonly view: AnyView;
	readonly of: ViewPath;
}

/** A field of a view that a function computes from values of the source. */
export interface ComputedViewField {
	/** The name of the function, unique in the view. */
	readonly run: string;
	/** Gives the value of the field, at once: a view reads nothing. */
	// biome-ignore lint/suspicious/noExplicitAny: any function
	readonly fn: (...args: any[]) => unknown;
	/** Paths of the source, or JSON values. */
	readonly args?: readonly unknown[];
	/** The blueprint of the arguments, one field each, in order: they are checked by it. */
	readonly params?: AnyBlueprint;
	/** The field the value is, as in a blueprint. */
	readonly returns: BlueprintField;
}

/** What gives a field of a view its value. */
export type ViewField = ViewPath | NestedView | ComputedViewField;

/** The fields of a view, by the key each has in what it gives. */
export type ViewFields = Readonly<Record<string, ViewField>>;

/** Carries the value a view takes, for the types alone. */
declare const Taken: unique symbol;

/**
 * A view, made by `viewOf`: the blueprint of what it gives, with `present`,
 * which makes it. `Source` is the value it takes.
 *
 * @experimental
 */
export interface View<Source, Properties extends IBlueprintCollection>
	extends IBlueprint<Properties> {
	readonly [Taken]?: Source;
	/** The view of each value, or of the one given; `undefined` for `undefined`. */
	present(values: readonly Source[]): readonly BlueprintValue<Properties>[];
	present(value: Source): BlueprintValue<Properties>;
	present(value: Source | undefined): BlueprintValue<Properties> | undefined;
}

/** Any view, whatever it takes and gives. */
export type AnyView = AnyBlueprint & {
	// biome-ignore lint/suspicious/noExplicitAny: whatever the view takes
	present(value: any): any;
};

/** The value `Viewed` takes. */
export type ViewSourceOf<Viewed> = Viewed extends {
	readonly [Taken]?: infer Source;
}
	? NonNullable<Source>
	: never;

// ------------------------------------------------------------------- source

type InstanceOf<Class> = Class extends AnyRecordClass
	? InstanceType<Class>
	: never;

/** The value a view over `Source` with `Includes` takes. */
export type ViewSourceValue<Source, Includes> = [keyof Includes] extends [never]
	? Source extends AnyRecordClass
		? InstanceType<Source>
		: Source extends { readonly properties: infer Properties }
			? BlueprintValue<Extract<Properties, IBlueprintCollection>>
			: never
	: { readonly entity: InstanceOf<Source> } & {
			readonly [Name in keyof Includes]: Includes[Name] extends AnyRecordClass
				? readonly InstanceType<Includes[Name]>[]
				: number;
		};

/** What the paths of a view over `Source` with `Includes` walk: the JSON of the source. */
type SourceField<Source, Includes> = [keyof Includes] extends [never]
	? JsonFieldOf<Source>
	: IBlueprint<
			{
				[Name in keyof Includes]: Includes[Name] extends AnyRecordClass
					? IBlueprintList<Extract<JsonFieldOf<Includes[Name]>, AnyBlueprint>>
					: PropertyClass<TInteger, number>;
			} & { entity: Extract<JsonFieldOf<Source>, AnyBlueprint> }
		>;

// -------------------------------------------------------------------- paths

type Scalar = string | number | boolean | bigint | null | undefined | Date;
/** What is below a property that holds any value. */
type Anything = PropertyClass<TOptional<TUnknown>, unknown>;

/** The field at `Key` of `Field`; `never` when it has none. */
type ChildOf<Field, Key> = Field extends { readonly properties: infer Fields }
	? Key extends keyof Fields
		? Fields[Key]
		: never
	: Field extends { readonly item: infer Item }
		? Key extends `${number}`
			? Item
			: never
		: Field extends {
					readonly type: IPropertyType<TSchema, infer Value>;
				}
			? [Value] extends [Scalar]
				? never
				: Anything
			: never;

/** Whether a value below `Field` may be missing though its own field is required. */
type MayLack<Field> = Field extends { readonly optional: true }
	? true
	: Field extends { readonly item: unknown }
		? true
		: false;

type Walk<Field, Path extends string, Lacks extends boolean> = [Field] extends [
	never,
]
	? never
	: Path extends `${infer Key}.${infer Rest}`
		? Walk<ChildOf<Field, Key>, Rest, Lacks | MayLack<Field>>
		: AsOptional<ChildOf<Field, Path>, Lacks | MayLack<Field>>;

/** `Field`, optional when something on its path may be missing. */
type AsOptional<Field, Lacks extends boolean> = [Field] extends [never]
	? never
	: true extends Lacks
		? OptionalProperties<{ field: Field }>["field"]
		: Field;

/** The field the path `Path` of `Field` names; `never` when it names none. */
type FieldAt<Field, Path> = Path extends "$"
	? Field
	: Path extends `$.${infer Rest}`
		? Walk<Field, Rest, false>
		: never;

/** The paths of `Field`, three keys deep at most: what an unknown one is replaced by. */
type PathsOf<
	Field,
	Prefix extends string = "$",
	Depth extends unknown[] = [],
> = Depth["length"] extends 3
	? never
	: Field extends { readonly properties: infer Fields }
		? {
				[Key in keyof Fields & string]:
					| `${Prefix}.${Key}`
					| PathsOf<Fields[Key], `${Prefix}.${Key}`, [...Depth, 0]>;
			}[keyof Fields & string]
		: never;

// ------------------------------------------------------------------- fields

/** `Viewed` as a field where the source has `Field`: a list of it for a list. */
type NestedField<Field, Viewed> = [Field] extends [never]
	? never
	: Viewed extends { readonly properties: infer Properties }
		? Field extends { readonly item: unknown; readonly optional: infer Lacks }
			? IBlueprintList<
					IBlueprint<Extract<Properties, IBlueprintCollection>>,
					Extract<Lacks, boolean>
				>
			: Field extends { readonly optional: infer Lacks }
				? IBlueprint<
						Extract<Properties, IBlueprintCollection>,
						Extract<Lacks, boolean>
					>
				: never
		: never;

/** The field of the blueprint of a view that `Given` declares. */
type ViewFieldOf<Given, Source> = Given extends string
	? FieldAt<Source, Given>
	: Given extends { readonly view: infer Viewed; readonly of: infer Path }
		? NestedField<FieldAt<Source, Path>, Viewed>
		: Given extends { readonly returns: infer Returns }
			? JsonFieldOf<StoredField<Returns>>
			: never;

/** The fields of the blueprint of a view over `Source` with `Includes`. */
export type ViewProperties<Source, Includes, Fields> =
	SourceField<Source, Includes> extends infer Walked
		? {
				-readonly [Key in keyof Fields]: Extract<
					ViewFieldOf<Fields[Key], Walked>,
					BlueprintField
				>;
			}
		: never;

type CheckedPath<Path, Source> = [FieldAt<Source, Path>] extends [never]
	? PathsOf<Source>
	: Path;

/** `Fields`, each path that names nothing replaced by those that do. */
export type CheckedViewFields<Source, Includes, Fields> =
	SourceField<Source, Includes> extends infer Walked
		? {
				readonly [Key in keyof Fields]: Fields[Key] extends string
					? CheckedPath<Fields[Key], Walked>
					: Fields[Key] extends { readonly of: infer Path }
						? { readonly view: AnyView; readonly of: CheckedPath<Path, Walked> }
						: Fields[Key] extends { readonly args: infer Args }
							? {
									readonly args: {
										readonly [Index in keyof Args]: Args[Index] extends ViewPath
											? CheckedPath<Args[Index], Walked>
											: Args[Index];
									};
								}
							: unknown;
			}
		: never;
