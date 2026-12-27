import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { parseField } from "../parse/parse";
import { isScalarKey } from "./route";
import type { LiveDeclaration } from "./types/live.interface";
import type { RouteDeclaration } from "./types/route.interface";

/** Where a use case class holds its `live`: a symbol, as that of `limits`. */
const UseCaseLiveKey = Symbol("useCaseLive");

/** Gives `UseCase` its `live`, which a class that extends it keeps. @internal */
export function setUseCaseLive(UseCase: object, live: LiveDeclaration): void {
	Object.defineProperty(UseCase, UseCaseLiveKey, { value: live });
}

/** The `live` that `UseCase` was declared with, if any. @internal */
export const useCaseLiveOf = (UseCase: object): LiveDeclaration | undefined =>
	(UseCase as { readonly [UseCaseLiveKey]?: LiveDeclaration })[UseCaseLiveKey];

/** `{input.id}` in a topic. */
const PLACEHOLDER = /\{input\.([^{}./]+)\}/g;

/** What a use case with `live` is made of. */
interface LiveUseCase {
	readonly blueprint: AnyBlueprint;
	readonly route: RouteDeclaration | undefined;
	readonly idempotent: boolean;
}

/** Why a use case cannot be followed, whatever its topics. */
function notFollowed({ route, idempotent }: LiveUseCase): string | undefined {
	if (idempotent) {
		return "live is for a use case that only reads, and idempotent for one that writes.";
	}
	if (route !== undefined) {
		if (route.method !== "get") {
			return `live is for a use case that only reads: its route is a get, not a ${route.method}.`;
		}
		if (
			[route.headers, route.cookie, route.setCookie].some(
				(keys) => keys !== undefined && Object.keys(keys).length > 0,
			)
		) {
			return "live sends the input in the URL of a stream: the route takes no key from the headers or the cookies, and sets none.";
		}
	}
	return undefined;
}

/**
 * The frozen `live` of a use case, or the reason it is not valid. Whether a
 * command publishes to its topics is told by the validator of an
 * `afora.json`: here they may come from another application. @internal
 */
export function liveDeclarationOf(
	live: unknown,
	useCase: LiveUseCase,
): LiveDeclaration | string {
	const topics = (live as { readonly topics?: unknown } | null)?.topics;
	if (
		typeof live !== "object" ||
		live === null ||
		Object.keys(live).some((key) => key !== "topics") ||
		!Array.isArray(topics) ||
		topics.length === 0 ||
		new Set(topics).size !== topics.length
	) {
		return 'Expected live to be { topics: ["orders", ...] }, each topic once.';
	}
	for (const topic of topics as unknown[]) {
		if (
			typeof topic !== "string" ||
			topic.split("/").some((segment) => segment === "") ||
			/[{}*]/.test(topic.replaceAll(PLACEHOLDER, ""))
		) {
			return "Expected each of live.topics to be a topic with no empty segment and no pattern, in which only {input.<key>} is replaced.";
		}
		for (const [, key = ""] of topic.matchAll(PLACEHOLDER)) {
			const field = Object.hasOwn(useCase.blueprint.properties, key)
				? (useCase.blueprint.properties[key] as BlueprintField)
				: undefined;
			if (field === undefined || !isScalarKey(useCase.blueprint, key)) {
				return `live.topics names "input.${key}", which is not a scalar key of the input.`;
			}
			if (parseField(field, undefined, [key], "live").issues === undefined) {
				return `live.topics names "input.${key}", which may be absent: make the key required.`;
			}
		}
	}
	return (
		notFollowed(useCase) ??
		Object.freeze({ topics: Object.freeze([...(topics as string[])]) })
	);
}

/**
 * The topics of a live operation for `input`: its `live.topics`, with the
 * values the use case would get. An invalid input throws as the call does.
 */
export function liveTopicsOf(
	operation: {
		readonly input: AnyBlueprint;
		readonly live?: LiveDeclaration;
	},
	input: unknown,
): readonly string[] {
	const values = operation.input.parse(input) as Readonly<
		Record<string, unknown>
	>;
	const topics = (operation.live?.topics ?? []).map((topic) =>
		topic.replaceAll(PLACEHOLDER, (_, key: string) => String(values[key])),
	);
	return [...new Set(topics)];
}
