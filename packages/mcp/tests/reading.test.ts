import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	catalog,
	declarationSchemas,
	deriveSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "@afora/codegen";
import { docsLibrary } from "../src/docs";
import { GUIDE } from "../src/guide";
import { outlineOf } from "../src/outline";
import { CATALOG, pagesWithCards } from "./cards-support";
import { type Connected, connect, makeProject, removeProject } from "./project";

/** What an agent reads is most of what a run costs: the default answer of each tool is the short one. */

// biome-ignore lint/suspicious/noExplicitAny: specs and results read by each test
type Any = any;

let dir = "";
let client: Connected;
beforeAll(async () => {
	dir = await makeProject();
	client = await connect({ project: dir, discover: false });
});
afterAll(async () => {
	await client.close();
	await removeProject(dir);
});

/** The tokens of an answer, as `context-budget.ts` counts them. */
async function tokensOf(name: string, args: Record<string, unknown>) {
	const result = await client.client.callTool({ name, arguments: args });
	const [{ text }] = result.content as [{ text: string }];
	return Math.ceil(text.length / 4);
}

const CORE = new Set<string>(catalog().coreExceptions);

/** What `spec` writes that `deriveSpec` gives: the paths an example should not show. */
function derivable(spec: Any): string[] {
	const shown: string[] = [];
	for (const [name, repository] of Object.entries<Any>(
		spec.repositories ?? {},
	)) {
		for (const key of ["actions", "relations"]) {
			if (repository[key]) shown.push(`repositories.${name}.${key}`);
		}
	}
	for (const [name, command] of Object.entries<Any>(spec.commands ?? {})) {
		const says = ["context", "transaction", "events", "resources"].some(
			(key) => command[key] !== undefined,
		);
		if (!says) shown.push(`commands.${name}`);
	}
	for (const [name, output] of Object.entries<Any>(spec.outputs ?? {})) {
		if (output.commands && !spec.commands) {
			shown.push(`outputs.${name}.commands`);
		}
		for (const exception of Object.keys(output.statuses ?? {})) {
			if (CORE.has(exception) || spec.exceptions?.[exception]) {
				shown.push(`outputs.${name}.statuses.${exception}`);
			}
		}
	}
	return shown;
}

describe("the guide and the cards show nothing that is derived (#466)", () => {
	const example = JSON.parse(
		GUIDE.slice(
			GUIDE.indexOf("```json") + 7,
			GUIDE.indexOf("```", GUIDE.indexOf("```json") + 7),
		),
	);

	test("no card and no example of the guide writes a field the spec derives (#466)", () => {
		expect(derivable(example)).toEqual([]);
		for (const { card } of pagesWithCards()) {
			expect([card.id, derivable(card.fragment)]).toEqual([card.id, []]);
			expect(card.rule).not.toMatch(/(?:add|in) .{0,12}your actions/);
		}
	});

	test("the check finds each derived field, so one that comes back fails (#466)", () => {
		expect(
			derivable({
				repositories: { Posts: { actions: ["create"], relations: ["Users"] } },
				commands: {
					Blog: { useCases: {} },
					Sales: { transaction: true, useCases: {} },
				},
				outputs: { Api: { statuses: { RepositoryEntityNotFound: 404 } } },
			}),
		).toEqual([
			"repositories.Posts.actions",
			"repositories.Posts.relations",
			"commands.Blog",
			"outputs.Api.statuses.RepositoryEntityNotFound",
		]);
		expect(derivable({ outputs: { Api: { commands: ["Blog"] } } })).toEqual([
			"outputs.Api.commands",
		]);
	});

	test("what the example of the guide leaves out is derived, and it is valid (#466)", () => {
		expect(validateSpec(example, {}, CATALOG)).toEqual([]);
		const { spec, derived } = deriveSpec(example as Spec, {}, CATALOG);
		expect(derived.map(({ path }) => path.join("."))).toEqual([
			"repositories.Posts.actions",
			"commands.PostCommands",
			"outputs.Api.commands",
		]);
		expect((spec as Any).repositories.Posts.actions).toEqual(["create"]);
	});

	test("the guide and the cards say that an output with commands serves only those (#466)", () => {
		const cards = pagesWithCards().map(({ card }) => card);
		const ruleOf = (id: string) => cards.find((card) => card.id === id)?.rule;
		for (const text of [
			GUIDE.replace(/\s+/g, " "),
			ruleOf("count-transaction"),
			ruleOf("domain-events"),
		]) {
			expect(text).toMatch(/output that lists `commands` serves only those/);
		}
	});

	test("the guide does not send an agent to a whole page (#466)", () => {
		expect(GUIDE).not.toContain("full reference");
		expect(GUIDE).not.toMatch(/`agent-guide`/);
		const named = [...GUIDE.matchAll(/`([a-z/-]+)#([a-z-]+)`/g)];
		expect(named.length).toBeGreaterThan(0);
	});
});

describe("afora_schema answers an outline (#466)", () => {
	const kinds = Object.keys(
		declarationSchemas,
	) as (keyof typeof declarationSchemas)[];

	/** Every key the JSON Schema of a kind names, at any depth. */
	const keysIn = (schema: Any, found = new Set<string>()): Set<string> => {
		if (typeof schema !== "object" || schema === null) return found;
		for (const key of Object.keys(schema.properties ?? {})) found.add(key);
		for (const value of Object.values(schema)) keysIn(value, found);
		return found;
	};

	test("names every key of the schema of each kind, in a fraction of it (#466)", async () => {
		for (const kind of kinds) {
			const { data } = await client.call("afora_schema", { kind });
			const full = await client.call("afora_schema", { kind, full: true });
			expect(data.kind).toBe(kind);
			for (const key of keysIn(full.data)) {
				expect([
					kind,
					key,
					new RegExp(`\\b${key}\\??:`).test(data.text),
				]).toEqual([kind, key, true]);
			}
		}
		// Raised from 1_500: `access.tenant` (#363), `idempotent` and `versioned` (#371) and enqueue (#486), then for expressions (#358), cases (#359), each (#360), catch and retry (#361), computed values (#609), increment (#605), `limits` (#276), lock (#606), the change of several keys (#357), patch (#608), `include` (#355), try (#607) and service (#356).
		// Raised from 2_400 with the three steps that write many rows (#664).
		expect(await tokensOf("afora_schema", { kind: "useCase" })).toBeLessThan(
			// Raised with access.verified (#667), from 2_600 with `presentation` (#368),
			// and from 2_700 with `flags` and `access.flag` (#373).
			// From 2_750 with `give` of an include, a key the outline has to name (#663).
			2_761,
		);
		// Raised from 825 with `clearable` (#418), which every field holds.
		// Raised from 840 with `derive` (#416), and from 880 with the `payload` of an event (#417).
		// Raised from 920 with `formulas` (#652).
		// Raised from 960 with `encrypted` and `acceptPlain` (#197).
		// Raised from 1_010 with `replace`, `before` and `after` of a formula (#690).
		// Raised from 1_110 with `presentation` (#368).
		expect(await tokensOf("afora_schema", { kind: "entity" })).toBeLessThan(
			1_170,
		);
	});

	test("a line per key, with its type and ? when it may be left out (#466)", async () => {
		const { data } = await client.call("afora_schema", { kind: "repository" });
		expect(data.text).toContain("\n  entity: string");
		expect(data.text).toContain('\n  deletion?: "hard" | "soft"\n');
		expect(data.text).toContain("\n  actions?: string[]");
		expect(data.text).toContain(
			"\n  scope?: { key: string, context: string }  // Keeps tenants apart",
		);
	});

	test("with no kind, the top-level keys, each collection with the kind it holds (#466)", async () => {
		const { data } = await client.call("afora_schema");
		for (const key of Object.keys(specSchema.properties)) {
			expect([key, data.text.includes(`\n  ${key}`)]).toEqual([key, true]);
		}
		for (const [collection, kind] of [
			["properties", "property"],
			["records", "record"],
			["entities", "entity"],
			["environments", "environment"],
			["useCases", "useCase"],
		]) {
			expect(data.text).toContain(`\n  ${collection}?: { [name]: ${kind} }\n`);
		}
		// Per key, so that a new one brings its own budget.
		// Raised from 32 with `notifications` and `notificationChannels`, whose
		// shapes the outline writes out (#372).
		// 10 more for `methods` of a service written by hand: the outline writes
		// its shape, and no description of it is there to shorten (#356).
		expect(await tokensOf("afora_schema", {})).toBeLessThan(
			33 * Object.keys(specSchema.properties).length + 10,
		);
	});

	test("keeps what a type alone does not say (#466)", async () => {
		const outline = async (kind: string): Promise<string> =>
			(await client.call("afora_schema", { kind })).data.text;
		/** The line of a key, with what is said of it. */
		const lineOf = (text: string, key: string) =>
			text.split("\n").find((line) => line.trim().startsWith(`${key}:`)) ?? "";

		const useCase = await outline("useCase");
		for (const kind of ["errors", "notFound", "conflict", "invalid", "owner"]) {
			expect(lineOf(useCase, "options?")).toContain(`"${kind}"`);
		}
		expect(lineOf(useCase, "implementation?")).toMatch(/omitted/i);
		expect(lineOf(useCase, "statuses?")).toContain("withStatus");
		const exception = await outline("exception");
		for (const layer of catalog().exceptionLayers)
			expect(exception).toContain(layer);
		expect(lineOf(await outline("repository"), "scope?")).toContain("tenant");
		for (const kind of ["record", "entity"]) {
			const text = await outline(kind);
			for (const key of ["id?", "versioned?", "expires?"]) {
				expect([kind, key, lineOf(text, key)]).toEqual([
					kind,
					key,
					expect.stringContaining("Entities only"),
				]);
			}
		}
	});

	test("the short answers say how to get the rest (#466)", async () => {
		for (const args of [{}, { kind: "entity" }]) {
			const { data } = await client.call("afora_schema", args);
			expect(data.note).toContain("full: true");
		}
		expect((await client.call("afora_catalog")).data.note).toContain(
			'section: "all"',
		);
		const { data } = await client.call("afora_docs", { search: "owner" });
		expect(data.note).toContain("afora_docs({ name })");
	});

	test("full must be a boolean (#466)", async () => {
		const { isError } = await client.call("afora_schema", { full: "yes" });
		expect(isError).toBe(true);
	});

	test("a key a schema gains is in its outline, and a part said twice is told once (#466)", () => {
		const long = {
			type: "object",
			required: ["cron"],
			properties: {
				cron: {
					type: "string",
					description: "Five fields, in UTC time. More.",
				},
				zone: { const: "UTC" },
				retries: {
					type: "object",
					properties: Object.fromEntries(
						Array.from({ length: 9 }, (_, at) => [
							`attempt${at}`,
							{ type: "integer" },
						]),
					),
				},
			},
		};
		const text = outlineOf({
			anyOf: [
				long,
				{
					type: "object",
					properties: {
						name: { type: "string" },
						retries: long.properties.retries,
						more: { type: "array", items: long },
					},
				},
			],
		});
		expect(text).toContain("cron: string  // Five fields, in UTC time\n");
		expect(text).toContain('zone?: "UTC"');
		expect(text).toContain("retries?: as `retries` above");
		expect(text.split("attempt8").length).toBe(2);
	});
});

describe("afora_catalog answers the names (#466)", () => {
	test("by section, with the options of the standard use cases, in about 1,000 tokens (#466)", async () => {
		const { data } = await client.call("afora_catalog");
		const { data: full } = await client.call("afora_catalog", {
			section: "all",
		});
		const sections = Object.keys(full).filter((key) =>
			Array.isArray(full[key]),
		);
		expect(
			[...Object.keys(data.names), ...Object.keys(data.long)].sort(),
		).toEqual(sections.sort());
		expect(data.names.properties).toEqual(
			full.properties.map(({ name }: Any) => name),
		);
		expect(data.names.ensureKinds).toContain("lessThan");
		expect(data.names.repositoryActions).toContain("findCursor");
		expect(data.names.useCases.list).toBe(
			"owner, where, filter, search, orderBy, maxLimit, errors",
		);
		expect(data.names.recordPlugins.ownable).toBe("ownerId");
		expect(data.long.coreExceptions).toBe(full.coreExceptions.length);
		// Raised from 1_050 with the use cases of a password reset (#666) of a verified email (#667) and of the sessions of a caller (#669).
		// Raised from 1_200 with the names of five more standard formulas (#655).
		// Raised from 1_050 with the use cases of a password reset (#666) of a verified email (#667) of the sessions of a caller (#669) and of a second factor (#668).
		// Raised from 1_375 with the actions that write many rows (#664).
		// Raised from 1_390 with the action, the use case and the formula of full-text search (#662).
		// Raised with the four use cases of a sign-in with a provider and their plugin (#340).
		// Raised from 1_480 with the messages of a queue (#489) and the audit log (#367).
		// Raised with the sink of the messages of a queue (#489).
		// Raised with the five use cases of files and their options (#665).
		// Raised from 1_670 with the stages `sitemap` and `feed` (#679).
		// Raised from 1_680 with the use case `report` and its options (#663).
		expect(await tokensOf("afora_catalog", {})).toBeLessThan(1_688);
	});

	test('section "all" gives what {} gave, and takes no name (#466)', async () => {
		const { data } = await client.call("afora_catalog", { section: "all" });
		for (const [key, value] of Object.entries(catalog())) {
			if (key === "stages" || key === "policies") continue;
			expect(data[key]).toEqual(JSON.parse(JSON.stringify(value)));
		}
		expect(data.providers[0].name).toBe("inMemory");
		const named = await client.call("afora_catalog", {
			section: "all",
			name: "email",
		});
		expect(named.isError).toBe(true);
		expect(named.data).toContain('`name` does not go with section "all"');
	});
});

describe("a search of afora_docs is short (#466)", () => {
	test("at most 3 pages of 3 excerpts, and never the changelog (#466)", async () => {
		const pages = docsLibrary().pages;
		expect(pages.some(({ name }) => name === "changelog")).toBe(true);
		for (const search of ["owner", "transaction", "hono", "en"]) {
			const { data } = await client.call("afora_docs", { search });
			expect(data.pages).toHaveLength(3);
			for (const page of data.pages) {
				expect(page.lines.length).toBeLessThanOrEqual(3);
				for (const line of page.lines) {
					expect(line.length).toBeLessThanOrEqual(246);
				}
			}
			expect([
				...data.pages.map(({ name }: Any) => name),
				...data.more,
			]).not.toContain("changelog");
			expect(await tokensOf("afora_docs", { search })).toBeLessThan(800);
		}
		const { data } = await client.call("afora_docs", { name: "changelog" });
		expect(data.text).toStartWith("# Changelog");
	});

	test("the pages about the term come before the references that list everything (#466)", async () => {
		const { data } = await client.call("afora_docs", { search: "transaction" });
		expect(data.pages.map(({ name }: Any) => name).sort()).toEqual([
			"afora-json",
			"commands",
			"repositories",
		]);
	});
});
