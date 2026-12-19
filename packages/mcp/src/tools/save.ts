import type { Spec } from "@afora/codegen";
import { ToolError } from "../extract";
import { receiptOf } from "../receipt";
import {
	dependentIssues,
	dependentsOf,
	type Project,
	type SpecFile,
	validateInProject,
	writeSpec,
} from "../spec-file";
import { generateSpecFile } from "./generate";
import { checkedResult, type Json } from "./shared";

/** Saves `spec` if it validates; otherwise reports why and writes nothing. */
export async function saveIfValid(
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
 * Refuses a `generate` that is not a boolean. The tools that write call it
 * before they write, so a bad `generate` leaves the spec on disk as it was.
 */
export function checkGenerate(generate: unknown): void {
	if (generate !== undefined && typeof generate !== "boolean") {
		throw new ToolError("`generate` must be a boolean.");
	}
}

/**
 * The result of a write, with `generation` beside it when `generate: true`:
 * the files generated from the spec just written, as afora_generate gives
 * them, so one call writes and generates. `receipt` says what the spec
 * declares and the next step.
 */
export async function withGeneration(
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
			receipt: receiptOf({ written: false, valid: false }),
		};
	}
	const { result, generated } = await generateSpecFile(project, {
		spec: file.path,
	}).catch((error: unknown) => ({
		// The spec was written: say why the generation failed, keep the write.
		result: {
			generated: false,
			error: error instanceof Error ? error.message : String(error),
		},
		generated: undefined,
	}));
	const dependents = await dependentsOf(project, file).catch(() => []);
	return {
		...saved,
		generation: result,
		receipt: receiptOf({
			written: true,
			valid: saved.valid === true,
			dependents: dependents.map((dependent) => dependent.path),
			...(generated ? { generated } : {}),
		}),
	};
}

/** The `generate` argument of the tools that write a spec. */
export const GENERATE_INPUT = {
	type: "boolean",
	description:
		"Also generate the code when the spec is written, as afora_generate does; its result comes back as `generation`. Default false.",
} as const;
