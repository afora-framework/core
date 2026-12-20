import { describe, expect, test } from "bun:test";
import { compileRoutes } from "../../adapters";
import { clientOf, fetchTransport } from "../../client";
import { IdempotencyKey, idempotencyKeysOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	contractOf,
	entityOf,
	Integer,
	openapi,
	optionalOf,
	outputOf,
	RepositoryConcurrencyConflict,
	repositoryOf,
	StdUseCases,
	UseCaseEntityNotFound,
} from "../../index";

const shape = blueprintOf((ctx) => ({
	title: ctx.string,
	secret: ctx.string,
	ownerId: ctx.string,
	projectId: ctx.string,
}));
const options = {
	sensitive: ["secret"],
	change: ["title"],
} as const;
class Page extends entityOf(shape, {
	name: "Page",
	...options,
	versioned: true,
}) {}
class Draft extends entityOf(shape, { name: "Draft", ...options }) {}

const actions = [
	"create",
	"findById",
	"update",
	"delete",
	"restore",
	"exists",
] as const;
const pagesOf = () => repositoryOf({ entity: Page, actions, deletion: "soft" });
const std = StdUseCases.context;

const values = {
	title: "Home",
	secret: "s3cret",
	ownerId: "ana",
	projectId: "p1",
};
const caught = (call: Promise<unknown>) =>
	call.then(
		() => undefined,
		(error: unknown) => error,
	);

/** An application that serves the standard use cases of `Page` over HTTP. */
function siteOf({ deleteStatus = 200 as 200 | 204, statuses = {} } = {}) {
	const Pages = pagesOf();
	const IdempotencyKeys = idempotencyKeysOf();
	const owner = { context: "userId" } as const;
	const Update = std.update(Pages, {
		owner,
		idempotent: true,
		route: { method: "patch", path: "/pages/{id}" },
	});
	const Delete = std.delete(Pages, {
		owner,
		route: { method: "delete", path: "/pages/{id}", status: deleteStatus },
	});
	const Restore = std.restore(Pages, {
		owner,
		route: { method: "post", path: "/pages/{id}/restore" },
	});
	const Get = std.get(Pages, {
		owner,
		route: { method: "get", path: "/pages/{id}" },
	});
	const useCases = {
		UpdatePage: Update,
		DeletePage: Delete,
		RestorePage: Restore,
		GetPage: Get,
	};
	const Site = commandOf({
		name: "Site",
		context: blueprintOf((ctx) => ({ userId: ctx.string })),
		useCases: {
			update: Update,
			delete: Delete,
			restore: Restore,
			get: Get,
		},
	});
	const app = applicationOf({
		name: "site",
		entities: { Page, IdempotencyKey },
		repositories: { Pages, IdempotencyKeys },
		useCases,
		commands: { Site },
		outputs: { Api: outputOf({ name: "Api", commands: [Site], statuses }) },
		idempotency: { repository: IdempotencyKeys },
	});
	const operations = app.outputs.Api.operations;
	const { routes } = compileRoutes(
		operations,
		{ context: { headers: { userId: "x-user" } } },
		{ output: { name: "Api", statuses } },
		{ source: "test" },
	);
	const call = async (
		operation: string,
		id: string,
		{
			body,
			query = {},
			...headers
		}: Record<string, unknown> & { query?: Record<string, string> } = {},
	) => {
		const route = routes.find(
			(one) => one.operation.id === `Site.${operation}`,
		);
		const sent: Record<string, string> = {
			"x-user": "ana",
			"content-type": "application/json",
			...(headers as Record<string, string>),
		};
		const result = await (route as (typeof routes)[number]).handle({
			param: () => id,
			query: () => query,
			header: (name: string) => sent[name.toLowerCase()],
			text: async () => (body === undefined ? "" : JSON.stringify(body)),
		} as never);
		return {
			status: result.status,
			etag: result.headers.etag,
			body: result.body === null ? null : JSON.parse(result.body as string),
		};
	};
	const bound = app.commands.Site;
	const add = async () => {
		const page = new Page(values);
		const repository = (
			app as unknown as { repositories: { Pages: typeof Pages } }
		).repositories.Pages;
		await repository.create(page);
		return String(page.id);
	};
	return { app, call, add, bound, operations };
}

describe("the version a change expects", () => {
	test("is an optional input of update, delete and restore, only of a versioned entity (#371)", () => {
		const Pages = pagesOf();
		for (const UseCase of [
			std.update(Pages),
			std.delete(Pages),
			std.restore(Pages),
		]) {
			expect(Object.keys(UseCase.blueprint.properties)).toContain("version");
			const id = new Page(values).id;
			// Left out, it stays out: the default of the entity key is not it.
			expect(UseCase.blueprint.safeParse({ id })).toEqual({
				value: { id },
			} as never);
		}
		expect(Object.keys(std.get(Pages).blueprint.properties)).toEqual(["id"]);
		const Drafts = repositoryOf({
			entity: Draft,
			actions,
			deletion: "soft",
		});
		expect(Object.keys(std.update(Drafts).blueprint.properties)).toEqual([
			"id",
			"title",
		]);
		expect(Object.keys(std.delete(Drafts).blueprint.properties)).toEqual([
			"id",
		]);
		expect(Object.keys(std.restore(Drafts).blueprint.properties)).toEqual([
			"id",
		]);
	});

	test("the stored one changes the entity, another one changes nothing (#371)", async () => {
		const Pages = pagesOf();
		const page = await Pages.create(new Page(values));
		const { id } = page;
		const Update = std.update(Pages);
		const Delete = std.delete(Pages);
		const Restore = std.restore(Pages);
		const stale = async (call: Promise<unknown>) =>
			expect(await caught(call)).toBeInstanceOf(RepositoryConcurrencyConflict);

		expect(
			(await Update.run({ id, title: "B", version: 1 })).item.version,
		).toBe(2);
		await stale(Update.run({ id, title: "C", version: 1 }));
		expect((await Update.run({ id, title: "D" })).item.version).toBe(3);
		await stale(Delete.run({ id, version: 2 }));
		expect((await Pages.findById(id))?.title).toBe("D");
		const deleted = await Delete.run({ id, version: 3 });
		await stale(Restore.run({ id, version: 3 }));
		expect(await Pages.findById(id)).toBeUndefined();
		const { item } = await Restore.run({ id, version: deleted.item.version });
		expect(item.isDeleted).toBe(false);
	});

	test("a hook before the change does not run for a stale version (#371)", async () => {
		const Pages = pagesOf();
		const { id } = await Pages.create(new Page(values));
		let ran = 0;
		const Update = std.update(Pages, {
			before: () => {
				ran++;
			},
		});
		await caught(Update.run({ id, title: "B", version: 9 }));
		expect(ran).toBe(0);
	});

	test("is compared only in the tenant of the call (#371)", async () => {
		const Pages = repositoryOf({
			entity: Page,
			actions,
			deletion: "soft",
			scope: { key: "projectId", context: "projectId" },
		});
		const p1 = { context: { projectId: "p1" } };
		const p2 = { context: { projectId: "p2" } };
		const { item } = await std
			.create(Pages)
			.run({ title: "A", secret: "s", ownerId: "ana" }, p1);
		const { id } = item;
		for (const call of [
			std.update(Pages).run({ id, version: 9 }, p2),
			std.delete(Pages).run({ id, version: 9 }, p2),
			std.restore(Pages).run({ id, version: 9 }, p2),
		]) {
			expect(await caught(call)).toBeInstanceOf(UseCaseEntityNotFound);
		}
		expect(
			await caught(std.restore(Pages).run({ id, version: 9 }, p1)),
		).toBeInstanceOf(RepositoryConcurrencyConflict);
	});
});

describe("If-Match over HTTP", () => {
	test("a stale change is a 409 with the entity as stored now, masked (#371)", async () => {
		const { call, add } = siteOf();
		const id = await add();
		const first = await call("update", id, {
			body: { title: "B" },
			"if-match": '"1"',
		});
		expect([first.status, first.body.item.version]).toEqual([200, 2]);

		for (const [operation, body] of [
			["update", { title: "C" }],
			["delete", undefined],
			["restore", {}],
		] as const) {
			const stale = await call(operation, id, { body, "if-match": '"1"' });
			expect(stale.status).toBe(409);
			expect(stale.body.title).toBe("RepositoryConcurrencyConflict");
			expect(stale.body.current).toEqual(first.body.item);
			expect(JSON.stringify(stale.body)).not.toContain("s3cret");
		}
	});

	test("the input says it too: in the body, or in the query of a delete (#371)", async () => {
		const { call, add } = siteOf();
		const id = await add();
		const body = { title: "B", version: 7 };
		expect((await call("update", id, { body })).status).toBe(409);
		expect((await call("delete", id, { query: { version: "7" } })).status).toBe(
			409,
		);
		// Both, and they differ: nothing says which one the caller means.
		const both = await call("update", id, { body, "if-match": '"1"' });
		expect([both.status, both.body.title]).toEqual([400, "InvalidIfMatch"]);
		const same = { title: "B", version: 1 };
		expect(
			(await call("update", id, { body: same, "if-match": '"1"' })).status,
		).toBe(200);
	});

	test("never gives the entity of another owner (#371)", async () => {
		const { call, add } = siteOf();
		const id = await add();
		for (const operation of ["update", "delete", "restore"]) {
			const answer = await call(operation, id, {
				...(operation === "delete" ? {} : { body: {} }),
				"if-match": '"9"',
				"x-user": "bob",
			});
			expect(answer.status).toBe(404);
			expect(answer.body.current).toBeUndefined();
		}
	});

	test("a delete that answers 204 does not give it either (#371)", async () => {
		const { call, add } = siteOf({ deleteStatus: 204 });
		const answer = await call("delete", await add(), { "if-match": '"9"' });
		expect(answer.status).toBe(409);
		expect(answer.body.current).toBeUndefined();
	});

	test("* asks for no version, a weak tag is read, and a list is a 400 (#371)", async () => {
		const { call, add } = siteOf();
		const id = await add();
		const send = (tag: string) =>
			call("update", id, { body: { title: "B" }, "if-match": tag });
		expect((await send("*")).status).toBe(200);
		expect((await send('W/"2"')).status).toBe(200);
		for (const tag of ['"1", "3"', "3", '"abc"', '""', '"99999999999999999"']) {
			const answer = await send(tag);
			expect([answer.status, answer.body.title]).toEqual([
				400,
				"InvalidIfMatch",
			]);
		}
		expect((await send('"3"')).status).toBe(200);
	});

	test("the output may answer it with 412 (#371)", async () => {
		const { call, add } = siteOf({
			statuses: { RepositoryConcurrencyConflict: 412 },
		});
		const answer = await call("update", await add(), {
			body: {},
			"if-match": '"9"',
		});
		expect([answer.status, answer.body.current.version]).toEqual([412, 1]);
	});

	test("a repeated call is answered before its version is compared (#371)", async () => {
		const { call, add } = siteOf();
		const id = await add();
		const sent = {
			body: { title: "B" },
			"if-match": '"1"',
			"idempotency-key": "0f5c2a9e-7a31-4a55-9d0c-3b8f1c1d2e4f",
		};
		const first = await call("update", id, sent);
		expect(first.status).toBe(200);
		expect(await call("update", id, sent)).toEqual(first);
		// The version is part of what was asked.
		expect(
			(await call("update", id, { ...sent, "if-match": '"2"' })).status,
		).toBe(422);
	});

	test("an answer that is one versioned entity has its ETag (#371)", async () => {
		const { call, add } = siteOf();
		const id = await add();
		expect((await call("get", id)).etag).toBe('"1"');
		const { etag } = await call("update", id, { body: { title: "B" } });
		expect(etag).toBe('"2"');
		expect((await call("delete", id, { "if-match": etag })).etag).toBe('"3"');
		expect((await call("get", id)).etag).toBeUndefined();
	});
});

describe("the ETag of an answer", () => {
	const etagOf = async (entity: typeof Page, body: object, relations = {}) => {
		const Get = std.get(
			repositoryOf({
				entity,
				actions: ["findById"] as const,
				...relations,
			} as never) as never as ReturnType<typeof pagesOf>,
		);
		const [operation] = outputOf({
			name: "Api",
			commands: [commandOf({ name: "Site", useCases: { get: Get } })],
		}).operations;
		const { routes } = compileRoutes(
			[{ ...operation, invoke: async () => body } as never],
			{},
			{ output: { name: "Api", statuses: {} } },
			{ source: "test" },
		);
		const result = await (routes[0] as (typeof routes)[number]).handle({
			param: () => "x",
			query: () => ({}),
			header: () => undefined,
			text: async () => "",
		} as never);
		expect(result.status).toBe(200);
		return result.headers.etag;
	};

	test("is left out when the entity holds another, or hides its version (#371)", async () => {
		expect(await etagOf(Page, { item: new Page(values) })).toBe('"1"');
		class Book extends entityOf(
			blueprintOf(() => ({ cover: Page })),
			{ name: "Book", versioned: true },
		) {}
		const book = new Book({ cover: new Page(values) } as never);
		expect(
			await etagOf(Book as never, { item: book }, { relations: [pagesOf()] }),
		).toBeUndefined();
		expect(
			await etagOf(Draft as never, { item: new Draft(values) }),
		).toBeUndefined();
	});
});

describe("what describes it", () => {
	test("OpenAPI has the header, the 409 and the entity of the problem (#371)", () => {
		const document = openapi({
			info: { title: "Site", version: "1" },
		}) as never;
		const build = (entity: typeof Page) => {
			const Pages = repositoryOf({ entity, actions, deletion: "soft" });
			const Site = commandOf({
				name: "Site",
				useCases: { update: std.update(Pages), get: std.get(Pages) },
			});
			return outputOf({
				name: "Docs",
				commands: [Site],
				pipe: [document],
				// biome-ignore lint/suspicious/noExplicitAny: an OpenAPI document
			}).build() as any;
		};
		const served = build(Page);
		const text = JSON.stringify(served);
		const operations = Object.values(served.paths).flatMap((path) =>
			Object.values(path as object),
		);
		const update = operations.find((one) => one.operationId === "Site_update");
		const get = operations.find((one) => one.operationId === "Site_get");
		expect(
			update.parameters.find(
				(one: { name: string }) => one.name === "If-Match",
			),
		).toMatchObject({ in: "header", required: false });
		expect(update.responses["409"]).toBeDefined();
		expect(update.responses["200"].headers.ETag).toBeDefined();
		expect(get.responses["200"].headers.ETag).toBeDefined();
		expect(JSON.stringify(get.parameters ?? [])).not.toContain("If-Match");
		expect(served.components.schemas.Problem.properties.current).toBeDefined();
		expect(text).toContain("version");

		const plain = JSON.stringify(build(Draft as never));
		for (const word of ["If-Match", "ETag", "current"]) {
			expect(plain).not.toContain(word);
		}
	});

	test("a client reads the entity from the error of the call (#371)", async () => {
		const Update = contractOf({
			name: "Update",
			blueprint: blueprintOf((ctx) => ({
				id: ctx.string,
				version: optionalOf(Integer),
			})),
			response: blueprintOf((ctx) => ({ title: ctx.string })),
			route: { method: "patch", path: "/pages/{id}" },
		});
		const current = { title: "B", version: 2 };
		const client = clientOf(
			{ update: Update },
			{
				transport: fetchTransport({
					baseUrl: "https://api.example.com",
					fetch: async () =>
						Response.json(
							{
								type: "urn:afora:exception:RepositoryConcurrencyConflict",
								title: "RepositoryConcurrencyConflict",
								status: 409,
								current,
							},
							{
								status: 409,
								headers: { "content-type": "application/problem+json" },
							},
						),
				}),
			},
		);
		const error = await caught(client.update({ id: "1", version: 1 }));
		expect(error).toMatchObject({ details: { problem: { current } } });
	});
});
