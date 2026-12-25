/**
 * The probes of brief 4 (BRIEF.held-out.md, savings jars): a brief of another
 * domain, written after the contract compiler, to see whether what was
 * learned from the ticketing brief generalizes. The same six invariants; its
 * checks live in invariants.held-out.ts, and do not depend on the version of
 * the checks.
 */

import type { Scenario } from "./briefs.ts";
import { evaluate } from "./invariants.held-out.ts";

export const jarsScenario: Scenario = async (handler) =>
	(await evaluate(handler)).checks;
