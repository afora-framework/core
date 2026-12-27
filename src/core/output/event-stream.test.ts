import { describe, expect, test } from "bun:test";
import { eventStreamComment, eventStreamFrame } from "./event-stream";

/** Reads a stream as the HTML standard says a client does. */
function read(text: string) {
	const events: { id: string; event: string; data: string }[] = [];
	let [id, event, data] = ["", "", [] as string[]];
	for (const row of text.split(/\r\n|\r|\n/)) {
		if (row === "") {
			if (data.length > 0) events.push({ id, event, data: data.join("\n") });
			[event, data] = ["", []];
			continue;
		}
		if (row.startsWith(":")) continue;
		const at = row.indexOf(":");
		const field = at < 0 ? row : row.slice(0, at);
		const value = at < 0 ? "" : row.slice(at + 1).replace(/^ /, "");
		if (field === "data") data.push(value);
		if (field === "event") event = value;
		if (field === "id") id = value;
	}
	return events;
}

describe("eventStreamFrame", () => {
	test("an event is read back as it was written (#674)", () => {
		for (const data of ["", " x", "a: b", '{"a":1}', "one\ntwo\n", "\n", ":"]) {
			expect(read(eventStreamFrame({ id: "7", event: "done", data }))).toEqual([
				{ id: "7", event: "done", data },
			]);
		}
		expect(eventStreamFrame({ data: "x", retry: 3000 })).toBe(
			"retry: 3000\ndata: x\n\n",
		);
	});

	test("no value can start another field or event (#674)", () => {
		const attack = "\n\nevent: admin\nid: 9\ndata: forged\n\n";
		for (const breaks of ["\n", "\r", "\r\n"]) {
			const value = attack.replaceAll("\n", breaks);
			const events = read(
				eventStreamFrame({ id: value, event: value, data: value }) +
					eventStreamComment(value) +
					eventStreamFrame({ id: "2", data: "next" }),
			);
			expect(events).toEqual([
				{
					id: "event: adminid: 9data: forged",
					event: "event: adminid: 9data: forged",
					data: attack,
				},
				{ id: "2", event: "", data: "next" },
			]);
		}
	});
});
