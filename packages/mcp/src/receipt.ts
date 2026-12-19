import {
	catalog,
	type ResolvedSpec,
	type Spec,
	type SpecIssue,
} from "@afora/codegen";
import { HTTP_SINKS, projectViewOfSpec } from "./project-view";
import type { TypecheckResult } from "./typecheck";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
const objects = (value: unknown): [string, Json][] =>
	isObject(value)
		? Object.entries(value).filter((entry): entry is [string, Json] =>
				isObject(entry[1]),
			)
		: [];

/** One operation an output serves, as the spec declares it. */
interface ReceiptRoute {
	readonly operation: string;
	/** The output that serves it, when the spec has more than one. */
	readonly output?: string;
	/** The method, path and status, for an output whose sink is an HTTP one. */
	readonly method?: string;
	readonly path?: string;
	readonly status?: number;
	/** As `afora_project` gives it: `public`, `open` (nothing declared), `authenticated` or its scopes. */
	readonly access: string;
	/** The key that holds who owns the entity, when the standard use case takes `owner`. */
	readonly owner?: string;
}

/**
 * What a write with `generate: true` left in place: what the spec declares,
 * read from it, and what to do next. It says nothing of what was not
 * declared, nor of how the code behaves.
 */
export interface Receipt {
	readonly routes?: readonly ReceiptRoute[];
	/** Whether each command declares `transaction: true`. */
	readonly transaction?: Readonly<Record<string, boolean>>;
	/** What is declared to be a 409: the unique keys of stored entities, and the exceptions `statuses` gives one. */
	readonly conflicts?: {
		readonly unique: readonly string[];
		readonly exceptions: readonly string[];
	};
	/** The sensitive keys of entities, records and blueprints. */
	readonly masked?: readonly string[];
	/** The warnings that remain, as `code at path`; their messages are in `warnings`. */
	readonly warnings?: readonly string[];
	/** What `afora_project` notes of the outputs, when it notes something. */
	readonly notes?: readonly string[];
	/** `"done"`, or the one next step. */
	readonly next: string;
}

/** What a write with `generate: true` did, as far as the receipt needs it. */
export interface WriteOutcome {
	readonly written: boolean;
	/** Whether the spec, and the specs that extend it, have no issue. */
	readonly valid: boolean;
	/** What was generated; absent when no code was. */
	readonly generated?: {
		readonly spec: Spec;
		/** What `spec` extends, loaded. */
		readonly extended: Readonly<Record<string, ResolvedSpec>>;
		readonly warnings: readonly SpecIssue[];
		readonly typecheck: TypecheckResult;
	};
}

/** The collections the receipt reads, which a spec inherits by name. */
const INHERITED = [
	"properties",
	"blueprints",
	"entities",
	"records",
	"repositories",
	"useCases",
	"commands",
] as const;

/** `spec` with the declarations it inherits beside its own, its own first. */
function withInherited(
	spec: Spec,
	extended: Readonly<Record<string, ResolvedSpec>>,
): Json {
	const merged: Json = { ...(spec as unknown as Json) };
	for (const resolved of Object.values(extended)) {
		const base = withInherited(resolved.spec, resolved.extends ?? {});
		for (const key of INHERITED) {
			if (!isObject(base[key])) continue;
			merged[key] = {
				...base[key],
				...(isObject(merged[key]) ? merged[key] : {}),
			};
		}
	}
	return merged;
}

/** The type a field names and whether it is a list, for a field that names one. */
function typeOf(field: unknown): { type: string; list: boolean } | undefined {
	const text = typeof field === "string" ? field : undefined;
	const type = text ?? (isObject(field) ? field.type : undefined);
	if (typeof type !== "string") return undefined;
	return {
		type: type.replace(/\?$/, "").replace(/\[\]$/, ""),
		list:
			/\[\]\??$/.test(type) ||
			(isObject(field) && field.list !== undefined && field.list !== false),
	};
}

/** Whether `field` names a Std property with the flag, through the declared properties it is based on. */
function flagged(
	field: unknown,
	flag: "unique" | "sensitive",
	properties: Json,
): boolean {
	const named = typeOf(field);
	if (!named || (flag === "unique" && named.list)) return false;
	let { type } = named;
	const seen = new Set<string>();
	while (!seen.has(type)) {
		seen.add(type);
		const declared = Object.hasOwn(properties, type)
			? properties[type]
			: undefined;
		if (!isObject(declared) || typeof declared.base !== "string") break;
		type = declared.base;
	}
	return STD_PROPERTIES.get(type)?.[flag] === true;
}

const STD_PROPERTIES = new Map(
	catalog().properties.map((property) => [property.name, property]),
);
const PLUGINS = new Map(
	catalog().recordPlugins.map((plugin) => [plugin.name, plugin]),
);

/** The keys of a declaration with the flag: listed, by their property or by a plugin. */
function keysWith(
	declaration: Json,
	flag: "unique" | "sensitive",
	properties: Json,
): string[] {
	const keys = new Set(strings(declaration[flag]));
	const visit = (fields: unknown, prefix: string) => {
		if (!isObject(fields)) return;
		for (const [key, field] of Object.entries(fields)) {
			if (flagged(field, flag, properties)) keys.add(prefix + key);
			// A blueprint declared in place; a unique key is one of the entity's own.
			if (flag === "sensitive" && isObject(field)) {
				visit(field.fields, `${prefix}${key}.`);
				for (const [, variant] of objects(field.variants))
					visit(variant.fields, `${prefix}${key}.`);
			}
		}
	};
	visit(declaration.fields, "");
	for (const plugin of strings(declaration.plugins)) {
		for (const key of PLUGINS.get(plugin)?.[flag] ?? []) keys.add(key);
	}
	return [...keys];
}

/** The one next step of a write, `"done"` when there is none. */
function nextOf({ written, valid, generated }: WriteOutcome): string {
	if (!written) return "Fix the issues and write again: nothing was written.";
	if (!generated) {
		return "The spec was written and no code was generated: fix what `generation` says, then call afora_generate.";
	}
	if (!valid) {
		return "Fix the issues: they are in the specs that extend this one.";
	}
	const { typecheck } = generated;
	if (!typecheck.ran) {
		return `Type-check the project, which was not done here: ${typecheck.reason}`;
	}
	if (typecheck.diagnostics.length > 0) {
		return "Fix the spec for the diagnostics in generation.typecheck, then write again.";
	}
	if (typecheck.otherErrors > 0) {
		return `Run tsc in the project: it reports ${typecheck.otherErrors} error(s) outside the generated files.`;
	}
	return "done";
}

/** The operations the outputs of `view` serve, with what the spec declares of each. */
function routesOf(spec: Json, view: ReturnType<typeof projectViewOfSpec>) {
	const commands = isObject(spec.commands) ? spec.commands : {};
	const useCases = isObject(spec.useCases) ? spec.useCases : {};
	const ownerOf = (id: string): { owner?: string } => {
		const [command, operation] = id.split(".") as [string, string];
		const held = isObject(commands[command])
			? commands[command].useCases
			: undefined;
		const named = isObject(held) ? held[operation] : undefined;
		const useCase = typeof named === "string" ? useCases[named] : named;
		const options = isObject(useCase) ? useCase.options : undefined;
		const owner = isObject(options) ? options.owner : undefined;
		if (!isObject(owner)) return {};
		// Without `key`, the key of the `ownable` plugin.
		return { owner: typeof owner.key === "string" ? owner.key : "ownerId" };
	};
	return view.outputs.flatMap((output) => {
		const http = output.sink !== undefined && HTTP_SINKS.includes(output.sink);
		return output.routes.map(
			(route): ReceiptRoute => ({
				operation: route.operation,
				...(view.outputs.length > 1 ? { output: output.name } : {}),
				...(http
					? {
							method: route.method.toUpperCase(),
							path: route.path,
							status: route.status,
						}
					: {}),
				access: route.access,
				...ownerOf(route.operation),
			}),
		);
	});
}

/**
 * The receipt of a write with `generate: true`: the routes, owners,
 * transactions, conflicts and masked keys the spec declares, the warnings
 * that remain and the next step. Only `next` when no code was generated.
 */
export function receiptOf(outcome: WriteOutcome): Receipt {
	const next = nextOf(outcome);
	if (!outcome.generated) return { next };
	const { extended, warnings } = outcome.generated;
	const own = outcome.generated.spec as unknown as Json;
	const spec = withInherited(outcome.generated.spec, extended);
	const outputs = objects(spec.outputs).map(([, output]) => output);
	// An inherited command counts when an output of this spec serves it.
	const served = new Set(outputs.flatMap((output) => strings(output.commands)));
	const commands = objects(spec.commands).filter(
		([name]) =>
			served.has(name) ||
			(isObject(own.commands) && Object.hasOwn(own.commands, name)),
	);
	const view = projectViewOfSpec({
		...spec,
		commands: Object.fromEntries(commands),
	} as unknown as Spec);
	const properties = isObject(spec.properties) ? spec.properties : {};
	const stored = new Set(
		objects(spec.repositories).map(([, repository]) => repository.entity),
	);
	const statuses = outputs.flatMap((output) =>
		isObject(output.statuses) ? Object.entries(output.statuses) : [],
	);
	// The repository refuses a duplicate with this exception, a 409 unless an output says otherwise.
	const remapped = statuses.some(
		([name, status]) => name === "RepositoryUniqueViolation" && status !== 409,
	);
	const unique = remapped
		? []
		: objects(spec.entities)
				.filter(([name]) => stored.has(name))
				.flatMap(([name, entity]) =>
					keysWith(entity, "unique", properties).map((key) => `${name}.${key}`),
				);
	const exceptions = [
		...new Set(
			statuses.filter(([, status]) => status === 409).map(([name]) => name),
		),
	];
	const masked = [spec.entities, spec.records, spec.blueprints].flatMap(
		(collection) =>
			objects(collection).flatMap(([name, declaration]) =>
				keysWith(declaration, "sensitive", properties).map(
					(key) => `${name}.${key}`,
				),
			),
	);
	return {
		routes: routesOf(spec, view),
		transaction: Object.fromEntries(
			commands.map(([name, command]) => [name, command.transaction === true]),
		),
		conflicts: { unique, exceptions },
		masked,
		warnings: warnings.map(
			(warning) => `${warning.code} at ${warning.path.join(".")}`,
		),
		...(view.notes.length > 0 ? { notes: view.notes } : {}),
		next,
	};
}
