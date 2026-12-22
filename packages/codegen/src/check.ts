import { completeSpec, issuesOnRaw, warningsOfComplete } from "./complete";
import { ownerNotesOf } from "./owner-notes";
import type {
	CodegenOptions,
	DerivedSpec,
	ResolvedSpec,
	SpecIssue,
} from "./spec/types";
import { issuesOfComplete } from "./validate";

/** A spec read once: what `validateSpec`, `specWarnings` and `deriveSpec` give of it. */
export interface CheckedSpec extends DerivedSpec {
	/** What makes it invalid, as `validateSpec` gives it. */
	readonly issues: SpecIssue[];
	/** Advice, as `specWarnings` gives it. */
	readonly warnings: SpecIssue[];
	/** The specs it extends, each with what it leaves out derived. */
	readonly extended: Readonly<Record<string, ResolvedSpec>>;
}

/**
 * Derives what `input` leaves out, once, and gives its issues, its warnings
 * and the `notes` on what is served (those of `deriveSpec`, and
 * `owner_not_declared`), all on the paths of `input`. `spec` is
 * the complete one: hand it to `generate`, and keep `input` to write. Never
 * throws.
 */
export function checkSpec(
	input: unknown,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
	options: CodegenOptions = {},
): CheckedSpec {
	const complete = completeSpec(input, extended, options);
	return {
		spec: complete.spec as CheckedSpec["spec"],
		extended: complete.extended,
		derived: complete.derived,
		notes: [
			...complete.notes,
			...issuesOnRaw(ownerNotesOf(complete.spec, complete.extended), complete),
		],
		issues: issuesOfComplete(complete, options),
		warnings: warningsOfComplete(complete),
	};
}
