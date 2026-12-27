import { describe, expect, test } from "bun:test";
import { FormulaConflict, formulaOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "../../index";

// The formulas and the use cases of the tests are built as data.
type Loose = ReturnType<typeof JSON.parse>;

const ctx = StdUseCases.context as Loose;

const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NoteRefused",
	message: "refused",
});
const Other = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NoteRefused",
	message: "refused",
});

const before = ({ input }: Loose) => input;

const logsOf = (name: string) =>
	(repositoryOf as Loose)({
		entity: class extends entityOf(
			blueprintOf((c) => ({ line: c.string })),
			{ name },
		) {},
		actions: ["create"],
	});
const Logs = logsOf("Log");
const Archive = logsOf("Archived");

/**
 * A command with `operation` written by hand with `given`, over an entity
 * whose formula adds `added` to it.
 */
function byHand(operation: string, added: object, given: object): () => object {
	const formula = (formulaOf as Loose)("guarded", {
		operations: { [operation]: added },
	});
	const Entity = class extends (entityOf as Loose)(
		blueprintOf((c) => ({ title: c.string, at: c.optional.date })),
		{ name: "Note", change: ["title"], formulas: [formula] },
	) {};
	const Notes = (repositoryOf as Loose)({
		entity: Entity,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "findPage", "update", "delete"],
	});
	return () => {
		const Cmd = (commandOf as Loose)({
			name: "Cmd",
			useCases: () => ({ [operation]: ctx[operation](Notes, given) }),
		});
		return (applicationOf as Loose)({
			name: "a",
			provider: inMemoryProvider(),
			entities: {
				Note: Entity,
				Log: (Logs as Loose).entity,
				Archived: (Archive as Loose).entity,
			},
			repositories: { Notes, logs: Logs, Archive },
			commands: { Cmd },
		});
	};
}

describe("a use case written by hand keeps the very functions of a formula (SEC-144)", () => {
	for (const [name, operation, added, same, other] of [
		[
			"before of create",
			"create",
			{ before },
			{ before },
			{ before: ({ input }: Loose) => input },
		],
		[
			"an exception of errors",
			"create",
			{ errors: { notFound: Refused } },
			{ errors: { notFound: Refused } },
			{ errors: { notFound: Other } },
		],
		[
			"an exception of throws",
			"create",
			{ throws: [Refused] },
			{ throws: [Refused] },
			{ throws: [Other] },
		],
		[
			"after of update",
			"update",
			{ after: before },
			{ after: before },
			{ after: () => undefined },
		],
		[
			"before of delete",
			"delete",
			{ before },
			{ before },
			{ before: ({ input }: Loose) => input },
		],
		[
			"a repository of dependencies",
			"create",
			{ dependencies: { logs: Logs } },
			{ dependencies: { logs: Logs } },
			{ dependencies: { logs: Archive } },
		],
	] as const) {
		test(`${name}: another one is refused (SEC-144)`, () => {
			expect(byHand(operation, added, other)).toThrow(FormulaConflict);
		});

		test(`${name}: the same one is kept (SEC-144)`, () => {
			expect(byHand(operation, added, same)).not.toThrow();
		});
	}

	test("data is compared by what it says (SEC-144)", () => {
		const values = () => ({ values: { title: "kept" } });
		expect(byHand("create", values(), values())).not.toThrow();
		expect(
			byHand("create", values(), { values: { title: "another" } }),
		).toThrow(FormulaConflict);
	});
});
