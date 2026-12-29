import { aforaCatalogTool } from "./tools/catalog";
import { aforaDiagramTool } from "./tools/diagram";
import { aforaDiffTool } from "./tools/diff";
import { aforaDocsTool } from "./tools/docs";
import { aforaExtractTool } from "./tools/extract";
import { aforaFromContractTool } from "./tools/from-contract";
import { aforaGenerateTool } from "./tools/generate";
import { aforaProbeTool } from "./tools/probe";
import { aforaProjectTool } from "./tools/project";
import { aforaSchemaTool } from "./tools/schema";
import { aforaSearchTool } from "./tools/search";
import type { ToolDefinition } from "./tools/shared";
import { aforaSpecReadTool } from "./tools/spec-read";
import { aforaSpecRemoveTool } from "./tools/spec-remove";
import { aforaSpecUpsertTool } from "./tools/spec-upsert";
import { aforaSpecValidateTool } from "./tools/spec-validate";
import { aforaSpecWriteTool } from "./tools/spec-write";
import { takingTurns } from "./turns";

export { around } from "./tools/docs";
export type { ToolDefinition } from "./tools/shared";

/**
 * The tools of the server, in the order an agent is given them: the entry,
 * then the path to a new application and to a change, then the rest. Those
 * that write take turns on a project.
 */
export const tools: readonly ToolDefinition[] = [
	aforaSpecReadTool,
	aforaFromContractTool,
	aforaCatalogTool,
	aforaSpecWriteTool,
	aforaSpecUpsertTool,
	aforaSpecRemoveTool,
	aforaSchemaTool,
	aforaSpecValidateTool,
	aforaGenerateTool,
	aforaProjectTool,
	aforaDiagramTool,
	aforaDiffTool,
	aforaExtractTool,
	aforaDocsTool,
	aforaSearchTool,
].map((tool) =>
	tool.readOnly
		? tool
		: takingTurns(
				tool,
				(args) => tool.name !== "afora_generate" || args.dryRun !== true,
			),
);

const withProbe = [...tools, takingTurns(aforaProbeTool)];

/** The tools of a server: with `probe`, one more, which runs the application. */
export const toolsOf = ({
	probe,
}: {
	readonly probe?: boolean;
} = {}): readonly ToolDefinition[] => (probe === true ? withProbe : tools);
