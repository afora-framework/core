import { expect, test } from "bun:test";
import { join } from "node:path";

test("the example of the README is this file, and it runs (#370)", async () => {
	const read = (file: string) => Bun.file(join(import.meta.dir, file)).text();
	const block = /```ts\n([\s\S]*?)```/.exec(await read("../README.md"))?.[1];
	expect(block).toBe(await read("readme-example.ts"));
	const { answer } = await import("./readme-example");
	expect(answer).toEqual({ urgent: true });
});
