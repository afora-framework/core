/**
 * `@afora/mcp/experimental`: what may still change before it is promoted to
 * `@afora/mcp`. Outside the compatibility policy until then. Each export
 * says when it is promoted.
 */

// promote when: with `codeModeTool`, above.
export { authoringTools } from "./authoring";
// promote when: with `codeModeTool`, above.
export {
	type CloudflareExecutorOptions,
	type CloudflareWorkerCode,
	type CloudflareWorkerLoader,
	type CloudflareWorkerStub,
	cloudflareExecutor,
} from "./cloudflare";
// promote when: the `/rc-hunt` of the code mode surface closes with no open
// finding, and `executorContract` of `@afora/mcp/testing` passes for
// `cloudflareExecutor` in CI (the busy loop and memory cases included, which
// need Cloudflare: workerd run locally enforces neither limit). The types
// and the executor below are promoted with it.
export {
	type BindingOutcome,
	CODE_MODE_GLOBALS,
	type CodeModeBinding,
	type CodeModeLimits,
	type CodeModeOptions,
	type CodeModeSource,
	type CodeModeSourceTool,
	type CodeModeTool,
	type CodeModeToolDefinition,
	codeModeTool,
	DEFAULT_CODE_MODE_LIMITS,
	type ExecutionProblem,
	type ExecutionProblemKind,
	type Executor,
	type ExecutorOutcome,
	type ExecutorRequest,
	isPlainData,
	type ToolProblem,
} from "./code-mode";
