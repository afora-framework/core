/**
 * Copies the pages of the documentation that `afora_docs` serves into
 * `docs/` of the package, with `docs/pages.json` (the closed list of them)
 * and `docs/cards.json` (their cards, parsed here, so that a malformed one
 * fails the build), and writes `llms.txt` at the package root. Run by
 * `build`; all are in `files`, so the tarball ships the documentation of its own version.
 */
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cardsOfPages, llmsTxtOf, pagesOfNav } from "../src/docs";

const pkg = resolve(import.meta.dir, "..");
const root = resolve(pkg, "../..");
const out = join(pkg, "docs");

const nav = JSON.parse(await readFile(join(root, "docs/nav.json"), "utf8"));
const { version } = JSON.parse(
	await readFile(join(pkg, "package.json"), "utf8"),
);
const pages = pagesOfNav(nav);
const names = new Set(pages.map((page) => page.name));
if (names.size !== pages.length) {
	throw new Error("Two pages of docs/nav.json have the same name.");
}

const cards = cardsOfPages(pages, (page) =>
	readFileSync(join(root, page.source), "utf8"),
);
const ids = new Set(cards.map((card) => card.id));
if (ids.size !== cards.length) {
	throw new Error("Two cards of the documentation have the same id.");
}

await rm(out, { recursive: true, force: true });
for (const page of pages) {
	const target = join(out, `${page.name}.md`);
	await mkdir(join(target, ".."), { recursive: true });
	await writeFile(target, await readFile(join(root, page.source), "utf8"));
}
await writeFile(
	join(out, "pages.json"),
	`${JSON.stringify(pages, null, "\t")}\n`,
);
await writeFile(join(out, "cards.json"), `${JSON.stringify(cards)}\n`);
await writeFile(join(pkg, "llms.txt"), llmsTxtOf(pages, version));
console.log(`docs: ${pages.length} pages, ${cards.length} cards and llms.txt`);
