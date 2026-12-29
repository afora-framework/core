/** The operations of an application as the tools of a model. */
import { InvalidOutputStage, type Principal } from "@afora/core";
import { sinkOf } from "@afora/core/adapters";
import { operationToolsOf } from "@afora/core/experimental";
import { InvalidModelDeclaration } from "./exceptions";
import { TOOL_NAME } from "./loop";
import type { ModelTool } from "./types";

/** The options of the `modelTools` sink. JSON, so the stage can live in an `afora.json`. */
export interface ModelToolsOptions {
	/** The operation ids offered to the model (`"Users.register"`). Required. */
	readonly include: readonly string[];
	/** Prepended to every tool name, e.g. `"blog_"`. Empty by default. */
	readonly prefix?: string;
}

/** Who the tools act for: said by the application, never by the model. */
export interface ModelToolsCaller {
	/** Who calls; `null` for an anonymous caller. */
	readonly principal: Principal | null;
	/** The context of the operations, already read. */
	readonly context?: unknown;
	/** What the services of a call get as `native`. */
	readonly native?: unknown;
}

/** What the `modelTools` sink builds. */
export interface ModelTools {
	/** The tools of one caller, for the `tools` of `generate`. */
	for(caller: ModelToolsCaller): readonly ModelTool[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function validate(options: ModelToolsOptions): string | undefined {
	for (const key of Object.keys(options)) {
		if (key !== "include" && key !== "prefix") {
			return `modelTools has no option "${key}".`;
		}
	}
	const { include, prefix } = options;
	if (
		!Array.isArray(include) ||
		include.length === 0 ||
		include.some((id) => typeof id !== "string" || id === "")
	) {
		return "Expected modelTools.include to be a list of the operation ids to offer.";
	}
	if (
		prefix !== undefined &&
		(typeof prefix !== "string" || !/^[A-Za-z0-9_-]*$/.test(prefix))
	) {
		return "Expected modelTools.prefix to use only letters, digits, _ and -.";
	}
	return undefined;
}

/**
 * The tools of a model for the operations listed in `include`, one each, named
 * `{prefix}{command}_{operation}` in snake case. `build()` gives them per
 * caller: `for({ principal, context })`. Each operation gets, of that
 * `context`, only the keys it declares.
 *
 * A call of a tool is `operation.invoke` with the context and the principal of
 * the caller: its input is validated, its `access` and limits are checked and
 * its response is masked, as over HTTP. The model gets the response as JSON (a
 * list as the list), or the problem of the call as an error result. A tool
 * that started is not undone by an abort.
 *
 * @throws {@link InvalidOutputStage} without `include`, for an id that is not
 * an operation, or for a name over 64 characters of letters, digits, `_` and
 * `-`.
 *
 * @experimental
 */
export const modelTools = sinkOf<ModelTools, ModelToolsOptions>({
	name: "modelTools",
	validate,
	build: (operations, { include, prefix }, { output }) => {
		const { tools, call } = operationToolsOf(operations, {
			statuses: output.statuses,
			prefix,
			include,
			source: "modelTools",
		});
		for (const { name, operation } of tools) {
			if (!TOOL_NAME.test(name)) {
				throw new InvalidOutputStage({
					source: "modelTools",
					details: {
						reason: `modelTools tool name "${name}" of ${operation} is not 1 to 64 letters, digits, _ and -.`,
					},
				});
			}
		}
		/** The keys of the context each operation declares, by operation id. */
		const declared = new Map(
			operations.map(({ id, context }) => [
				id,
				Object.keys(context?.properties ?? {}),
			]),
		);
		/** `context` with the keys of `keys` only: a context refuses the others. */
		const contextFor = (context: unknown, keys: readonly string[]) => {
			// What is not an object is refused by the operation that declares one.
			if (keys.length === 0) return undefined;
			if (!isObject(context)) return context;
			return Object.fromEntries(
				keys.filter((key) => key in context).map((key) => [key, context[key]]),
			);
		};
		return Object.freeze({
			for(caller: ModelToolsCaller) {
				const principal = caller?.principal;
				if (
					principal !== null &&
					!(isObject(principal) && typeof principal.subject === "string")
				) {
					throw new InvalidModelDeclaration({
						source: "modelTools",
						details: {
							reason:
								"Expected `principal` to be who the tools act for, or null for an anonymous caller.",
						},
					});
				}
				const { context, native } = caller;
				return Object.freeze(
					tools.map(({ name, description, inputSchema, operation }) =>
						Object.freeze({
							name,
							description,
							inputSchema,
							operation,
							async run(input, { signal }) {
								const result = await call(name, input, {
									principal,
									context: contextFor(context, declared.get(operation) ?? []),
									native,
									signal,
								});
								return "problem" in result
									? {
											content: JSON.stringify(result.problem),
											isError: true as const,
										}
									: { content: JSON.stringify(result.value) };
							},
						} satisfies ModelTool),
					),
				);
			},
		});
	},
});

/**
 * The tools of `built` for one caller: `built.for(caller)`.
 *
 * @example
 * ```ts
 * import { modelTools, toolsOf } from "@afora/ai";
 *
 * const built = outputOf({
 * 	name: "Assistant",
 * 	commands: [Orders],
 * 	pipe: [modelTools({ include: ["Orders.find"] })],
 * }).build();
 *
 * await model.generate({
 * 	model: "careful",
 * 	messages,
 * 	tools: toolsOf(built, { principal, context }),
 * });
 * ```
 *
 * @experimental
 */
export function toolsOf(
	built: ModelTools,
	caller: ModelToolsCaller,
): readonly ModelTool[] {
	return built.for(caller);
}

/** The catalog entries codegen reads (`--stages @afora/ai`). */
export const stages = [
	{
		name: "modelTools",
		module: "@afora/ai",
		export: "modelTools",
		kind: "sink",
	},
] as const;
