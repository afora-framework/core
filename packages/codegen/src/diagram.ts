import { catalog, pluginKeyTypesOf, recordPlugin } from "./catalog";
import { completeSpec } from "./complete";
import { maskedKeysOf } from "./encrypted";
import { flagOf, parentRepositoriesOf, typesIn, useCaseNamesOf } from "./graph";
import { type Field, parseFields } from "./model";
import { normalizeComplete } from "./normalize";
import { type Decl, type Scope, scopeOf } from "./scope";
import { isObject } from "./spec/field";
import type {
	CodegenOptions,
	ResolvedSpec,
	Spec,
	SpecIssue,
} from "./spec/types";

/** The text formats `diagramOf` writes. */
export const DIAGRAM_FORMATS = ["mermaid", "plantuml"] as const;
/** The views `diagramOf` draws. */
export const DIAGRAM_VIEWS = ["entities", "operations", "events"] as const;

export type DiagramFormat = (typeof DIAGRAM_FORMATS)[number];
export type DiagramView = (typeof DIAGRAM_VIEWS)[number];

/** The options of `diagramOf`. */
export interface DiagramOptions {
	/** `mermaid` (the default) or `plantuml`. */
	readonly format?: DiagramFormat;
	/** `entities` (the default), `operations` or `events`. */
	readonly view?: DiagramView;
	/** The specs `spec` extends, by reference, as `loadSpec` gives them. */
	readonly extended?: Readonly<Record<string, ResolvedSpec>>;
	/** The formulas of packages `spec` may list; one that is complete was read with them. @experimental */
	readonly formulas?: CodegenOptions["formulas"];
}

type Shape =
	| "entity"
	| "record"
	| "output"
	| "command"
	| "useCase"
	| "repository"
	| "exception"
	| "environment"
	| "service"
	| "event"
	| "publisher";

/** One line of an entity or record: `type name`, with its marks. */
interface Attribute {
	readonly name: string;
	readonly type: string;
	readonly key?: "PK" | "FK" | "UK";
	readonly notes: readonly string[];
}

interface Node {
	readonly id: string;
	readonly shape: Shape;
	readonly label: string;
	readonly attributes?: readonly Attribute[];
}

/** An edge; `ends` is the crow's foot notation of an entities view. */
interface Edge {
	readonly from: string;
	readonly to: string;
	readonly label?: string;
	readonly dashed?: boolean;
	readonly ends?: "}o--||" | "}o--o|" | "}o--o{";
}

interface Graph {
	readonly kind: "er" | "flow";
	readonly nodes: readonly Node[];
	readonly edges: readonly Edge[];
}

const byName = <T extends { readonly name: string }>(a: T, b: T) =>
	a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

function declsOf(scope: Scope, ...kinds: Decl["kind"][]): Decl[] {
	return [...scope.decls.values()]
		.filter((decl) => kinds.includes(decl.kind))
		.sort(byName);
}

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/** The fields of a declaration with them, parsed (malformed ones left out). */
function fieldsOf(decl: Decl): Record<string, Field> {
	const sink: SpecIssue[] = [];
	return parseFields(decl.spec.fields, [], sink) ?? {};
}

/** What a field is, in one word: its type, `object`, `variant`, `enum`, `file` or `money`, `[]` for a list. */
function typeLabelOf(field: Field): string {
	const base =
		field.kind === "type"
			? field.type
			: field.kind === "inline"
				? "object"
				: field.kind;
	return field.list ? `${base}[]` : base;
}

// --- entities ---------------------------------------------------------------

function entitiesGraph(scope: Scope): Graph {
	const nodes: Node[] = [];
	const edges: Edge[] = [];
	const records = declsOf(scope, "entity", "record");
	const known = new Set(records.map((decl) => decl.name));
	const entityOf = new Map<string, string>();
	for (const decl of declsOf(scope, "repository")) {
		if (typeof decl.spec.entity === "string") {
			entityOf.set(decl.name, decl.spec.entity);
		}
	}

	for (const decl of records) {
		const { spec } = decl;
		const fields = fieldsOf(decl);
		const unique = new Set(stringsOf(spec.unique));
		const sensitive = new Set(maskedKeysOf(spec));
		const attributes: Attribute[] = [];
		if (decl.kind === "entity") {
			const id = typeof spec.id === "string" ? spec.id : "uuid7";
			attributes.push({ name: "id", type: id, key: "PK", notes: [] });
		}
		for (const [name, field] of Object.entries(fields)) {
			const targets = typesIn({ [name]: field }).filter((type) =>
				known.has(type),
			);
			const isSensitive =
				sensitive.has(name) || flagOf(field, "sensitive", scope);
			const isUnique = unique.has(name) || flagOf(field, "unique", scope);
			attributes.push({
				name,
				type: typeLabelOf(field),
				...(isUnique
					? { key: "UK" as const }
					: targets.length > 0 && field.kind === "type"
						? { key: "FK" as const }
						: {}),
				notes: [
					...(isSensitive ? ["sensitive"] : []),
					...(field.optional ? ["optional"] : []),
				],
			});
			for (const target of sorted(targets)) {
				edges.push({
					from: decl.name,
					to: target,
					label: name,
					ends: field.list ? "}o--o{" : field.optional ? "}o--o|" : "}o--||",
				});
			}
		}
		for (const plugin of sorted(stringsOf(spec.plugins))) {
			const info = recordPlugin(plugin);
			if (!info) continue;
			const types = pluginKeyTypesOf(plugin);
			for (const key of info.keys) {
				if (Object.hasOwn(fields, key)) continue;
				attributes.push({
					name: key,
					type: types[key] ?? "unknown",
					...(info.unique.includes(key) || unique.has(key)
						? { key: "UK" as const }
						: {}),
					notes: [
						...(info.sensitive.includes(key) || sensitive.has(key)
							? ["sensitive"]
							: []),
						`from ${plugin}`,
					],
				});
			}
		}
		nodes.push({
			id: decl.name,
			shape: decl.kind === "entity" ? "entity" : "record",
			label: decl.name,
			attributes,
		});
	}

	// The parents of an entity, which its repository declares.
	for (const decl of declsOf(scope, "repository")) {
		const child = entityOf.get(decl.name);
		const parents = decl.spec.parents;
		if (!child || !isObject(parents)) continue;
		for (const key of Object.keys(parents).sort()) {
			const parent = parents[key] as {
				repository?: unknown;
				onDelete?: unknown;
			};
			const repository =
				typeof parent?.repository === "string" ? parent.repository : undefined;
			const target = repository ? entityOf.get(repository) : undefined;
			if (!target || !known.has(target)) continue;
			const onDelete =
				typeof parent.onDelete === "string" ? `, ${parent.onDelete}` : "";
			edges.push({
				from: child,
				to: target,
				label: `parent ${key}${onDelete}`,
				ends: "}o--||",
			});
		}
	}
	return { kind: "er", nodes, edges };
}

// --- operations -------------------------------------------------------------

const id = (shape: Shape, name: string) =>
	`${shape}_${name.replace(/[^A-Za-z0-9_]/g, "_")}`;

/** Who may call a use case, in a few words. */
function accessLabelOf(access: unknown): string | undefined {
	if (!isObject(access)) return undefined;
	if (access.public === true) return "public";
	const parts: string[] = [];
	const scopes = stringsOf(access.scopes);
	if (scopes.length > 0) parts.push(`scopes ${scopes.join(" ")}`);
	if (isObject(access.tenant)) {
		parts.push(`tenant ${String(access.tenant.context)}`);
	}
	if (access.owner !== undefined) parts.push("owner");
	if (access.verified === true) parts.push("verified email");
	if (access.secondFactor === true) parts.push("second factor");
	return parts.length > 0 ? parts.join(", ") : "authenticated";
}

/** The route a use case declares, as `POST /path`. */
function routeLabelOf(route: unknown): string | undefined {
	if (!isObject(route) || typeof route.method !== "string") return undefined;
	const method = route.method.toUpperCase();
	return typeof route.path === "string" ? `${method} ${route.path}` : method;
}

function operationsGraph(scope: Scope): Graph {
	const nodes = new Map<string, Node>();
	const edges: Edge[] = [];
	const add = (shape: Shape, name: string, label = name) => {
		const key = id(shape, name);
		if (!nodes.has(key)) nodes.set(key, { id: key, shape, label });
		return key;
	};
	const coreExceptions = new Set(catalog().coreExceptions);

	/** The node a name a use case refers to is drawn as, with the edge label. */
	const targetOf = (
		name: string,
	): { shape: Shape; label: string; dashed?: boolean } | undefined => {
		const decl = scope.decls.get(name);
		if (decl?.kind === "repository")
			return { shape: "repository", label: "uses" };
		if (decl?.kind === "useCase") return { shape: "useCase", label: "runs" };
		if (decl?.kind === "environment") {
			return { shape: "environment", label: "reads" };
		}
		if (decl?.kind === "exception" || (!decl && coreExceptions.has(name))) {
			return { shape: "exception", label: "throws", dashed: true };
		}
		if (!decl && scope.serviceNames.has(name)) {
			return { shape: "service", label: "uses" };
		}
		return undefined;
	};

	const useCaseNode = (name: string) => {
		const decl = scope.decls.get(name);
		const lines = [name];
		if (decl) {
			const route = routeLabelOf(decl.spec.route);
			const access = accessLabelOf(decl.spec.access);
			if (route) lines.push(route);
			if (access) lines.push(`access: ${access}`);
		}
		return add("useCase", name, lines.join("\n"));
	};

	const drawn = new Set<string>();
	const drawUseCase = (name: string) => {
		const from = useCaseNode(name);
		if (drawn.has(name)) return from;
		drawn.add(name);
		const decl = scope.decls.get(name);
		if (!decl) return from;
		for (const ref of sorted(useCaseNamesOf(decl))) {
			if (ref === name) continue;
			const target = targetOf(ref);
			if (!target) continue;
			const to =
				target.shape === "useCase" ? drawUseCase(ref) : add(target.shape, ref);
			edges.push({
				from,
				to,
				label: target.label,
				...(target.dashed ? { dashed: true } : {}),
			});
		}
		return from;
	};

	for (const decl of declsOf(scope, "command")) {
		const command = add("command", decl.name);
		const useCases = isObject(decl.spec.useCases) ? decl.spec.useCases : {};
		for (const operation of Object.keys(useCases).sort()) {
			const useCase = useCases[operation];
			if (typeof useCase !== "string") continue;
			edges.push({ from: command, to: drawUseCase(useCase), label: operation });
		}
		for (const environment of sorted(stringsOf(decl.spec.environments))) {
			edges.push({
				from: command,
				to: add("environment", environment),
				label: "reads",
			});
		}
	}
	for (const decl of declsOf(scope, "output")) {
		const output = add("output", decl.name);
		for (const command of sorted(stringsOf(decl.spec.commands))) {
			if (scope.decls.get(command)?.kind !== "command") continue;
			edges.push({
				from: output,
				to: add("command", command),
				label: "serves",
			});
		}
	}
	return { kind: "flow", nodes: [...nodes.values()], edges };
}

// --- events -----------------------------------------------------------------

const CYCLES = [
	"onCreate",
	"onUpdate",
	"onDelete",
	"onRestore",
	"emits",
] as const;

/** The names of the events of an entity, each with the cycle that raises it. */
function eventsOfEntity(
	spec: Record<string, unknown>,
): { name: string; cycle: string; handled: boolean }[] {
	const events = spec.events;
	if (!isObject(events)) return [];
	const found: { name: string; cycle: string; handled: boolean }[] = [];
	for (const cycle of CYCLES) {
		const value = events[cycle];
		const list = Array.isArray(value)
			? value
			: value === undefined
				? []
				: [value];
		for (const event of list) {
			if (typeof event === "string") {
				found.push({ name: event, cycle, handled: false });
			} else if (isObject(event) && typeof event.name === "string") {
				found.push({
					name: event.name,
					cycle,
					handled: event.handler !== undefined,
				});
			}
		}
	}
	return found;
}

/** The `subscriptions` of the spec and of those it extends. */
function subscriptionsIn(
	spec: unknown,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
): Record<string, unknown> {
	return Object.assign(
		{},
		...Object.values(extended).map((resolved) =>
			subscriptionsIn(resolved.spec, resolved.extends),
		),
		isObject(spec) && isObject(spec.subscriptions) ? spec.subscriptions : {},
	);
}

function eventsGraph(
	scope: Scope,
	subscriptions: Record<string, unknown>,
): Graph {
	const nodes = new Map<string, Node>();
	const edges: Edge[] = [];
	const add = (shape: Shape, key: string, label: string) => {
		const nodeId = id(shape, key);
		if (!nodes.has(nodeId)) nodes.set(nodeId, { id: nodeId, shape, label });
		return nodeId;
	};

	/** Event nodes by entity name. */
	const raised = new Map<string, { id: string; name: string }[]>();
	for (const decl of declsOf(scope, "entity")) {
		const events = eventsOfEntity(decl.spec);
		if (events.length === 0) continue;
		const entity = add("entity", decl.name, decl.name);
		const list: { id: string; name: string }[] = [];
		for (const event of events) {
			const node = add(
				"event",
				`${decl.name}.${event.name}`,
				`${decl.name}.${event.name}${event.handled ? "\nhandled" : ""}`,
			);
			edges.push({ from: entity, to: node, label: event.cycle });
			list.push({ id: node, name: event.name });
		}
		raised.set(decl.name, list);
	}

	/** The entities a use case reaches through its repositories, at any depth. */
	const entitiesOf = (name: string, seen = new Set<string>()): Set<string> => {
		const found = new Set<string>();
		const decl = scope.decls.get(name);
		if (!decl || seen.has(name)) return found;
		seen.add(name);
		for (const ref of useCaseNamesOf(decl)) {
			const target = scope.decls.get(ref);
			if (target?.kind === "repository") {
				if (typeof target.spec.entity === "string")
					found.add(target.spec.entity);
				for (const parent of parentRepositoriesOf(target.spec.parents)) {
					const entity = scope.decls.get(parent)?.spec.entity;
					if (typeof entity === "string") found.add(entity);
				}
			} else if (target?.kind === "useCase") {
				for (const entity of entitiesOf(ref, seen)) found.add(entity);
			}
		}
		return found;
	};

	for (const decl of declsOf(scope, "command")) {
		const events = decl.spec.events;
		if (events === undefined) continue;
		const useCases = isObject(decl.spec.useCases) ? decl.spec.useCases : {};
		const entities = new Set<string>();
		for (const useCase of Object.values(useCases)) {
			if (typeof useCase !== "string") continue;
			for (const entity of entitiesOf(useCase)) entities.add(entity);
		}
		let how = "handler";
		let only: Set<string> | undefined;
		let publisher: string | undefined;
		let topic: string | undefined;
		if (typeof events === "string") how = events;
		else if (isObject(events) && typeof events.policy === "string") {
			how = events.policy;
			const options = isObject(events.options) ? events.options : {};
			if (Array.isArray(options.events))
				only = new Set(stringsOf(options.events));
			if (typeof options.publisher === "string") publisher = options.publisher;
			if (typeof options.topic === "string") topic = options.topic;
		}
		const reached = sorted(entities).flatMap((entity) =>
			(raised.get(entity) ?? []).filter(
				(event) => !only || only.has(event.name),
			),
		);
		if (reached.length === 0) continue;
		const command = add("command", decl.name, decl.name);
		for (const event of reached) {
			edges.push({ from: event.id, to: command, label: how });
		}
		if (publisher) {
			edges.push({
				from: command,
				to: add("publisher", publisher, publisher),
				...(topic ? { label: topic } : {}),
			});
		}
	}
	// The operation each subscription runs, drawn with its name.
	for (const [name, subscription] of Object.entries(subscriptions)) {
		if (!isObject(subscription)) continue;
		const { on, run } = subscription;
		if (typeof on !== "string" || typeof run !== "string") continue;
		const [entity] = on.split(".");
		const event = (raised.get(String(entity)) ?? []).find(
			(one) => `${entity}.${one.name}` === on,
		);
		const [command = run] = run.split(".");
		edges.push({
			from: event?.id ?? add("event", on, on),
			to: add("command", command, command),
			label: `${name}: ${run.slice(command.length + 1)}`,
		});
	}
	return { kind: "flow", nodes: [...nodes.values()], edges };
}

// --- writing ----------------------------------------------------------------

const compareEdges = (a: Edge, b: Edge) => {
	const left = `${a.from}\u0000${a.to}\u0000${a.label ?? ""}`;
	const right = `${b.from}\u0000${b.to}\u0000${b.label ?? ""}`;
	return left < right ? -1 : left > right ? 1 : 0;
};

/** Text inside a quoted Mermaid label: quotes and the characters Mermaid reads as markup as entities. */
const mermaidText = (text: string) =>
	text
		.replaceAll("#", "#35;")
		.replaceAll('"', "#quot;")
		.replaceAll("<", "#lt;")
		.replaceAll(">", "#gt;")
		.replaceAll("\n", "<br/>");

/** Text inside a quoted PlantUML label: no quotes, `\n` for a new line. */
const plantText = (text: string) =>
	text.replaceAll('"', "'").replaceAll("\n", "\\n");

const MERMAID_SHAPES: Readonly<Record<Shape, [string, string]>> = {
	entity: ["[", "]"],
	record: ["[", "]"],
	output: ["[/", "/]"],
	command: ["[[", "]]"],
	useCase: ["(", ")"],
	repository: ["[(", ")]"],
	exception: ["{{", "}}"],
	environment: ["[\\", "\\]"],
	service: [">", "]"],
	event: ["([", "])"],
	publisher: ["[(", ")]"],
};

const PLANT_SHAPES: Readonly<Record<Shape, string>> = {
	entity: "entity",
	record: "entity",
	output: "node",
	command: "component",
	useCase: "rectangle",
	repository: "database",
	exception: "card",
	environment: "file",
	service: "artifact",
	event: "usecase",
	publisher: "queue",
};

/** An attribute type Mermaid accepts: a word, `[]` for a list. */
const attributeType = (type: string) => type.replace(/[^A-Za-z0-9_[\]]/g, "_");

function mermaidOf(graph: Graph): string {
	const lines: string[] = [];
	if (graph.kind === "er") {
		lines.push("erDiagram");
		for (const node of graph.nodes) {
			const attributes = node.attributes ?? [];
			if (attributes.length === 0) {
				lines.push(`\t${node.id}`);
				continue;
			}
			lines.push(`\t${node.id} {`);
			for (const attribute of attributes) {
				const notes = attribute.notes.join(", ");
				lines.push(
					`\t\t${attributeType(attribute.type)} ${attribute.name}${attribute.key ? ` ${attribute.key}` : ""}${notes ? ` "${mermaidText(notes)}"` : ""}`,
				);
			}
			lines.push("\t}");
		}
		for (const edge of graph.edges) {
			lines.push(
				`\t${edge.from} ${edge.ends ?? "}o--||"} ${edge.to} : "${mermaidText(edge.label ?? "")}"`,
			);
		}
		return `${lines.join("\n")}\n`;
	}
	lines.push("flowchart LR");
	for (const node of graph.nodes) {
		const [open, close] = MERMAID_SHAPES[node.shape];
		lines.push(`\t${node.id}${open}"${mermaidText(node.label)}"${close}`);
	}
	for (const edge of graph.edges) {
		const arrow = edge.dashed ? "-.->" : "-->";
		const label = edge.label ? `|"${mermaidText(edge.label)}"|` : "";
		lines.push(`\t${edge.from} ${arrow}${label} ${edge.to}`);
	}
	return `${lines.join("\n")}\n`;
}

function plantUmlOf(graph: Graph): string {
	const lines = ["@startuml"];
	if (graph.kind === "er") {
		lines.push("hide circle", "skinparam linetype ortho");
		for (const node of graph.nodes) {
			const stereotype = node.shape === "record" ? " <<record>>" : "";
			lines.push(
				`entity "${plantText(node.label)}" as ${node.id}${stereotype} {`,
			);
			for (const attribute of node.attributes ?? []) {
				const marks = [
					...(attribute.key ? [attribute.key] : []),
					...attribute.notes,
				];
				lines.push(
					`\t${attribute.key === "PK" ? "*" : ""}${attribute.name} : ${attribute.type}${marks.length > 0 ? ` <<${marks.join(", ")}>>` : ""}`,
				);
			}
			lines.push("}");
		}
		for (const edge of graph.edges) {
			lines.push(
				`${edge.from} ${edge.ends ?? "}o--||"} ${edge.to} : ${plantText(edge.label ?? "")}`,
			);
		}
	} else {
		lines.push("left to right direction");
		for (const node of graph.nodes) {
			lines.push(
				`${PLANT_SHAPES[node.shape]} "${plantText(node.label)}" as ${node.id}`,
			);
		}
		for (const edge of graph.edges) {
			const arrow = edge.dashed ? "..>" : "-->";
			lines.push(
				`${edge.from} ${arrow} ${edge.to}${edge.label ? ` : ${plantText(edge.label)}` : ""}`,
			);
		}
	}
	lines.push("@enduml");
	return `${lines.join("\n")}\n`;
}

/**
 * A diagram of the application a spec describes, as text: Mermaid
 * (`format: "mermaid"`, the default) or PlantUML (`"plantuml"`).
 *
 * - `entities` (the default view): entities and records with their keys,
 *   unique keys marked `UK`, sensitive ones marked by name (never a value or
 *   an example), the keys of their plugins, and the relations between them:
 *   a field that holds another entity or record, and the `parents` of a
 *   repository.
 * - `operations`: outputs, the commands they serve, the use cases of each
 *   command with the route and `access` they declare, and what each use case
 *   uses: repositories, other use cases, environments, services and the
 *   errors it throws.
 * - `events`: the events of the entities, the commands that run them (by
 *   their `events` policy), the publishers those publish to and the
 *   operations the `subscriptions` run. A spec without events gives an empty diagram.
 *
 * It reads the normalized spec (what `normalizeSpec` gives) and the
 * declarations of the specs it extends, so a spec and the extraction of the
 * application generated from it give the same diagram. The output is
 * deterministic: names sorted, no dates. The node names inside it are not a
 * contract.
 */
export function diagramOf(spec: Spec, options: DiagramOptions = {}): string {
	const format = options.format ?? "mermaid";
	const view = options.view ?? "entities";
	if (!DIAGRAM_FORMATS.includes(format)) {
		throw new TypeError(
			`Unknown diagram format "${String(format)}": use ${DIAGRAM_FORMATS.join(" or ")}.`,
		);
	}
	if (!DIAGRAM_VIEWS.includes(view)) {
		throw new TypeError(
			`Unknown diagram view "${String(view)}": use ${DIAGRAM_VIEWS.join(", ")}.`,
		);
	}
	const { spec: complete, extended } = completeSpec(
		spec,
		options.extended,
		options.formulas === undefined ? {} : { formulas: options.formulas },
	);
	const normalized = normalizeComplete(
		complete as Spec,
		extended,
	) as unknown as Record<string, unknown>;
	const sink: SpecIssue[] = [];
	const scope = scopeOf(normalized, extended, sink);
	const graph =
		view === "entities"
			? entitiesGraph(scope)
			: view === "operations"
				? operationsGraph(scope)
				: eventsGraph(scope, subscriptionsIn(normalized, extended));
	const ordered: Graph = {
		kind: graph.kind,
		nodes: [...graph.nodes].sort((a, b) =>
			a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
		),
		edges: [...graph.edges].sort(compareEdges),
	};
	return format === "mermaid" ? mermaidOf(ordered) : plantUmlOf(ordered);
}
