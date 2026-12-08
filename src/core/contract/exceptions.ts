import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/**
 * `contractOf` was given what a use case cannot declare: no name, an input
 * that is not a blueprint, a response that is not a blueprint or a list, or a
 * `route`, `description`, `tags`, `deprecated` or `errors` that is not valid;
 * `reason` says what. `source` is the name of the contract.
 */
export const InvalidContractDeclaration = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidContractDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});
