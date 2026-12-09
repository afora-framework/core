import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");
const HELPERS = ["selectRows", "matchesQuery", "sameValue", "prepareQuery"];

const sources = readdirSync(SRC)
	.filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
	.map((file) => ({ file, text: readFileSync(join(SRC, file), "utf8") }));

describe("the query helpers of @afora/dynamodb", () => {
	test("none of selectRows, matchesQuery, sameValue and prepareQuery is imported from the experimental entry (#262)", () => {
		const offenders: string[] = [];
		for (const { file, text } of sources) {
			const imports = text.matchAll(
				/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"@afora\/core\/experimental"/g,
			);
			for (const match of imports) {
				const names = (match[1] ?? "")
					.split(",")
					.map((name) => name.trim().split(/\s+as\s+/)[0]);
				for (const name of names)
					if (HELPERS.includes(name as string))
						offenders.push(`${file}: ${name}`);
			}
		}
		expect(offenders).toEqual([]);
	});

	test("the helpers it uses come from @afora/core/adapters (#262)", () => {
		const provider = sources.find(({ file }) => file === "provider.ts");
		expect(provider?.text).toMatch(
			/import\s+\{[^}]*\bmatchesQuery\b[^}]*\}\s+from\s+"@afora\/core\/adapters"/,
		);
		expect(provider?.text).toMatch(
			/import\s+\{[^}]*\bselectRows\b[^}]*\}\s+from\s+"@afora\/core\/adapters"/,
		);
	});
});
