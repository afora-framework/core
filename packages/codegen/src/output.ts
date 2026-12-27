import { checkApiKeyAuth, checkAuthShape, repositoriesOfAuth } from "./api-key";
import { catalog } from "./catalog";
import { isDerivedCommand, pipeIsCode, selectedBy } from "./derive";
import { isProbeKind } from "./probes";
import { checkImport, isImportObject } from "./provider";
import { scopeOfRepository } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { SpecIssue, StageCatalogEntry } from "./spec/types";
import { checkTeamAuth } from "./team";
import { checkVerifiedAuth } from "./verify-email";

type Path = readonly (string | number)[];

const OUTPUT_KEYS = ["commands", "statuses", "access", "pipe"];

/** A stage of the catalog: built in, or supplied to codegen. */
export interface StageEntry {
	readonly name: string;
	readonly kind?: "transform" | "sink";
	/** Where an external one comes from; absent for the built-in ones. */
	readonly external?: StageCatalogEntry;
}

/** Every stage a pipe may name, by name: `StdStages` and the supplied ones. */
export function stageEntries(
	supplied: readonly StageCatalogEntry[],
): ReadonlyMap<string, StageEntry> {
	const entries = new Map<string, StageEntry>();
	for (const stage of catalog().stages) {
		entries.set(stage.name, { name: stage.name, kind: stage.kind });
	}
	for (const entry of supplied) {
		entries.set(entry.name, {
			name: entry.name,
			...(entry.kind ? { kind: entry.kind } : {}),
			external: entry,
		});
	}
	return entries;
}

/** The kind of a pipe entry as written. */
export function pipeKindOf(
	entry: unknown,
): "transform" | "sink" | "import" | undefined {
	if (!isObject(entry)) return undefined;
	if (Object.hasOwn(entry, "transform")) return "transform";
	if (Object.hasOwn(entry, "sink")) return "sink";
	if (Object.hasOwn(entry, "import")) return "import";
	return undefined;
}

function isJson(value: unknown): boolean {
	if (value === null) return true;
	if (typeof value === "string" || typeof value === "boolean") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (Array.isArray(value)) return value.every(isJson);
	if (isObject(value)) return Object.values(value).every(isJson);
	return false;
}

/** Problems of the stage catalog given to codegen itself. */
export function checkStageCatalog(
	supplied: readonly StageCatalogEntry[],
	issues: SpecIssue[],
): void {
	const seen = new Set<string>(catalog().stages.map((stage) => stage.name));
	for (const [index, entry] of supplied.entries()) {
		const bad = (message: string) =>
			issues.push(
				issue([], "invalid_stage_catalog", `stages[${index}]: ${message}`),
			);
		if (!isObject(entry)) {
			bad("an entry is { name, module, export }.");
			continue;
		}
		if (typeof entry.name !== "string" || entry.name === "") {
			bad('"name" must be a non-empty string.');
		} else if (seen.has(entry.name)) {
			bad(
				`"${entry.name}" is ${catalog().stages.some((stage) => stage.name === entry.name) ? "built in" : "listed twice"}.`,
			);
		} else seen.add(entry.name);
		if (typeof entry.module !== "string" || entry.module === "") {
			bad(
				'"module" must be a package or a path relative to the output directory.',
			);
		}
		if (typeof entry.export !== "string" || !isIdentifier(entry.export)) {
			bad('"export" must be the name of the factory.');
		}
		if (
			entry.kind !== undefined &&
			entry.kind !== "transform" &&
			entry.kind !== "sink"
		) {
			bad('"kind" must be "transform" or "sink".');
		}
	}
}

/**
 * `access: { "required": true }`: every operation the output serves has a use
 * case that declares an `access`. The operations a `select` of the pipe
 * removes do not count. With a stage that is code (another transform, an
 * `import`) the generated `outputOf` decides, and derive says so in a note.
 */
function checkAccessRequired(
	spec: Decl["spec"],
	path: Path,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { access } = spec;
	if (access === undefined) return;
	if (
		!isObject(access) ||
		Object.keys(access).some((key) => key !== "required") ||
		(access.required !== undefined && typeof access.required !== "boolean")
	) {
		issues.push(
			issue(
				[...path, "access"],
				"invalid_output_access",
				'"access" is { "required": true }: every operation the output serves must declare an "access".',
			),
		);
		return;
	}
	if (access.required !== true || !Array.isArray(spec.commands)) return;
	if (pipeIsCode(spec.pipe)) return;
	const served: {
		id: string;
		tags: readonly string[];
		at: Path;
		useCase: Decl;
	}[] = [];
	for (const [index, name] of spec.commands.entries()) {
		const command =
			typeof name === "string" ? scope.decls.get(name) : undefined;
		if (command?.kind !== "command" || !isObject(command.spec.useCases)) {
			continue;
		}
		const commandTags = Array.isArray(command.spec.tags)
			? (command.spec.tags as string[])
			: [];
		for (const [operation, held] of Object.entries(command.spec.useCases)) {
			const useCase =
				typeof held === "string" ? scope.decls.get(held) : undefined;
			if (useCase?.kind !== "useCase") continue;
			const useCaseTags = Array.isArray(useCase.spec.tags)
				? (useCase.spec.tags as string[])
				: [];
			served.push({
				id: `${name}.${operation}`,
				tags: [...commandTags, ...useCaseTags],
				// A derived command has no entry of its own: say it at the use case.
				at:
					isDerivedCommand(command.spec) && command.via === undefined
						? ["useCases", useCase.name]
						: [...path, "commands", index],
				useCase,
			});
		}
	}
	const kept = new Set(
		(selectedBy(spec.pipe, served) ?? served).map((o) => o.id),
	);
	for (const { id, at, useCase } of served) {
		// A probe is public unless it says otherwise.
		if (isProbeKind(useCase.spec.generic)) continue;
		if (!kept.has(id) || useCase.spec.access !== undefined) continue;
		issues.push(
			issue(
				at,
				"access_required",
				`The output requires an access and "${useCase.name}", served as "${id}", declares none. Say who may call it in its "access", { "public": true } for anyone.`,
			),
		);
	}
}

/** Checks one `outputs` declaration. */
export function checkOutput(
	decl: Decl,
	scope: Scope,
	stages: ReadonlyMap<string, StageEntry>,
	issues: SpecIssue[],
): void {
	const path: Path = ["outputs", decl.name];
	const { spec } = decl;
	for (const key of Object.keys(spec)) {
		if (!OUTPUT_KEYS.includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid here. Valid keys: ${OUTPUT_KEYS.join(", ")}.`,
					{ name: key, among: OUTPUT_KEYS },
				),
			);
		}
	}

	const { commands } = spec;
	if (!Array.isArray(commands) || commands.length === 0) {
		const declared = [...scope.decls.values()]
			.filter(({ kind }) => kind === "command")
			.map(({ name }) => `"${name}"`);
		const list =
			declared.length > 0
				? `List the commands it serves, of those declared: ${declared.join(", ")}.`
				: "Declare a command in commands first, then list it.";
		issues.push(
			issue(
				[...path, "commands"],
				"invalid_commands",
				commands === undefined
					? `No command can be derived for this output: each use case of the spec is in a command, is only called by others, is a contract, or would be in a command with a name that is taken. ${list}`
					: `"commands" must be a non-empty list of command names. ${list}`,
			),
		);
	} else {
		for (const [index, name] of commands.entries()) {
			const here = [...path, "commands", index];
			const target =
				typeof name === "string" ? scope.decls.get(name) : undefined;
			if (target?.kind !== "command") {
				issues.push(
					issue(
						here,
						target ? "wrong_kind" : "unknown_command",
						target
							? `"${name}" is a ${target.kind}; an output takes commands.`
							: `${typeof name === "string" ? `"${name}"` : "The entry"} is not a declared command. Declare it in commands first.`,
					),
				);
			} else if (commands.indexOf(name) !== index) {
				issues.push(
					issue(here, "duplicate_command", `"${name}" is listed twice.`),
				);
			}
		}
	}

	const { statuses } = spec;
	if (statuses !== undefined) {
		if (!isObject(statuses)) {
			issues.push(
				issue(
					[...path, "statuses"],
					"invalid_statuses",
					'"statuses" is a map of exception name -> status, e.g. { "UserAlreadyExists": 409 }.',
				),
			);
		} else {
			for (const [name, status] of Object.entries(statuses)) {
				const here = [...path, "statuses", name];
				if (
					typeof status !== "number" ||
					!Number.isInteger(status) ||
					status < 400 ||
					status > 599
				) {
					issues.push(
						issue(
							here,
							"invalid_status",
							`The status of "${name}" must be an integer from 400 to 599.`,
						),
					);
				}
				if (
					scope.decls.get(name)?.kind !== "exception" &&
					!catalog().coreExceptions.includes(name)
				) {
					issues.push(
						issue(
							here,
							"unknown_exception",
							`"${name}" is not a declared exception nor one exported by @afora/core (afora_catalog coreExceptions).`,
						),
					);
				}
			}
		}
	}

	checkAccessRequired(spec, path, scope, issues);

	const { pipe } = spec;
	if (!Array.isArray(pipe)) {
		issues.push(
			issue(
				[...path, "pipe"],
				"invalid_pipe",
				'"pipe" is required: a list of { "transform" }, { "sink" } or { "import" } stages (it may be empty).',
			),
		);
		return;
	}
	for (const [index, entry] of pipe.entries()) {
		const here = [...path, "pipe", index];
		const kind = pipeKindOf(entry);
		if (kind === undefined || !isObject(entry)) {
			issues.push(
				issue(
					here,
					"invalid_stage",
					'A stage is { "transform": name, "options"? }, { "sink": name, "options"? } or { "import": "./stages.ts#name" }.',
				),
			);
			continue;
		}
		if (kind === "import") {
			if (isImportObject(entry)) checkImport(entry, here, issues);
			continue;
		}
		for (const key of Object.keys(entry)) {
			if (key !== kind && key !== "options") {
				issues.push(
					issue(
						[...here, key],
						"unknown_key",
						`"${key}" is not valid here. Valid keys: ${kind}, options.`,
						{ name: key, among: [kind, "options"] },
					),
				);
			}
		}
		const name = entry[kind];
		const known = typeof name === "string" ? stages.get(name) : undefined;
		if (!known) {
			issues.push(
				issue(
					[...here, kind],
					"unknown_stage",
					`${typeof name === "string" ? `"${name}"` : `"${kind}"`} is not a stage of the catalog. Available: ${[...stages.keys()].join(", ")}. External stages are supplied to codegen as the \`stages\` option.`,
					{ name, among: stages.keys() },
				),
			);
		} else if (known.kind !== undefined && known.kind !== kind) {
			issues.push(
				issue(
					[...here, kind],
					"stage_kind_mismatch",
					`"${known.name}" is a ${known.kind}: write { "${known.kind}": "${known.name}" }.`,
				),
			);
		}
		if (kind === "sink" && index !== pipe.length - 1) {
			issues.push(
				issue(
					here,
					"sink_not_last",
					"A sink builds the result, so it must be the last stage of the pipe.",
				),
			);
		}
		if (entry.options !== undefined) {
			if (!isObject(entry.options) || !isJson(entry.options)) {
				issues.push(
					issue(
						[...here, "options"],
						"invalid_stage_options",
						'"options" must be a JSON object (no functions or imports).',
					),
				);
			} else {
				const at = [...here, "options"];
				checkTokenCheck(entry.options, at, scope, issues);
				checkAuthShape(entry.sink, entry.options, at, issues);
				checkApiKeyAuth(entry.options, at, scope, issues);
				checkTeamAuth(entry.options, spec, at, scope, issues);
				checkVerifiedAuth(entry.options, at, scope, issues);
			}
		}
	}
}

/**
 * `auth.check` of a sink reads the entity of the token before the use case
 * runs, outside a call: there is no tenant, so a scoped repository refuses
 * the read and every request with a token would be a 401.
 */
function checkTokenCheck(
	options: Record<string, unknown>,
	path: readonly (string | number)[],
	scope: Scope,
	issues: SpecIssue[],
): void {
	const check = isObject(options.auth) ? options.auth.check : undefined;
	if (!isObject(check) || typeof check.repository !== "string") return;
	const tenant = scopeOfRepository(scope.decls.get(check.repository));
	if (tenant === undefined) return;
	issues.push(
		issue(
			[...path, "auth", "check", "repository"],
			"invalid_stage_options",
			`"${check.repository}" has the scope key "${tenant.key}", and "auth.check" reads before the call has a tenant, so every token would be refused with 401: name a repository of the entity without a "scope".`,
		),
	);
}

/** What each option of `auth` reads. */
const READ_BY = {
	check: "the entity of each token",
	apiKey: "each key",
	team: "each member",
	verified: "the account of the caller",
} as const;

/**
 * `auth_check_without_find_by_id`: an `auth.check`, an `auth.apiKey`, an
 * `auth.team` or an `auth.verified` that names a repository whose `actions` lack the one it is read
 * with (`findById`, or `findMany` for a team), or one the spec does not declare. The
 * output then fails when it is built. It is a warning, since the hooks of
 * the sink may give the repository.
 */
export function unreadableTokenChecks(scope: Scope): SpecIssue[] {
	const warnings: SpecIssue[] = [];
	for (const output of scope.decls.values()) {
		if (output.kind !== "output" || output.via !== undefined) continue;
		const { pipe } = output.spec;
		for (const [index, stage] of (Array.isArray(pipe) ? pipe : []).entries()) {
			const options = isObject(stage) ? stage.options : undefined;
			const auth = isObject(options) ? options.auth : undefined;
			for (const { option, repository: name, action } of repositoriesOfAuth(
				auth,
			)) {
				const found = scope.decls.get(name);
				const declared = found?.kind === "repository";
				const actions = declared ? found.spec.actions : [];
				// "actions" left out here are derived with it for this check.
				// Those of an extended spec are derived from what that spec uses,
				// which does not see this check: they may lack it.
				if (!Array.isArray(actions) || actions.includes(action)) continue;
				warnings.push({
					path: [
						"outputs",
						output.name,
						"pipe",
						index,
						"options",
						"auth",
						option,
						"repository",
					],
					code: "auth_check_without_find_by_id",
					message: `"auth.${option}" reads ${READ_BY[option]} with "${action}" of "${name}", ${
						declared
							? found.via === undefined
								? `whose "actions" (repositories.${name}.actions) do not list it: add "${action}" there`
								: `a repository of the extended spec "${found.origin}" (${found.via}), whose "actions", written or derived from what that spec uses, lack it: write repositories.${name}.actions there, with "${action}"`
							: `which is not a repository of this spec: name a declared one that has the action "${action}"`
					}, or the output fails when it is built, unless the hooks of the sink give the repository.`,
				});
			}
		}
	}
	return warnings;
}
