import { aforaCatalogTool } from "./tools/catalog";
import { aforaDiagramTool } from "./tools/diagram";
import { aforaDocsTool } from "./tools/docs";
import { aforaExtractTool } from "./tools/extract";
import { aforaGenerateTool } from "./tools/generate";
import { aforaProjectTool } from "./tools/project";
import { aforaSchemaTool } from "./tools/schema";
import type { ToolDefinition } from "./tools/shared";
import { aforaSpecReadTool } from "./tools/spec-read";
import { aforaSpecRemoveTool } from "./tools/spec-remove";
import { aforaSpecUpsertTool } from "./tools/spec-upsert";
import { aforaSpecValidateTool } from "./tools/spec-validate";
import { aforaSpecWriteTool } from "./tools/spec-write";

export { around } from "./tools/docs";
export type { ToolDefinition } from "./tools/shared";

/** The tools of the server, in the order an agent is given them. */
export const tools: readonly ToolDefinition[] = [
	aforaCatalogTool,
	aforaSchemaTool,
	aforaSpecReadTool,
	aforaProjectTool,
	aforaExtractTool,
	aforaSpecValidateTool,
	aforaSpecUpsertTool,
	aforaSpecRemoveTool,
	aforaSpecWriteTool,
	aforaGenerateTool,
	aforaDiagramTool,
	aforaDocsTool,
];
