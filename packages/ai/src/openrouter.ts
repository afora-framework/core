/**
 * `@afora/ai/openrouter`: the models of many providers through OpenRouter, and
 * the catalog builder, so an `afora.json` names it. Experimental.
 */
import type { ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { COUNT, LIMIT } from "./catalog";
import {
	OpenRouterCredentials,
	type OpenRouterModelEntry,
	type OpenRouterModelOptions,
	type OpenRouterProviders,
	openRouterModel,
} from "./openrouter/model";
import type { ModelCallerLimits, ModelService } from "./types";

export {
	OpenRouterCredentials,
	type OpenRouterFetch,
	type OpenRouterModelEntry,
	type OpenRouterModelOptions,
	type OpenRouterProviders,
	openRouterModel,
} from "./openrouter/model";

/** The JSON options of {@link openRouterModelService}: never the key, nor where the API is. */
export interface OpenRouterModelServiceOptions extends OpenRouterProviders {
	readonly models: Readonly<Record<string, OpenRouterModelEntry>>;
	readonly limits?: ModelCallerLimits;
	readonly timeoutMs?: number;
}

/**
 * The catalog builder of `openRouterModel`. The key is read from
 * `OPENROUTER_API_KEY` by {@link OpenRouterCredentials}, and each service has
 * the scope of its call, so `limits` count its caller.
 *
 * @experimental
 */
export function openRouterModelService(
	options: OpenRouterModelServiceOptions,
): ServiceFactory<ModelService> {
	return serviceFactoryOf({
		name: "openRouterModel",
		options,
		create: (scope, given: OpenRouterModelOptions) =>
			openRouterModel({
				...given,
				apiKey: scope.environment(OpenRouterCredentials).OPENROUTER_API_KEY,
				scope,
			}),
	});
}

const ID = { type: "string", minLength: 1 };
const NAMES = { type: "array", items: ID };

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/ai/openrouter`).
 */
export const services = [
	{
		name: "openRouterModel",
		module: "@afora/ai/openrouter",
		export: "openRouterModelService",
		methods: { generate: 1 },
		description:
			"Models of many providers through OpenRouter, by your own aliases (experimental). Providers that may keep what they receive are denied by default. The key is read from OPENROUTER_API_KEY.",
		options: {
			type: "object",
			additionalProperties: false,
			required: ["models"],
			properties: {
				models: {
					type: "object",
					minProperties: 1,
					additionalProperties: {
						type: "object",
						additionalProperties: false,
						required: ["id"],
						properties: { id: ID, fallback: NAMES, maxTokens: COUNT },
					},
				},
				dataCollection: { enum: ["allow", "deny"] },
				zdr: { type: "boolean" },
				only: NAMES,
				ignore: NAMES,
				limits: {
					type: "object",
					additionalProperties: false,
					properties: { calls: LIMIT, tokens: LIMIT },
				},
				timeoutMs: COUNT,
			},
		},
	},
] as const;
