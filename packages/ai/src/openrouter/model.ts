/** A `ModelService` over the chat completions API of OpenRouter. */
import { blueprintOf, environmentOf } from "@afora/core";
import { chatCompletions } from "../chat-completions";
import { InvalidModelDeclaration } from "../exceptions";
import { modelOf } from "../model";
import { addressOf, type Fetch } from "../transport";
import type {
	ModelBudget,
	ModelCaller,
	ModelCallerLimits,
	ModelService,
} from "../types";

/** The key of the API, read from `OPENROUTER_API_KEY`. Loaded on first use. */
export const OpenRouterCredentials = environmentOf(
	blueprintOf((ctx) => ({ OPENROUTER_API_KEY: ctx.string })),
);

/** The `fetch` the adapter calls: that of the platform, or one of your own. */
export type OpenRouterFetch = Fetch;

/** What an alias of the application stands for. */
export interface OpenRouterModelEntry {
	/** The id of the model, as `vendor/name`. */
	readonly id: string;
	/** The models tried, in order, when the ones before them fail. */
	readonly fallback?: readonly string[];
	/**
	 * The most output tokens of a request of this alias: a request that asks
	 * for more asks for this. `limits.maxTokens` of a call is 1024 by default.
	 */
	readonly maxTokens?: number;
}

/** What restricts the providers that may get a request. */
export interface OpenRouterProviders {
	/** The slugs of the only providers allowed. */
	readonly only?: readonly string[];
	/** The slugs of the providers left out. */
	readonly ignore?: readonly string[];
	/**
	 * Whether providers that may keep what they receive are allowed. `"deny"`
	 * by default, unlike the API, whose default is `"allow"`.
	 */
	readonly dataCollection?: "allow" | "deny";
	/** Only endpoints with zero data retention. */
	readonly zdr?: boolean;
}

/** What `openRouterModel` takes. */
export interface OpenRouterModelOptions<Alias extends string = string>
	extends OpenRouterProviders {
	/** The models each alias of the application stands for. */
	readonly models: Readonly<Record<Alias, OpenRouterModelEntry>>;
	/** As in `modelOf`, with `budget` and `scope`. */
	readonly limits?: ModelCallerLimits;
	readonly budget?: ModelBudget;
	readonly scope?: ModelCaller;
	/** `OPENROUTER_API_KEY` of the environment by default. */
	readonly apiKey?: string;
	/** The base address, before `/v1`: `https`, or `http` on loopback. */
	readonly url?: string;
	readonly fetch?: OpenRouterFetch;
	/**
	 * The longest wait for the API, in milliseconds: for its answer, then
	 * between the chunks of one. 300 000 (5 minutes) by default. The `fetch` of
	 * Node and Bun gives up at about that on its own, whatever is asked here: a
	 * longer answer needs `stream`, or a `fetch` of your own that waits longer.
	 */
	readonly timeoutMs?: number;
}

const URL_OF_THE_API = "https://openrouter.ai/api";
const TIMEOUT_MS = 300_000;
const invalid = (reason: string) =>
	new InvalidModelDeclaration({
		source: "openRouterModel",
		details: { reason },
	});

const isName = (value: unknown) => typeof value === "string" && value !== "";
const isNames = (value: unknown) => Array.isArray(value) && value.every(isName);

/** The options of the adapter; the type keeps the list whole. */
const OPTIONS: Readonly<Record<keyof OpenRouterModelOptions, true>> = {
	models: true,
	only: true,
	ignore: true,
	dataCollection: true,
	zdr: true,
	limits: true,
	budget: true,
	scope: true,
	apiKey: true,
	url: true,
	fetch: true,
	timeoutMs: true,
};
const ENTRY: Readonly<Record<keyof OpenRouterModelEntry, true>> = {
	id: true,
	fallback: true,
	maxTokens: true,
};

/** What is misspelled, or of another API, would allow more, unseen. */
function ensureKnown(given: object, known: object, of: string): void {
	const unknown = Object.keys(given).find((key) => !Object.hasOwn(known, key));
	if (unknown !== undefined) {
		throw invalid(`Unknown option \`${unknown}\` of ${of}.`);
	}
}

function ensureEntries(models: unknown): void {
	for (const [alias, entry] of Object.entries(models ?? {})) {
		const given = (entry ?? {}) as OpenRouterModelEntry;
		ensureKnown(given, ENTRY, `the model "${alias}"`);
		const { id, fallback, maxTokens } = given;
		if (
			!isName(id) ||
			(fallback !== undefined && !isNames(fallback)) ||
			(maxTokens !== undefined &&
				!(Number.isInteger(maxTokens) && maxTokens > 0))
		) {
			throw invalid(
				`Expected the model "${alias}" to be an \`id\` and, at most, a list of \`fallback\` ids and a \`maxTokens\` above 0.`,
			);
		}
	}
}

/** The `provider` of each request. */
function providerOf({
	only,
	ignore,
	dataCollection = "deny",
	zdr,
}: OpenRouterProviders): object {
	if (dataCollection !== "allow" && dataCollection !== "deny") {
		throw invalid('Expected `dataCollection` to be "allow" or "deny".');
	}
	if (zdr !== undefined && typeof zdr !== "boolean") {
		throw invalid("Expected `zdr` to be a boolean.");
	}
	for (const [option, names] of Object.entries({ only, ignore })) {
		if (names !== undefined && !isNames(names)) {
			throw invalid(`Expected \`${option}\` to be a list of providers.`);
		}
	}
	return {
		data_collection: dataCollection,
		...(zdr === undefined ? {} : { zdr }),
		...(only === undefined ? {} : { only }),
		...(ignore === undefined ? {} : { ignore }),
	};
}

/**
 * The models of many providers through OpenRouter, over its chat completions
 * API with `fetch`. It is a backend of `modelOf`: the loop of tools, the
 * retries of an output and the limits are those of every model.
 *
 * Providers that may keep what they receive are denied unless
 * `dataCollection` is `"allow"`. A request with an output or tools is routed
 * only to providers that take all its parameters, and the whole blueprint
 * checks the answer. A 429, 502 or 503 is asked again, twice at most.
 *
 * @throws {@link InvalidModelDeclaration} for an unknown option, a model
 * without an `id`, an option of the providers that is not one, an address that is not `https`, or
 * an empty key.
 *
 * @experimental
 */
export function openRouterModel<Alias extends string>(
	options: OpenRouterModelOptions<Alias>,
): ModelService<Alias> {
	const { models, url, apiKey, timeoutMs = TIMEOUT_MS } = options ?? {};
	ensureKnown(options ?? {}, OPTIONS, "openRouterModel");
	ensureEntries(models);
	const provider = providerOf(options ?? {});
	if (!(Number.isInteger(timeoutMs) && timeoutMs > 0)) {
		throw invalid("Expected `timeoutMs` to be an integer above 0.");
	}
	const key = apiKey ?? OpenRouterCredentials.load().OPENROUTER_API_KEY;
	// A header would refuse it with the key in its message.
	if (typeof key !== "string" || !/^[\x21-\x7e]+$/.test(key)) {
		throw invalid("Expected `apiKey` to be a key, with no spaces.");
	}
	const backend = chatCompletions<OpenRouterModelEntry>({
		source: "openRouterModel",
		url: addressOf(url ?? URL_OF_THE_API, "/v1/chat/completions", invalid),
		key,
		fetch: options.fetch ?? ((to, init) => fetch(to, init)),
		timeoutMs,
		fieldsOf: ({ entry: { id, fallback = [] }, tools, schema }) => ({
			models: [id, ...fallback],
			provider:
				tools.length > 0 || schema !== undefined
					? { require_parameters: true, ...provider }
					: provider,
		}),
	});

	const { limits, budget, scope } = options;
	return modelOf<Alias, OpenRouterModelEntry>({
		name: "openrouter",
		models,
		backend,
		...(limits === undefined ? {} : { limits }),
		...(budget === undefined ? {} : { budget }),
		...(scope === undefined ? {} : { scope }),
	});
}
