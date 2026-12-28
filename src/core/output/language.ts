/**
 * One language of the localized fields of a response: `?lang=` and, with
 * `languages.negotiate`, `Accept-Language`.
 */
import { hasLocalized } from "../blueprint/has-localized";
import { inLanguage } from "../blueprint/in-language";
import { PROBLEM_MEDIA_TYPE } from "./problem";
import type {
	HttpOptions,
	HttpRequest,
	HttpResult,
} from "./types/http.interface";
import type { OperationDescriptor } from "./types/output.interface";

/** The query key that asks for one language. */
const KEY = "lang";

/** A well-formed language tag: a language and at most 7 other subtags. */
const TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,7}$/;

/** The longest tag read: the work and the `ETag` of an answer grow with it. */
const MAX_TAG = 35;

/** The most ranges and characters of an `Accept-Language` that are read. */
const MAX_RANGES = 20;
const MAX_HEADER = 1000;

const isTag = (tag: string): boolean => tag.length <= MAX_TAG && TAG.test(tag);

/** Why `languages` is not a valid option, naming it `where.languages`. */
export function languagesOptionIssue(
	languages: unknown,
	where: string,
): string | undefined {
	const valid =
		typeof languages === "object" &&
		languages !== null &&
		!Array.isArray(languages) &&
		Object.entries(languages).every(
			([key, value]) => key === "negotiate" && typeof value === "boolean",
		);
	return valid
		? undefined
		: `Expected ${where}.languages to be { negotiate?: boolean }.`;
}

/**
 * The tags of an `Accept-Language`, the preferred first: by weight, then as
 * written. What is not a tag (`*` too) or weighs nothing is left out.
 */
function rangesOf(header: string): string[] {
	const parts = header.slice(0, MAX_HEADER + 1).split(",");
	// A range the limit cuts short is not read.
	if (header.length > MAX_HEADER) parts.pop();
	return parts
		.slice(0, MAX_RANGES)
		.map((part) => {
			const [tag = "", ...parameters] = part.split(";");
			const weight = parameters
				.map((parameter) => parameter.trim())
				.find((parameter) => parameter.startsWith("q="));
			return {
				tag: tag.trim(),
				quality: weight === undefined ? 1 : Number(weight.slice(2)),
			};
		})
		.filter(({ tag, quality }) => isTag(tag) && quality > 0)
		.sort((one, other) => other.quality - one.quality)
		.map(({ tag }) => tag);
}

/** `request` without the key `lang` in its query, so the input never sees it. */
function withoutLang(request: HttpRequest): HttpRequest {
	const { [KEY]: _, ...query } = request.query();
	const { queryAll, form, bytes, variable } = request;
	return {
		param: (name) => request.param(name),
		query: () => query,
		header: (name) => request.header(name),
		text: () => request.text(),
		...(queryAll && { queryAll: queryAll.bind(request) }),
		...(form && { form: form.bind(request) }),
		...(bytes && { bytes: bytes.bind(request) }),
		...(variable && { variable: variable.bind(request) }),
		...(request.method !== undefined && { method: request.method }),
		...(request.takesStream && { takesStream: true as const }),
		signal: request.signal,
		native: request.native,
	};
}

/** `headers` with `Accept-Language` among what the answer varies by. */
function varying(
	headers: Readonly<Record<string, string>>,
): Record<string, string> {
	const next = { ...headers };
	const name =
		Object.keys(next).find((key) => key.toLowerCase() === "vary") ?? "vary";
	next[name] = next[name]
		? `${next[name]}, Accept-Language`
		: "Accept-Language";
	return next;
}

/** `result` with its body read in the languages of `ranges`. */
function answerIn(
	operation: OperationDescriptor,
	result: HttpResult,
	ranges: readonly string[],
): HttpResult {
	const { value, used } = inLanguage(
		operation.response,
		JSON.parse(result.body as string),
		ranges,
	);
	const headers: Record<string, string> = { ...result.headers };
	const declares = (name: string) =>
		Object.keys(headers).some((key) => key.toLowerCase() === name);
	if (used.length > 0 && !declares("content-language")) {
		headers["content-language"] = used.join(", ");
	}
	// The version stays first, so that `If-Match` takes the tag as it is.
	const { etag } = headers;
	if (etag !== undefined) {
		headers.etag = `${etag.slice(0, -1)};${ranges.join("+").toLowerCase()}"`;
	}
	return { ...result, headers, body: JSON.stringify(value) };
}

/**
 * `respond` with `?lang=` and `Accept-Language`, for an operation whose
 * response has a localized field; `respond` itself for any other. The answer
 * is read in the language after it was masked, and only when it is a success.
 * An input with a key `lang` keeps `?lang` for itself.
 */
export function inLanguagesOf<Trace extends { refused?: string }>(
	respond: (
		request: HttpRequest,
		tracing: Trace | undefined,
	) => Promise<HttpResult>,
	operation: OperationDescriptor,
	options: HttpOptions,
	problem: (body: unknown, status: number, request: HttpRequest) => HttpResult,
): typeof respond {
	const { response } = operation;
	if (!hasLocalized(response)) return respond;
	const asks = !Object.hasOwn(operation.input.properties, KEY);
	const negotiate = options.languages?.negotiate === true;
	return async (request, tracing) => {
		let ranges: readonly string[] | undefined;
		let inner = request;
		const query = asks ? request.query() : undefined;
		if (query && Object.hasOwn(query, KEY) && query[KEY] !== undefined) {
			const lang = query[KEY];
			if (!isTag(lang)) {
				if (tracing) tracing.refused = "InvalidLanguage";
				return problem(
					{
						type: "urn:afora:exception:InvalidLanguage",
						title: "InvalidLanguage",
						status: 400,
						detail: `"${KEY}" takes a language tag, as "en" or "pt-BR".`,
					},
					400,
					request,
				);
			}
			ranges = [lang];
			inner = withoutLang(request);
		} else if (negotiate) {
			const header = request.header("accept-language");
			const accepted = header === undefined ? [] : rangesOf(header);
			if (accepted.length > 0) ranges = accepted;
		}
		let result = await respond(inner, tracing);
		if (
			result.status >= 300 ||
			result.body === null ||
			result.headers["content-type"] === PROBLEM_MEDIA_TYPE
		) {
			return result;
		}
		if (ranges) result = answerIn(operation, result, ranges);
		return negotiate ? { ...result, headers: varying(result.headers) } : result;
	};
}
