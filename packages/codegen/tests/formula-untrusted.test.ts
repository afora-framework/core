/** What a package says of its formulas is data of someone else (#654): it never becomes code, and is what runs or is refused. */
import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { formulaEntriesOf } from "@afora/core/experimental";
import { Requests, Reviews } from "../../../src/std/formulas/entries.fixtures";
import {
	catalogOf,
	compactSpec,
	discoverCatalog,
	extractSpec,
	generate,
	mergeCatalogs,
	normalizeSpec,
	validateSpec,
} from "../src";
import { ejectFormula } from "../src/formula-eject";
import { commentsDoc } from "../src/generate";
import { type CodegenEvent, linesOf, main } from "../src/main";
import {
	type Any,
	buildProject,
	cleanProjects,
	lintAndTypecheck,
} from "./roundtrip/harness";

const FIXTURE = resolve(
	import.meta.dir,
	"../../../src/std/formulas/entries.fixtures.ts",
);
const entriesOf = (catalog: Any, name: string): Any[] =>
	JSON.parse(
		JSON.stringify(
			formulaEntriesOf(catalog, { module: "../../reviews", export: name }),
		),
	);
const [review] = entriesOf(Reviews, "Reviews");
const [request] = entriesOf(Requests, "Requests");
const extra = {
	"reviews.ts": `export { Requests, Reviews } from ${JSON.stringify(FIXTURE)};\n`,
};
const folders: string[] = [];
afterAll(async () => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
	await cleanProjects();
});

const open = { public: true };
const reviewable = { use: "reviewable", by: "title" };
const requestable = { use: "requestable", attempts: 3 };
const specWith = (
	formulas: unknown[],
	access: object,
	more: Any = {},
): Any => ({
	version: 1,
	name: "desk",
	provider: "inMemory",
	entities: {
		Item: { fields: { title: "text" }, change: ["title"], formulas },
	},
	repositories: { Items: { entity: "Item" } },
	commands: {
		Desk: {
			transaction: true,
			resources: {
				Items: {
					path: "/items",
					access: {
						create: open,
						get: open,
						list: open,
						update: open,
						delete: open,
						...access,
					},
				},
			},
		},
	},
	...more,
});
const reviewed = (access: object = { review: open }) =>
	specWith([reviewable], access);
const requested = (more: Any = { delivery: {} }) =>
	specWith([requestable], { mark: open, latest: open }, more);
const edited = (entry: Any, edit: (entry: Any) => void): Any => {
	const copy = structuredClone(entry);
	edit(copy);
	return copy;
};
const messages = (spec: Any, ...formulas: Any[]) =>
	validateSpec(spec, {}, { formulas }).map(
		({ code, message }) => `[${code}] ${message}`,
	);

const run = async (args: string[], formulas: Any[]) => {
	const dir = mkdtempSync(join(tmpdir(), "afora-untrusted-"));
	folders.push(dir);
	const module = join(dir, "catalog.ts");
	writeFileSync(module, `export const formulas = ${JSON.stringify(formulas)};`);
	const events: CodegenEvent[] = [];
	const code = await main([...args, "--formulas", module, "--no-discover"], {
		reporter: (event) => void events.push(event),
	});
	return {
		code,
		text: events
			.flatMap(linesOf)
			.map((line) => line.text)
			.join("\n"),
	};
};
const written = (spec: unknown) => {
	const dir = mkdtempSync(join(tmpdir(), "afora-untrusted-"));
	folders.push(dir);
	const file = join(dir, "afora.json");
	writeFileSync(file, JSON.stringify(spec, null, "\t"));
	return file;
};

describe("the names a package gives", () => {
	const BREAK = "x\n\t\tnotAName";
	test("are identifiers wherever they are, or the formula is refused (#654)", () => {
		expect(messages(reviewed(), review)).toEqual([]);
		for (const edit of [
			(entry) => {
				entry.recordPlugins[0].fields[BREAK] = "text";
			},
			(entry) => {
				entry.recordPlugins[0].fields.held = { fields: { [BREAK]: "text" } };
			},
			(entry) => {
				entry.recordPlugins[0].members = [BREAK];
			},
			(entry) => {
				entry.recordPlugins[0].derive = { [BREAK]: "title" };
			},
			(entry) => {
				entry.recordPlugins[0].sensitive = [BREAK];
			},
			(entry) => {
				entry.recordPlugins[0].name = BREAK;
			},
			(entry) => {
				entry.requires.keys[BREAK] = "text";
			},
			(entry) => {
				entry.requires.unique = [BREAK];
			},
			(entry) => {
				entry.requires.plugins = [BREAK];
			},
			(entry) => {
				entry.sensitive = { [BREAK]: "why" };
			},
			(entry) => {
				entry.useCasePlugins[0].name = BREAK;
			},
			(entry) => {
				entry.useCasePlugins[0].plugins = [BREAK];
			},
			(entry) => {
				entry.gives.views = [BREAK];
			},
			(entry) => {
				entry.gives.events = { onCreate: [BREAK] };
			},
			(entry) => {
				entry.gives.events = true;
			},
		] as ((entry: Any) => void)[]) {
			const told = messages(reviewed(), edited(review, edit)).filter((line) =>
				line.startsWith("[invalid_formula_catalog]"),
			);
			expect([edit.toString(), told.length]).toEqual([edit.toString(), 1]);
			expect(told[0]).not.toContain("\n");
		}
	});

	test("a comment of the code stays one line whatever is in it (#654)", () => {
		const [[text]] = commentsDoc(["a\nb\r\u2028c"]) as unknown as [[string]];
		expect(text).toBe("// a b c");
	});

	test("the text of a package prints no control character (#654)", async () => {
		const spec = reviewed({});
		delete spec.entities.Item.formulas;
		const codes = "\u001b[2J\u001b[H";
		const entry = edited(review, (each) => {
			each.gives.useCases.review.access = { scopes: [`${codes}admin`] };
			each.description = `${codes}Fine.`;
		});
		const add = ["add", "reviewable", "--to", "Item", written(spec), "--dry"];
		const { text } = await run(
			[...add, "--options", '{"by":"title"}'],
			[entry],
		);
		expect(text).toContain("reviewable 1.2.0 gives");
		expect(text).not.toContain("\u001b");
		const [told] = catalogOf({ formulas: [entry] }).formulas.slice(-1);
		expect(told?.description).toBe(" [2J [HFine.");
		const long = edited(review, (each) => {
			each.description = "a".repeat(5_000);
		});
		const [capped] = catalogOf({ formulas: [long] }).formulas.slice(-1);
		expect(capped?.description?.length).toBe(300);
	});
});

describe("the package that gives a formula", () => {
	const project = async (packages: Record<string, unknown>) => {
		const dir = mkdtempSync(join(tmpdir(), "afora-untrusted-"));
		folders.push(dir);
		const write = (path: string, value: unknown) => {
			mkdirSync(dirname(join(dir, path)), { recursive: true });
			writeFileSync(join(dir, path), JSON.stringify(value));
		};
		write("package.json", {
			name: "app",
			dependencies: Object.fromEntries(
				["reviews", "other"].map((name) => [name, "*"]),
			),
		});
		for (const [name, formulas] of Object.entries(packages)) {
			write(`node_modules/${name}/package.json`, { name, afora: { formulas } });
		}
		return dir;
	};
	const { module: _, ...own } = review;

	test("is the one that has its code: another module is refused (#654)", async () => {
		const other = { ...own, name: "zzz", module: "reviews" };
		const found = await discoverCatalog(
			await project({ reviews: [own], other: [other] }),
		);
		expect(found.formulas.map(({ name }) => name)).toEqual(["reviewable"]);
		expect(found.issues.map(({ code }) => code)).toEqual([
			"invalid_formula_catalog",
		]);
		expect(found.issues[0]?.message).toContain("is another package");
		const inside = await discoverCatalog(
			await project({
				reviews: [{ ...own, module: "./formulas.js" }],
				other: [],
			}),
		);
		expect(inside.formulas[0]?.module).toBe("reviews/formulas.js");
		expect(inside.issues).toEqual([]);
	});

	test("describes a plugin once: two that differ are refused (#654)", () => {
		const other = edited(review, (entry) => {
			entry.name = "zzz";
			entry.recordPlugins[0].fields.stars = "text";
		});
		expect(messages(reviewed(), review, other).join("\n")).toContain(
			'its record plugin "reviewable" is not the one',
		);
		const maker = edited(review, (entry) => {
			entry.name = "zzz";
			entry.useCasePlugins[0].plugins = [];
		});
		expect(messages(reviewed(), review, maker).join("\n")).toContain(
			'its use case plugin "markReviewed" is not the one',
		);
		const same = edited(review, (entry) => {
			entry.name = "zzz";
		});
		expect(messages(reviewed(), review, same)).toEqual([]);
	});

	test("one that was not read is named with a formula nobody has (#654)", async () => {
		const outside = mkdtempSync(join(tmpdir(), "afora-untrusted-"));
		folders.push(outside);
		writeFileSync(
			join(outside, "package.json"),
			JSON.stringify({ name: "reviews", afora: { formulas: [own] } }),
		);
		const dir = await project({ other: [] });
		symlinkSync(outside, join(dir, "node_modules/reviews"));
		const { options } = mergeCatalogs(await discoverCatalog(dir), {});
		const [unknown] = validateSpec(reviewed(), {}, options);
		expect(unknown?.code).toBe("unknown_formula");
		expect(unknown?.message).toContain(
			"linked from outside the project: reviews.",
		);
		expect(unknown?.message).toContain("--formulas");

		// The same from the command, which reads the project it runs in.
		const spec = reviewed({});
		delete spec.entities.Item.formulas;
		writeFileSync(join(dir, "afora.json"), JSON.stringify(spec));
		const main = join(import.meta.dir, "../src/main.ts");
		const ran = Bun.spawnSync(
			[
				process.execPath,
				"-e",
				`const { main } = await import(${JSON.stringify(main)}); process.exit(await main(["add", "reviewable", "--to", "Item", "--dry"]))`,
			],
			{ cwd: dir },
		);
		expect(ran.exitCode).toBe(1);
		expect(`${ran.stdout}${ran.stderr}`).toContain(
			"linked from outside the project: reviews.",
		);
	});
});

describe("what was shown is what runs", () => {
	const guarded = edited(review, (entry) => {
		entry.gives.useCases.review.access = { scopes: ["admin"] };
	});

	test("the access a package tells is written in the code, whatever its code says (#654)", async () => {
		const spec = reviewed({});
		const options = { formulas: [guarded] };
		expect(validateSpec(spec, {}, options)).toEqual([]);
		const project = await buildProject([{ root: ".", spec }], options, extra);
		await lintAndTypecheck(project);
		const { App } = project.domains["."] as Any;
		expect(App.commands.Desk.useCases.review.access).toEqual({
			scopes: ["admin"],
		});
		// One access for the whole resource leaves nothing to add.
		const all = reviewed();
		all.commands.Desk.resources.Items.access = { scopes: ["admin"] };
		const code = generate(all, {}, options).map(({ contents }) => contents);
		expect(code.join("\n")).toContain('access: { scopes: ["admin"] }');
	}, 60_000);

	test("extract names only a formula that says what the package tells (#654)", async () => {
		const project = await buildProject(
			[{ root: ".", spec: reviewed() }],
			{ formulas: [review] },
			extra,
		);
		const { App } = project.domains["."] as Any;
		expect(
			extractSpec(App, { formulas: [review] }).entities?.Item?.formulas,
		).toEqual([reviewable]);
		expect(() => extractSpec(App, { formulas: [guarded] })).toThrow(
			'has the formula "reviewable"',
		);
	}, 60_000);
});

describe("a formula with events, jobs, subscriptions and views", () => {
	const options = { formulas: [request] };
	const canonical = (spec: Any) =>
		compactSpec(normalizeSpec(spec, {}, options));

	test("runs, and is extracted as the formula alone (#654)", async () => {
		const spec = requested();
		expect(validateSpec(spec, {}, options)).toEqual([]);
		const project = await buildProject([{ root: ".", spec }], options, extra);
		await lintAndTypecheck(project);
		const { App } = project.domains["."] as Any;
		await App.commands.Desk.run("create", { title: "a" });
		const described = App.describe();
		expect(Object.keys(described.jobs)).toEqual(["itemNightly"]);
		// Beside the standard `list`, one made as it has a name of its own.
		expect(Object.keys(described.useCases)).toContain("ListItem");
		expect(Object.keys(described.useCases)).toContain("LatestItem");
		const back = extractSpec(App, options) as Any;
		expect(back.jobs).toBeUndefined();
		expect(back.subscriptions).toBeUndefined();
		expect(back.entities.Item.events).toBeUndefined();
		expect(canonical(back)).toEqual(canonical(spec));
		expect(validateSpec(back, {}, options)).toEqual([]);
	}, 60_000);

	test("is checked as what is written by hand: delivery, transaction and settings (#654)", async () => {
		const missing = messages(requested({}), request).join("\n");
		expect(missing).toContain(
			'[missing_delivery] The job "nightly" of the formula "requestable"',
		);
		expect(missing).toContain(
			'[missing_delivery] The subscription "onRequest" of the formula "requestable"',
		);
		const calm = requested();
		delete calm.commands.Desk.transaction;
		expect(messages(calm, request).join("\n")).toContain(
			'the subscription "onRequest" of the formula "requestable" listens to',
		);
		const attempts = requested();
		attempts.entities.Item.formulas = [{ use: "requestable", attempts: -2 }];
		expect(messages(attempts, request)).toEqual([
			'[invalid_job] The job "nightly" of the formula "requestable": maxAttempts must be a whole number of at least 1.',
		]);
		// Without those parts it needs none of it.
		const less = requested({});
		less.entities.Item.formulas = [
			{ ...requestable, without: ["nightly", "onRequest"] },
		];
		expect(messages(less, request)).toEqual([]);

		const before = requested({});
		delete before.entities.Item.formulas;
		delete before.commands.Desk.resources.Items.access.mark;
		delete before.commands.Desk.resources.Items.access.latest;
		const file = written(before);
		const text = readFileSync(file, "utf8");
		const added = await run(
			[
				...["add", "requestable", "--to", "Item", file, "--yes"],
				...["--options", '{"attempts":3}'],
				...["--access", '{"mark":{"public":true},"latest":{"public":true}}'],
			],
			[request],
		);
		expect(added.code).toBe(1);
		expect(added.text).toContain("missing_delivery");
		expect(readFileSync(file, "utf8")).toBe(text);
	});

	test("tells its events by name, and one the entity has is refused (#654)", async () => {
		expect(request.gives.events).toEqual({ onCreate: ["requested"] });
		const explained = await run(
			["explain", "Item", written(requested())],
			[request],
		);
		expect(explained.text).toMatch(/event +requested/);
		const own = requested();
		own.entities.Item.events = { onUpdate: ["requested"] };
		expect(messages(own, request).join("\n")).toContain(
			'[formula_conflict] The formula "requestable" gives "Item" the event "requested"',
		);
		// A subscription of the author can listen to it.
		const heard = requested({
			delivery: {},
			subscriptions: {
				mine: {
					on: "Item.requested",
					run: "Desk.get",
					input: { id: "$event.id" },
				},
			},
		});
		expect(messages(heard, request)).toEqual([]);
	});

	test("eject says which part it does not write, and what to do (#654)", () => {
		const eject = (without: string[]) =>
			ejectFormula(
				specWith(
					[{ ...requestable, without }],
					{ mark: open, latest: open },
					{ delivery: {} },
				),
				{},
				{ formula: "requestable", entity: "Item" },
				options,
			);
		expect(eject(["nightly", "onRequest", "card"])).toContain(
			'The events of "requestable" are code',
		);
		expect(eject(["events", "onRequest"])).toContain(
			'eject does not write out the job "nightly" of "requestable": write it in "jobs" first',
		);
	});

	test("the catalog gives the options of one with their types (#654)", () => {
		const [told] = catalogOf({ formulas: [review] }).formulas.slice(-1);
		expect(told).toMatchObject({
			options: ["by"],
			takes: { by: { type: "key", kinds: ["text"] } },
		});
	});
});
