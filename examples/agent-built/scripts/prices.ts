/**
 * What a model costs on the Claude API (Anthropic first party), in US dollars
 * per million tokens, as published on PRICES_AS_OF. A cache write is priced
 * by how long the entry lives: 5 minutes (1.25 times the input price) or
 * 1 hour (2 times). The cost of a run is an estimate from these prices and
 * the usage the API reported; the bill is what the Console says.
 */
export const PRICES_AS_OF = "2026-11-03";

export interface Price {
	readonly input: number;
	readonly output: number;
	readonly cacheWrite5m: number;
	readonly cacheWrite1h: number;
	readonly cacheRead: number;
}

export const PRICES: Readonly<Record<string, Price>> = {
	"claude-sonnet-5-5": {
		input: 2,
		output: 10,
		cacheWrite5m: 2.5,
		cacheWrite1h: 4,
		cacheRead: 0.1,
	},
	"claude-opus-5-5": {
		input: 4,
		output: 20,
		cacheWrite5m: 5,
		cacheWrite1h: 8,
		cacheRead: 0.2,
	},
};

/**
 * The price of a model, or undefined for a model the table does not have. A
 * model id with a snapshot date (`claude-sonnet-5-5-20261101`) is priced as
 * the model it dates; any other id (a fallback model, say) is not priced, and
 * the run's usage.json names it in `unpricedModels`.
 */
export const priceOf = (model: string | undefined): Price | undefined => {
	if (model === undefined) return undefined;
	const price = PRICES[model];
	if (price) return price;
	const dated = /^(.+)-\d{8}$/.exec(model)?.[1];
	return dated === undefined ? undefined : PRICES[dated];
};
