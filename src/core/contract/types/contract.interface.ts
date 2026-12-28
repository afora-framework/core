import type {
	BlueprintInput,
	IBlueprint,
	IBlueprintCollection,
} from "../../blueprint/types/blueprint.interface";
import type { Kind } from "../../symbols/kind";
import type {
	ResponseBlueprint,
	ResponseOf,
	ResponseSetting,
	ResponseValue,
	UseCaseOutput,
} from "../../use-case/response";
import type { LiveDeclaration } from "../../use-case/types/live.interface";
import type {
	RouteDeclaration,
	RouteSettings,
} from "../../use-case/types/route.interface";
import type { AnyExceptionClass } from "../../use-case/use-case";

/**
 * What {@link contractOf} takes: the public part of a use case, what a caller
 * needs to call it and nothing it runs with. The same settings as
 * `useCaseOf`, checked the same way.
 */
export interface ContractSettings<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Route extends RouteSettings | undefined = undefined,
	Live extends LiveDeclaration | undefined = LiveDeclaration | undefined,
	Parts extends IBlueprintCollection | undefined = undefined,
> {
	/** The name of the use case, `useCaseName` of the class that implements it. */
	readonly name: string;
	/** The blueprint of the input. */
	readonly blueprint: IBlueprint<Input>;
	/** What the use case gives: an object blueprint, or a list (`listOf(Article)`). */
	readonly response: ResponseSetting<Output>;
	/** Where the use case is served over HTTP, as the `route` setting of `useCaseOf`. */
	readonly route?: Route;
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly deprecated?: boolean;
	/**
	 * A call repeated with the same key is answered once, as the `idempotent`
	 * setting of `useCaseOf`: `clientOf` sends a key with each call.
	 *
	 * @experimental
	 */
	readonly idempotent?: boolean;
	/**
	 * The use case takes the version of the entity it expects, as its input
	 * `version` or in the header If-Match, as the standard `update`, `delete`
	 * and `restore` of a versioned entity do; documentation only. The input
	 * needs the key `version`.
	 *
	 * @experimental
	 */
	readonly versioned?: boolean;
	/**
	 * The topics that change its answer, as the `live` setting of `useCaseOf`:
	 * a client made with a link follows it, `api.ListOrders.live(input)`.
	 *
	 * @experimental
	 */
	readonly live?: Live;
	/**
	 * What each part of an answer given in parts must be, as the `parts`
	 * setting of `useCaseOf`: a client reads them with
	 * `api.Name.parts(input)`.
	 *
	 * @experimental
	 */
	readonly parts?: IBlueprint<Exclude<Parts, undefined>>;
	/** The exceptions (made by `exceptionOf`) a caller should expect; documentation only. */
	readonly errors?: readonly AnyExceptionClass[];
}

/**
 * The route of a contract declared with `Route`: its method in lower case, as
 * `contractOf` stores it, and `undefined` without a route.
 */
export type ContractRouteOf<Route extends RouteSettings | undefined> =
	Route extends RouteSettings
		? Omit<Route, "method"> & {
				readonly method: Lowercase<Route["method"]>;
			}
		: undefined;

/**
 * The public part of a use case, made by {@link contractOf}: its name, the
 * blueprints of its input and response, its route and its documentation.
 * It runs nothing and holds no dependency, so a client can import it to call
 * the use case, and `implementationOf(contract, { dependencies, ... })` implements
 * it on the server.
 */
export interface UseCaseContract<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Route extends RouteDeclaration | undefined = RouteDeclaration | undefined,
> {
	readonly [Kind]: "contract";
	readonly name: string;
	readonly blueprint: IBlueprint<Input>;
	readonly response: ResponseBlueprint<Output>;
	/** Where it is served over HTTP, the method in lower case; `undefined` without a route. */
	readonly route: Route;
	readonly description: string | undefined;
	readonly tags: readonly string[];
	readonly deprecated: boolean;
	/** Whether a call repeated with the same key is answered once. */
	readonly idempotent: boolean;
	/** Whether it takes the version of the entity it expects (If-Match). */
	readonly versioned: boolean;
	/** The topics that change its answer; absent from a contract without `live`. */
	readonly live?: LiveDeclaration;
	readonly errors: readonly AnyExceptionClass[];
	// No `parts` here, so that a contract without it spreads into `useCaseOf`:
	// `contractOf` adds the key to the type of one that declares it.
}

/** Any contract, whatever its input, response and route. */
export type AnyContract = UseCaseContract<
	// biome-ignore lint/suspicious/noExplicitAny: any contract, whatever its input
	any,
	// biome-ignore lint/suspicious/noExplicitAny: any contract, whatever its response
	any,
	RouteDeclaration | undefined
>;

/** What a caller gives a use case of `Contract`: the input of its blueprint. */
export type ContractInput<Contract extends AnyContract> =
	Contract extends UseCaseContract<infer Input, UseCaseOutput, infer _Route>
		? BlueprintInput<Input>
		: never;

/** What a use case of `Contract` resolves with: the value of its response. */
export type ContractResponse<Contract extends AnyContract> =
	Contract extends // inferred from it, so it is read from the key. // The response of a contract intersected with its `live` or `parts` is not
	{ readonly live: LiveDeclaration } | { readonly parts: object }
		? ResponseOf<Contract["response"]>
		: Contract extends UseCaseContract<
					IBlueprintCollection,
					infer Output,
					infer _Route
				>
			? ResponseValue<Output>
			: never;

/** The HTTP method of `Contract`, in lower case; `undefined` without a route. */
export type ContractMethod<Contract extends AnyContract> =
	Contract["route"] extends { readonly method: infer Method }
		? Method
		: undefined;

/** The path of `Contract` (`"/todos/{id}"`); `undefined` without one. */
export type ContractPath<Contract extends AnyContract> =
	Contract["route"] extends { readonly path: infer Path extends string }
		? Path
		: undefined;
