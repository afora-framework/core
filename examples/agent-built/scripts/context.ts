/** What an afora run is given in its prompt (scripts/build-with-agent.ts says what each holds). */
export const CONTEXTS = ["full", "lean", "code", "cold", "contract"] as const;
export type Context = (typeof CONTEXTS)[number];

export const isContext = (value: unknown): value is Context =>
	CONTEXTS.includes(value as Context);
