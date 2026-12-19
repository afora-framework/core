import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/**
 * `app.deliveries` was asked for something it cannot do: a queue the
 * application does not have, a `retry` or a `discard` of a delivery that is
 * not dead, an invalid option; `details.reason` says what.
 */
export const InvalidDeliveryRequest = exceptionOf({
	layer: ExceptionLayers.Event,
	name: "InvalidDeliveryRequest",
	message: ({ reason }: { readonly reason: string }) => reason,
});
