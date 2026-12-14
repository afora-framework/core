/**
 * The TypeScript declarations of MCP tools, from their JSON Schemas: what an
 * agent reads before it writes code that calls them.
 */

/** What `toTypeScript` reads of a tool: `mcp.tools`, or the tools of `tools/list`. */
export interface TypeScriptToolInput {
	readonly name: string;
	readonly description?: string;
	readonly inputSchema: object;
	readonly outputSchema?: object;
}

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const RESERVED = new Set(
	`break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with as implements interface let package private protected public static yield await`.split(
		" ",
	),
);

/** Keywords that change what a value may be, which the grammar does not express. */
const UNSUPPORTED = [
	"$ref",
	"allOf",
	"not",
	"if",
	"then",
	"else",
	"prefixItems",
	"patternProperties",
	"dependentSchemas",
	"unevaluatedProperties",
];

/** The doc comment of `text`, at `indent`; nothing for no text. */
function docOf(text: string | undefined, indent: string): string {
	const lines = (text ?? "")
		.trim()
		.replaceAll("*/", "*\\/")
		.split(/\r?\n/)
		.map((line) => line.trimEnd());
	if (lines.length === 0 || lines[0] === "") return "";
	if (lines.length === 1) return `${indent}/** ${lines[0]} */\n`;
	return `${indent}/**\n${lines.map((line) => `${indent} *${line ? ` ${line}` : ""}`).join("\n")}\n${indent} */\n`;
}

const keyOf = (key: string) =>
	IDENTIFIER.test(key) ? key : JSON.stringify(key);

/** A literal of `value`, or `undefined` when it is not a JSON primitive. */
function literalOf(value: unknown): string | undefined {
	if (value === null) return "null";
	if (typeof value === "string" || typeof value === "boolean") {
		return JSON.stringify(value);
	}
	if (typeof value === "number" && Number.isFinite(value)) {
		return String(value);
	}
	return undefined;
}

const unknownOf = (reason: string) =>
	`unknown /* not expressed: ${reason.replaceAll("*/", "*\\/")} */`;

const union = (types: readonly string[]) => {
	const unique = [...new Set(types)];
	return unique.includes("unknown") ? "unknown" : unique.join(" | ");
};

/** Wraps a union an array suffix would split (harmless around an object holding one). */
const operand = (type: string) => (type.includes("|") ? `(${type})` : type);

/** The TypeScript type of `schema`, at `indent` (for objects over lines). */
function typeOf(schema: unknown, indent: string): string {
	if (schema === true || (isObject(schema) && Object.keys(schema).length === 0))
		return "unknown";
	if (schema === false) return "never";
	if (!isObject(schema)) return unknownOf("not a schema");

	const unsupported = UNSUPPORTED.filter((key) => schema[key] !== undefined);
	if (unsupported.length > 0) return unknownOf(unsupported.join(", "));

	if (schema.const !== undefined) {
		return literalOf(schema.const) ?? unknownOf("const");
	}
	if (Array.isArray(schema.enum)) {
		const literals = schema.enum.map(literalOf);
		if (literals.length === 0) return "never";
		return literals.every((literal) => literal !== undefined)
			? union(literals as string[])
			: unknownOf("enum");
	}
	const branches = schema.anyOf ?? schema.oneOf;
	if (branches !== undefined) {
		if (!Array.isArray(branches) || branches.length === 0) {
			return unknownOf("anyOf");
		}
		return union(branches.map((branch) => typeOf(branch, indent)));
	}

	const type = schema.type;
	if (Array.isArray(type)) {
		return union(type.map((one) => typeOf({ ...schema, type: one }, indent)));
	}
	switch (type) {
		case "string":
			return "string";
		case "number":
		case "integer":
			return "number";
		case "boolean":
			return "boolean";
		case "null":
			return "null";
		case "array": {
			if (schema.items === undefined) return "unknown[]";
			if (Array.isArray(schema.items)) return unknownOf("items as a list");
			return `${operand(typeOf(schema.items, indent))}[]`;
		}
		case "object":
			return objectOf(schema, indent);
		case undefined:
			return isObject(schema.properties) ? objectOf(schema, indent) : "unknown";
		default:
			return unknownOf(`type ${String(type)}`);
	}
}

/** The object type of `schema`: its keys (optional when not required), then any others. */
function objectOf(schema: Obj, indent: string): string {
	const inner = `${indent}\t`;
	const properties = isObject(schema.properties) ? schema.properties : {};
	const required = new Set(
		Array.isArray(schema.required) ? (schema.required as unknown[]) : [],
	);
	const lines: string[] = [];
	for (const [key, value] of Object.entries(properties)) {
		const doc = isObject(value)
			? docOf(
					typeof value.description === "string" ? value.description : undefined,
					inner,
				)
			: "";
		const optional = required.has(key) ? "" : "?";
		lines.push(
			`${doc}${inner}${keyOf(key)}${optional}: ${typeOf(value, inner)};`,
		);
	}
	const extra = schema.additionalProperties;
	if (extra !== false && extra !== undefined) {
		// Declared keys and others share the signature: `unknown` holds both.
		const type =
			lines.length > 0 || extra === true ? "unknown" : typeOf(extra, inner);
		lines.push(`${inner}[key: string]: ${type};`);
	} else if (extra === undefined && lines.length === 0) {
		lines.push(`${inner}[key: string]: unknown;`);
	}
	// No key at all, and no other: `{}` would take any object.
	if (lines.length === 0) return "Record<string, never>";
	return `{\n${lines.join("\n")}\n${indent}}`;
}

/** A function name for `tool`, unique among `taken`. */
function functionNameOf(tool: string, taken: Set<string>): string {
	let base = tool.replace(/[^A-Za-z0-9_$]/g, "_");
	if (!/^[A-Za-z_$]/.test(base) || RESERVED.has(base)) base = `_${base}`;
	let name = base;
	for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
	taken.add(name);
	return name;
}

/**
 * The function name `toTypeScript` declares for each tool, in order: what
 * `codeModeTool` binds each tool to in the sandbox.
 */
export function functionNamesOf(
	tools: readonly { readonly name: string }[],
): string[] {
	const taken = new Set<string>();
	return tools.map((tool) => functionNameOf(tool.name, taken));
}

/**
 * The text of a `.d.ts` declaring one function per tool, typed from its
 * `inputSchema` and `outputSchema`, its description as a doc comment:
 * `toTypeScript(mcp.tools)`, or the tools a client read with `tools/list`.
 * A pure function of the definitions, so a server can serve it and an agent
 * read it before writing code against the tools.
 *
 * The grammar is small: objects (optional keys), arrays, unions (`anyOf`,
 * `oneOf`, `enum`, `const`), string, number, boolean and null. Any other
 * schema (`$ref`, `allOf`...) is `unknown` with a comment saying why, and a
 * tool without an `outputSchema` resolves to `unknown`. A tool whose name is
 * not an identifier gets one (`.` and `-` become `_`), its name in the comment.
 */
export function toTypeScript(tools: readonly TypeScriptToolInput[]): string {
	const names = functionNamesOf(tools);
	const blocks = tools.map((tool, index) => {
		const name = names[index] as string;
		const doc = [
			tool.description?.trim(),
			name === tool.name ? undefined : `Tool \`${tool.name}\`.`,
		]
			.filter(Boolean)
			.join("\n\n");
		const output =
			tool.outputSchema === undefined
				? "unknown"
				: typeOf(tool.outputSchema, "");
		return `${docOf(doc, "")}export declare function ${name}(input: ${typeOf(tool.inputSchema, "")}): Promise<${output}>;`;
	});
	return `// The tools of an MCP server, declared by @afora/mcp toTypeScript.\n\n${blocks.join("\n\n")}\n`;
}
