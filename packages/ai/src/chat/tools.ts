/**
 * The tools of the model of a chat: a service the application binds, made
 * for each call with who calls it, so that no tool can do what the caller
 * cannot.
 */
import { type ServiceScope, serviceOf } from "@afora/core";
import { InvalidModelDeclaration } from "../exceptions";
import { type ModelTools, toolsOf } from "../tools";
import type { ModelTool } from "../types";

/** The tools of the caller of a chat, under the name `"chatTools"`. */
export const ChatTools = serviceOf<readonly ModelTool[]>("chatTools");

/**
 * The service `chatTools` of an application: the tools of what `build` gives,
 * the output with `modelTools`, for the caller, the context and the native
 * request of each call. `build` is called at the first call, once the
 * application it reads is declared.
 *
 * @example
 * ```ts
 * import type { ModelTools } from "@afora/ai";
 * import { chatToolsOf } from "@afora/ai/chat";
 *
 * const App = applicationOf({
 * 	// commands, repositories and the output Assistant, with modelTools
 * 	services: {
 * 		model: anthropicModelService({ models }),
 * 		chatTools: chatToolsOf((): ModelTools => App.outputs.Assistant.build()),
 * 	},
 * });
 * ```
 */
export function chatToolsOf(
	build: () => ModelTools,
): (scope: ServiceScope) => readonly ModelTool[] {
	let built: ModelTools | undefined;
	return (scope) => {
		built ??= build();
		return toolsOf(built, {
			principal: (scope.principal ?? null) as never,
			context: scope.context,
			native: scope.native,
		});
	};
}

/**
 * The tools of `offered` for the operations the option `tools` lists, and no
 * other: what the output has besides is not given to the model.
 */
export function listedTools(
	offered: readonly ModelTool[],
	listed: readonly string[],
): readonly ModelTool[] {
	return listed.map((operation) => {
		const tool = offered.find((each) => each.operation === operation);
		if (tool === undefined) {
			throw new InvalidModelDeclaration({
				source: "chatTools",
				details: {
					reason: `The option tools of "message" lists "${operation}", which the service chatTools has no tool for.`,
				},
			});
		}
		return tool;
	});
}
