/**
 * The briefs a run can be built from, one entry each: the one place that
 * says which versions there are. To add the next one, write its text
 * (`BRIEF.v4.md`, with the sentence of scripts/storage.ts on where the data
 * is kept), its probes (`eval/brief-4.ts`, a `Scenario`) and its entry here.
 * The scripts, the checks and the workflow read the versions from this list.
 */
import { changesScenario } from "./brief-5.ts";
import { storeScenario } from "./brief-6.ts";
import { tenantsScenario } from "./brief-7.ts";
import { officeScenario } from "./brief-8.ts";
import type { Check, ChecksVersion, Handler, Invariant } from "./invariants.ts";

/** The probes of a brief with a contract of its own: every check it makes on a running API. */
export type Scenario = (
	handler: Handler,
	options: { readonly checks: ChecksVersion },
) => Promise<readonly Check[]>;

interface Brief {
	/** Its text, from examples/agent-built. */
	readonly file: string;
	/** The invariants its runs are checked for; the six of the tickets API when absent. */
	readonly invariants?: readonly Invariant[];
	/** The invariants it says nothing of, which its runs are not checked for. */
	readonly without?: readonly Invariant[];
	/** Its probes; the tickets API of briefs 1 to 3 (invariants.ts) when it has none. */
	readonly scenario?: Scenario;
	/**
	 * The recorded run each side starts from, when the brief changes a finished
	 * application (scripts/start.ts copies it). Both keep their data in memory,
	 * so such a brief has no SQLite variant.
	 */
	readonly start?: { readonly afora: string; readonly baseline: string };
}

export const BRIEFS = {
	1: { file: "BRIEF.v1.md", without: ["ownership"] },
	2: { file: "BRIEF.md" },
	3: { file: "BRIEF.v3.md" },
	// Version 4 is a brief of another domain, on a branch of its own (#467).
	5: {
		file: "BRIEF.v5.md",
		scenario: changesScenario,
		start: {
			afora: "runs/2026-12-15T18-49-55-claude-sonnet-5-5-b2-memory-7",
			baseline: "baseline/runs/claude-code-2",
		},
	},
	6: {
		file: "BRIEF.v6.md",
		scenario: storeScenario,
		invariants: [
			"sensitive",
			"undeclared",
			"problems",
			"stock",
			"totals",
			"ownership",
		],
	},
	7: {
		file: "BRIEF.v7.md",
		scenario: tenantsScenario,
		invariants: [
			"sensitive",
			"undeclared",
			"problems",
			"unique",
			"isolation",
			"seats",
		],
	},
	8: {
		file: "BRIEF.v8.md",
		scenario: officeScenario,
		invariants: [
			"sensitive",
			"undeclared",
			"problems",
			"staff",
			"search",
			"report",
		],
	},
} as const satisfies Readonly<Record<number, Brief>>;

export type BriefVersion = keyof typeof BRIEFS;

export const BRIEF_VERSIONS = Object.keys(BRIEFS).map(
	Number,
) as readonly BriefVersion[];

/** The entry of a version of the brief. */
export const briefEntry = (version: BriefVersion): Brief => BRIEFS[version];

/** The versions, as a message names them: `1, 2, 3 or 5`. */
export const BRIEFS_TEXT = new Intl.ListFormat("en-GB", {
	type: "disjunction",
}).format(BRIEF_VERSIONS.map(String));
