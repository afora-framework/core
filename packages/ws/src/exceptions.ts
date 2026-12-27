import { ExceptionLayers, exceptionOf, type Issue } from "@afora/core";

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

/** A room that is not declared, or that the `authorize` of the session refuses (403). */
export const RoomForbidden = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "RoomForbidden",
	message: ({ room }: { readonly room: string }) =>
		`The room "${room}" is not open to this caller.`,
});

/** An update, or a sign of life, for a room the session is not in (409). */
export const NotInRoom = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "NotInRoom",
	message: ({ room }: { readonly room: string }) =>
		`This session is not in the room "${room}": join it first.`,
});

/** A state the room does not take (400): `details.issues` when its blueprint refuses it. */
export const InvalidRoomState = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidRoomState",
	message: ({
		reason,
	}: {
		readonly reason: string;
		readonly issues?: readonly Issue[];
	}) => reason,
});

/** Past one of the limits of a room, or of the rooms of a session (429); `details.reason` says which. */
export const RoomLimitReached = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "RoomLimitReached",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** The rooms given to `roomsOf`, or a call of it, cannot be served; `details.reason` says why. */
export const InvalidRooms = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidRooms",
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
