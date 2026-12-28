/**
 * The spec as a graph: each declaration is a node, with the nodes it refers
 * to by name. A reader takes one node and what it needs (`sliceOf`) in place
 * of the whole spec. Built from the complete spec, with no model and no Node
 * API.
 */

import { repositoriesOfAuth } from "./api-key";
import { catalog } from "./catalog";
import { completeSpec } from "./complete";
import { linkJobOf, sendsLinks } from "./email-link";
import { eventEntriesOf } from "./entity-events";
import { payloadTypesOf } from "./event-payload";
import {
	fieldsOfDecl,
	parentRepositoriesOf,
	typesIn,
	useCaseNamesOf,
} from "./graph";
import { includesOfStep } from "./include";
import { jobDependencyOf } from "./jobs";
import { MANY_KINDS } from "./many-kinds";
import { type Field, parseField, parseFields } from "./model";
import { everyStepOf, isStepOf } from "./nested-steps";
import { type Decl, type Scope, scopeOf } from "./scope";
import { isObject } from "./spec/field";
import type {
	CodegenOptions,
	DeclKind,
	ResolvedSpec,
	Spec,
} from "./spec/types";
import { closestTo } from "./suggest";
import { namesTeam } from "./team";
import { isTransfer } from "./transfer";
import { collectionOfDecl, viewNamesOf, viewsInReturn } from "./views";

type Json = Readonly<Record<string, unknown>>;

/** What a node of a graph has: the ids of the nodes it refers to. */
export interface GraphNode {
	readonly id: string;
	readonly references: readonly string[];
}

/** Nodes by id. */
export type Graph<Node extends GraphNode = GraphNode> = ReadonlyMap<
	string,
	Node
>;

/** The kinds of node a spec has beside its declarations, by the key that holds them. */
const NAMED = {
	providers: "provider",
	publishers: "publisher",
	services: "service",
	remotes: "remote",
	queues: "queue",
	jobs: "job",
	schedules: "schedule",
	teams: "team",
	subscriptions: "subscription",
} as const;
type NamedKey = keyof typeof NAMED;

/** The top-level keys that are one node each. */
const SETTINGS = [
	"provider",
	"delivery",
	"idempotency",
	"audit",
	"log",
	"trace",
] as const;

export type SpecNodeKind = DeclKind | (typeof NAMED)[NamedKey] | "setting";

/** A declaration of a spec, or one of its top-level settings. */
export interface SpecNode extends GraphNode {
	/**
	 * The name of a declaration (`Event`), the path of anything else
	 * (`jobs.sendReceipt`, `providers.main`, `delivery`).
	 */
	readonly id: string;
	readonly kind: SpecNodeKind;
	/** Where it is in the JSON: `["entities", "Event"]`. */
	readonly path: readonly string[];
	/** As the complete spec has it: with what was left out filled in. */
	readonly value: unknown;
	/** The paths under it that were filled in. */
	readonly derived: readonly (readonly (string | number)[])[];
	/** For one of a spec this one extends: the name of that spec. */
	readonly inherited?: string;
	/** What it takes of the catalog, by section: `properties.email`, `useCases.create`. */
	readonly uses: readonly string[];
}

/** A node and those it refers to, to a depth; of the next ones, only the ids. */
export interface GraphSlice<Node extends GraphNode = GraphNode> {
	readonly nodes: readonly Node[];
	readonly names: readonly string[];
}

const strings = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: typeof value === "string"
			? [value]
			: [];

const valuesOf = (value: unknown): string[] =>
	isObject(value) ? strings(Object.values(value)) : [];

// ---------------------------------------------------------------- the catalog

/** The entry of `repositoryActions` a method of a repository is. */
function actionEntry(action: string): string {
	const known = catalog().repositoryActions.some(
		(entry) => entry.action === action,
	);
	if (known) return action;
	if (/^findManyBy[A-Z]/.test(action)) return "findManyBy<Key>";
	return /^findBy[A-Z]/.test(action) ? "findBy<Key>" : action;
}

/** What `fields` take of the catalog, at any depth. */
function usesOfFields(fields: Readonly<Record<string, Field>>): string[] {
	const used: string[] = [];
	const visit = (field: Field): void => {
		switch (field.kind) {
			case "type":
				if (/^[a-z]/.test(field.type)) used.push(`properties.${field.type}`);
				break;
			case "enum":
				used.push("factories.enumOf");
				break;
			case "file":
				used.push("factories.fileOf");
				break;
			case "money":
				used.push("factories.money");
				break;
			case "inline":
				used.push(...usesOfFields(field.fields));
				break;
			case "variant":
				for (const target of Object.values(field.variants)) {
					if (!("type" in target)) used.push(...usesOfFields(target.fields));
				}
		}
	};
	for (const field of Object.values(fields)) visit(field);
	return used;
}

/** The fields a reference to a blueprint holds in place, or the one field it is (`"Article[]"`). */
function fieldsInPlace(value: unknown): Readonly<Record<string, Field>> {
	if (isObject(value) && Object.hasOwn(value, "fields")) {
		return parseFields(value.fields, [], []) ?? {};
	}
	const field = value === undefined ? undefined : parseField(value, [], []);
	return field ? { value: field } : {};
}

const usesOfProvider = (value: unknown): string[] =>
	value === "inMemory"
		? ["providers.inMemory"]
		: isObject(value) && typeof value.use === "string"
			? [`providers.${value.use}`]
			: [];

const stepsOf = ({ implementation }: Json): readonly Json[] =>
	everyStepOf(implementation).map(({ step }) => step);

/** The names of exceptions that are of the core, not declared. */
const coreExceptionsIn = (names: readonly string[], scope: Scope): string[] =>
	names
		.filter(
			(name) =>
				!scope.decls.has(name) && catalog().coreExceptions.includes(name),
		)
		.map((name) => `coreExceptions.${name}`);

function usesOfUseCase(decl: Decl, scope: Scope): string[] {
	const { spec } = decl;
	const options = isObject(spec.options) ? spec.options : {};
	const core = (value: unknown) =>
		isObject(value) && typeof value.core === "string"
			? [`coreExceptions.${value.core}`]
			: [];
	return [
		...(typeof spec.generic === "string" ? [`useCases.${spec.generic}`] : []),
		...["input", "response", "context", "parts"].flatMap((key) =>
			usesOfFields(fieldsInPlace(spec[key])),
		),
		...coreExceptionsIn(useCaseNamesOf(decl), scope),
		...Object.values(isObject(options.errors) ? options.errors : {}).flatMap(
			core,
		),
		...stepsOf(spec).flatMap((step) => [
			...(typeof step.ensure === "string"
				? [`ensureKinds.${step.ensure}`]
				: []),
			...(typeof step.find === "string" && step.find.includes(".")
				? [
						`repositoryActions.${actionEntry(step.find.slice(step.find.indexOf(".") + 1))}`,
					]
				: []),
			...includesOfStep(step).map(
				({ action }) => `repositoryActions.${action}`,
			),
			...[
				"create",
				"update",
				"delete",
				"restore",
				"increment",
				"patch",
				...MANY_KINDS,
			]
				.filter((kind) => isStepOf(step, kind))
				.map((kind) => `repositoryActions.${kind}`),
			...core(step.error),
			...Object.values(isObject(step.catch) ? step.catch : {}).flatMap(core),
			...usesOfFields(fieldsInPlace(step.params)),
			...usesOfFields(returnsOf(step)),
		]),
	];
}

/** The field of the `returns` of a `run` step, if it declares one. */
function returnsOf({ returns }: Json): Readonly<Record<string, Field>> {
	const field = returns === undefined ? null : parseField(returns, [], []);
	return field ? { returns: field } : {};
}

/** What a declaration takes of the catalog. */
function usesOf(decl: Decl, scope: Scope): string[] {
	const { spec } = decl;
	switch (decl.kind) {
		case "property":
			return [
				...(typeof spec.base === "string" && /^[a-z]/.test(spec.base)
					? [`properties.${spec.base}`]
					: []),
				...(Object.hasOwn(spec, "enum") ? ["factories.enumOf"] : []),
				...(Object.hasOwn(spec, "file") ? ["factories.fileOf"] : []),
				...(Object.hasOwn(spec, "money") ? ["factories.money"] : []),
			];
		case "blueprint":
		case "record":
		case "entity":
		case "environment":
			return [
				...usesOfFields(fieldsOfDecl(decl) ?? {}),
				...(decl.kind === "entity" ? eventEntriesOf(spec.events) : []).flatMap(
					({ payload }) =>
						isObject(payload) ? usesOfFields(fieldsInPlace(payload)) : [],
				),
				...strings(spec.plugins).map((name) => `recordPlugins.${name}`),
				...(Array.isArray(spec.formulas) ? spec.formulas : [])
					.flatMap((entry) => strings(isObject(entry) ? entry.use : entry))
					.map((name) => `formulas.${name}`),
				...(typeof spec.id === "string" ? [`idStrategies.${spec.id}`] : []),
			];
		case "repository":
			return [
				...strings(spec.actions).map(
					(action) => `repositoryActions.${actionEntry(action)}`,
				),
				...usesOfProvider(spec.provider),
			];
		case "exception":
			return typeof spec.layer === "string"
				? [`exceptionLayers.${spec.layer}`]
				: [];
		case "useCase":
			return usesOfUseCase(decl, scope);
		case "command":
			return [
				...usesOfFields(fieldsInPlace(spec.context)),
				...(isObject(spec.events) && typeof spec.events.policy === "string"
					? [`policies.${spec.events.policy}`]
					: []),
			];
		case "output":
			return [
				...(Array.isArray(spec.pipe) ? spec.pipe : []).flatMap((stage) =>
					isObject(stage)
						? strings([stage.transform, stage.sink]).map(
								(name) => `stages.${name}`,
							)
						: [],
				),
				...coreExceptionsIn(
					Object.keys(isObject(spec.statuses) ? spec.statuses : {}),
					scope,
				),
			];
	}
}

// ------------------------------------------------------------- the references

/** The names a declaration refers to: declarations, and the paths of the rest. */
function referencesOf(decl: Decl, scope: Scope): string[] {
	const own = decl.spec;
	const typesOf = (value: unknown) => typesIn(fieldsInPlace(value));
	switch (decl.kind) {
		case "property":
			return strings(own.base);
		case "blueprint":
		case "record":
		case "entity":
		case "environment":
			return [
				...(decl.view === undefined ? [] : viewNamesOf(decl.view)),
				...typesIn(fieldsOfDecl(decl) ?? {}),
				...(decl.kind === "entity" ? payloadTypesOf(own) : []),
			];
		case "repository":
			return [
				...strings(own.entity),
				...strings(own.relations),
				...strings(own.environments),
				...parentRepositoriesOf(own.parents),
				...(own.provider === undefined
					? ["provider"]
					: strings(own.provider).map((key) => `providers.${key}`)),
			];
		case "exception":
			return [];
		case "useCase": {
			const dependencies = [
				...valuesOf(own.dependencies),
				...(isObject(own.options) ? valuesOf(own.options.dependencies) : []),
			];
			return [
				...useCaseNamesOf(decl),
				...dependencies.flatMap((name) => [
					`services.${name}`,
					`remotes.${name}`,
				]),
				...(isObject(own.options) && sendsLinks(own.generic)
					? [
							...strings(linkJobOf(own)).map(jobDependencyOf),
							...strings(own.options.mail).map((name) => `services.${name}`),
						]
					: []),
				...(isObject(own.options) && isTransfer(own.generic)
					? [
							...strings(own.options.job).map(jobDependencyOf),
							...strings(own.options.storage).map((name) => `services.${name}`),
						]
					: []),
				...(isObject(own.options) && namesTeam(own.generic)
					? strings(own.options.team).map((name) => `teams.${name}`)
					: []),
				...stepsOf(own).flatMap((step) => [
					...strings(step.enqueue).map(jobDependencyOf),
					...typesOf(step.params),
					...typesIn(returnsOf(step)),
					...viewsInReturn(step.return, scope),
				]),
				...(own.idempotent === true ? ["idempotency"] : []),
			];
		}
		case "command": {
			const events = isObject(own.events) ? own.events : {};
			const options = isObject(events.options) ? events.options : {};
			return [
				...typesOf(own.context),
				...strings(own.environments),
				...valuesOf(own.useCases),
				...Object.keys(isObject(own.resources) ? own.resources : {}),
				...strings(options.publisher).map((key) => `publishers.${key}`),
				...(events.policy === "outboxEvents" ? ["delivery"] : []),
			];
		}
		case "output": {
			const checked = (Array.isArray(own.pipe) ? own.pipe : []).flatMap(
				(stage) => {
					const options = isObject(stage) ? stage.options : undefined;
					const auth = isObject(options) ? options.auth : undefined;
					return repositoriesOfAuth(auth).map(({ repository }) => repository);
				},
			);
			return [
				...strings(own.commands),
				...Object.keys(isObject(own.statuses) ? own.statuses : {}),
				...checked,
			];
		}
	}
}

const headOf = (value: unknown): string[] =>
	strings(value).map((text) => text.split(".")[0] as string);

/** What `run` names: a use case, or a command and the use case behind its operation. */
function runOf(value: unknown, spec: Json): string[] {
	return strings(value).flatMap((run) => {
		const [name = "", operation] = run.split(".");
		const command = isObject(spec.commands) ? spec.commands[name] : undefined;
		const useCases = isObject(command) ? command.useCases : undefined;
		return operation !== undefined && isObject(useCases)
			? [name, ...strings(useCases[operation])]
			: [name];
	});
}

/** The names an entry of a top-level key other than the declarations refers to. */
function referencesOfNamed(key: NamedKey, value: unknown, spec: Json) {
	if (key === "queues") return ["delivery"];
	if (!isObject(value)) return [];
	const queueOf = (): string[] =>
		strings(value.queue).flatMap((queue) =>
			isObject(spec.queues) && Object.hasOwn(spec.queues, queue)
				? [`queues.${queue}`]
				: [],
		);
	switch (key) {
		case "jobs":
			return [...runOf(value.run, spec), ...queueOf(), "delivery"];
		case "schedules":
			return strings(value.job).map(jobDependencyOf);
		case "teams":
			return [
				...strings(value.teams),
				...strings(value.members),
				...strings(value.accounts),
				...strings(value.keys),
				...strings(value.invitations),
			];
		case "subscriptions":
			return [
				...headOf(value.on),
				...runOf(value.run, spec),
				...queueOf(),
				"delivery",
			];
		default:
			return [];
	}
}

const usesOfNamed = (key: NamedKey, value: unknown): string[] =>
	key === "providers"
		? usesOfProvider(value)
		: key === "services" && isObject(value)
			? strings(value.use).map((name) => `services.${name}`)
			: [];

/**
 * The graph of `input` and of what it extends. What cannot be read is left
 * out: it never throws for an invalid spec, and one nested deeper than the
 * stack, which `validateSpec` answers with an issue, gives an empty graph.
 */
export function specGraphOf(
	input: unknown,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
	options: CodegenOptions = {},
): Graph<SpecNode> {
	try {
		return graphOfSpec(input, extended, options);
	} catch (error) {
		if (error instanceof RangeError) return new Map();
		throw error;
	}
}

function graphOfSpec(
	input: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
	options: CodegenOptions,
): Graph<SpecNode> {
	const complete = completeSpec(input, extended, options);
	const spec: Json = isObject(complete.spec) ? complete.spec : {};
	const scope = scopeOf(spec, complete.extended, []);
	const nodes = new Map<string, SpecNode>();
	/** The derived paths, by the node they are under: `entities.Event`, or `provider`. */
	const derived = new Map<string, (readonly (string | number)[])[]>();
	for (const { path } of complete.derived) {
		for (const under of path.length > 1
			? [path.slice(0, 1), path.slice(0, 2)]
			: [path]) {
			const key = JSON.stringify(under);
			const paths = derived.get(key);
			if (paths) paths.push(path);
			else derived.set(key, [path]);
		}
	}
	const add = (node: Omit<SpecNode, "derived">) => {
		nodes.set(node.id, {
			...node,
			uses: [...new Set(node.uses)],
			derived:
				node.inherited === undefined
					? (derived.get(JSON.stringify(node.path)) ?? [])
					: [],
		});
	};

	for (const decl of scope.decls.values()) {
		add({
			id: decl.name,
			kind: decl.kind,
			path: [collectionOfDecl(decl), decl.name],
			value: decl.view ?? decl.spec,
			references: referencesOf(decl, scope),
			uses: usesOf(decl, scope),
			...(decl.via === undefined ? {} : { inherited: decl.origin }),
		});
	}
	const named = (key: NamedKey, name: string, value: unknown, from?: string) =>
		add({
			id: `${key}.${name}`,
			kind: NAMED[key],
			path: [key, name],
			value,
			references: from === undefined ? referencesOfNamed(key, value, spec) : [],
			uses: usesOfNamed(key, value),
			...(from === undefined ? {} : { inherited: from }),
		});
	for (const [name, { spec: value, origin }] of scope.jobs) {
		named("jobs", name, value, origin);
	}
	for (const [name, { spec: value, origin }] of scope.teams) {
		named("teams", name, value, origin);
	}
	for (const { key, spec: value, origin } of scope.providerKeys.values()) {
		named("providers", key, value, origin);
	}
	// What the spec has itself, over what it inherits.
	for (const key of Object.keys(NAMED) as NamedKey[]) {
		const entries = spec[key];
		if (!isObject(entries)) continue;
		for (const [name, value] of Object.entries(entries)) {
			named(key, name, value);
		}
	}
	for (const key of SETTINGS) {
		const value = spec[key];
		if (value === undefined) continue;
		const provider = key === "provider" ? value : undefined;
		const held = isObject(value) ? value.provider : undefined;
		add({
			id: key,
			kind: "setting",
			path: [key],
			value,
			references:
				key === "log" || key === "trace"
					? []
					: provider === undefined && held === undefined
						? ["provider"]
						: strings(provider ?? held).map((name) => `providers.${name}`),
			uses: usesOfProvider(provider),
		});
	}

	// Only names of nodes: the rest is of the catalog, or a mistake the validator tells.
	return new Map(
		[...nodes].map(([id, node]) => [
			id,
			{
				...node,
				references: [...new Set(node.references)].filter(
					(name) => name !== id && nodes.has(name),
				),
			},
		]),
	);
}

/**
 * The node `id`, those it refers to until `depth` steps from it (1 by
 * default, `Infinity` for all it needs), and the ids of the nodes one step
 * further. A node that is not in the graph gives an empty slice. A slice is
 * a part of a spec to read: it is valid on its own only when `names` is
 * empty, since what is in `names` is referred to and not given.
 */
export function sliceOf<Node extends GraphNode>(
	graph: Graph<Node>,
	id: string,
	{ depth = 1 }: { readonly depth?: number } = {},
): GraphSlice<Node> {
	const nodes = new Map<string, Node>();
	let next = new Set([id]);
	for (let step = 0; step <= depth && next.size > 0; step++) {
		const further = new Set<string>();
		for (const name of next) {
			const node = graph.get(name);
			if (node === undefined || nodes.has(name)) continue;
			nodes.set(name, node);
			for (const reference of node.references) further.add(reference);
		}
		next = new Set([...further].filter((name) => !nodes.has(name)));
	}
	return {
		nodes: [...nodes.values()],
		names: [...next].filter((name) => graph.has(name)),
	};
}

/** `target` with `value` at `path`, changed in place. */
function put(
	target: Record<string, unknown>,
	[key, name]: readonly string[],
	value: unknown,
): void {
	if (key === undefined) return;
	if (name === undefined) target[key] = value;
	else target[key] = { ...(target[key] as object), [name]: value };
}

/**
 * The nodes as a part of an afora.json. Those of a spec that this one extends
 * are not its own to write: they are apart, in `inherited`.
 */
export function specOfNodes(nodes: readonly SpecNode[]): {
	readonly spec: Partial<Spec>;
	readonly inherited?: Partial<Spec>;
} {
	const spec: Record<string, unknown> = {};
	const inherited: Record<string, unknown> = {};
	for (const node of nodes) {
		put(node.inherited === undefined ? spec : inherited, node.path, node.value);
	}
	return {
		spec,
		...(Object.keys(inherited).length > 0 ? { inherited } : {}),
	};
}

/**
 * The ids `name` may mean: the one it is, else those that end in it
 * (`sendReceipt` for `jobs.sendReceipt`), else those of the path it is
 * (`entities.Event`). With none, the names it was likely meant to be, the closest first.
 */
export function findNode(
	graph: Graph,
	name: string,
): {
	readonly ids: readonly string[];
	readonly suggestions: readonly string[];
} {
	if (graph.has(name)) return { ids: [name], suggestions: [] };
	const ids = [...graph.keys()];
	const last = (id: string) => id.slice(id.indexOf(".") + 1);
	const ending = ids.filter((id) => last(id) === name);
	if (ending.length > 0) return { ids: ending, suggestions: [] };
	const [collection, ...rest] = name.split(".");
	const declared = graph.get(rest.join(".")) as Partial<SpecNode> | undefined;
	if (declared?.path !== undefined && declared.path[0] === collection) {
		return { ids: [rest.join(".")], suggestions: [] };
	}
	return { ids: [], suggestions: closestTo(name, ids.map(last)) };
}
