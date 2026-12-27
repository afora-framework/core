import { ExceptionLayers, exceptionOf } from "@afora/core";

/** A message that is not a frame of the protocol (400); `details.reason` says why. */
export const InvalidWsMessage = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidWsMessage",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** A subscription the topics of the options or `authorize` refuse (403). */
export const WsTopicForbidden = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "WsTopicForbidden",
	message: ({ topic }: { readonly topic: string }) =>
		`Subscribing to "${topic}" is not allowed.`,
});

/** A subscription sent where there is no hub: `handle`, or a session without one (501). */
export const WsSubscriptionsUnavailable = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "WsSubscriptionsUnavailable",
	message: "Subscriptions need a session with a hub.",
});

/** A live query that is not one, or past what a session follows (400); `details.reason` says which. */
export const InvalidLiveQuery = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidLiveQuery",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** A stream asked for with no topic, too many, or one that is too long (400); `details.reason` says which. */
export const InvalidSseRequest = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidSseRequest",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** The caller already has `maxStreamsPerCaller` streams open in this process (429). */
export const SseStreamLimit = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "SseStreamLimit",
	message: ({ limit }: { readonly limit: number }) =>
		`A caller may have ${limit} streams open: close one first.`,
});

/** This process already serves `maxStreams` streams (503). */
export const SseStreamsFull = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "SseStreamsFull",
	message: "The server has no room for another stream now.",
});
