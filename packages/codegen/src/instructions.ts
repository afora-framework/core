/**
 * What an agent is told to do in an afora project, one line per step: the
 * one source of the block `init` writes (CLAUDE.md, AGENTS.md, the Cursor
 * rule), of the instructions and the prompts of `@afora/mcp` and of its
 * llms.txt. It says what to call, not what to read, and names only tools
 * the server has. Not a contract: the text may improve.
 */
export const AGENT_STEPS = {
	what: "afora.json describes the application; never edit its generated code.",
	create:
		"New application: afora_from_contract if the brief has HTTP routes; else afora_catalog, then afora_spec_write with `generate: true`.",
	change:
		"Change: afora_spec_read, then afora_spec_upsert with `generate: true`, one declaration per call.",
	refused: "`written: false`: fix the `issues` and call again.",
	code: "A project in code, without afora.json, stays in code.",
	docs: "Rules: afora://spec/guide. Unsure of a part: afora_docs with `need` first.",
	finish: "With afora.json, run the `afora:check` script before finishing.",
} as const;

/** The lines of `AGENT_STEPS`, in order. */
export const AGENT_INSTRUCTIONS: readonly string[] = Object.values(AGENT_STEPS);
