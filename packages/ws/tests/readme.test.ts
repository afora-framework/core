import { expect, test } from "bun:test";

const readme = await Bun.file(`${import.meta.dir}/../README.md`).text();

// The recipes run against the kit; the README shows them as they ran.
for (const file of [
	"bun-redis.ts",
	"bun-hub.ts",
	"durable/realtime.ts",
	"durable/worker.ts",
]) {
	test(`the README has the recipe ${file} as the tests run it (#673)`, async () => {
		const source = await Bun.file(`${import.meta.dir}/recipes/${file}`).text();
		const code = source.slice(source.indexOf("*/\n") + 3).trim();
		expect(readme).toContain(`\`\`\`ts\n${code}\n\`\`\``);
	});
}
