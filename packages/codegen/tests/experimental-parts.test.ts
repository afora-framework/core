import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript-language-service";
import {
	type CodegenOptions,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { catalog } from "../src/catalog";
import { experimentalPartsOf, PART_DETECTORS } from "../src/experimental-parts";
import { MATURITY_PARTS } from "../src/maturity-data";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const made: string[] = [];
afterAll(() => {
	for (const folder of made) rmSync(folder, { recursive: true, force: true });
});

const PLAIN: Spec = {
	version: 1,
	name: "plain",
	entities: { Note: { fields: { text: "string" } } },
	repositories: { Notes: { entity: "Note", actions: ["create", "findById"] } },
};

// biome-ignore lint/suspicious/noExplicitAny: specs written as JSON, some partial
type Draft = Record<string, any>;

const ids = (
	spec: unknown,
	options: CodegenOptions = {},
	extended = {},
): string[] =>
	experimentalPartsOf(spec, extended, options).map(
		(issue) => issue.message.split('"')[1] as string,
	);

async function check(spec: unknown): Promise<{ code: number; out: string }> {
	const folder = await mkdtemp(join(tmpdir(), "afora-experimental-"));
	made.push(folder);
	await writeFile(join(folder, "afora.json"), JSON.stringify(spec));
	const child = Bun.spawn(["bun", CLI, "check", "--no-discover"], {
		cwd: folder,
		stdout: "pipe",
		stderr: "pipe",
	});
	const [code, out, err] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	return { code, out: `${out}${err}` };
}

const JOBS: Draft = {
	...PLAIN,
	delivery: {},
	queues: { mails: {} },
	jobs: { sendNote: { run: "SendNote", queue: "mails" } },
	useCases: {
		SendNote: {
			input: { fields: { text: "string" } },
			response: { fields: { sent: "boolean" } },
			implementation: { steps: [{ return: { sent: { literal: true } } }] },
		},
	},
};

describe("the experimental list of a spec", () => {
	test("the experimental list validates and a non-string is refused (#695)", () => {
		expect(validateSpec({ ...PLAIN, experimental: ["jobs"] })).toEqual([]);
		for (const experimental of [[1], "jobs", ["jobs", "jobs"]]) {
			expect(
				validateSpec({ ...PLAIN, experimental }).map((each) => each.code),
			).toEqual(["invalid_experimental"]);
		}
		expect(Object.keys(specSchema.properties)).toContain("experimental");
	});

	test("it changes nothing generated (#695)", () => {
		const listed: Spec = { ...PLAIN, experimental: ["jobs"] };
		expect(generate(listed)).toEqual(generate(PLAIN));
		expect(normalizeSpec(listed)).toEqual(normalizeSpec(PLAIN));
	});
});

describe("check", () => {
	test("check lists jobs as experimental (#695)", async () => {
		const { out } = await check(JOBS);
		expect(out).toContain(
			'"jobs" is experimental: it may change in any release (#670). List it in "experimental" to acknowledge it.',
		);
		expect(out).toContain("experimental_part");
	});

	test("check still exits 0 (#695)", async () => {
		expect(validateSpec(JOBS)).toEqual([]);
		expect((await check(JOBS)).code).toBe(0);
		const plain = await check(PLAIN);
		expect(plain.code).toBe(0);
		expect(plain.out).not.toContain("experimental_part");
	});

	test("an acknowledged part is silent (#695)", () => {
		expect(ids({ ...JOBS, experimental: ["jobs", "nothing"] })).toEqual([
			"delivery",
			"queues",
		]);
		// only the list of the root spec counts
		expect(
			ids(
				{ ...PLAIN, extends: ["./base"] },
				{},
				{
					"./base": { spec: { ...JOBS, experimental: ["jobs"] } },
				},
			),
		).toContain("jobs");
	});

	test("each part is told once (#695)", () => {
		const two = {
			...JOBS,
			jobs: { a: {}, b: {} },
			useCases: {
				A: { limits: [], live: {} },
				B: { limits: [] },
			},
		};
		const found = ids(two);
		expect(found).toEqual([...new Set(found)]);
		const [first] = experimentalPartsOf(two, {}, {}).filter((each) =>
			each.message.startsWith('"limits"'),
		);
		expect(first?.path).toEqual(["useCases", "A", "limits"]);
		expect(first?.message).not.toContain("(#");
	});

	test("a service of an experimental entry is listed (#695)", () => {
		const options: CodegenOptions = {
			services: [
				{
					name: "stripe",
					module: "@afora/payments/std",
					export: "stripePayments",
				},
				{ name: "mine", module: "@acme/mail", export: "mine" },
			],
		};
		const spec = {
			...PLAIN,
			services: { payments: { use: "stripe" }, other: { use: "mine" } },
		};
		const [warning, ...rest] = experimentalPartsOf(spec, {}, options);
		expect(rest).toEqual([]);
		expect(warning?.path).toEqual(["services", "payments"]);
		expect(warning?.message).toContain(
			'"@afora/payments/std" is experimental: it may change in any release (#671).',
		);
		expect(
			ids({ ...spec, experimental: ["@afora/payments/std"] }, options),
		).toEqual([]);
		// a package that is not installed is unknown, so nothing is said of it
		expect(ids(spec)).toEqual([]);
	});

	test("a formula of an experimental package is listed (#695)", () => {
		const options: CodegenOptions = {
			formulas: [
				{ name: "sellable", module: "@afora/store", export: "StoreFormulas" },
			] as never,
		};
		const spec = {
			...PLAIN,
			entities: { Item: { formulas: [{ use: "sellable" }] } },
		};
		expect(ids(spec, options)).toEqual(["formulas", "@afora/store"]);
	});

	test.each<[string, Draft]>([
		["audit", { useCases: { A: { generic: "auditLog" } } }],
		["teams", { useCases: { A: { generic: "teamJoin" } } }],
		["flags", { useCases: { A: { access: { public: true, flag: "x" } } } }],
		["formulas", { entities: { A: { formulas: ["x"] } } }],
		["resources", { commands: { A: { resources: {} } } }],
		["views", { blueprints: { A: { presentation: {} } } }],
		["encrypted", { entities: { A: { acceptPlain: ["a"] } } }],
		["parts", { useCases: { A: { parts: {} } } }],
		[
			"steps",
			{ useCases: { A: { implementation: { steps: [{ each: "$a" }] } } } },
		],
		[
			"steps",
			{
				useCases: {
					A: {
						implementation: {
							steps: [{ return: { n: { expr: { concat: [] } } } }],
						},
					},
				},
			},
		],
		[
			"steps",
			{
				useCases: {
					A: { implementation: { steps: [{ find: "Notes.search" }] } },
				},
			},
		],
		[
			"account",
			{ useCases: { A: { generic: "login", options: { attempts: {} } } } },
		],
		["account", { useCases: { A: { access: { verified: true } } } }],
		["account", { useCases: { A: { access: { secondFactor: true } } } }],
		["transfer", { useCases: { A: { generic: "exportRun" } } }],
		[
			"feeds",
			{ outputs: { A: { pipe: [{ sink: "hono", options: { feed: {} } }] } } },
		],
		["real-time", { outputs: { A: { pipe: [{ transform: "sse" }] } } }],
		[
			"real-time",
			{
				outputs: {
					A: { pipe: [{ sink: "websocket", options: { live: true } }] },
				},
			},
		],
		[
			"sink-auth",
			{
				outputs: {
					A: { pipe: [{ sink: "hono", options: { auth: { check: {} } } }] },
				},
			},
		],
		[
			"sink-auth",
			{
				outputs: {
					A: { pipe: [{ sink: "hono", options: { auth: { apiKey: {} } } }] },
				},
			},
		],
		[
			"sink-auth",
			{
				outputs: {
					A: { pipe: [{ sink: "hono", options: { auth: { team: {} } } }] },
				},
			},
		],
		[
			"sink-auth",
			{
				outputs: {
					A: { pipe: [{ sink: "hono", options: { auth: { verified: {} } } }] },
				},
			},
		],
		["no-store", { useCases: { A: { route: { cache: "no-store" } } } }],
		["search", { useCases: { A: { generic: "search" } } }],
		[
			"search",
			{
				repositories: {
					A: { indexes: { words: { where: [], search: ["title"] } } },
				},
			},
		],
		["account", { entities: { A: { plugins: ["identity"] } } }],
		[
			"steps",
			{
				useCases: {
					A: { implementation: { steps: [{ return: { at: "$now" } }] } },
				},
			},
		],
		["steps", { services: { a: { import: "./s#a", methods: {} } } }],
		["on-restore", { entities: { A: { events: { onRestore: "Back" } } } }],
		["messages", { outputs: { A: { pipe: [{ sink: "messages" }] } } }],
		["account", { entities: { A: { plugins: ["verifiable"] } } }],
		["teams", { records: { A: { plugins: ["teamMember"] } } }],
	])("%s is found where a spec names it (#695)", (part, spec) => {
		expect(ids({ version: 1, ...spec })).toEqual([part]);
	});

	test("a spec of stable parts says nothing (#695)", () => {
		expect(
			ids({
				...PLAIN,
				useCases: {
					A: { generic: "login", options: { sessions: "Sessions" } },
					B: { implementation: { steps: [{ find: "Notes.findById" }] } },
					C: {
						implementation: {
							steps: [{ return: { at: { literal: "$now" } } }],
						},
					},
				},
				outputs: {
					A: {
						pipe: [
							{
								sink: "hono",
								options: { auth: { jwt: { cookie: "session" } } },
							},
						],
					},
				},
			}),
		).toEqual([]);
	});
});

describe("uploadUrl and stat of s3Storage", () => {
	const spec = (method: string, use = "s3Storage") => ({
		version: 1,
		services: { storage: { use } },
		useCases: {
			A: { implementation: { steps: [{ service: `storage.${method}` }] } },
		},
		experimental: ["steps"],
	});

	test.each(["uploadUrl", "stat"])(
		"a step that calls %s is told, though steps are acknowledged (#485)",
		(method) => {
			expect(ids(spec(method))).toEqual(["storage-uploads"]);
		},
	);

	test("a dependency under another name, and a service of an extended spec, are told (#485)", () => {
		const renamed = {
			version: 1,
			useCases: {
				A: {
					dependencies: { files: "storage" },
					implementation: { steps: [{ service: "files.stat" }] },
				},
			},
			experimental: ["steps"],
		};
		const lib = { version: 1, services: { storage: { use: "s3Storage" } } };
		expect(ids(renamed, {}, { lib: { spec: lib } })).toEqual([
			"storage-uploads",
		]);
	});

	test("the stable methods and another service are not (#485)", () => {
		expect(ids(spec("url"))).toEqual([]);
		expect(ids(spec("stat", "geocoder"))).toEqual([]);
	});
});

/** `Type.member` of each declaration whose TSDoc says it is experimental. */
function experimentalInTypes(): string[] {
	const file = resolve(import.meta.dir, "../src/spec/types.ts");
	const source = ts.createSourceFile(
		file,
		readFileSync(file, "utf8"),
		ts.ScriptTarget.Latest,
		true,
	);
	const found = new Set<string>();
	const says = (node: ts.Node) =>
		ts
			.getLeadingCommentRanges(source.text, node.pos)
			?.some(({ pos, end }) =>
				/experimental/i.test(source.text.slice(pos, end)),
			) === true;
	for (const statement of source.statements) {
		if (
			!ts.isInterfaceDeclaration(statement) &&
			!ts.isTypeAliasDeclaration(statement)
		) {
			continue;
		}
		const name = statement.name.text;
		// the options of codegen and the entries of its catalogs are no part of a spec
		if (name === "CodegenOptions" || name.endsWith("CatalogEntry")) continue;
		if (says(statement)) found.add(name);
		const visit = (node: ts.Node) => {
			if (ts.isPropertySignature(node) && says(node)) {
				found.add(`${name}.${node.name.getText(source)}`);
			}
			ts.forEachChild(node, visit);
		};
		visit(statement);
	}
	return [...found].sort();
}

/** `Type`, `Type.member` and `Type.member.member` of the declarations of a file. */
function declaredIn(file: string): string[] {
	const source = ts.createSourceFile(
		file,
		readFileSync(file, "utf8"),
		ts.ScriptTarget.Latest,
		true,
	);
	const found: string[] = [];
	const visit = (node: ts.Node, within: string) => {
		let path = within;
		if (
			ts.isInterfaceDeclaration(node) ||
			ts.isTypeAliasDeclaration(node) ||
			(ts.isPropertySignature(node) && within !== "")
		) {
			path = [within, node.name.getText(source)].filter(Boolean).join(".");
			found.push(path);
		}
		ts.forEachChild(node, (child) => visit(child, path));
	};
	visit(source, "");
	return found;
}

/** What a spec can name that is stable, or says experimental of a part told elsewhere. */
const STABLE: readonly string[] = [
	"Spec.$schema",
	"Spec.version",
	"Spec.name",
	"Spec.extends",
	"Spec.experimental",
	"Spec.output",
	"Spec.provider",
	"Spec.providers",
	"Spec.log",
	"Spec.trace",
	"Spec.publishers",
	"Spec.services",
	"Spec.remotes",
	"Spec.properties",
	"Spec.blueprints",
	"Spec.records",
	"Spec.entities",
	"Spec.environments",
	"Spec.repositories",
	"Spec.exceptions",
	"Spec.useCases",
	"Spec.commands",
	"Spec.outputs",
	"std.create",
	"std.get",
	"std.list",
	"std.update",
	"std.delete",
	"std.restore",
	"std.publish",
	"std.unpublish",
	"std.archive",
	"std.unarchive",
	"std.tag",
	"std.untag",
	"std.register",
	"std.login",
	"std.changePassword",
	"std.refresh",
	"std.logout",
	"plugin.publishable",
	"plugin.archivable",
	"plugin.taggable",
	"plugin.ownable",
	"plugin.authenticatable",
	"plugin.session",
];

describe("drift", () => {
	test("every experimental or unclassified spec key has a part (#695)", async () => {
		const file = resolve(import.meta.dir, "../../maturity.json");
		const { parts } = await Bun.file(file).json();
		const covered = new Set<string>([
			...STABLE,
			...Object.values(parts as Record<string, { covers?: string[] }>).flatMap(
				(part) => part.covers ?? [],
			),
		]);
		const names = [
			...experimentalInTypes(),
			...Object.keys(specSchema.properties).map((key) => `Spec.${key}`),
			...catalog().useCases.map(({ name }) => `std.${name}`),
			...catalog().recordPlugins.map(({ name }) => `plugin.${name}`),
		];
		expect(names.filter((name) => !covered.has(name))).toEqual([]);
	});

	test("every covers string of a part names something that exists (#695)", async () => {
		const file = resolve(import.meta.dir, "../../maturity.json");
		const { parts } = await Bun.file(file).json();
		const { useCases, recordPlugins, stages } = catalog();
		const ws = await Bun.file(
			resolve(import.meta.dir, "../../ws/package.json"),
		).json();
		const declared = new Set([
			...[
				"../src/spec/types.ts",
				"../../../src/core/output/types/http.interface.ts",
				"../../ws/src/sink.ts",
				"../../ws/src/sse.ts",
			].flatMap((path) => declaredIn(resolve(import.meta.dir, path))),
			...Object.keys(specSchema.properties).map((key) => `Spec.${key}`),
			...useCases.map(({ name }) => `std.${name}`),
			...recordPlugins.map(({ name }) => `plugin.${name}`),
			...[...stages, ...ws.afora.stages].map(({ name }) => `stage.${name}`),
		]);
		// the one key of a route the schema has and `RouteSpec` does not
		if (JSON.stringify(specSchema).includes('"no-store"')) {
			declared.add("route.cache");
		}
		const covered = Object.values(
			parts as Record<string, { covers?: string[] }>,
		).flatMap((part) => part.covers ?? []);
		expect(covered.filter((name) => !declared.has(name))).toEqual([]);
	});

	test("the detectors are the experimental parts of maturity.json (#695)", () => {
		const experimental = Object.entries(MATURITY_PARTS)
			.filter(([, part]) => part.level === "experimental")
			.map(([id]) => id);
		expect(Object.keys(PART_DETECTORS).sort()).toEqual(experimental.sort());
	});
});
