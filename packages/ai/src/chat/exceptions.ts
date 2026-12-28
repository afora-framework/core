import { ExceptionLayers, exceptionOf } from "@afora/core";

/** A message was sent to a thread that is still answering another; a 409. */
export const ThreadBusy = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "ThreadBusy",
	message: "The thread is answering another message.",
});
