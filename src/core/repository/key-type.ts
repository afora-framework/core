import { fieldOf } from "../blueprint/callable";
import { isProperty } from "../property/is-property";
import { rawTypeOf } from "../schema/schema";
import type { AnyRepositoryEntity } from "./types/repository.interface";

/** Whether `key` holds a text or a number; `undefined` when it may hold both. */
export function typeOfKey(
	entity: AnyRepositoryEntity,
	key: string,
): "text" | "number" | undefined {
	const field = fieldOf(entity.blueprint.properties[key]);
	const { type } = isProperty(field)
		? (rawTypeOf(field.type.schema) as { readonly type?: unknown })
		: {};
	if (type === "string") return "text";
	return type === "integer" || type === "number" ? "number" : undefined;
}
