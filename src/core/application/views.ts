import { isRecordClass } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { type ViewDefinition, viewDefinitionOf } from "../view/definition";
import type {
	ComputedViewField,
	NestedView,
	ViewSource,
} from "../view/types/view.interface";
import type {
	FieldDescription,
	FieldsDescription,
	ViewDescription,
} from "./types/application.interface";

/**
 * What tells `blueprint` apart, an optional copy of it too: its fields, or
 * the definition of a view, whose fields change with what its source declares
 * sensitive.
 */
export const blueprintKeyOf = (blueprint: AnyBlueprint): object =>
	viewDefinitionOf(blueprint) ?? blueprint.properties;

/** What tells `source` apart among the registered records, entities and blueprints. */
const keyOf = (source: unknown): object =>
	isRecordClass(source)
		? (source as object)
		: blueprintKeyOf(source as AnyBlueprint);

const nestedOf = (field: unknown): NestedView | undefined =>
	typeof field === "object" && field !== null && Object.hasOwn(field, "view")
		? (field as NestedView)
		: undefined;

/** What `definition` uses that is not in `registered`, in words; `undefined` when all of it is. */
export function unregisteredInView(
	{ of, include, fields }: ViewDefinition,
	registered: { has(key: object): boolean },
): string | undefined {
	if (!registered.has(keyOf(of))) {
		return isRecordClass(of)
			? `its source, "${(of as { name: string }).name}"`
			: "its source, a blueprint";
	}
	for (const [name, child] of Object.entries(include ?? {})) {
		if (isRecordClass(child) && !registered.has(child)) {
			return `the children of its include "${name}"`;
		}
	}
	for (const [key, field] of Object.entries(fields)) {
		const nested = nestedOf(field);
		if (nested && !registered.has(keyOf(nested.view))) {
			return `the view of its field "${key}"`;
		}
	}
	return undefined;
}

/** What a view was declared with, by name: `undefined` for a blueprint that is not one. */
export function viewDescriptionOf(
	blueprint: unknown,
	{
		nameOf,
		field,
		fields,
	}: {
		readonly nameOf: (key: object) => string;
		readonly field: (field: BlueprintField) => FieldDescription;
		readonly fields: (blueprint: unknown) => FieldsDescription;
	},
): ViewDescription | undefined {
	const definition = viewDefinitionOf(blueprint);
	if (definition === undefined) return undefined;
	const refOf = (source: ViewSource) => nameOf(keyOf(source));
	const fieldDescriptionOf = (
		given: ViewDefinition["fields"][string],
	): ViewDescription["fields"][string] => {
		if (typeof given === "string") return given;
		const nested = nestedOf(given);
		if (nested) return { view: refOf(nested.view), of: nested.of };
		const { run, args, params, returns } = given as ComputedViewField;
		return {
			run,
			...(args === undefined ? {} : { args }),
			...(params === undefined ? {} : { params: fields(params) }),
			returns: field(returns),
		};
	};
	return {
		of: refOf(definition.of),
		...(definition.include === undefined
			? {}
			: {
					include: Object.fromEntries(
						Object.entries(definition.include).map(([name, child]) => [
							name,
							isRecordClass(child) ? refOf(child) : { count: true as const },
						]),
					),
				}),
		fields: Object.fromEntries(
			Object.entries(definition.fields).map(([key, given]) => [
				key,
				fieldDescriptionOf(given),
			]),
		),
	};
}
