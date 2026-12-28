import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	logProviderOf,
	memoryTracer,
	optionalOf,
	outputOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { manualClock } from "@afora/core/testing";
import { hono } from "@afora/hono";
import { ContentFormulas, previewSigner } from "../src/index";
import { refusalOf } from "./content.fixtures";

const { revisioned, previewable } = ContentFormulas.context;

const SECRET = "a secret of at least 32 characters, one";
const OTHER = "a secret of at least 32 characters, two";

class Note extends entityOf(
	blueprintOf((ctx) => ({ tenantId: ctx.text, title: ctx.text })),
	{ name: "Note", change: ["title"] },
) {}
class NoteRevision extends entityOf(
	blueprintOf((ctx) => ({ tenantId: ctx.text, entry: optionalOf(Note) })),
	{ name: "NoteRevision", formulas: [revisioned, previewable] },
) {}

/** Notes of many tenants, with a clock of the test. */
function notesOf(secret: string | { env: string } = SECRET) {
	const lines: unknown[] = [];
	const tracer = memoryTracer();
	const clock = manualClock();
	const scope = { key: "tenantId", context: "tenantId" } as const;
	const provider = inMemoryProvider();
	const Notes = repositoryOf({
		entity: Note,
		scope,
		provider,
		actions: ["findById", "create", "update"],
	});
	const Revisions = repositoryOf({
		entity: NoteRevision,
		scope,
		provider,
		relations: [Notes],
		actions: [
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	const Content = commandOf({
		name: "Content",
		transaction: true,
		context: blueprintOf((ctx) => ({
			tenantId: ctx.text,
			userId: ctx.optional.string,
		})),
		useCases: (ctx) => ({
			...resourceOf(Notes, {
				path: "/notes",
				actions: ["create"],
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
		name: "notes",
		commands: { Content },
		repositories: { Notes, Revisions },
		entities: { Note, NoteRevision },
		services: { previewSigner: previewSigner({ secret }) },
		runtime: { clock },
		trace: tracer,
		log: {
			level: "debug",
			providers: [logProviderOf({ write: (line) => void lines.push(line) })],
		},
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Content],
				pipe: [hono({ context: { headers: { tenantId: "x-tenant" } } })],
			}),
		},
	} as never);
	const run = async (
		operation: string,
		input: object = {},
		tenantId = "t1",
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		(
			App as never as {
				commands: { Content: { run(...args: unknown[]): Promise<unknown> } };
			}
		).commands.Content.run(operation, input, { context: { tenantId } });
	const note = async (title = "Draft", tenantId = "t1"): Promise<string> =>
		(await run("create", { title }, tenantId)).item.id;
	const link = async (entryId: string, extra: object = {}) =>
		run("previewLink", { entryId, ...extra });
	/** A request of the HTTP output, of the tenant `t1`. */
	const request = async (path: string, init: RequestInit = {}) => {
		const served = App as never as {
			start(options: { replace: boolean }): Promise<void>;
			outputs: { Api: { build(): { request: typeof fetch } } };
		};
		await served.start({ replace: true });
		return served.outputs.Api.build().request(path, {
			...init,
			headers: { "x-tenant": "t1", "content-type": "application/json" },
		});
	};
	return { App, clock, run, note, link, request, lines, tracer };
}

type Notes = ReturnType<typeof notesOf>;

/** The status a preview is refused with, and what it says. */
async function refused(
	notes: Notes,
	entryId: string,
	token: string,
	tenantId = "t1",
) {
	const error = await refusalOf(
		notes.run("preview", { entryId, token }, tenantId),
	);
	return error === undefined
		? "shown"
		: `${statusOf(error)} ${error.name}: ${error.message}`;
}

const FORBIDDEN = "403 Forbidden: The caller may not do this.";

describe("previewable", () => {
	test("a link shows the draft, as it is now (#657)", async () => {
		const notes = notesOf();
		const id = await notes.note();
		const { token, expiresAt } = await notes.link(id);
		expect(
			Date.parse(expiresAt) - new Date(notes.clock.now()).getTime(),
		).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
		await notes.run("revise", { entryId: id, title: "Changed" });
		expect(await notes.run("preview", { entryId: id, token })).toEqual({
			entryId: id,
			values: { title: "Changed" },
		});
	});

	test("a link expired by one second is a 403, and one a second before it is not (#657)", async () => {
		const notes = notesOf();
		const id = await notes.note();
		const { token } = await notes.link(id, { expiresIn: 60 });
		notes.clock.advance(59_000);
		expect(await refused(notes, id, token)).toBe("shown");
		notes.clock.advance(1_000);
		expect(await refused(notes, id, token)).toBe(FORBIDDEN);
		notes.clock.advance(1_000);
		expect(await refused(notes, id, token)).toBe(FORBIDDEN);
	});

	test("a link lasts from a minute to 30 days (#657)", async () => {
		const notes = notesOf();
		const id = await notes.note();
		for (const expiresIn of [59, 30 * 86_400 + 1, 0, -60]) {
			expect(statusOf(await refusalOf(notes.link(id, { expiresIn })))).toBe(
				400,
			);
		}
		await notes.link(id, { expiresIn: 30 * 86_400 });
	});

	test("one byte changed anywhere in the token is the same 403 (#657)", async () => {
		const notes = notesOf();
		const id = await notes.note();
		const { token } = await notes.link(id);
		for (let at = 0; at < token.length; at++) {
			const other = token[at] === "A" ? "B" : "A";
			const changed = token.slice(0, at) + other + token.slice(at + 1);
			expect(await refused(notes, id, changed)).toBe(FORBIDDEN);
		}
		for (const bad of [
			"",
			"v1",
			`${token}.`,
			`${token}A`,
			token.slice(0, -1),
		]) {
			expect(await refused(notes, id, bad)).toBe(FORBIDDEN);
		}
		// The last character has one spelling: its spare bits are not ignored.
		const last = token.at(-1) as string;
		const alphabet =
			"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
		const twin = alphabet[alphabet.indexOf(last) + 1] as string;
		expect(await refused(notes, id, token.slice(0, -1) + twin)).toBe(FORBIDDEN);
	});

	test("a link of another entry or of another tenant is the same 403 (#657)", async () => {
		const notes = notesOf();
		const id = await notes.note();
		const other = await notes.note("Other");
		const { token } = await notes.link(id);
		expect(await refused(notes, other, token)).toBe(FORBIDDEN);
		expect(await refused(notes, Bun.randomUUIDv7(), token)).toBe(FORBIDDEN);
		expect(await refused(notes, id, token, "t2")).toBe(FORBIDDEN);
		// And no link is made for the entry of another tenant.
		expect(
			statusOf(
				await refusalOf(notes.run("previewLink", { entryId: id }, "t2")),
			),
		).toBe(404);
	});

	test("a link of one secret is a 403 with another (#657)", async () => {
		const first = notesOf(SECRET);
		const second = notesOf(OTHER);
		const id = await first.note();
		const { token } = await first.link(id);
		expect(await refused(second, id, token)).toBe(FORBIDDEN);
	});

	test("a secret of less than 32 characters is refused, and never shown (#657)", async () => {
		const short = "x".repeat(31);
		let thrown: unknown;
		try {
			previewSigner({ secret: short });
		} catch (error) {
			thrown = error;
		}
		expect((thrown as Error).name).toBe("InvalidPreviewSecret");
		expect(Bun.inspect(thrown)).not.toContain(short);
		process.env.AFORA_TEST_SHORT = short;
		const notes = notesOf({ env: "AFORA_TEST_SHORT" });
		const id = await notes.note();
		const error = await refusalOf(notes.link(id));
		expect(statusOf(error)).toBe(500);
		expect(Bun.inspect(error, { depth: 10 })).not.toContain(short);
		delete process.env.AFORA_TEST_SHORT;
	});

	test("the secret is read from the variable named (#657)", async () => {
		process.env.AFORA_TEST_PREVIEW = SECRET;
		const notes = notesOf({ env: "AFORA_TEST_PREVIEW" });
		const id = await notes.note();
		const { token } = await notes.link(id);
		expect(await refused(notesOf(SECRET), id, token)).not.toBe("shown");
		expect(await refused(notes, id, token)).toBe("shown");
		expect(JSON.stringify(notes.App.describe())).not.toContain(SECRET);
		delete process.env.AFORA_TEST_PREVIEW;
	});

	test("over HTTP every answer of a link is no-store, the 403 too (#657)", async () => {
		const notes = notesOf();
		const id = await notes.note();
		const made = await notes.request(`/revisions/${id}/preview-link`, {
			method: "post",
			body: "{}",
		});
		expect(made.headers.get("cache-control")).toBe("no-store");
		// The route of the sink needs the scope: here the call is in process.
		const { token } = await notes.link(id);
		const shown = await notes.request(
			`/revisions/${id}/preview?token=${token}`,
		);
		expect(shown.status).toBe(200);
		expect(shown.headers.get("cache-control")).toBe("no-store");
		expect(await shown.json()).toEqual({
			entryId: id,
			values: { title: "Draft" },
		});
		const wrong = await notes.request(`/revisions/${id}/preview?token=v1.1.x`);
		expect(wrong.status).toBe(403);
		expect(wrong.headers.get("cache-control")).toBe("no-store");
	});

	test("neither the secret nor the token is in logs, traces, errors or describe (#657)", async () => {
		const notes = notesOf();
		const id = await notes.note();
		const { token } = await notes.link(id);
		const [, , signature] = token.split(".") as [string, string, string];
		const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "E" : "A"}`;
		await notes.request(`/revisions/${id}/preview?token=${token}`);
		const answered = await notes.request(
			`/revisions/${id}/preview?token=${tampered}`,
		);
		const problem = await answered.text();
		const inProcess = await refusalOf(
			notes.run("preview", { entryId: id, token: tampered }),
		);
		notes.clock.advance(2 * 86_400_000);
		const late = await refusalOf(notes.run("preview", { entryId: id, token }));
		const seen = [
			Bun.inspect(notes.lines, { depth: 20 }),
			Bun.inspect(notes.tracer.spans, { depth: 20 }),
			Bun.inspect([inProcess, late], { depth: 20 }),
			problem,
			JSON.stringify(notes.App.describe()),
		].join("\n");
		expect(notes.lines.length).toBeGreaterThan(0);
		expect(notes.tracer.spans.length).toBeGreaterThan(0);
		for (const held of [SECRET, signature, signature.slice(0, -1)]) {
			expect(seen).not.toContain(held);
		}
	});

	test("a link works with no tenant scope (#657)", async () => {
		class Page extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Page", change: ["title"] },
		) {}
		class PageRevision extends entityOf(
			blueprintOf(() => ({ entry: optionalOf(Page) })),
			{ name: "PageRevision", formulas: [revisioned, previewable] },
		) {}
		const provider = inMemoryProvider();
		const Pages = repositoryOf({
			entity: Page,
			provider,
			actions: ["findById", "create", "update"],
		});
		const Revisions = repositoryOf({
			entity: PageRevision,
			provider,
			relations: [Pages],
			actions: [
				"findByNumberKey",
				"findByLiveOf",
				"findMany",
				"findPage",
				"create",
				"update",
			],
		});
		const Site = commandOf({
			name: "Site",
			transaction: true,
			context: blueprintOf((ctx) => ({ userId: ctx.optional.string })),
			useCases: (ctx) => ({
				...resourceOf(Pages, {
					path: "/pages",
					actions: ["create"],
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
			name: "site",
			commands: { Site },
			repositories: { Pages, Revisions },
			entities: { Page, PageRevision },
			services: { previewSigner: previewSigner({ secret: SECRET }) },
		} as never);
		const run = (operation: string, input: object): Promise<never> =>
			(
				App as never as {
					commands: { Site: { run(...args: unknown[]): Promise<never> } };
				}
			).commands.Site.run(operation, input, { context: {} });
		const { item } = (await run("create", { title: "One" })) as {
			item: { id: string };
		};
		const { token } = (await run("previewLink", { entryId: item.id })) as {
			token: string;
		};
		expect(await run("preview", { entryId: item.id, token })).toMatchObject({
			values: { title: "One" },
		});
	});
});

test("a link of one entity opens nothing of another with the same id (#657)", async () => {
	const provider = inMemoryProvider();
	const signer = { previewSigner: previewSigner({ secret: SECRET }) };
	const site = (name: string) => {
		class Page extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name, change: ["title"] },
		) {}
		class PageRevision extends entityOf(
			blueprintOf(() => ({ entry: optionalOf(Page) })),
			{ name: `${name}Revision`, formulas: [revisioned, previewable] },
		) {}
		const Pages = repositoryOf({
			entity: Page,
			provider,
			actions: ["findById", "create", "update"],
		});
		const Revisions = repositoryOf({
			entity: PageRevision,
			provider,
			relations: [Pages],
			actions: [
				"findByNumberKey",
				"findByLiveOf",
				"findMany",
				"findPage",
				"create",
				"update",
			],
		});
		const Site = commandOf({
			name: "Site",
			transaction: true,
			useCases: (ctx) =>
				resourceOf(Revisions, {
					path: "/r",
					actions: [],
					access: {
						published: { public: true },
						publishedList: { public: true },
					},
				} as never)(ctx),
		});
		const App = applicationOf({
			name: "site",
			commands: { Site },
			repositories: { Pages, Revisions },
			entities: { [name]: Page, [`${name}Revision`]: PageRevision },
			services: signer,
		} as never) as never as {
			commands: { Site: { run(...args: unknown[]): Promise<never> } };
		};
		return {
			Pages: Pages as never as {
				create(input: object): Promise<unknown>;
			},
			run: (operation: string, input: object): Promise<never> =>
				App.commands.Site.run(operation, input, { context: {} }),
		};
	};
	const notes = site("Note");
	const memos = site("Memo");
	const id = Bun.randomUUIDv7();
	await notes.Pages.create({ id, title: "note" });
	await memos.Pages.create({ id, title: "memo" });
	const { token } = (await notes.run("previewLink", { entryId: id })) as {
		token: string;
	};
	expect(
		statusOf(
			(await refusalOf(memos.run("preview", { entryId: id, token }))) as Error,
		),
	).toBe(403);
});
