// Reading `text/event-stream`, with no module only a server runs.

/** The most characters one event may hold while it is read. */
const MAX_EVENT = 8 * 1_048_576;

/** One event: its type (`message` without one) and its data. */
export interface ReadEvent {
	readonly event: string;
	readonly data: string;
}

/**
 * The events of a stream, as `text/event-stream` says: lines ended by `\n`,
 * `\r\n` or `\r`, comments skipped, a blank line ending an event. One that
 * the stream ends in the middle of is not given. Throws for an event larger
 * than the bound.
 */
export async function* readEvents(reader: {
	read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array }>;
}): AsyncGenerator<ReadEvent, void, undefined> {
	const decoder = new TextDecoder();
	/** What no line break ended yet. */
	let text = "";
	let type = "";
	let data: string[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		text += done ? decoder.decode() : decoder.decode(value, { stream: true });
		let from = 0;
		const breaks = /\r\n|\r|\n/g;
		for (let at = breaks.exec(text); at; at = breaks.exec(text)) {
			// A `\r` at the end may be the first half of a `\r\n`.
			if (!done && at[0] === "\r" && breaks.lastIndex === text.length) break;
			const line = text.slice(from, at.index);
			from = breaks.lastIndex;
			if (line === "") {
				if (data.length > 0) {
					yield { event: type || "message", data: data.join("\n") };
				}
				type = "";
				data = [];
				size = 0;
				continue;
			}
			const colon = line.indexOf(":");
			if (colon === 0) continue;
			const field = colon < 0 ? line : line.slice(0, colon);
			const rest = colon < 0 ? "" : line.slice(colon + 1);
			const given = rest.startsWith(" ") ? rest.slice(1) : rest;
			if (field === "event") type = given;
			else if (field === "data") {
				data.push(given);
				size += given.length + 1;
			}
			if (size > MAX_EVENT) throw tooLarge();
		}
		text = text.slice(from);
		if (size + text.length > MAX_EVENT) throw tooLarge();
		if (done) return;
	}
}

const tooLarge = () =>
	new RangeError(
		`An event of the stream is larger than ${MAX_EVENT} characters.`,
	);
