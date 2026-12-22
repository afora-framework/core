import { isObject } from "./spec/field";
import {
	COLLECTIONS,
	type DeclKind,
	KIND_OF,
	type Spec,
	type SpecFix,
	type SpecIssue,
	type SpecPatchOperation,
} from "./spec/types";

type Path = readonly (string | number)[];

// ------------------------------------------------------------ JSON Pointer

/** Segments no patch goes through: they would reach the prototype of an object. */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
	"__proto__",
	"constructor",
	"prototype",
]);
const INDEX = /^(?:0|[1-9][0-9]*)$/;

/** The JSON Pointer (RFC 6901) of `path`: `["a/b", 0]` is `/a~1b/0`. */
function pointerOf(path: Path): string {
	return path
		.map(
			(segment) =>
				`/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`,
		)
		.join("");
}

/** The segments of a JSON Pointer; throws for one that is malformed or reaches a prototype. */
function segmentsOf(pointer: string): string[] {
	if (pointer === "") return [];
	if (!pointer.startsWith("/") || /~(?![01])/.test(pointer)) {
		throw new PatchError(`"${pointer}" is not a JSON Pointer.`);
	}
	const segments = pointer
		.slice(1)
		.split("/")
		.map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
	if (segments.some((segment) => PROTOTYPE_KEYS.has(segment))) {
		throw new PatchError(`"${pointer}" reaches a prototype.`);
	}
	return segments;
}

// -------------------------------------------------------------- JSON Patch

/** An operation that does not apply; `repairSpec` then leaves its whole fix out. */
class PatchError extends Error {}

/** The value at `segment` of `node`, which must hold one. */
function childOf(node: unknown, segment: string): unknown {
	if (Array.isArray(node)) {
		if (INDEX.test(segment) && Number(segment) < node.length) {
			return node[Number(segment)];
		}
	} else if (isObject(node) && Object.hasOwn(node, segment)) {
		return node[segment];
	}
	throw new PatchError(`There is no "${segment}".`);
}

const valueAt = (document: unknown, segments: readonly string[]): unknown =>
	segments.reduce(childOf, document);

/** `document` with the value at `segments` given by `change`: what is on the way is copied, the rest shared. */
function changed(
	document: unknown,
	segments: readonly string[],
	change: (value: unknown) => unknown,
): unknown {
	const [segment, ...rest] = segments;
	if (segment === undefined) return change(document);
	const next = changed(childOf(document, segment), rest, change);
	if (Array.isArray(document)) return document.with(Number(segment), next);
	return { ...(document as Record<string, unknown>), [segment]: next };
}

function added(
	document: unknown,
	segments: readonly string[],
	value: unknown,
): unknown {
	const last = segments.at(-1);
	if (last === undefined) return value;
	return changed(document, segments.slice(0, -1), (parent) => {
		if (Array.isArray(parent)) {
			const index = last === "-" ? parent.length : Number(last);
			if ((last !== "-" && !INDEX.test(last)) || index > parent.length) {
				throw new PatchError(`"${last}" is not an index.`);
			}
			return parent.toSpliced(index, 0, value);
		}
		if (!isObject(parent)) throw new PatchError("Nothing can be added there.");
		return { ...parent, [last]: value };
	});
}

function removed(document: unknown, segments: readonly string[]): unknown {
	const last = segments.at(-1);
	if (last === undefined) throw new PatchError("The document stays.");
	return changed(document, segments.slice(0, -1), (parent) => {
		childOf(parent, last);
		if (Array.isArray(parent)) return parent.toSpliced(Number(last), 1);
		const { [last]: _removed, ...rest } = parent as Record<string, unknown>;
		return rest;
	});
}

/**
 * A `move`. A key renamed inside one object keeps its place, so what is
 * generated keeps its order; a move never overwrites a key.
 */
function moved(
	document: unknown,
	from: readonly string[],
	to: readonly string[],
): unknown {
	const value = valueAt(document, from);
	if (from.length < to.length && startsWith(to, from)) {
		throw new PatchError("A value cannot move into itself.");
	}
	const [source, target] = [from.at(-1), to.at(-1)];
	const parent = to.slice(0, -1);
	const holder = valueAt(document, parent);
	if (source === undefined || target === undefined || !isObject(holder)) {
		return added(removed(document, from), to, value);
	}
	if (Object.hasOwn(holder, target)) {
		throw new PatchError(`"${target}" is taken.`);
	}
	if (pointerOf(parent) !== pointerOf(from.slice(0, -1))) {
		return added(removed(document, from), to, value);
	}
	return changed(document, parent, () =>
		Object.fromEntries(
			Object.entries(holder).map(([key, held]) => [
				key === source ? target : key,
				held,
			]),
		),
	);
}

/** Whether two JSON values are the same, whatever the order of their keys. */
function sameJson(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => sameJson(item, b[index]))
		);
	}
	if (!isObject(a) || !isObject(b)) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
	);
}

/** `document` after one operation; throws a `PatchError` when it does not apply. */
function applied(document: unknown, operation: SpecPatchOperation): unknown {
	const path = segmentsOf(operation.path);
	switch (operation.op) {
		case "add":
			return added(document, path, operation.value);
		case "replace":
			return changed(document, path, () => operation.value);
		case "remove":
			return removed(document, path);
		case "move":
			return moved(document, segmentsOf(operation.from), path);
		case "copy":
			return added(
				document,
				path,
				valueAt(document, segmentsOf(operation.from)),
			);
		case "test":
			if (!sameJson(valueAt(document, path), operation.value)) {
				throw new PatchError(`"${operation.path}" holds another value.`);
			}
			return document;
		default:
			throw new PatchError("Unknown operation.");
	}
}

const startsWith = (path: readonly string[], prefix: readonly string[]) =>
	path.length >= prefix.length &&
	prefix.every((segment, index) => segment === path[index]);

/**
 * What the fixes already applied did to the pointers of the next ones, which
 * were all written for the spec that was validated.
 */
class Rebase {
	private readonly moves: (readonly [string[], string[]])[] = [];
	/** Lists whose indexes may have shifted: a later pointer into one is not trusted. */
	private readonly shifted: string[][] = [];

	/** Notes what `operation`, about to be applied to `document`, changes. */
	note(document: unknown, operation: SpecPatchOperation): void {
		if (operation.op === "replace" || operation.op === "test") return;
		const path = segmentsOf(operation.path);
		const ends = [path];
		if (operation.op === "move") {
			const from = segmentsOf(operation.from);
			ends.push(from);
			this.moves.push([from, path]);
		}
		for (const end of ends) {
			const list = end.slice(0, -1);
			if (Array.isArray(valueAt(document, list))) this.shifted.push(list);
		}
	}

	private pointer(pointer: string): string {
		const path = this.moves.reduce(
			(current, [from, to]) =>
				startsWith(current, from)
					? [...to, ...current.slice(from.length)]
					: current,
			segmentsOf(pointer),
		);
		if (
			this.shifted.some(
				(list) => path.length > list.length && startsWith(path, list),
			)
		) {
			throw new PatchError(`"${pointer}" may name another item now.`);
		}
		return pointerOf(path);
	}

	operation(operation: SpecPatchOperation): SpecPatchOperation {
		const path = this.pointer(operation.path);
		return "from" in operation
			? { ...operation, from: this.pointer(operation.from), path }
			: { ...operation, path };
	}
}

/**
 * `spec` with the `"safe"` fixes of `issues` applied, and the issues they
 * fixed, in order. The pointers of every fix are those of `spec` as given: a
 * fix that goes through a declaration an earlier one renamed still finds it.
 * A fix is applied whole or not at all: one that no longer applies is left
 * out, as is one to review. Pure: `spec` is not changed, and is returned as
 * it is when nothing applies. Validate the result: an issue may have hidden
 * another.
 */
export function repairSpec(
	spec: Spec,
	issues: readonly SpecIssue[],
): { spec: Spec; repaired: readonly SpecIssue[] } {
	let current: unknown = spec;
	const rebase = new Rebase();
	const repaired: SpecIssue[] = [];
	for (const issue of issues) {
		if (issue.fix?.safety !== "safe" || issue.fix.ops.length === 0) continue;
		try {
			const ops = issue.fix.ops.map((op) => rebase.operation(op));
			const steps: [unknown, SpecPatchOperation][] = [];
			let next = current;
			for (const op of ops) {
				steps.push([next, op]);
				next = applied(next, op);
			}
			current = next;
			for (const [before, op] of steps) rebase.note(before, op);
			repaired.push(issue);
		} catch (error) {
			if (!(error instanceof PatchError)) throw error;
		}
	}
	return { spec: current as Spec, repaired };
}

// ---------------------------------------------------------- name_collision

const entriesOf = (value: unknown): [string, unknown][] =>
	isObject(value) ? Object.entries(value) : [];
const itemsOf = (value: unknown): [number, unknown][] =>
	Array.isArray(value) ? [...value.entries()] : [];
const at = (value: unknown, ...keys: string[]): unknown =>
	keys.reduce<unknown>(
		(node, key) =>
			isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined,
		value,
	);

/** Every string `value` holds, at any depth, with its path. */
function* stringsOf(value: unknown, path: Path): Generator<[Path, string]> {
	if (typeof value === "string") yield [path, value];
	else if (Array.isArray(value)) {
		for (const [index, item] of value.entries()) {
			yield* stringsOf(item, [...path, index]);
		}
	} else {
		for (const [key, item] of entriesOf(value)) {
			yield* stringsOf(item, [...path, key]);
		}
	}
}

/** Every place of `spec` that takes a repository and nothing else, with what it holds. */
function* repositoryPositions(
	spec: Record<string, unknown>,
): Generator<[Path, unknown]> {
	for (const [name, repository] of entriesOf(spec.repositories)) {
		const path = ["repositories", name];
		for (const [index, held] of itemsOf(at(repository, "relations"))) {
			yield [[...path, "relations", index], held];
		}
		for (const [key, parent] of entriesOf(at(repository, "parents"))) {
			yield [[...path, "parents", key, "repository"], at(parent, "repository")];
		}
	}
	for (const [name, useCase] of entriesOf(spec.useCases)) {
		const path = ["useCases", name];
		yield [[...path, "repository"], at(useCase, "repository")];
		for (const option of ["sessions", "links"]) {
			yield [[...path, "options", option], at(useCase, "options", option)];
		}
	}
	for (const [name, output] of entriesOf(spec.outputs)) {
		for (const [index, stage] of itemsOf(at(output, "pipe"))) {
			const check = ["options", "auth", "check", "repository"];
			yield [["outputs", name, "pipe", index, ...check], at(stage, ...check)];
		}
	}
}

/** Every dependency of a use case: a use case, a repository, an environment or a service. */
function* dependencyPositions(
	spec: Record<string, unknown>,
): Generator<[Path, unknown]> {
	for (const [name, useCase] of entriesOf(spec.useCases)) {
		for (const keys of [["dependencies"], ["options", "dependencies"]]) {
			for (const [key, held] of entriesOf(at(useCase, ...keys))) {
				yield [["useCases", name, ...keys, key], held];
			}
		}
		if (at(useCase, "generic") === "emailLinkSend") {
			yield [
				["useCases", name, "options", "mail"],
				at(useCase, "options", "mail"),
			];
		}
	}
}

/** Every string `value` holds and every key, at any depth, with its path. */
function* namesOf(value: unknown, path: Path): Generator<[Path, string]> {
	if (typeof value === "string") yield [path, value];
	else if (Array.isArray(value)) {
		for (const [index, item] of value.entries()) {
			yield* namesOf(item, [...path, index]);
		}
	} else {
		for (const [key, item] of entriesOf(value)) {
			yield [[...path, key], key];
			yield* namesOf(item, [...path, key]);
		}
	}
}

/**
 * The names in the options the generator passes on without reading them
 * (stages, providers, services, event policies), keys included, where one may
 * stand for anything. The texts of an OpenAPI document (`docs`) are left out.
 */
function* opaqueNames(
	spec: Record<string, unknown>,
): Generator<[Path, string]> {
	const options = (value: unknown, path: Path) =>
		namesOf(at(value, "options"), [...path, "options"]);
	for (const [name, output] of entriesOf(spec.outputs)) {
		for (const [index, stage] of itemsOf(at(output, "pipe"))) {
			const path = ["outputs", name, "pipe", index];
			for (const found of options(stage, path)) {
				if (found[0][path.length + 1] !== "docs") yield found;
			}
		}
	}
	yield* options(spec.provider, ["provider"]);
	for (const collection of ["providers", "services"]) {
		for (const [name, value] of entriesOf(spec[collection])) {
			yield* options(value, [collection, name]);
		}
	}
	for (const [name, repository] of entriesOf(spec.repositories)) {
		yield* options(at(repository, "provider"), [
			"repositories",
			name,
			"provider",
		]);
	}
	for (const [name, command] of entriesOf(spec.commands)) {
		yield* options(at(command, "events"), ["commands", name, "events"]);
	}
}

/**
 * The fix of a name two declarations share, when one of them is a repository
 * of this spec: the repository becomes `<Name>Repository`, with every
 * reference to it.
 *
 * The repository is always the one renamed, never the other: its declared
 * name reaches nothing outside the generated code (it stores by its entity,
 * and a use case calls it by the key of its `dependencies`), while the name
 * of a command is in its default route, the ids of its operations and the
 * keys of `route`, that of an entity in its table, and those of exceptions,
 * use cases and outputs in what callers see.
 *
 * Safe when every reference can only mean the repository: the place says
 * which kind it takes. To review when one could mean the other declaration:
 * a dependency, when a use case or an environment has the name too; the name
 * in options the generator does not read, as a value or a key (`auth.check`
 * of an output too); an extended repository of the same name. No fix without a repository, nor when the new name is in use.
 */
export function repositoryRenameFix(
	spec: Record<string, unknown>,
	name: string,
	/** The kind of the extended declaration that has the name, if one has. */
	extended: DeclKind | undefined,
	/** Whether a name cannot be given to a declaration. */
	isTaken: (name: string) => boolean,
): { readonly name: string; readonly fix: SpecFix } | undefined {
	if (!isObject(at(spec, "repositories", name))) return undefined;
	const renamed = `${name}Repository`;
	if (isTaken(renamed)) return undefined;
	for (const [, text] of stringsOf(spec, [])) {
		// Something already refers to the new name, declared or not.
		if (text === renamed) return undefined;
	}
	const kinds = new Set<DeclKind>(
		COLLECTIONS.filter((collection) =>
			isObject(at(spec, collection, name)),
		).map((collection) => KIND_OF[collection]),
	);
	if (extended !== undefined) kinds.add(extended);

	let safe = extended !== "repository";
	const found: Path[] = [];
	for (const [path, held] of repositoryPositions(spec)) {
		if (held === name) found.push(path);
	}
	const shared = kinds.has("useCase") || kinds.has("environment");
	for (const [path, held] of dependencyPositions(spec)) {
		if (held !== name) continue;
		if (shared) safe = false;
		else found.push(path);
	}
	// `auth.check` is among them: its name may also be a key of the
	// repositories given to the sink in code, which no patch reaches.
	for (const [, text] of opaqueNames(spec)) {
		if (text === name) safe = false;
	}
	const reaches = (path: Path) =>
		path.some((segment) => PROTOTYPE_KEYS.has(String(segment)));
	if (found.some(reaches)) return undefined;
	return {
		name: renamed,
		fix: {
			safety: safe ? "safe" : "review",
			ops: [
				...found.map((path) => ({
					op: "replace" as const,
					path: pointerOf(path),
					value: renamed,
				})),
				{
					op: "move" as const,
					from: pointerOf(["repositories", name]),
					path: pointerOf(["repositories", renamed]),
				},
			],
		},
	};
}
