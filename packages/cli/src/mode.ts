import type { Io } from "./io";

/**
 * How `afora` shows a command: `plain` is the output of `afora-codegen`,
 * byte for byte, in English. `rich` (a terminal interface) and `json` (one
 * document for agents) are planned and not built yet.
 */
export type OutputMode = "plain" | "rich" | "json";

/**
 * The mode of a run. Today it is always `plain`. The interface of a terminal
 * will choose `rich` only for a TTY outside CI, without `NO_COLOR`,
 * `TERM=dumb` or `--plain`, and `json` for `--json`; `afora mcp` always
 * stays `plain`, since its standard output is the protocol.
 */
export function outputMode(_io: Io, _command: string | undefined): OutputMode {
	return "plain";
}
