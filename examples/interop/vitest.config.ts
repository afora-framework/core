import { defineConfig } from "vitest/config";

// The tests of what vitest itself does with afora (`*.vitest.ts`); the rest
// of this folder runs under `bun test`.
export default defineConfig({
	test: { include: ["*.vitest.ts"] },
});
