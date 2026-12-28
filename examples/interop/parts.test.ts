import { expect, test } from "bun:test";
import { app, ask, Chat } from "./parts.ts";

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();

test("docs/parts.md has this example, as it is (#675)", async () => {
	expect(await read("../../docs/parts.md")).toContain(
		`\`\`\`ts\n${await read("./parts.ts")}\`\`\``,
	);
});

test("the client reads each part, then the response (#675)", async () => {
	expect(await ask("what is new")).toEqual({
		heard: ["what", "is", "new"],
		words: 3,
	});
});

test("a call in process is told each part (#675)", async () => {
	const heard: unknown[] = [];
	const result = await Chat.run(
		"answer",
		{ question: "one two" },
		{ onPart: (part) => void heard.push(part) },
	);
	expect(heard).toHaveLength(2);
	expect(result.words).toBe(2);
});

test("the events on the wire are those the page names (#675)", async () => {
	const response = await app.request("/answer", {
		method: "POST",
		headers: {
			accept: "text/event-stream",
			"content-type": "application/json",
		},
		body: JSON.stringify({ question: "one" }),
	});
	expect(response.headers.get("content-type")).toContain("text/event-stream");
	expect(await response.text()).toBe(
		'event: part\ndata: {"text":"one"}\n\nevent: result\ndata: {"words":1}\n\n',
	);
});
