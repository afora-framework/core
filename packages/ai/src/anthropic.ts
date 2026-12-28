/**
 * `@afora/ai/anthropic`: the models of Anthropic over its Messages API, and
 * the catalog builder, so an `afora.json` names it. Experimental.
 */
import type { ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import {
	AnthropicCredentials,
	type AnthropicModelOptions,
	anthropicModel,
} from "./anthropic/model";
import type { AnthropicModelEntry } from "./anthropic/wire";
import type { ModelCallerLimits, ModelService } from "./types";

export type { AnthropicFetch } from "./anthropic/http";
export {
	AnthropicCredentials,
	type AnthropicModelOptions,
	anthropicModel,
} from "./anthropic/model";
export type { AnthropicModelEntry } from "./anthropic/wire";

/** The JSON options of {@link anthropicModelService}: never the key, nor where the API is. */
export interface AnthropicModelServiceOptions {
	readonly models: Readonly<Record<string, AnthropicModelEntry>>;
	readonly limits?: ModelCallerLimits;
	readonly timeoutMs?: number;
}

/**
 * The catalog builder of `anthropicModel`. The key is read from
 * `ANTHROPIC_API_KEY` by {@link AnthropicCredentials}, and each service has
 * the scope of its call, so `limits` count its caller.
 *
 * @experimental
 */
export function anthropicModelService(
	options: AnthropicModelServiceOptions,
): ServiceFactory<ModelService> {
	return serviceFactoryOf({
		name: "anthropicModel",
		options,
		create: (scope, given: AnthropicModelOptions) =>
			anthropicModel({
				...given,
				apiKey: scope.environment(AnthropicCredentials).ANTHROPIC_API_KEY,
				scope,
			}),
	});
}

const COUNT = { type: "integer", minimum: 1 };
const PER = { type: "string", pattern: "^(subject|context\\.[^.]+)$" };
const LIMIT = {
	type: "object",
	additionalProperties: false,
	required: ["max", "per", "window"],
	properties: {
		max: COUNT,
		per: { anyOf: [PER, { type: "array", items: PER, minItems: 1 }] },
		window: {
			type: "object",
			additionalProperties: false,
			properties: { days: COUNT, hours: COUNT, minutes: COUNT, seconds: COUNT },
		},
	},
};

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/ai/anthropic`).
 */
export const services = [
	{
		name: "anthropicModel",
		module: "@afora/ai/anthropic",
		export: "anthropicModelService",
		methods: { generate: 1 },
		description:
			"Models of Anthropic by your own aliases, over its Messages API (experimental). The key is read from ANTHROPIC_API_KEY.",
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
						properties: {
							id: { type: "string", minLength: 1 },
							maxTokens: COUNT,
						},
					},
				},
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
