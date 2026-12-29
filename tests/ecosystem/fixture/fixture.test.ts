/**
 * Read by `bun scripts/ecosystem.ts selftest` only, which runs it as a listed
 * package is run. It passes on 27.0.0, and probes the container it is in.
 */
import { expect, test } from "bun:test";
import { blueprintOf } from "@afora/core";

test("a value is parsed by the installed core", () => {
	const Person = blueprintOf((ctx) => ({ email: ctx.email }));
	expect(Person.safeParse({ email: "ana@example.com" })).toEqual({
		value: { email: "ana@example.com" },
	});
	expect(Person.safeParse({ email: "not an email" }).issues).toBeDefined();
});

test("the test sees no token of the host and no network", async () => {
	expect(process.env.GITHUB_TOKEN).toBeUndefined();
	expect(process.env.ACTIONS_RUNTIME_TOKEN).toBeUndefined();
	await expect(fetch("https://registry.npmjs.org")).rejects.toThrow();
});
