import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

// Apart from `exceptions.ts`, which `@afora/core/steps` bundles.

/**
 * The `signal` of a call was aborted before a use case that answers in parts
 * started, or while it was yielding them; `cause` is the reason of the
 * signal. It asks: what the use case already did is not undone.
 *
 * @experimental
 */
export const CallAborted = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "CallAborted",
	message: "The call was aborted.",
});
