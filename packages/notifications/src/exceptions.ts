import { ExceptionLayers, exceptionOf } from "@afora/core";

/** A declaration of `notificationOf` that cannot be used; `reason` says why. */
export const InvalidNotification = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidNotification",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * The data of a notification does not fit its blueprint, or what a template
 * made of it cannot be sent. It names keys and issue codes, never a value.
 */
export const InvalidNotificationData = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidNotificationData",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * A push service did not take a message and may yet. It holds the status the
 * service answered, never an endpoint.
 */
export const PushDeliveryFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "PushDeliveryFailed",
	message: ({ status }: { readonly status?: number }) =>
		status === undefined
			? "The push service did not answer."
			: `The push service answered ${status}.`,
});
