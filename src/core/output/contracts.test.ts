import { describe, expect, test } from "bun:test";
import {
	compileRoutes,
	contractsDocumentOf,
	type HttpOptions,
	httpOptionsIssue,
} from "../../adapters";
import {
	applicationOf,
	BooleanProperty,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	enumOf,
	environmentOf,
	exceptionOf,
	Integer,
	InvalidOutputStage,
	idOf,
	inMemoryProvider,
	listOf,
	outputOf,
	RepositoryEntityNotFound,
	recordOf,
	repositoryOf,
	Text,
	useCaseOf,
} from "../../index";
import { RESERVED_NAMES } from "./contracts";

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
		expect(purge.access).toBeUndefined();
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

/** The document of one command of `useCases`, with the contracts on. */
function documentOf(
	// biome-ignore lint/suspicious/noExplicitAny: use cases of any shape
	useCases: Record<string, any>,
	contracts: NonNullable<HttpOptions["contracts"]> = {},
) {
	const { operations: listed } = outputOf({
		name: "Api",
		commands: [commandOf({ name: "Api", useCases })],
	});
	return contractsDocumentOf(listed, { contracts });
}

/** The route table of one command of `useCases`, with `options`. */
function tableOf(
	// biome-ignore lint/suspicious/noExplicitAny: use cases of any shape
	useCases: Record<string, any>,
	options: HttpOptions = { contracts: {} },
) {
	const { operations: listed } = outputOf({
		name: "Api",
		commands: [commandOf({ name: "Api", useCases })],
	});
	return compileRoutes(listed, options, context, { source: "test" });
}

const empty = blueprintOf(() => ({}));
const ok = blueprintOf((ctx) => ({ ok: ctx.boolean }));
/** A use case `name` answering `response`, with `settings`. */
// biome-ignore lint/suspicious/noExplicitAny: settings of any use case
const answering = (name: string, response: any, settings: object = {}) =>
	useCaseOf({
		name,
		blueprint: empty,
		response,
		steps: [{ return: {} }],
		...settings,
	} as never);

describe("what the contracts never hold (#311)", () => {
	test("a sensitive key is its type only, at any depth of what it holds (#311)", () => {
		const Inner = recordOf(
			blueprintOf((ctx) => ({
				code: ctx.string.with({ default: "leak-record-default" }),
			})),
			{ name: "Inner" },
		);
		const Level = enumOf(["leak-enum-a", "leak-enum-b"], { name: "Level" });
		const Vault = recordOf(
			blueprintOf((ctx) => ({
				label: ctx.text,
				profile: blueprintOf((inner) => ({
					hint: inner.string.with({
						default: "leak-nested-default",
						examples: ["leak-nested-example"],
					}),
				})),
				tags: listOf(ctx.text.with({ default: "leak-list-default" })),
				level: Level,
				inner: Inner,
				code: ctx.optional.string.with({
					default: "leak-scalar-default",
					examples: ["leak-scalar-example"],
					pattern: "^leakpattern$",
				}),
			})),
			{
				name: "Vault",
				sensitive: ["profile", "tags", "level", "inner", "code"],
			},
		);
		const document = documentOf({
			get: answering(
				"GetVault",
				blueprintOf(() => ({ vault: Vault })),
			),
		});
		const text = JSON.stringify(document);
		for (const leak of [
			"leak-record-default",
			"leak-enum",
			"leak-nested",
			"leak-list",
			"leak-scalar",
			"leakpattern",
		]) {
			expect(text).not.toContain(leak);
		}
		expect((document.records as UseCases).Vault).toEqual({
			fields: {
				label: "text",
				profile: "json",
				tags: "json[]",
				level: "string",
				inner: "json",
				code: "string?",
			},
			sensitive: ["profile", "tags", "level", "inner", "code"],
		});
		// The record a sensitive key holds is not described for it.
		expect(Object.keys(document.records as object)).toEqual(["Vault"]);
	});

	test("access is never listed, even with access: all (#311)", () => {
		const Owned = useCaseOf({
			name: "Owned",
			blueprint: blueprintOf((ctx) => ({ authorId: ctx.string })),
			response: ok,
			context: blueprintOf((ctx) => ({ leakContext: ctx.string })),
			access: {
				scopes: ["leak-scope"],
				owner: { input: "authorId", claim: "leak-claim" },
				context: { leakContext: "subject" },
			},
			steps: [{ return: { ok: true } }],
		});
		const document = documentOf(
			{ owned: Owned, ping: Ping },
			{ access: "all" },
		);
		const text = JSON.stringify(document);
		for (const absent of ['"access"', "scopes", "owner", "context", "leak"]) {
			expect(text).not.toContain(absent);
		}
		expect(Object.keys(document.useCases as object).sort()).toEqual([
			"Owned",
			"Ping",
		]);
	});
});

describe("the id of an entity made by idOf (#311)", () => {
	test("is described by the type of its property (#311)", () => {
		let next = 0;
		class Ticket extends entityOf(
			blueprintOf((ctx) => ({ t: ctx.string })),
			{ name: "Ticket", id: idOf(Integer, () => ++next) },
		) {}
		class Badge extends entityOf(
			blueprintOf((ctx) => ({ t: ctx.string })),
			{
				name: "Badge",
				id: idOf(Text),
			},
		) {}
		const document = documentOf({
			get: answering(
				"GetBoth",
				blueprintOf(() => ({ ticket: Ticket, badge: Badge })),
			),
		});
		expect(document.entities).toEqual({
			Ticket: { fields: { t: "string" }, id: "serial" },
			Badge: { fields: { t: "string" }, id: "key" },
		});
	});

	test("throws InvalidOutputStage, naming the entity, when no spec type holds it (#311)", () => {
		class Flag extends entityOf(
			blueprintOf((ctx) => ({ t: ctx.string })),
			{
				name: "Flag",
				id: idOf(BooleanProperty),
			},
		) {}
		const GetFlag = answering(
			"GetFlag",
			blueprintOf(() => ({ flag: Flag })),
		);
		expect(() => tableOf({ get: GetFlag })).toThrow(InvalidOutputStage);
		expect(() => tableOf({ get: GetFlag })).toThrow(/"Flag"/);
	});
});

describe("the names of the contracts (#311)", () => {
	/** The reason `compileRoutes` throws for `useCases`. */
	function reasonOf(
		// biome-ignore lint/suspicious/noExplicitAny: use cases of any shape
		useCases: Record<string, any>,
	): string {
		try {
			tableOf(useCases);
		} catch (error) {
			expect(error).toBeInstanceOf(InvalidOutputStage);
			return String(
				(error as { readonly details?: { readonly reason?: string } }).details
					?.reason ?? (error as Error).message,
			);
		}
		throw new Error("compileRoutes did not throw");
	}
	const returning = { steps: [{ return: { ok: true } }] };

	test("a record named as a use case, or an exception named as a record (#311)", () => {
		const Order = recordOf(
			blueprintOf((ctx) => ({ x: ctx.string })),
			{
				name: "GetOrder",
			},
		);
		expect(
			reasonOf({
				get: answering(
					"GetOrder",
					blueprintOf(() => ({ o: Order })),
				),
			}),
		).toContain('"GetOrder"');
		const Thing = recordOf(
			blueprintOf((ctx) => ({ x: ctx.string })),
			{
				name: "Thing",
			},
		);
		const ThingFailed = exceptionOf({
			layer: ExceptionLayers.UseCase,
			name: "Thing",
			message: "m",
		});
		expect(
			reasonOf({
				get: answering(
					"GetThing",
					blueprintOf(() => ({ o: Thing })),
					{
						errors: [ThingFailed],
					},
				),
			}),
		).toContain('"Thing"');
	});

	test("two exceptions, or two records, with one name (#311)", () => {
		const A = exceptionOf({
			layer: ExceptionLayers.UseCase,
			name: "Dup",
			message: "m",
		});
		const B = exceptionOf({
			layer: ExceptionLayers.Repository,
			name: "Dup",
			message: "m",
		});
		expect(
			reasonOf({
				a: answering("UA", ok, { errors: [A], ...returning }),
				b: answering("UB", ok, { errors: [B], ...returning }),
			}),
		).toContain('"Dup"');
		const N1 = recordOf(
			blueprintOf((ctx) => ({ x: ctx.string })),
			{
				name: "Same",
			},
		);
		const N2 = recordOf(
			blueprintOf((ctx) => ({ y: ctx.string })),
			{
				name: "Same",
			},
		);
		expect(
			reasonOf({
				get: answering(
					"GetS",
					blueprintOf(() => ({ a: N1, b: N2 })),
				),
			}),
		).toContain('"Same"');
	});

	test("names that are not PascalCase, keys that are not identifiers, reserved names (#311)", () => {
		const Kebab = exceptionOf({
			layer: ExceptionLayers.UseCase,
			name: "not-found",
			message: "m",
		});
		expect(
			reasonOf({
				get: answering("GetX", ok, { errors: [Kebab], ...returning }),
			}),
		).toContain('"not-found"');
		expect(reasonOf({ get: answering("getX", ok, returning) })).toContain(
			'"getX"',
		);
		const Weird = useCaseOf({
			name: "GetW",
			blueprint: blueprintOf((ctx) => ({ "a-b": ctx.string })),
			response: ok,
			...returning,
		});
		expect(reasonOf({ get: Weird })).toContain('"a-b"');
		// A name @afora/core exports, which the generated code imports.
		expect(reasonOf({ get: answering("Uuid", ok, returning) })).toContain(
			'"Uuid"',
		);
	});

	test("every clash is named at once (#311)", () => {
		const reason = reasonOf({
			a: answering("getA", ok, returning),
			b: answering("getB", ok, returning),
		});
		expect(reason).toContain('"getA"');
		expect(reason).toContain('"getB"');
	});
});

describe("the path of the contracts and of docs (#311)", () => {
	test("collides with a GET route whose pattern matches it (#311)", () => {
		const GetDoc = useCaseOf({
			name: "GetDoc",
			route: { method: "get", path: "/.afora/{name}" },
			blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
			response: ok,
			steps: [{ return: { ok: true } }],
		});
		expect(() => tableOf({ get: GetDoc })).toThrow(/collides/);
		expect(() =>
			tableOf(
				{ get: GetDoc },
				{
					docs: { path: "/.afora/openapi", info: { title: "a", version: "1" } },
				},
			),
		).toThrow(/collides/);
		// A pattern of another depth does not.
		expect(
			tableOf({ get: GetDoc }, { contracts: { path: "/contracts.json" } })
				.contracts?.path,
		).toBe("/contracts.json");
		expect(
			tableOf({ get: GetDoc }, { contracts: { path: "/a/b/c" } }).contracts
				?.path,
		).toBe("/a/b/c");
	});
});

describe("include (#311)", () => {
	test("contractsDocumentOf refuses a name that matches no operation (#311)", () => {
		expect(() =>
			contractsDocumentOf(operations, { contracts: { include: ["Nothing"] } }),
		).toThrow(InvalidOutputStage);
	});

	test("a name that access leaves out throws, saying why (#311)", () => {
		expect(() =>
			contractsDocumentOf(operations, { contracts: { include: ["Purge"] } }),
		).toThrow(/access/);
		expect(() =>
			served({ contracts: { include: ["Notebook.purge"] } }),
		).toThrow(/access: "all"/);
		expect(
			Object.keys(
				contractsDocumentOf(operations, {
					contracts: { include: ["Purge"], access: "all" },
				}).useCases as object,
			),
		).toEqual(["Purge"]);
	});
});

test("RESERVED_NAMES are the PascalCase names @afora/core exports, with the types the code imports (#311)", async () => {
	const core = await import("../../index");
	const names = [
		...Object.keys(core).filter((name) => /^[A-Z][A-Za-z0-9]*$/.test(name)),
		"EventDefinition",
		"ServiceOf",
		"App",
		"Providers",
	];
	expect([...RESERVED_NAMES].sort()).toEqual([...new Set(names)].sort());
});
