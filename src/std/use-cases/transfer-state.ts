/**
 * The state of a transfer that a job runs, kept in the storage beside its
 * files. The storage is outside of any transaction, and a job may run late,
 * again or twice: what these say is what holds then.
 */

import { currentTime } from "../../core/clock";
import type { TransferStorage } from "./transfer";

/** How long a transfer that is not finished is kept, in seconds, from when its run last began. */
export const KEPT = 86_400;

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
	/** Who reads its state and its file. */
	readonly requester: unknown;
	/** Whose rows an import makes. */
	readonly owner?: unknown;
	readonly tenant?: unknown;
	status: "queued" | "running" | "done" | "failed" | "expired";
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
	/** When it stops being read, and its files are deleted; every state has one. */
	expiresAt?: string;
	/** What an export matches, as it was asked: nothing the job does widens it. */
	where?: unknown;
	/** The columns of the file. */
	columns?: readonly string[];
	/** The options it was asked with, so that its job runs by the same ones. */
	fingerprint?: string;
	/** The id of each row, decided before any is stored, so that a retry stores none twice. */
	ids?: readonly unknown[];
	/** Ids of rows the run stored: that they are there says that it was committed. */
	proof?: readonly unknown[];
	/** Whether a read of the state has found them. */
	confirmed?: boolean;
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

/** The whole seconds `state` is still read for. */
export const secondsLeft = ({ expiresAt }: TransferState): number =>
	Math.floor((Date.parse(expiresAt ?? "") - currentTime()) / 1000) || 0;

/** Whether `state` is past its time; one that names none is. */
export const isExpired = (state: TransferState): boolean =>
	state.status === "expired" || secondsLeft(state) < 1;

/** Deletes what an expired transfer holds: its files, its filters and its rows' ids. */
export async function expire(
	storage: TransferStorage,
	state: TransferState,
): Promise<void> {
	await storage.delete(fileKeyOf(state.id));
	await storage.delete(inputKeyOf(state.id));
	await writeState(storage, {
		...state,
		status: "expired",
		file: undefined,
		where: undefined,
		ids: undefined,
		proof: undefined,
		issues: undefined,
	});
}

/**
 * Writes what a run found, unless the transfer ended meanwhile: a finished
 * result stays, when `stands` says it does, and so does an expired one.
 */
export async function saveRun(
	storage: TransferStorage,
	next: TransferState,
	stands: (found: TransferState) => Promise<boolean> = async () => true,
): Promise<boolean> {
	const found = await readState(storage, next.id);
	if (
		found !== undefined &&
		(found.status === "expired" ||
			(found.status === "done" && (await stands(found))))
	) {
		return false;
	}
	await writeState(storage, next);
	return true;
}

/**
 * Whether the rows a finished import tells of are there. The state is written
 * before the command of the run commits, so a commit that failed leaves it
 * saying done with no row.
 */
export async function isCommitted(
	repository: unknown,
	{ proof, confirmed }: TransferState,
): Promise<boolean> {
	// Found once: what is gone since was deleted, and is not to be made again.
	if (confirmed) return true;
	const findById = (
		repository as {
			readonly findById?: (id: unknown) => Promise<unknown>;
		}
	).findById;
	if (!proof?.length || findById === undefined) return true;
	for (const id of proof) {
		if ((await findById.call(repository, id)) !== undefined) return true;
	}
	return false;
}
