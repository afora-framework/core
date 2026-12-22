import {
	AbstractDefineProperty,
	rejectionOf,
} from "../../core/property/define-property";
import type { AnyPropertyConstructor } from "../../core/property/types/property-collection.type";
import { isPublicHost } from "./public-host";

type Step = (this: AbstractDefineProperty<never>, value: string) => string;

/** The step of a property that declares no `afterHandle`. */
const NONE = (
	AbstractDefineProperty.prototype as unknown as { afterHandle: Step }
).afterHandle;

/**
 * The `afterHandle` of a property that takes only public hosts. One function
 * for all of them: the validators of codegen know it by it.
 * @internal
 */
export const checkPublicHost: Step = function (value) {
	if (!isPublicHost(value)) {
		throw rejectionOf(
			this.type.name,
			"private_host",
			"must have a public host",
		);
	}
	return value;
};

/** A subclass of `Property` that rejects, after its own steps, a host that is not public. */
export function publicHostsOf(
	Property: AnyPropertyConstructor,
): AnyPropertyConstructor {
	// biome-ignore lint/suspicious/noExplicitAny: extends whichever property it gets
	const Base = Property as new (value: any) => any;

	class Public extends Base {
		protected createDefinition(): AbstractDefineProperty<never> {
			const definition = super.createDefinition();
			const prototype = Object.getPrototypeOf(definition) as {
				afterHandle: Step;
			};
			const own = prototype.afterHandle;
			if (own === checkPublicHost) return definition;
			// A prototype of its own, so that the definition is no longer told
			// as one that only checks its schema.
			const checked = Object.create(prototype) as { afterHandle: Step };
			checked.afterHandle =
				own === NONE
					? checkPublicHost
					: function (value) {
							return checkPublicHost.call(this, own.call(this, value));
						};
			return Object.setPrototypeOf(definition, checked);
		}
	}

	Object.defineProperty(Public, "name", { value: Property.name });
	return Public as unknown as AnyPropertyConstructor;
}
