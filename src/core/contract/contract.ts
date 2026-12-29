import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import type {
	AnyBlueprint,
	IBlueprint,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isDeclaredException } from "../exception/exception";
import { Kind } from "../symbols/kind";
import { idempotentSettingOf } from "../use-case/idempotent";
import { liveDeclarationOf } from "../use-case/live";
import { partsDeclarationOf } from "../use-case/parts-declaration";
import type { AnyUseCaseResponse, UseCaseOutput } from "../use-case/response";
import { routeDeclarationOf } from "../use-case/route";
import type { LiveDeclaration } from "../use-case/types/live.interface";
import type {
	RouteDeclaration,
	RouteSettings,
} from "../use-case/types/route.interface";
import { InvalidContractDeclaration } from "./exceptions";
import type {
	AnyContract,
	ContractRouteOf,
	ContractSettings,
	UseCaseContract,
} from "./types/contract.interface";

/**
 * The contract of a use case: its `name`, the `blueprint` of its input, its
 * `response` blueprint or list, its `route` and its documentation
 * (`description`, `tags`, `deprecated`, `errors`), checked as `useCaseOf`
 * checks them and frozen, the method of the route in lower case. It holds no
 * dependency and runs nothing, so a client imports it (from
 * `@afora/core/client`) to call the use case without the code of the server;
 * the server implements it with `implementationOf(contract, { dependencies, ... })`,
 * a use case that is served, documented and generated as one declared inline.
 *
 * @throws {@link InvalidContractDeclaration} when the name or the blueprints are missing or of the wrong kind, or a setting is not valid.
 *
 * @example
 * ```ts
 * import { blueprintOf, contractOf } from "@afora/core/client";
 *
 * export const Greet = contractOf({
 * 	name: "Greet",
 * 	route: { method: "post", path: "/greet" },
 * 	blueprint: blueprintOf((ctx) => ({ name: ctx.text })),
 * 	response: blueprintOf((ctx) => ({ message: ctx.string })),
 * });
 *
 * Greet.route.method; // "post"
 * ```
 */
export function contractOf<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	const Route extends RouteSettings | undefined = undefined,
	const Live extends LiveDeclaration | undefined = undefined,
	Parts extends IBlueprintCollection | undefined = undefined,
>(
	settings: ContractSettings<Input, Output, Route, Live, Parts>,
): UseCaseContract<Input, Output, ContractRouteOf<Route>> &
	(Live extends LiveDeclaration ? { readonly live: Live } : unknown) &
	([Parts] extends [IBlueprintCollection]
		? { readonly parts: IBlueprint<Parts> }
		: unknown) {
	if (typeof settings !== "object" || settings === null) {
		throw new InvalidContractDeclaration({
			source: "contractOf",
			details: { reason: "Expected the settings of a contract." },
		});
	}
	const { name, blueprint, response, description } = settings;
	const { deprecated = false, tags = [], errors = [] } = settings;
	if (
		typeof name !== "string" ||
		!name.trim() ||
		!isBlueprint(blueprint) ||
		(blueprint as AnyBlueprint).optional ||
		!isResponse(response)
	) {
		throw new InvalidContractDeclaration({
			source: typeof name === "string" && name ? name : "contractOf",
			details: {
				reason:
					"Expected a name, an input blueprint and a response blueprint or list.",
			},
		});
	}
	const invalid = (reason: string): never => {
		throw new InvalidContractDeclaration({
			source: name,
			details: { reason },
		});
	};
	for (const key of Object.keys(settings)) {
		if (!SETTINGS.includes(key)) {
			invalid(
				`A contract has no setting "${key}": dependencies, context, access and steps belong to the use case that implements it.`,
			);
		}
	}
	if (description !== undefined && typeof description !== "string") {
		invalid("Expected description to be a string.");
	}
	if (typeof deprecated !== "boolean") {
		invalid("Expected deprecated to be a boolean.");
	}
	if (
		!Array.isArray(tags) ||
		tags.some((tag) => typeof tag !== "string" || tag === "") ||
		new Set(tags).size !== tags.length
	) {
		invalid("Expected tags to be distinct, non-empty strings.");
	}
	if (
		!Array.isArray(errors) ||
		!errors.every(isDeclaredException) ||
		new Set(errors).size !== errors.length
	) {
		invalid("Expected errors to be distinct classes made by exceptionOf.");
	}
	let route: unknown;
	if (settings.route !== undefined) {
		const declared = routeDeclarationOf(
			settings.route,
			blueprint as AnyBlueprint,
			response,
		);
		route = typeof declared === "string" ? invalid(declared) : declared;
	}
	const idempotent = idempotentSettingOf(
		settings.idempotent,
		route as RouteDeclaration | undefined,
	);
	if (typeof idempotent === "string") invalid(idempotent);
	const { versioned = false } = settings;
	if (typeof versioned !== "boolean") {
		invalid("Expected versioned to be a boolean.");
	}
	if (
		versioned &&
		!Object.hasOwn((blueprint as AnyBlueprint).properties, "version")
	) {
		invalid(
			"A versioned contract takes the version it expects: its input needs the key version.",
		);
	}
	let live: LiveDeclaration | undefined;
	if (settings.live !== undefined) {
		const declared = liveDeclarationOf(settings.live, {
			blueprint: blueprint as AnyBlueprint,
			route: route as RouteDeclaration | undefined,
			idempotent: idempotent as boolean,
		});
		live = typeof declared === "string" ? invalid(declared) : declared;
	}
	const parts = partsDeclarationOf(settings.parts, {
		steps: undefined,
		idempotent: idempotent as boolean,
		live,
		route: route as RouteDeclaration | undefined,
	});
	if (typeof parts === "string") invalid(parts);
	const contract = {
		name,
		blueprint,
		response,
		route,
		description,
		tags: Object.freeze([...tags]),
		deprecated,
		idempotent,
		versioned,
		...(live === undefined ? {} : { live }),
		...(parts === undefined ? {} : { parts }),
		errors: Object.freeze([...errors]),
	};
	// Not enumerable: a copy (`{ ...contract }`) is the inline settings of
	// `useCaseOf`, not a contract.
	Object.defineProperty(contract, Kind, { value: "contract" });
	Object.freeze(contract);
	return contract as never;
}

/** The settings `contractOf` takes. */
const SETTINGS = [
	"name",
	"blueprint",
	"response",
	"route",
	"description",
	"tags",
	"deprecated",
	"idempotent",
	"versioned",
	"live",
	"parts",
	"errors",
];

/** Whether `value` can be the `response` of a use case: a non-optional object blueprint or list. */
function isResponse(value: unknown): value is AnyUseCaseResponse {
	return (
		(isBlueprint(value) || isBlueprintList(value)) &&
		(value as { optional: boolean }).optional === false
	);
}

/** Whether `value` is a contract made by {@link contractOf}. */
export function isContract(value: unknown): value is AnyContract {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "contract"
	);
}
