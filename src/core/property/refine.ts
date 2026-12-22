import type { TSchema } from "typebox";
import { rawTypeOf, schemaOf } from "../schema/schema";
import { Demo } from "../symbols/demo";
import type { AbstractDefineProperty } from "./define-property";
import { demoValueOf } from "./demo-value";
import { recordPropertyLineage } from "./lineage";
import type { AnyPropertyConstructor } from "./types/property-collection.type";
import type { PropertyOptions } from "./types/property-options.interface";
import type { IPropertyType } from "./types/property-type.interface";

/** Options written to the schema as they are. */
const METADATA_KEYS = [
	"title",
	"description",
	"examples",
	"deprecated",
	"readOnly",
	"writeOnly",
] as const;

/** Lower bounds, kept at the highest of the two. */
const LOWER_BOUNDS = {
	min: ["minimum", "minLength"],
	exclusiveMin: ["exclusiveMinimum"],
} as const;

/** Upper bounds, kept at the lowest of the two. */
const UPPER_BOUNDS = {
	max: ["maximum", "maxLength"],
	exclusiveMax: ["exclusiveMaximum"],
} as const;

/**
 * A subclass of `Property` whose instances, `safeParse` and `~standard` use
 * `type`; its own methods and statics are kept, as is its name.
 */
export function derivePropertyOf(
	Property: AnyPropertyConstructor,
	type: IPropertyType<TSchema>,
): AnyPropertyConstructor {
	// biome-ignore lint/suspicious/noExplicitAny: extends whichever property it gets
	const Base = Property as new (value: any) => any;

	class Derived extends Base {
		static readonly type = type;

		protected createDefinition(): AbstractDefineProperty<TSchema> {
			const definition = super.createDefinition();
			// Configurable, so that a class derived from this one can set its own.
			Object.defineProperty(definition, "type", {
				value: type,
				configurable: true,
			});
			return definition;
		}
	}

	Object.defineProperty(Derived, "name", { value: Property.name });
	return Derived as unknown as AnyPropertyConstructor;
}

/** The options that can reject a demo value. */
const CONSTRAINT_KEYS = [
	"min",
	"max",
	"exclusiveMin",
	"exclusiveMax",
	"multipleOf",
	"pattern",
] as const;

/**
 * `base` with the members of `overrides`. A getter is copied as a getter, so
 * that the demo value of a refined property stays unresolved until asked for.
 */
export function retypePropertyOf<SchemaType extends TSchema>(
	base: IPropertyType<TSchema>,
	overrides: Partial<IPropertyType<SchemaType>>,
): IPropertyType<SchemaType> {
	return Object.defineProperties({}, {
		...Object.getOwnPropertyDescriptors(base),
		...Object.getOwnPropertyDescriptors(overrides),
	} as PropertyDescriptorMap) as IPropertyType<SchemaType>;
}

/** A copy of `schema`, its hidden TypeBox keys (`~kind`, `~optional`) included. */
function copyOf(schema: TSchema): Record<string, unknown> {
	return Object.defineProperties({}, Object.getOwnPropertyDescriptors(schema));
}

/** `schema` with `constraint` checked along with its own, under `allOf`. */
function addAllOf(
	schema: Record<string, unknown>,
	constraint: Record<string, unknown>,
): void {
	schema.allOf = [...((schema.allOf as unknown[]) ?? []), constraint];
}

/** The schema of `base` with `options` applied, as `Property.with` describes them. */
function refinedSchemaOf(
	base: TSchema,
	options: Record<string, unknown>,
): TSchema {
	const schema = copyOf(base);
	const keyword = (keys: readonly string[]) =>
		keys.length === 1 || schema.type !== "string" ? keys[0] : keys[1];

	for (const key of METADATA_KEYS) {
		if (options[key] !== undefined) schema[key] = options[key];
	}
	for (const [option, keys] of Object.entries(LOWER_BOUNDS)) {
		const value = options[option] as number | undefined;
		if (value === undefined) continue;
		const name = keyword(keys) as string;
		const current = schema[name] as number | undefined;
		schema[name] = current === undefined ? value : Math.max(current, value);
	}
	for (const [option, keys] of Object.entries(UPPER_BOUNDS)) {
		const value = options[option] as number | undefined;
		if (value === undefined) continue;
		const name = keyword(keys) as string;
		const current = schema[name] as number | undefined;
		schema[name] = current === undefined ? value : Math.min(current, value);
	}
	if (options.multipleOf !== undefined) {
		if (schema.multipleOf === undefined) schema.multipleOf = options.multipleOf;
		else addAllOf(schema, { multipleOf: options.multipleOf });
	}
	if (options.pattern !== undefined) {
		const pattern =
			options.pattern instanceof RegExp
				? options.pattern.source
				: (options.pattern as string);
		if (schema.pattern === undefined) schema.pattern = pattern;
		else addAllOf(schema, { pattern });
	}

	return schema as TSchema;
}

/**
 * A subclass of `Property` narrowed and documented by `options`: its metadata
 * (`description`, `examples`, ...) goes to the schema, and its constraints
 * (`min`, `max`, `pattern`, ...) are checked along with the property's own.
 * The demo value is `options.default`, or the first of `options.examples` it
 * accepts, or that of `Property`, brought within the new bounds when they
 * reject it.
 */
export function refinePropertyOf<Property extends AnyPropertyConstructor>(
	Property: Property,
	options: PropertyOptions<TSchema>,
): Property {
	const base = Property.type;
	const settings = options as Record<string, unknown>;
	const schema = refinedSchemaOf(rawTypeOf(base.schema), settings);
	const SchemaConstructor = schemaOf(base.name, schema);
	const examples = settings.examples as readonly unknown[] | undefined;

	const type = retypePropertyOf<TSchema>(base, {
		schema: new SchemaConstructor(),
		...(settings.default !== undefined && { [Demo]: settings.default }),
		...(settings.fill !== undefined && {
			fill: settings.fill as IPropertyType<TSchema>["fill"],
		}),
		...(typeof settings.renamedFrom === "string" && {
			renamedFrom: settings.renamedFrom,
		}),
	});

	const Refined = derivePropertyOf(Property, type) as Property;
	if (
		settings.default === undefined &&
		(examples !== undefined ||
			CONSTRAINT_KEYS.some((key) => settings[key] !== undefined))
	) {
		// Resolved when first read: checking a value compiles the schema, which
		// `with`, called as modules load, does not pay for.
		let resolved: { readonly value: unknown } | undefined;
		Object.defineProperty(type, Demo, {
			enumerable: true,
			configurable: true,
			get: () => {
				resolved ??= {
					value: demoValueOf(
						schema,
						base[Demo],
						examples,
						(value) => Refined.safeParse(value).issues === undefined,
					),
				};
				return resolved.value;
			},
		});
	}
	recordPropertyLineage(Refined, {
		kind: "refined",
		base: Property,
		options: Object.freeze({ ...settings }),
	});
	return Refined;
}
