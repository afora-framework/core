import { repairSpec, type Spec, type SpecIssue } from "@afora/codegen";
import { ToolError } from "../extract";
import { formulasTold } from "../formula-told";
import { guaranteesOf, guaranteesTold } from "../guarantees";
import { receiptOf } from "../receipt";
import {
	catalogsOf,
	dependentIssues,
	dependentsOf,
	type Project,
	type SpecFile,
	validateInProject,
	writeSpec,
} from "../spec-file";
import { generateSpecFile } from "./generate";
import {
	COLLECTION_OF,
	checkedResult,
	currentSpec,
	type Json,
	type Kind,
} from "./shared";

/** The declarations the fixes of `issues` rename: where each was and its new name. */
function renamesOf(issues: readonly SpecIssue[]) {
	return issues.flatMap(({ fix }) =>
		(fix?.ops ?? []).flatMap((op) => {
			if (op.op !== "move") return [];
			const [collection = "", from = ""] = op.from.slice(1).split("/");
			return [{ collection, from, to: op.path.split("/").at(-1) ?? "" }];
		}),
	);
}

/**
 * The issues with the fixes a write may apply on its own. A declaration the
 * project already has is never renamed: code written by hand may import it,
 * so a fix that would rename one is to review.
 */
async function withReviewedFixes(
	project: Project,
	file: SpecFile,
	issues: readonly SpecIssue[],
): Promise<SpecIssue[]> {
	if (!issues.some((issue) => issue.fix?.safety === "safe")) return [...issues];
	const previous = await currentSpec(project, file).then(
		({ spec }) => spec as unknown as Json,
		() => undefined,
	);
	const declared = ({
		collection,
		from,
	}: {
		collection: string;
		from: string;
	}) =>
		previous === undefined ||
		Object.hasOwn((previous?.[collection] ?? {}) as Json, from);
	return issues.map((issue) =>
		issue.fix?.safety === "safe" && renamesOf([issue]).some(declared)
			? { ...issue, fix: { ...issue.fix, safety: "review" } }
			: issue,
	);
}

/**
 * The issues of a spec still invalid once repaired, told on the spec as it
 * was given: `fixed`, those the repair does fix, then those it leaves, with
 * the names and paths the caller wrote. What only followed from a name that
 * was repaired is left out; what it hid is there.
 */
function issuesAsGiven(
	given: readonly SpecIssue[],
	repaired: readonly SpecIssue[],
	left: readonly SpecIssue[],
): { readonly fixed: SpecIssue[]; readonly left: SpecIssue[] } {
	const renames = renamesOf(repaired);
	const text = (value: string) =>
		renames.reduce(
			(result, { from, to }) =>
				result.replace(new RegExp(`\\b${to}\\b`, "g"), from),
			value,
		);
	const keyOf = (issue: SpecIssue) => JSON.stringify([issue.code, issue.path]);
	const known = new Map(given.map((issue) => [keyOf(issue), issue]));
	const back = left.map((issue) => {
		const { fix: _fix, ...rest } = issue;
		const told = {
			...rest,
			path: issue.path.map((segment, index) =>
				index === 1
					? (renames.find(
							({ collection, to }) =>
								collection === issue.path[0] && to === segment,
						)?.from ?? segment)
					: segment,
			),
			message: text(issue.message),
			...(issue.suggestion === undefined
				? {}
				: { suggestion: text(issue.suggestion) }),
		};
		const same = known.get(keyOf(told));
		// A safe fix was tried already: the issue that stayed is told without it.
		return same && same.fix?.safety !== "safe" ? same : told;
	});
	const stayed = new Set(back.map(keyOf));
	return {
		fixed: repaired.filter((issue) => !stayed.has(keyOf(issue))),
		left: back,
	};
}

/** The `name` of the declaration a tool wrote, when the repair renamed that one. */
function writtenName(extra: Json, repaired: readonly SpecIssue[]): Json {
	const own = renamesOf(repaired).find(
		({ collection, from }) =>
			from === extra.name && collection === COLLECTION_OF[extra.kind as Kind],
	);
	return own ? { name: own.to } : {};
}

/** What a write is of: the spec as it was, and, for one that may be refused for it, the guarantees it may lose. */
interface SaveOptions {
	/** The spec the change was made on; none for a new one, or one that cannot be read. */
	readonly before?: Spec;
	/** The lines of `guarantees.lost` the caller means to lose; without it, a loss is only reported. */
	readonly accept?: readonly string[];
	/** Only answers what the write would be. */
	readonly dry?: boolean;
}

/**
 * Saves `spec` if it validates, once its safe fixes are applied (answered
 * under `repaired`); otherwise reports why and writes nothing. What the spec
 * no longer guarantees comes in `guarantees.lost`.
 */
export async function saveIfValid(
	project: Project,
	file: SpecFile,
	spec: Spec,
	extra: Json = {},
	{ before, accept, dry = false }: SaveOptions = {},
) {
	let checked = await validateInProject(project, spec, file);
	const given = checked;
	const old =
		before === undefined
			? undefined
			: await validateInProject(project, before, file);
	const { options } = await catalogsOf(project);
	const told = (after: Spec) =>
		formulasTold(
			before && old && { spec: before, extended: old.extended },
			{ spec: after, extended: checked.extended },
			options,
		);
	let toWrite = spec;
	let repaired: readonly SpecIssue[] = [];
	if (checked.issues.length > 0) {
		const reviewed = await withReviewedFixes(project, file, checked.issues);
		const repair = repairSpec(spec, reviewed);
		let issues = { fixed: [] as SpecIssue[], left: reviewed };
		if (repair.repaired.length > 0) {
			checked = await validateInProject(project, repair.spec, file);
			issues = issuesAsGiven(reviewed, repair.repaired, checked.issues);
		}
		if (issues.left.length > 0) {
			return {
				written: false,
				...checkedResult([...issues.fixed, ...issues.left], given),
				hint: `Nothing was written. Fix the issues (declare what a declaration uses first) and retry.${
					issues.fixed.length > 0
						? ' Leave those whose `fix` is "safe": the next write applies it.'
						: ""
				}`,
				...told(repair.spec),
				...extra,
			};
		}
		toWrite = repair.spec;
		repaired = repair.repaired;
	}
	const guarantees = guaranteesOf(
		old && { spec: old.complete, extended: old.extended },
		{ spec: checked.complete, extended: checked.extended },
	);
	const refused =
		accept !== undefined &&
		guarantees.lost.some((line) => !accept.includes(line));
	if (refused) {
		return {
			written: false,
			...checkedResult([], checked),
			guarantees: guaranteesTold(guarantees),
			hint: "Nothing was written: the change drops `guarantees.lost`. Keep them, or, if each is meant, send the same `ops` with those lines in `accept`.",
			...extra,
		};
	}
	if (dry) {
		return {
			written: false,
			...checkedResult([], checked),
			...told(toWrite),
			...(repaired.length > 0 ? { repaired } : {}),
			guarantees: guaranteesTold(guarantees),
			hint: "Nothing was written: send it again without `dry` to write it.",
			...extra,
		};
	}
	await writeSpec(project, toWrite, file);
	// The change is the extended spec's own valid state: it is written, and
	// what it breaks in the specs that extend it is reported.
	const broken = await dependentIssues(project, file);
	return {
		written: true,
		path: file.path,
		...checkedResult(broken, checked),
		...(broken.length > 0 ? { note: brokenNote(file) } : {}),
		...(repaired.length > 0 ? { repaired } : {}),
		...told(toWrite),
		guarantees: guaranteesTold(guarantees),
		...extra,
		...writtenName(extra, repaired),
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
			// A valid change refused for what it drops has its next step in `hint`.
			...(saved.valid === true
				? {}
				: { receipt: receiptOf({ written: false, valid: false }) }),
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
