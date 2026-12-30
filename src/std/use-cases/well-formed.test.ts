import { describe, expect, test } from "bun:test";
import { compileRoutes, type HttpRequest } from "../../adapters";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	StdUseCases,
	useCaseOf,
} from "../../index";

// #893: a text with half a surrogate pair is the caller's error, not the server's.

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, slug: ctx.string })),
	{ name: "Note", change: ["title"], unique: ["slug"] },
) {}

/** Half of a surrogate pair. */
const half = "a\ud800";

const caller = { userId: "0198a000-0000-7000-8000-000000000001" };

function tableOf() {
	const Notes = repositoryOf({
		entity: Note,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "findBySlug", "findPage", "update"],
	});
	const ctx = StdUseCases.context;
	const Command = commandOf({
		name: "Notes",
		useCases: {
			create: ctx.create(Notes),
			update: ctx.update(Notes),
			list: ctx.list(Notes, { filter: ["title"] }),
			get: ctx.get(Notes),
			// No standard use case reads by another key.
			bySlug: class extends useCaseOf({
				name: "BySlug",
				blueprint: blueprintOf((ctx) => ({ slug: ctx.string })),
				response: blueprintOf(() => ({})),
				route: { method: "get", path: "/notes/by-slug/{slug}" },
				dependencies: { Notes },
			}) {
				override async execute() {
					await this.dependencies.Notes.findBySlug(this.input.slug);
					return {};
				}
			},
		},
	} as never);
	const Api = outputOf({ name: "Api", commands: [Command] });
	const table = compileRoutes(
		Api.operations,
		{},
		{ output: { name: "Api", statuses: Api.statuses } },
		{ source: "test" },
	);
	return { table, Notes };
}

const request = (given: {
	params?: Record<string, string>;
	query?: Record<string, string>;
	body?: unknown;
}): HttpRequest => ({
	param: (name) => given.params?.[name],
	query: () => given.query ?? {},
	header: (name) => (name === "content-type" ? "application/json" : undefined),
	// JSON writes the half as an escape, as a client sends it.
	text: () => JSON.stringify(given.body ?? {}),
	variable: () => undefined,
});

describe("half a surrogate pair in a request (#893)", () => {
	test("answers 400 in create, update, a list filter, findById and findBy<Key>", async () => {
		const { table, Notes } = tableOf();
		const note = await Notes.create({ title: "ok", slug: "ok" });
		const send = (id: string, given: Parameters<typeof request>[0]) => {
			const route = table.routes.find(({ operation }) => operation.id === id);
			if (!route) throw new Error(id);
			return route.handle({
				...request(given),
				variable: (name) => (caller as Record<string, string>)[name],
			});
		};
		for (const [id, body] of [
			["Notes.create", { title: half, slug: "new" }],
			["Notes.update", { id: note.id, title: half }],
			["Notes.list", { title: half }],
			["Notes.get", { id: half }],
			["Notes.bySlug", { slug: half }],
		] as const) {
			const answer = await send(id, { body });
			expect([id, answer.status]).toEqual([id, 400]);
		}
		expect(await Notes.findById(note.id)).toMatchObject({ title: "ok" });
	});
});
