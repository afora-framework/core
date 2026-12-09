import { describe, expect, test } from "bun:test";
import {
	compileRoutes,
	contractsDocumentOf,
	type HttpOptions,
	httpOptionsIssue,
} from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	enumOf,
	environmentOf,
	exceptionOf,
	InvalidOutputStage,
	inMemoryProvider,
	listOf,
	outputOf,
	RepositoryEntityNotFound,
	recordOf,
	repositoryOf,
	useCaseOf,
} from "../../index";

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
		address: Address,
	})),
	{ name: "Note" },
) {}
const Notes = repositoryOf({
	entity: Note,
	actions: ["findById", "create"],
	provider: inMemoryProvider(),
});
const Settings = environmentOf(
	blueprintOf((ctx) => ({ NOTES_SECRET_TOKEN: ctx.string })),
	{ source: () => ({ NOTES_SECRET_TOKEN: "s3cr3t-value" }) },
);
const NoteMissing = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NoteMissing",
	message: "The note you asked for is hidden in the vault.",
});

class ReadNote extends useCaseOf({
	name: "ReadNote",
	description: "One note.",
	route: { method: "get", path: "/notes/{id}" },
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf(() => ({ note: Note })),
	errors: [NoteMissing, RepositoryEntityNotFound],
	dependencies: { Notes, Settings },
}) {
	override async execute(): Promise<never> {
		throw new NoteMissing({ source: "ReadNote" });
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
const Ping = useCaseOf({
	name: "Ping",
	access: { public: true },
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
	steps: [{ return: { ok: true } }],
});

const Notebook = commandOf({
	name: "Notebook",
	useCases: { read: ReadNote, list: ListNotes, purge: Purge, ping: Ping },
});
const app = applicationOf({
	name: "notebook",
	entities: { Note },
	records: { Address },
	repositories: { Notes },
	environments: { Settings },
	useCases: { ReadNote, ListNotes, Purge, Ping },
	commands: { Notebook },
});
const { operations } = outputOf({ name: "Api", commands: app });
// biome-ignore lint/suspicious/noExplicitAny: the use cases of the document, read as JSON
type UseCases = Record<string, any>;
const context = { output: { name: "Api", statuses: {} } };

/** The document the route table serves with `options`. */
function served(options: HttpOptions) {
	const table = compileRoutes(operations, options, context, {
		source: "test",
	});
	const result = table.contracts?.handle();
	return { table, result, document: JSON.parse(result?.body ?? "null") };
}

describe("contractsDocumentOf (#311)", () => {
	test("writes the use cases with their routes, and what they name (#311)", () => {
		const document = contractsDocumentOf(operations, {
			basePath: "/api",
			contracts: {},
		});
		expect(document.version).toBe(1);
		expect(Object.keys(document).sort()).toEqual([
			"entities",
			"exceptions",
			"records",
			"useCases",
			"version",
		]);
		const useCases = document.useCases as UseCases;
		expect(Object.keys(useCases).sort()).toEqual([
			"ListNotes",
			"Ping",
			"ReadNote",
		]);
		expect(useCases.ReadNote).toEqual({
			description: "One note.",
			route: { method: "get", path: "/api/notes/{id}" },
			input: { fields: { id: "string" } },
			response: { fields: { note: "Note" } },
			errors: ["NoteMissing", "RepositoryEntityNotFound"],
		});
		expect(useCases.ListNotes.response).toEqual({
			type: "Note",
			list: { maxItems: 50 },
		});
		expect(useCases.ListNotes.input).toEqual({
			fields: { limit: "integer?" },
		});
		// The route the sink gives an operation that declares none.
		expect(useCases.Ping.route).toEqual({
			method: "post",
			path: "/api/notebook/ping",
		});
		expect(useCases.Ping.access).toEqual({ public: true });
		expect(document.entities).toEqual({
			Note: {
				fields: {
					title: { type: "text", with: { min: 2 } },
					status: { enum: ["draft", "published"], name: "Status" },
					secret: "password?",
					address: "Address",
				},
			},
		});
		expect(document.records).toEqual({
			Address: {
				fields: { street: "text", pin: "string" },
				sensitive: ["pin"],
			},
		});
		// Only a declared exception, by its layer; one of the package by name.
		expect(document.exceptions).toEqual({
			NoteMissing: { layer: "use-case" },
		});
	});

	test("holds no repository, provider, environment, step, import or message (#311)", () => {
		const text = JSON.stringify(
			contractsDocumentOf(operations, { contracts: { access: "all" } }),
		);
		for (const absent of [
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
		]) {
			expect(text).not.toContain(absent);
		}
	});

	test("lists a guarded operation only with access: all (#311)", () => {
		const open = contractsDocumentOf(operations, { contracts: {} });
		expect(Object.keys(open.useCases as object)).not.toContain("Purge");
		const all = contractsDocumentOf(operations, {
			contracts: { access: "all" },
		});
		const purge = (all.useCases as UseCases).Purge;
		expect(purge.access).toEqual({ scopes: ["admin"] });
		expect(purge.route).toEqual({ method: "delete", path: "/notes" });
	});

	test("include lists only the operations it names (#311)", () => {
		const document = contractsDocumentOf(operations, {
			contracts: { include: ["Notebook.read", "Ping"] },
		});
		expect(Object.keys(document.useCases as object).sort()).toEqual([
			"Ping",
			"ReadNote",
		]);
	});
});

describe("contracts on the route table (#311)", () => {
	test("is served at the default path, as JSON (#311)", () => {
		const { table, result, document } = served({ contracts: {} });
		expect(table.contracts?.path).toBe("/.afora/contracts");
		expect(result?.status).toBe(200);
		expect(result?.headers["content-type"]).toBe("application/json");
		expect(document).toEqual(
			JSON.parse(
				JSON.stringify(contractsDocumentOf(operations, { contracts: {} })),
			),
		);
	});

	test("is absent without the option, so the sink answers 404 (#311)", () => {
		const table = compileRoutes(operations, {}, context, { source: "test" });
		expect(table.contracts).toBeUndefined();
		expect(table.notFound().status).toBe(404);
	});

	test("takes a path, and refuses one that collides (#311)", () => {
		expect(
			served({ contracts: { path: "/contracts.json" } }).table.contracts?.path,
		).toBe("/contracts.json");
		expect(() => served({ contracts: { path: "/notes" } })).toThrow(
			InvalidOutputStage,
		);
		expect(() =>
			served({
				docs: { path: "/spec", info: { title: "a", version: "1" } },
				contracts: { path: "/spec" },
			}),
		).toThrow(InvalidOutputStage);
		expect(() => served({ contracts: { include: ["Nothing"] } })).toThrow(
			/names "Nothing"/,
		);
	});

	test("its options are checked (#311)", () => {
		const issue = (contracts: unknown) =>
			httpOptionsIssue({ contracts } as HttpOptions, "hono");
		expect(issue({})).toBeUndefined();
		expect(
			issue({ path: "/c", access: "all", include: ["Ping"] }),
		).toBeUndefined();
		expect(issue(true)).toContain("hono.contracts");
		expect(issue({ path: "c" })).toContain("hono.contracts.path");
		expect(issue({ access: "private" })).toContain("hono.contracts.access");
		expect(issue({ include: [1] })).toContain("hono.contracts.include");
		expect(issue({ other: 1 })).toContain('no option "other"');
	});
});
