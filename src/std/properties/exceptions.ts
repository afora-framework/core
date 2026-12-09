import { ExceptionLayers } from "../../core/exception/enums/exception-layers";
import { exceptionOf } from "../../core/exception/exception";
import { markExported } from "../../core/exception/exported-mark";
import type { Issue } from "../../core/parse/types/parse.interface";

/**
 * JSON data that its JSON Schema rejects, or that is not JSON at all, as
 * `checkJsonSchema` finds it; `details.issues` says where and why (so
 * `statusOf` gives 400).
 */
export const InvalidJsonData = exceptionOf({
	layer: ExceptionLayers.Property,
	name: "InvalidJsonData",
	message: ({ issues }: { readonly issues: readonly Issue[] }, source) =>
		`Invalid JSON data for "${source}": ${issues
			.map(
				(issue) =>
					`${issue.path.length === 0 ? "/" : `/${issue.path.join("/")}`}: ${issue.message}`,
			)
			.join("; ")}`,
});

/** A schema given to `jsonOf` or `checkJsonSchema` that is not a JSON Schema (draft 2020-12). */
export const InvalidJsonSchema = exceptionOf({
	layer: ExceptionLayers.Schema,
	name: "InvalidJsonSchema",
	message: (_, source) => `The schema of "${source}" is not a JSON Schema.`,
});

markExported(InvalidJsonData, InvalidJsonSchema);

/**
 * A value a file property (`FileProperty`, `fileOf`) rejects: not a file, of
 * a media type it does not accept, or larger than its `maxBytes`. Its
 * message is the issue's, so `statusOf` gives 400 with the issue at the key.
 */
export const InvalidFile = exceptionOf({
	layer: ExceptionLayers.Property,
	name: "InvalidFile",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** Options of `fileOf` that are not valid: `types` not media types, or `maxBytes` not a size. */
export const InvalidFileOptions = exceptionOf({
	layer: ExceptionLayers.Schema,
	name: "InvalidFileOptions",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid options for the file property "${source}": ${reason}`,
});

/** `Url.with({ protocols })` got protocols that are not URL schemes, such as `"https"` without its colon. */
export const InvalidUrlOptions = exceptionOf({
	layer: ExceptionLayers.Schema,
	name: "InvalidUrlOptions",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid options for the URL property "${source}": ${reason}`,
});

/**
 * Options of `moneyOf` that are not valid: a currency that is not an ISO
 * 4217 code, bounds that are not integers of minor units, or bounds that no
 * amount meets.
 */
export const InvalidMoneyOptions = exceptionOf({
	layer: ExceptionLayers.Schema,
	name: "InvalidMoneyOptions",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid options for the money property "${source}": ${reason}`,
});

/**
 * A decimal string or an amount that `moneyFromDecimal` or `moneyToDecimal`
 * cannot take: not a plain decimal of the currency's decimals, or not a safe
 * integer of minor units. `details` holds the `value`, the `currency` and its `decimals`.
 */
export const InvalidMoneyAmount = exceptionOf({
	layer: ExceptionLayers.Property,
	name: "InvalidMoneyAmount",
	message: (
		{
			currency,
			decimals,
		}: {
			readonly value: unknown;
			readonly currency: string;
			readonly decimals: number;
		},
		source,
	) =>
		`"${source}" is not an amount of ${currency}: expected a plain decimal with at most ${decimals} decimals and an integer of minor units within the safe range.`,
});

markExported(
	InvalidFile,
	InvalidFileOptions,
	InvalidMoneyAmount,
	InvalidMoneyOptions,
	InvalidUrlOptions,
);
