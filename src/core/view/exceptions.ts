import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/**
 * `viewOf` was given something it cannot make a view of: `field` is the field
 * of the view that is wrong, when one is, and `reason` says what.
 */
export const InvalidViewDeclaration = exceptionOf({
	layer: ExceptionLayers.Blueprint,
	name: "InvalidViewDeclaration",
	message: ({
		field,
		reason,
	}: {
		readonly field?: string;
		readonly reason: string;
	}) =>
		field === undefined
			? `The view cannot be declared: ${reason}`
			: `The field "${field}" of the view cannot be declared: ${reason}`,
});

/** A view was given a value that is not of what it was declared over, or a function of it gave what it cannot use. */
export const InvalidViewValue = exceptionOf({
	layer: ExceptionLayers.Blueprint,
	name: "InvalidViewValue",
	message: ({ reason }: { readonly reason: string }) =>
		`The view cannot be made: ${reason}`,
});
