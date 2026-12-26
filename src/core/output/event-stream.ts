/** The media type of a stream of server-sent events. */
export const EVENT_STREAM_MEDIA_TYPE = "text/event-stream";

/** One event of a `text/event-stream`. */
export interface EventStreamFrame {
	/** What a client that reconnects sends back as `Last-Event-ID`. */
	readonly id?: string;
	/** The type a client listens to; `message` without one. */
	readonly event?: string;
	/** The text of the event, with any line breaks. Without it, a client keeps the `id` and raises no event. */
	readonly data?: string;
	/** How long the client waits before it reconnects, in milliseconds. */
	readonly retry?: number;
}

const LINE_BREAK = /\r\n|\r|\n/;

/** A field that takes one line: a break would start another field. NUL makes a client ignore an id. */
const line = (value: string): string => value.replace(/[\r\n\0]/g, "");

/**
 * An event as `text/event-stream` writes it. `data` is given back whole, each
 * of its lines in a field of its own (`\r` and `\r\n` arrive as `\n`), so no
 * value can end the event and start another; `id` and `event` lose their line
 * breaks. For anything that writes such a stream.
 */
export function eventStreamFrame({
	id,
	event,
	data,
	retry,
}: EventStreamFrame): string {
	let frame = "";
	if (event !== undefined) frame += `event: ${line(event)}\n`;
	if (id !== undefined) frame += `id: ${line(id)}\n`;
	if (retry !== undefined && Number.isSafeInteger(retry) && retry >= 0) {
		frame += `retry: ${retry}\n`;
	}
	if (data !== undefined) {
		for (const text of data.split(LINE_BREAK)) frame += `data: ${text}\n`;
	}
	return `${frame}\n`;
}

/** A comment, which a client ignores: what keeps a quiet stream open. */
export const eventStreamComment = (text = ""): string => `: ${line(text)}\n\n`;
