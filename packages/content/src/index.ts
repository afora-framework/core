/**
 * `@afora/content`: content as formulas. `revisioned`, on an entity of
 * revisions, keeps the published version apart from the one being edited:
 * readers never read the entry, they read a revision. Experimental.
 */
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
} from "@afora/core/experimental";
import {
	published,
	publishedList,
	publishRevision,
	revert,
	unpublishRevision,
} from "./publication";
import { REVISION_KEYS, Revisioned } from "./records";
import { revise, revision, revisions } from "./revisions";

export { REVISION_KEYS, Revisioned, RevisionedRecord } from "./records";
export {
	published,
	publishedList,
	publishRevision,
	revert,
	revise,
	revision,
	revisions,
	unpublishRevision,
};

const SCOPES = { scopes: ["content:write"] };
/** Who writes: the access of an editor, with the caller as the author. */
const AUTHOR = { ...SCOPES, context: { userId: "subject" } } as const;

/** Versions of the entries of another entity, one of them published. */
export const revisioned = formulaOf("revisioned", {
	version: "1.0.0",
	description:
		"Stored versions of the entries of another entity, the published one kept apart from the one being edited.",
	requires: { keys: { entry: "entity" } },
	plugins: [Revisioned],
	// A revision made by an input would choose its number, its values and whether it is public.
	keeps: ["create"],
	useCases: {
		revise: {
			plugin: revise,
			route: { method: "put", path: "/{entryId}" },
			access: AUTHOR,
		},
		revisions: {
			plugin: revisions,
			route: { method: "get", path: "/{entryId}/revisions" },
			access: SCOPES,
		},
		revision: {
			plugin: revision,
			route: { method: "get", path: "/{entryId}/revisions/{number}" },
			access: SCOPES,
		},
		revert: {
			plugin: revert,
			route: { method: "post", path: "/{entryId}/revert" },
			access: AUTHOR,
		},
		publish: {
			plugin: publishRevision,
			route: { method: "post", path: "/{entryId}/publish" },
			access: SCOPES,
		},
		unpublish: {
			plugin: unpublishRevision,
			route: { method: "post", path: "/{entryId}/unpublish" },
			access: SCOPES,
		},
		// The only two a resource may open to anyone, and it has to say so.
		published: {
			plugin: published,
			route: { method: "get", path: "/{entryId}/published" },
		},
		publishedList: {
			plugin: publishedList,
			route: { method: "get", path: "/published" },
		},
	},
	operations: { create: { omit: REVISION_KEYS } },
} as const);

/**
 * The formulas of content, the export the package.json names: in an
 * `afora.json`, `"formulas": ["revisioned"]`; in TypeScript,
 * `formulas: [ContentFormulas.context.revisioned]`. After a change, run
 * `bun run catalog`, which writes it in the package.json as data.
 */
export const ContentFormulas = formulaCatalogOf(revisioned);

/**
 * The same formulas as data, for the `--formulas` flag of codegen: what the
 * `"afora"` field of the package.json holds.
 */
export const formulas = formulaEntriesOf(ContentFormulas, {
	module: "@afora/content",
	export: "ContentFormulas",
});
