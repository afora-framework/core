import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #665: `export`, `import` and what runs and reads their jobs in afora.json.

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const owner = { context: "userId" };
const columns = ["title", "count"];

const spec: Spec = {
	version: 1,
	name: "notes",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Note: {
			fields: { title: "text", count: "integer", token: "text" },
			unique: ["title"],
			sensitive: ["token"],
			plugins: ["ownable"],
		},
	},
	repositories: {
		Notes: {
			entity: "Note",
			actions: ["findById", "findByTitle", "create", "findCursor"],
		},
	},
	services: { files: { import: "./files.ts#files" } },
	delivery: {},
	jobs: {
		exportNotes: {
			run: "RunExport",
		},
		importNotes: {
			run: "RunImport",
			context: { userId: "$input.userId" },
		},
	},
	useCases: {
		ExportNotes: {
			generic: "export",
			repository: "Notes",
			options: {
				owner,
				columns,
				orderBy: [{ key: "title" }],
				inlineRows: 2,
				job: "exportNotes",
				storage: "files",
			},
		},
		RunExport: {
			generic: "exportRun",
			repository: "Notes",
			options: { storage: "files", orderBy: [{ key: "title" }] },
		},
		ImportNotes: {
			generic: "import",
			repository: "Notes",
			options: {
				owner,
				columns,
				omit: ["token"],
				values: { token: "none-none-none" },
				inlineRows: 2,
				job: "importNotes",
				storage: "files",
			},
		},
		RunImport: {
			generic: "importRun",
			repository: "Notes",
			options: {
				owner,
				columns,
				omit: ["token"],
				values: { token: "none-none-none" },
				storage: "files",
			},
		},
		NoteTransfer: {
			generic: "transferStatus",
			repository: "Notes",
			options: { owner, storage: "files" },
		},
	},
	commands: {
		NoteFiles: {
			useCases: {
				export: "ExportNotes",
				import: "ImportNotes",
				status: "NoteTransfer",
			},
		},
	},
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Draft = any;
const draft = (change: (spec: Draft) => void): Draft => {
	const copy = JSON.parse(JSON.stringify(spec));
	change(copy);
	return copy;
};
const issuesOf = (value: unknown) =>
	validateSpec(value).map((i) => `${i.code}@${i.path.join(".")}`);

const useCase = (c: Draft, name: string): Draft => c.useCases[name].options;

describe("files in afora.json, held as the core holds them (#665)", () => {
	const both = (change: (options: Draft) => void) => (c: Draft) => {
		change(useCase(c, "ImportNotes"));
		change(useCase(c, "RunImport"));
	};

	test.each<[string, string, (c: Draft) => void]>([
		...["nope", "id", "createdAt", "ownerId", "token"].map(
			(column): [string, string, (c: Draft) => void] => [
				`an import column "${column}"`,
				"ImportNotes.options.columns",
				(c) => {
					useCase(c, "ImportNotes").columns = ["title", column];
				},
			],
		),
		[
			"an export column that is no key",
			"ExportNotes.options.columns",
			(c) => {
				useCase(c, "ExportNotes").columns = ["nope"];
			},
		],
		[
			"an import with a job and no findById",
			"ImportNotes.options.job",
			(c) => {
				c.repositories.Notes.actions = ["findByTitle", "create", "findCursor"];
			},
		],
		[
			"a column of any JSON in CSV",
			"ImportNotes.options.columns",
			(c) => {
				c.entities.Note.fields.data = "json?";
				both((options) => {
					options.columns = ["title", "count", "data"];
				})(c);
			},
		],
		[
			"an export column of any JSON in CSV",
			"ExportNotes.options.columns",
			(c) => {
				c.entities.Note.fields.data = "json?";
				useCase(c, "ExportNotes").columns = ["data"];
			},
		],
		[
			"a run with another mode",
			"ImportNotes.options.job",
			(c) => {
				useCase(c, "RunImport").mode = "valid";
			},
		],
		[
			"a run with other columns",
			"ImportNotes.options.job",
			(c) => {
				useCase(c, "RunImport").columns = ["title"];
			},
		],
		[
			"a run with another maxRows",
			"ImportNotes.options.job",
			(c) => {
				useCase(c, "RunImport").maxRows = 20_000;
			},
		],
		[
			"a run with another delimiter",
			"ExportNotes.options.job",
			(c) => {
				useCase(c, "RunExport").delimiter = ";";
			},
		],
		[
			"a run with another order",
			"ExportNotes.options.job",
			(c) => {
				useCase(c, "RunExport").orderBy = [{ key: "count" }];
			},
		],
	])("refuses %s (#665)", (_, at, change) => {
		expect(issuesOf(draft(change))).toContain(
			`invalid_generic_option@useCases.${at}`,
		);
	});

	test("refuses a requester that names no context key (#665)", () => {
		const found = draft((c) => {
			useCase(c, "ImportNotes").requester = { context: "user id" };
		});
		expect(issuesOf(found)).toContain(
			"invalid_generic_option@useCases.ImportNotes.options.requester",
		);
	});

	test("refuses a key named importedId, as the core does (#665)", () => {
		const found = draft((c) => {
			c.entities.Note.fields.importedId = "text?";
		});
		expect(issuesOf(found)).toContain(
			"invalid_generic_option@useCases.ImportNotes.options",
		);
	});

	test("takes a run that says a default the other leaves out (#665)", () => {
		expect(
			issuesOf(
				draft((c) => {
					useCase(c, "RunImport").mode = "all";
					useCase(c, "RunImport").maxRows = 10_000;
					useCase(c, "RunExport").format = "csv";
				}),
			),
		).toEqual([]);
	});
});

describe("files in afora.json (#665)", () => {
	test("is valid, and fits the schema (#665)", () => {
		expect(issuesOf(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test.each<[string, string, (c: Draft) => void]>([
		[
			"a sensitive column of an export",
			"ExportNotes.options.columns",
			(c) => {
				c.useCases.ExportNotes.options.columns = ["title", "token"];
			},
		],
		[
			"no columns",
			"ExportNotes.options.columns",
			(c) => {
				delete c.useCases.ExportNotes.options.columns;
			},
		],
		[
			"a storage that is not a service",
			"ExportNotes.options.storage",
			(c) => {
				c.useCases.ExportNotes.options.storage = "nope";
			},
		],
		[
			"a job that runs something else",
			"ImportNotes.options.job",
			(c) => {
				c.useCases.ImportNotes.options.job = "exportNotes";
			},
		],
		[
			"a status nobody owns",
			"NoteTransfer.options",
			(c) => {
				delete c.useCases.NoteTransfer.options.owner;
			},
		],
		[
			"an unknown format",
			"ExportNotes.options.format",
			(c) => {
				c.useCases.ExportNotes.options.format = "xlsx";
			},
		],
		[
			"a run with a route",
			"RunExport.options",
			(c) => {
				c.useCases.RunExport.route = { method: "post", path: "/run" };
				c.useCases.RunExport.access = { public: true };
			},
		],
	])("refuses %s (#665)", (_, at, change) => {
		expect(issuesOf(draft(change))).toContain(
			`invalid_generic_option@useCases.${at}`,
		);
	});

	test("generates, runs, and extracts back unchanged (#665)", async () => {
		const files = generate(spec);
		const store = `const held = new Map<string, Blob>();
export const files = () => ({
	put: async (key: string, body: Blob) => {
		held.set(key, body);
	},
	get: async (key: string) => held.get(key),
	delete: async (key: string) => {
		held.delete(key);
	},
	url: async (key: string): Promise<string | undefined> =>
		\`https://files.example/\${key}\`,
});
`;
		const dir = await makeProject(files, {
			"src/domain/files.ts": store,
			"files.ts": `export * from "./src/domain/files";\n`,
		});
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { NoteFiles } = App.commands;
		const context = { userId: "0198c0de-0000-7000-8000-000000000001" };
		const stored = await NoteFiles.run(
			"import",
			{ content: "title,count\r\n=a,1\r\nb,2\r\nc,3\r\n" },
			{ context },
		);
		await App.deliveries.drain();
		const imported = await NoteFiles.run(
			"status",
			{ id: stored.id },
			{ context },
		);
		expect(imported.status).toBe("done");
		const asked = await NoteFiles.run("export", {}, { context });
		await App.deliveries.drain();
		const exported = await NoteFiles.run(
			"status",
			{ id: asked.id },
			{ context },
		);
		expect(exported.status).toBe("done");
		expect(exported.url).toStartWith("https://files.example/transfers/");

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(
			normalizeSpec(
				extractSpec(App, { imports: { "services.files": "./files.ts#files" } }),
			),
		).toEqual(normalizeSpec(spec));
	}, 120_000);
});

describe("an import is held by the rules of a create (#665)", () => {
	test("refuses to go around the use cases of a team (#665)", () => {
		const team = draft((c) => {
			c.entities.Note.plugins = ["ownable", "teamMember"];
		});
		expect(issuesOf(team)).toContain(
			"invalid_generic_option@useCases.ImportNotes.options",
		);
	});

	test("takes no owner key in values (#665)", () => {
		const both = draft((c) => {
			c.useCases.ImportNotes.options.values.ownerId = "x";
		});
		expect(issuesOf(both)).toContain(
			"invalid_generic_option@useCases.ImportNotes.options.values",
		);
	});
});

describe("a key a formula leaves out of create (#665)", () => {
	const publishable = (formulas: unknown) =>
		draft((c) => {
			c.entities.Note.formulas = formulas;
			for (const name of ["ImportNotes", "RunImport"]) {
				useCase(c, name).columns = ["title", "count", "publishedAt"];
			}
		});

	test("is no column of an import (#665)", () => {
		expect(issuesOf(publishable(["publishable"]))).toEqual(
			expect.arrayContaining([
				"invalid_generic_option@useCases.ImportNotes.options.columns",
				"invalid_generic_option@useCases.RunImport.options.columns",
			]),
		);
	});

	test("is one where create is not taken from the formula (#665)", () => {
		expect(
			issuesOf(publishable([{ use: "publishable", without: ["create"] }])),
		).not.toContain(
			"invalid_generic_option@useCases.ImportNotes.options.columns",
		);
	});
});

describe("an entity of the formula ownable (#665)", () => {
	const owned = (columns: string[], owner?: object) =>
		draft((c) => {
			c.entities.Note.plugins = [];
			c.entities.Note.formulas = ["ownable"];
			for (const name of ["ImportNotes", "RunImport"]) {
				const options = useCase(c, name);
				options.columns = columns;
				options.owner = owner;
			}
		});

	test("is imported with the owner the formula gives (#665)", () => {
		expect(issuesOf(owned(["title"]))).not.toContain(
			"invalid_generic_option@useCases.ImportNotes.options.columns",
		);
		expect(issuesOf(owned(["title", "ownerId"]))).toContain(
			"invalid_generic_option@useCases.ImportNotes.options.columns",
		);
	});

	test("takes no other owner than that of the formula (#665)", () => {
		expect(issuesOf(owned(["title"], { context: "actorId" }))).toContain(
			"invalid_generic_option@useCases.ImportNotes.options",
		);
	});
});
