import { isObject } from "./spec/field";
import type { Spec, SpecPatchOperation } from "./spec/types";

type Path = readonly (string | number)[];

// ------------------------------------------------------------ JSON Pointer

/** Segments no patch goes through: they would reach the prototype of an object. */
export const PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
	"__proto__",
	"constructor",
	"prototype",
]);
const INDEX = /^(?:0|[1-9][0-9]*)$/;

/** The JSON Pointer (RFC 6901) of `path`: `["a/b", 0]` is `/a~1b/0`. */
export function pointerOf(path: Path): string {
	return path
		.map(
			(segment) =>
				`/${String(segment).replaceAll("~", "~0").replaceAll("/", "~1")}`,
		)
		.join("");
}

/** The segments of a JSON Pointer; throws for one that is malformed or reaches a prototype. */
export function segmentsOf(pointer: string): string[] {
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

/** An operation that does not apply: `repairSpec` leaves its whole fix out, `patchSpec` refuses the patch. */
export class PatchError extends Error {}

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

export const valueAt = (
	document: unknown,
	segments: readonly string[],
): unknown => segments.reduce(childOf, document);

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
export function sameJson(a: unknown, b: unknown): boolean {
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
export function applied(
	document: unknown,
	operation: SpecPatchOperation,
): unknown {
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

export const startsWith = (
	path: readonly string[],
	prefix: readonly string[],
) =>
	path.length >= prefix.length &&
	prefix.every((segment, index) => segment === path[index]);

// ------------------------------------------------------- a patch of a caller

/** The operations a patch may have, and the characters it may take as JSON. */
const MAX_OPERATIONS = 100;
const MAX_PATCH = 200_000;
/** The values a patched spec may hold: a `copy` doubles what it copies, so a short patch can ask for any size. */
const MAX_VALUES = 200_000;
/** The characters of its keys and strings, for the same reason: a few copies of a long text are few values. */
const MAX_TEXT = 2_000_000;
/** How deep a value of a patch, or a patched spec, may be. */
const MAX_DEPTH = 100;

const OPERATIONS = ["add", "replace", "remove", "move", "copy", "test"];

/** Thrown by `patchSpec` for a patch that is malformed, too large or does not apply. */
export class InvalidPatch extends Error {
	override readonly name = "InvalidPatch";
}

/** Refuses a value too large or too deep: what it reads is bounded, whatever is shared in it. */
function checkSize(
	value: unknown,
	what: string,
	checkKey: (key: string) => void = () => {},
): void {
	let left = MAX_VALUES;
	let characters = MAX_TEXT;
	const count = (values: number, text: string): void => {
		left -= values;
		characters -= text.length;
		if (left < 0 || characters < 0) {
			throw new InvalidPatch(`${what} is too large.`);
		}
	};
	const visit = (node: unknown, depth: number): void => {
		count(1, typeof node === "string" ? node : "");
		if (typeof node !== "object" || node === null) return;
		if (depth > MAX_DEPTH) throw new InvalidPatch(`${what} is too deep.`);
		for (const key of Object.keys(node)) {
			checkKey(key);
			count(0, key);
			visit((node as Record<string, unknown>)[key], depth + 1);
		}
	};
	visit(value, 0);
}

/** A JSON Merge Patch (RFC 7396): `null` removes a key, an object merges, anything else replaces. */
function merged(target: unknown, patch: unknown): unknown {
	if (!isObject(patch)) return patch;
	const result = new Map(Object.entries(isObject(target) ? target : {}));
	for (const [key, value] of Object.entries(patch)) {
		if (value === null) result.delete(key);
		else result.set(key, merged(result.get(key), value));
	}
	return Object.fromEntries(result);
}

/** `value` as an operation, with only the keys of one. */
function operationOf(value: unknown): SpecPatchOperation {
	if (!isObject(value) || !OPERATIONS.includes(value.op as string)) {
		throw new PatchError(`"op" is one of ${OPERATIONS.join(", ")}.`);
	}
	const { op, path, from } = value;
	if (typeof path !== "string") {
		throw new PatchError(
			'"path" is a JSON Pointer, such as "/entities/Event".',
		);
	}
	if (op === "move" || op === "copy") {
		if (typeof from !== "string") {
			throw new PatchError(`"${op}" takes "from", a JSON Pointer.`);
		}
		return { op, from, path };
	}
	if (op === "remove") return { op, path };
	if (!Object.hasOwn(value, "value")) {
		throw new PatchError(`"${op}" takes "value".`);
	}
	return { op: op as "add" | "replace" | "test", path, value: value.value };
}

/** `document` with the top-level key an `add` of `/entities/Event` goes in, when it has none yet. */
function withCollection(
	document: unknown,
	operation: SpecPatchOperation,
): unknown {
	if (operation.op !== "add" || !isObject(document)) return document;
	const [key, name, ...rest] = segmentsOf(operation.path);
	return key === undefined ||
		name === undefined ||
		rest.length > 0 ||
		Object.hasOwn(document, key)
		? document
		: { ...document, [key]: {} };
}

/**
 * `spec` after `patch`: a JSON Patch (RFC 6902, a list of operations, applied
 * whole or not at all) or a JSON Merge Patch (RFC 7396, an object). An `add`
 * makes the top-level key it goes in, and a `move` never replaces a key.
 * Pure: `spec` is not changed. No pointer and no key reaches a prototype, and
 * the operations, the size of the patch and that of the result are bounded.
 * Throws an `InvalidPatch`; the result is not validated.
 */
export function patchSpec(spec: Spec, patch: unknown): Spec {
	const list = Array.isArray(patch);
	if (!list && !isObject(patch)) {
		throw new InvalidPatch(
			"A patch is a list of JSON Patch operations, or an object to merge.",
		);
	}
	if (list && patch.length > MAX_OPERATIONS) {
		throw new InvalidPatch(
			`A patch has ${MAX_OPERATIONS} operations at most, and this one ${patch.length}.`,
		);
	}
	checkSize(patch, "The patch", (key) => {
		if (PROTOTYPE_KEYS.has(key)) {
			throw new InvalidPatch(`A patch cannot have a key "${key}".`);
		}
	});
	if (JSON.stringify(patch).length > MAX_PATCH) {
		throw new InvalidPatch(`A patch is ${MAX_PATCH} characters at most.`);
	}
	let document: unknown = spec;
	if (!list) document = merged(spec, patch);
	else {
		for (const [index, value] of patch.entries()) {
			try {
				const operation = operationOf(value);
				document = applied(withCollection(document, operation), operation);
			} catch (error) {
				if (!(error instanceof PatchError)) throw error;
				throw new InvalidPatch(`ops[${index}]: ${error.message}`);
			}
			// Before the next operation, which could copy it again.
			if (isObject(value) && value.op === "copy") {
				checkSize(document, "The spec this patch gives");
			}
		}
	}
	if (!isObject(document)) {
		throw new InvalidPatch("The spec must stay a JSON object.");
	}
	checkSize(document, "The spec this patch gives");
	return document as unknown as Spec;
}
