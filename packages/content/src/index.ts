/**
 * `@afora/content`: content as formulas. `revisioned`, on an entity of
 * revisions, keeps the published version apart from the one being edited:
 * readers never read the entry, they read a revision. Experimental.
 */
import { JsonProperty } from "@afora/core";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
	formulaOption,
} from "@afora/core/experimental";
import {
	published,
	publishedList,
	publishRevision,
	revert,
	unpublishRevision,
} from "./publication";
import {
	REVISION_KEYS,
	Revisioned,
	SCHEDULE_KEYS,
	Scheduled,
	TRANSLATION_KEYS,
	Translated,
} from "./records";

export { TREE_KEYS, Tree, TreeRecord } from "./tree-records";

import { addPage } from "./add-page";
import { move, reorder } from "./move";
import {
	InvalidPreviewSecret,
	PreviewSigner,
	preview,
	previewLink,
	previewSigner,
} from "./preview";
import { revise, revision, revisions } from "./revisions";
import { schedule, scheduledPublish, scheduledUnpublish } from "./schedule";
import { missing, publishLanguage, unpublishLanguage } from "./translated";
import { byPath, children, removePage } from "./tree";
import { TREE_KEYS, Tree } from "./tree-records";

export type { PreviewSigning } from "./preview";
export { services } from "./preview";
export {
	REVISION_KEYS,
	Revisioned,
	RevisionedRecord,
	SCHEDULE_KEYS,
	Scheduled,
	ScheduledRecord,
	TRANSLATION_KEYS,
	Translated,
	TranslatedRecord,
} from "./records";
export {
	addPage,
	byPath,
	children,
	InvalidPreviewSecret,
	missing,
	move,
	PreviewSigner,
	preview,
	previewLink,
	previewSigner,
	published,
	publishedList,
	publishLanguage,
	publishRevision,
	removePage,
	reorder,
	revert,
	revise,
	revision,
	revisions,
	schedule,
	scheduledPublish,
	scheduledUnpublish,
	unpublishLanguage,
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

/** A revision published, and unpublished, when its time comes. */
export const scheduled = formulaOf("scheduled", {
	version: "1.0.0",
	description:
		"A revision published and unpublished at the times it was given, by jobs of the application.",
	options: {
		jobContext: { type: "value", field: JsonProperty, optional: true },
	},
	requires: { plugins: ["revisioned"] },
	plugins: [Scheduled],
	// Without its jobs, or with a run of its own for them, what was scheduled
	// would not happen; a create could set a time no job was made for.
	keeps: [
		"create",
		"scheduledPublish",
		"scheduledUnpublish",
		"publishDue",
		"unpublishDue",
	],
	useCases: {
		schedule: {
			plugin: schedule,
			route: { method: "post", path: "/{entryId}/schedule" },
			access: SCOPES,
		},
		// Only its job runs each: called otherwise, it answers that there is nothing.
		scheduledPublish: { plugin: scheduledPublish, access: { public: true } },
		scheduledUnpublish: {
			plugin: scheduledUnpublish,
			access: { public: true },
		},
	},
	operations: { create: { omit: SCHEDULE_KEYS } },
	jobs: {
		publishDue: {
			run: "scheduledPublish",
			context: formulaOption("jobContext"),
		},
		unpublishDue: {
			run: "scheduledUnpublish",
			context: formulaOption("jobContext"),
		},
	},
} as const);

/** The languages of a revision published one by one. */
export const translated = formulaOf("translated", {
	version: "1.0.0",
	description:
		"The languages of the localized keys published one by one, the fallback among the published ones.",
	requires: { plugins: ["revisioned"] },
	plugins: [Translated],
	// A create that took them would publish a language nobody did.
	keeps: ["create"],
	useCases: {
		publishLanguage: {
			plugin: publishLanguage,
			route: { method: "post", path: "/{entryId}/languages/publish" },
			access: SCOPES,
		},
		unpublishLanguage: {
			plugin: unpublishLanguage,
			route: { method: "post", path: "/{entryId}/languages/unpublish" },
			access: SCOPES,
		},
		missing: {
			plugin: missing,
			route: { method: "get", path: "/missing" },
			access: SCOPES,
		},
	},
	operations: { create: { omit: TRANSLATION_KEYS } },
} as const);

/** A signed link that shows a draft, for a time. */
export const previewable = formulaOf("previewable", {
	version: "1.0.0",
	description:
		"A signed link that shows the draft of an entry to whoever has it, until it ends.",
	requires: { plugins: ["revisioned"] },
	useCases: {
		previewLink: {
			plugin: previewLink,
			route: {
				method: "post",
				path: "/{entryId}/preview-link",
				cache: "no-store",
			},
			access: SCOPES,
		},
		// The token is what guards it.
		preview: {
			plugin: preview,
			route: { method: "get", path: "/{entryId}/preview", cache: "no-store" },
			access: { public: true },
		},
	},
} as const);

/** A tree of pages: a parent, an order and a path of each. */
export const tree = formulaOf("tree", {
	version: "1.0.0",
	description:
		"A tree of pages: each has a parent, an order among its siblings and a path of its own.",
	requires: { keys: { slug: "text" } },
	plugins: [Tree],
	// A create that took them would write a path no parent has; the standard
	// delete would leave the pages under one without a parent.
	// Without removePage the standard delete would be served; without the
	// others, a page would have no way to its place that keeps the tree whole.
	keeps: ["create", "delete", "removePage", "move", "reorder", "addPage"],
	useCases: {
		addPage: {
			plugin: addPage,
			route: { method: "post", path: "/add" },
			access: SCOPES,
		},
		children: {
			plugin: children,
			route: { method: "get", path: "/children" },
			access: SCOPES,
		},
		byPath: {
			plugin: byPath,
			route: { method: "get", path: "/by-path" },
			access: SCOPES,
		},
		move: {
			plugin: move,
			route: { method: "post", path: "/{id}/move" },
			access: SCOPES,
		},
		reorder: {
			plugin: reorder,
			route: { method: "post", path: "/reorder" },
			access: SCOPES,
		},
		// The route of the standard delete: serving both is refused.
		removePage: {
			plugin: removePage,
			route: { method: "delete", path: "/{id}" },
			access: SCOPES,
		},
	},
	// What `children` and `move` read: the pages of a parent, and of the root.
	indexes: {
		byParent: { where: ["parent"], orderBy: "position" },
		byDepth: { where: ["depth"], orderBy: "position" },
	},
	operations: {
		create: { omit: TREE_KEYS },
		// What keeps a delete written by hand out, and says what to serve.
		delete: {
			description:
				'A page of a tree is removed by "removePage", which keeps one with pages under it.',
		},
	},
} as const);

/**
 * The formulas of content, the export the package.json names: in an
 * `afora.json`, `"formulas": ["revisioned"]`; in TypeScript,
 * `formulas: [ContentFormulas.context.revisioned]`. After a change, run
 * `bun run catalog`, which writes it in the package.json as data.
 */
export const ContentFormulas = formulaCatalogOf(
	revisioned,
	scheduled,
	translated,
	previewable,
	tree,
);

/**
 * The same formulas as data, for the `--formulas` flag of codegen: what the
 * `"afora"` field of the package.json holds.
 */
export const formulas = formulaEntriesOf(ContentFormulas, {
	module: "@afora/content",
	export: "ContentFormulas",
});
