import { ExceptionLayers, exceptionOf } from "@afora/core/client";

/**
 * `controllerOf` was given what it cannot use: settings that are not an
 * object, a binding without a contract, a client without a function under
 * the name of a binding, a name with no binding, or a view host that does
 * not give back an unmount function; `reason` says what.
 */
export const InvalidControllerDeclaration = exceptionOf({
	layer: ExceptionLayers.Interface,
	name: "InvalidControllerDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});
