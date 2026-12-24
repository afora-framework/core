import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { dirname } from "node:path/posix";
import {
	generate,
	InvalidSpecError,
	remoteSkippedIssues,
	type Spec,
	writeGenerated,
} from "@afora/codegen";
import { Type } from "typebox";
import { ToolError } from "../extract";
import type { WriteOutcome } from "../receipt";
import {
	codegenOptionsOf,
	type Project,
	readSpec,
	remoteDocumentsOf,
	targetSpec,
	validateInProject,
} from "../spec-file";
import { checkCancelled } from "../turns";
import { type TypecheckResult, typecheck } from "../typecheck";
import {
	checkedResult,
	issuesResult,
	type Json,
	json,
	notesResult,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

/** What a generation answers, and what it generated from when it did. */
interface Generation {
	readonly result: Json;
	readonly generated?: WriteOutcome["generated"];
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
export async function generateSpecFile(
	project: Project,
	args: Json,
): Promise<Generation> {
	const file = await targetSpec(project, args.spec);
	const spec = await readSpec(project, file);
	if (!spec) {
		throw new ToolError(
			`There is no ${file.path} to generate from. Create it with afora_spec_write or afora_spec_upsert.`,
		);
	}
	const checked = await validateInProject(project, spec, file);
	const { complete, extended, issues, warnings, notes } = checked;
	if (issues.length > 0)
		return { result: { generated: false, ...checkedResult(issues, checked) } };
	// The output.dir of a spec is relative to its own directory.
	const home = dirname(file.path);
	// The remotes from their pin only: no MCP tool reads the network.
	const pinned = await remoteDocumentsOf(project, file, spec);
	if (pinned.issues.length > 0) {
		return {
			result: {
				generated: false,
				...issuesResult(pinned.issues),
				hint: "The remotes are read and pinned by `afora generate` in a terminal (the only command that reads the network); this tool generates from the pin.",
			},
		};
	}
	// What a client cannot call is left out of the services: said, as afora client says it.
	const skipped = remoteSkippedIssues(
		(spec as { remotes?: NonNullable<Spec["remotes"]> }).remotes ?? {},
		pinned.documents,
	);
	let files: ReturnType<typeof generate>;
	try {
		files = generate(complete, extended, {
			...(await codegenOptionsOf(project)),
			remotes: pinned.documents,
		}).map((generated) =>
			home === "."
				? generated
				: { ...generated, path: `${home}/${generated.path}` },
		);
	} catch (error) {
		if (error instanceof InvalidSpecError) {
			return {
				result: { generated: false, ...issuesResult([...error.issues]) },
			};
		}
		throw error;
	}
	if (args.dryRun === true) {
		const preview = await writeGenerated(project.root, files, {
			dryRun: true,
		});
		return {
			result: {
				generated: true,
				dryRun: true,
				warnings,
				...notesResult(notes),
				files,
				wouldRemove: preview.removed,
				refused: preview.refused,
				...(skipped.length > 0 ? { skipped } : {}),
			},
		};
	}
	checkCancelled(project);
	const result = await writeGenerated(project.root, files);
	if (result.refused.length > 0) {
		return {
			result: {
				generated: false,
				refused: result.refused,
				hint: "Nothing was written. These files exist and are not generated ones (no banner), or are outside the project. Change output.dir or move them.",
			},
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
		result: {
			generated: true,
			warnings,
			...notesResult(notes),
			written: result.written,
			unchanged: result.unchanged,
			removed: result.removed,
			typecheck: check,
			...(skipped.length > 0 ? { skipped } : {}),
		},
		generated: { spec: complete, extended, warnings, notes, typecheck: check },
	};
}

export const aforaGenerateTool: ToolDefinition = {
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
	handle: async (args, project) =>
		(await generateSpecFile(project, args)).result,
};
