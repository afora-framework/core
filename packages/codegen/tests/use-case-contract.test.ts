import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	contractOf,
	entityOf,
	implementationOf,
	inMemoryProvider,
	listOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { extractSpec } from "../src";

class Note extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
const Notes = repositoryOf({
	entity: Note,
	actions: ["findMany", "create"],
	provider: inMemoryProvider(),
});
const ListNotes = contractOf({
	name: "ListNotes",
	description: "Every note.",
	route: { method: "get", path: "/notes" },
	blueprint: blueprintOf(() => ({})),
	response: listOf(Note),
});

/** The application, its use case implementing the contract or declared inline. */
function app(fromContract: boolean) {
	const settings = { dependencies: { Notes } };
	class List extends (fromContract
		? implementationOf(ListNotes, settings)
		: useCaseOf({ ...ListNotes, ...settings })) {
		override async execute() {
			return (await this.dependencies.Notes.findMany()) as never;
		}
	}
	return applicationOf({
		name: "notes",
		entities: { Note },
		repositories: { Notes },
		useCases: { ListNotes: List },
	});
}

/** A hand-written `execute` is imported as it is. */
const options = { imports: { "useCases.ListNotes": "./list.ts#List" } };

describe("a use case implementing a contract", () => {
	test("is extracted as the same use case declared inline", () => {
		const fromContract = extractSpec(app(true), options);
		expect(fromContract.useCases?.ListNotes?.route).toEqual({
			method: "get",
			path: "/notes",
		});
		expect(fromContract).toEqual(extractSpec(app(false), options));
	});
});
