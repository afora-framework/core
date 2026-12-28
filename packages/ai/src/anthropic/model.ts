/** A `ModelService` over the Messages API of Anthropic. */
import { blueprintOf, environmentOf } from "@afora/core";
import { InvalidModelDeclaration, InvalidModelSchema } from "../exceptions";
import { modelOf } from "../model";
import type {
	ModelBackend,
	ModelBudget,
	ModelCaller,
	ModelCallerLimits,
	ModelService,
} from "../types";
import { type AnthropicFetch, failed, post, type Target, textOf } from "./http";
import { complexityOf, reduceSchema } from "./schema";
import { partsOf } from "./stream";
import {
	type AnthropicModelEntry,
	bodyOf,
	isEarlier,
	MOST_OPTIONAL,
	MOST_UNIONS,
	replyOf,
	type Thought,
} from "./wire";

/** The key of the API, read from `ANTHROPIC_API_KEY`. Loaded on first use. */
export const AnthropicCredentials = environmentOf(
	blueprintOf((ctx) => ({ ANTHROPIC_API_KEY: ctx.string })),
);

/** What `anthropicModel` takes. */
export interface AnthropicModelOptions<Alias extends string = string> {
	/** The model each alias of the application stands for. */
	readonly models: Readonly<Record<Alias, AnthropicModelEntry>>;
	/** As in `modelOf`, with `budget` and `scope`. */
	readonly limits?: ModelCallerLimits;
	readonly budget?: ModelBudget;
	readonly scope?: ModelCaller;
	/** `ANTHROPIC_API_KEY` of the environment by default. */
	readonly apiKey?: string;
	/** The base address: `https`, or `http` on loopback. */
	readonly url?: string;
	readonly fetch?: AnthropicFetch;
	/**
	 * The longest wait for the API, in milliseconds: for its answer, then
	 * between the chunks of one. 300 000 (5 minutes) by default. The `fetch` of
	 * Node and Bun gives up at about that on its own, whatever is asked here: a
	 * longer answer needs `stream`, or a `fetch` of your own that waits longer.
	 */
	readonly timeoutMs?: number;
}

const URL_OF_THE_API = "https://api.anthropic.com";
const TIMEOUT_MS = 300_000;
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const invalid = (reason: string) =>
	new InvalidModelDeclaration({
		source: "anthropicModel",
		details: { reason },
	});

function addressOf(base: unknown): string {
	const refused = invalid(
		"Expected `url` to be an https address, or an http one of this machine, without user, query or fragment.",
	);
	let url: URL;
	try {
		url = new URL(base as string);
	} catch {
		throw refused;
	}
	const secure =
		url.protocol === "https:" ||
		(url.protocol === "http:" && LOOPBACK.includes(url.hostname));
	if (!secure || url.username || url.password || url.search || url.hash) {
		throw refused;
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, "")}/v1/messages`;
}

function ensureEntries(models: unknown): void {
	for (const [alias, entry] of Object.entries(models ?? {})) {
		const { id, maxTokens, ...rest } = (entry ?? {}) as AnthropicModelEntry;
		if (
			typeof id !== "string" ||
			id === "" ||
			Object.keys(rest).length > 0 ||
			(maxTokens !== undefined &&
				!(Number.isInteger(maxTokens) && maxTokens > 0))
		) {
			throw invalid(
				`Expected the model "${alias}" to be an \`id\` and, at most, a \`maxTokens\` above 0.`,
			);
		}
	}
}

/** Refuses a schema past what an earlier model takes, naming the field. */
function check(schema: object, { id }: AnthropicModelEntry): void {
	const reduced = reduceSchema(schema).schema;
	if (!isEarlier(id)) return;
	const { optional, unions } = complexityOf(reduced);
	for (const [fields, most, kind] of [
		[optional, MOST_OPTIONAL, "optional parameters"],
		[unions, MOST_UNIONS, "parameters with a union type"],
	] as const) {
		if (fields.length > most) {
			throw new InvalidModelSchema({
				source: "anthropicModel",
				details: {
					reason: `The field "${fields[most]}" is past the ${most} ${kind} of ${id}.`,
				},
			});
		}
	}
}

/**
 * A model of Anthropic, over its Messages API with `fetch`. It is a backend of
 * `modelOf`: the loop of tools, the retries of an output and the limits are
 * those of every model.
 *
 * The schema of an output is sent without what the API refuses, told in the
 * descriptions of its fields, and the whole blueprint checks the answer. A
 * 429, 500 or 529 is asked again, twice at most.
 *
 * @throws {@link InvalidModelDeclaration} for a model without an `id`, an
 * address that is not `https`, or an empty key.
 *
 * @experimental
 */
export function anthropicModel<Alias extends string>(
	options: AnthropicModelOptions<Alias>,
): ModelService<Alias> {
	const { models, url, apiKey, timeoutMs = TIMEOUT_MS } = options ?? {};
	ensureEntries(models);
	if (!(Number.isInteger(timeoutMs) && timeoutMs > 0)) {
		throw invalid("Expected `timeoutMs` to be an integer above 0.");
	}
	const key = apiKey ?? AnthropicCredentials.load().ANTHROPIC_API_KEY;
	// A header would refuse it with the key in its message.
	if (typeof key !== "string" || !/^[\x21-\x7e]+$/.test(key)) {
		throw invalid("Expected `apiKey` to be a key, with no spaces.");
	}
	const target: Target = {
		url: addressOf(url ?? URL_OF_THE_API),
		key,
		fetch: options.fetch ?? ((to, init) => fetch(to, init)),
		timeoutMs,
	};

	const thought: Thought = new WeakMap();
	const backend: ModelBackend<AnthropicModelEntry> = {
		check,
		async request(request) {
			const exchange = await post(
				target,
				bodyOf(request, false, thought),
				request.signal,
				false,
			);
			let message: unknown;
			try {
				message = JSON.parse(await textOf(exchange));
			} catch (error) {
				exchange.close();
				if (error instanceof SyntaxError) throw failed("invalid_reply");
				throw error;
			}
			return replyOf(message, thought);
		},
		async *stream(request) {
			const exchange = await post(
				target,
				bodyOf(request, true, thought),
				request.signal,
				true,
			);
			yield* partsOf(exchange, (message) => replyOf(message, thought));
		},
	};

	const { limits, budget, scope } = options;
	return modelOf<Alias, AnthropicModelEntry>({
		name: "anthropic",
		models,
		backend,
		...(limits === undefined ? {} : { limits }),
		...(budget === undefined ? {} : { budget }),
		...(scope === undefined ? {} : { scope }),
	});
}
