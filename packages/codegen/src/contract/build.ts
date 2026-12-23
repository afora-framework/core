import type { Authority, Decision, Guard, Source } from "./decisions";
import type { Entity, EntityField, Model, Operation, Reference } from "./model";
import { resourceKey } from "./model";
import type { ContractField, ContractRoute } from "./types";
import { capitalize, pascal, singular } from "./words";

export type Json = Record<string, unknown>;
export type CompiledField = EntityField;

/** A use case as it goes in the spec, or why the route is left out. */
type Built =
	| {
			readonly name: string;
			readonly useCase: Json;
			/** The entities it reads or writes. */
			readonly uses: ReadonlySet<Entity>;
			readonly assumptions: readonly string[];
	  }
	| { readonly left: string };

const NOT_FOUND = "UseCaseEntityNotFound";

// ------------------------------------------------------------------- fields

/** A field as a spec writes it, the shortest way that says it. */
export function fieldSpec(
	field: Pick<EntityField, "optional" | "list" | "type" | "value">,
	{ optional = field.optional }: { readonly optional?: boolean } = {},
): unknown {
	const { type = { base: "text" }, list } = field;
	const flags = {
		...(list ? { list: true } : {}),
		...(optional ? { optional: true } : {}),
	};
	if ("enum" in type) return { enum: type.enum, ...flags };
	if ("fields" in type) {
		return {
			fields: Object.fromEntries(
				type.fields.map((inner) => [inner.name, fieldSpec(inner)]),
			),
			...flags,
		};
	}
	if (type.base === "slugText") {
		return {
			type: "string",
			with: { pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" },
			...flags,
		};
	}
	const bounds = {
		...(type.min === undefined ? {} : { min: type.min }),
		...(type.max === undefined ? {} : { max: type.max }),
	};
	return Object.keys(bounds).length > 0
		? { type: type.base, with: bounds, ...flags }
		: `${type.base}${list ? "[]" : ""}${optional ? "?" : ""}`;
}

/** The type of a key of an answer: a field of the entity, or one every entity has. */
function answerType(entity: Entity, name: string): unknown {
	if (name === "id") return "id";
	if (name === "createdAt") return "dateTime";
	if (name === "updatedAt") return "dateTime?";
	if (entity.account && name === "email") return "email";
	const field = entity.fields.get(name);
	return field && !entity.sensitive.has(name) ? fieldSpec(field) : undefined;
}

// ------------------------------------------------------------------ answers

interface Answer {
	/** The key a standard use case holds the entity under, when one can give it. */
	readonly as?: string;
	readonly response: Json;
	/** What `return` gives, for the entity in `$<name>`. */
	give(name: string): unknown;
}

/** How a route answers one entity: under a key, with some of its keys, or none. */
function answerOf(entity: Entity, route: ContractRoute): Answer | string {
	const { answer } = route;
	const whole = (key: string): Answer => ({
		as: key,
		response: { fields: { [key]: entity.name } },
		give: (name) => ({ [key]: `$${name}` }),
	});
	if (answer === undefined || route.status === 204) return whole(entity.key);
	if (answer.list) return "it answers a list where one entity is expected";
	const pick = (
		names: readonly string[],
	): { fields: Json; give: (name: string) => Json } | string => {
		const unknown = names.filter(
			(name) => answerType(entity, name) === undefined,
		);
		if (unknown.length > 0) {
			return `nothing says where ${unknown.join(", ")} of its answer comes from`;
		}
		return {
			fields: Object.fromEntries(
				names.map((name) => [name, answerType(entity, name)]),
			),
			give: (from) =>
				Object.fromEntries(names.map((name) => [name, `$${from}.${name}`])),
		};
	};
	if (answer.name !== undefined) {
		const every = [
			"id",
			"createdAt",
			...(entity.account ? ["email"] : []),
			...[...entity.fields.keys()].filter(
				(name) => !entity.sensitive.has(name),
			),
		];
		const flat = pick(every);
		return typeof flat === "string"
			? flat
			: { response: { fields: flat.fields }, give: flat.give };
	}
	const key = resourceKey(answer);
	if (key && answerType(entity, key.name) === undefined) {
		if (answer.fields.length > 1) {
			return "it answers more than the entity";
		}
		if (key.type === undefined || !("fields" in key.type))
			return whole(key.name);
		const inner = pick(key.type.fields.map(({ name }) => name));
		return typeof inner === "string"
			? inner
			: {
					response: { fields: { [key.name]: { fields: inner.fields } } },
					give: (name) => ({ [key.name]: inner.give(name) }),
				};
	}
	const flat = pick(answer.fields.map(({ name }) => name));
	return typeof flat === "string"
		? flat
		: { response: { fields: flat.fields }, give: flat.give };
}

// -------------------------------------------------------------------- steps

/** Writes the steps of a use case, with the repositories and the errors they need. */
class Steps {
	readonly steps: Json[] = [];
	readonly dependencies: Record<string, string> = {};
	readonly errors = new Set<string>();
	readonly uses = new Set<Entity>();
	readonly context: Record<string, string> = {};
	/** Where each context key comes from in the token. */
	readonly claims: Record<string, string> = {};
	private readonly names = new Set([
		"input",
		"context",
		"env",
		"now",
		"literal",
	]);

	constructor(
		private readonly model: Model,
		/** The error of a refused owner check: a missing entity, or a 403 told apart. */
		private readonly refused: unknown,
	) {}

	repository(entity: Entity): string {
		const key =
			entity.repository.charAt(0).toLowerCase() + entity.repository.slice(1);
		this.dependencies[key] = entity.repository;
		this.uses.add(entity);
		return key;
	}

	name(wanted: string): string {
		let name = wanted;
		for (let count = 2; this.names.has(name); count++)
			name = `${wanted}${count}`;
		this.names.add(name);
		return name;
	}

	add(step: Json): void {
		this.steps.push(step);
	}

	ensure(kind: string, value: unknown, error: unknown, other?: unknown): void {
		this.errors.add(
			typeof error === "string" ? error : (error as { core: string }).core,
		);
		this.add({
			ensure: kind,
			value,
			...(other === undefined ? {} : { other }),
			error,
		});
	}

	/** Loads an entity by `id`, or answers that there is none. */
	load(entity: Entity, id: string): string {
		const as = this.name(entity.key);
		this.add({ find: `${this.repository(entity)}.findById`, args: [id], as });
		this.ensure("exists", `$${as}`, { core: NOT_FOUND });
		return as;
	}

	/** The context key that holds the caller, or a claim of the token. */
	caller(claim?: string): string {
		const key = claim ?? callerKey(this.model);
		this.context[key] =
			claim === undefined && this.model.account ? "id" : "text";
		this.claims[key] = claim === undefined ? "subject" : `claims.${claim}`;
		return `$context.${key}`;
	}

	/** Checks that what `name` holds belongs to the caller, through what it refers to. */
	owned(name: string, source: Source): void {
		let held = name;
		for (const reference of source.through) {
			held = this.load(
				reference.entity as Entity,
				`$${held}.${reference.field}`,
			);
		}
		this.ensure(
			"equals",
			`$${held}.${source.key}`,
			source.claim === undefined ? this.refused : { core: NOT_FOUND },
			this.caller(source.claim),
		);
	}

	/**
	 * Checks what the path names before the entity: each exists, and holds
	 * the one after it. Gives the names of those it loaded, by field.
	 */
	parents(
		parents: readonly Reference[],
		child?: { readonly name: string; readonly entity: Entity },
	): Map<string, string> {
		const loaded = new Map<string, string>();
		let below = child;
		for (const [index, { field, entity }] of [...parents].reverse().entries()) {
			const given = `$input.${field}`;
			if (
				below?.entity.references.has(field) ||
				below?.entity.owner?.field === field
			) {
				this.ensure(
					"equals",
					`$${below.name}.${field}`,
					{ core: NOT_FOUND },
					given,
				);
				if (index === parents.length - 1 || !entity) {
					below = undefined;
					continue;
				}
			}
			if (!entity) continue;
			const name = this.load(entity, given);
			loaded.set(field, name);
			below = { name, entity };
		}
		return loaded;
	}
}

const callerKey = ({ account }: Model): string =>
	account ? `${account.key}Id` : "callerId";

/** An `access` for what the route asks and the context the use case reads. */
function accessOf(
	decision: Decision,
	claims: Readonly<Record<string, string>>,
): Json {
	if (decision.public) return { public: true };
	return {
		...(decision.scopes.length > 0 ? { scopes: decision.scopes } : {}),
		...(Object.keys(claims).length > 0 ? { context: claims } : {}),
	};
}

/** The route of a spec: the ids of the path by the names the input has. */
function routeSpec({ route, parents }: Operation, model: Model): Json {
	const base = model.basePath.split("/").filter(Boolean).length;
	let at = 0;
	const path = route.path
		.slice(base)
		.map(({ text, param }) => {
			if (!param) return text;
			const parent = parents[at++];
			return `{${parent?.field ?? "id"}}`;
		})
		.join("/");
	return {
		method: route.method,
		path: `/${path}`,
		...(route.status === 200 ? {} : { status: route.status }),
	};
}

const STATUSES: ReadonlySet<number> = new Set([200, 201, 202, 204]);
const VERBS: Readonly<Record<string, string>> = {
	register: "Register",
	login: "Login",
	create: "Create",
	get: "Get",
	list: "List",
	update: "Update",
	delete: "Delete",
};

/** A literal of a step: a string that starts with `$` would be a reference. */
const literal = (value: unknown): unknown =>
	typeof value === "string" && value.startsWith("$")
		? { literal: value }
		: value;

interface Shared {
	/** The exceptions declared so far; a rule adds its own. */
	readonly exceptions: Record<string, unknown>;
	/** The names of the use cases made so far. */
	readonly taken: ReadonlySet<string>;
}

/** Declares an exception of the rule and gives its name: never with a text of the contract. */
function exceptionOf(
	shared: Shared,
	wanted: string,
	message: string,
	status: number,
): string {
	let name = wanted;
	for (let count = 2; ; count++) {
		const found = shared.exceptions[name] as { status?: number } | undefined;
		if (!found || found.status === status) break;
		name = `${wanted}${count}`;
	}
	shared.exceptions[name] = { layer: "use-case", message, status };
	return name;
}

/** The use case of an operation: a standard one where it gives what the contract says, else steps. */
export function operationSpec(
	decision: Decision,
	model: Model,
	all: readonly Decision[],
	shared: Shared,
): Built {
	const { operation } = decision;
	const { kind, route, entity, verb } = operation;
	if (decision.left) return { left: decision.left };
	if (kind === "other" || !entity) {
		return { left: "no rule says what it does: write its use case" };
	}
	if (!STATUSES.has(route.status)) {
		return { left: `a success is 200, 201, 202 or 204, not ${route.status}` };
	}
	const known = entity.account || entity.fields.size > 0;
	if (!known) {
		return {
			left: `the contract does not say what a ${entity.name} holds: add a line "${entity.name} { name, ... }" and send it again`,
		};
	}
	const wanted =
		kind === "action"
			? `${pascal(verb ?? "")}${entity.name}`
			: `${VERBS[kind]}${kind === "list" ? entity.repository : operation.self && entity.account ? `Own${entity.name}` : entity.name}`;
	const parent = operation.parents.at(-1);
	let name = wanted;
	if (shared.taken.has(name) && parent) {
		name = `${wanted}Of${capitalize(parent.entity?.key ?? parent.field)}`;
	}
	for (let count = 2; shared.taken.has(name); count++)
		name = `${wanted}${count}`;

	const builder = { decision, model, all, shared, operation, entity, route };
	const made = BUILDERS[kind](builder);
	if ("left" in made) return made;
	return {
		name,
		uses: made.uses,
		assumptions: made.assumptions ?? [],
		useCase: {
			...made.useCase,
			route: routeSpec(operation, model),
			access: accessOf(decision, made.claims),
		},
	};
}

interface Context {
	readonly decision: Decision;
	readonly model: Model;
	readonly all: readonly Decision[];
	readonly shared: Shared;
	readonly operation: Operation;
	readonly entity: Entity;
	readonly route: ContractRoute;
}

type Made =
	| {
			readonly useCase: Json;
			readonly uses: ReadonlySet<Entity>;
			readonly claims: Readonly<Record<string, string>>;
			readonly assumptions?: readonly string[];
	  }
	| { readonly left: string };

/** The `owner` of a standard use case that checks what `authority` says; `undefined` when none can. */
function ownerOption(
	authority: Authority,
	model: Model,
):
	| { readonly owner?: Json; readonly claims: Record<string, string> }
	| undefined {
	if (authority === "any") return { claims: {} };
	if (authority.through.length > 0 || authority.claim) return undefined;
	const context = callerKey(model);
	return {
		owner: { key: authority.key, context },
		claims: { [context]: "subject" },
	};
}

const generic = (
	use: string,
	{ entity }: Context,
	options: Json,
	claims: Readonly<Record<string, string>>,
	assumptions: readonly string[] = [],
): Made => ({
	useCase: {
		generic: use,
		repository: entity.repository,
		...(Object.keys(options).length > 0 ? { options } : {}),
	},
	uses: new Set([entity]),
	claims,
	assumptions,
});

/** The steps of a use case, from its input to its answer. */
function explicit(
	steps: Steps,
	input: Json,
	response: unknown,
	result: unknown,
	assumptions: readonly string[] = [],
): Made {
	steps.add({ return: result });
	return {
		useCase: {
			input: { fields: input },
			response,
			...(Object.keys(steps.context).length > 0
				? { context: { fields: steps.context } }
				: {}),
			dependencies: steps.dependencies,
			...(steps.errors.size > 0 ? { errors: [...steps.errors] } : {}),
			implementation: { steps: steps.steps },
		},
		uses: steps.uses,
		claims: steps.claims,
		assumptions,
	};
}

const stepsOf = ({ decision, model, entity, shared }: Context): Steps =>
	new Steps(
		model,
		decision.forbidden
			? exceptionOf(
					shared,
					`${entity.name}NotAllowed`,
					`This ${entity.name} belongs to someone else.`,
					403,
				)
			: { core: NOT_FOUND },
	);

/** The input of the ids a path names before the entity. */
const parentInput = (parents: readonly Reference[]): Json =>
	Object.fromEntries(
		parents.map(({ field, entity }) => [field, entity ? "id" : "text"]),
	);

// ------------------------------------------------------------------ a builder per kind

function register({ entity, route, ...rest }: Context): Made {
	const answer = answerOf(entity, route);
	if (typeof answer === "string") return { left: answer };
	if (answer.as === undefined) {
		return {
			left: `the standard sign-up answers { ${entity.key}: {...} }, not the keys on their own`,
		};
	}
	const missing = missingValues(entity, route, []);
	if (missing) return { left: missing };
	const values = defaultsOf(entity, route);
	return generic(
		"register",
		{ entity, route, ...rest },
		{ as: answer.as, ...(Object.keys(values).length > 0 ? { values } : {}) },
		{},
	);
}

function login(context: Context): Made {
	const { entity, route } = context;
	const key = resourceKey(route.answer);
	const extra = (route.answer?.fields ?? []).filter(
		({ name }) => name !== "token" && name !== key?.name,
	);
	if (extra.length > 0 || (key?.type && "fields" in key.type)) {
		return {
			left: `the standard log-in answers { ${entity.key}, token }, with no other key`,
		};
	}
	return generic(
		"login",
		context,
		{
			as: key?.name ?? entity.key,
			token: { secret: { env: "JWT_SECRET" } },
		},
		{},
		key
			? []
			: [
					`${context.operation.label} answers ${entity.key} beside the token, its password masked.`,
				],
	);
}

/** The values a create gives a field the body does not: its default in the contract. */
function defaultsOf(entity: Entity, route: ContractRoute): Json {
	const given = new Set(route.body?.fields.map(({ name }) => name));
	return Object.fromEntries(
		[...entity.fields.values()]
			.filter(({ name, value }) => value !== undefined && !given.has(name))
			.map(({ name, value }) => [name, value]),
	);
}

/** Why a create cannot be built: a required field nothing gives. */
function missingValues(
	entity: Entity,
	route: ContractRoute,
	known: readonly string[],
): string | undefined {
	const given = new Set([
		...known,
		...(route.body?.fields ?? []).map(({ name }) => name),
	]);
	const missing = [...entity.fields.values()]
		.filter(
			({ name, optional, value }) =>
				!optional && value === undefined && !given.has(name),
		)
		.map(({ name }) => name);
	return missing.length === 0
		? undefined
		: `nothing gives ${missing.join(", ")}: make it optional or give it a value in the contract, as in "${entity.name} { ${missing[0]}: integer = 0 }"`;
}

/** An object with the id of another entity inside: steps have no loop to check it. */
const nestedReference = (
	fields: readonly ContractField[],
	model: Model,
	depth = 0,
): string | undefined => {
	for (const { name, type, list } of fields) {
		const target = /^(.+?)(?:Ids?|_ids?)$/.exec(name)?.[1];
		if (
			(depth > 0 || list) &&
			target &&
			model.entities.has(pascal(singular(target)))
		) {
			return name;
		}
		const inner = type && "fields" in type ? type.fields : [];
		const found = nestedReference(inner, model, depth + 1);
		if (found) return found;
	}
	return undefined;
};

function create(context: Context): Made {
	const { decision, entity, route, operation, model } = context;
	const answer = answerOf(entity, route);
	if (typeof answer === "string") return { left: answer };
	const body = route.body?.fields ?? [];
	if (body.some(({ name }) => name === "id")) {
		return {
			left: "the caller gives the id: choose the id strategy of the entity",
		};
	}
	const nested = nestedReference(body, model);
	if (nested) {
		return {
			left: `steps have no loop to check each ${nested}: write it in code`,
		};
	}
	const { owner } = entity;
	const parent = operation.parents.at(-1);
	const missing = missingValues(entity, route, [
		...(parent ? [parent.field] : []),
		...(owner && !decision.public ? [owner.field] : []),
	]);
	if (missing) return { left: missing };
	const defaults = defaultsOf(entity, route);

	const named = new Set(body.map(({ name }) => name));
	const references = [...entity.references.values()].filter(
		({ field }) => field === parent?.field || named.has(field),
	);
	if (
		references.length === 0 &&
		decision.guards.length === 0 &&
		answer.as !== undefined
	) {
		const own = owner && !owner.given && !decision.public;
		const caller = callerKey(model);
		return generic(
			"create",
			context,
			{
				as: answer.as,
				...(own ? { owner: { key: owner.field, context: caller } } : {}),
				...(Object.keys(defaults).length > 0 ? { values: defaults } : {}),
			},
			own ? { [caller]: "subject" } : {},
		);
	}

	const steps = stepsOf(context);
	const loaded = steps.parents(operation.parents);
	for (const reference of references) {
		const { field, entity: target } = reference;
		const authority = decision.named.get(field) ?? "any";
		if (!target) {
			if (authority !== "any" && authority.claim) {
				steps.ensure(
					"equals",
					`$input.${field}`,
					{ core: NOT_FOUND },
					steps.caller(authority.claim),
				);
			}
			continue;
		}
		const optional = entity.fields.get(field)?.optional;
		if (optional) {
			return {
				left: `${field} may be absent, and steps have no branch to check it only when it is there: write it in code`,
			};
		}
		const name = loaded.get(field) ?? steps.load(target, `$input.${field}`);
		loaded.set(field, name);
		if (authority !== "any") steps.owned(name, authority);
	}
	const values: Json = {};
	for (const { name } of entity.fields.values()) {
		if (named.has(name) || name === parent?.field)
			values[name] = `$input.${name}`;
		else if (owner?.field === name && !decision.public) {
			values[name] = steps.caller();
		} else if (Object.hasOwn(defaults, name)) {
			values[name] = literal(defaults[name]);
		}
	}
	for (const guard of decision.guards)
		guardSteps(guard, steps, context, values, loaded);
	const built = steps.name("built");
	const saved = steps.name("saved");
	steps.add({ build: entity.name, values, as: built });
	steps.add({
		create: steps.repository(entity),
		value: `$${built}`,
		as: saved,
	});
	return explicit(
		steps,
		{
			...parentInput(operation.parents),
			...Object.fromEntries(
				body.map(({ name, optional }) => [
					name,
					fieldSpec(entity.fields.get(name) as EntityField, { optional }),
				]),
			),
		},
		answer.response,
		answer.give(saved),
	);
}

/** A check before a create: a count under its limit, or that there is none yet. */
function guardSteps(
	{ where, state, limit, status }: Guard,
	steps: Steps,
	{ entity, shared }: Context,
	values: Json,
	loaded: ReadonlyMap<string, string>,
): void {
	const repository = steps.repository(entity);
	const query = {
		where: {
			...Object.fromEntries(where.map((name) => [name, values[name]])),
			...(state ? { [state.field]: literal(state.value) } : {}),
		},
	};
	if (limit === undefined) {
		const as = steps.name("held");
		steps.add({ find: `${repository}.exists`, args: [query], as });
		steps.ensure(
			"false",
			`$${as}`,
			exceptionOf(
				shared,
				`${entity.name}AlreadyExists`,
				`There is such a ${entity.name} already.`,
				status,
			),
		);
		return;
	}
	const as = steps.name("count");
	steps.add({ find: `${repository}.count`, args: [query], as });
	steps.ensure(
		"lessThan",
		`$${as}`,
		exceptionOf(
			shared,
			`${entity.name}LimitReached`,
			`No more ${entity.repository} can be added.`,
			status,
		),
		typeof limit === "number"
			? limit
			: `$${loaded.get(limit.reference.field)}.${limit.field}`,
	);
}

/** Loads the entity of a route on one of them, with what its path names and who may reach it. */
function reach(context: Context, steps: Steps): string {
	const { entity, operation, decision } = context;
	const id = operation.self && entity.account ? steps.caller() : "$input.id";
	const name = steps.load(entity, id);
	if (operation.parents.length > 0) {
		steps.parents(operation.parents, { name, entity });
	}
	if (decision.authority !== "any") steps.owned(name, decision.authority);
	return name;
}

/** The `owner` a standard use case on one entity takes, when it can serve the route. */
function standard(context: Context) {
	const { operation, decision, model } = context;
	if (operation.parents.length > 0 || operation.self || decision.forbidden) {
		return undefined;
	}
	return ownerOption(decision.authority, model);
}

const idInput = ({ operation, entity }: Context): Json =>
	operation.self && entity.account
		? {}
		: { ...parentInput(operation.parents), id: "id" };

function get(context: Context): Made {
	const { entity, route } = context;
	if (route.query.length > 0) return { left: queryReason(route.query) };
	const answer = answerOf(entity, route);
	if (typeof answer === "string") return { left: answer };
	const option = standard(context);
	if (option && answer.as !== undefined) {
		const { claims, ...owner } = option;
		return generic("get", context, { as: answer.as, ...owner }, claims);
	}
	const steps = stepsOf(context);
	const name = reach(context, steps);
	return explicit(steps, idInput(context), answer.response, answer.give(name));
}

const queryReason = (query: readonly string[]): string =>
	`its query (${query.join(", ")}) filters by keys that may be absent: write it in code`;

function list(context: Context): Made {
	const { entity, route, operation, decision, model } = context;
	const filters = route.query.filter((name) => !/^(limit|offset)$/.test(name));
	if (filters.length > 0) return { left: queryReason(filters) };
	const { answer } = route;
	const key = answer?.fields.find(
		({ name }) => !/^(total|limit|offset)$/.test(name),
	);
	if (
		answer?.fields.some(
			({ name }) => name !== key?.name && !/^(total|limit|offset)$/.test(name),
		) ||
		(key?.type && "fields" in key.type) ||
		(answer?.list && answer.fields.length > 0)
	) {
		return {
			left: "it answers some keys of each entity, and steps have no loop to choose them: write it in code",
		};
	}
	const page = `${operation.label} gives the newest first, 100 a page at most, by "limit" and "offset".`;
	const option =
		operation.parents.length === 0
			? ownerOption(decision.authority, model)
			: undefined;
	const paged = answer === undefined || (!answer.list && key?.name === "items");
	if (option && paged) {
		const { claims, ...owner } = option;
		return generic("list", context, owner, claims, [page]);
	}

	const steps = stepsOf(context);
	const where: Json = {};
	const { authority } = decision;
	const loaded = steps.parents(operation.parents);
	const direct = operation.parents.at(-1);
	if (direct) {
		if (
			!entity.references.has(direct.field) &&
			entity.owner?.field !== direct.field
		) {
			return {
				left: `nothing says how a ${entity.name} refers to ${direct.field}`,
			};
		}
		where[direct.field] = `$input.${direct.field}`;
	}
	if (authority !== "any") {
		const [first, ...through] = authority.through;
		if (authority.claim) {
			if (direct?.field !== authority.key) {
				where[authority.key] = steps.caller(authority.claim);
			} else {
				steps.ensure(
					"equals",
					`$input.${authority.key}`,
					{ core: NOT_FOUND },
					steps.caller(authority.claim),
				);
			}
		} else if (first === undefined) {
			const caller = steps.caller();
			if (where[authority.key] !== undefined) {
				steps.ensure(
					"equals",
					where[authority.key],
					{ core: NOT_FOUND },
					caller,
				);
			}
			where[authority.key] = caller;
		} else {
			const name = loaded.get(first.field);
			if (name === undefined) {
				return {
					left: `it lists across every ${first.entity?.name ?? first.field}, and only a list under one can check whose it is`,
				};
			}
			steps.owned(name, { ...authority, through });
		}
	}
	const as = steps.name("page");
	steps.add({
		find: `${steps.repository(entity)}.findPage`,
		args: [
			{
				...(Object.keys(where).length > 0 ? { where } : {}),
				orderBy: [{ key: "createdAt", direction: "desc" }],
				limit: "$input.limit",
				offset: "$input.offset",
			},
		],
		as,
	});
	const counts = (answer?.fields ?? []).filter(
		({ name }) => name !== key?.name,
	);
	const bare = answer?.list === true;
	const under = key?.name ?? "items";
	return explicit(
		steps,
		{
			...parentInput(operation.parents),
			limit: { type: "integer", with: { min: 1, max: 100 }, optional: true },
			offset: {
				type: "integer",
				with: { min: 0, max: Number.MAX_SAFE_INTEGER },
				optional: true,
			},
		},
		bare
			? `${entity.name}[]`
			: {
					fields: {
						[under]: `${entity.name}[]`,
						...Object.fromEntries(counts.map(({ name }) => [name, "integer"])),
					},
				},
		bare
			? `$${as}.items`
			: {
					[under]: `$${as}.items`,
					...Object.fromEntries(
						counts.map(({ name }) => [name, `$${as}.${name}`]),
					),
				},
		[page],
	);
}

/** Why a body cannot change the entity with steps; `undefined` when it can. */
function unchangeable(
	{ entity, all, model }: Context,
	body: readonly ContractField[],
): string | undefined {
	for (const { name } of body) {
		if (entity.account && /^(email|password)$/.test(name)) {
			return `${name} is what ${entity.name} signs in with: use changePassword, or write it in code`;
		}
		if (entity.references.has(name) || entity.owner?.field === name) {
			return `it changes ${name}, what it belongs to: write who may, in code`;
		}
		if (entity.sensitive.has(name)) return `it changes ${name}, a secret`;
		const guarded = all.some(
			({ operation, guards }) =>
				operation.entity === entity &&
				guards.some(
					({ where, state }) => where.includes(name) || state?.field === name,
				),
		);
		if (guarded) {
			return `it changes ${name}, which a rule of the create counts: check it there too`;
		}
	}
	const nested = nestedReference(body, model);
	return (
		nested && `steps have no loop to check each ${nested}: write it in code`
	);
}

/** The keys every update of the entity takes, which the standard one would take. */
function changedBy(entity: Entity, all: readonly Decision[]): Set<string> {
	const keys = new Set<string>();
	for (const { operation, move } of all) {
		if (operation.entity !== entity) continue;
		if (operation.kind === "update") {
			for (const { name } of operation.route.body?.fields ?? []) keys.add(name);
		}
		if (move) keys.add(move.field);
		if (operation.kind === "action") {
			for (const { name } of operation.route.body?.fields ?? []) keys.add(name);
		}
	}
	return keys;
}

function update(context: Context): Made {
	const { entity, route, all } = context;
	const body = (route.body?.fields ?? []).filter(({ name }) => name !== "id");
	if (body.length === 0)
		return { left: "the contract does not say what it changes" };
	const reason = unchangeable(context, body);
	if (reason) return { left: reason };
	const answer = answerOf(entity, route);
	if (typeof answer === "string") return { left: answer };
	const partial = route.method === "patch";
	const every = changedBy(entity, all);
	for (const { name } of body) entity.change.add(name);
	const option = standard(context);
	if (
		option &&
		answer.as !== undefined &&
		partial &&
		every.size === body.length
	) {
		const { claims, ...owner } = option;
		return generic("update", context, { as: answer.as, ...owner }, claims);
	}
	const steps = stepsOf(context);
	const name = reach(context, steps);
	const inputs = body.map((field) => ({
		...field,
		optional:
			partial ||
			field.optional ||
			(entity.fields.get(field.name)?.optional ?? false),
	}));
	for (const { name: key, optional } of inputs) {
		steps.add({
			change: `$${name}`,
			key,
			value: `$input.${key}`,
			...(optional ? { ifPresent: true } : {}),
		});
	}
	const saved = steps.name("saved");
	steps.add({ update: steps.repository(entity), value: `$${name}`, as: saved });
	return explicit(
		steps,
		{
			...idInput(context),
			...Object.fromEntries(
				inputs.map(({ name: key, optional }) => [
					key,
					fieldSpec(entity.fields.get(key) as EntityField, { optional }),
				]),
			),
		},
		answer.response,
		answer.give(saved),
	);
}

function action(context: Context): Made {
	const { entity, route, decision, shared } = context;
	const { move } = decision;
	if (!move) return { left: "the contract does not say what it changes" };
	const answer = answerOf(entity, route);
	if (typeof answer === "string") return { left: answer };
	const body = route.body?.fields ?? [];
	const unknown = body.filter(({ name }) => !entity.fields.has(name));
	if (unknown.length > 0) {
		return {
			left: `nothing says where ${unknown.map(({ name }) => name).join(", ")} of its body goes`,
		};
	}
	const reason = unchangeable(context, body);
	if (reason) return { left: reason };
	const steps = stepsOf(context);
	const name = reach(context, steps);
	if (move.from !== undefined) {
		steps.ensure(
			"equals",
			`$${name}.${move.field}`,
			exceptionOf(
				shared,
				`${entity.name}Not${pascal(move.from)}`,
				`The ${move.field} of this ${entity.name} is not ${move.from}.`,
				move.status ?? 409,
			),
			literal(move.from),
		);
	}
	entity.change.add(move.field);
	for (const { name: key, optional } of body) {
		entity.change.add(key);
		steps.add({
			change: `$${name}`,
			key,
			value: `$input.${key}`,
			...(optional ? { ifPresent: true } : {}),
		});
	}
	steps.add({ change: `$${name}`, key: move.field, value: literal(move.to) });
	const saved = steps.name("saved");
	steps.add({ update: steps.repository(entity), value: `$${name}`, as: saved });
	return explicit(
		steps,
		{
			...idInput(context),
			...Object.fromEntries(
				body.map(({ name: key, optional }) => [
					key,
					fieldSpec(entity.fields.get(key) as EntityField, { optional }),
				]),
			),
		},
		answer.response,
		answer.give(saved),
	);
}

function remove(context: Context): Made {
	const { entity, route } = context;
	const answer = answerOf(entity, route);
	if (typeof answer === "string") return { left: answer };
	const option = standard(context);
	if (option && answer.as !== undefined) {
		const { claims, ...owner } = option;
		return generic(
			"delete",
			context,
			{ ...(route.status === 204 ? {} : { as: answer.as }), ...owner },
			claims,
		);
	}
	const steps = stepsOf(context);
	const name = reach(context, steps);
	const deleted = steps.name("deleted");
	steps.add({
		delete: steps.repository(entity),
		value: `$${name}`,
		as: deleted,
	});
	return explicit(
		steps,
		idInput(context),
		answer.response,
		answer.give(deleted),
	);
}

const BUILDERS: Readonly<
	Record<Exclude<Operation["kind"], "other">, (context: Context) => Made>
> = { register, login, create, get, list, update, delete: remove, action };
