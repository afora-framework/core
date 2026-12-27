import type { ResolvedSpec, Spec, SpecIssue } from "@afora/codegen";
import type { Card } from "./cards";
import { createIn } from "./step-kind";

/**
 * A card written with the names of a spec: each name its `names` lists is
 * swapped for a declaration of that kind the spec has. Adapting renames and
 * completes; it never loosens what the spec has, and a card that cannot be
 * adapted without a guess comes back as it is written. Pure, with no Node API:
 * the caller validates.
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

const KIND_OF: Readonly<Record<string, Kind | undefined>> = Object.fromEntries(
	Object.entries(COLLECTION_OF).map(([kind, collection]) => [
		collection,
		kind as Kind,
	]),
);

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
	/** Keys of the context (`userId`) -> those of the spec. */
	readonly contexts: ReadonlyMap<string, string>;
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

/** `$context.userId` and `$event.organizerId`, with the keys of the spec. */
const reference = (text: string, { keys, contexts }: Choice): string =>
	text.replace(
		/^(\$[A-Za-z0-9]+)\.([A-Za-z0-9]+)/,
		(whole, root: string, name: string) => {
			const to = (root === "$context" ? contexts : keys).get(name);
			// The input of the card keeps its own keys.
			return to === undefined || root === "$input" ? whole : `${root}.${to}`;
		},
	);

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
		if (value.startsWith("$")) return reference(value, choice);
		if (key === "context") return choice.contexts.get(value) ?? value;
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
			choice.names.get(name) ??
				(key === "context" || (key === "fields" && parent === "context")
					? choice.contexts.get(name)
					: undefined) ??
				name,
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

/** The steps of a use case, those of nested lists too; none when it is not written in them. */
const stepsOf = (useCase: unknown): readonly Json[] => {
	const visit = (steps: unknown): Json[] =>
		Array.isArray(steps)
			? steps
					.filter(isObject)
					.flatMap((step) => [
						step,
						...(Object.hasOwn(step, "each") ? visit(step.steps) : []),
						...(Object.hasOwn(step, "try")
							? [
									step.try,
									...(Array.isArray(step.catch) ? step.catch : []).map(
										(handler) => (isObject(handler) ? handler.steps : []),
									),
								].flatMap(visit)
							: []),
						...(Object.hasOwn(step, "cases")
							? [
									step.present,
									step.absent,
									step.default,
									...(isObject(step.of) ? Object.values(step.of) : []),
								].flatMap(visit)
							: []),
					])
			: [];
	return visit(at(useCase, "implementation", "steps"));
};

/** The key of the owner a use case compares with the caller: of its option, or of an `ensure` in its steps. */
function ownerKeyOf(useCase: unknown): string | undefined {
	const owner = at(useCase, "options", "owner");
	if (isObject(owner)) return isText(owner.key) ? owner.key : "ownerId";
	for (const { ensure, value, other } of stepsOf(useCase)) {
		if (ensure !== "equals" || !isText(value) || !isText(other)) continue;
		if (other.startsWith("$context.")) return value.split(".")[1];
	}
	return undefined;
}

/** The keys the branches of the `or` of `where` name. */
function branchesAskedBy(where: Readonly<Record<string, unknown>>): string[] {
	return Array.isArray(where.or)
		? where.or.flatMap((branch) =>
				isObject(branch) ? Object.keys(branch) : [],
			)
		: [];
}

/** The keys the caller of a list chooses the rows by: those of its `where`, `filter` and `search`. */
const keysChosen = (options: unknown): unknown[] => {
	const where = at(options, "where");
	const filter = at(options, "filter");
	const search = at(options, "search");
	return [
		...(Array.isArray(where) ? where : []),
		...(Array.isArray(filter) ? filter : []).map((given) =>
			isObject(given) ? given.key : given,
		),
		...(Array.isArray(search) ? search : []),
	];
};

/** The keys a use case of the card takes from the entity: the owner, and those a list is asked by. */
function keysAsked(useCase: unknown): string[] {
	return [ownerKeyOf(useCase), ...keysChosen(at(useCase, "options"))].filter(
		(key): key is string => isText(key) && key !== "id",
	);
}

/** The steps that write every row their `where` matches (#664). */
const MANY = ["patchMany", "incrementMany", "deleteMany"] as const;
const manyOf = (step: Json): unknown =>
	step.patchMany ?? step.incrementMany ?? step.deleteMany;

/** The repositories a use case of a card writes to or answers from: those its names follow. */
function repositoriesOf(
	useCase: unknown,
	entityOf: (repository: string) => unknown,
): string[] {
	const named = at(useCase, "repository");
	if (isText(named)) return [named];
	const dependencies = objectAt(useCase, "dependencies");
	const answered = Object.values(objectAt(useCase, "response", "fields"))
		.map((type) => (isObject(type) ? type.type : type))
		.filter(isText)
		.map((type) => type.replace(/[[\]?]+$/, ""));
	const written = stepsOf(useCase).flatMap((step) =>
		["create", "update", "delete", "save", "increment", "patch", ...MANY].map(
			(verb) => step[verb],
		),
	);
	return Object.entries(dependencies)
		.filter(
			([name, repository]) =>
				isText(repository) &&
				(written.includes(name) ||
					answered.includes(String(entityOf(repository)))),
		)
		.map(([, repository]) => String(repository));
}

/** Every text in a value, at any depth. */
const textsIn = (value: unknown): string[] =>
	isText(value)
		? [value]
		: isObject(value) || Array.isArray(value)
			? Object.values(value).flatMap(textsIn)
			: [];
const ofCaller = (value: unknown) =>
	isText(value) && value.startsWith("$context.");

/** What a use case compares with its caller before it reaches the rows of a repository. */
interface Guard {
	/** The key of the entity that holds the caller. */
	readonly owner?: string;
	/** The caller counts for something the spec does not show: code, or steps read here as no owner. */
	readonly unclear?: boolean;
}

/** The guard of a use case written by hand on `repository`, whose entity is `entity`. */
function guardOf(useCase: Json, repository: string, entity: unknown): Guard {
	if (isText(useCase.repository)) {
		const owner = ownerKeyOf(useCase);
		return owner === undefined || useCase.repository !== repository
			? {}
			: { owner };
	}
	if (!Array.isArray(at(useCase, "implementation", "steps"))) {
		// Code: with a caller to look at, what it does with it is not known.
		const knowsCaller =
			useCase.context !== undefined ||
			at(useCase, "access", "context") !== undefined;
		return knowsCaller ? { unclear: true } : {};
	}
	const dependencies = objectAt(useCase, "dependencies");
	const isHere = (call: unknown) =>
		dependencies[String(call).split(".")[0] as string] === repository;
	/** Whether the entity each name is bound to is one of the repository. */
	const bound = new Map<string, boolean>();
	const owners = new Set<string>();
	let unclear = false;
	for (const step of stepsOf(useCase)) {
		const here = isText(step.build)
			? step.build === entity
			: isHere(
					step.find ??
						step.increment ??
						step.create ??
						step.update ??
						step.delete ??
						step.patch ??
						manyOf(step),
				);
		if (isText(step.as)) bound.set(step.as, here);
		// What it answers is not a check; the `when` it answers under may be one.
		const { return: _answer, ...checked } = step;
		if (!textsIn(checked).some(ofCaller)) continue;
		if (step.ensure === "equals") {
			const other = ofCaller(step.other) ? step.value : step.other;
			const [, root = "", key = ""] =
				/^\$([A-Za-z0-9]+)\.([A-Za-z0-9]+)$/.exec(String(other)) ?? [];
			if (bound.get(root) === true) owners.add(key);
			else if (!bound.has(root)) unclear = true;
			continue;
		}
		const matched = isText(step.build)
			? [step.values]
			: isText(step.find) && Array.isArray(step.args)
				? step.args.map((arg) => at(arg, "where"))
				: manyOf(step) !== undefined
					? [step.where]
					: [];
		const keys = matched.flatMap((where) =>
			Object.entries(isObject(where) ? where : {})
				.filter(([, value]) => ofCaller(value))
				.map(([key]) => key),
		);
		if (keys.length === 0) unclear ||= here || !isText(step.find);
		else if (here) for (const key of keys) owners.add(key);
	}
	const [owner] = owners;
	if (unclear || owners.size > 1) return { unclear: true };
	return owner === undefined ? {} : { owner };
}

/** The keys of an entity, and those a new one must be given; `undefined` when its shape is not in the spec. */
function keysOfEntity(
	entity: Json | undefined,
	recordPlugins: AdaptInput["plugins"],
): { keys: Set<string>; required: string[] } | undefined {
	if (!isObject(entity?.fields)) return undefined;
	const keys = new Set(["id", "createdAt", "updatedAt", "deletedAt"]);
	const required: string[] = [];
	for (const [key, type] of Object.entries(entity.fields)) {
		keys.add(key);
		const optional = isObject(type)
			? type.optional === true
			: String(type).endsWith("?");
		if (!optional) required.push(key);
	}
	const plugins = Array.isArray(entity.plugins) ? entity.plugins : [];
	for (const plugin of plugins) {
		const info = recordPlugins.find(({ name }) => name === plugin);
		if (!info) return undefined;
		for (const key of info.keys) keys.add(key);
		if (plugin === "ownable") required.push("ownerId");
		if (plugin === "authenticatable") required.push("email", "password");
	}
	return { keys, required };
}

/** What `after` has that `before` has not: the part of a declaration to add to it. */
function additions(before: unknown, after: unknown): unknown {
	if (isObject(before) && isObject(after)) {
		return Object.fromEntries(
			Object.entries(after)
				.filter(([key, value]) => !equal(before[key], value))
				.map(([key, value]) => [key, additions(before[key], value)]),
		);
	}
	return Array.isArray(before) &&
		Array.isArray(after) &&
		[...before, ...after].every(isText)
		? after.filter((item) => !before.includes(item))
		: after;
}

/** A combination the spec cannot take, with the reason a reader is told. */
class Refused extends Error {}

/** At most this many combinations of names are validated. */
const TRIES = 12;
/** And at most this many are written to be looked at: two repositories make a pair of each two. */
const ATTEMPTS = 60;
/** How long, in characters, a card may be with its rule: about 300 tokens. */
const LENGTH = 1_200;

/**
 * The lists a card may add names to. More actions, relations, unique or
 * sensitive keys take nothing from what the spec says; more change keys,
 * scopes or keys of a `where` would.
 */
const GROWS = new Set([
	"repository.actions",
	"repository.relations",
	"entity.unique",
	"entity.sensitive",
]);

/** The standard use cases anyone may call: they make the caller known. */
const ENTERS = new Set(["register", "login"]);
const needsSignIn = (useCase: unknown) =>
	["register", "login", "changePassword"].includes(
		String(at(useCase, "generic")),
	);
const isPublic = (access: unknown) => at(access, "public") === true;
/** Whether a use case of a card decides who may call it, beyond its owner. */
const opens = (useCase: unknown) =>
	!ENTERS.has(String(at(useCase, "generic"))) &&
	(isPublic(at(useCase, "access")) ||
		at(useCase, "access", "scopes") !== undefined);

export interface Adapted {
	/**
	 * New declarations, and those of the spec the card adds to, whole: each can
	 * take the place of the one the spec has.
	 */
	readonly fragment: Json;
	/** What to add to a declaration of the spec that is too long to give whole. */
	readonly add?: Json;
	/** Declarations of the card the spec already has and that stay as they are. */
	readonly kept: readonly string[];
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
	/** The record plugins an entity may take, with the keys each adds (`catalog().recordPlugins`). */
	readonly plugins: readonly {
		readonly name: string;
		readonly keys: readonly string[];
	}[];
	/** The issues of a whole spec. */
	validate(spec: unknown): readonly SpecIssue[];
}

/** What an adaptation that was not possible has beside its fragment and the reason. */
const AS_WRITTEN = {
	names: {},
	chosen: [],
	others: [],
	adds: [],
	kept: [],
} as const;

/** Whether an output of `spec` serves the commands derived, and not a list. */
const leavesCommandsOut = (spec: unknown): boolean =>
	Object.values(objectAt(spec, "outputs")).some(
		(output) => isObject(output) && output.commands === undefined,
	);

/**
 * `card` for a spec whose commands are derived: its use cases get theirs the
 * same way, as a declared command would be served by no output. `undefined`
 * when the card is about what a command says.
 */
function withoutCommands(card: Card): Card | undefined {
	const { commands, outputs, ...rest } = card.fragment as Json;
	const says = Object.values(isObject(commands) ? commands : {}).some(
		(command) =>
			at(command, "transaction") !== undefined ||
			at(command, "events") !== undefined,
	);
	if (says) return undefined;
	return {
		...card,
		names: Object.fromEntries(
			Object.entries(card.names).filter(([, kind]) => kind !== "command"),
		),
		fragment: {
			...rest,
			...(isObject(outputs)
				? {
						outputs: Object.fromEntries(
							Object.entries(outputs).map(([name, output]) => {
								if (!isObject(output)) return [name, output];
								const { commands: _commands, ...kept } = output;
								return [name, kept];
							}),
						),
					}
				: {}),
		},
	};
}

/**
 * The fragment of `card` for `spec`. A repository of the card becomes the one
 * of that name, else each other in the order of the spec; its entity follows
 * it, and so do the names made from it (`CreatePost`, `/posts`), the key of
 * the owner and the one of the context.
 *
 * What the spec says stays, whatever it is: a card adds keys, and a value it
 * would change refuses the combination, but for those it only has as an
 * example (a path, a status, a message), where the one of the spec is kept. A
 * new use case that reaches a repository whose other ones have an owner or an
 * access takes theirs. A name that is taken, a field the entity has not got,
 * an access a card would have to decide, a caller checked in code and a merge
 * that adds an issue each refuse the combination too;
 * with none left, the fragment is as it is written, with the reason.
 */
export function adaptCard(given: Card, input: AdaptInput): Adapted {
	const { spec, validate } = input;
	const card = leavesCommandsOut(spec) ? withoutCommands(given) : given;
	if (card === undefined) {
		return {
			...AS_WRITTEN,
			fragment: given.fragment,
			asWritten:
				"the commands of this spec are derived, and the card sets what only a declared one has",
		};
	}
	const scope = scopeOf(spec, input.extended ?? {});
	const shapeOf = (entity: Json | undefined) =>
		keysOfEntity(entity, input.plugins);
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
	const repositories = listed.flatMap(([name, kind]) => {
		if (kind === "repository") return isNew(name) ? [] : [name];
		// An entity the card only refers to follows a repository of the spec,
		// which the card does not name when it can be derived.
		const stored = listed.some(
			([other, of]) => of === "repository" && isPluralOf(other, name),
		);
		return kind === "entity" && !declares(name) && !stored ? [`${name}s`] : [];
	});

	const entitySignsIn = (entity: Json | undefined) => {
		const plugins = at(entity, "plugins");
		return Array.isArray(plugins) && plugins.includes("authenticatable");
	};
	const signsIn = (repository: Found) =>
		entitySignsIn(scope.get(String(repository.spec.entity))?.spec);
	const ofCard = Object.values(objectAt(card.fragment, "useCases"));
	const entersWith = new Set(
		ofCard.filter(needsSignIn).map((useCase) => at(useCase, "repository")),
	);
	const isOpening = ofCard.some(opens);
	const candidates = (name: string): string[] => {
		if (scope.get(name)?.kind === "repository") return [name];
		const fit = ofKind("repository")
			.filter(([, found]) => signsIn(found) === entersWith.has(name))
			.map(([other]) => other);
		// Who may call it is not settled by what happens to validate.
		return isOpening ? fit.slice(0, 1) : fit;
	};
	const entityOfRepository = (repository: string) =>
		scope.get(repository)?.spec.entity;
	/**
	 * Every repository a use case can reach: its own, the one of its sessions,
	 * its dependencies and those of the use cases it calls. What it does with
	 * each is not asked: code does not say.
	 */
	const reachedBy = (
		useCase: Json,
		seen: Set<unknown> = new Set(),
	): Set<string> => {
		const reached = new Set<string>();
		if (seen.has(useCase)) return reached;
		seen.add(useCase);
		for (const name of [
			useCase.repository,
			at(useCase, "options", "sessions"),
			at(useCase, "options", "links"),
			at(useCase, "options", "factors"),
			at(useCase, "options", "identities"),
			...Object.values(objectAt(useCase, "dependencies")),
		]) {
			const found = scope.get(String(name));
			if (found?.kind === "repository") reached.add(String(name));
			if (found?.kind !== "useCase") continue;
			for (const other of reachedBy(found.spec, seen)) reached.add(other);
		}
		return reached;
	};
	const reaching = ofKind("useCase").map(
		([, { spec: useCase }]) => [useCase, reachedBy(useCase)] as const,
	);
	/** The use cases of the spec that reach a repository. */
	const useCasesOn = (repository: string): Json[] =>
		reaching
			.filter(([, reached]) => reached.has(repository))
			.map(([useCase]) => useCase);
	const guardOn = (useCase: Json, repository: string) =>
		guardOf(useCase, repository, entityOfRepository(repository));

	let reason = "";
	const refuse = (why: string): never => {
		throw new Refused(why);
	};

	const attempt = (
		chosen: ReadonlyMap<string, string>,
	): { merged: Json; choice: Choice } => {
		const names = new Map<string, string>(chosen);
		const words: [string, string][] = [];
		const keys = new Map<string, string>();
		for (const [from, to] of chosen) {
			const entity = entityOf(from) ?? singularOf(from);
			const target = String(scope.get(to)?.spec.entity);
			words.push([from, to], [entity, target]);
			if (card.names[entity] === "entity") names.set(entity, target);
		}
		const contexts = contextsOf([...chosen.values()]);
		const choice: Choice = { names, words, keys, contexts };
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
			const repository = names.get(
				repositoriesOf(declared, (name) => entityOf(name))[0] ?? "",
			);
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
				// An id of an entity that does not sign in is no one's: not an owner.
				const isOwner = asked === ownerKeyOf(declared);
				const owners = new Set(
					useCasesOn(repository ?? "")
						.map((useCase) => guardOn(useCase, repository ?? "").owner)
						.filter(isText),
				);
				const [mine] = owners.size === 1 ? owners : [];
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

		const given = rewrite(card.fragment, choice) as Json;
		if (missing.length > 0) {
			given.exceptions = Object.fromEntries(
				missing.map((name) => [name, { layer: "use-case" }]),
			);
		}
		alignOperations(given, choice);
		return { merged: mergedWith(given, choice), choice };
	};

	/** The key of the context the use cases of the spec know the caller by, for the one of the card. */
	const contextsOf = (repositories: readonly string[]) => {
		const keysOf = (useCases: readonly Json[]) =>
			new Set(
				useCases.flatMap((useCase) => {
					const owner = at(useCase, "options", "owner", "context");
					if (isText(owner)) return [owner];
					return Object.entries(objectAt(useCase, "access", "context"))
						.filter(([, source]) => source === "subject")
						.map(([key]) => key);
				}),
			);
		const asked = keysOf(ofCard.filter(isObject));
		const near = keysOf(repositories.flatMap(useCasesOn));
		const mine =
			near.size > 0 ? near : keysOf(ofKind("useCase").map(([, f]) => f.spec));
		const [from] = asked;
		const [to] = mine;
		if (repositories.length === 0 || asked.size !== 1 || mine.size === 0) {
			return new Map<string, string>();
		}
		if (mine.size > 1 && !mine.has(from as string)) {
			refuse("the spec knows the caller by more than one key of the context");
		}
		return new Map([
			[from as string, mine.size > 1 ? (from as string) : (to as string)],
		]);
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
				const options = at(entry, "options");
				if (!isObject(options)) continue;
				const info = at(options, "docs", "info");
				if (isObject(info) && isText(spec.name)) info.title = spec.name;
				if (!isObject(options.route)) continue;
				const [operation = ""] = Object.keys(options.route);
				const [command = ""] = operation.split(".");
				const to = choice.names.get(command) ?? command;
				// The path of the card is an example: the one a use case has is not.
				const routed = Object.entries(
					objectAt(scope.get(to)?.spec, "useCases"),
				).flatMap(([name, useCase]) => {
					const { method, path } = objectAt(
						scope.get(String(useCase))?.spec,
						"route",
					);
					return isText(method) && isText(path)
						? [[`${to}.${name}`, { method, path }] as const]
						: [];
				});
				options.route = Object.fromEntries([
					routed[0] ?? refuse(`no operation of "${to}" has a route`),
				]);
			}
		}
	};

	const refuseField = (name: string, key: string) =>
		refuse(`"${name}" has no "${key}"`);

	/** What the use cases of a repository have in common, for a new one that reaches it. */
	const protect = (name: string, useCase: Json) => {
		if (ENTERS.has(String(useCase.generic))) return;
		const taken = new Set<string | undefined>();
		for (const repository of reachedBy(useCase)) {
			const unsure = `the other use cases of "${repository}" have an owner or an access, and "${name}" would not have the same`;
			const others = useCasesOn(repository)
				.filter(({ generic }) => !ENTERS.has(String(generic)))
				.map((other) => ({ other, guard: guardOn(other, repository) }));
			const owned = others.filter(({ guard }) => guard.owner !== undefined);
			if (owned.length === 0 && others.some(({ guard }) => guard.unclear)) {
				refuse(
					`a use case of "${repository}" checks its caller in a way the spec does not show, and "${name}" would not`,
				);
			}
			const closed =
				owned.length > 0
					? owned
					: others.filter(
							({ other: { access } }) =>
								access !== undefined && !isPublic(access),
						);
			if (closed.length === 0) continue;
			const [access, ...more] = new Set(
				closed.map(({ other }) => JSON.stringify(other.access)),
			);
			taken.add(access);
			if (opens(useCase) || more.length > 0 || taken.size > 1) refuse(unsure);
			if (owned.length > 0) {
				const keys = new Set(owned.map(({ guard }) => guard.owner));
				const key = guardOn(useCase, repository).owner;
				if (keys.size > 1 || (key !== undefined && !keys.has(key))) {
					refuse(unsure);
				}
				if (useCase.generic !== undefined) {
					const owners = owned
						.map(({ other }) => at(other, "options", "owner"))
						.filter(isObject);
					const [ownerKey] = keys;
					if (keysChosen(at(useCase, "options")).includes(ownerKey)) {
						refuse(
							`"${String(ownerKey)}" is the owner, which a caller does not choose`,
						);
					}
					useCase.options = {
						...objectAt(useCase, "options"),
						owner: owners[0] ?? refuse(unsure),
					};
				} else if (key === undefined) refuse(unsure);
			}
			if (access === undefined) delete useCase.access;
			else useCase.access = JSON.parse(access);
		}
		const callers = [
			at(useCase, "options", "owner", "context"),
			...Object.keys(objectAt(useCase, "context", "fields")),
		];
		for (const caller of callers) {
			if (
				isText(caller) &&
				useCase.access !== undefined &&
				at(useCase, "access", "context", caller) === undefined
			) {
				refuse(`the access of "${name}" would not fill "${caller}"`);
			}
		}
	};

	/** Refuses steps that name a key the entity has not got: no issue says so, and each call would fail. */
	const checkSteps = (useCase: Json, entities: Json) => {
		const shape = (name: string) =>
			shapeOf(
				isObject(entities[name]) ? entities[name] : scope.get(name)?.spec,
			) ?? refuse(`the fields of "${name}" are not in the spec`);
		const held = new Map<string, string>();
		const dependencies = objectAt(useCase, "dependencies");
		const entityHeld = (call: unknown) =>
			String(
				entityOfRepository(
					String(dependencies[String(call).split(".")[0] as string]),
				),
			);
		for (const step of stepsOf(useCase)) {
			for (const text of textsIn(step)) {
				const [, root = "", key = ""] =
					/^\$([A-Za-z0-9]+)\.([A-Za-z0-9]+)/.exec(text) ?? [];
				const entity = held.get(root);
				if (entity && !shape(entity).keys.has(key)) refuseField(entity, key);
			}
			const bound = isText(step.as) ? step.as : undefined;
			if (isText(step.find)) {
				const entity = entityHeld(step.find);
				const args = Array.isArray(step.args) ? step.args : [];
				for (const where of args.map((arg) => objectAt(arg, "where"))) {
					for (const key of [
						...Object.keys(where),
						...branchesAskedBy(where),
					]) {
						// An entity with a key named "or" has no operator of that name.
						if (key === "or" && Array.isArray(where.or)) continue;
						if (!shape(entity).keys.has(key)) refuseField(entity, key);
					}
				}
				if (bound && /\.findBy/.test(step.find)) held.set(bound, entity);
			}
			if (isText(step.build)) {
				const values = Object.keys(objectAt(step, "values"));
				const { keys, required } = shape(step.build);
				for (const key of values) {
					if (!keys.has(key)) refuseField(step.build, key);
				}
				const left = required.find((key) => !values.includes(key));
				if (left) refuse(`"${step.build}" also needs "${left}"`);
				if (bound) held.set(bound, step.build);
			}
			if (isText(step.patch)) {
				const entity = entityHeld(step.patch);
				for (const key of [
					...Object.keys(objectAt(step, "set")),
					...Object.keys(objectAt(step, "where")),
				]) {
					if (!shape(entity).keys.has(key)) refuseField(entity, key);
				}
			}
			const many = manyOf(step);
			if (isText(many)) {
				const entity = entityHeld(many);
				const where = objectAt(step, "where");
				for (const key of [
					...Object.keys(objectAt(step, "set")),
					...Object.keys(objectAt(step, "by")),
					...Object.keys(where),
					...branchesAskedBy(where),
				]) {
					if (key === "or" && Array.isArray(where.or)) continue;
					if (!shape(entity).keys.has(key)) refuseField(entity, key);
				}
			}
			const stored = step.patch ?? step.increment ?? step.create;
			if (isText(stored) && bound) held.set(bound, entityHeld(stored));
		}
	};

	/**
	 * `mine` with what `given` has and it has not. A value both have is the one
	 * of the spec or the card is refused: a card changes nothing, whatever the
	 * key. Only the lists of `GROWS` take more names.
	 */
	const grown = (
		mine: unknown,
		given: unknown,
		name: string,
		path: string,
	): unknown => {
		if (mine === undefined) return given;
		if (given === undefined || equal(mine, given)) return mine;
		if (isObject(mine) && isObject(given)) {
			const all: Json = { ...mine };
			for (const [key, value] of Object.entries(given)) {
				const own = Object.hasOwn(mine, key) ? mine[key] : undefined;
				all[key] = grown(own, value, name, `${path}.${key}`);
			}
			return all;
		}
		if (GROWS.has(path) && Array.isArray(mine) && Array.isArray(given)) {
			return [...new Set([...mine, ...given])];
		}
		return refuse(
			`"${name}" already says its "${path.split(".").slice(1).join(".")}"`,
		);
	};
	/** `given` without the keys the spec has: for the values a card has only as an example. */
	const missingIn = (mine: unknown, given: Json): Json =>
		Object.fromEntries(
			Object.entries(given).filter(
				([key]) => !Object.hasOwn(isObject(mine) ? mine : {}, key),
			),
		);

	/** The type the card gives a field the spec has: an enum or a declared property for a plain text, and nothing else. */
	const refines = (entity: Json, field: string, to: unknown, card: Json) => {
		const from = objectAt(entity, "fields")[field];
		if (from !== "text" && from !== "string") return false;
		const { sensitive, encrypted } = entity;
		if (
			[sensitive, encrypted].some(
				(keys) => Array.isArray(keys) && keys.includes(field),
			)
		)
			return false;
		if (isObject(to)) return equal(Object.keys(to), ["enum"]);
		const property =
			scope.get(String(to)) === undefined
				? at(card, "properties", String(to))
				: scope.get(String(to))?.spec;
		return at(property, "base") === from;
	};

	/**
	 * The declaration of the spec with what the card adds. Each key taken out of
	 * `given` first is a value that is only an example in a card, so the one of
	 * the spec stays and the rest of the card still holds.
	 */
	const complete = (
		kind: Kind,
		name: string,
		given: Json,
		mine: Json,
		card: Json,
	): Json => {
		// The rule of the card is about its use, not about what it is.
		if (kind === "property") return mine;
		if (kind === "exception") {
			// A status it has, or an output gives it, is the one it answers.
			const answers =
				mine.status !== undefined ||
				ofKind("output").some(
					([, output]) => at(output.spec, "statuses", name) !== undefined,
				);
			return answers || given.status === undefined
				? mine
				: { ...mine, status: given.status };
		}
		if (kind === "useCase") {
			if (opens(given) && !equal(given.access, mine.access)) {
				refuse(`who may call "${name}" is for the spec to say`);
			}
			const { as: _as, owner: _owner, ...options } = objectAt(given, "options");
			const owner = ownerKeyOf(mine);
			if (owner !== undefined && keysChosen(options).includes(owner)) {
				refuse(`"${owner}" is the owner, which a caller does not choose`);
			}
			if (Object.keys(options).length > 0) {
				return grown(mine, { options }, name, kind) as Json;
			}
			if (ownerKeyOf(given) && at(mine, "options", "owner") === undefined) {
				refuse(
					`"${name}" has no owner, and who may call it is for the spec to say`,
				);
			}
			return mine;
		}
		if (kind === "command") {
			const { context: _context, ...rest } = given;
			return grown(mine, rest, name, kind) as Json;
		}
		if (kind === "output") {
			const statuses = objectAt(given, "statuses");
			if (Object.keys(statuses).length === 0) {
				refuse(`"${name}" already has its sink, whose options are its own`);
			}
			const more = missingIn(mine.statuses, statuses);
			return grown(mine, { statuses: more }, name, kind) as Json;
		}
		if (kind === "repository") {
			// A list the spec leaves out is derived whole: one written in part would replace it.
			const said = Object.entries(given).filter(
				([key]) =>
					(key !== "actions" && key !== "relations") || mine[key] !== undefined,
			);
			return grown(mine, Object.fromEntries(said), name, kind) as Json;
		}
		if (kind !== "entity") return grown(mine, given, name, kind) as Json;
		const fields = objectAt(mine, "fields");
		const { fields: shown, change, ...rest } = given;
		const added: Json = {};
		for (const [field, type] of Object.entries(isObject(shown) ? shown : {})) {
			// A plain field of the example is there to show a shape.
			if (type === "text") continue;
			const has = Object.hasOwn(fields, field) ? fields[field] : undefined;
			if (equal(has, type)) continue;
			if (has !== undefined && !refines(mine, field, type, card)) {
				refuse(`"${name}" already has a "${field}"`);
			}
			added[field] = type;
		}
		if (Array.isArray(change) && mine.change === undefined) {
			const { keys } =
				shapeOf(mine) ?? refuse(`the fields of "${name}" are not in the spec`);
			for (const key of change) {
				if (!keys.has(String(key))) refuseField(name, String(key));
			}
		}
		return {
			...(grown(mine, rest, name, kind) as Json),
			...(shown === undefined ? {} : { fields: { ...fields, ...added } }),
			...(change === undefined || mine.change !== undefined ? {} : { change }),
		};
	};

	/** Every declaration the card gives, as the spec would have it: the new ones, and its own completed. */
	const mergedWith = (given: Json, choice: Choice): Json => {
		const merged: Json = {};
		for (const [collection, value] of Object.entries(given)) {
			const kind = KIND_OF[collection];
			if (collection === "provider") {
				if (![undefined, "inMemory"].includes(spec.provider as never)) {
					refuse("the spec already has a provider");
				}
				merged.provider = value;
			} else if (kind === undefined || !isObject(value)) {
				const mine = objectAt(spec, collection);
				merged[collection] = isObject(value) ? { ...value, ...mine } : value;
				// A team of the spec keeps what it says, and gains the settings it lacks.
				for (const name of Object.keys(collection === "teams" ? mine : {})) {
					(merged.teams as Json)[name] = {
						...objectAt(value, name),
						...objectAt(mine, name),
					};
				}
			} else {
				merged[collection] = Object.fromEntries(
					Object.entries(value).map(([name, declaration]) => {
						const found = scope.get(name);
						if (!isObject(declaration)) return [name, declaration];
						if (found === undefined) {
							const from = [...choice.names].find(([, to]) => to === name)?.[0];
							// The sentence of the example is about another name.
							if (kind === "exception" && from !== name) {
								delete declaration.message;
							}
							// In a spec that declares its commands none is derived: it serves one of them.
							const [served] = ofKind("command").filter(([, { own }]) => own);
							if (kind === "output" && declaration.commands === undefined) {
								if (served) {
									return [name, { commands: [served[0]], ...declaration }];
								}
								if (ofKind("useCase").length === 0) {
									refuse("this spec has no use case to serve");
								}
							}
							return [name, declaration];
						}
						if (!found.own)
							refuse(`"${name}" is declared in a spec it extends`);
						return [name, complete(kind, name, declaration, found.spec, given)];
					}),
				);
			}
		}
		const entities = objectAt(merged, "entities");
		for (const [name, useCase] of Object.entries(
			objectAt(merged, "useCases"),
		)) {
			if (scope.has(name) || !isObject(useCase)) continue;
			protect(name, useCase);
			checkSteps(useCase, entities);
			for (const create of stepsOf(useCase).map(createIn)) {
				const repository = at(useCase, "dependencies", String(create));
				const other = ofKind("useCase").find(
					([, { spec: mine }]) =>
						mine.generic === undefined &&
						Object.values(objectAt(mine, "dependencies")).includes(repository),
				)?.[0];
				if (isText(create) && other) {
					refuse(`"${other}" may already create in "${String(repository)}"`);
				}
			}
		}
		// A field the spec gains must not break the steps that build the entity.
		for (const [name, entity] of Object.entries(entities)) {
			if (!scope.has(name)) continue;
			for (const [useCase, found] of ofKind("useCase")) {
				const builds = stepsOf(found.spec).filter(
					({ build }) => build === name,
				);
				const { required } = shapeOf(entity as Json) ?? { required: [] };
				const before = shapeOf(scope.get(name)?.spec)?.required ?? [];
				const left = required.find(
					(key) =>
						!before.includes(key) &&
						builds.some(
							(step) => !Object.hasOwn(objectAt(step, "values"), key),
						),
				);
				if (left) refuse(`"${useCase}" builds "${name}" without "${left}"`);
			}
		}
		return withActions(merged);
	};

	/** The actions the use cases of the card call, where the repository lists its own and has not got them. */
	const withActions = (merged: Json): Json => {
		for (const { code, path, message } of validate(
			mergeFragment(spec, merged),
		)) {
			const [collection, name] = path;
			if (collection !== "useCases" || !isText(name)) continue;
			const useCase = at(merged, "useCases", name);
			if (useCase === undefined) continue;
			// A standard use case tells its action, also for an option of it; a step its repository too.
			const needed = /needs the action "([A-Za-z]+)"/.exec(message)?.[1];
			const [, repository, action] =
				needed !== undefined
					? ["", at(useCase, "repository"), needed]
					: code === "unknown_action"
						? (/\(([A-Za-z0-9]+)\) has no "([A-Za-z]+)" action/.exec(message) ??
							[])
						: [];
			if (!isText(repository) || !action) continue;
			const mine = scope.get(repository);
			if (mine?.own !== true) continue;
			merged = mergeFragment(merged, {
				repositories: {
					[repository]: mergeFragment(mine.spec, { actions: [action] }),
				},
			}) as Json;
		}
		return merged;
	};

	/**
	 * The merged declarations as a reader gets them: new ones, then those the
	 * card adds to, whole while the card stays short and else only what to add.
	 */
	const presented = (merged: Json) => {
		const fragment: Json = {};
		const add: Json = {};
		const kept: string[] = [];
		const changed: [string, string, unknown, unknown][] = [];
		for (const [collection, value] of Object.entries(merged)) {
			if (KIND_OF[collection] === undefined || !isObject(value)) {
				if (!equal(at(spec, collection), value)) fragment[collection] = value;
				continue;
			}
			for (const [name, declaration] of Object.entries(value)) {
				const mine = scope.get(name)?.spec;
				if (mine === undefined) {
					fragment[collection] = {
						...objectAt(fragment, collection),
						[name]: declaration,
					};
				} else if (equal(additions(mine, declaration), {})) kept.push(name);
				else changed.push([collection, name, mine, declaration]);
			}
		}
		const put = (
			into: Json,
			collection: string,
			name: string,
			value: unknown,
		) => {
			into[collection] = { ...objectAt(into, collection), [name]: value };
		};
		const length = (...more: unknown[]) =>
			JSON.stringify([card.id, card.rule, fragment, add, ...more]).length;
		const size = (value: unknown) => JSON.stringify(value).length;
		changed.sort((a, b) => size(a[3]) - size(b[3]));
		let later = changed.reduce(
			(sum, [, , mine, whole]) => sum + size(additions(mine, whole)),
			0,
		);
		for (const [collection, name, mine, whole] of changed) {
			const part = additions(mine, whole);
			later -= size(part);
			if (length(whole) + later <= LENGTH)
				put(fragment, collection, name, whole);
			else put(add, collection, name, part);
		}
		return { fragment, add, kept };
	};

	let tries = 0;
	let attempts = 0;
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
				if (tries >= TRIES || attempts >= ATTEMPTS) return undefined;
				const found = search(rest, new Map([...chosen, [name, other]]));
				if (found) return found;
			}
			return undefined;
		}
		attempts++;
		let made: ReturnType<typeof attempt>;
		try {
			made = attempt(chosen);
		} catch (error) {
			if (!(error instanceof Refused)) throw error;
			reason ||= error.message;
			return undefined;
		}
		tries++;
		const { merged, choice } = made;
		const broken = validate(mergeFragment(spec, merged)).find(
			(issue) => !known.has(key(issue)),
		);
		if (broken) {
			reason ||= broken.message;
			return undefined;
		}
		const { fragment, add, kept } = presented(merged);
		if (Object.keys(fragment).length + Object.keys(add).length === 0) {
			reason ||= `the spec already has ${kept.join(", ")}`;
			return undefined;
		}
		const used = [...choice.names, ...choice.keys, ...choice.contexts];
		return {
			fragment,
			...(Object.keys(add).length > 0 ? { add } : {}),
			kept,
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
	return { ...AS_WRITTEN, fragment: given.fragment, asWritten: reason };
}
