/**
 * The version of the harness a run was made with (`"harness"` in its run.json):
 * the scripts that talk to the Claude API and run the loop of turns.
 *
 *   1  the harness of every run published before #441: no `"harness"` in its
 *      run.json. A tool input that did not parse ended the run.
 *   2  a tool input that does not parse, or does not match the input schema of
 *      its tool, is answered to the model with an error tool_result; a run that
 *      fails keeps the hash of its transcript and its stop.
 *
 * A run is never scored again with another harness: the version only keeps
 * runs made differently apart in eval/RESULTS.md.
 */
export type HarnessVersion = 1 | 2;
export const HARNESS_VERSIONS: readonly HarnessVersion[] = [1, 2];
export const CURRENT_HARNESS: HarnessVersion = 2;
export const isHarnessVersion = (value: unknown): value is HarnessVersion =>
	HARNESS_VERSIONS.includes(value as HarnessVersion);
