import type { FormulaModel } from "../../core/formula/types/formula.interface";

/** The key `Key` left out of the input of an operation. */
export type Unset<Key extends string> = {
	readonly omit: readonly [Key];
};

/** The operations that make an entity of a record plugin, which leave `Key` out. */
export interface UnsetByPlugins<Key extends string> {
	/** For an entity that has `authenticatable`. */
	readonly register: Unset<Key>;
	/** For an entity that has `apiKey`. */
	readonly apiKeyCreate: Unset<Key>;
}

/** The input of an operation without `key`, which a use case of its own sets. */
export const unset = <const Key extends string>(key: Key): Unset<Key> => ({
	omit: [key],
});

/** `key` left out of the use cases that make an entity by the plugins of `model`. */
export const unsetByPlugins = <const Key extends string>(
	model: FormulaModel,
	key: Key,
): UnsetByPlugins<Key> =>
	({
		...(model.has("authenticatable") ? { register: unset(key) } : {}),
		...(model.has("apiKey") ? { apiKeyCreate: unset(key) } : {}),
	}) as UnsetByPlugins<Key>;
