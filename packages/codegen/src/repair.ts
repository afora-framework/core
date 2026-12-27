import { isServiceOption } from "./email-link";
import {
	applied,
	PatchError,
	PROTOTYPE_KEYS,
	pointerOf,
	segmentsOf,
	startsWith,
	valueAt,
} from "./json-patch";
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
		for (const option of ["sessions", "links", "factors", "identities"]) {
			yield [[...path, "options", option], at(useCase, "options", option)];
		}
	}
	for (const [name, team] of entriesOf(spec.teams)) {
		for (const key of ["teams", "members", "accounts", "keys", "invitations"]) {
			yield [["teams", name, key], at(team, key)];
		}
	}
	for (const [name, output] of entriesOf(spec.outputs)) {
		for (const [index, stage] of itemsOf(at(output, "pipe"))) {
			for (const option of ["check", "apiKey", "team", "verified"]) {
				const named = ["options", "auth", option, "repository"];
				yield [["outputs", name, "pipe", index, ...named], at(stage, ...named)];
			}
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
		if (isServiceOption(at(useCase, "generic"), "mail")) {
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
