import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { dirname } from "node:path/posix";
import {
	type COLLECTION_KEYS,
	catalog,
	DIAGRAM_FORMATS,
	DIAGRAM_VIEWS,
	type DiagramFormat,
	type DiagramView,
	declarationSchemas,
	diagramOf,
	fieldDefinition,
	generate,
	InvalidSpecError,
	remoteSkippedIssues,
	replacedLine,
	type Spec,
	type SpecIssue,
	specSchema,
	writeGenerated,
} from "@afora/codegen";
import { type TSchema, Type } from "typebox";
import { type DocPage, docsLibrary } from "./docs";
import {
	applicationOf,
	describeApp,
	extractFromApp,
	ToolError,
} from "./extract";
import {
	projectDifferences,
	projectViewOfDescription,
	projectViewOfSpec,
} from "./project-view";
import {
	catalogsOf,
	codegenOptionsOf,
	dependentIssues,
	type Project,
	readSpec,
	remoteDocumentsOf,
	type SpecFile,
	targetSpec,
	validateInProject,
	writeSpec,
} from "./spec-file";
import { checkCancelled, takingTurns } from "./turns";
import { type TypecheckResult, typecheck } from "./typecheck";

const json = <T>(schema: TSchema): T => JSON.parse(JSON.stringify(schema)) as T;

const KINDS = [
	"property",
	"blueprint",
	"record",
	"entity",
	"environment",
	"repository",
	"exception",
	"useCase",
	"command",
	"output",
] as const;
type Kind = (typeof KINDS)[number];

const COLLECTION_OF: Readonly<Record<Kind, (typeof COLLECTION_KEYS)[number]>> =
	{
		property: "properties",
		blueprint: "blueprints",
		record: "records",
		entity: "entities",
		environment: "environments",
		repository: "repositories",
		exception: "exceptions",
		useCase: "useCases",
		command: "commands",
		output: "outputs",
	};

type Json = Record<string, unknown>;

/** A tool: the name and description an agent sees, the JSON Schema of its input and its handler. */
export interface ToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: Json;
	readonly readOnly: boolean;
	handle(args: Json, project: Project): Promise<unknown>;
}

/**
 * The `spec` of the tools that take a whole afora.json. Its JSON Schema is
 * not inlined: it would go with every request an agent makes, and the server
 * validates what it receives anyway. `afora_schema` gives it on demand.
 */
const SPEC_OBJECT_INPUT = {
	type: "object",
	description:
		"The contents of afora.json. Its JSON Schema: afora_schema, or the resource afora://spec/schema.",
} as const;

/** The JSON Schema of a whole spec, or of one kind of declaration with the `$defs` it uses. */
function schemaOf(kind?: Kind): Json {
	if (kind === undefined) return json<Json>(specSchema);
	const schema = json<Json>(declarationSchemas[kind]);
	return JSON.stringify(schema).includes('"#/$defs/Field"')
		? { ...schema, $defs: { Field: json(fieldDefinition) } }
		: schema;
}

function issuesResult(issues: SpecIssue[]) {
	return { valid: issues.length === 0, issues };
}

/** The issues and, beside them, the warnings: advice that leaves `valid` as it is. */
function checkedResult(issues: SpecIssue[], warnings: SpecIssue[]) {
	return { ...issuesResult(issues), warnings };
}

/** The spec to work on: the file, else the one extracted from the configured application, else an empty one. */
async function currentSpec(
	project: Project,
	file: SpecFile,
): Promise<{ spec: Spec; source: "file" | "app" | "new" }> {
	const spec = await readSpec(project, file);
	if (spec) return { spec, source: "file" };
	if (!file.isRoot) throw new ToolError(`${file.path} cannot be read.`);
	if (project.app) {
		return {
			spec: await extractFromApp(project.root, project.app),
			source: "app",
		};
	}
	return { spec: { version: 1 }, source: "new" };
}

function asSpec(value: unknown): Spec {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new ToolError(
			"`spec` must be a JSON object (the contents of afora.json).",
		);
	}
	return value as Spec;
}

function kindOf(value: unknown): Kind {
	if (!KINDS.includes(value as Kind)) {
		throw new ToolError(`\`kind\` must be one of: ${KINDS.join(", ")}.`);
	}
	return value as Kind;
}

function nameOf(value: unknown): string {
	if (typeof value !== "string" || value === "") {
		throw new ToolError(
			"`name` must be the PascalCase name of the declaration.",
		);
	}
	return value;
}

/** Saves `spec` if it validates; otherwise reports why and writes nothing. */
async function saveIfValid(
	project: Project,
	file: SpecFile,
	spec: Spec,
	extra: Json = {},
) {
	const { issues, warnings } = await validateInProject(project, spec, file);
	if (issues.length > 0) {
		return {
			written: false,
			...checkedResult(issues, warnings),
			hint: "Nothing was written. Fix the issues (declare what a declaration uses first) and retry.",
			...extra,
		};
	}
	await writeSpec(project, spec, file);
	// The change is the extended spec's own valid state: it is written, and
	// what it breaks in the specs that extend it is reported.
	const broken = await dependentIssues(project, file);
	return {
		written: true,
		path: file.path,
		...checkedResult(broken, warnings),
		...(broken.length > 0 ? { note: brokenNote(file) } : {}),
		...extra,
	};
}

const brokenNote = (file: SpecFile) =>
	`${file.path} was written: it is valid on its own. The issues are in the specs that extend it (each names its file in \`spec\`): change them, or ${file.path} again.`;

/**
 * At most 240 characters of `line` around `term`, cut between words: around
 * the first match outside a code span when there is one (prose says more than
 * the name of an option), else around the first match.
 */
export function around(line: string, term: string): string {
	const text = line.trim();
	if (text.length <= 240) return text;
	const lower = text.toLowerCase();
	const matches: number[] = [];
	for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + 1))
		matches.push(at);
	const inCode = (at: number) =>
		(text.slice(0, at).match(/`/g)?.length ?? 0) % 2 === 1;
	const match = matches.find((at) => !inCode(at)) ?? matches[0] ?? 0;
	let start = Math.max(0, match - 100);
	let end = Math.min(text.length, start + 240);
	if (start > 0 && !/\s/.test(text[start - 1] ?? "")) {
		const space = text.indexOf(" ", start);
		if (space >= 0 && space < match) start = space + 1;
	}
	if (end < text.length && !/\s/.test(text[end] ?? "")) {
		const space = text.lastIndexOf(" ", end);
		if (space > match + term.length) end = space;
	}
	const slice = text.slice(start, end).trim();
	return `${start > 0 ? "..." : ""}${slice}${end < text.length ? "..." : ""}`;
}

/** The name an entry of the catalog goes by: the string itself, else its `name`, `action` or `kind`. */
function entryName(entry: unknown): string | undefined {
	if (typeof entry === "string") return entry;
	if (typeof entry !== "object" || entry === null) return undefined;
	const { name, action, kind } = entry as Json;
	const named = name ?? action ?? kind;
	return typeof named === "string" ? named : undefined;
}

/**
 * What `afora_catalog` answers: the whole catalog with no arguments (as it
 * always did), the list of its sections, one section, or the entries of a name.
 * `notes` (`catalogIssues`, `replaced`) say what is wrong with the catalog or
 * what a flag replaced: they are not a section, and come with every answer.
 */
function catalogPart(
	full: Json,
	notes: Json,
	section: unknown,
	name: unknown,
): unknown {
	if (section === undefined && name === undefined) return { ...full, ...notes };
	if (section !== undefined && typeof section !== "string") {
		throw new ToolError("`section` must be a string.");
	}
	if (name !== undefined && (typeof name !== "string" || name === "")) {
		throw new ToolError("`name` must be a non-empty string.");
	}
	const sections = Object.keys(full).filter((key) => Array.isArray(full[key]));
	if (section === "index") {
		if (name !== undefined) {
			throw new ToolError(
				'`name` does not go with section "index": call afora_catalog({ name }) alone, or with a section to search.',
			);
		}
		return {
			sections: sections.map((key) => ({
				section: key,
				entries: (full[key] as unknown[]).length,
				chars: JSON.stringify(full[key]).length,
			})),
			note: "Read one with afora_catalog({ section }), or the entries of a name with afora_catalog({ name }).",
			...notes,
		};
	}
	if (section !== undefined && !sections.includes(section)) {
		throw new ToolError(
			`There is no section "${section}". The sections: index, ${sections.join(", ")}.`,
		);
	}
	const searched = section === undefined ? sections : [section];
	if (name === undefined) {
		return { section, entries: full[section as string], ...notes };
	}
	const found = searched.flatMap((key) =>
		(full[key] as unknown[])
			.filter((entry) => entryName(entry) === name)
			.map((entry) => ({ section: key, entry })),
	);
	if (found.length === 0) {
		throw new ToolError(
			`No entry is named "${name}"${section === undefined ? "" : ` in ${section}`}. Names are case-sensitive; afora_catalog({ section }) lists a section.`,
		);
	}
	return section === undefined
		? { name, entries: found, ...notes }
		: { section, name, entries: found.map(({ entry }) => entry), ...notes };
}

/** How many generations wrote files in each project, to tell the change of another call from one of a formatter. */
const generations = new Map<string, number>();
const generationsIn = (root: string) => generations.get(root) ?? 0;

/**
 * The type check of `files`, just generated. It is out of the turn of the
 * call, so they may change meanwhile: the diagnostics stay, with a `note`.
 */
async function typecheckOf(
	root: string,
	files: ReturnType<typeof generate>,
): Promise<TypecheckResult & { readonly note?: string }> {
	const before = generationsIn(root);
	const result = await typecheck(
		root,
		files.map((file) => file.path),
	);
	if (!result.ran) return result;
	for (const { path, contents } of files) {
		const now = await readFile(join(root, path), "utf8").catch(() => undefined);
		if (now === contents) continue;
		return {
			...result,
			note:
				generationsIn(root) === before
					? `${path} changed during the type check, not by this server (a formatter, an editor): the diagnostics may be of its text before or after that.`
					: `Another call generated ${path} during the type check: call afora_generate again to check what is there now.`,
		};
	}
	return result;
}

/**
 * What afora_generate does for the spec file `args.spec` names (afora.json
 * by default): validate it, generate its files and, unless `dryRun`, write
 * them and type-check them.
 */
async function generateSpecFile(project: Project, args: Json) {
	const file = await targetSpec(project, args.spec);
	const spec = await readSpec(project, file);
	if (!spec) {
		throw new ToolError(
			`There is no ${file.path} to generate from. Create it with afora_spec_write or afora_spec_upsert.`,
		);
	}
	const { extended, issues, warnings } = await validateInProject(
		project,
		spec,
		file,
	);
	if (issues.length > 0)
		return { generated: false, ...checkedResult(issues, warnings) };
	// The output.dir of a spec is relative to its own directory.
	const home = dirname(file.path);
	// The remotes from their pin only: no MCP tool reads the network.
	const pinned = await remoteDocumentsOf(project, file, spec);
	if (pinned.issues.length > 0) {
		return {
			generated: false,
			...issuesResult(pinned.issues),
			hint: "The remotes are read and pinned by `afora generate` in a terminal (the only command that reads the network); this tool generates from the pin.",
		};
	}
	// What a client cannot call is left out of the services: said, as afora client says it.
	const skipped = remoteSkippedIssues(
		(spec as { remotes?: NonNullable<Spec["remotes"]> }).remotes ?? {},
		pinned.documents,
	);
	let files: ReturnType<typeof generate>;
	try {
		files = generate(spec, extended, {
			...(await codegenOptionsOf(project)),
			remotes: pinned.documents,
		}).map((generated) =>
			home === "."
				? generated
				: { ...generated, path: `${home}/${generated.path}` },
		);
	} catch (error) {
		if (error instanceof InvalidSpecError) {
			return { generated: false, ...issuesResult([...error.issues]) };
		}
		throw error;
	}
	if (args.dryRun === true) {
		const preview = await writeGenerated(project.root, files, {
			dryRun: true,
		});
		return {
			generated: true,
			dryRun: true,
			warnings,
			files,
			wouldRemove: preview.removed,
			refused: preview.refused,
			...(skipped.length > 0 ? { skipped } : {}),
		};
	}
	checkCancelled(project);
	const result = await writeGenerated(project.root, files);
	if (result.refused.length > 0) {
		return {
			generated: false,
			refused: result.refused,
			hint: "Nothing was written. These files exist and are not generated ones (no banner), or are outside the project. Change output.dir or move them.",
		};
	}
	if (result.written.length + result.removed.length > 0) {
		generations.set(project.root, generationsIn(project.root) + 1);
	}
	// Nothing more is written: the next call need not wait for tsc.
	project.leaveTurn?.();
	const check =
		args.typecheck === false
			? { ran: false as const, reason: "Skipped (typecheck: false)." }
			: await typecheckOf(project.root, files);
	return {
		generated: true,
		warnings,
		written: result.written,
		unchanged: result.unchanged,
		removed: result.removed,
		typecheck: check,
		...(skipped.length > 0 ? { skipped } : {}),
	};
}

/**
 * Refuses a `generate` that is not a boolean. The tools that write call it
 * before they write, so a bad `generate` leaves the spec on disk as it was.
 */
function checkGenerate(generate: unknown): void {
	if (generate !== undefined && typeof generate !== "boolean") {
		throw new ToolError("`generate` must be a boolean.");
	}
}

/**
 * The result of a write, with `generation` beside it when `generate: true`:
 * the files generated from the spec just written, as afora_generate gives
 * them, so one call writes and generates.
 */
async function withGeneration(
	project: Project,
	file: SpecFile,
	saved: Json,
	generate: unknown,
): Promise<Json> {
	if (generate !== true) return saved;
	if (saved.written !== true) {
		return {
			...saved,
			generation: { skipped: "Nothing was written, so nothing was generated." },
		};
	}
	try {
		return {
			...saved,
			generation: await generateSpecFile(project, { spec: file.path }),
		};
	} catch (error) {
		// The spec was written: say why the generation failed, keep the write.
		return {
			...saved,
			generation: {
				generated: false,
				error: error instanceof Error ? error.message : String(error),
			},
		};
	}
}

/** The `generate` argument of the tools that write a spec. */
const GENERATE_INPUT = {
	type: "boolean",
	description:
		"Also generate the code when the spec is written, as afora_generate does; its result comes back as `generation`. Default false.",
} as const;

/** The `spec` argument of the tools that work on one spec file. */
const SPEC_PATH_DESCRIPTION =
	"The spec to work on: the path, from the project directory, of afora.json (the default) or of a spec it extends, at any depth (e.g. packages/lib/afora.json). A spec it does not extend is refused.";

const definitions: readonly ToolDefinition[] = [
	{
		name: "afora_catalog",
		description:
			'What an afora.json can use (properties, record plugins, repository actions, ensure kinds, exceptions, providers, stages, policies, services, standard use cases), read from @afora/core and the project\'s packages. `section: "index"` lists the sections, `section` gives one and `name` the entries of a name; no arguments give everything. Call it before writing a declaration; do not guess names.',
		inputSchema: {
			type: "object",
			properties: {
				section: {
					type: "string",
					description:
						'"index" for the list of sections, or one of them: properties, recordPlugins, repositoryActions, ensureKinds, useCases, coreExceptions, providers, stages...',
				},
				name: {
					type: "string",
					description:
						"Only the entries of this name (a property, plugin, action, ensure kind, use case, exception...), in `section` or in every section.",
				},
			},
			additionalProperties: false,
		},
		readOnly: true,
		handle: async (args, project) => {
			// Read again on each call: a package installed since the last one is listed.
			const { options, issues, replaced } = await catalogsOf(project);
			const full: Json = {
				...catalog(),
				providers: [
					{
						name: "inMemory",
						builtin: true,
						note: 'provider: "inMemory" (or { "use": "inMemory" }), no options.',
					},
					...(options.providers ?? []),
				],
				stages: [
					...catalog().stages,
					...(options.stages ?? []).map((stage) => ({
						...stage,
						builtin: false,
					})),
				],
				policies: [
					...catalog().policies,
					...(options.policies ?? []).map((policy) => ({
						...policy,
						builtin: false,
					})),
				],
				services: [...(options.services ?? [])],
			};
			const notes: Json = {
				...(issues.length > 0 ? { catalogIssues: issues } : {}),
				...(replaced.length > 0
					? { replaced: replaced.map(replacedLine) }
					: {}),
			};
			return catalogPart(full, notes, args.section, args.name);
		},
	},
	{
		name: "afora_schema",
		description:
			"The JSON Schema of afora.json, or with `kind` the JSON Schema of one kind of declaration (what afora_spec_upsert takes as `declaration`), with the `$defs` it uses. Read it when unsure of a declaration's shape.",
		inputSchema: {
			type: "object",
			properties: {
				kind: {
					type: "string",
					enum: [...KINDS],
					description: "A kind of declaration. Omit for the whole afora.json.",
				},
			},
			additionalProperties: false,
		},
		readOnly: true,
		async handle(args) {
			return args.kind === undefined ? schemaOf() : schemaOf(kindOf(args.kind));
		},
	},
	{
		name: "afora_spec_read",
		description:
			"Reads afora.json (or, with `spec`, a spec it extends) with its validation issues; with no afora.json and an --app, the spec extracted from that code, not written. Use it before editing.",
		inputSchema: {
			type: "object",
			properties: {
				spec: { type: "string", description: SPEC_PATH_DESCRIPTION },
			},
			additionalProperties: false,
		},
		readOnly: true,
		async handle(args, project) {
			const file = await targetSpec(project, args.spec);
			const spec = await readSpec(project, file);
			if (spec) {
				const { issues } = await validateInProject(project, spec, file);
				return {
					source: "file",
					path: file.path,
					spec,
					...issuesResult(issues),
				};
			}
			if (!file.isRoot) throw new ToolError(`${file.path} cannot be read.`);
			if (project.app) {
				const extracted = await extractFromApp(project.root, project.app);
				return {
					source: "app",
					app: project.app,
					spec: extracted,
					note: "Extracted from the code; nothing was written. afora_spec_write or afora_spec_upsert saves a spec as afora.json.",
				};
			}
			return {
				source: "none",
				spec: null,
				note: 'There is no afora.json yet. Start with afora_spec_upsert (it creates one) or afora_spec_write with { "version": 1, ... }.',
			};
		},
	},
	{
		name: "afora_project",
		description:
			"The project as a map, read-only: entities, repositories, every operation with its implementation, route, access and id paths, and the routes of each output. Reads the application (--app or `app`) or afora.json; with both, `drift` lists where they differ, and `advice` lists what the core offers that the project does not use. Call it before adding a use case or a route.",
		inputSchema: json(
			Type.Object(
				{
					app: Type.Optional(
						Type.String({
							description:
								'An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with.',
						}),
					),
					compare: Type.Optional(
						Type.Boolean({
							description:
								"Compare the application with afora.json when the project has both, and report the differences in `drift`. Default true.",
						}),
					),
					source: Type.Optional(
						Type.Union([Type.Literal("app"), Type.Literal("file")], {
							description:
								'Where to read the project from: "file" is afora.json, "app" the application. By default the application when one is known, else afora.json.',
						}),
					),
				},
				{ additionalProperties: false },
			),
		),
		readOnly: true,
		async handle(args, project) {
			const { source } = args;
			if (source !== undefined && source !== "app" && source !== "file") {
				throw new ToolError('`source` must be "app" or "file".');
			}
			if (source === "file" && typeof args.app === "string") {
				throw new ToolError(
					'`app` names an application, and `source` is "file": give one of them.',
				);
			}
			const app = applicationOf(project.root, args.app, project.app);
			if (source === "app" && !app) {
				throw new ToolError(
					'No application is known. Pass `app` ("src/app.ts#App") or start the server with --app.',
				);
			}
			const spec = await readSpec(project);
			const inherits = (spec?.extends?.length ?? 0) > 0;
			/** The description of the application, read once; undefined when it cannot be. */
			let described: Promise<unknown> | undefined;
			const describedApp = () => {
				if (!app) return Promise.resolve(undefined);
				described ??= describeApp(project.root, app);
				return described;
			};
			/** Stages named by an import are opaque in the file: the application tells which they are. */
			const hasImportedStage = Object.values(
				(spec as { outputs?: Record<string, { pipe?: unknown[] }> } | undefined)
					?.outputs ?? {},
			).some((output) =>
				(output?.pipe ?? []).some(
					(stage) =>
						typeof stage === "object" &&
						stage !== null &&
						typeof (stage as { import?: unknown }).import === "string",
				),
			);
			const knownApplication =
				spec && app && args.compare !== false && hasImportedStage
					? await describedApp().catch(() => undefined)
					: undefined;
			const fromFile = spec
				? projectViewOfSpec(spec, knownApplication)
				: undefined;
			/** The differences between the two, when the project has both and they can be read. */
			const driftOf = async (
				application?: ReturnType<typeof projectViewOfDescription>,
			) => {
				if (args.compare === false || !app || !fromFile) return {};
				try {
					const fromApp =
						application ?? projectViewOfDescription(await describedApp());
					const differences = projectDifferences(fromApp, fromFile, inherits);
					return {
						drift: {
							between: [app, "afora.json"],
							inSync: differences.length === 0,
							differences,
						},
					};
				} catch (error) {
					return {
						drift: {
							between: [app, "afora.json"],
							error: `The application could not be read: ${error instanceof Error ? error.message : String(error)}`,
						},
					};
				}
			};
			if (app && source !== "file") {
				const view = projectViewOfDescription(await describedApp());
				return { source: "app", app, ...view, ...(await driftOf(view)) };
			}
			if (!spec) {
				throw new ToolError(
					source === "file"
						? "There is no afora.json in the project."
						: 'There is no afora.json and no application was given. Pass `app` ("src/app.ts#App"), start the server with --app, or create a spec with afora_spec_upsert.',
				);
			}
			return {
				source: "file",
				...(fromFile as NonNullable<typeof fromFile>),
				...(await driftOf()),
			};
		},
	},
	{
		name: "afora_extract",
		description:
			"Extracts the spec of an @afora/core Application of the project by importing it in a Bun subprocess (this runs its code); writes nothing. Review it, then save it with afora_spec_write.",
		inputSchema: json(
			Type.Object(
				{
					app: Type.Optional(
						Type.String({
							description:
								'An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with.',
						}),
					),
					outputDir: Type.Optional(
						Type.String({
							description: "output.dir for the spec; src/domain by default.",
						}),
					),
					imports: Type.Optional(
						Type.Record(Type.String(), Type.String(), {
							description:
								'Where what cannot be described is imported from, by key: a property name -> a module, or a key such as "useCases.<Name>" -> "./file.ts#export" (relative to output.dir). The keys: afora_docs packages/mcp.',
						}),
					),
				},
				{ additionalProperties: false },
			),
		),
		readOnly: true,
		async handle(args, project) {
			const app = applicationOf(project.root, args.app, project.app);
			if (!app) {
				throw new ToolError(
					'Pass `app` ("src/app.ts#App") or start the server with --app.',
				);
			}
			const outputDir =
				typeof args.outputDir === "string" ? args.outputDir : undefined;
			const imports =
				typeof args.imports === "object" &&
				args.imports !== null &&
				!Array.isArray(args.imports)
					? (args.imports as Record<string, string>)
					: undefined;
			const spec = await extractFromApp(project.root, app, outputDir, imports);
			const { issues } = await validateInProject(project, spec);
			return { source: "app", app, spec, ...issuesResult(issues) };
		},
	},
	{
		name: "afora_spec_validate",
		description:
			"Validates a spec without writing: `spec` as an object (a draft), as a string (the path of a spec file), or omitted (afora.json on disk). Returns { valid, issues, warnings }, each { path, code, message, suggestion? }; warnings never make it invalid. Every code: afora_docs reference/spec-issue-codes.",
		inputSchema: {
			type: "object",
			properties: {
				spec: {
					anyOf: [
						{ ...SPEC_OBJECT_INPUT },
						{ type: "string", description: SPEC_PATH_DESCRIPTION },
					],
					description:
						"A draft spec (an object), or the path of a spec file of the project (a string). Omit to validate afora.json on disk.",
				},
			},
			additionalProperties: false,
		},
		readOnly: true,
		async handle(args, project) {
			if (typeof args.spec === "object" && args.spec !== null) {
				const { issues, warnings } = await validateInProject(
					project,
					args.spec,
				);
				return checkedResult(issues, warnings);
			}
			const file = await targetSpec(project, args.spec);
			const spec = await readSpec(project, file);
			if (spec === undefined) {
				throw new ToolError(
					`There is no ${file.path} to validate; pass \`spec\`.`,
				);
			}
			const { issues, warnings } = await validateInProject(project, spec, file);
			return checkedResult(
				[...issues, ...(await dependentIssues(project, file))],
				warnings,
			);
		},
	},
	{
		name: "afora_spec_upsert",
		description:
			"Adds or replaces ONE declaration in afora.json (creating the file if needed), validates the whole spec and writes only if it is valid; otherwise it returns the issues and writes nothing. Declare what a declaration references first. The shape of `declaration` for a `kind`: afora_schema.",
		inputSchema: {
			type: "object",
			properties: {
				kind: {
					type: "string",
					enum: [...KINDS],
					description: "Which collection the declaration belongs to.",
				},
				name: {
					type: "string",
					pattern: "^[A-Z][A-Za-z0-9]*$",
					description: "PascalCase name, unique across all kinds.",
				},
				declaration: {
					description:
						"The declaration, as JSON. Its JSON Schema: afora_schema with this `kind`; the shapes by kind: afora_docs packages/mcp.",
					type: "object",
				},
				spec: { type: "string", description: SPEC_PATH_DESCRIPTION },
				generate: GENERATE_INPUT,
			},
			required: ["kind", "name", "declaration"],
			additionalProperties: false,
		},
		readOnly: false,
		async handle(args, project) {
			checkGenerate(args.generate);
			const kind = kindOf(args.kind);
			const name = nameOf(args.name);
			const declaration = args.declaration;
			if (
				typeof declaration !== "object" ||
				declaration === null ||
				Array.isArray(declaration)
			) {
				throw new ToolError("`declaration` must be a JSON object.");
			}
			const file = await targetSpec(project, args.spec);
			const { spec, source } = await currentSpec(project, file);
			const collection = COLLECTION_OF[kind];
			const existing = (spec as unknown as Json)[collection] as
				| Json
				| undefined;
			const next = {
				...spec,
				[collection]: { ...(existing ?? {}), [name]: declaration },
			} as unknown as Spec;
			const saved = await saveIfValid(project, file, next, {
				action:
					existing && Object.hasOwn(existing, name) ? "replaced" : "added",
				kind,
				name,
				...(source === "app"
					? {
							note: "There was no afora.json: started from the spec extracted from the application.",
						}
					: {}),
			});
			return withGeneration(project, file, saved, args.generate);
		},
	},
	{
		name: "afora_spec_remove",
		description:
			"Removes ONE declaration from afora.json (or, with `spec`, from a spec it extends) and writes only if the spec stays valid, so remove what depends on it first. Otherwise it returns the issues, those of the specs that extend it included.",
		inputSchema: json(
			Type.Object(
				{
					kind: Type.Union(KINDS.map((kind) => Type.Literal(kind))),
					name: Type.String(),
					spec: Type.Optional(
						Type.String({ description: SPEC_PATH_DESCRIPTION }),
					),
				},
				{ additionalProperties: false },
			),
		),
		readOnly: false,
		async handle(args, project) {
			const kind = kindOf(args.kind);
			const name = nameOf(args.name);
			const file = await targetSpec(project, args.spec);
			const { spec } = await currentSpec(project, file);
			const collection = COLLECTION_OF[kind];
			const existing = (spec as unknown as Json)[collection] as
				| Json
				| undefined;
			if (!existing || !Object.hasOwn(existing, name)) {
				throw new ToolError(
					`There is no ${kind} named "${name}" in ${file.path}.`,
				);
			}
			const { [name]: _removed, ...rest } = existing;
			const next = { ...spec } as unknown as Json;
			if (Object.keys(rest).length > 0) next[collection] = rest;
			else delete next[collection];
			return saveIfValid(project, file, next as unknown as Spec, {
				action: "removed",
				kind,
				name,
			});
		},
	},
	{
		name: "afora_spec_write",
		description:
			"Replaces the whole afora.json with `spec`, validated first: an invalid spec is not written. Use it to create the spec in one go, to set its top-level keys (provider, providers, services, log, publishers) or to save one from afora_extract; with `path`, it replaces a spec the root extends.",
		inputSchema: {
			type: "object",
			properties: {
				spec: { ...SPEC_OBJECT_INPUT },
				path: { type: "string", description: SPEC_PATH_DESCRIPTION },
				generate: GENERATE_INPUT,
			},
			required: ["spec"],
			additionalProperties: false,
		},
		readOnly: false,
		async handle(args, project) {
			checkGenerate(args.generate);
			const file = await targetSpec(project, args.path, "path");
			const saved = await saveIfValid(project, file, asSpec(args.spec), {
				action: "replaced",
			});
			return withGeneration(project, file, saved, args.generate);
		},
	},
	{
		name: "afora_generate",
		description:
			"Generates the TypeScript of afora.json under output.dir, then type-checks it with the tsc of the project and returns the diagnostics of the generated files; `dryRun: true` returns the files and writes nothing. Fix the spec, never the generated files.",
		inputSchema: json(
			Type.Object(
				{
					dryRun: Type.Optional(
						Type.Boolean({ description: "Return the files without writing." }),
					),
					typecheck: Type.Optional(
						Type.Boolean({
							description: "Run tsc after writing. Default true.",
						}),
					),
					spec: Type.Optional(
						Type.String({
							description: `${SPEC_PATH_DESCRIPTION} Its files go under its output.dir, from its own directory.`,
						}),
					),
				},
				{ additionalProperties: false },
			),
		),
		readOnly: false,
		handle: (args, project) => generateSpecFile(project, args),
	},
	{
		name: "afora_diagram",
		description:
			"Draws the project as Mermaid (the default) or PlantUML text, read-only: `view` is entities (the default), operations or events. Reads afora.json, else the application. Use it to show what a change did.",
		inputSchema: json(
			Type.Object(
				{
					view: Type.Optional(
						Type.Union(
							DIAGRAM_VIEWS.map((view) => Type.Literal(view)),
							{ description: "What to draw. Default entities." },
						),
					),
					format: Type.Optional(
						Type.Union(
							DIAGRAM_FORMATS.map((format) => Type.Literal(format)),
							{ description: "The text format. Default mermaid." },
						),
					),
					app: Type.Optional(
						Type.String({
							description:
								'An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with.',
						}),
					),
					source: Type.Optional(
						Type.Union([Type.Literal("app"), Type.Literal("file")], {
							description:
								'Where to read the project from: "file" is afora.json, "app" the application. By default afora.json when it exists, else the application.',
						}),
					),
				},
				{ additionalProperties: false },
			),
		),
		readOnly: true,
		async handle(args, project) {
			const view = (args.view ?? "entities") as DiagramView;
			const format = (args.format ?? "mermaid") as DiagramFormat;
			if (!DIAGRAM_VIEWS.includes(view)) {
				throw new ToolError(
					`\`view\` must be one of: ${DIAGRAM_VIEWS.join(", ")}.`,
				);
			}
			if (!DIAGRAM_FORMATS.includes(format)) {
				throw new ToolError(
					`\`format\` must be one of: ${DIAGRAM_FORMATS.join(", ")}.`,
				);
			}
			const { source } = args;
			if (source !== undefined && source !== "app" && source !== "file") {
				throw new ToolError('`source` must be "app" or "file".');
			}
			const app = applicationOf(project.root, args.app, project.app);
			if (source === "app" && !app) {
				throw new ToolError(
					'`source` is "app" and no application is known: pass `app` ("src/app.ts#App") or start the server with --app.',
				);
			}
			const spec = source === "app" ? undefined : await readSpec(project);
			if (spec) {
				const { issues, extended } = await validateInProject(project, spec);
				if (issues.length > 0) {
					return {
						source: "file",
						...issuesResult(issues),
						hint: "afora.json has issues: fix them (afora_spec_validate) and draw again.",
					};
				}
				return {
					source: "file",
					view,
					format,
					diagram: diagramOf(spec, { view, format, extended }),
				};
			}
			if (source === "file") {
				throw new ToolError("There is no afora.json in the project.");
			}
			if (!app) {
				throw new ToolError(
					'There is no afora.json and no application was given. Pass `app` ("src/app.ts#App") or start the server with --app.',
				);
			}
			const extracted = await extractFromApp(project.root, app);
			return {
				source: "app",
				app,
				view,
				format,
				diagram: diagramOf(extracted, { view, format }),
			};
		},
	},
	{
		name: "afora_docs",
		description:
			"The documentation of this afora version, read-only: with no arguments the list of pages, with `name` one page as Markdown, with `search` the pages whose lines match. Read it before answering how something works, rather than from memory.",
		inputSchema: json(
			Type.Object(
				{
					name: Type.Optional(
						Type.String({
							description:
								"The name of a page, as the list gives it (afora_docs with no arguments).",
						}),
					),
					search: Type.Optional(
						Type.String({
							minLength: 2,
							maxLength: 200,
							description:
								"A term to look for, case-insensitive: the pages that contain it, best first, with the matching lines.",
						}),
					),
				},
				{ additionalProperties: false },
			),
		),
		readOnly: true,
		async handle(args) {
			const library = docsLibrary();
			const listed = (page: DocPage) => ({
				name: page.name,
				title: page.title,
				section: page.section,
				type: page.type,
			});
			if (args.name !== undefined && args.search !== undefined) {
				throw new ToolError("Give `name` or `search`, not both.");
			}
			if (args.name !== undefined) {
				// Looked up in the closed list: a name is never a path.
				const page =
					typeof args.name === "string"
						? library.pages.find((candidate) => candidate.name === args.name)
						: undefined;
				if (!page) {
					throw new ToolError(
						`${JSON.stringify(args.name)} is not a page of the documentation. Call afora_docs with no arguments for the list of pages.`,
					);
				}
				return { ...listed(page), text: library.read(page) };
			}
			if (args.search !== undefined) {
				if (
					typeof args.search !== "string" ||
					args.search.trim().length < 2 ||
					args.search.length > 200
				) {
					throw new ToolError(
						"`search` must be a term of 2 to 200 characters.",
					);
				}
				const term = args.search.trim().toLowerCase();
				const found = library.pages
					.map((page) => {
						const lines = library
							.read(page)
							.split("\n")
							.filter((line) => line.toLowerCase().includes(term));
						const inTitle =
							page.title.toLowerCase().includes(term) ||
							page.name.includes(term);
						return { page, lines, score: lines.length + (inTitle ? 100 : 0) };
					})
					.filter((entry) => entry.score > 0)
					.sort((a, b) => b.score - a.score)
					.slice(0, 10);
				return {
					search: args.search,
					pages: found.map(({ page, lines }) => ({
						...listed(page),
						matches: lines.length,
						lines: lines.slice(0, 5).map((line) => around(line, term)),
					})),
					...(found.length === 0
						? {
								note: "No page contains the term. Call afora_docs with no arguments for the list.",
							}
						: {}),
				};
			}
			return {
				pages: library.pages.map(listed),
				note: 'Read one with afora_docs({ name }). "afora-json" is the format of afora.json; "building-with-an-agent" the workflow.',
			};
		},
	},
];

/** The tools of the server; those that write take turns on a project. */
export const tools: readonly ToolDefinition[] = definitions.map((tool) =>
	tool.readOnly
		? tool
		: takingTurns(
				tool,
				(args) => tool.name !== "afora_generate" || args.dryRun !== true,
			),
);
