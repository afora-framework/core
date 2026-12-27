import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	cardList,
	docsLibrary,
	libraryAt,
	llmsTxtOf,
	pageNameOf,
	pagesOfNav,
} from "../src/docs";
import { GUIDE, guideOf } from "../src/guide";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const ROOT = resolve(import.meta.dir, "../../..");
const PACKAGE = resolve(import.meta.dir, "..");

async function setup(
	files: Record<string, string> = {},
	options: { app?: string } = {},
) {
	const dir = await makeProject(files);
	projects.push(dir);
	const client = await connect({ project: dir, ...options });
	clients.push(client);
	return { dir, client };
}

describe("afora_docs (#309)", () => {
	test("lists the packaged pages, and returns a page by name (#309)", async () => {
		const { client } = await setup();
		const listed = await client.call("afora_docs");
		const names = listed.data.pages.map((page: { name: string }) => page.name);
		expect(names).toContain("auth");
		expect(names).toContain("afora-json");
		expect(names).toContain("recipes/soft-delete");
		expect(names).toContain("packages/hono");
		const page = await client.call("afora_docs", { name: "auth" });
		expect(page.isError).toBe(false);
		expect(page.data.title).toBe("Access");
		expect(page.data.text).toBe(
			await readFile(join(ROOT, "docs/auth.md"), "utf8"),
		);
	});

	test("rejects a name that is not a packaged page: no path traversal (#309)", async () => {
		const { client } = await setup();
		for (const name of [
			"../package",
			"../../package.json",
			"docs/auth.md",
			"auth.md",
			"/etc/passwd",
			"..%2Fpackage",
			"brand",
			"site",
			"plans/08-beta-2",
			"constructor",
			"__proto__",
		]) {
			const result = await client.call("afora_docs", { name });
			expect(result.isError).toBe(true);
			expect(result.data).toContain("is not a page of the documentation");
		}
		expect((await client.call("afora_docs", { name: 1 })).isError).toBe(true);
		expect(
			(await client.call("afora_docs", { name: "auth", search: "access" }))
				.isError,
		).toBe(true);
	});

	test("finds the pages that contain a term (#309)", async () => {
		const { client } = await setup();
		const found = await client.call("afora_docs", { search: "requiredScopes" });
		expect(found.isError).toBe(false);
		expect(found.data.pages.length).toBeGreaterThan(0);
		for (const page of found.data.pages) {
			expect(page.lines.length).toBeGreaterThan(0);
			expect(page.lines.join("\n").toLowerCase()).toContain("requiredscopes");
		}
		const none = await client.call("afora_docs", {
			search: "no page has this term zx81",
		});
		expect(none.data.pages).toEqual([]);
	});

	test("the closed list comes from docs/nav.json, every name unique, and llms.txt indexes it (#309)", async () => {
		const nav = JSON.parse(await readFile(join(ROOT, "docs/nav.json"), "utf8"));
		const pages = pagesOfNav(nav);
		expect(new Set(pages.map((page) => page.name)).size).toBe(pages.length);
		expect(docsLibrary().pages).toEqual(pages);
		expect(pageNameOf("README.md")).toBe("introduction");
		expect(pageNameOf("docs/README.md")).toBe("overview");
		expect(pageNameOf("packages/codegen/afora.schema.json")).toBeUndefined();
		expect(pageNameOf("docs/brand.md")).toBeUndefined();
		const llms = llmsTxtOf(pages, "1.2.3");
		expect(llms.startsWith("# afora\n")).toBe(true);
		for (const page of pages) {
			expect(llms).toContain(`(docs/${page.name}.md)`);
		}
	});

	test("installed, the pages are read from dist/../docs/pages.json (#309)", async () => {
		const pkg = await mkdtemp(join(tmpdir(), "afora-mcp-installed-"));
		try {
			await mkdir(join(pkg, "dist"));
			await mkdir(join(pkg, "docs", "recipes"), { recursive: true });
			const page = {
				name: "recipes/only",
				title: "Only",
				section: "Recipes",
				type: "recipe",
				source: "docs/recipes/only.md",
			};
			await writeFile(join(pkg, "docs/pages.json"), JSON.stringify([page]));
			await writeFile(join(pkg, "docs/recipes/only.md"), "# Only\n");
			const library = libraryAt(join(pkg, "dist"));
			expect(library.pages).toEqual([page]);
			expect(library.read(page)).toBe("# Only\n");
			// Without packaged pages there is nothing to read, not the checkout.
			expect(libraryAt(join(tmpdir(), "nowhere", "dist")).pages).toEqual([]);
		} finally {
			await rm(pkg, { recursive: true, force: true });
		}
	});

	test("the package tarball contains the pages and llms.txt (#309)", async () => {
		const built = Bun.spawnSync(["bun", "scripts/docs.ts"], { cwd: PACKAGE });
		expect(built.exitCode).toBe(0);
		const packed = Bun.spawnSync(["bun", "pm", "pack", "--dry-run"], {
			cwd: PACKAGE,
		});
		const listing = `${packed.stdout.toString()}${packed.stderr.toString()}`;
		expect(packed.exitCode).toBe(0);
		expect(listing).toContain("llms.txt");
		expect(listing).toContain("docs/pages.json");
		expect(listing).toContain("docs/auth.md");
		expect(listing).toContain("docs/recipes/soft-delete.md");
		const shipped = JSON.parse(
			await readFile(join(PACKAGE, "docs/pages.json"), "utf8"),
		);
		expect(shipped).toEqual(docsLibrary().pages);
	});
});

const SPEC = {
	version: 1,
	provider: "inMemory",
	entities: {
		Member: { fields: { name: "text" }, plugins: ["authenticatable"] },
		Booking: { fields: { title: "text", memberId: "id" } },
	},
	repositories: {
		Members: { entity: "Member", actions: ["findById", "create"] },
		Bookings: { entity: "Booking", actions: ["findById", "create"] },
	},
};
const tokensOf = (value: unknown) =>
	Math.ceil(JSON.stringify(value).length / 4);

describe("afora_docs: a section, a search, a need (#465)", () => {
	test("a name with an anchor gives that section only (#465)", async () => {
		const { client } = await setup();
		const { data } = await client.call("afora_docs", {
			name: "auth#tokens-and-sessions",
		});
		expect(data.name).toBe("auth#tokens-and-sessions");
		expect(data.title).toBe("Access");
		expect(data.text).toStartWith("## Tokens and sessions\n");
		expect(data.text).toContain("### Sessions per device");
		expect(data.text).not.toContain("## Changing a password");
		// The heading as it is written is the same section.
		const named = await client.call("afora_docs", {
			name: "auth#Tokens and sessions",
		});
		expect(named.data).toEqual(data);
	});

	test("an unknown section is an error that lists the sections (#465)", async () => {
		const { client } = await setup();
		for (const name of ["auth#nope", "auth#"]) {
			const unknown = await client.call("afora_docs", { name });
			expect(unknown.isError).toBe(true);
			expect(unknown.data).toContain('is not a section of "auth"');
			expect(unknown.data).toContain("tokens-and-sessions");
		}
		const page = await client.call("afora_docs", { name: "nope#x" });
		expect(page.data).toContain("is not a page of the documentation");
	});

	test("search points at sections, which name takes, and gives no card marker (#465)", async () => {
		const { client } = await setup();
		const { data } = await client.call("afora_docs", { search: "jwt" });
		const sections = data.pages.flatMap(
			(page: { sections: string[] }) => page.sections,
		);
		expect(sections.length).toBeGreaterThan(0);
		for (const name of sections) {
			const section = await client.call("afora_docs", { name });
			expect(section.isError).toBe(false);
			expect(section.data.text.toLowerCase()).toContain("jwt");
		}
		const marker = await client.call("afora_docs", {
			search: "card: soft-delete",
		});
		expect(marker.data.pages).toEqual([]);
		// A word that only the keywords of a card have.
		const keyword = await client.call("afora_docs", {
			search: "missing_relation, comment",
		});
		expect(keyword.data.pages).toEqual([]);
	});

	test("a need gives one or two cards with the names of the spec (#465)", async () => {
		const { client } = await setup({ "afora.json": JSON.stringify(SPEC) });
		const { data } = await client.call("afora_docs", {
			need: "restore a deleted booking",
		});
		expect(data.cards.length).toBeLessThanOrEqual(2);
		expect(data.cards[0]).toMatchObject({
			id: "soft-delete",
			fragment: {
				repositories: { Bookings: { entity: "Booking", deletion: "soft" } },
				useCases: {
					RestoreBooking: { options: { owner: { key: "memberId" } } },
				},
			},
			note: "Written for Bookings; it could be Members. Not in the spec yet: RestoreBooking. With all the spec has: Bookings.",
		});
		const section = await client.call("afora_docs", {
			name: data.cards[0].page,
		});
		expect(section.data.text).toContain(data.cards[0].rule.split("\n")[0]);
	});

	test("without a spec to read, the names are those of the example, and it says so (#465)", async () => {
		const none = await setup();
		const { data } = await none.client.call("afora_docs", {
			need: "soft delete",
		});
		expect(data.cards[0].fragment.repositories).toHaveProperty("Posts");
		expect(data.cards[0].note).toContain("there is no afora.json yet");
		for (const [text, reason] of [
			["{ nope", "is not valid JSON"],
			["[]", "is not an object"],
		] as const) {
			const broken = await setup({ "afora.json": text });
			const given = await broken.client.call("afora_docs", {
				need: "soft delete",
			});
			expect(given.isError).toBe(false);
			expect(given.data.cards[0].note).toContain(reason);
		}
	});

	test("a need nothing answers says so and points at search (#465)", async () => {
		const { client } = await setup();
		const { data } = await client.call("afora_docs", { need: "dark mode" });
		expect(data.cards).toEqual([]);
		expect(data.note).toContain("No card answers this.");
		expect(data.note).toContain("afora_docs({ search })");
		expect(data.note).not.toContain("\n");
	});

	test("need, name and search are given one at a time, each checked (#465)", async () => {
		const { client } = await setup();
		for (const args of [
			{ need: "owner", search: "owner" },
			{ need: "owner", name: "auth" },
			{ need: 1 },
			{ need: " x " },
			{ need: "x".repeat(201) },
		]) {
			expect((await client.call("afora_docs", args)).isError).toBe(true);
		}
	});

	test("a card of an answer is about 300 tokens at most (#465)", async () => {
		const { client } = await setup({ "afora.json": JSON.stringify(SPEC) });
		for (const { item } of docsLibrary().cards().entries) {
			const { data } = await client.call("afora_docs", {
				need: item.keywords.slice(0, 4).join(" "),
			});
			for (const card of data.cards) {
				const { id, rule, fragment, page, note } = card;
				expect(tokensOf({ id, rule, fragment })).toBeLessThanOrEqual(310);
				expect(tokensOf({ page, note })).toBeLessThanOrEqual(75);
			}
		}
	}, 30_000);

	test("the description names need first (#465)", async () => {
		const { client } = await setup();
		const { tools } = await client.client.listTools();
		const tool = tools.find(({ name }) => name === "afora_docs");
		const at = (word: string) =>
			tool?.description?.indexOf(`\`${word}\``) ?? -1;
		expect(at("need")).toBeGreaterThan(0);
		expect(at("need")).toBeLessThan(at("search"));
		expect(at("need")).toBeLessThan(at("name"));
		expect(Object.keys(tool?.inputSchema.properties ?? {})[0]).toBe("need");
	});

	test("cardList gives each card a short line (#465)", () => {
		const lines = cardList().split("\n");
		const ids = docsLibrary()
			.cards()
			.entries.map(({ item }) => item.id);
		expect(lines.map((line) => line.slice(2).split(":")[0])).toEqual(ids);
		for (const line of lines) expect(line.length).toBeLessThan(80);
		// Raised from 400 with the card of `searchable` (#662).
		expect(Math.ceil(cardList().length / 4)).toBeLessThan(410);
		expect(cardList(libraryAt(join(tmpdir(), "nowhere", "dist")))).toBe("");
	});

	test("the guide the server gives lists every card, to ask for by its id (#465)", () => {
		expect(guideOf(cardList())).toStartWith(GUIDE);
		for (const { item } of docsLibrary().cards().entries) {
			expect(guideOf(cardList())).toContain(`\n- ${item.id}: `);
		}
		expect(guideOf("")).toBe(GUIDE);
	});

	test("the cards are read once, and shipped as the build parses them (#465)", async () => {
		const built = Bun.spawnSync(["bun", "scripts/docs.ts"], { cwd: PACKAGE });
		expect(built.exitCode).toBe(0);
		const shipped = libraryAt(join(PACKAGE, "dist"));
		expect(shipped.cards()).toEqual(docsLibrary().cards());
		expect(shipped.cards()).toBe(shipped.cards());
	});
});
