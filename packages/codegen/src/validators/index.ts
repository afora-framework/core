import * as core from "@afora/core";
import { completeSpec } from "../complete";
import { BANNER, type GeneratedFile, InvalidSpecError } from "../generate";
import { parseField, parseFields } from "../model";
import { normalizeComplete } from "../normalize";
import { scopeOf } from "../scope";
import { isObject } from "../spec/field";
import {
	type CodegenOptions,
	DEFAULT_OUTPUT_DIR,
	type ResolvedSpec,
	type Spec,
	type SpecIssue,
} from "../spec/types";
import { issuesOfComplete } from "../validate";
import { DeclarationBuilder, Unbuildable } from "./build";
import { keyOf, type Planned, plan, Unplannable } from "./plan";
import { RUNTIME_SOURCE } from "./runtime-source";

/** What `generateValidators` writes, and what it could not. */
export interface ValidatorsResult {
	/** The runtime, a module per validator and an index, under the directory. */
	readonly files: readonly GeneratedFile[];
	/** The name of each validator written, in order. */
	readonly validators: readonly string[];
	/**
	 * Each declaration no validator was written for, and why (an opaque
	 * property, a field holding a record...): none is left out without one.
	 */
	readonly issues: readonly SpecIssue[];
}

export interface ValidatorsOptions extends CodegenOptions {
	/** Where the files go, relative to the spec. `<output.dir>/validators` by default. */
	readonly dir?: string;
}

/** The file name of a validator: `UserJson` is `user-json`. */
function validatorFileOf(name: string): string {
	return name
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
		.toLowerCase();
}

/** The file names the runtime and the index take. */
const RESERVED_FILES = new Set(["runtime", "index"]);

interface Target {
	readonly name: string;
	readonly path: readonly (string | number)[];
	readonly doc: string;
	readonly make: () => unknown;
}

/**
 * Writes, for each property, blueprint, record and entity a spec declares,
 * a validator that parses a value as `@afora/core` does (the same value, or
 * the same issues), without loading it or TypeBox: a module per validator,
 * named after it, beside a small runtime (`runtime.ts`) and an index. A
 * property or blueprint has a validator of its name; a record or an entity
 * one of what its `toJSON` gives (`recordJsonOf`), named `<Name>Json`. Each
 * validator has `safeParse` and `~standard` (Standard Schema V1, vendor
 * `"afora"`). What cannot have one (an opaque property, a field holding a
 * record, a schema with a keyword the runtime does not check) is in
 * `issues`, and nothing is written for it.
 *
 * @throws {@link InvalidSpecError} when the spec does not validate.
 */
export function generateValidators(
	spec: Spec,
	given: Readonly<Record<string, ResolvedSpec>> = {},
	options: ValidatorsOptions = {},
): ValidatorsResult {
	const complete = completeSpec(spec, given, options);
	const invalid = issuesOfComplete(complete, options);
	if (invalid.length > 0) throw new InvalidSpecError(invalid);
	const { extended } = complete;
	const normalized = normalizeComplete(complete.spec as Spec, extended);
	const scope = scopeOf(
		normalized as unknown as Record<string, unknown>,
		extended,
		[],
	);
	const builder = new DeclarationBuilder(scope);
	const context = {
		steps: builder.steps,
		opaque: builder.opaque,
		clearable: builder.clearable,
	};

	const targets: Target[] = [];
	for (const decl of scope.decls.values()) {
		if (decl.via !== undefined) continue;
		const at = (collection: string) => [collection, decl.name];
		switch (decl.kind) {
			case "property":
				targets.push({
					name: decl.name,
					path: at("properties"),
					doc: `The property \`${decl.name}\``,
					make: () => builder.declaration(decl.name),
				});
				break;
			case "blueprint":
				targets.push({
					name: decl.name,
					path: [...at("blueprints"), "fields"],
					doc: `The blueprint \`${decl.name}\``,
					make: () => builder.declaration(decl.name),
				});
				break;
			case "record":
			case "entity":
				targets.push({
					name: `${decl.name}Json`,
					path: [
						...at(decl.kind === "record" ? "records" : "entities"),
						"fields",
					],
					doc: `What \`toJSON\` of ${decl.kind === "record" ? "a record" : "an entity"} \`${decl.name}\` gives (\`recordJsonOf(${decl.name})\`)`,
					make: () =>
						core.recordJsonOf(builder.declaration(decl.name) as never),
				});
				break;
		}
	}

	// The inline blueprints of a use case written in the spec: its input and
	// its response, the forms a client fills and reads. Its context is the
	// server's (the caller, the tenant), so it has none.
	const useCases = isObject(spec.useCases) ? spec.useCases : {};
	for (const [name, useCase] of Object.entries(useCases)) {
		if (!isObject(useCase)) continue;
		const { input, response } = useCase;
		if (isObject(input) && input.fields !== undefined) {
			const fields = parseFields(input.fields, [], []) ?? {};
			targets.push({
				name: `${name}Input`,
				path: ["useCases", name, "input", "fields"],
				doc: `The input of the use case \`${name}\``,
				make: () => builder.blueprint(fields),
			});
		}
		if (isObject(response) && response.fields !== undefined) {
			const field = parseField(response, [], []);
			if (field) {
				targets.push({
					name: `${name}Response`,
					path: ["useCases", name, "response"],
					doc: `The response of the use case \`${name}\``,
					make: () => builder.field(field),
				});
			}
		}
	}

	let dir = (
		options.dir ?? `${normalized.output?.dir ?? DEFAULT_OUTPUT_DIR}/validators`
	).replace(/^\.\//, "");
	while (dir.endsWith("/")) dir = dir.slice(0, -1);
	if (dir === ".") dir = "";
	const pathOf = (file: string) => (dir === "" ? file : `${dir}/${file}`);

	const issues: SpecIssue[] = [];
	const files: GeneratedFile[] = [];
	const written: string[] = [];
	const names = new Set(scope.decls.keys());
	const taken = new Map<string, string>();
	for (const target of targets) {
		const file = validatorFileOf(target.name);
		if (target.name !== target.path[1] && names.has(target.name)) {
			issues.push({
				path: target.path.slice(0, 2),
				code: "name_conflict",
				message: `Its validator would be named "${target.name}", which is a declaration of its own. Rename one of them.`,
			});
			continue;
		}
		const other = taken.get(file);
		if (RESERVED_FILES.has(file) || other !== undefined) {
			issues.push({
				path: target.path.slice(0, 2),
				code: "name_conflict",
				message: `Its validator would be written to ${file}.ts, which ${other === undefined ? "the runtime or the index takes" : `the validator "${other}" takes`}. Rename the declaration.`,
			});
			continue;
		}
		let planned: Planned;
		try {
			planned = plan(target.make(), target.path, context);
		} catch (error) {
			if (error instanceof Unplannable) {
				issues.push(error.issue);
				continue;
			}
			if (error instanceof Unbuildable) {
				issues.push({
					path: target.path.slice(0, 2),
					code: error.code,
					message: error.message,
				});
				continue;
			}
			// Anything else @afora/core refuses while building it: the
			// declaration has no validator, and the others are still written.
			issues.push({
				path: target.path.slice(0, 2),
				code: "build_failed",
				message: `@afora/core refused to build it: ${error instanceof Error ? error.message : String(error)}`,
			});
			continue;
		}
		taken.set(file, target.name);
		written.push(target.name);
		files.push({
			path: pathOf(`${file}.ts`),
			contents: validatorModule(target.name, target.doc, planned),
		});
	}

	files.unshift({
		path: pathOf("runtime.ts"),
		contents: `${BANNER}\n${RUNTIME_SOURCE}`,
	});
	files.push({
		path: pathOf("index.ts"),
		contents: [
			BANNER,
			...runtimeTypesExport(written),
			...written.map(
				(name) => `export { ${name} } from "./${validatorFileOf(name)}";`,
			),
			"",
		].join("\n"),
	});
	return { files, validators: written, issues };
}

/** The module of one validator: its type and its plan. */
function validatorModule(name: string, doc: string, planned: Planned): string {
	// Imported under names no declaration can take (a name has no "_"), so
	// that a validator may be named `Validator` or `JsonValue`.
	const imports = [
		...["FileLike", "JsonValue"]
			.filter((type) => new RegExp(`\\b${type}_\\b`).test(planned.type))
			.map((type) => `type ${type} as ${type}_`),
		"type Validator as Validator_",
		"validatorOf as validatorOf_",
	];
	return [
		BANNER,
		`import { ${imports.join(", ")} } from "./runtime";`,
		"",
		`/** What \`${name}\` gives for a value it accepts. */`,
		`export type ${name} = ${planned.type};`,
		"",
		`/** ${doc}: the value or the issues @afora/core gives, without loading it or TypeBox. */`,
		`export const ${name}: Validator_<${name}> = validatorOf_(${literal(planned.node, "")});`,
		"",
	].join("\n");
}

/**
 * `value` (plain JSON) as a JavaScript literal: keys unquoted when they can
 * be, on one line when it fits in 80 columns, one entry per line otherwise.
 */
function literal(value: unknown, indent: string): string {
	const flat = flatLiteral(value);
	if (
		indent.length + flat.length <= 80 ||
		typeof value !== "object" ||
		value === null
	) {
		return flat;
	}
	const inner = `${indent}\t`;
	if (Array.isArray(value)) {
		return `[\n${value.map((item) => `${inner}${literal(item, inner)},`).join("\n")}\n${indent}]`;
	}
	return `{\n${Object.entries(value)
		.map(([key, item]) => `${inner}${keyOf(key)}: ${literal(item, inner)},`)
		.join("\n")}\n${indent}}`;
}

function flatLiteral(value: unknown): string {
	if (typeof value !== "object" || value === null) return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(flatLiteral).join(", ")}]`;
	const entries = Object.entries(value);
	return entries.length === 0
		? "{}"
		: `{ ${entries.map(([key, item]) => `${keyOf(key)}: ${flatLiteral(item)}`).join(", ")} }`;
}

/** The types of the runtime a client uses, those of a name no validator takes. */
const RUNTIME_TYPES = [
	"FileLike",
	"Issue",
	"JsonValue",
	"ParseResult",
	"Validator",
] as const;

function runtimeTypesExport(written: readonly string[]): string[] {
	const free = RUNTIME_TYPES.filter((type) => !written.includes(type));
	return free.length === 0
		? []
		: [`export type { ${free.join(", ")} } from "./runtime";`];
}
