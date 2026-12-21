import type {
	ContractField,
	ContractRoute,
	ContractShape,
	FieldType,
	HttpContract,
} from "./types";
import { camel, pascal, plural, singular, typeByName } from "./words";

/** A field of an entity, gathered from the bodies and the lines that name it. */
export interface EntityField {
	readonly name: string;
	type?: FieldType;
	optional: boolean;
	readonly list: boolean;
	value?: string | number | boolean;
}

/** A field that holds the id of something else. */
export interface Reference {
	readonly field: string;
	/** The entity it names; absent when the contract only names its id in a path. */
	readonly entity?: Entity;
}

export interface Entity {
	readonly name: string;
	/** The key an answer holds it under. */
	readonly key: string;
	readonly repository: string;
	readonly fields: Map<string, EntityField>;
	readonly references: Map<string, Reference>;
	readonly change: Set<string>;
	readonly unique: Set<string>;
	readonly sensitive: Set<string>;
	/** Whether it signs in: an email and a password. */
	account: boolean;
	/** The field that holds who created it, or who it names. */
	owner?: { readonly field: string; readonly given: boolean };
}

/** What a route does. */
type OperationKind =
	| "register"
	| "login"
	| "create"
	| "get"
	| "list"
	| "update"
	| "delete"
	| "action"
	| "other";

export interface Operation {
	readonly route: ContractRoute;
	readonly kind: OperationKind;
	/** The method and the path, as the contract writes them after the base path. */
	readonly label: string;
	readonly entity?: Entity;
	/** What the path names before the entity, the closest last. */
	readonly parents: readonly Reference[];
	/** Whether the entity is the caller (`/me`), or only theirs (`/me/books`). */
	readonly self: boolean;
	/** The last word of the path of an action: `cancel`. */
	readonly verb?: string;
}

export interface Model {
	readonly basePath: string;
	readonly operations: readonly Operation[];
	readonly entities: ReadonlyMap<string, Entity>;
	/** The entity that signs in. */
	readonly account?: Entity;
	/** The keys written with two types: `Book.copies` as an integer here and a text there. */
	readonly conflicts: readonly string[];
}

/** The keys of an answer that are about the page or the session, not the resource. */
const ANSWER_WORDS: ReadonlySet<string> = new Set([
	"token",
	"total",
	"limit",
	"offset",
]);
const SELF = /^(me|self|profile|account)$/i;
const BASE = /^(api|rest|v\d+)$/i;

type Segments = ContractRoute["path"];

/** `/api` and `/v1`, when every route starts with them. */
function baseOf(routes: readonly ContractRoute[]): string[] {
	const base: string[] = [];
	for (;;) {
		const at = base.length;
		const word = routes[0]?.path[at]?.text;
		if (
			word === undefined ||
			!BASE.test(word) ||
			!routes.every(
				({ path }) => path[at]?.text === word && path.length > at + 1,
			)
		) {
			return base;
		}
		base.push(word);
	}
}

/** The one key of an answer that holds the resource: `event` of `{ event }` or `{ event, token }`. */
export function resourceKey(
	answer: ContractShape | undefined,
): ContractField | undefined {
	const keys = (answer?.fields ?? []).filter(
		({ name }) => !ANSWER_WORDS.has(name),
	);
	const [only] = keys;
	return keys.length === 1 &&
		only !== undefined &&
		only.name !== "id" &&
		(only.type === undefined || "fields" in only.type)
		? only
		: undefined;
}

const has = (shape: ContractShape | undefined, name: string): boolean =>
	shape?.name === name ||
	(shape?.fields.some((field) => field.name === name) ?? false);

/** Whether an answer holds many: `[book]`, `{ books }`, `{ items, total }`. */
function answersMany(answer: ContractShape | undefined): boolean {
	if (answer === undefined || answer.list) return true;
	const key = resourceKey(answer);
	return (
		key !== undefined &&
		(key.list || key.name === "items" || singular(key.name) !== key.name)
	);
}

/** What a path names: the pairs of a collection and an id, and the word after them. */
function partsOf(path: Segments): {
	readonly pairs: readonly { readonly word: string }[];
	readonly last?: string;
	readonly mine: boolean;
	readonly odd: boolean;
} {
	const pairs: { word: string }[] = [];
	let word: string | undefined;
	let mine = false;
	let odd = false;
	for (const segment of path) {
		// A word that starts with a digit names no entity.
		if (!segment.param && /^\d/.test(segment.text)) odd = true;
		if (!segment.param) {
			if (word !== undefined && SELF.test(word)) mine = true;
			else if (word !== undefined) odd = true;
			word = segment.text;
		} else if (word === undefined) odd = true;
		else {
			pairs.push({ word });
			word = undefined;
		}
	}
	return { pairs, ...(word === undefined ? {} : { last: word }), mine, odd };
}

class Builder {
	readonly entities = new Map<string, Entity>();
	readonly conflicts: string[] = [];
	/** The entity each word of a path is about. */
	private readonly named = new Map<string, string>();

	constructor(
		private readonly contract: HttpContract,
		private readonly reserved: ReadonlySet<string>,
	) {}

	nameOf(word: string): string {
		return this.named.get(word) ?? pascal(singular(word));
	}

	/** Learns the name of what a word of a path holds, from what the route answers. */
	learn(word: string, answer: ContractShape | undefined): void {
		const key = resourceKey(answer);
		const name =
			answer?.name ?? (key?.name === "items" ? undefined : key?.name);
		if (name !== undefined && !this.named.has(word)) {
			this.named.set(word, pascal(singular(name)));
		}
	}

	entity(name: string): Entity {
		const found = this.entities.get(name);
		if (found) return found;
		// A name @afora/core exports cannot be declared.
		const declared = this.reserved.has(name) ? `${name}Entity` : name;
		const made: Entity = {
			name: declared,
			key: camel(name),
			repository: plural(declared),
			fields: new Map(),
			references: new Map(),
			change: new Set(),
			unique: new Set(),
			sensitive: new Set(),
			account: false,
		};
		this.entities.set(name, made);
		for (const field of this.contract.entities.get(name) ?? []) {
			this.field(made, field, true);
		}
		return made;
	}

	/** Adds what `field` says to the entity; what a declared line says stays. */
	field(entity: Entity, field: ContractField, taken: boolean): void {
		const known = entity.fields.get(field.name);
		const type = field.type ?? known?.type;
		if (known === undefined) {
			entity.fields.set(field.name, {
				name: field.name,
				...(type === undefined ? {} : { type }),
				optional: field.optional || !taken,
				list: field.list,
				...(field.value === undefined ? {} : { value: field.value }),
			});
			return;
		}
		if (field.type !== undefined && known.type !== undefined) {
			const [one, other] = [known.type, field.type];
			const same =
				"base" in one && "base" in other
					? one.base === other.base &&
						[one.min, one.max].every(
							(bound, at) =>
								bound === undefined ||
								[other.min, other.max][at] === undefined ||
								bound === [other.min, other.max][at],
						)
					: JSON.stringify(one) === JSON.stringify(other);
			if (!same) {
				this.conflicts.push(`${entity.name}.${field.name}`);
			} else if ("base" in one && "base" in other) {
				// The bounds one place gives are kept where another gives none.
				known.type = {
					...one,
					...other,
					...{ min: other.min ?? one.min, max: other.max ?? one.max },
				};
				if (known.type.min === undefined)
					delete (known.type as { min?: number }).min;
				if (known.type.max === undefined)
					delete (known.type as { max?: number }).max;
			}
		} else if (type !== undefined) known.type = type;
		if (taken) known.optional &&= field.optional;
		if (field.value !== undefined) known.value ??= field.value;
	}
}

/** The kind of a route, by its method, its path and what it takes and answers. */
function kindOf(
	route: ContractRoute,
	parts: ReturnType<typeof partsOf>,
	nameOf: (word: string) => string,
): OperationKind {
	const { method, body, answer } = route;
	const { last, pairs, odd } = parts;
	const item = last === undefined && pairs.length > 0;
	const self = last !== undefined && SELF.test(last) && pairs.length === 0;
	const parent = pairs.at(-1)?.word;
	const key = resourceKey(answer);
	const answersParent =
		parent !== undefined &&
		key !== undefined &&
		pascal(singular(key.name)) === nameOf(parent) &&
		!key.list;
	if (odd) return "other";
	if (method === "post") {
		if (has(body, "password")) {
			if (has(answer, "token")) {
				return body?.fields.every(({ name }) => /^(email|password)$/.test(name))
					? "login"
					: "other";
			}
			return has(body, "email") && pairs.length === 0 ? "register" : "other";
		}
		if (item || last === undefined || has(answer, "token")) return "other";
		if (
			parent !== undefined &&
			(answersParent ||
				(key === undefined && body === undefined && singular(last) === last))
		) {
			return "action";
		}
		return body === undefined && answer === undefined && parent === undefined
			? "other"
			: "create";
	}
	if (method === "get") {
		if (item || self) return "get";
		return last !== undefined && answersMany(answer) ? "list" : "other";
	}
	if (method === "delete") return item || self ? "delete" : "other";
	if (item || self) return "update";
	return answersParent ? "update" : "other";
}

/**
 * What the routes say of the domain: the entities, what each route does to
 * one, and who signs in. Names come from the answers, then from the paths.
 */
export function modelOf(
	contract: HttpContract,
	reserved: ReadonlySet<string>,
): Model {
	const { routes } = contract;
	const base = baseOf(routes);
	const builder = new Builder(contract, reserved);
	const read = routes.map((route) => ({
		route,
		parts: partsOf(route.path.slice(base.length)),
	}));
	// A create names its entity best, then a route on one of them.
	for (const { route, parts } of read) {
		const { last } = parts;
		if (route.method === "post" && last && !has(route.answer, "token")) {
			const key = resourceKey(route.answer)?.name;
			const parent = parts.pairs.at(-1)?.word;
			if (
				parent === undefined ||
				key === undefined ||
				(pascal(singular(key)) !== builder.nameOf(parent) &&
					singular(parent) !== key)
			) {
				builder.learn(last, route.answer);
			}
		}
	}
	for (const { route, parts } of read) {
		const word = parts.pairs.at(-1)?.word;
		if (word && parts.last === undefined) builder.learn(word, route.answer);
	}

	const kinds = read.map(({ route, parts }) =>
		kindOf(route, parts, (word) => builder.nameOf(word)),
	);
	const entityNames = read.map(
		({ route, parts }, index): string | undefined => {
			const kind = kinds[index];
			const { last, pairs } = parts;
			const parent = pairs.at(-1)?.word;
			if (kind === "other") return undefined;
			if (kind === "login") {
				const key = resourceKey(route.answer)?.name;
				return key === undefined ? undefined : pascal(singular(key));
			}
			if (kind === "action" || (kind === "update" && last && parent)) {
				return parent && builder.nameOf(parent);
			}
			if (last !== undefined && SELF.test(last)) return undefined;
			const word = last ?? parent;
			return word === undefined ? undefined : builder.nameOf(word);
		},
	);
	const signedIn = kinds.indexOf("login");
	const registered = kinds.filter((kind) => kind === "register").length === 1;
	const accountName =
		entityNames[signedIn] ??
		(registered ? entityNames[kinds.indexOf("register")] : undefined);
	const account =
		accountName === undefined ? undefined : builder.entity(accountName);
	if (account) account.account = true;
	for (const name of entityNames) if (name) builder.entity(name);
	for (const [index, name] of entityNames.entries()) {
		if (kinds[index] === "register" && name)
			builder.entity(name).account = true;
	}

	/** The reference a word of a path makes: its entity, when a route or a line says what it is. */
	const referenceOf = (word: string): Reference => {
		const name = builder.nameOf(word);
		const entity =
			builder.entities.get(name) ??
			(contract.entities.has(name) ? builder.entity(name) : undefined);
		return {
			field: `${camel(name)}Id`,
			...(entity === undefined ? {} : { entity }),
		};
	};

	const operations = read.map(({ route, parts }, index): Operation => {
		const kind = kinds[index] as OperationKind;
		const name = entityNames[index];
		const self = parts.last !== undefined && SELF.test(parts.last);
		const entity = name
			? builder.entity(name)
			: self || kind === "login"
				? account
				: undefined;
		const item =
			parts.last === undefined ||
			kind === "action" ||
			(kind === "update" && !self);
		const before = item ? parts.pairs.slice(0, -1) : parts.pairs;
		const path = route.path.slice(base.length);
		return {
			route,
			kind: entity === undefined ? "other" : kind,
			label: `${route.method.toUpperCase()} /${path.map(({ text, param }) => (param ? `{${text}}` : text)).join("/")}`,
			...(entity === undefined ? {} : { entity }),
			parents: before.map(({ word }) => referenceOf(word)),
			self: self || parts.mine,
			...(kind === "action" ? { verb: parts.last as string } : {}),
		};
	});

	fieldsOf(operations, builder, account);
	return {
		basePath: base.length === 0 ? "" : `/${base.join("/")}`,
		operations,
		entities: builder.entities,
		...(account === undefined ? {} : { account }),
		conflicts: [...new Set(builder.conflicts)],
	};
}

/** The fields, the references and the owner of each entity, from the bodies and the paths. */
function fieldsOf(
	operations: readonly Operation[],
	builder: Builder,
	account: Entity | undefined,
): void {
	const creates = operations.filter(
		({ kind }) => kind === "create" || kind === "register",
	);
	for (const { route, entity, parents } of creates) {
		if (!entity) continue;
		const parent = parents.at(-1);
		if (parent) {
			entity.references.set(parent.field, parent);
			builder.field(
				entity,
				{
					name: parent.field,
					optional: false,
					list: false,
					type: { base: parent.entity ? "id" : "text" },
				},
				true,
			);
		}
		for (const field of route.body?.fields ?? []) {
			if (entity.account && /^(email|password)$/.test(field.name)) continue;
			builder.field(entity, field, true);
		}
	}
	for (const { route, entity, kind } of operations) {
		if (!entity || kind !== "update") continue;
		for (const field of route.body?.fields ?? []) {
			if (entity.account && /^(email|password)$/.test(field.name)) continue;
			builder.field(entity, { ...field, optional: true }, false);
		}
	}
	// A type an answer gives, where no body gives one.
	for (const { route, entity } of operations) {
		if (!entity) continue;
		const key = resourceKey(route.answer);
		const keys =
			key?.type && "fields" in key.type
				? key.type.fields
				: (route.answer?.fields ?? []);
		for (const { name, type } of keys) {
			const known = entity.fields.get(name);
			if (known && known.type === undefined && type !== undefined) {
				known.type = type;
			}
		}
	}
	for (const entity of builder.entities.values()) {
		for (const field of entity.fields.values()) {
			const named = /^(.+?)(?:Id|_id)$/.exec(field.name)?.[1];
			const target = named && builder.entities.get(pascal(named));
			if (target && !field.list && !entity.references.has(field.name)) {
				entity.references.set(field.name, {
					field: field.name,
					entity: target,
				});
				field.type = { base: "id" };
			}
			field.type ??= typeByName(field.name);
		}
	}
	for (const entity of builder.entities.values()) {
		const made = creates.filter((operation) => operation.entity === entity);
		if (
			entity.account ||
			made.length === 0 ||
			made.some(({ route }) => route.token.kind === "none")
		) {
			continue;
		}
		const given = new Set(
			made.flatMap(({ route, parents }) => [
				...(route.body?.fields ?? []).map(({ name }) => name),
				...parents.map(({ field }) => field),
			]),
		);
		const field = account ? `${account.key}Id` : "ownerId";
		// A declared `authorId` that no body gives is who the caller is.
		const declared = [...entity.fields.keys()].filter(
			(name) => /(Id|_id)$/.test(name) && !given.has(name),
		);
		const own =
			!given.has(field) && declared.length === 1
				? (declared[0] as string)
				: field;
		entity.owner = { field: own, given: given.has(own) };
		if (!given.has(own)) entity.references.delete(own);
		const type = { base: account ? "id" : "text" };
		const known = entity.fields.get(own);
		if (known) known.type = type;
		else {
			entity.fields.set(own, { name: own, type, optional: false, list: false });
		}
	}
}
