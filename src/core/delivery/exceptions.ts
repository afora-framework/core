import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/**
 * A delivery that cannot succeed on another attempt, such as a payload its
 * blueprint no longer accepts: the engine gives up on it at once.
 */
export const DeliveryRejected = exceptionOf({
	layer: ExceptionLayers.Event,
	name: "DeliveryRejected",
	message: ({ reason }: { readonly reason: string }) => reason,
});
