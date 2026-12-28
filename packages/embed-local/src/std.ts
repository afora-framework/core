/**
 * `@afora/embed-local/std`: the catalog builders of the two embedders, so an
 * `afora.json` names them. Experimental.
 */
import type { ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import type { Embedder } from "@afora/rag/experimental";
import {
	type LocalEmbedder,
	type LocalEmbedderOptions,
	localEmbedder,
} from "./local";
import { type OllamaEmbedderOptions, ollamaEmbedder } from "./ollama";

/**
 * The catalog builder of `localEmbedder`: one embedder, and so one model in
 * memory, for the factory.
 *
 * @experimental
 */
export function localEmbedderService(
	options: LocalEmbedderOptions = {},
): ServiceFactory<LocalEmbedder> {
	let embedder: LocalEmbedder | undefined;
	return serviceFactoryOf({
		name: "localEmbedder",
		options,
		create: (_scope, given: LocalEmbedderOptions) => {
			embedder ??= localEmbedder(given);
			return embedder;
		},
	});
}

/**
 * The catalog builder of `ollamaEmbedder`: one embedder for the factory.
 *
 * @experimental
 */
export function ollamaEmbedderService(
	options: OllamaEmbedderOptions,
): ServiceFactory<Embedder> {
	let embedder: Embedder | undefined;
	return serviceFactoryOf({
		name: "ollamaEmbedder",
		options,
		create: (_scope, given: OllamaEmbedderOptions) => {
			embedder ??= ollamaEmbedder(given);
			return embedder;
		},
	});
}

// the texts, and what they are embedded as
const METHODS = { embed: [1, 2] as const };

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/embed-local/std`).
 */
export const services = [
	{
		name: "localEmbedder",
		module: "@afora/embed-local/std",
		export: "localEmbedderService",
		methods: METHODS,
		description:
			"An embedder that runs a small multilingual model on the machine (experimental). The model is downloaded only with `afora-embed-local download`, or with offline false.",
		options: {
			type: "object",
			additionalProperties: false,
			properties: {
				model: { type: "string", minLength: 1 },
				revision: { type: "string", pattern: "^[0-9a-f]{40}$" },
				cacheDir: { type: "string", minLength: 1 },
				offline: { type: "boolean" },
			},
		},
	},
	{
		name: "ollamaEmbedder",
		module: "@afora/embed-local/std",
		export: "ollamaEmbedderService",
		methods: METHODS,
		description:
			"An embedder over a server of Ollama that you run (experimental).",
		options: {
			type: "object",
			additionalProperties: false,
			required: ["model", "dimensions"],
			properties: {
				model: { type: "string", minLength: 1 },
				dimensions: { type: "integer", minimum: 1 },
				baseUrl: { type: "string", pattern: "^https?://" },
				queryPrefix: { type: "string" },
				documentPrefix: { type: "string" },
				timeoutMs: { type: "integer", minimum: 1 },
			},
		},
	},
] as const;
