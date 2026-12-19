/** What every client is told on connecting. */
export const INSTRUCTIONS =
	"Works on one afora project. Read afora://spec/guide first: the workflow and the rules. To build: afora_catalog, afora_spec_read, afora_spec_upsert one declaration at a time (or afora_spec_write), afora_spec_validate, afora_generate; afora_schema gives the JSON Schema of a declaration. afora_project maps what exists and afora_docs serves the documentation of this version. Never edit the generated files; change the spec.";

/** Added when the server reads an application (`--app`): stay in code. */
export const CODE_PROJECT =
	" This project is written in code (--app): to add to it, write TypeScript, in its style, not a spec, and do not create an afora.json; afora_project shows what it has.";
