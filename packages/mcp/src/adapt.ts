import type { ResolvedSpec, Spec, SpecIssue } from "@afora/codegen";
import type { Card } from "./cards";

/**
 * A card written with the names of a spec: each name its `names` lists is
 * swapped for a declaration of that kind the spec has, when the result is
 * still a valid spec. Pure, with no Node API: the caller validates.
 */

type Kind = Card["names"][string];
type Json = Record<string, unknown>;

const COLLECTION_OF: Readonly<Record<Kind, string>> = {
	property: "properties",
	blueprint: "blueprints",
	record: "records",
	entity: "entities",
	environment: "environments",
	repository: "repositories",
	exception: "exceptions",
	useCase: "useCases",
	command: "commands",
	output: "outputs",
};

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const at = (value: unknown, ...path: string[]): unknown =>
	path.reduce<unknown>(
		(inner, key) =>
			isObject(inner) && Object.hasOwn(inner, key) ? inner[key] : undefined,
		value,
	);
const objectAt = (value: unknown, ...path: string[]): Json => {
	const found = at(value, ...path);
	return isObject(found) ? found : {};
};
const isText = (value: unknown): value is string => typeof value === "string";
const equal = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);

/** An entry of a `pipe`, or of another list of objects, by what it names. */
const entryName = (value: unknown): unknown =>
	at(value, "sink") ?? at(value, "transform") ?? at(value, "use");

/**
 * `fragment` merged into `spec` as a reader of a card does: what the spec has
 * stays, objects merge key by key, a list of names gains the ones it has not,
 * and an entry of a `pipe` merges into the one of the same sink. Anything else
 * is replaced.
 */
export function mergeFragment(spec: unknown, fragment: unknown): unknown {
	if (isObject(spec) && isObject(fragment)) {
		const merged: Json = { ...spec };
		for (const [key, value] of Object.entries(fragment)) {
			merged[key] = Object.hasOwn(spec, key)
				? mergeFragment(spec[key], value)
				: value;
		}
		return merged;
	}
	if (Array.isArray(spec) && Array.isArray(fragment)) {
		if ([...spec, ...fragment].every(isText)) {
			return [...new Set([...spec, ...fragment])];
		}
		if ([...spec, ...fragment].every((item) => entryName(item))) {
			const merged = [...spec];
			for (const item of fragment) {
				const same = merged.findIndex((one) =>
					equal(entryName(one), entryName(item)),
				);
				if (same < 0) merged.push(item);
				else merged[same] = mergeFragment(merged[same], item);
			}
			return merged;
		}
	}
	return fragment;
}

/** A declaration in scope: of the spec, or of one it extends. */
interface Found {
	readonly kind: Kind;
	readonly spec: Json;
	readonly own: boolean;
}

function scopeOf(
	spec: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
): Map<string, Found> {
	const scope = new Map<string, Found>();
	const seen = new Set<unknown>();
	const add = (from: unknown, own: boolean) => {
		for (const [kind, collection] of Object.entries(COLLECTION_OF)) {
			for (const [name, value] of Object.entries(objectAt(from, collection))) {
				if (!isObject(value) || (scope.has(name) && !own)) continue;
				scope.set(name, { kind: kind as Kind, spec: value, own });
			}
		}
	};
	const visit = (all: Readonly<Record<string, ResolvedSpec>>) => {
		for (const resolved of Object.values(all)) {
			if (seen.has(resolved)) continue;
			seen.add(resolved);
			visit(resolved.extends ?? {});
			add(resolved.spec, false);
		}
	};
	visit(extended);
	add(spec, true);
	return scope;
}

/** The names of the declarations of a spec, and of those it extends. */
export const namesInScope = (
	spec: unknown,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
): string[] => [...scopeOf(spec, extended).keys()];

/** Whether `repository` is the plural of `entity`, as the cards name them. */
const isPluralOf = (repository: string, entity: string) =>
	[`${entity}s`, `${entity}es`, entity.replace(/y$/, "ies")].includes(
		repository,
	) && repository !== entity;

const lower = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);
const upper = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
const singularOf = (plural: string) =>
	plural.replace(/ies$/, "y").replace(/s$/, "");
const kebab = (name: string) =>
	name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Names of the card -> names of the spec, and the words that follow them. */
interface Choice {
	readonly names: ReadonlyMap<string, string>;
	/** `Post` -> `Event`, `Posts` -> `Events`: what the names made from them take. */
	readonly words: readonly (readonly [string, string])[];
	/** Keys of the entity (`authorId`) -> those of the one of the spec. */
	readonly keys: ReadonlyMap<string, string>;
}

/** `name` with the words of a choice swapped: `CreatePost` -> `CreateEvent`. */
const follow = (name: string, { words }: Pick<Choice, "words">): string => {
	if (words.length === 0) return name;
	const by = new Map(words);
	const any = [...by.keys()]
		.sort((a, b) => b.length - a.length)
		.map(escaped)
		.join("|");
	return name.replace(
		new RegExp(`(?:${any})(?![a-z])`, "g"),
		(word) => by.get(word) ?? word,
	);
};

/** Keys whose value is prose or a template, never a name. */
const PROSE = new Set(["message", "title", "topic", "description"]);

function rewrite(
	value: unknown,
	choice: Choice,
	key = "",
	parent = "",
): unknown {
	if (typeof value === "string") {
		if (PROSE.has(key)) return value;
		if (key === "path") return pathOf(value, choice);
		if (key === "scopes") {
			return value.replace(/^[a-z0-9-]+/, (word) => segment(word, choice));
		}
		if (key === "as" && parent === "options") {
			const word = choice.words.find(([from]) => lower(from) === value);
			return word ? lower(word[1]) : value;
		}
		const match = /^([A-Za-z0-9]+)((?:\[\]|\?)*)$/.exec(value);
		const name = match?.[1];
		if (!name) return value;
		const to = choice.names.get(name) ?? choice.keys.get(name);
		return to === undefined ? value : `${to}${match[2]}`;
	}
	if (Array.isArray(value)) {
		return value.map((item) => rewrite(item, choice, key, parent));
	}
	if (!isObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([name, inner]) => [
			choice.names.get(name) ?? name,
			rewrite(inner, choice, name, key),
		]),
	);
}

const segment = (word: string, { words, keys }: Choice): string => {
	for (const [from, to] of words) if (kebab(from) === word) return kebab(to);
	for (const [from, to] of keys) {
		const stem = (key: string) => kebab(key.replace(/Id$/, ""));
		if (`${stem(from)}s` === word) return `${stem(to)}s`;
	}
	return word;
};

const pathOf = (path: string, choice: Choice): string =>
	path
		.split("/")
		.map((part) => {
			const key = /^\{(.+)\}$/.exec(part)?.[1];
			return key === undefined
				? segment(part, choice)
				: `{${choice.keys.get(key) ?? key}}`;
		})
		.join("/");

/** The keys of an entity that hold an id, its own aside. */
function idKeysOf(entity: Json | undefined): string[] {
	const keys = Object.entries(objectAt(entity, "fields"))
		.filter(([, type]) => type === "id")
		.map(([key]) => key);
	const plugins = at(entity, "plugins");
	return Array.isArray(plugins) && plugins.includes("ownable")
		? [...keys, "ownerId"]
		: keys;
}

/** The keys a standard use case of the card takes from the entity: the owner and the `where` of a list. */
function keysAsked(useCase: unknown): string[] {
	const where = at(useCase, "options", "where");
	return [
		at(useCase, "options", "owner", "key"),
		...(Array.isArray(where) ? where : []),
	].filter((key): key is string => isText(key) && key !== "id");
}

/** A combination the spec cannot take, with the reason a reader is told. */
class Refused extends Error {}

/** At most this many combinations of names are validated. */
const TRIES = 12;

export interface Adapted {
	readonly fragment: Json;
	/** Name of the card -> name of the spec, for each that changed. */
	readonly names: Readonly<Record<string, string>>;
	/** The repositories of the spec a name was swapped for. */
	readonly chosen: readonly string[];
	/** The other ones, which it could have been swapped for. */
	readonly others: readonly string[];
	/** The declarations of the fragment the spec does not have. */
	readonly adds: readonly string[];
	/** Why the fragment is the one of the documentation, when no names fit. */
	readonly asWritten?: string;
}

export interface AdaptInput {
	readonly spec: Spec;
	readonly extended?: Readonly<Record<string, ResolvedSpec>>;
	/** The issues of a whole spec. */
	validate(spec: unknown): readonly SpecIssue[];
}

/**
 * The fragment of `card` for `spec`. A repository of the card becomes the one
 * of that name, else each other in the order of the spec, those whose entity
 * signs in last; its entity follows it, and so do the names made from it
 * (`CreatePost`, `/posts`) and the key of the owner. A name the fragment
 * declares anew is kept, and one that is taken by something else refuses the
 * combination. The first combination that adds no issue to the spec is given;
 * with none, the fragment is left as it is written, with the reason.
 */
export function adaptCard(card: Card, input: AdaptInput): Adapted {
	const { spec, validate } = input;
	const scope = scopeOf(spec, input.extended ?? {});
	const key = (issue: SpecIssue) => `${issue.code}@${issue.path.join("/")}`;
	const known = new Set(validate(spec).map(key));
	const listed = Object.entries(card.names);
	const ofKind = (kind: Kind) =>
		[...scope].filter(([, found]) => found.kind === kind);
	const declares = (name: string) =>
		isObject(at(card.fragment, COLLECTION_OF[card.names[name] as Kind], name));
	const entityOf = (repository: string) =>
		listed.find(
			([name, kind]) => kind === "entity" && isPluralOf(repository, name),
		)?.[0];
	// A repository declared with its entity is a new one; another stands for
	// one the spec has.
	const isNew = (repository: string) => {
		const entity = entityOf(repository);
		return declares(repository) && entity !== undefined && declares(entity);
	};
	const repositories = listed
		.filter(([name, kind]) => kind === "repository" && !isNew(name))
		.map(([name]) => name);

	const entitySignsIn = (entity: Json | undefined) => {
		const plugins = at(entity, "plugins");
		return Array.isArray(plugins) && plugins.includes("authenticatable");
	};
	const signsIn = (repository: Found) =>
		entitySignsIn(scope.get(String(repository.spec.entity))?.spec);
	const candidates = (name: string): string[] => {
		if (scope.get(name)?.kind === "repository") return [name];
		return ofKind("repository")
			.sort(([, a], [, b]) => Number(signsIn(a)) - Number(signsIn(b)))
			.map(([other]) => other);
	};

	let reason = "";
	const refuse = (why: string): never => {
		throw new Refused(why);
	};

	const attempt = (
		chosen: ReadonlyMap<string, string>,
	): { fragment: Json; choice: Choice } => {
		const names = new Map<string, string>(chosen);
		const words: [string, string][] = [];
		const keys = new Map<string, string>();
		for (const [from, to] of chosen) {
			const entity = entityOf(from) ?? singularOf(from);
			const target = String(scope.get(to)?.spec.entity);
			words.push([from, to], [entity, target]);
			if (card.names[entity] === "entity") names.set(entity, target);
		}
		const choice: Choice = { names, words, keys };
		/** The exceptions the card only names and the spec has not: declared beside it. */
		const missing: string[] = [];
		const take = (name: string, to: string) => {
			names.set(name, to);
		};
		const free = (name: string, kind: Kind): string => {
			for (const to of [follow(name, choice), name]) {
				const taken = scope.get(to);
				if (!taken && ![...names.values()].includes(to)) return to;
				if (taken?.kind === kind && taken.own && kind !== "useCase") return to;
			}
			return refuse(`the spec already declares "${name}"`);
		};

		for (const [name, kind] of listed) {
			if (names.has(name)) continue;
			if (["useCase", "command", "output"].includes(kind)) continue;
			if (declares(name)) {
				take(name, free(name, kind));
				continue;
			}
			const to = [name, follow(name, choice)].find(
				(other) => scope.get(other)?.kind === kind,
			);
			const ending = name.replace(/^[A-Z][a-z0-9]*/, "");
			const alike =
				kind === "exception"
					? ofKind(kind).filter(
							([other]) => ending !== "" && other.endsWith(ending),
						)
					: [];
			const found = to ?? (alike.length === 1 ? alike[0]?.[0] : undefined);
			if (found === undefined && kind === "exception") {
				const added = free(name, kind);
				missing.push(added);
				take(name, added);
				continue;
			}
			take(name, found ?? refuse(`this spec has no ${kind} for "${name}"`));
		}

		for (const [name, kind] of listed) {
			if (kind !== "useCase") continue;
			const declared = at(card.fragment, "useCases", name);
			if (!isObject(declared)) {
				take(name, referencedUseCase(name, choice));
				continue;
			}
			const repository = names.get(String(declared.repository));
			const same = ofKind("useCase").find(
				([, found]) =>
					found.own &&
					isText(declared.generic) &&
					found.spec.generic === declared.generic &&
					found.spec.repository === repository,
			)?.[0];
			const entity = scope.get(
				String(scope.get(repository ?? "")?.spec.entity),
			);
			const ids = idKeysOf(entity?.spec);
			for (const asked of keysAsked(declared)) {
				const has = isObject(at(entity?.spec, "fields"))
					? Object.hasOwn(objectAt(entity?.spec, "fields"), asked)
					: false;
				if (!entity || has || ids.includes(asked)) continue;
				const mine = at(scope.get(same ?? "")?.spec, "options", "owner", "key");
				// An id of an entity that does not sign in is no one's: not an owner.
				const isOwner = asked === at(declared, "options", "owner", "key");
				const fit = ids.filter((id) => {
					const of = scope.get(upper(id.replace(/Id$/, "")));
					return !isOwner || of?.kind !== "entity" || entitySignsIn(of.spec);
				});
				const id = isText(mine) ? mine : fit.length === 1 ? fit[0] : undefined;
				keys.set(
					asked,
					id ??
						refuse(
							`no key of "${String(scope.get(repository ?? "")?.spec.entity)}" stands for "${asked}"`,
						),
				);
			}
			const stems = [...keys].map(
				([from, to]) =>
					[upper(from.replace(/Id$/, "")), upper(to.replace(/Id$/, ""))] as [
						string,
						string,
					],
			);
			const wide = { words: [...words, ...stems] };
			take(name, same ?? free(follow(name, wide), "useCase"));
		}

		for (const [name, kind] of listed) {
			if (kind !== "command") continue;
			const held = Object.values(
				objectAt(card.fragment, "commands", name, "useCases"),
			).map((useCase) => names.get(String(useCase)) ?? String(useCase));
			const holder = ofKind("command").find(([, found]) =>
				Object.values(objectAt(found.spec, "useCases")).some((useCase) =>
					held.includes(String(useCase)),
				),
			)?.[0];
			const here = scope.get(name)?.kind === "command" ? name : undefined;
			const served = ofKind("output").flatMap(([, found]) =>
				Array.isArray(found.spec.commands) ? found.spec.commands : [],
			);
			const any = declares(name)
				? undefined
				: (served.find(
						(other) => isText(other) && scope.get(other)?.kind === "command",
					) ?? ofKind("command")[0]?.[0]);
			take(
				name,
				holder ??
					here ??
					any ??
					(declares(name)
						? free(name, "command")
						: refuse(`this spec has no command for "${name}"`)),
			);
		}
		for (const [name, kind] of listed) {
			if (kind !== "output") continue;
			const all = ofKind("output").filter(([, found]) => found.own);
			take(
				name,
				all.find(([other]) => other === name)?.[0] ??
					all[0]?.[0] ??
					free(name, "output"),
			);
		}
		if (new Set(names.values()).size !== names.size) {
			refuse("two names of the card would be one");
		}

		const fragment = {
			...(missing.length > 0
				? {
						exceptions: Object.fromEntries(
							missing.map((name) => [name, { layer: "use-case" }]),
						),
					}
				: {}),
			...(rewrite(card.fragment, choice) as Json),
		};
		alignOperations(fragment, choice);
		keepOwn(fragment);
		return { fragment: withActions(fragment), choice };
	};

	const referencedUseCase = (name: string, choice: Choice): string => {
		const all = ofKind("useCase").filter(([, found]) => found.own);
		const wanted = follow(name, choice);
		const exact = all.find(([other]) => other === name || other === wanted);
		if (exact) return exact[0];
		// No use case has the name: one written in steps stands for it only when
		// there is no other, as the rule is about what its steps do.
		const steps = all.filter(([, found]) => found.spec.generic === undefined);
		const written = steps.filter(([, found]) =>
			Array.isArray(at(found.spec, "implementation", "steps")),
		);
		return written.length === 1
			? (written[0]?.[0] as string)
			: refuse(`this spec has no use case for "${name}"`);
	};

	/** The operations of a command the spec has: a use case it holds keeps its own. */
	const alignOperations = (fragment: Json, choice: Choice) => {
		for (const [name, command] of Object.entries(
			objectAt(fragment, "commands"),
		)) {
			const mine = objectAt(scope.get(name)?.spec, "useCases");
			const given = objectAt(command, "useCases");
			const aligned: Json = {};
			for (const [operation, useCase] of Object.entries(given)) {
				const held = Object.entries(mine).find(
					([, other]) => other === useCase,
				)?.[0];
				if (held === undefined && Object.hasOwn(mine, operation)) {
					refuse(`"${operation}" of "${name}" is another use case`);
				}
				aligned[held ?? operation] = useCase;
			}
			if (Object.keys(given).length > 0) (command as Json).useCases = aligned;
		}
		for (const output of Object.values(objectAt(fragment, "outputs"))) {
			const pipe = at(output, "pipe");
			for (const entry of Array.isArray(pipe) ? pipe : []) {
				const route = at(entry, "options", "route");
				if (!isObject(route)) continue;
				const options = (entry as { options: Json }).options;
				options.route = Object.fromEntries(
					Object.entries(route).map(([operation, value]) => {
						const [command = "", name = ""] = operation.split(".");
						const to = choice.names.get(command) ?? command;
						const held = objectAt(scope.get(to)?.spec, "useCases");
						if (Object.hasOwn(held, name)) return [`${to}.${name}`, value];
						// Another operation, with the route its use case already has.
						for (const [other, useCase] of Object.entries(held)) {
							const { method, path } = objectAt(
								scope.get(String(useCase))?.spec,
								"route",
							);
							if (isText(method) && isText(path)) {
								return [`${to}.${other}`, { method, path }];
							}
						}
						return refuse(`"${to}" has no operation "${name}"`);
					}),
				);
			}
		}
	};

	/**
	 * Where the spec already says something, the fragment says the same, so
	 * that merging it in changes no path, status, message or limit. What a card
	 * is there to change (a repository, a command, a field of plain text) is not
	 * held back, but a field the spec has typed by a declaration is.
	 */
	const keepOwn = (fragment: Json) => {
		const keep = (given: unknown, mine: unknown): unknown => {
			if (isObject(given) && isObject(mine)) {
				return Object.fromEntries(
					Object.entries(given).map(([name, value]) => [
						name,
						Object.hasOwn(mine, name) ? keep(value, mine[name]) : value,
					]),
				);
			}
			if (Array.isArray(given) && Array.isArray(mine)) {
				return given.map((item) => {
					const name = entryName(item);
					const same = name
						? mine.find((one) => equal(entryName(one), name))
						: undefined;
					return same === undefined ? item : keep(item, same);
				});
			}
			return mine;
		};
		for (const collection of [
			"properties",
			"exceptions",
			"useCases",
			"outputs",
		]) {
			const given = fragment[collection];
			if (isObject(given)) {
				fragment[collection] = keep(given, objectAt(spec, collection));
			}
		}
		for (const [name, entity] of Object.entries(
			objectAt(fragment, "entities"),
		)) {
			const mine = objectAt(scope.get(name)?.spec, "fields");
			for (const [field, type] of Object.entries(objectAt(entity, "fields"))) {
				const has = Object.hasOwn(mine, field) ? mine[field] : undefined;
				if (has === undefined || equal(has, type)) continue;
				if (
					!isText(has) ||
					!/^[a-z]+$/.test(has) ||
					(isText(type) && /^[a-z]/.test(type))
				) {
					refuse(`"${name}" already has a "${field}"`);
				}
			}
		}
	};

	/** The actions the standard use cases of the fragment need, where the repository has not got them. */
	const withActions = (fragment: Json): Json => {
		for (const issue of validate(mergeFragment(spec, fragment))) {
			if (issue.code !== "generic_requires_action") continue;
			const [collection, name] = issue.path;
			if (collection !== "useCases" || !isText(name)) continue;
			const repository = at(fragment, "useCases", name, "repository");
			const action = /needs the action "([A-Za-z]+)"/.exec(issue.message)?.[1];
			if (!isText(repository) || !action) continue;
			if (scope.get(repository)?.own !== true) continue;
			fragment = mergeFragment(fragment, {
				repositories: { [repository]: { actions: [action] } },
			}) as Json;
		}
		return fragment;
	};

	let tries = 0;
	const search = (
		left: readonly string[],
		chosen: ReadonlyMap<string, string>,
	): Adapted | undefined => {
		const [name, ...rest] = left;
		if (name !== undefined) {
			const open = candidates(name).filter(
				(other) => ![...chosen.values()].includes(other),
			);
			if (open.length === 0) {
				reason ||= `this spec has no repository for "${name}"`;
			}
			for (const other of open) {
				const found = search(rest, new Map([...chosen, [name, other]]));
				if (found) return found;
			}
			return undefined;
		}
		if (tries >= TRIES) return undefined;
		let made: ReturnType<typeof attempt>;
		try {
			made = attempt(chosen);
		} catch (error) {
			if (!(error instanceof Refused)) throw error;
			reason ||= error.message;
			return undefined;
		}
		tries++;
		const { fragment, choice } = made;
		const broken = validate(mergeFragment(spec, fragment)).find(
			(issue) => !known.has(key(issue)),
		);
		if (broken) {
			reason ||= broken.message;
			return undefined;
		}
		const used = [...choice.names, ...choice.keys];
		return {
			fragment,
			names: Object.fromEntries(used.filter(([from, to]) => from !== to)),
			chosen: [...chosen]
				.filter(([from, to]) => from !== to)
				.map(([, to]) => to),
			others: [...chosen].every(([from, to]) => from === to)
				? []
				: ofKind("repository")
						.map(([other]) => other)
						.filter((other) => ![...chosen.values()].includes(other)),
			adds: Object.values(COLLECTION_OF).flatMap((collection) =>
				Object.keys(objectAt(fragment, collection)).filter(
					(other) => !scope.has(other),
				),
			),
		};
	};
	const adapted = search(repositories, new Map());
	if (adapted) return adapted;
	return {
		fragment: card.fragment,
		names: {},
		chosen: [],
		others: [],
		adds: [],
		asWritten: reason,
	};
}
