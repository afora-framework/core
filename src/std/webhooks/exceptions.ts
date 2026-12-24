import { ExceptionLayers } from "../../core/exception/enums/exception-layers";
import { exceptionOf } from "../../core/exception/exception";

/** The options of `webhookPublisher` or of `webhookEndpointsOf` cannot be used; `details.reason` says why. */
export const InvalidWebhookPublisher = exceptionOf({
	layer: ExceptionLayers.Event,
	name: "InvalidWebhookPublisher",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * A webhook is not sent to this endpoint: its address is not public, it is not
 * `https:`, or it is no URL. `details.host` has the host alone, since a path or
 * a query may hold a token.
 */
export const InvalidWebhookEndpoint = exceptionOf({
	layer: ExceptionLayers.Event,
	name: "InvalidWebhookEndpoint",
	message: ({
		host,
		reason,
	}: {
		readonly host?: string;
		readonly reason: string;
	}) =>
		`The webhook endpoint${host === undefined ? "" : ` at "${host}"`} is refused: ${reason}.`,
});

/**
 * An endpoint did not take a webhook: it answered with something other than a
 * 2xx, too late or not at all. `details.answer` is the start of what it said.
 */
export const WebhookDeliveryFailed = exceptionOf({
	layer: ExceptionLayers.Event,
	name: "WebhookDeliveryFailed",
	message: ({
		host,
		reason,
		answer,
	}: {
		readonly host: string;
		readonly reason: string;
		readonly status?: number;
		readonly answer?: string;
	}) =>
		`The webhook endpoint at "${host}" ${reason}${answer ? `: ${answer}` : "."}`,
});
