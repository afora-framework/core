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
 * Whether a plugin named `report` made `UseCase`: the standard one only
 * reads, although it has a `run` step, which builds what its read matches.
 */
export const isReport = (UseCase: unknown): boolean =>
	useCaseOriginOf(UseCase)?.plugin.name === "report";
