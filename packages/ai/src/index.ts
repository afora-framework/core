/**
 * `@afora/ai`: a language model with one contract, `ModelService`, under the
 * service `Model`. The application names its models and a use case asks for
 * one by that name. Experimental.
 */
import { serviceOf } from "@afora/core";
import type { ModelService } from "./types";

export { memoryModelBudget } from "./budget";
export {
	InvalidModelDeclaration,
	InvalidModelSchema,
	ModelAborted,
	ModelAnswerCut,
	ModelLimitReached,
	ModelOutputInvalid,
	ModelRefused,
	ModelTransportFailed,
	ModelTurnsReached,
	UnknownModel,
} from "./exceptions";
export { type ModelDeclaration, modelOf } from "./model";
export {
	type ModelTools,
	type ModelToolsCaller,
	type ModelToolsOptions,
	modelTools,
	stages,
	toolsOf,
} from "./tools";
export type {
	GenerateOptions,
	ModelAnswer,
	ModelBackend,
	ModelBudget,
	ModelCaller,
	ModelCallerLimit,
	ModelCallerLimits,
	ModelIssue,
	ModelLimitPer,
	ModelLimits,
	ModelMessage,
	ModelOutput,
	ModelReply,
	ModelRequest,
	ModelService,
	ModelStream,
	ModelStreamPart,
	ModelTool,
	ModelToolCall,
	ModelToolResult,
	ModelUsage,
	StreamOptions,
} from "./types";

/**
 * The model of an application, under the name `"model"`: a use case declares
 * it in `dependencies`, and the application gives a model in
 * `services.model`.
 *
 * @experimental
 */
export const Model = serviceOf<ModelService>("model");
