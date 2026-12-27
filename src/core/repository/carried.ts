import { EncryptedValueUnreadable } from "../encryption/exceptions";
import type { RepositoryData } from "./types/repository.interface";

// What a row read from a store with encrypted values says of the keys its
// entity no longer has. It is a key of the row itself, a symbol: a copy made
// by spreading it has the note too, and nobody else sees it.

const Carried = Symbol("carried");

/** Of a row given by a repository, the keys whose value is not to be written as it is. */
export interface CarriedKeys {
	/** The entity, as an error names it. */
	readonly entity: string;
	/** Those that were encrypted, with the value opened: encrypted again when written. */
	readonly opened: Set<string>;
	/** Those that do not open, by the text stored, which is written back as it is. */
	readonly closed: Map<string, string>;
	/** Of both, those that would move (`renamedFrom`) to a key that cannot take them, and why. */
	readonly stuck: Map<
		string,
		{ readonly to: string; readonly reason: string }[]
	>;
}

type Noted = RepositoryData & { readonly [Carried]?: CarriedKeys };

/** The note of `data`; `undefined` when it does not come from a row with one. */
export const carriedIn = (data: object): CarriedKeys | undefined =>
	(data as Noted)[Carried];

/** `row` with `note`, when it says something. */
export const withCarried = (
	row: RepositoryData,
	note: CarriedKeys,
): RepositoryData =>
	note.opened.size + note.closed.size === 0
		? row
		: ({ ...row, [Carried]: note } as RepositoryData);

/** `data` without its note, as a store takes it. */
export function withoutCarried(data: RepositoryData): RepositoryData {
	const { [Carried]: _note, ...rest } = data as Noted;
	return rest;
}

const unreadable = (entity: string, key: string, reason: string) =>
	new EncryptedValueUnreadable({ source: entity, details: { key, reason } });

/** `text` as it is in `value`, still the one of the row. */
const isClosed = (
	{ closed }: CarriedKeys,
	key: string,
	value: unknown,
): boolean => closed.has(key) && closed.get(key) === value;

/** Whether `value`, of `key` of a row with `note`, is to be encrypted as it is written. */
export const isResealed = (
	note: CarriedKeys,
	key: string,
	value: unknown,
): boolean =>
	note.opened.has(key) || (note.closed.has(key) && !isClosed(note, key, value));

/** Whether `value`, of `key` of a row with `note`, is written as it is stored: it did not open. */
export const isLeft = (
	note: CarriedKeys | undefined,
	key: string,
	value: unknown,
): boolean => note !== undefined && isClosed(note, key, value);

/**
 * Runs `step`, one of the `upgrade` of an entity, with `value`. A key that
 * does not open is not among those it copies, and throws when it is read; what
 * the step gives has it as it was, so that a step about something else neither
 * fails nor loses it.
 */
export function throughStep(
	step: (data: Record<string, unknown>) => unknown,
	value: RepositoryData,
): unknown {
	const note = carriedIn(value);
	if (note === undefined) return step(Object.freeze({ ...value }));
	const given: Record<string, unknown> = withoutCarried(value);
	const hidden = [...note.closed].filter(([key]) =>
		isClosed(note, key, given[key]),
	);
	for (const [key] of hidden) {
		Object.defineProperty(given, key, {
			enumerable: false,
			get() {
				throw unreadable(
					note.entity,
					key,
					"the cipher does not have the key it was encrypted with, or it was changed.",
				);
			},
		});
	}
	const next = step(Object.freeze(given));
	if (typeof next !== "object" || next === null || Array.isArray(next)) {
		return next;
	}
	const result: Record<PropertyKey, unknown> = { ...next, [Carried]: note };
	for (const [key, text] of hidden) {
		if (!Object.hasOwn(next, key)) result[key] = text;
	}
	return result;
}

/** Throws when `value`, of an entity's row, would move an encrypted value to a key that cannot take it. */
export function assertMovable(value: RepositoryData): void {
	const note = carriedIn(value);
	if (note === undefined) return;
	for (const [from, moves] of note.stuck) {
		if (!Object.hasOwn(value, from)) continue;
		for (const { to, reason } of moves) {
			if (value[to] === undefined) throw unreadable(note.entity, from, reason);
		}
	}
}
