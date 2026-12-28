/**
 * The briefs a run can be built from, one entry each: the one place that
 * says which versions there are. To add the next one, write its text
 * (`BRIEF.v4.md`, with the sentence of scripts/storage.ts on where the data
 * is kept), its probes (`eval/brief-4.ts`, a `Scenario`) and its entry here.
 * The scripts, the checks and the workflow read the versions from this list.
 */
import { jarsScenario } from "./brief-4.ts";
import type { Check, ChecksVersion, Handler, Invariant } from "./invariants.ts";

/** The probes of a brief with a contract of its own: every check it makes on a running API. */
export type Scenario = (
	handler: Handler,
	options: { readonly checks: ChecksVersion },
) => Promise<readonly Check[]>;

interface Brief {
	/** Its text, from examples/agent-built. */
	readonly file: string;
	/** The invariants it says nothing of, which its runs are not checked for. */
	readonly without?: readonly Invariant[];
	/** Its probes; the tickets API of briefs 1 to 3 (invariants.ts) when it has none. */
	readonly scenario?: Scenario;
}

export const BRIEFS = {
	1: { file: "BRIEF.v1.md", without: ["ownership"] },
	2: { file: "BRIEF.md" },
	3: { file: "BRIEF.v3.md" },
	// A held-out brief of another domain (savings jars), with its own probes.
	4: { file: "BRIEF.held-out.md", scenario: jarsScenario },
} as const satisfies Readonly<Record<number, Brief>>;

export type BriefVersion = keyof typeof BRIEFS;

export const BRIEF_VERSIONS = Object.keys(BRIEFS).map(
	Number,
) as readonly BriefVersion[];

/** The entry of a version of the brief. */
export const briefEntry = (version: BriefVersion): Brief => BRIEFS[version];

/** The versions, as a message names them: `1, 2, 3 or 4`. */
export const BRIEFS_TEXT = new Intl.ListFormat("en-GB", {
	type: "disjunction",
}).format(BRIEF_VERSIONS.map(String));
