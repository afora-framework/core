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
	/** The pieces of the line no break ended yet, and their length. */
	let pending: string[] = [];
	let held = 0;
	/** Whether the last piece ended in a `\r`, which a `\n` may follow. */
	let returned = false;
	let type = "";
	let data: string[] = [];
	let size = 0;
	const breaks = /\r\n|\r|\n/g;
	for (;;) {
		const { done, value } = await reader.read();
		// Only what arrived is looked at, so a long line is read once.
		const text = done
			? decoder.decode()
			: decoder.decode(value, { stream: true });
		let from = returned && text.startsWith("\n") ? 1 : 0;
		if (text !== "") returned = text.endsWith("\r");
		breaks.lastIndex = from;
		for (let at = breaks.exec(text); at; at = breaks.exec(text)) {
			const piece = text.slice(from, at.index);
			const line = held === 0 ? piece : pending.join("") + piece;
			pending = [];
			held = 0;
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
		if (from < text.length) {
			pending.push(text.slice(from));
			held += text.length - from;
		}
		if (size + held > MAX_EVENT) throw tooLarge();
		if (done) return;
	}
}

const tooLarge = () =>
	new RangeError(
		`An event of the stream is larger than ${MAX_EVENT} characters.`,
	);
