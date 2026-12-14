import { ExceptionLayers, exceptionOf, serviceOf } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";

/** What the service does: the interface a use case reads. */
export interface AforaTemplateClient {
	/** The value stored under `key`, or `undefined`. */
	get(key: string): Promise<string | undefined>;
	/** Stores `value` under `key`. */
	set(key: string, value: string): Promise<void>;
}

/**
 * The declaration a use case lists in its `dependencies`
 * (`dependencies: { store: AforaTemplate }`); an application gives its
 * value under the same name, in `services`.
 */
export const AforaTemplate = serviceOf<AforaTemplateClient>("aforaTemplate");

/** A key the service refuses. Of the layer `service`, as every error of a service. */
export const AforaTemplateInvalidKey = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "AforaTemplateInvalidKey",
	message: "A key is a non-empty string.",
});

/**
 * The options of the service: JSON, so an afora.json can hold them
 * (`"services": { "aforaTemplate": { "use": "aforaTemplate", "options": { ... } } }`).
 */
export interface AforaTemplateOptions {
	/** Put before every key. */
	readonly prefix?: string;
}

/** The implementation in memory. A real one calls the system it is a client of. */
function memoryClient(prefix: string): AforaTemplateClient {
	const values = new Map<string, string>();
	const keyOf = (key: string) => {
		if (typeof key !== "string" || key === "")
			throw new AforaTemplateInvalidKey({ source: "aforaTemplate" });
		return `${prefix}${key}`;
	};
	return {
		get: async (key) => values.get(keyOf(key)),
		set: async (key, value) => {
			values.set(keyOf(key), value);
		},
	};
}

/**
 * The builder of the factory: `aforaTemplateService` is the export the
 * `"afora"` field of package.json names. Made with `serviceFactoryOf`, so an
 * application describes the service as `{ use: "aforaTemplate", options }`
 * and extraction gives the same spec back.
 */
export function aforaTemplateService(options: AforaTemplateOptions = {}) {
	return serviceFactoryOf({
		name: "aforaTemplate",
		options,
		// Defaults are applied here, never merged into `options`.
		create: (_scope, { prefix = "" }): AforaTemplateClient =>
			memoryClient(prefix),
	});
}
