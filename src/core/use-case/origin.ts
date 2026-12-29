/** Where the origin of a use case class made by a plugin is kept. */
import type { UseCaseOriginInfo } from "./types/plugin.interface";

/** Inherited by the classes extending the one a plugin made. */
export const UseCaseOrigin = Symbol("useCaseOrigin");

/**
 * The plugin, the repository and the options a use case class was made
 * from, by a plugin's `make`; `undefined` for a class declared by hand. A
 * class extending one keeps its origin.
 */
export function useCaseOriginOf(
	UseCase: unknown,
): UseCaseOriginInfo | undefined {
	return typeof UseCase === "function"
		? (UseCase as { readonly [UseCaseOrigin]?: UseCaseOriginInfo })[
				UseCaseOrigin
			]
		: undefined;
}

/**
 * The plugins that only read although a step of theirs may be taken for a
 * write. By the object: a plugin of an application may take any name.
 */
const reading = new WeakSet<object>();

/** Says that what `plugin` makes only reads. */
export function readsOnly(plugin: object): void {
	reading.add(plugin);
}

/**
 * Whether the standard `report` made `UseCase`: it only reads, although it
 * has a `run` step, which builds what its read matches.
 */
export function isReport(UseCase: unknown): boolean {
	const origin = useCaseOriginOf(UseCase);
	return origin !== undefined && reading.has(origin.plugin);
}
