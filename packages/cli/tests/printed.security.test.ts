import { describe, expect, test } from "bun:test";
import type { MainOptions } from "@afora/codegen/cli";
import { type Io, run } from "../src";

// What a command reports may hold text of a package: `afora` prints it as
// text in every mode, and as the same value in JSON.

const RAW = "a\u009b2J\u202eb\u200bc";
const SHOWN = "a\\u009b2J\\u202eb\\u200bc";

async function printed(argv: string[], main: (options: MainOptions) => number) {
	let text = "";
	const add = (more: string) => {
		text += more;
	};
	const io: Io = { out: add, err: add, env: {}, isTTY: false, cwd: "/" };
	const code = await run(argv, io, async () => ({
		main: async (_: string[], options?: MainOptions) => main(options ?? {}),
	}));
	return { code, text };
}

describe("what afora prints", () => {
	test("SEC-139: the JSON of a command has the hidden characters as escapes", async () => {
		const { text } = await printed(["check", "--json"], ({ reporter }) => {
			reporter?.({
				kind: "issues",
				issues: [{ path: [RAW], code: "x", message: RAW }],
			});
			return 1;
		});
		expect(text).toContain(SHOWN);
		expect(text).not.toContain("\u009b");
		expect(text).not.toContain("\u202e");
		expect(JSON.parse(text).issues[0].message).toBe(RAW);
	});

	test("SEC-139: so has an error", async () => {
		const { code, text } = await printed(["check", "--json"], (options) => {
			options.reporter?.({ kind: "line", stream: "err", text: RAW });
			return 1;
		});
		expect(code).toBe(1);
		expect(text).toContain(SHOWN);
		expect(text).not.toContain("\u202e");
	});
});
