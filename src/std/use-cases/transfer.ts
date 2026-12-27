/**
 * What `export`, `import` and `transferStatus` share: the columns, the
 * storage and the state of a transfer that a job runs.
 */

import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import { currentTime } from "../../core/clock";
import { isEncryptedKey } from "../../core/entity/encrypted";
import { sensitivePathOf } from "../../core/record/sensitive";
import { isService } from "../../core/use-case/service";
import { isPlain } from "../../core/use-case/steps/references";
import type {
	UseCaseFieldPlan,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import type { UseCaseDependency } from "../../core/use-case/use-case";
import { Integer, StringProperty } from "../properties/primitives";
import type { Options, Owner } from "./shared";
import { fields } from "./shared";

/** What the option `storage` needs of a service, as `Storage` of `@afora/storage` has. */
export interface TransferStorage {
	put(
		key: string,
		body: Blob,
		options?: { readonly contentType?: string },
	): Promise<unknown>;
	get(key: string): Promise<Blob | undefined>;
	delete(key: string): Promise<void>;
	url(
		key: string,
		options?: { readonly expiresIn?: number },
	): Promise<string | undefined>;
}

export type TransferFormat = "csv" | "jsonl";

export const CONTENT_TYPES: Readonly<Record<TransferFormat, string>> = {
	csv: "text/csv; charset=utf-8",
	jsonl: "application/x-ndjson; charset=utf-8",
};

const DELIMITERS = [",", ";", "\t", "|"];

/** The options `format` and `delimiter`. */
export function formatOf(
	target: UseCaseTargetInfo,
	{ format = "csv", delimiter }: Options,
): { readonly format: TransferFormat; readonly delimiter: string } {
	if (format !== "csv" && format !== "jsonl") {
		target.unavailable('the option format must be "csv" or "jsonl"');
	}
	if (delimiter !== undefined) {
		if (format !== "csv") {
			target.unavailable('the option delimiter is of the format "csv"');
		}
		if (!DELIMITERS.includes(delimiter as string)) {
			target.unavailable('the option delimiter must be ",", ";", a tab or "|"');
		}
	}
	return {
		format: format as TransferFormat,
		delimiter: (delimiter as string | undefined) ?? ",",
	};
}

/** A whole number above 0 that the option `name` gives, `fallback` when left out. */
export function countOf(
	target: UseCaseTargetInfo,
	options: Options,
	name: string,
	fallback: number,
	most = Number.MAX_SAFE_INTEGER,
): number {
	const value = options[name] ?? fallback;
	if (
		!Number.isInteger(value) ||
		(value as number) < 1 ||
		(value as number) > most
	) {
		target.unavailable(
			`the option ${name} must be a whole number from 1 to ${most}`,
		);
	}
	return value as number;
}

/** The option `columns`: the names, each once. */
export function columnNamesOf(
	target: UseCaseTargetInfo,
	{ columns }: Options,
): readonly string[] {
	if (
		!Array.isArray(columns) ||
		columns.length === 0 ||
		!columns.every((column) => typeof column === "string")
	) {
		return target.unavailable("the option columns must be a list of keys");
	}
	if (new Set(columns).size !== columns.length) {
		target.unavailable("the option columns names a column twice");
	}
	return columns;
}

export interface Column {
	/** The name in the header: that of the input, `authorId` for `author`. */
	readonly name: string;
	readonly plan: UseCaseFieldPlan;
}

/**
 * The column `name` of an export: a key of the entity, or its name in an
 * input. One that is sensitive or encrypted, or holds such a value at any
 * depth, is refused.
 */
export function exportColumnOf(
	target: UseCaseTargetInfo,
	name: string,
): Column {
	const plan =
		target.fields.find((field) => field.input.key === name) ??
		target.field(name);
	const { key } = plan;
	if (isEncryptedKey(target.entity, key)) {
		target.unavailable(`column "${name}" is encrypted`);
	}
	if (plan.kind === "entity-list") {
		target.unavailable(`column "${name}" holds a list of entities`);
	}
	// A column of an entity is its id, and nothing else of it.
	if (
		plan.sensitive ||
		(plan.kind !== "entity" &&
			sensitivePathOf(target.entity.blueprint, [key]) !== undefined)
	) {
		target.unavailable(`column "${name}" is sensitive, or holds what is`);
	}
	return { name: plan.input.key, plan };
}

/** The value of `column` in `data`, an entity as `toJSON` gives it. */
export function columnValueOf(
	{ plan }: Column,
	data: Readonly<Record<string, unknown>>,
): unknown {
	const value = data[plan.key];
	if (plan.kind !== "entity") return value;
	return (value as { readonly id?: unknown } | null | undefined)?.id;
}

/** The option `storage`, a service with `put`, `get`, `delete` and `url`. */
export function storageOf(
	target: UseCaseTargetInfo,
	{ storage }: Options,
): UseCaseDependency {
	if (!isService(storage)) {
		return target.unavailable(
			"the option storage must be a service with put, get, delete and url, as Storage of @afora/storage",
		);
	}
	return storage as UseCaseDependency;
}

export interface Requester {
	readonly context: string;
	readonly field: unknown;
}

/**
 * Who a transfer belongs to: the context key of the option `requester`, or
 * that of `owner`.
 */
export function requesterOf(
	target: UseCaseTargetInfo,
	{ requester }: Options,
	owner: Owner | undefined,
): Requester | undefined {
	if (requester === undefined) {
		return owner ? { context: owner.context, field: owner.field } : undefined;
	}
	if (
		!isPlain(requester) ||
		typeof requester.context !== "string" ||
		!/^[A-Za-z_][A-Za-z0-9_]*$/.test(requester.context)
	) {
		return target.unavailable(
			"the option requester must be { context }, naming a context key",
		);
	}
	const context = requester.context;
	return {
		context,
		field: owner?.context === context ? owner.field : StringProperty,
	};
}

/** The field of the key of the scope of the repository. */
export function scopeFieldOf(target: UseCaseTargetInfo): unknown {
	const { scope } = target;
	if (scope === undefined) return undefined;
	const plan = target.field(scope.key);
	return plan.kind === "entity"
		? plan.related?.blueprint.properties.id
		: plan.input.field;
}

/** A row of the file that was refused. */
export interface TransferIssue {
	/** The row as a person counts it in the file: the header of a CSV is 1. */
	readonly row: number;
	readonly column?: string;
	readonly code: string;
	readonly message: string;
}

export interface TransferState {
	readonly id: string;
	readonly kind: "export" | "import";
	readonly entity: string;
	readonly requester: unknown;
	readonly tenant?: unknown;
	status: "queued" | "running" | "done" | "failed";
	/** The rows read so far. */
	rows: number;
	/** Those of the file, for an import. */
	total?: number;
	stored?: number;
	failed?: number;
	issues?: readonly TransferIssue[];
	truncated?: boolean;
	/** Why it failed, when it did. */
	error?: string;
	/** The name of the file of an export, once it is there. */
	file?: { readonly name: string; readonly contentType: string };
	expiresAt?: string;
	/** What an export matches, as it was asked: nothing the job does widens it. */
	where?: unknown;
	/** The columns of the file. */
	columns?: readonly string[];
	/** The options of an import, so that its job runs by the same ones. */
	fingerprint?: string;
	/** The id of each row, decided before any is stored, so that a retry stores none twice. */
	ids?: readonly unknown[];
	/** How often the job began. */
	attempts?: number;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const stateKeyOf = (id: string): string => `transfers/${id}/state.json`;
export const inputKeyOf = (id: string): string => `transfers/${id}/input`;
export const fileKeyOf = (id: string): string => `transfers/${id}/file`;

export async function writeState(
	storage: TransferStorage,
	state: TransferState,
): Promise<void> {
	await storage.put(stateKeyOf(state.id), new Blob([JSON.stringify(state)]), {
		contentType: "application/json",
	});
}

/** The state of the transfer `id`, or `undefined` when there is none. */
export async function readState(
	storage: TransferStorage,
	id: unknown,
): Promise<TransferState | undefined> {
	// Checked before it is a key.
	if (typeof id !== "string" || !ID.test(id)) return undefined;
	const found = await storage.get(stateKeyOf(id));
	return found && (JSON.parse(await found.text()) as TransferState);
}

/** The time `seconds` from now, as ISO 8601 text. */
export const inSeconds = (seconds: number): string =>
	new Date(currentTime() + seconds * 1000).toISOString();

/** The field `issues` of an import and of `transferStatus`. */
export const issuesField = () =>
	optionalOf(
		listOf(
			fields(() => ({
				row: Integer,
				column: optionalOf(StringProperty),
				code: StringProperty,
				message: StringProperty,
			})),
		),
	);
