import { expect, test } from "bun:test";
import { renderResult } from "../src/text-result";

test("SEC-139: an answer has the characters that show nothing, or turn the text, as escapes", () => {
	const raw = "a\u009b2J\u202eb\u200bc";
	const text = renderResult({ message: raw });
	expect(text).toBe('{"message":"a\\u009b2J\\u202eb\\u200bc"}');
	expect(JSON.parse(text)).toEqual({ message: raw });
});
