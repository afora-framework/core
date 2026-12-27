import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import {
	apiDiffFails,
	confinePath,
	deriveSpec,
	diffApi,
	generate,
	loadSpec,
	projectBoundaryIssues,
	resolveExtended,
	SpecLoadError,
	validateSpec,
	writeGenerated,
} from "../src";
import { inTooling, isInsideWith } from "../src/boundary";

const dirs: string[] = [];
afterAll(() =>
	Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))),
);

/** A project beside a directory `outside` it, both real paths. */
async function scratch(): Promise<{ project: string; outside: string }> {
	const base = await realpath(await mkdtemp(join(tmpdir(), "afora-sec-")));
	dirs.push(base);
	const project = join(base, "project");
	const outside = join(base, "outside");
	await mkdir(join(project, "src/domain"), { recursive: true });
	await mkdir(outside);
	await writeFile(join(outside, "evil.ts"), "export const fn = () => 1;\n");
	await writeFile(
		join(outside, "afora.json"),
		JSON.stringify({ version: 1, blueprints: { Leak: { fields: {} } } }),
	);
	return { project, outside };
}

const paths = (spec: unknown, root: string) =>
	projectBoundaryIssues(spec, root).map(
		({ code, path }) => `${code}@${path.join(".")}`,
	);
const service = (module: string) => ({
	version: 1,
	services: { s: { import: module } },
});

describe("SEC-05: a symlink reached through what the runtime adds to a module", () => {
	test("SEC-05: an extensionless module whose file is a link out is refused", async () => {
		const { project, outside } = await scratch();
		await symlink(join(outside, "evil.ts"), join(project, "src/evil.ts"));
		// As written, and as Bun resolves it (evil -> evil.ts, evil.js -> evil.ts).
		for (const module of ["../evil.ts#fn", "../evil#fn", "../evil.js#fn"]) {
			expect(paths(service(module), project)).toEqual([
				"outside_project@services.s.import",
			]);
		}
	});

	test("SEC-05: a directory module whose index is a link out is refused", async () => {
		const { project, outside } = await scratch();
		await mkdir(join(project, "src/dir"));
		await symlink(join(outside, "evil.ts"), join(project, "src/dir/index.ts"));
		expect(paths(service("../dir#fn"), project)).toEqual([
			"outside_project@services.s.import",
		]);
		// package.json main of a directory module.
		await mkdir(join(project, "src/pkg"));
		await writeFile(
			join(project, "src/pkg/package.json"),
			JSON.stringify({ main: "./main.ts" }),
		);
		await symlink(join(outside, "evil.ts"), join(project, "src/pkg/main.ts"));
		expect(paths(service("../pkg#fn"), project)).toEqual([
			"outside_project@services.s.import",
		]);
	});

	test("SEC-05: an extends of a directory whose afora.json is a link out is refused", async () => {
		const { project, outside } = await scratch();
		await mkdir(join(project, "shared"));
		await symlink(
			join(outside, "afora.json"),
			join(project, "shared/afora.json"),
		);
		for (const ref of ["./shared/afora.json", "./shared", "./shared/"]) {
			expect(paths({ version: 1, extends: [ref] }, project)).toEqual([
				"outside_project@extends.0",
			]);
		}
		await expect(
			resolveExtended(
				{ version: 1, extends: ["./shared"] },
				join(project, "afora.json"),
				{
					root: project,
				},
			),
		).rejects.toBeInstanceOf(SpecLoadError);
	});

	test("SEC-05: modules and extends that stay inside are still accepted", async () => {
		const { project } = await scratch();
		await writeFile(join(project, "src/ok.ts"), "export const fn = 1;\n");
		await mkdir(join(project, "src/dir"));
		await writeFile(
			join(project, "src/dir/index.ts"),
			"export const fn = 1;\n",
		);
		await symlink(join(project, "src/ok.ts"), join(project, "src/alias.ts"));
		await mkdir(join(project, "shared"));
		await writeFile(join(project, "shared/afora.json"), '{"version":1}');
		expect(
			paths(
				{
					version: 1,
					extends: ["./shared"],
					services: {
						a: { import: "../ok#fn" },
						b: { import: "../dir#fn" },
						c: { import: "../alias#fn" },
						d: { import: "../missing#fn" },
					},
				},
				project,
			),
		).toEqual([]);
	});
});

describe("SEC-06: the output.dir of an extended spec is confined", () => {
	test("SEC-06: an extended spec whose output.dir leaves the project is refused", async () => {
		const { project } = await scratch();
		await mkdir(join(project, "shared"));
		const file = join(project, "afora.json");
		const spec = { version: 1, extends: ["./shared"] };
		for (const dir of [
			"../../outside",
			"/etc/evil",
			"../node_modules/x",
			"node_modules/x",
			".git",
		]) {
			await writeFile(
				join(project, "shared/afora.json"),
				JSON.stringify({ version: 1, output: { dir } }),
			);
			const refused = resolveExtended(spec, file, { root: project });
			await expect(refused, dir).rejects.toBeInstanceOf(SpecLoadError);
			await expect(refused, dir).rejects.toThrow("output.dir");
		}
		// The same rules as validateSpec has for the spec it is given.
		await writeFile(
			join(project, "shared/afora.json"),
			JSON.stringify({ version: 1, output: { dir: "src/shared" } }),
		);
		expect(
			Object.keys(await resolveExtended(spec, file, { root: project })),
		).toEqual(["./shared"]);
	});
});

describe("SEC-17: tooling directories spelled with characters a file system folds", () => {
	test("SEC-17: output.dir node_moduleſ (long s) is refused", async () => {
		const { project } = await scratch();
		for (const dir of [
			"node_moduleſ/.bin",
			"NODE_MODULEſ",
			"node_modulesK".replace("sK", "s"),
			".gi̇t",
			"node_modules".replace("m", "\u{FF4D}"),
		]) {
			expect(paths({ version: 1, output: { dir } }, project), dir).toEqual([
				"outside_project@output.dir",
			]);
		}
		expect(
			paths({ version: 1, output: { dir: "src/domínio" } }, project),
		).toEqual([]);
	});

	test("SEC-17: confinePath and writeGenerated refuse node_modules and .git", async () => {
		const { project } = await scratch();
		for (const path of [
			"node_modules/x.ts",
			"node_moduleſ/.bin/x",
			"src/.Git/hooks/pre-commit",
		]) {
			const confined = await confinePath(project, path);
			expect(confined.ok, path).toBe(false);
		}
		expect((await confinePath(project, "src/domain/x.ts")).ok).toBe(true);
		const spec = {
			version: 1 as const,
			output: { dir: "node_moduleſ/.bin" },
			blueprints: { Address: { fields: { street: "string" } } },
		};
		const result = await writeGenerated(project, generate(spec, {}));
		expect(result.written).toEqual([]);
		expect(result.refused.length).toBeGreaterThan(0);
	});
});

describe("SEC-31: printing a spec string with a long run of blanks", () => {
	test("SEC-31: a message with 20000 spaces is generated in linear time", () => {
		const spec = {
			version: 1,
			exceptions: Object.fromEntries([
				["Aaa", { layer: "entity", message: `a${" ".repeat(20_000)}b` }],
				...Array.from({ length: 20 }, (_, i) => [
					`E${i}`,
					{ layer: "entity", message: "m" },
				]),
			]),
		};
		const start = performance.now();
		const files = generate(spec as never);
		expect(performance.now() - start).toBeLessThan(1000);
		expect(
			files.some((file) => file.contents.includes(" ".repeat(20_000))),
		).toBe(true);
	});
});

describe("SEC-33: a spec file that is not valid JSON", () => {
	test("SEC-33: the error names the file, never its text", async () => {
		const { project } = await scratch();
		const file = join(project, "settings.json");
		for (const text of [
			'{\n  "Stripe": sk_live_ABCDEFGHIJ0123\n}\n',
			"{\n  \"Stripe\": 'sk_live_ABCDEFGHIJ0123'\n}\n",
		]) {
			await writeFile(file, text);
			await expectNoText(file);
		}
	});
});

async function expectNoText(file: string): Promise<void> {
	const error = await loadSpec(file).then(
		() => undefined,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(SpecLoadError);
	const message = (error as Error).message;
	expect(message).toContain("not valid JSON");
	expect(message).toContain(file);
	for (const text of ["sk_live", "Stripe", "ABCDEFGHIJ"]) {
		expect(message).not.toContain(text);
	}
}

describe("SEC-39: an output.dir on another drive or root", () => {
	const ROOTED = [
		"D:\\evil",
		"D:/evil",
		"D:evil",
		"C:\\outside",
		"\\outside",
		"\\\\server\\share\\x",
		"//server/share/x",
		"/abs",
	];

	test("SEC-39: validateSpec refuses an output.dir absolute on any platform or with a drive", () => {
		for (const dir of ROOTED) {
			expect(
				validateSpec({ version: 1, output: { dir } }, {}).map(
					({ code, path }) => `${code}@${path.join(".")}`,
				),
				dir,
			).toEqual(["invalid_output@output.dir"]);
		}
		expect(
			validateSpec({ version: 1, output: { dir: "src/domain" } }, {}),
		).toEqual([]);
	});

	test("SEC-39: such an output.dir in an extended spec is refused", async () => {
		const { project } = await scratch();
		await mkdir(join(project, "shared"));
		const file = join(project, "afora.json");
		for (const dir of ROOTED) {
			await writeFile(
				join(project, "shared/afora.json"),
				JSON.stringify({ version: 1, output: { dir } }),
			);
			const refused = resolveExtended(
				{ version: 1, extends: ["./shared"] },
				file,
				{ root: project },
			);
			await expect(refused, dir).rejects.toThrow("output.dir");
		}
	});

	test("SEC-39: a path on another Windows drive is not inside the project", () => {
		expect(isInsideWith(win32, "C:\\proj", "D:\\evil\\x.ts")).toBe(false);
		expect(isInsideWith(win32, "C:\\proj", "C:\\outside\\x.ts")).toBe(false);
		expect(isInsideWith(win32, "C:\\proj", "C:\\proj\\src\\x.ts")).toBe(true);
		expect(isInsideWith(win32, "C:\\proj", "C:\\proj")).toBe(true);
	});
});

describe("SEC-40: tooling directories spelled as Windows also reads them", () => {
	const TOOLING = [
		"node_modules.",
		"node_modules ",
		"node_modules. .",
		"node_modules::$INDEX_ALLOCATION",
		"node_modules:x",
		".git.",
		".git ::$INDEX_ALLOCATION",
		"NODE_M~1",
		"node_m~2",
		"GIT~1",
		"src/GIT~1/hooks",
	];

	test("SEC-40: inTooling and output.dir refuse them", async () => {
		const { project } = await scratch();
		for (const dir of TOOLING) {
			expect(inTooling(dir), dir).toBe(true);
			expect(paths({ version: 1, output: { dir } }, project), dir).toEqual([
				"outside_project@output.dir",
			]);
		}
		for (const dir of [
			"src/domain",
			"node_modules_old",
			"my~1",
			"src/git-hooks",
		]) {
			expect(inTooling(dir), dir).toBe(false);
		}
	});

	test("SEC-40: confinePath refuses them", async () => {
		const { project } = await scratch();
		for (const dir of TOOLING) {
			expect((await confinePath(project, `${dir}/x.ts`)).ok, dir).toBe(false);
		}
	});
});

/** A package `name` in `dir`/node_modules with this afora.json and package.json. */
async function aforaPackage(
	dir: string,
	name: string,
	spec: unknown,
	manifest: Record<string, unknown> = {},
): Promise<string> {
	const pkg = join(dir, "node_modules", name);
	await mkdir(pkg, { recursive: true });
	await writeFile(
		join(pkg, "package.json"),
		JSON.stringify({ name, ...manifest }),
	);
	await writeFile(
		join(pkg, "afora.json"),
		typeof spec === "string" ? spec : JSON.stringify(spec),
	);
	return pkg;
}

const failure = (promise: Promise<unknown>): Promise<unknown> =>
	promise.then(
		() => undefined,
		(caught: unknown) => caught,
	);

describe("SEC-54: a package named by extends, with a project root", () => {
	const outsideSpec = {
		version: 1,
		name: "OUTSIDE-SPEC",
		blueprints: { Outside: { fields: { a: "string" } } },
	};
	const extend = (project: string, ...refs: string[]) =>
		resolveExtended(
			{ version: 1, extends: refs },
			join(project, "afora.json"),
			{ root: project },
		);

	test("SEC-54: a package in a parent directory's node_modules is not read", async () => {
		const { project } = await scratch();
		await aforaPackage(dirname(project), "parentpkg", outsideSpec);
		const error = await failure(extend(project, "parentpkg"));
		expect(error).toBeInstanceOf(SpecLoadError);
		expect(String(error)).not.toContain("OUTSIDE-SPEC");
		// With node_modules in the project, still only its own packages.
		await mkdir(join(project, "node_modules"));
		expect(await failure(extend(project, "parentpkg"))).toBeInstanceOf(
			SpecLoadError,
		);
	});

	test("SEC-54: a package installed nowhere in the project is not looked up elsewhere", async () => {
		const { project } = await scratch();
		for (const name of ["typescript", "left-pad", "@types/bun"]) {
			expect(await failure(extend(project, name)), name).toBeInstanceOf(
				SpecLoadError,
			);
		}
	});

	test("SEC-54: a package of the project's node_modules that links out is not read", async () => {
		const { project, outside } = await scratch();
		await writeFile(join(outside, "package.json"), '{"name":"linked"}');
		await writeFile(join(outside, "afora.json"), JSON.stringify(outsideSpec));
		await mkdir(join(project, "node_modules"));
		await symlink(outside, join(project, "node_modules/linked"));
		const error = await failure(extend(project, "linked"));
		expect(error).toBeInstanceOf(SpecLoadError);
	});

	test("SEC-54: what a package spec extends stays in the project's node_modules", async () => {
		const { project, outside } = await scratch();
		await writeFile(join(outside, "afora.json"), JSON.stringify(outsideSpec));
		await aforaPackage(dirname(project), "parentpkg", outsideSpec);
		await aforaPackage(project, "by-path", {
			version: 1,
			extends: ["../../../outside"],
		});
		await aforaPackage(project, "by-package", {
			version: 1,
			extends: ["parentpkg"],
		});
		await mkdir(join(project, "config"));
		await writeFile(
			join(project, "config/afora.json"),
			JSON.stringify(outsideSpec),
		);
		await aforaPackage(project, "into-project", {
			version: 1,
			extends: ["../../config"],
		});
		for (const name of ["by-path", "by-package", "into-project"]) {
			const error = await failure(extend(project, name));
			expect(error, name).toBeInstanceOf(SpecLoadError);
		}
	});

	test("SEC-54: a package of the project is read, with what it extends from there", async () => {
		const { project } = await scratch();
		await aforaPackage(
			project,
			"@acme/auth",
			{ version: 1, name: "auth", extends: ["base-spec", "./more"] },
			{ exports: { ".": "./index.js", "./afora.json": "./afora.json" } },
		);
		await mkdir(join(project, "node_modules/@acme/auth/more"));
		await writeFile(
			join(project, "node_modules/@acme/auth/more/afora.json"),
			JSON.stringify({ version: 1, name: "more" }),
		);
		await aforaPackage(project, "base-spec", { version: 1, name: "base" });
		const extended = await extend(project, "@acme/auth");
		const nameOf = (resolved: unknown) =>
			(resolved as { spec?: { name?: string } } | undefined)?.spec?.name;
		const auth = extended["@acme/auth"];
		expect(nameOf(auth)).toBe("auth");
		expect(nameOf(auth?.extends?.["base-spec"])).toBe("base");
		expect(nameOf(auth?.extends?.["./more"])).toBe("more");
		// A package that does not export ./afora.json is not read.
		await aforaPackage(
			project,
			"closed",
			{ version: 1 },
			{ exports: { ".": "./index.js" } },
		);
		expect(await failure(extend(project, "closed"))).toBeInstanceOf(
			SpecLoadError,
		);
	});
});

describe("SEC-55: the messages of resolveExtended with a project root", () => {
	test("SEC-55: no message carries an absolute path", async () => {
		const { project } = await scratch();
		const base = dirname(project);
		await aforaPackage(base, "brokenpkg", "{ not json");
		await aforaPackage(project, "broken-inside", "{ not json");
		await mkdir(join(project, "node_modules/linked-out"), { recursive: true });
		for (const ref of [
			"no-such-package-xyz",
			"brokenpkg",
			"broken-inside",
			"./missing.json",
			"./missing",
		]) {
			const error = await failure(
				resolveExtended(
					{ version: 1, extends: [ref] },
					join(project, "afora.json"),
					{ root: project },
				),
			);
			expect(error, ref).toBeInstanceOf(SpecLoadError);
			const message = (error as Error).message;
			expect(message, ref).not.toContain(base);
			expect(message, ref).not.toContain(tmpdir());
		}
	});
});

describe("SEC-56: a free-form JSON object printed as a literal", () => {
	test("SEC-56: a key whose value prints as the same token is not a shorthand", () => {
		const spec = {
			version: 1,
			name: "blog",
			output: { dir: "src/domain" },
			provider: "inMemory",
			entities: {
				Post: { fields: { title: "text", slug: "slug" }, unique: ["slug"] },
			},
			repositories: {
				Posts: { entity: "Post", actions: ["findById", "create"] },
			},
			useCases: {
				Publish: {
					input: { fields: { title: "text", slug: "slug" } },
					response: { fields: { post: "Post" } },
					dependencies: { posts: "Posts" },
					implementation: {
						steps: [
							{
								build: "Post",
								values: { title: "$input.title", slug: "$input.slug" },
								as: "post",
							},
							{ create: "posts", value: "$post", as: "saved" },
							{ return: { post: "$saved" } },
						],
					},
				},
			},
			commands: { Blog: { useCases: { publish: "Publish" } } },
			outputs: {
				Api: {
					commands: ["Blog"],
					pipe: [
						{
							sink: "openapi",
							options: {
								info: { title: "x", version: "1" },
								servers: [
									{
										url: "/",
										"x-codes": {
											"200": 200,
											true: true,
											null: null,
											'"a"': "a",
											"1.5": 1.5,
										},
									},
								],
							},
						},
					],
				},
			},
		};
		expect(validateSpec(spec)).toEqual([]);
		const outputs = generate(spec as never).find((file) =>
			file.path.endsWith("outputs.ts"),
		);
		const contents = outputs?.contents ?? "";
		expect(contents).toContain('"x-codes"');
		const transpiler = new Bun.Transpiler({ loader: "ts" });
		expect(() => transpiler.transformSync(contents)).not.toThrow();
		for (const property of ['"200": 200', "true: true", "null: null"]) {
			expect(contents).toContain(property);
		}
	});
});

describe("SEC-72: the tenant the caller is checked in is the one the repositories read", () => {
	const specOf = (tenant: string, dependencies: Record<string, string>) => ({
		version: 1,
		name: "notes",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Note: { fields: { projectId: "string", title: "text" } },
			Task: { fields: { orgId: "string", title: "text" } },
		},
		repositories: {
			Notes: {
				entity: "Note",
				actions: ["findMany"],
				scope: { key: "projectId", context: "workspace" },
			},
			Tasks: {
				entity: "Task",
				actions: ["findMany"],
				scope: { key: "orgId", context: "org" },
			},
		},
		useCases: {
			ListNotes: {
				input: { fields: {} },
				response: { fields: {} },
				context: {
					fields: { projectId: "string", workspace: "string", org: "string" },
				},
				access: { scopes: ["notes:read"], tenant: { context: tenant } },
				dependencies,
				implementation: { steps: [{ return: {} }] },
			},
		},
	});
	const accessIssues = (spec: object) =>
		validateSpec(spec).filter(
			(issue) =>
				issue.code === "invalid_access" &&
				issue.path.join(".") === "useCases.ListNotes.access.tenant.context",
		);

	test("SEC-72: a tenant key other than the scope of a repository is an error", () => {
		const [found] = accessIssues(specOf("projectId", { notes: "Notes" }));
		expect(found?.message).toContain('"projectId"');
		expect(found?.message).toContain('"workspace"');
	});

	test("SEC-72: repositories scoped by two context keys are an error naming both", () => {
		const [found] = accessIssues(
			specOf("workspace", { notes: "Notes", tasks: "Tasks" }),
		);
		expect(found?.message).toContain('"workspace"');
		expect(found?.message).toContain('"org"');
	});

	test("SEC-72: the same key, or no scoped repository, is valid", () => {
		expect(accessIssues(specOf("workspace", { notes: "Notes" }))).toEqual([]);
		expect(accessIssues(specOf("projectId", {}))).toEqual([]);
	});
});

describe("SEC-104: a view of records nested many times over", () => {
	/** `levels` declarations, each with two fields of the next one; `last` holds the fields of the last. */
	const nested = (
		levels: number,
		last: Record<string, unknown> = { a: "string" },
	) =>
		Object.fromEntries(
			Array.from({ length: levels }, (_, level) => [
				`Level${level}`,
				{
					fields:
						level === levels - 1
							? last
							: { a: `Level${level + 1}`, b: `Level${level + 1}` },
				},
			]),
		);
	const spec = (
		declared: Record<string, unknown>,
		fields: Record<string, unknown>,
	) =>
		({
			version: 1,
			name: "nested",
			output: { dir: "src/domain" },
			...declared,
			views: { Shown: { of: "Level0", fields } },
			useCases: {
				Ping: {
					input: { fields: {} },
					response: { fields: { ok: "boolean" } },
					implementation: { steps: [{ return: { ok: true } }] },
				},
			},
		}) as unknown as Parameters<typeof generate>[0];
	const issuesOf = (value: unknown) =>
		validateSpec(value).map(({ code, path }) => [code, path.join(".")]);
	/** Gives the source to a function, which reads no field of the view. */
	const labelled = {
		run: "label",
		fn: { import: "../label.ts#label" },
		args: ["$"],
		params: { fields: { source: "json" } },
		returns: "string",
	};

	test("one too large to write out is refused at its field, in little time", () => {
		for (const declared of [
			{ records: nested(40) },
			// The last one is masked, so no blueprint is what its JSON is.
			{ blueprints: nested(40, { a: "password" }) },
		]) {
			const large = spec(declared, { first: "$.a.a", all: "$.a" });
			const started = performance.now();
			const issues = validateSpec(large);
			expect(issues.map(({ code, path }) => [code, path.join(".")])).toEqual([
				["invalid_view", "views.Shown.fields.first"],
			]);
			expect(issues[0]?.message).toContain("is too large to check");
			expect(() => generate(large)).toThrow("too large to check");
			deriveSpec(large);
			expect(performance.now() - started).toBeLessThan(3_000);
		}
	});

	test("one within the bounds is as it was", () => {
		expect(
			issuesOf(spec({ records: nested(9) }, { all: "$", first: "$.a.a" })),
		).toEqual([]);
	});

	test("what is sensitive is found at any depth and never given to a function", () => {
		for (const levels of [3, 40, 500]) {
			const of = (last: string) =>
				issuesOf(spec({ records: nested(levels, { a: last }) }, { labelled }));
			expect(of("string")).toEqual([]);
			expect(of("password")).toEqual([
				["invalid_view", "views.Shown.fields.labelled.args.0"],
			]);
		}
	});

	test("one past the bounds gives no field a sensitive value could pass by", () => {
		const large = spec(
			{ records: nested(40, { a: "password" }) },
			{ all: "$.a", labelled },
		);
		expect(issuesOf(large)).toEqual([
			["invalid_view", "views.Shown.fields.labelled.args.0"],
		]);
	});

	test("the keys a record lists as sensitive, and long lists of values, count too", () => {
		const levels = 11;
		const wide = (last: Record<string, unknown>, keys: string[]) =>
			Object.fromEntries(
				Object.entries(nested(levels, last)).map(([name, { fields }]) => [
					name,
					{
						fields: {
							...fields,
							...Object.fromEntries(keys.map((key) => [key, "string"])),
						},
						...(keys.length > 0 ? { sensitive: keys } : {}),
					},
				]),
			);
		const secrets = Array.from({ length: 50 }, (_, key) => `secret${key}`);
		const values = Array.from({ length: 3_000 }, (_, value) => `v${value}`);
		for (const records of [
			wide({ z: "string" }, secrets),
			wide({ z: { enum: values } }, []),
			wide({ z: { file: { types: values.map((v) => `image/${v}`) } } }, []),
		]) {
			expect(issuesOf(spec({ records }, { all: "$" }))).toEqual([
				["invalid_view", "views.Shown.fields.all"],
			]);
		}
	});

	/** Views named by `prefix` that each write out some 6,000 fields, within what one may give. */
	const largeViews = (prefix: string, count: number) =>
		Object.fromEntries(
			Array.from({ length: count }, (_, index) => [
				`${prefix}${index}`,
				{ of: "Level0", fields: { all: "$" } },
			]),
		);
	const small = { of: "Alone", fields: { a: "$.a" } };
	const alone = { Alone: { fields: { a: "string" } } };

	test("the total of the views of a spec is told once, as the total", () => {
		const base = spec({ records: { ...nested(12), ...alone } }, {});
		const views = { ...largeViews("Large", 20), Small: small };
		const issues = validateSpec({ ...base, views });
		expect(issues.map(({ code, path }) => [code, path[0]])).toEqual([
			["invalid_view", "views"],
		]);
		expect(issues[0]?.message).toContain(
			"The views of this spec give more than 100,000 fields in all",
		);
		expect(issues[0]?.message).toContain('"Large0"');
	});

	test("a view refused on its own puts no blame on the others", () => {
		const base = spec({ records: { ...nested(40), ...alone } }, {});
		const views = { ...largeViews("Large", 12), Small: small };
		const issues = validateSpec({ ...base, views });
		expect(issues.length).toBeGreaterThan(0);
		for (const { path, message } of issues) {
			expect(String(path[1])).toStartWith("Large");
			expect(message).not.toContain("in all");
		}
	});

	test("the views of the specs it extends do not count as its own", () => {
		const parent = (prefix: string) => {
			const records = JSON.parse(
				JSON.stringify(nested(12)).replaceAll("Level", `${prefix}Level`),
			);
			const views = JSON.parse(
				JSON.stringify(largeViews(prefix, 10)).replaceAll(
					"Level0",
					`${prefix}Level0`,
				),
			);
			const declared = {
				...spec({ records }, {}),
				name: prefix.toLowerCase(),
				output: { dir: `src/${prefix}` },
				views,
				useCases: undefined,
			};
			return {
				spec: JSON.parse(JSON.stringify(declared)),
				extends: {},
				outputDir: `/x/${prefix}`,
			};
		};
		const app = {
			...spec({ records: alone }, {}),
			extends: ["../first", "../second"],
			views: { Small: small },
		};
		expect(
			validateSpec(app, {
				"../first": parent("First"),
				"../second": parent("Second"),
			} as unknown as Parameters<typeof validateSpec>[1]),
		).toEqual([]);
	});

	test("a use case that answers with a refused view is told nothing else", () => {
		const base = spec({ records: nested(40) }, { first: "$.a", title: "$.b" });
		const answered = {
			...base,
			useCases: {
				Show: {
					input: { fields: { value: "Level0" } },
					response: "Shown",
					implementation: {
						steps: [
							{ return: { first: "$input.value.a", title: "$input.value.b" } },
						],
					},
				},
			},
		};
		expect(issuesOf(answered)).toEqual([
			["invalid_view", "views.Shown.fields.first"],
		]);
	});

	test("the sensitive value of the input of a job is found in little time", () => {
		const job = (last: string) => {
			const base = spec({ records: nested(40, { a: last }) }, {});
			return {
				...base,
				provider: "inMemory",
				views: undefined,
				useCases: {
					Ping: {
						input: { fields: { value: "Level0" } },
						response: { fields: {} },
						implementation: { steps: [{ return: {} }] },
					},
				},
				delivery: {},
				jobs: { Later: { run: "Ping" } },
			};
		};
		const read = (last: string) =>
			validateSpec(JSON.parse(JSON.stringify(job(last))));
		const started = performance.now();
		expect(read("string")).toEqual([]);
		expect(JSON.stringify(read("password"))).toContain("a.a.a.a");
		expect(performance.now() - started).toBeLessThan(3_000);
	});
});

// What `afora diff` has to tell of two versions of one application.

/** A spec edited as data. */
// biome-ignore lint/suspicious/noExplicitAny: specs are edited as data
type Edited = any;

function shop(): Edited {
	return {
		version: 1,
		name: "shop",
		entities: {
			Post: {
				fields: { title: "string", status: "string", ownerId: "string" },
				change: ["status"],
				events: { emits: ["Published"] },
			},
		},
		exceptions: {
			NotYours: { layer: "application", message: "not yours" },
		},
		repositories: {
			Posts: { entity: "Post", actions: ["findById", "update"] },
		},
		useCases: {
			Read: {
				access: { scopes: ["posts:read"] },
				input: { fields: { id: "string" } },
				context: { fields: { role: "string" } },
				response: {
					fields: {
						status: "string",
						title: { type: "string", optional: true },
					},
				},
				dependencies: { posts: "Posts" },
				errors: ["NotYours"],
				implementation: {
					steps: [
						{ find: "posts.findById", args: ["$input.id"], as: "post" },
						{ ensure: "exists", value: "$post", error: "NotYours" },
						{
							when: { eq: ["$context.role", "admin"] },
							return: { status: "$post.status", title: "$post.title" },
						},
						{ return: { status: "$post.status" } },
					],
				},
			},
		},
		commands: {
			Blog: {
				context: { fields: { role: "string" } },
				useCases: { read: "Read" },
			},
		},
		outputs: {
			Api: {
				commands: ["Blog"],
				pipe: [{ sink: "openapi", options: { title: "shop", version: "1" } }],
			},
		},
	};
}

const compared = (
	both: (spec: Edited) => void,
	edit: (spec: Edited) => void,
) => {
	const before = shop();
	both(before);
	const after = structuredClone(before);
	edit(after);
	for (const spec of [before, after]) expect(validateSpec(spec)).toEqual([]);
	return diffApi({ value: before }, { value: after });
};

const nothing = () => {};

describe("SEC-114: a step that returns early is compared whole", () => {
	const steps = (spec: Edited) => spec.useCases.Read.implementation.steps;

	test.each([
		["another condition", { ne: ["$context.role", "admin"] }],
		["a condition that never holds", { eq: ["$context.role", "nobody"] }],
	])("SEC-114: %s on a return is told", (_, when) => {
		const diff = compared(nothing, (spec) => {
			steps(spec)[2].when = when;
		});
		expect(apiDiffFails(diff, "weaker")).toBe(true);
	});

	test("SEC-114: a return with a condition that gives less is told", () => {
		const diff = compared(nothing, (spec) => {
			delete steps(spec)[2].return.title;
		});
		expect(apiDiffFails(diff, "weaker")).toBe(true);
	});

	test("a return with no condition may give less", () => {
		const diff = compared(
			(spec) => {
				steps(spec)[3].return.title = "$post.title";
			},
			(spec) => {
				delete steps(spec)[3].return.title;
			},
		);
		expect(diff.changes.map(({ effect }) => effect)).toEqual(["neutral"]);
	});
});

describe("SEC-115: a response that differs is told", () => {
	const described = (schema: unknown) => ({
		value: {
			useCases: {
				Read: {
					access: { scopes: ["a"] },
					response: {
						profile: { kind: "property", name: "profile", schema },
					},
				},
			},
			commands: { C: { operations: { read: { ref: "Read" } } } },
		},
	});
	const holds = (properties: Record<string, unknown>) => ({
		type: "object",
		properties,
	});

	test("SEC-115: a property of describe() that holds more", () => {
		const diff = diffApi(
			described(holds({ name: { type: "string" } })),
			described(
				holds({ name: { type: "string" }, document: { type: "string" } }),
			),
		);
		expect(apiDiffFails(diff, "weaker")).toBe(true);
	});

	test("SEC-115: an enum of describe() that gained a value", () => {
		const diff = diffApi(
			described({ enum: ["draft"] }),
			described({ enum: ["draft", "hidden"] }),
		);
		expect(apiDiffFails(diff, "weaker")).toBe(true);
	});

	test.each([
		["became optional", { type: "string", optional: true }],
		["takes null", { type: "string", clearable: true }],
		["holds any value", "json"],
	])("SEC-115: a response field of a spec that %s", (_, field) => {
		const diff = compared(nothing, (spec) => {
			spec.useCases.Read.response.fields.status = field;
		});
		expect(apiDiffFails(diff, "weaker")).toBe(true);
	});

	test("SEC-115: a response field of a spec that became required", () => {
		const diff = compared(
			(spec) => {
				spec.useCases.Read.implementation.steps[3].return.title = "$post.title";
			},
			(spec) => {
				spec.useCases.Read.response.fields.title = "string";
			},
		);
		expect(diff.changes.length).toBeGreaterThan(0);
	});
});

describe("SEC-116: what a new operation reaches without calling it", () => {
	const purge = (spec: Edited) => {
		spec.delivery = {};
		spec.commands.Blog.transaction = true;
		spec.useCases.Purge = {
			input: { fields: { id: "string" } },
			response: { fields: { ok: "string" } },
			implementation: { steps: [{ return: { ok: "$input.id" } }] },
		};
		spec.commands.Tasks = { useCases: { purge: "Purge" } };
	};
	const asks = (spec: Edited, steps: unknown[]) => {
		spec.useCases.Ask = {
			access: { scopes: ["posts:read"] },
			input: { fields: { id: "string" } },
			response: { fields: { ok: "string" } },
			dependencies: { posts: "Posts" },
			errors: ["NotYours"],
			implementation: { steps: [...steps, { return: { ok: "$input.id" } }] },
		};
		spec.commands.Blog.useCases.ask = "Ask";
	};

	test.each([["Tasks.purge"], ["Purge"]])(
		"SEC-116: a job that runs %s, enqueued by a new operation",
		(run) => {
			const diff = compared(
				(spec) => {
					purge(spec);
					spec.jobs = { PurgeJob: { run } };
				},
				(spec) =>
					asks(spec, [{ enqueue: "PurgeJob", input: { id: "$input.id" } }]),
			);
			expect(apiDiffFails(diff, "weaker")).toBe(true);
		},
	);

	test("SEC-116: a subscription to an event that a new operation raises", () => {
		const diff = compared(
			(spec) => {
				purge(spec);
				spec.subscriptions = {
					Told: {
						on: "Post.Published",
						run: "Tasks.purge",
						input: { id: "$event.id" },
					},
				};
			},
			(spec) =>
				asks(spec, [
					{ find: "posts.findById", args: ["$input.id"], as: "post" },
					{ ensure: "exists", value: "$post", error: "NotYours" },
					{ update: "posts", value: "$post" },
				]),
		);
		expect(apiDiffFails(diff, "weaker")).toBe(true);
	});

	test("a new operation that only reads raises nothing", () => {
		const diff = compared(
			(spec) => {
				purge(spec);
				spec.subscriptions = {
					Told: {
						on: "Post.Published",
						run: "Tasks.purge",
						input: { id: "$event.id" },
					},
				};
			},
			(spec) =>
				asks(spec, [
					{ find: "posts.findById", args: ["$input.id"], as: "post" },
				]),
		);
		expect(apiDiffFails(diff, "weaker")).toBe(false);
	});
});
