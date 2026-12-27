import { ExceptionLayers } from "../core/exception/enums/exception-layers";
import { exceptionOf } from "../core/exception/exception";

/**
 * `exampleOf` or `factoryOf` cannot make a value for a key: a required
 * property with no `default` (so no sample), or a unique key whose sample
 * has no valid numbered form. `key` is its path (`"lines.0.code"`); give the
 * value in the overrides, or a `sequence` in the defaults of the factory.
 */
export const MissingSample = exceptionOf({
	layer: ExceptionLayers.Blueprint,
	name: "MissingSample",
	message: ({
		key,
		reason,
	}: {
		readonly key: string;
		readonly reason: string;
	}) => `No sample for "${key}": ${reason}`,
});

/**
 * `expectEvents` found other events than the names it was given; the message
 * lists both, in order.
 */
export const UnexpectedEvents = exceptionOf({
	layer: ExceptionLayers.Event,
	name: "UnexpectedEvents",
	message: ({
		expected,
		raised,
	}: {
		readonly expected: readonly string[];
		readonly raised: readonly string[];
	}) =>
		`Expected the events ${JSON.stringify(expected)}, but ${JSON.stringify(raised)} were raised.`,
});

/**
 * What a check of `guarantees` found stored does not hold what the guarantee
 * says. `reason` gives what it expected and what it found.
 */
export const GuaranteeBroken = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "GuaranteeBroken",
	message: ({ reason }: { readonly reason: string }) => reason,
});
