import type { IBlueprintCollection } from "../blueprint/types/blueprint.interface";
import type { AbstractEntity } from "./abstract-entity";

/*
 * Apart from `AbstractEntity`, so that asking whether a value is an entity
 * does not bring the parser and the records into a bundle such as
 * `@afora/core/steps`.
 */

/** The class every entity extends, once its module has loaded: without it there is no entity. */
let Base:
	| (abstract new (
			...args: never[]
	  ) => AbstractEntity<IBlueprintCollection>)
	| undefined;

/** Called by the module of `AbstractEntity`, once, with it. @internal */
export function setEntityBase(Class: NonNullable<typeof Base>): void {
	Base = Class;
}

/** Whether `value` is an entity, an instance of a class made by `entityOf`. */
export function isEntity(
	value: unknown,
): value is AbstractEntity<IBlueprintCollection> {
	return Base !== undefined && value instanceof Base;
}
