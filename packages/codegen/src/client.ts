import * as core from "@afora/core";
import { completeSpec } from "./complete";
import { maskedKeysOf } from "./encrypted";
import {
	BANNER,
	call,
	callHuggingLast,
	callWithObject,
	type GeneratedFile,
	InvalidSpecError,
	importDoc,
	literal,
	objectDoc,
} from "./generate";
import { type Doc, hardline, join, print } from "./generate/doc";
import { LOCALIZED_BLUEPRINT } from "./languages";
import {
	type Field,
	parseField,
	parseFields,
	type VariantTarget,
} from "./model";
import { deriveOf, holdsDerived } from "./record-derive";
import { type Decl, type Scope, scopeOf } from "./scope";
import { isDeclarationName, isListResponseSpec, isObject } from "./spec/field";
import type {
	CodegenOptions,
	ResolvedSpec,
	Spec,
	SpecIssue,
} from "./spec/types";
import { issuesOfComplete } from "./validate";
import { maskTypeOf } from "./views";

/** What `generateClient` takes besides the spec: the catalogs it is validated with, and where it writes. */
export interface GenerateClientOptions extends CodegenOptions {
	/** The directory the two modules are written to. `src/client` by default. */
	readonly dir?: string;
}

/** The modules of the client, and what the spec holds that they leave out. */
export interface GeneratedClient {
	readonly files: readonly GeneratedFile[];
	/** A use case or declaration the client cannot call or describe in full. */
	readonly issues: readonly SpecIssue[];
}

/** The directory of the client when `dir` is not given. */
export const DEFAULT_CLIENT_DIR = "src/client";

type Json = Record<string, unknown>;
// biome-ignore lint/suspicious/noExplicitAny: the JSON literals of the spec
type AnyJson = any;

/** The layers of exceptions, by value: `"use-case"` is `UseCase`. */
const LAYERS = new Map(
	Object.entries(core.ExceptionLayers).map(([key, value]) => [value, key]),
);

/** A standard property a field names: lower camel case, letters only. */
const STD_NAME = /^[a-z][A-Za-z]*$/;

/** The options of a call, none when they are empty. */
const optionsOf = (options: Json): Doc[] =>
	Object.keys(options).length > 0 ? [literal(options as AnyJson)] : [];

const defined = (entries: Json): Json =>
	Object.fromEntries(
		Object.entries(entries).filter(([, value]) => value !== undefined),
	);

/** `InvalidSpecError` for what validation rules out, should it get this far. */
const invalid = (message: string): InvalidSpecError =>
	new InvalidSpecError([{ path: [], code: "invalid_spec", message }]);

/** A name the generated code can hold as it is: validation rules out any other. */
function checkedName(name: string): string {
	if (!isDeclarationName(name)) {
		throw invalid(`"${name}" is not a declaration name (PascalCase).`);
	}
	return name;
}

/**
 * Writes the client modules of the use cases of `spec`: `contracts.ts`, one
 * `contractOf` for each use case with a `route`, with the blueprints,
 * records, entities and exceptions it names, and `client.ts`, whose
 * `client({ transport })` is `clientOf` of them all. They import only
 * `@afora/core/client`. A record or an entity is the blueprint of its JSON,
 * as a client receives it: an entity with its identity keys, and a key the
 * record declares sensitive as its mask. A `password` is text: the server
 * checks and hashes it.
 *
 * What a client cannot call (a standard use case, a use case without a
 * route) is not written, and reported in `issues`. Throws
 * `InvalidSpecError` when the spec does not validate (`validateSpec`, with
 * the catalogs of `options`).
 */
/** `dir` without its trailing slashes, in one pass (no backtracking pattern). */
const withoutTrailingSlashes = (dir: string): string => {
	let end = dir.length;
	while (end > 0 && dir.charCodeAt(end - 1) === 47) end--;
	return dir.slice(0, end);
};

export function generateClient(
	spec: Spec,
	given: Readonly<Record<string, ResolvedSpec>> = {},
	options: GenerateClientOptions = {},
): GeneratedClient {
	const { dir: _dir, ...catalogs } = options;
	const complete = completeSpec(spec, given, catalogs);
	const invalidities = issuesOfComplete(complete, catalogs);
	if (invalidities.length > 0) throw new InvalidSpecError(invalidities);
	const dir = withoutTrailingSlashes(options.dir ?? DEFAULT_CLIENT_DIR);
	const writer = new ClientWriter(
		scopeOf(complete.spec as Json, complete.extended, []),
	);
	const useCases = Object.entries(spec.useCases ?? {}) as unknown as [
		string,
		Json,
	][];
	const contracts: string[] = [];
	for (const [name, useCase] of useCases) {
		const path = ["useCases", name];
		if (useCase.generic !== undefined) {
			writer.issues.push({
				path,
				code: "client_generic",
				message: `"${name}" is a standard use case, whose input and response follow its repository: generate the application to call it.`,
			});
			continue;
		}
		if (!isObject(useCase.route)) {
			writer.issues.push({
				path,
				code: "client_no_route",
				message: `"${name}" has no route: a client calls a use case at the path of its route.`,
			});
			continue;
		}
		if (writer.contract(checkedName(name), useCase)) contracts.push(name);
	}
	const body: Doc[] = [
		BANNER,
		hardline,
		...(writer.localized
			? [
					importDoc(["Std", "blueprintBuilderOf"], "@afora/core"),
					hardline,
					importDoc(writer.imports, "@afora/core/client"),
					hardline,
					importDoc(["localizedPluginOf"], "@afora/core/experimental"),
				]
			: [importDoc(writer.imports, "@afora/core/client")]),
		hardline,
		hardline,
		join(
			[hardline, hardline],
			[
				...writer.declarations,
				[
					"/** Every contract, by use case name: what `client` calls. */",
					hardline,
					"export const contracts = ",
					objectDoc(
						contracts.map((name) => [name, name] as const),
						false,
						true,
					),
					";",
				],
			],
		),
		hardline,
	];
	// A client follows live queries through a link it is given.
	const live = useCases.some(
		([name, useCase]) => contracts.includes(name) && useCase.live !== undefined,
	);
	const clientFile = [
		BANNER,
		// A call that answers localized fields takes `lang`, which `ClientOf` lacks.
		...(writer.localized
			? [
					'import { clientOf, type Transport } from "@afora/core/client";',
					'import type { LocalizedClientOf } from "@afora/core/experimental";',
				]
			: [
					'import { type ClientOf, clientOf, type Transport } from "@afora/core/client";',
				]),
		...(live
			? ['import type { LiveLink } from "@afora/core/experimental";']
			: []),
		'import { contracts } from "./contracts";',
		"",
		"/** The client of the contracts: one function per use case, sent through `options.transport`. */",
		"export function client(options: {",
		"\treadonly transport: Transport;",
		...(live ? ["\treadonly live?: LiveLink;"] : []),
		`}): ${writer.localized ? "LocalizedClientOf" : "ClientOf"}<typeof contracts> {`,
		"\treturn clientOf(contracts, options);",
		"}",
		"",
	].join("\n");
	return {
		files: [
			{ path: `${dir}/contracts.ts`, contents: print(body) },
			{ path: `${dir}/client.ts`, contents: clientFile },
		],
		issues: writer.issues,
	};
}

/** What the fields of one blueprint used of `ctx`. */
interface Used {
	ctx: boolean;
	localized?: boolean;
}

class ClientWriter {
	readonly imports = new Set<string>(["contractOf"]);
	readonly declarations: Doc[] = [];
	readonly issues: SpecIssue[] = [];
	/** The declarations already written, or being written. */
	private readonly written = new Set<string>();
	/** The name of what is given for a declaration whose input differs from its JSON. */
	private readonly inputs = new Map<string, string>();
	/** Whether what is being written is the input of a use case. */
	private asInput = false;

	constructor(private readonly scope: Scope) {}

	use(name: string): string {
		this.imports.add(name);
		return name;
	}

	get localized(): boolean {
		return this.written.has(LOCALIZED_BLUEPRINT);
	}

	/** Writes the `contractOf` of a use case; `false` when it cannot be written. */
	contract(name: string, spec: Json): boolean {
		const response = this.response(spec.response, [
			"useCases",
			name,
			"response",
		]);
		if (response === undefined) return false;
		const props: [string, Doc][] = [
			["name", literal(name)],
			["route", literal(spec.route as AnyJson)],
			["blueprint", this.input(spec.input)],
			["response", response],
		];
		// Sent as a response: what a part holds is what the server gives.
		if (spec.parts !== undefined) {
			props.push(["parts", this.blueprintRef(spec.parts)]);
		}
		const thrown = Array.isArray(spec.errors) ? (spec.errors as string[]) : [];
		// The server answers it for a use case with `limits`.
		const errors = [
			...new Set(
				spec.limits === undefined ? thrown : [...thrown, "UseCaseLimitReached"],
			),
		].map((error) => this.exception(error));
		// The errors are the classes, by name.
		if (errors.length > 0)
			props.push(["errors", ["[", join(", ", errors), "]"]]);
		if (typeof spec.description === "string") {
			props.push(["description", literal(spec.description)]);
		}
		if (Array.isArray(spec.tags) && spec.tags.length > 0) {
			props.push(["tags", literal(spec.tags as AnyJson)]);
		}
		if (spec.deprecated === true) props.push(["deprecated", "true"]);
		if (spec.idempotent === true) props.push(["idempotent", "true"]);
		if (spec.live !== undefined) {
			props.push(["live", literal(spec.live as AnyJson)]);
		}
		if (spec.versioned === true) props.push(["versioned", "true"]);
		this.declarations.push([
			`export const ${name} = `,
			callWithObject("contractOf", objectDoc(props, true)),
			";",
		]);
		return true;
	}

	/** `input`: as `blueprintRef`, a key a record derives optional. */
	input(ref: unknown): Doc {
		this.asInput = true;
		try {
			return this.blueprintRef(ref);
		} finally {
			this.asInput = false;
		}
	}

	/** The name `<Name>Input` a declaration has as an input, free in the spec. */
	inputName(name: string): string {
		const known = this.inputs.get(name);
		if (known !== undefined) return known;
		const taken = new Set([
			...this.scope.decls.keys(),
			...this.inputs.values(),
		]);
		let free = `${name}Input`;
		for (let n = 2; taken.has(free); n++) free = `${name}Input${n}`;
		this.inputs.set(name, free);
		return free;
	}

	/** A blueprint by name, or in place. */
	blueprintRef(ref: unknown): Doc {
		if (typeof ref === "string") return this.declaration(ref);
		const fields = parseFields((ref as Json).fields, [], []) ?? {};
		return this.blueprint(fields);
	}

	/** `response`: a blueprint, or a list of objects. */
	response(ref: unknown, path: readonly string[]): Doc | undefined {
		if (!isListResponseSpec(ref)) return this.blueprintRef(ref);
		const field = parseField(ref, [], []) as Field;
		const object =
			field.kind === "inline" ||
			(field.kind === "type" && /^[A-Z]/.test(field.type) && !field.with);
		if (!object || (field.kind === "type" && this.isProperty(field.type))) {
			this.issues.push({
				path: [...path],
				code: "client_list_response",
				message:
					"A response that is a list of values other than objects is not written: answer a list of a blueprint, a record or an entity.",
			});
			return undefined;
		}
		const item =
			field.kind === "inline"
				? this.blueprint(field.fields)
				: this.declaration((field as { type: string }).type);
		return this.list(item, field);
	}

	/** `listOf` of an item, with the bounds of the field. */
	list(item: Doc, field: Field): Doc {
		const bounds = Object.entries(field.list ?? {});
		return bounds.length > 0
			? callHuggingLast(
					this.use("listOf"),
					[item],
					bounds.map(([key, value]) => [key, literal(value)] as const),
				)
			: call(this.use("listOf"), [item]);
	}

	isProperty(name: string): boolean {
		return this.scope.decls.get(name)?.kind === "property";
	}

	/** A `blueprintOf` of fields. */
	blueprint(fields: Readonly<Record<string, Field>>): Doc {
		const used: Used = { ctx: false };
		const props = Object.entries(fields).map(
			([key, field]) => [key, this.field(field, used)] as const,
		);
		return this.blueprintOf(props, used);
	}

	blueprintOf(props: readonly (readonly [string, Doc])[], used: Used): Doc {
		return [
			used.localized ? this.localizedBlueprint() : this.use("blueprintOf"),
			`((${used.ctx ? "ctx" : ""}) => (`,
			objectDoc(props, props.length > 1),
			"))",
		];
	}

	/** The `blueprintOf` with `localizedOf`, declared the first time. */
	private localizedBlueprint(): string {
		if (!this.written.has(LOCALIZED_BLUEPRINT)) {
			this.written.add(LOCALIZED_BLUEPRINT);
			this.declarations.unshift([
				`const ${LOCALIZED_BLUEPRINT} = `,
				call("blueprintBuilderOf", [
					"Std",
					callWithObject(
						"localizedPluginOf",
						literal({ ...this.scope.languages } as AnyJson),
					),
				]),
				";",
			]);
		}
		return LOCALIZED_BLUEPRINT;
	}

	/** A field: its item, then `listOf` and `optionalOf` (or `clearableOf`) as it says. */
	field(field: Field, used: Used): Doc {
		if (field.kind === "type" && STD_NAME.test(field.type)) {
			const plain =
				!field.with &&
				!field.clearable &&
				Object.keys(field.list ?? {}).length === 0;
			if (plain) {
				used.ctx = true;
				return [
					"ctx",
					field.list ? ".list" : "",
					field.optional ? ".optional" : "",
					`.${stdType(field.type)}`,
				];
			}
		}
		let item = this.item(field, used);
		if (field.list) item = this.list(item, field);
		if (field.clearable) return call(this.use("clearableOf"), [item]);
		return field.optional ? call(this.use("optionalOf"), [item]) : item;
	}

	/** What a field holds, without list or optional. */
	item(field: Field, used: Used): Doc {
		switch (field.kind) {
			case "enum":
				used.ctx = true;
				return call("ctx.enumOf", [
					literal(field.values as AnyJson),
					...optionsOf(defined({ name: field.name, default: field.default })),
				]);
			case "file":
				used.ctx = true;
				return call(
					"ctx.fileOf",
					optionsOf(
						defined({
							types: field.types,
							maxBytes: field.maxBytes,
							name: field.name,
						}),
					),
				);
			case "money":
				used.ctx = true;
				return call(
					"ctx.money",
					optionsOf(
						defined({
							currency: field.currency,
							min: field.min,
							max: field.max,
							nonNegative: field.nonNegative,
							name: field.name,
						}),
					),
				);
			case "sequence":
				// What a response holds: the number, absent in a row from before it.
				used.ctx = true;
				return "ctx.optional.integer";
			case "localized":
				used.ctx = true;
				used.localized = true;
				return call("ctx.localizedOf", [this.item(field.of, used)]);
			case "inline":
				return this.blueprint(field.fields);
			case "variant":
				used.ctx = true;
				return callHuggingLast(
					"ctx.variantOf",
					[literal(field.key)],
					Object.entries(field.variants).map(
						([tag, target]) => [tag, this.variant(target)] as const,
					),
				);
			case "type": {
				if (STD_NAME.test(field.type)) {
					used.ctx = true;
					const type = stdType(field.type);
					// A password is text on the client: its options are the server's.
					const options =
						field.with && type === field.type ? optionsOf(field.with) : [];
					return options.length > 0
						? callWithObject(`ctx.${type}`, options[0] as Doc)
						: `ctx.${type}`;
				}
				const decl = this.scope.decls.get(field.type);
				if (decl?.kind === "property") {
					return this.item(this.propertyField(decl, field.with), used);
				}
				return this.declaration(field.type);
			}
		}
	}

	variant(target: VariantTarget): Doc {
		return "type" in target
			? this.declaration(target.type)
			: this.blueprint(target.fields);
	}

	/** A declared property as the field it stands for, with the options of `with` over its own. */
	propertyField(decl: Decl, given?: Json): Field {
		const { spec } = decl;
		if (Array.isArray(spec.enum)) {
			return {
				kind: "enum",
				optional: false,
				values: spec.enum as (string | number)[],
				...(defined({ name: spec.name, default: spec.default }) as object),
			};
		}
		if (isObject(spec.file)) {
			return { kind: "file", optional: false, ...spec.file };
		}
		if (isObject(spec.money)) {
			return { kind: "money", optional: false, ...spec.money };
		}
		if (typeof spec.base !== "string") {
			// An opaque property: what it holds is not in the spec.
			return { kind: "type", type: "json", optional: false };
		}
		const options = {
			...(isObject(spec.with) ? spec.with : {}),
			...(given ?? {}),
		};
		const base = this.scope.decls.get(spec.base);
		if (base?.kind === "property") return this.propertyField(base, options);
		return {
			kind: "type",
			type: spec.base,
			optional: false,
			...(Object.keys(options).length > 0 ? { with: options } : {}),
		};
	}

	/**
	 * The name of a declaration the module holds: a blueprint, or the
	 * blueprint of the JSON of a record or an entity, written before the
	 * first declaration that names it.
	 */
	declaration(name: string): Doc {
		checkedName(name);
		// A key a record derives is in what is received, and may be left out of
		// what is given: two blueprints.
		const input = this.asInput && holdsDerived(name, this.scope);
		const written = input ? this.inputName(name) : name;
		if (this.written.has(written)) return written;
		this.written.add(written);
		const decl = this.scope.decls.get(name);
		const fields = isObject(decl?.spec)
			? (parseFields(decl.spec.fields, [], []) ?? {})
			: {};
		const record = decl?.kind === "record" || decl?.kind === "entity";
		const value = record
			? this.recordJson(decl as Decl, fields)
			: this.blueprint(fields);
		this.declarations.push([
			record
				? [
						`/** The JSON of the ${decl?.kind} ${name}, as a client ${input ? "gives" : "receives"} it. */`,
						hardline,
					]
				: "",
			`export const ${written} = `,
			value,
			";",
		]);
		return written;
	}

	/** The blueprint of what `toJSON` of a record or an entity gives. */
	recordJson(decl: Decl, fields: Readonly<Record<string, Field>>): Doc {
		const { spec } = decl;
		if (Array.isArray(spec.plugins) && spec.plugins.length > 0) {
			this.issues.push({
				path: [
					decl.kind === "entity" ? "entities" : "records",
					decl.name,
					"plugins",
				],
				code: "client_plugins",
				message: `The keys the plugins of "${decl.name}" add are not written: the client rejects a response that holds them.`,
			});
		}
		const sensitive = new Set(maskedKeysOf(spec));
		const props: [string, Doc][] = [];
		if (decl.kind === "entity") {
			const id =
				spec.id === "serial"
					? "ctx.integer"
					: spec.id === "uuid" || spec.id === "key"
						? "ctx.string"
						: "ctx.id";
			props.push(
				["id", id],
				["createdAt", "ctx.createdAt"],
				["updatedAt", "ctx.updatedAt"],
				["deletedAt", "ctx.deletedAt"],
			);
			if (spec.versioned === true) props.push(["version", "ctx.integer"]);
			if (isObject(spec.expires) && isObject(spec.expires.after)) {
				props.push(["expiresAt", "ctx.dateTime"]);
			}
		}
		const used: Used = { ctx: props.length > 0 };
		const derived = this.asInput ? deriveOf(spec) : {};
		for (const [key, declared] of Object.entries(fields)) {
			const field = Object.hasOwn(derived, key)
				? { ...declared, optional: true }
				: declared;
			if (!sensitive.has(key)) {
				props.push([key, this.field(field, used)]);
				continue;
			}
			// The mask: text, or any value for an object or a list.
			used.ctx = true;
			props.push([
				key,
				`ctx.${field.optional ? "optional." : ""}${maskTypeOf(field, this.scope)}`,
			]);
		}
		return this.blueprintOf(props, used);
	}

	/** An exception a use case declares, as the client raises it: by name and layer. */
	exception(name: string): string {
		checkedName(name);
		if (this.written.has(name)) return name;
		this.written.add(name);
		const decl = this.scope.decls.get(name);
		const declared =
			decl?.kind === "exception" && typeof decl.spec.layer === "string"
				? decl.spec.layer
				: undefined;
		const thrown = (core as unknown as Record<string, { layer?: unknown }>)[
			name
		];
		const layer =
			declared ??
			(typeof thrown?.layer === "string" ? thrown.layer : "use-case");
		const key = LAYERS.get(layer as core.ExceptionLayers) ?? "UseCase";
		this.declarations.push([
			`export const ${name} = `,
			callWithObject(
				this.use("exceptionOf"),
				objectDoc(
					[
						["layer", `${this.use("ExceptionLayers")}.${key}`],
						["name", literal(name)],
						["message", literal(`${name}.`)],
					],
					true,
				),
			),
			";",
		]);
		return name;
	}
}

/** A standard property on the client: a password is text, which the server checks. */
function stdType(type: string): string {
	if (!STD_NAME.test(type)) {
		throw invalid(`"${type}" is not the name of a standard property.`);
	}
	return type === "password" ? "string" : type;
}
