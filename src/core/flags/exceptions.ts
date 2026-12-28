import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";
import type { Issue } from "../parse/types/parse.interface";

/** A flag that cannot be declared: its name, field or default. */
export const InvalidFlagDeclaration = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidFlagDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/** Rules that do not pass their flag, refused when they are saved. A 400. */
export const InvalidFlagRules = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidFlagRules",
	message: (_details: {
		readonly flag: string;
		readonly issues: readonly Issue[];
	}) => "The rules do not pass the flag.",
});
