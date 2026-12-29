import * as core from "@afora/core";
import { catalog } from "./catalog";
import { checkImport, isImportObject } from "./provider";
import { issue } from "./scope";
import { isServiceMethods } from "./service-methods";
import { isIdentifier, isObject } from "./spec/field";
import type {
	EventPolicyCatalogEntry,
	ServiceCatalogEntry,
	SpecIssue,
} from "./spec/types";

/** Where the generated code imports a built-in policy from, when it is not `@afora/core`. */
export const POLICY_MODULES: ReadonlyMap<string, string> = new Map([
	["outboxEvents", "@afora/core/experimental"],
]);

/** An event policy of the catalog: built in, or supplied to codegen. */
export interface PolicyEntry {
	readonly name: string;
	/** Where an external one comes from; absent for the built-in ones. */
	readonly external?: EventPolicyCatalogEntry;
}

/** Every event policy a command may name, by name: `StdEventPolicies` and the supplied ones. */
export function policyEntries(
	supplied: readonly EventPolicyCatalogEntry[],
): ReadonlyMap<string, PolicyEntry> {
	const entries = new Map<string, PolicyEntry>();
	for (const policy of catalog().policies) {
		entries.set(policy.name, { name: policy.name });
	}
	for (const entry of supplied) {
		entries.set(entry.name, { name: entry.name, external: entry });
	}
	return entries;
}

/** Problems of the event policy catalog given to codegen itself. */
export function checkPolicyCatalog(
	supplied: readonly EventPolicyCatalogEntry[],
	issues: SpecIssue[],
): void {
	const builtin = new Set(catalog().policies.map((policy) => policy.name));
	const seen = new Set(builtin);
	for (const [index, entry] of supplied.entries()) {
		const bad = (message: string) =>
			issues.push(
				issue([], "invalid_policy_catalog", `policies[${index}]: ${message}`),
			);
		if (!isObject(entry)) {
			bad("an entry is { name, module, export }.");
			continue;
		}
		if (typeof entry.name !== "string" || !isIdentifier(entry.name)) {
			bad('"name" must be an identifier.');
		} else if (seen.has(entry.name)) {
			bad(
				`"${entry.name}" is ${builtin.has(entry.name) ? "built in" : "listed twice"}.`,
			);
		} else seen.add(entry.name);
		if (typeof entry.module !== "string" || entry.module === "") {
			bad(
				'"module" must be a package or a path relative to the output directory.',
			);
		}
		if (typeof entry.export !== "string" || !isIdentifier(entry.export)) {
			bad('"export" must be the name of the factory.');
		}
	}
}

/** Checks the top-level `publishers`: imports of publishers written by hand, by identifier key. */
export function checkPublishers(value: unknown, issues: SpecIssue[]): void {
	if (value === undefined) return;
	if (!isObject(value)) {
		issues.push(
			issue(
				["publishers"],
				"invalid_publishers",
				'"publishers" is an object of publishers by key: { "realtime": { "import": "./realtime.ts#hub" } }.',
			),
		);
		return;
	}
	for (const [key, publisher] of Object.entries(value)) {
		const path = ["publishers", key];
		if (!isIdentifier(key)) {
			issues.push(
				issue(
					path,
					"invalid_name",
					`"${key}" is not a valid publisher key: use an identifier.`,
				),
			);
		}
		if (isImportObject(publisher)) checkImport(publisher, path, issues);
		else {
			issues.push(
				issue(
					path,
					"invalid_import",
					'A publisher is written by hand: { "import": "./realtime.ts#hub" }.',
				),
			);
		}
	}
}

/** Problems of the service catalog given to codegen itself (`--services`). */
export function checkServiceCatalog(
	supplied: readonly ServiceCatalogEntry[],
	issues: SpecIssue[],
): void {
	const seen = new Set<string>();
	for (const [index, entry] of supplied.entries()) {
		const bad = (message: string) =>
			issues.push(
				issue([], "invalid_service_catalog", `services[${index}]: ${message}`),
			);
		if (!isObject(entry)) {
			bad("an entry is { name, module, export, description?, options? }.");
			continue;
		}
		if (typeof entry.name !== "string" || !isIdentifier(entry.name)) {
			bad('"name" must be an identifier.');
		} else if (seen.has(entry.name)) {
			bad(`"${entry.name}" is listed twice.`);
		} else seen.add(entry.name);
		if (typeof entry.module !== "string" || entry.module === "") {
			bad(
				'"module" must be a package or a path relative to the output directory.',
			);
		}
		if (typeof entry.export !== "string" || !isIdentifier(entry.export)) {
			bad('"export" must be the name of the builder.');
		}
		if (
			entry.description !== undefined &&
			typeof entry.description !== "string"
		) {
			bad('"description" must be a string.');
		}
		if (entry.options !== undefined) {
			if (!isObject(entry.options) || !isJsonSchema(entry.options)) {
				bad(
					'"options" must be the JSON Schema (draft 2020-12) of the options, an object.',
				);
			}
		}
		if (entry.methods !== undefined && !isServiceMethods(entry.methods)) {
			bad(
				'"methods" must give, by name, how many arguments each method takes: { "send": 1, "put": [2, 3] }.',
			);
		}
	}
}

/**
 * Checks the top-level `services`: the factories of the services of the
 * application (`applicationOf({ services })`) by identifier name, each
 * written by hand (`{ "import": ... }`) or built by a builder of the
 * catalog (`{ "use": name, "options": {...} }`), whose options are JSON and
 * fit the schema of its entry. A name of a declaration cannot be a service:
 * a use case names either in its `dependencies`.
 */
export function checkServices(
	value: unknown,
	declared: (name: string) => boolean,
	catalog: readonly ServiceCatalogEntry[],
	issues: SpecIssue[],
): void {
	if (value === undefined) return;
	if (!isObject(value)) {
		issues.push(
			issue(
				["services"],
				"invalid_services",
				'"services" is an object of service factories by name: { "cache": { "import": "./services.ts#cache" } } or { "mail": { "use": "smtpMail" } }.',
			),
		);
		return;
	}
	const known = new Map(
		catalog
			.filter((entry) => isObject(entry) && typeof entry.name === "string")
			.map((entry) => [entry.name, entry]),
	);
	for (const [key, service] of Object.entries(value)) {
		const path = ["services", key];
		if (!isIdentifier(key)) {
			issues.push(
				issue(
					path,
					"invalid_name",
					`"${key}" is not a valid service name: use an identifier.`,
				),
			);
		} else if (key === "Logger") {
			issues.push(
				issue(
					path,
					"invalid_name",
					'"Logger" is the logger of the core, which a dependency names as "Logger": give the service another name.',
				),
			);
		} else if (declared(key)) {
			issues.push(
				issue(
					path,
					"duplicate_name",
					`"${key}" is also the name of a declaration; a service needs a name of its own.`,
				),
			);
		}
		if (isObject(service) && Object.hasOwn(service, "use")) {
			if (Object.hasOwn(service, "import")) {
				issues.push(
					issue(
						path,
						"invalid_service",
						'A service is either written by hand ({ "import": ... }) or built by the catalog ({ "use": ... }), not both.',
					),
				);
				continue;
			}
			checkServiceUse(service, path, known, issues);
		} else if (isImportObject(service))
			checkServiceImport(service, path, issues);
		else {
			issues.push(
				issue(
					path,
					"invalid_import",
					'A service is made by a factory written by hand, { "import": "./services.ts#cache" }, or by a builder of the catalog, { "use": "smtpMail", "options": {...} }.',
				),
			);
		}
	}
}

/** `{ "import": ..., "methods": {...} }` at `path`: any other key is refused with the import. */
function checkServiceImport(
	service: Readonly<Record<string, unknown>>,
	path: readonly (string | number)[],
	issues: SpecIssue[],
): void {
	const { methods, ...rest } = service;
	checkImport(rest, path, issues);
	if (methods !== undefined && !isServiceMethods(methods)) {
		issues.push(
			issue(
				path,
				"invalid_service",
				'"methods" gives, by method name, how many arguments it takes: a count or [fewest, most], as { "index": 1, "remove": [1, 2] }.',
			),
		);
	}
}

/** `{ "use": name, "options": {...} }` at `path`: a builder of the catalog and options that fit it. */
function checkServiceUse(
	service: Record<string, unknown>,
	path: readonly (string | number)[],
	known: ReadonlyMap<string, ServiceCatalogEntry>,
	issues: SpecIssue[],
): void {
	for (const key of Object.keys(service)) {
		if (key !== "use" && key !== "options") {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not a key of a service of the catalog: { "use": name, "options": {...} }.`,
				),
			);
		}
	}
	const { use, options } = service;
	const entry = typeof use === "string" ? known.get(use) : undefined;
	if (entry === undefined) {
		const names = [...known.keys()];
		issues.push(
			issue(
				[...path, "use"],
				"unknown_service",
				`${typeof use === "string" ? `"${use}"` : "The service"} is not a service of the catalog. ${names.length > 0 ? `Known: ${names.join(", ")}; others` : "Services"} are given to codegen (--services).`,
				{ name: use, among: names },
			),
		);
		return;
	}
	if (options !== undefined && (!isObject(options) || !isJson(options))) {
		issues.push(
			issue(
				[...path, "options"],
				"invalid_service_options",
				'"options" is a JSON object.',
			),
		);
		return;
	}
	if (!isObject(entry.options) || !isJsonSchema(entry.options)) return;
	// Left out, the options are `{}`: the schema still applies (its `required`).
	for (const found of core.jsonSchemaIssues(entry.options, options ?? {}, {
		source: entry.name,
	})) {
		const at = found.path.map(String);
		issues.push(
			issue(
				[...path, "options", ...at],
				"invalid_service_options",
				`${at.length > 0 ? at.join(".") : "The options"} ${found.message} (the options of "${entry.name}").`,
			),
		);
	}
}

export function isJson(value: unknown): boolean {
	if (value === null) return true;
	if (typeof value === "string" || typeof value === "boolean") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (Array.isArray(value)) return value.every(isJson);
	if (isObject(value)) return Object.values(value).every(isJson);
	return false;
}

/** Whether `schema` is a JSON Schema (draft 2020-12), as `jsonOf` takes one. */
export function isJsonSchema(schema: unknown): boolean {
	try {
		core.jsonSchemaIssues(schema, {});
		return true;
	} catch {
		return false;
	}
}

/**
 * Checks `{ "policy": name, "options": {...} }` at `path`: a policy of the
 * catalog with JSON options. A built-in policy is made with its options, so
 * what `eventPolicyOf` would throw is an issue here; its `publisher` must be
 * a key of `publishers`. External ones are only checked as JSON.
 */
export function checkEventPolicy(
	value: Record<string, unknown>,
	path: readonly (string | number)[],
	policies: ReadonlyMap<string, PolicyEntry>,
	publisherKeys: ReadonlySet<string>,
	issues: SpecIssue[],
): void {
	for (const key of Object.keys(value)) {
		if (key !== "policy" && key !== "options") {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not a key of an event policy: { "policy": name, "options": {...} }.`,
				),
			);
		}
	}
	const { policy: name, options } = value;
	const entry =
		typeof name === "string" && policies.has(name)
			? (policies.get(name) as PolicyEntry)
			: undefined;
	if (!entry) {
		issues.push(
			issue(
				[...path, "policy"],
				"unknown_event_policy",
				`${typeof name === "string" ? `"${name}"` : "The policy"} is not an event policy of the catalog. Known: ${[...policies.keys()].join(", ")}; others are given to codegen (--policies).`,
			),
		);
		return;
	}
	if (options !== undefined && (!isObject(options) || !isJson(options))) {
		issues.push(
			issue(
				[...path, "options"],
				"invalid_event_policy_options",
				'"options" is a JSON object.',
			),
		);
		return;
	}
	if (entry.external) return;
	try {
		core.StdEventPolicies.resolve(
			entry.name,
			options as core.EventPolicyOptions | undefined,
		);
	} catch (error) {
		issues.push(
			issue(
				[...path, "options"],
				"invalid_event_policy_options",
				(error as { details?: { reason?: string } }).details?.reason ??
					String(error),
			),
		);
		return;
	}
	const publisher = (options as { publisher?: unknown } | undefined)?.publisher;
	if (typeof publisher === "string" && !publisherKeys.has(publisher)) {
		issues.push(
			issue(
				[...path, "options", "publisher"],
				"unknown_publisher",
				`"${publisher}" is not a key of "publishers". Declare it: "publishers": { "${publisher}": { "import": "./realtime.ts#hub" } }.`,
			),
		);
	}
}
