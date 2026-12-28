import {
	applicationOf,
	blueprintBuilderOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
	resourceOf,
	Std,
	variantOf,
} from "@afora/core";
import { localizedPluginOf } from "@afora/core/experimental";
import { ContentFormulas, previewSigner } from "../src/index";

const { revisioned, translated, previewable } = ContentFormulas.context;

const localized = blueprintBuilderOf(
	Std,
	localizedPluginOf({ default: "pt", others: ["en"] }),
);

class Author extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{ name: "Author", change: ["name"] },
) {}

/** A story as it is declared today. */
class Story extends entityOf(
	localized((ctx) => ({
		title: ctx.localizedOf(ctx.text),
		teaser: ctx.optional.text,
		summary: ctx.optionalOf(ctx.localizedOf(ctx.text)),
		seo: ctx.optionalOf(localized((seo) => ({ heading: seo.text }))),
		block: ctx.optionalOf(
			variantOf("kind", {
				quote: blueprintOf((block) => ({ text: block.text })),
			}),
		),
		tags: ctx.optionalOf(ctx.listOf(localized((tag) => ({ name: tag.text })))),
		notes: ctx.optionalOf(
			localized((note) => ({ line: note.localizedOf(note.text) })),
		),
		author: ctx.optionalOf(Author),
		lead: ctx.optional.text,
	})),
	{
		name: "Story",
		versioned: true,
		change: ["title", "teaser", "summary", "seo", "block", "tags"],
	},
) {}

class StoryRevision extends entityOf(
	blueprintOf(() => ({ entry: optionalOf(Story) })),
	{ name: "StoryRevision", formulas: [revisioned, translated, previewable] },
) {}

export function newsroom() {
	const provider = inMemoryProvider();
	const Authors = repositoryOf({
		entity: Author,
		provider,
		actions: ["findById", "findMany", "create"],
	});
	const Stories = repositoryOf({
		entity: Story,
		provider,
		relations: [Authors],
		actions: ["findById", "findPage", "create", "update"],
	});
	const Revisions = repositoryOf({
		entity: StoryRevision,
		provider,
		relations: [Stories],
		actions: [
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	const Desk = commandOf({
		name: "Desk",
		transaction: true,
		context: blueprintOf((ctx) => ({ userId: ctx.optional.string })),
		useCases: (ctx) => ({
			...resourceOf(Authors, {
				path: "/authors",
				actions: ["create"],
				access: { public: true },
				names: { create: "createAuthor" },
			})(ctx),
			...resourceOf(Stories, {
				path: "/stories",
				actions: ["create", "update"],
				access: { public: true },
			})(ctx),
			...resourceOf(Revisions, {
				path: "/revisions",
				actions: [],
				access: {
					published: { public: true },
					publishedList: { public: true },
				},
			} as never)(ctx),
		}),
	});
	const App = applicationOf({
		name: "news",
		commands: { Desk },
		repositories: { Authors, Stories, Revisions },
		entities: { Author, Story, StoryRevision },
		services: {
			previewSigner: previewSigner({
				secret: "a secret of at least 32 characters, one",
			}),
		},
	} as never);
	const run = async (
		operation: string,
		input: object = {},
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		(
			App as never as {
				commands: { Desk: { run(...args: unknown[]): Promise<never> } };
			}
		).commands.Desk.run(operation, input, { context: {} });
	/** A published story whose stored values are `values`, as an older declaration wrote them. */
	const storedAs = async (values: object): Promise<string> => {
		const { item } = await run("create", { title: { pt: "Um" } });
		const Repo = Revisions as never as {
			create(input: object): Promise<unknown>;
		};
		const entry = await (
			Stories as never as { findById(id: string): Promise<unknown> }
		).findById(item.id);
		await Repo.create({
			entry,
			number: 1,
			numberKey: `${item.id}:1`,
			values,
			liveOf: item.id,
			publishedAt: "2026-01-01T00:00:00.000Z",
		});
		return item.id as string;
	};
	return { App, run, storedAs };
}
