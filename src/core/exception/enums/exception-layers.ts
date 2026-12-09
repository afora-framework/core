/**
 * The layers of the application an exception was raised or passed through.
 * The set is closed: only afora's own layers, and a package cannot declare
 * one of its own. A value is a string literal (`"use-case"`), so a layer read
 * from JSON or a test is typed as the layer it is.
 */
export const ExceptionLayers = {
	Schema: "schema",
	Property: "property",
	Blueprint: "blueprint",
	Record: "record",
	Entity: "entity",
	UseCase: "use-case",
	Repository: "repository",
	/** The variables of the environment, as `environmentOf` reads them. */
	Environment: "environment",
	Event: "event",
	Command: "command",
	/** The declarations of an application, as `applicationOf` gathers them. */
	Application: "application",
	/** Any way out of the application: HTTP, STDIO, a queue, ... */
	Output: "output",
	/** What happens while an interface runs: a page outside its router, a hook outside its provider, an invalid route parameter. */
	Interface: "interface",
	/** A service the application calls that is not its own storage: a geocoder, a payment gateway, a mail provider. */
	Service: "service",
} as const;

/** One of the layers of `ExceptionLayers`. */
export type ExceptionLayers =
	(typeof ExceptionLayers)[keyof typeof ExceptionLayers];
