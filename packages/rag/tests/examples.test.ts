import { describe, expect, test } from "bun:test";
import { type Chunk, chunksOf } from "@afora/rag/experimental";

// `blog` is left out: its application needs the packages of its own install.
const EXAMPLES = ["team", "rental", "store", "agent-built"];

const appOf = async (example: string) => {
	const path = `../../../examples/${example}/src/domain/application.ts`;
	const module = await import(path);
	return module.App as { describe(): Parameters<typeof chunksOf>[0] };
};

describe("chunksOf the applications of the examples", () => {
	for (const example of EXAMPLES) {
		test(`gives the chunks of ${example}, with refs that exist (#396)`, async () => {
			const app = await appOf(example);
			const chunks: Chunk[] = chunksOf(app.describe());
			const ids = new Set(chunks.map((chunk) => chunk.id));
			expect(ids.size).toBe(chunks.length);
			expect(ids.size).toBeGreaterThan(5);
			expect(chunksOf(app.describe())).toEqual(chunks);
			for (const chunk of chunks) {
				expect(chunk.refs.filter((ref) => !ids.has(ref))).toEqual([]);
			}
		});
	}

	test("leads from a use case of team to what it uses (#396)", async () => {
		const chunks = chunksOf((await appOf("team")).describe());
		expect(
			chunks.find((chunk) => chunk.id === "useCase:Invite")?.refs,
		).toContain("repository:Invitations");
	});
});
