import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/** A flag that cannot be declared: its name, field or default. */
export const InvalidFlagDeclaration = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidFlagDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});
