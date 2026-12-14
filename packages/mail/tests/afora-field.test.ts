import { expect, test } from "bun:test";
import { join } from "node:path";
import { services } from "../src/smtp";

// #318: codegen discovers the catalog in the "afora" field of package.json,
// without importing the package; it must be the array the package exports.
// Rewrite it with `bun scripts/afora-fields.ts` from the root.
test('the "afora" field of package.json is the catalog the package exports, naming smtpMail (#330)', async () => {
	const manifest = await Bun.file(
		join(import.meta.dir, "../package.json"),
	).json();
	expect(manifest.afora).toEqual({
		services: JSON.parse(JSON.stringify(services)),
	});
	expect(
		manifest.afora.services.map((entry: { name: string }) => entry.name),
	).toEqual(["smtpMail"]);
});

test("the README of the package is in the Packages section of the docs nav (#330)", async () => {
	const nav = await Bun.file(
		join(import.meta.dir, "../../../docs/nav.json"),
	).json();
	const packages = (
		nav.sections as { title: string; pages: { path: string }[] }[]
	).find((section) => section.title === "Packages");
	expect(
		packages?.pages.some((page) => page.path === "packages/mail/README.md"),
	).toBe(true);
});
