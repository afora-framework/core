import { expect, test } from "bun:test";

/** The modules a bundle of `entry` holds, as the bundler gives them. */
async function modulesOf(entry: string): Promise<string[]> {
	const built = await Bun.build({
		entrypoints: [`${import.meta.dir}/${entry}`],
		target: "browser",
		metafile: true,
	});
	if (!built.success) throw new Error(built.logs.join("\n"));
	return Object.keys((built.metafile as { inputs: object }).inputs);
}

const ofTheEngine = (module: string) => /@esteira|steps-engine/.test(module);

test.each([
	"index.ts",
	"client.ts",
	"adapters.ts",
	"experimental.ts",
	"testing/index.ts",
])("%s loads nothing of the step engine (#362)", async (entry) => {
	expect((await modulesOf(entry)).filter(ofTheEngine)).toEqual([]);
});

test("steps.ts loads the engine and no module of Node (#362)", async () => {
	const modules = await modulesOf("steps.ts");
	expect(modules.some((module) => module.includes("@esteira"))).toBe(true);
	expect(modules.filter((module) => module.startsWith("node:"))).toEqual([]);
	const code = await Bun.build({
		entrypoints: [`${import.meta.dir}/steps.ts`],
		target: "browser",
	});
	expect(await code.outputs[0]?.text()).not.toMatch(
		/(?:from|import|require\()\s*"(?:node:|fs|crypto)/,
	);
});
