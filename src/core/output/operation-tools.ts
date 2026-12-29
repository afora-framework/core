import { responseSchemaOf, toOpenAPI } from "../openapi/openapi";
import { MASK } from "../record/mask";
import type { Principal } from "../use-case/types/access.interface";
import { InvalidOutputStage } from "./exceptions";
import { outputValueOf, problemOf } from "./problem";
import { statusOf } from "./status";
import type {
	OperationCallOptions,
	OperationDescriptor,
	OutputStatuses,
} from "./types/output.interface";

/** What {@link operationToolsOf} takes besides the operations. */
export interface OperationToolsOptions {
	/** The `statuses` of the output, for the status of a problem. */
	readonly statuses?: OutputStatuses;
	/** Prepended to every tool name, e.g. `"blog_"`. Empty by default. */
	readonly prefix?: string;
	/** Operation ids to offer (`"Users.register"`); every operation when omitted. */
	readonly include?: readonly string[];
	/** Who is building the tools, as a refused declaration names it. `"operationToolsOf"` by default. */
	readonly source?: string;
}

/** One operation as a tool a model or a client can call. */
export interface OperationTool {
	/** `{prefix}{command}_{operation}` in snake case (`users_register`). */
	readonly name: string;
	/** What the operation says of itself, and what its `access` requires. */
	readonly description: string;
	/** JSON Schema of the operation input: an inline object, with no `$ref`. */
	readonly inputSchema: {
		readonly type: "object";
		readonly [key: string]: unknown;
	};
	/**
	 * JSON Schema of the response as sent: a sensitive key is described as
	 * masked (`"********"`), and a list is wrapped as `{ items: [...] }`, for
	 * clients that ask for an object (the `value` of a call stays the list).
	 */
	readonly outputSchema?: {
		readonly type: "object";
		readonly [key: string]: unknown;
	};
	/** The operation id the tool runs (`"Users.register"`). */
	readonly operation: string;
	/** From the route of the use case: a `get` reads only, a `delete` destroys. Absent without a route. */
	readonly annotations?: {
		readonly readOnlyHint: boolean;
		readonly destructiveHint: boolean;
	};
}

/** What one call of a tool is made with: nothing of it is kept. */
export interface OperationToolCall {
	/**
	 * Who calls: `null` for an anonymous caller, `undefined` to say nothing
	 * of it. An operation with an `access` answers both with a 401 problem.
	 */
	readonly principal: Principal | null | undefined;
	/** The context of the operation, already read. */
	readonly context?: unknown;
	/** What the services of the call get as `native`. */
	readonly native?: unknown;
	/**
	 * An aborted signal runs nothing. One aborted during the call is the
	 * `this.signal` of the use case: it asks it to stop, and undoes nothing.
	 */
	readonly signal?: AbortSignal;
}

/** The response as sent (sensitive values masked), or the problem of the call. */
export type OperationToolResult =
	| { readonly value: unknown }
	| { readonly problem: { readonly [key: string]: unknown } };

/** The tools of a list of operations. */
export interface OperationTools {
	readonly tools: readonly OperationTool[];
	/** Runs a tool. Never throws: an unknown tool or an error is a `problem`. */
	call(
		name: string,
		args: unknown,
		call: OperationToolCall,
	): Promise<OperationToolResult>;
}

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** What the access of an operation asks of the caller, for the description of its tool. */
function accessNote(operation: OperationDescriptor): string | undefined {
	const access = operation.access;
	if (!access || access.public === true) return undefined;
	const scopes = access.scopes ?? [];
	const caller = `an authenticated caller${access.verified ? " with a verified email" : ""}${access.secondFactor ? " who signed in with a second factor" : ""}`;
	const joined = access.secondFactor
		? " and has"
		: access.verified
			? " and"
			: " with";
	return scopes.length > 0
		? `Requires ${caller}${joined} the scopes: ${scopes.join(", ")}${access.tenant === undefined ? "" : `, held everywhere or in the tenant of the context key "${access.tenant.context}"`}.`
		: `Requires ${caller}.`;
}

const kebab = (text: string) =>
	text
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replace(/[^A-Za-z0-9_.-]+/g, "_")
		.toLowerCase();

/** Annotations kept on a schema whose value is sent masked. */
const ANNOTATIONS = ["title", "description", "readOnly", "writeOnly"];

/**
 * The schema of a value sent masked: every leaf the string `"********"`,
 * objects, lists and `null` kept, as `maskAll` masks a value.
 */
function maskedSchemaOf(schema: unknown): Obj {
	if (!isObject(schema)) return {};
	const kept: Obj = {};
	for (const key of ANNOTATIONS) {
		if (schema[key] !== undefined) kept[key] = schema[key];
	}
	const branches = schema.anyOf ?? schema.oneOf;
	if (Array.isArray(branches)) {
		// Masked tags no longer tell the branches apart: any of them, not one.
		return { ...kept, anyOf: branches.map(maskedSchemaOf) };
	}
	const type = schema.type;
	if (Array.isArray(type)) {
		return {
			...kept,
			anyOf: type.map((one) => maskedSchemaOf({ ...schema, type: one })),
		};
	}
	if (type === "null") return { ...kept, type: "null" };
	if (type === "object" || isObject(schema.properties)) {
		const properties: Obj = {};
		for (const [key, value] of Object.entries(
			(schema.properties as Obj | undefined) ?? {},
		)) {
			properties[key] = maskedSchemaOf(value);
		}
		return {
			...kept,
			type: "object",
			properties,
			...(Array.isArray(schema.required) ? { required: schema.required } : {}),
			...(schema.additionalProperties === false
				? { additionalProperties: false }
				: {}),
		};
	}
	if (type === "array") {
		return {
			...kept,
			type: "array",
			...(schema.items === undefined
				? {}
				: { items: maskedSchemaOf(schema.items) }),
		};
	}
	if (
		type === undefined &&
		schema.const === undefined &&
		schema.enum === undefined
	) {
		// No type to tell: the value is any, and stays any once masked.
		return kept;
	}
	return { ...kept, type: "string", const: MASK };
}

/** `schema` with each write-only (sensitive) part described as sent: masked. */
function sentSchemaOf(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(sentSchemaOf);
	if (!isObject(schema)) return schema;
	if (schema.writeOnly === true) return maskedSchemaOf(schema);
	const copy: Obj = {};
	for (const [key, value] of Object.entries(schema)) {
		copy[key] = sentSchemaOf(value);
	}
	return copy;
}

/** The `outputSchema` of an operation: its response, a list wrapped as `{ items }`. */
function outputSchemaOf(
	operation: OperationDescriptor,
): OperationTool["outputSchema"] {
	const schema = sentSchemaOf(responseSchemaOf(operation.response)) as Obj;
	if (schema.type === "array") {
		return {
			type: "object",
			properties: { items: schema },
			required: ["items"],
			additionalProperties: false,
		};
	}
	return { ...schema, type: "object" } as OperationTool["outputSchema"];
}

/**
 * The operations as tools: what a sink for models and agents serves, such as
 * `mcpTools`. A call runs `operation.invoke`, so its input is validated, its
 * `access` and limits are checked and its response is masked
 * (`outputValueOf`) as over HTTP. An error is its `problemOf`, with the
 * status of `statusOf`.
 *
 * @throws {@link InvalidOutputStage} when `include` names what is not an
 * operation, or two tools would have one name, or a name is over 128
 * characters.
 *
 * @experimental
 */
export function operationToolsOf(
	operations: readonly OperationDescriptor[],
	{
		statuses,
		prefix = "",
		include,
		source = "operationToolsOf",
	}: OperationToolsOptions = {},
): OperationTools {
	const refused = (reason: string) =>
		new InvalidOutputStage({ source, details: { reason } });
	if (include) {
		const known = new Set(operations.map((operation) => operation.id));
		const unknown = include.find((id) => !known.has(id));
		if (unknown !== undefined) {
			throw refused(
				`${source}.include names "${unknown}", which is not an operation.`,
			);
		}
	}

	const entries = new Map<
		string,
		{ definition: OperationTool; operation: OperationDescriptor }
	>();
	for (const operation of operations) {
		if (include && !include.includes(operation.id)) continue;
		const name = `${prefix}${kebab(operation.command)}_${kebab(operation.name)}`;
		if (name.length > 128 || entries.has(name)) {
			throw refused(
				`${source} tool name "${name}" of ${operation.id} is duplicated or longer than 128 characters.`,
			);
		}
		const schema = toOpenAPI(operation.input, { input: true }) as Obj;
		const description = [
			operation.description ?? `${operation.command}.${operation.name}`,
			operation.deprecated ? "Deprecated." : undefined,
			accessNote(operation),
		]
			.filter(Boolean)
			.join(" ");
		entries.set(name, {
			operation,
			definition: Object.freeze({
				name,
				description,
				inputSchema: {
					...schema,
					type: "object",
				} as OperationTool["inputSchema"],
				outputSchema: outputSchemaOf(operation),
				operation: operation.id,
				...(operation.route
					? {
							annotations: {
								readOnlyHint: operation.route.method === "get",
								destructiveHint: operation.route.method === "delete",
							},
						}
					: {}),
			}),
		});
	}

	return Object.freeze({
		tools: [...entries.values()].map((entry) => entry.definition),
		async call(
			name: string,
			args: unknown,
			{ principal, context, native, signal }: OperationToolCall,
		): Promise<OperationToolResult> {
			const entry = entries.get(name);
			if (!entry) {
				return {
					problem: {
						type: "urn:afora:exception:NotFound",
						title: "NotFound",
						status: 404,
						detail: `Unknown tool "${name}".`,
					},
				};
			}
			const { operation } = entry;
			const options: OperationCallOptions = {
				...(context === undefined ? {} : { context }),
				...(principal === undefined ? {} : { principal }),
				...(native === undefined ? {} : { native }),
				...(signal === undefined ? {} : { signal }),
			};
			try {
				signal?.throwIfAborted();
				const response = await operation.invoke(args ?? {}, options);
				return { value: outputValueOf(response) ?? null };
			} catch (error) {
				const status = statusOf(error, operation, statuses);
				return {
					problem: {
						...problemOf(error, { status, statuses, operation }),
					},
				};
			}
		},
	});
}
