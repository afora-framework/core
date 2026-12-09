/**
 * An application holding everything the served contracts must leave out
 * (a repository, a provider, an environment, steps, a hand-written use case,
 * exception messages), for the tests of #311 here and in the HTTP sinks.
 */
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	enumOf,
	environmentOf,
	exceptionOf,
	inMemoryProvider,
	listOf,
	optionalOf,
	outputOf,
	RepositoryEntityNotFound,
	recordOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { compileRoutes, type HttpOptions } from "@afora/core/adapters";

const Status = enumOf(["draft", "published"], { name: "Status" });
const Address = recordOf(
	blueprintOf((ctx) => ({ street: ctx.text, pin: ctx.string })),
	{ name: "Address", sensitive: ["pin"] },
);
class Note extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text.with({ min: 2 }),
		status: Status,
		secret: ctx.optional.password,
		address: optionalOf(Address),
	})),
	{ name: "Note" },
) {}
const Notes = repositoryOf({
	entity: Note,
	actions: ["findById", "findMany", "create"],
	provider: inMemoryProvider(),
});
const Settings = environmentOf(
	blueprintOf((ctx) => ({ NOTES_SECRET_TOKEN: ctx.optional.string })),
	{ source: () => ({ NOTES_SECRET_TOKEN: "s3cr3t-value" }) },
);
const NoteMissing = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NoteMissing",
	message: "The note you asked for is hidden in the vault.",
});

class AddNote extends useCaseOf({
	name: "AddNote",
	description: "Writes a note.",
	tags: ["notes"],
	route: { method: "post", path: "/notes", status: 201 },
	blueprint: blueprintOf((ctx) => ({
		title: ctx.text.with({ min: 2 }),
		status: Status,
		pin: ctx.optional.string,
	})),
	response: blueprintOf(() => ({ note: Note })),
	dependencies: { Notes, Settings },
}) {
	override async execute() {
		const { title, status, pin } = this.input;
		const note = await this.dependencies.Notes.create(
			new Note({
				title,
				status,
				...(pin === undefined ? {} : { address: { street: "Main", pin } }),
			}),
		);
		return { note };
	}
}
class ReadNote extends useCaseOf({
	name: "ReadNote",
	route: { method: "get", path: "/notes/{id}" },
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf(() => ({ note: Note })),
	errors: [NoteMissing, RepositoryEntityNotFound],
	dependencies: { Notes },
}) {
	override async execute() {
		const note = await this.dependencies.Notes.findById(this.input.id);
		if (!note) throw new NoteMissing({ source: "ReadNote" });
		return { note };
	}
}
const ListNotes = useCaseOf({
	name: "ListNotes",
	route: { method: "get", path: "/notes" },
	blueprint: blueprintOf((ctx) => ({ limit: ctx.optional.integer })),
	response: listOf(Note, { maxItems: 50 }),
	steps: [{ return: [] }],
});
const Purge = useCaseOf({
	name: "Purge",
	route: { method: "delete", path: "/notes" },
	access: { scopes: ["admin"] },
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ count: ctx.integer })),
	steps: [{ return: { count: 0 } }],
});

const Notebook = commandOf({
	name: "Notebook",
	useCases: { add: AddNote, read: ReadNote, list: ListNotes, purge: Purge },
});
export const app = applicationOf({
	name: "notebook",
	entities: { Note },
	records: { Address },
	repositories: { Notes },
	environments: { Settings },
	useCases: { AddNote, ReadNote, ListNotes, Purge },
	commands: { Notebook },
});

/** The contracts document the route table serves with `options`. */
export function servedContracts(
	options: HttpOptions = { contracts: {} },
): Record<string, unknown> {
	const { operations } = outputOf({ name: "Api", commands: app });
	const table = compileRoutes(
		operations,
		options,
		{ output: { name: "Api", statuses: {} } },
		{ source: "test" },
	);
	return JSON.parse(table.contracts?.handle().body ?? "null");
}

/** Text the contracts must never hold. */
export const ABSENT = [
	"repositories",
	'"Notes"',
	"provider",
	"inMemory",
	"environments",
	"Settings",
	"NOTES_SECRET_TOKEN",
	"s3cr3t-value",
	"steps",
	"return",
	"import",
	"implementation",
	"dependencies",
	"commands",
	"outputs",
	"message",
	"hidden in the vault",
];
