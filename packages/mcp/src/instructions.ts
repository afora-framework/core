import { AGENT_INSTRUCTIONS, AGENT_STEPS } from "@afora/codegen";

/** The line in place of `AGENT_STEPS.code` when the server reads an application (`--app`): stay in code. */
export const CODE_PROJECT =
	"This project is written in code (--app): to add to it, write TypeScript, in its style, not a spec, and do not create an afora.json; afora_project shows what it has.";

/**
 * What every client is told on connecting: the lines `afora init` writes
 * into CLAUDE.md, AGENTS.md and the Cursor rule, from the same source.
 * `app` is for a server started with `--app`.
 */
export const instructionsOf = (app = false): string =>
	AGENT_INSTRUCTIONS.map((line) =>
		app && line === AGENT_STEPS.code ? CODE_PROJECT : line,
	).join("\n");
