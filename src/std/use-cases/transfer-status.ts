/** `transferStatus`: the state of an export or an import that a job runs. */
import { optionalOf } from "../../core/blueprint/optional";
import { ownInputOf } from "../../core/record/mask";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import {
	BooleanProperty,
	Integer,
	StringProperty,
} from "../properties/primitives";
import type { RunOptions } from "./auth";
import { Secret } from "./sent-link";
import { checkOptions, errorOf, fields, metaOf, ownerOf } from "./shared";
import {
	issuesField,
	requesterOf,
	storageOf,
	type TransferStorage,
} from "./transfer";
import {
	expire,
	fileKeyOf,
	isCommitted,
	isExpired,
	readState,
	secondsLeft,
	type TransferState,
	writeState,
} from "./transfer-state";
import type { TransferStatusMaker } from "./types";

/** The state, and the link of the file of an export, for who asked for it. */
export const transferStatus = useCasePluginOf<
	"transferStatus",
	TransferStatusMaker
>("transferStatus", {
	description:
		"The state and file of an export or import job, for who asked. Experimental.",
	compile: (target, options) => {
		checkOptions(target, options, ["owner", "requester", "storage"]);
		const owner = ownerOf(target, options);
		const requester =
			requesterOf(target, options, owner) ??
			target.unavailable(
				"a transfer is read by who asked for it: give the option owner, or requester: { context }",
			);
		const storage = storageOf(target, options);
		const meta = metaOf(target, options, "TransferStatus");
		const notFound = errorOf(
			target,
			options,
			"notFound",
			UseCaseEntityNotFound,
		);

		const run = async (
			{ id }: Readonly<{ id: string }>,
			{ context, dependencies }: RunOptions & { readonly context?: unknown },
		) => {
			const files = dependencies.storage as TransferStorage;
			const known = (context ?? {}) as Readonly<Record<string, unknown>>;
			const state = await readState(files, id);
			// Another caller, another tenant and no transfer are told alike.
			if (
				state === undefined ||
				state.entity !== target.entityName ||
				state.requester === undefined ||
				state.requester !== known[requester.context] ||
				// With both, both have to be who asked.
				(owner && state.owner !== known[owner.context]) ||
				(target.scope && state.tenant !== known[target.scope.context])
			) {
				throw new notFound({ source: String(meta.name) });
			}
			return answerOf(files, state, dependencies.repository);
		};

		return {
			...meta,
			blueprint: ownInputOf(fields(() => ({ id: StringProperty }))),
			response: fields(() => ({
				id: StringProperty,
				kind: StringProperty,
				status: StringProperty,
				rows: Integer,
				total: optionalOf(Integer),
				stored: optionalOf(Integer),
				failed: optionalOf(Integer),
				issues: issuesField(),
				truncated: optionalOf(BooleanProperty),
				error: optionalOf(StringProperty),
				filename: optionalOf(StringProperty),
				contentType: optionalOf(StringProperty),
				// Whoever holds it reads the file.
				url: optionalOf(Secret),
				content: optionalOf(StringProperty),
				expiresAt: optionalOf(StringProperty),
			})),
			// The owner too: a caller gives the context the import takes.
			context: fields(() => ({
				...(owner ? { [owner.context]: owner.field as never } : {}),
				[requester.context]: requester.field as never,
			})),
			dependencies: { repository: target.repository, storage },
			errors: [notFound],
			steps: [
				{ run: "readTransfer", fn: run, args: ["$input"], as: "answer" },
				{ return: "$answer" },
			],
		};
	},
});

/** What the caller is told of `state`; a file past its time is removed. */
async function answerOf(
	files: TransferStorage,
	state: TransferState,
	repository: unknown,
) {
	const {
		id,
		kind,
		rows,
		total,
		stored,
		failed,
		issues,
		truncated,
		error,
		file,
		expiresAt,
	} = state;
	if (isExpired(state)) {
		if (state.status !== "expired") await expire(files, state);
		return { id, kind, status: "expired", rows, expiresAt };
	}
	if (kind === "import" && state.status === "done" && !state.confirmed) {
		// Not told as done before the rows are there to be read.
		if (!(await isCommitted(repository, state))) {
			return { id, kind, status: "running", rows, total, expiresAt };
		}
		await writeState(files, { ...state, confirmed: true });
	}
	const answer = {
		id,
		kind,
		status: state.status as string,
		rows,
		total,
		stored,
		failed,
		issues,
		truncated,
		error,
	};
	if (!file) return { ...answer, expiresAt };
	const url = await files.url(fileKeyOf(id), {
		expiresIn: secondsLeft(state),
	});
	return {
		...answer,
		expiresAt,
		filename: file.name,
		contentType: file.contentType,
		// A storage with no link of its own gives the file itself.
		...(url === undefined
			? { content: await contentOf(await files.get(fileKeyOf(id))) }
			: { url }),
	};
}

/** The text of a file, its byte order mark kept, as the export of the call gives it. */
async function contentOf(file: Blob | undefined): Promise<string | undefined> {
	return file === undefined
		? undefined
		: new TextDecoder("utf-8", { ignoreBOM: true }).decode(
				await file.arrayBuffer(),
			);
}
