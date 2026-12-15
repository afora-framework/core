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
import { typecheck } from "./typecheck";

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

/** The `spec` argument of the tools that work on one spec file. */
const SPEC_PATH_DESCRIPTION =
	"The spec to work on: the path, from the project directory, of afora.json (the default) or of a spec it extends, at any depth (e.g. packages/lib/afora.json). A spec it does not extend is refused.";

export const tools: readonly ToolDefinition[] = [
	{
		name: "afora_catalog",
		description:
			'What an afora.json can use, read from @afora/core: the Std properties (type, flags sensitive/unique/optional, and the `with` options each accepts), factories (enum, file, money), the Std record plugins (keys they add, unique/sensitive/change keys, methods), reserved record/entity keys, identity keys and the repository action rules. The `providers` list is what `provider.use` may name; `exceptionLayers` and `coreExceptions` are what an exception\'s `layer` and a use case\'s `errors` may use; `stages` (select, openapi and the ones given to the server with --stages) are what an output\'s `pipe` may name with `transform` or `sink`; `policies` (publishEvents and the ones given with --policies) are what a command\'s `events` may name with `policy`; `services` (the ones given with --services, none built in) are what a top-level `services.<name>` may name with `{ "use": name, "options": {...} }`, each with what it does and the JSON Schema of its options. Besides the flags, the providers, stages, policies and services the packages of the project declare (the "afora" field of their package.json, read again on each call, so a package installed meanwhile is listed) are included, each with `package`, the package it comes from; `catalogIssues` lists the problems of those fields (two packages giving one name) and `replaced` the discovered entries a flag replaced. Call this first; do not guess property names.',
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		readOnly: true,
		handle: async (_args, project) => {
			// Read again on each call: a package installed since the last one is listed.
			const { options, issues, replaced } = await catalogsOf(project);
			return {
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
				...(issues.length > 0 ? { catalogIssues: issues } : {}),
				...(replaced.length > 0
					? { replaced: replaced.map(replacedLine) }
					: {}),
			};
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
			"Reads the project's afora.json, or with `spec` a spec it extends, with its validation issues. If there is no afora.json and the server was started with --app, returns the spec extracted from that application's code (not written). Use it before editing.",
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
			"The project as a map, without writing anything: its entities (with `id`: the strategy of their ids and the type on the wire, string or integer) and repositories, every operation (command, use case, how it is implemented: steps, code or a standard use case, its declared route and access, and `ids`: the paths of its input and response that hold an id, such as `id`, `authorId`, `item.id` or `items[].id`, each with its wire type), and each output with the route every operation is served at (method, path, status, and whether the sink, the use case or the default decided it) and who may call it (public, open, authenticated, scopes, owner). `notes` point at what deserves a look: operations left open beside protected ones, operations that will answer 401 for lack of an authenticator, commands no output serves. `advice` lists, as `{ code, path, message }`, what the core has that the project does not use (`scans_allowed`, `update_not_versioned`, `use_case_wraps_client`), never an error. Read from the running application when the server was started with --app or `app` is given (this imports the module in a Bun subprocess, and works on code written by hand, with no afora.json); from afora.json otherwise (a stage that afora.json names by an import is read from the application, when there is one and `compare` is not false, matched by output name and position in the pipe). `source` chooses: `file` reads afora.json even when there is an application, `app` the application. When the project has both, the result has `drift`: where the application and afora.json say different things (declarations in only one of them, an operation implemented, routed or protected differently, another path in an output, an entity whose ids are made another way), so a spec that fell behind the code, or code that was not regenerated, is seen at once; `compare: false` skips it (and does not import the application when reading the file). Call it before adding a use case or a route, to see what exists and which paths are taken.",
		inputSchema: json(
			Type.Object(
				{
					app: Type.Optional(
						Type.String({
							description:
								'An application to read, as a path inside the project and an export name: "src/app.ts#App" (a .ts, .tsx, .mts, .js or .mjs module, not in node_modules or .git; when the server was started with --app, only that module). Defaults to the --app the server was started with, else afora.json.',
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
			"Extracts the spec from an existing @afora/core Application in the project, by importing the module in a Bun subprocess (this runs the module's code). Does not write anything: review it, then save with afora_spec_write. Properties that cannot be expressed in JSON become opaque imports.",
		inputSchema: json(
			Type.Object(
				{
					app: Type.Optional(
						Type.String({
							description:
								'Path inside the project and export name, e.g. "src/app.ts#App" (a .ts, .tsx, .mts, .js or .mjs module, not in node_modules or .git; when the server was started with --app, only that module). Defaults to the --app the server was started with.',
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
								'Where what cannot be described is imported from: a property name -> module, and "./file.ts#export" (relative to output.dir) for a provider not created with providerOf ("provider", "repositories.<Name>.provider" or "providers.<key>" for one of the top-level providers), a use case with a hand-written execute ("useCases.<Name>") and a run function of a steps use case ("useCases.<Name>.run.<name>"), a command handler ("commands.<Name>.events", "commands.<Name>.onEventError"), a publisher ("publishers.<key>"), the factory of a service ("services.<name>") and a stage written by hand ("outputs.<Name>.pipe.<index>"). Without it extraction fails with an error naming the key.',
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
			"Validates a spec without writing anything and returns the issues ({ path, code, message }), and beside them `warnings` of the same shape: advice that leaves `valid` true (read_then_write_without_transaction: a use case of steps that checks what a find read and then writes, in a command without transaction: true). Pass `spec` as an object to check a draft, as a string (the path of afora.json or of a spec it extends, at any depth) to check that file on disk, or omit it to check the afora.json on disk. A spec the root extends is checked in its own chain, and so is every spec that extends it: their issues carry `spec`, the file they are in. Rules covered (use cases: references, dependency kinds, errors registered or core, every step rule with the codes unknown_step, invalid_reference, unbound_reference, unknown_key, unknown_dependency, unknown_action, write_in_find, undeclared_error, missing_return, misplaced_return, invalid_step_name, invalid_class, invalid_change_key, invalid_value, invalid_import; commands: unknown_use_case, invalid_use_cases, invalid_operation, invalid_events, event_error_requires_after_commit, unknown_event_policy, invalid_event_policy_options, unknown_publisher; publishers: invalid_publishers, invalid_import; services: invalid_services, invalid_name, duplicate_name, invalid_import, invalid_service, unknown_service, invalid_service_options, invalid_service_catalog; outputs: unknown_command, invalid_commands, invalid_pipe, invalid_stage, unknown_stage, stage_kind_mismatch, sink_not_last, invalid_stage_options, invalid_statuses, invalid_status, unknown_exception): unknown references, name collisions, cycles, reserved and identity keys, unique/sensitive/change naming missing keys, repository action rules (findBy only for unique keys, findManyBy only for non-unique; findMany, exists, findPage need no key), providers (unknown_provider, invalid_provider, invalid_import), relations covering the entities held, invalid `with` options.",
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
			"Adds or replaces ONE declaration in afora.json (creating the file if needed), validates the whole spec and writes only if it is valid. Cheaper than resending the spec. `kind` is property | blueprint | record | entity | environment | repository | exception | useCase | command | output; `declaration` is its JSON (see the schema). Declare what it references first (e.g. a blueprint before the entity that uses it, the entity before its repository). If invalid, nothing is written and the issues are returned. The `warnings` of the spec come back either way and never stop the write.",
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
						'The declaration. property: { base, with? } | { enum } | { file } | { money } | { opaque, import }. blueprint/environment: { fields }. record/entity: { fields, unique?, sensitive?, change?, plugins?, implementation?: { import } }; an entity also takes events?: { onCreate?, onUpdate?, onDelete?, emits? }, each "name" | { name, handler?: { import } } or a list of them. repository: { entity, actions, provider?, deletion?: hard | soft, relations?, environments? }. exception: { layer, message? }. useCase: { description?, tags?, deprecated?, input, response, context?, dependencies?, errors?, implementation: { steps: [...] } | { import: "../handlers/x.ts#Name" } } (see the guide for steps). command: { description?, tags?, context?, useCases: { op: "UseCaseName" }, transaction?, events?: "after-commit" | "manual" | { policy, options? } | { import }, onEventError?: { import } }. output: { commands: [names], statuses?: { ExceptionName: 400-599 }, pipe: [{ transform, options? } | { sink, options? } | { import }] }. provider: "inMemory" | { use, options? } | { import: "./file.ts#name" } | "<key>" of the top-level `providers` (the application provider and the named `providers` are top-level keys of the spec: afora_spec_write). A use case dependency can also be "Logger" or a key of the top-level `services` ({ name: { import } }, the factory of each service, run once per call); the top-level `log` is { level?, providers: ["json" | "console" | { import }] }; the top-level `publishers` is { key: { import } }, where event policies such as publishEvents publish. Its JSON Schema: afora_schema with this `kind`.',
					type: "object",
				},
				spec: { type: "string", description: SPEC_PATH_DESCRIPTION },
			},
			required: ["kind", "name", "declaration"],
			additionalProperties: false,
		},
		readOnly: false,
		async handle(args, project) {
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
			return saveIfValid(project, file, next, {
				action: existing && name in existing ? "replaced" : "added",
				kind,
				name,
				...(source === "app"
					? {
							note: "There was no afora.json: started from the spec extracted from the application.",
						}
					: {}),
			});
		},
	},
	{
		name: "afora_spec_remove",
		description:
			"Removes ONE declaration from afora.json (or, with `spec`, from a spec it extends), validates the whole spec and writes only if it stays valid (so remove what depends on it first: a repository before its entity, an entity before the blueprint it uses is not needed, but anything referencing it must go or change). A spec it extends is written when it stays valid on its own; what the removal breaks in the specs that extend it comes back in `issues`, each with its file in `spec`.",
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
			if (!existing || !(name in existing)) {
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
			"Replaces the whole afora.json with `spec` (validated first; invalid specs are not written). Use it to create the spec in one go or to save one from afora_extract. With `path`, replaces that spec the root extends instead; it is written when valid on its own, and what it breaks in the specs that extend it comes back in `issues`, each with its file in `spec`.",
		inputSchema: {
			type: "object",
			properties: {
				spec: { ...SPEC_OBJECT_INPUT },
				path: { type: "string", description: SPEC_PATH_DESCRIPTION },
			},
			required: ["spec"],
			additionalProperties: false,
		},
		readOnly: false,
		async handle(args, project) {
			const file = await targetSpec(project, args.path, "path");
			return saveIfValid(project, file, asSpec(args.spec), {
				action: "replaced",
			});
		},
	},
	{
		name: "afora_generate",
		description:
			"Generates the TypeScript from afora.json. With dryRun: true returns the files (path and contents) and writes nothing. Otherwise writes them under output.dir (overwriting or removing only files that carry the 'Generated by @afora/codegen' banner; anything else makes it refuse and write nothing), then runs `tsc --noEmit -p <project>` of the TypeScript installed in the project (node_modules/typescript) if the project has a tsconfig.json and returns only the diagnostics of the generated files. Fix the spec, not the generated files. The `warnings` of the spec come back beside the result and never stop the generation. The services of `remotes` are generated from the pin beside the spec (afora.remotes.lock.json), which only `afora generate` in a terminal writes: this tool never reads the network.",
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
		async handle(args, project) {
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
			const result = await writeGenerated(project.root, files);
			if (result.refused.length > 0) {
				return {
					generated: false,
					refused: result.refused,
					hint: "Nothing was written. These files exist and are not generated ones (no banner), or are outside the project. Change output.dir or move them.",
				};
			}
			const check =
				args.typecheck === false
					? { ran: false as const, reason: "Skipped (typecheck: false)." }
					: await typecheck(
							project.root,
							files.map((file) => file.path),
						);
			return {
				generated: true,
				warnings,
				written: result.written,
				unchanged: result.unchanged,
				removed: result.removed,
				typecheck: check,
				...(skipped.length > 0 ? { skipped } : {}),
			};
		},
	},
	{
		name: "afora_diagram",
		description:
			'A diagram of the project as text, without writing anything: Mermaid (`format: "mermaid"`, the default) or PlantUML. `view` is `entities` (the default: entities and records with their keys, unique keys marked, sensitive keys named and marked, never a value; the relations between them and the parents of each), `operations` (outputs, the commands they serve, each use case with its declared route and access, the repositories, use cases, environments and services it uses and the errors it throws) or `events` (entity events, the commands whose `events` policy runs them and the publishers they reach; empty when there are none). Read from afora.json, or from the application when the server was started with --app or `app` is given and there is no afora.json (`source` chooses). Use it to show what a change did.',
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
								'An application to read, as a path inside the project and an export name: "src/app.ts#App" (when the server was started with --app, only that module). Defaults to the --app the server was started with.',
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
			'The documentation of the afora version this server runs, packaged with it: read it before answering how something works (access, routes, events, providers...) instead of from memory, which may be of another version. With no arguments, lists the pages (name, title, section, type). With `name` (from that list, e.g. "auth", "afora-json", "recipes/soft-delete", "packages/hono"), returns the page as Markdown. With `search`, returns the pages that contain the term, each with the lines that match. Only the packaged pages can be read.',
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
