import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Value } from "typebox/value";
import {
	type CodegenOptions,
	compactSpec,
	ExtractionError,
	extractSpec,
	generate,
	loadCatalog,
	normalizeSpec,
	type ServiceCatalogEntry,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { run } from "./project";

const CLI = resolve(import.meta.dir, "../src/cli.ts");

/** The services of the catalog: what `--services` gives. */
const SERVICES: readonly ServiceCatalogEntry[] = [
	{
		name: "memoryMail",
		module: "../support/mail",
		export: "memoryMail",
		description: "Keeps every mail in memory.",
		options: {
			type: "object",
			properties: { from: { type: "string", minLength: 3 } },
			additionalProperties: false,
		},
	},
	{ name: "geocoder", module: "@acme/geo", export: "geocoder" },
];

const OPTIONS: CodegenOptions = { services: SERVICES };

const mailing: Spec = {
	version: 1,
	name: "mailing",
	output: { dir: "src/domain" },
	services: {
		mail: { use: "memoryMail", options: { from: "shop@example.com" } },
		geo: { use: "geocoder" },
		cache: { import: "../services#cache" },
	},
	useCases: {
		Notify: {
			input: { fields: { to: "string" } },
			response: { fields: { sent: "integer" } },
			dependencies: { mail: "mail", geo: "geo" },
			implementation: { import: "../handlers/notify#Notify" },
		},
	},
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Draft = any;
const edit = (change: (copy: Draft) => void): Spec => {
	const copy = JSON.parse(JSON.stringify(mailing));
	change(copy);
	return copy;
};
const issuesOf = (spec: unknown, options: CodegenOptions = OPTIONS) =>
	validateSpec(spec, {}, options).map((i) => `${i.code}@${i.path.join(".")}`);

describe("services by catalog: the spec (#313)", () => {
	test("a spec with services of the catalog is valid with --services and fits the schema (#313)", () => {
		expect(validateSpec(mailing, {}, OPTIONS)).toEqual([]);
		expect(Value.Check(specSchema, mailing)).toBe(true);
	});

	test("an unknown use is an issue with a code and a path (#313)", () => {
		expect(issuesOf(mailing, {})).toContain(
			"unknown_service@services.mail.use",
		);
		expect(issuesOf(edit((c) => (c.services.mail.use = "smtpMail")))).toContain(
			"unknown_service@services.mail.use",
		);
		const [unknown] = validateSpec(
			edit((c) => (c.services.mail.use = "smtpMail")),
			{},
			OPTIONS,
		);
		expect(unknown?.message).toContain("memoryMail");
		expect(unknown?.message).toContain("--services");
	});

	test("options that fail validation are issues with a code and a path (#313)", () => {
		const table: [(copy: Draft) => void, string][] = [
			[
				(c) => (c.services.mail.options = { from: 3 }),
				"invalid_service_options@services.mail.options.from",
			],
			[
				(c) => (c.services.mail.options = { from: "ab" }),
				"invalid_service_options@services.mail.options.from",
			],
			[
				(c) => (c.services.mail.options = { from: "a@b.co", port: 25 }),
				"invalid_service_options@services.mail.options.port",
			],
			[
				(c) => (c.services.mail.options = ["a@b.co"]),
				"invalid_service_options@services.mail.options",
			],
			[
				(c) => (c.services.geo.options = "fast"),
				"invalid_service_options@services.geo.options",
			],
		];
		for (const [change, expected] of table) {
			expect(issuesOf(edit(change))).toContain(expected);
		}
		// A catalog entry without a schema takes any JSON object.
		expect(
			issuesOf(edit((c) => (c.services.geo.options = { region: "eu" }))),
		).toEqual([]);
	});

	test("a name that is also a declaration is an issue with a code and a path (#313)", () => {
		expect(
			issuesOf(
				edit((c) => {
					c.services.Notify = { use: "memoryMail" };
				}),
			),
		).toContain("duplicate_name@services.Notify");
	});

	test("a service is an import or a use, with nothing else (#313)", () => {
		expect(
			issuesOf(
				edit((c) => {
					c.services.mail = { use: "memoryMail", import: "../x#y" };
				}),
			),
		).toContain("invalid_service@services.mail");
		expect(
			issuesOf(
				edit((c) => {
					c.services.mail = { use: "memoryMail", option: {} };
				}),
			),
		).toContain("unknown_key@services.mail.option");
		expect(issuesOf(edit((c) => (c.services.mail = { use: 3 })))).toContain(
			"unknown_service@services.mail.use",
		);
	});

	test("the catalog itself is checked (#313)", () => {
		const bad = [
			{ name: "memory-mail", module: "../x", export: "x" },
			{ name: "geocoder", module: "", export: "geocoder" },
			{ name: "twice", module: "../x", export: "x" },
			{ name: "twice", module: "../x", export: "x" },
			{ name: "schema", module: "../x", export: "x", options: "object" },
			{
				name: "nonsense",
				module: "../x",
				export: "x",
				options: { type: "nonsense" },
			},
		] as unknown as ServiceCatalogEntry[];
		const codes = validateSpec({ version: 1 }, {}, { services: bad }).map(
			(i) => i.code,
		);
		expect(
			codes.filter((code) => code === "invalid_service_catalog"),
		).toHaveLength(5);
		const [nonsense] = validateSpec(
			{ version: 1 },
			{},
			{
				services: bad.slice(-1),
			},
		);
		expect(nonsense?.message).toContain("services[0]");
		expect(nonsense?.message).toContain("JSON Schema");
	});

	test("the schema applies when options are left out, so its required keys are checked (#313)", () => {
		const required: CodegenOptions = {
			services: [
				{
					name: "smtpMail",
					module: "@acme/mail",
					export: "smtpMail",
					options: {
						type: "object",
						properties: { host: { type: "string" } },
						required: ["host"],
					},
				},
			],
		};
		const spec = { version: 1, services: { mail: { use: "smtpMail" } } };
		expect(issuesOf(spec, required)).toContain(
			"invalid_service_options@services.mail.options.host",
		);
		expect(
			issuesOf(
				{
					version: 1,
					services: { mail: { use: "smtpMail", options: { host: "h" } } },
				},
				required,
			),
		).toEqual([]);
	});

	test("empty options normalize away, so { options: {} } round-trips (#313)", () => {
		const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));
		expect(
			canonical(
				edit((c) => (c.services.geo = { use: "geocoder", options: {} })),
			),
		).toEqual(canonical(mailing));
	});
});

describe("services by catalog: extraction against the catalog (#313)", () => {
	const appWith = (use: string) => ({
		describe: () => ({
			name: "mailing",
			extends: [],
			services: {
				mail: { from: "mailing", kind: "catalog", use, options: {} },
			},
			properties: {},
			blueprints: {},
			records: {},
			entities: {},
			environments: {},
			repositories: {},
			exceptions: {},
			useCases: {},
			commands: {},
			outputs: {},
		}),
	});

	test("extractSpec refuses a use the catalog given to it does not list (#313)", () => {
		const app = appWith("smtp") as unknown as Parameters<typeof extractSpec>[0];
		expect(extractSpec(app).services).toEqual({ mail: { use: "smtp" } });
		expect(() => extractSpec(app, { services: SERVICES })).toThrow(
			ExtractionError,
		);
		expect(() => extractSpec(app, { services: SERVICES })).toThrow('"smtp"');
		const listed = appWith("memoryMail") as unknown as Parameters<
			typeof extractSpec
		>[0];
		expect(extractSpec(listed, { services: SERVICES }).services).toEqual({
			mail: { use: "memoryMail" },
		});
	});
});

describe("services by catalog: generation (#313)", () => {
	test("the application calls the builder with the options, and the dependency is typed by it (#313)", () => {
		const files = generate(mailing, {}, OPTIONS);
		const app = files.find((f) => f.path.endsWith("application.ts"))
			?.contents as string;
		expect(app).toContain('import { memoryMail } from "../support/mail";');
		expect(app).toContain('import { geocoder } from "@acme/geo";');
		expect(app).toContain('mail: memoryMail({ from: "shop@example.com" })');
		expect(app).toContain("geo: geocoder()");
		const useCase = files.find((f) => f.path.endsWith("notify.use-case.ts"))
			?.contents as string;
		expect(useCase).toContain(
			'mail: serviceOf<Awaited<ReturnType<ReturnType<typeof memoryMail>>>>("mail")',
		);
		expect(useCase).toContain(
			'import type { memoryMail } from "../support/mail";',
		);
	});

	test("generate refuses a spec whose use is not in the catalog (#313)", () => {
		expect(() => generate(mailing)).toThrow();
	});
});

describe("services by catalog: the module of --services (#313)", () => {
	const dirs: string[] = [];
	afterEach(async () => {
		await Promise.all(
			dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
		);
	});
	const temp = async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-services-"));
		dirs.push(dir);
		return dir;
	};

	test("loadCatalog reads the named export or the default one, and refuses anything else (#313)", async () => {
		const dir = await temp();
		await writeFile(
			join(dir, "named.mjs"),
			`export const services = ${JSON.stringify(SERVICES)};`,
		);
		await writeFile(
			join(dir, "default.mjs"),
			`export default ${JSON.stringify(SERVICES)};`,
		);
		await writeFile(join(dir, "wrong.mjs"), "export const services = 3;");
		expect(await loadCatalog(join(dir, "named.mjs"), "services")).toEqual([
			...SERVICES,
		]);
		expect(await loadCatalog(join(dir, "default.mjs"), "services")).toEqual([
			...SERVICES,
		]);
		expect(await loadCatalog(undefined, "services")).toBeUndefined();
		await expect(
			loadCatalog(join(dir, "wrong.mjs"), "services"),
		).rejects.toThrow("must export `services`");
	});

	test("afora-codegen check takes --services (#313)", async () => {
		const dir = await temp();
		const spec = edit((c) => {
			delete c.useCases;
			delete c.services.cache;
		});
		await writeFile(join(dir, "afora.json"), JSON.stringify(spec));
		await writeFile(
			join(dir, "services.mjs"),
			`export const services = ${JSON.stringify(SERVICES)};`,
		);
		const without = await run(dir, "bun", CLI, "check");
		expect(without.code).toBe(1);
		expect(without.output).toContain("services.mail.use: [unknown_service]");
		const ok = await run(
			dir,
			"bun",
			CLI,
			"check",
			"--services",
			"services.mjs",
		);
		expect(ok.output).toContain("valid");
		expect(ok.code).toBe(0);
	});
});
