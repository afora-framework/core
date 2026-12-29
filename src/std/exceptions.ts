import { ExceptionLayers } from "../core/exception/enums/exception-layers";
import { exceptionOf } from "../core/exception/exception";

/**
 * A declaration of localized fields that cannot be made: `localizedPluginOf`
 * got a tag that is not a BCP 47 one in its canonical case, a language twice,
 * or a fallback that names an undeclared language or makes a cycle, or
 * `localizedOf` got what is not a property of one value. `reason` says which.
 */
export const InvalidLanguages = exceptionOf({
	layer: ExceptionLayers.Blueprint,
	name: "InvalidLanguages",
	message: ({ reason }: { readonly reason: string }) =>
		`Invalid declaration of localized fields: ${reason}.`,
});
