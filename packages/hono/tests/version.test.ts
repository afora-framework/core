import { expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import type { Hono } from "hono";
import { hono } from "../src/index";

class Page extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ change: ["title"], versioned: true },
) {}

test("the ETag of a get is the If-Match of a change (#371)", async () => {
	const Pages = repositoryOf({
		entity: Page,
		actions: ["create", "findById", "update", "delete"],
	});
	const std = StdUseCases.context;
	const path = "/pages/{id}";
	const app = outputOf({
		name: "Api",
		commands: [
			commandOf({
				name: "Site",
				useCases: {
					get: std.get(Pages, { route: { method: "get", path } }),
					update: std.update(Pages, { route: { method: "patch", path } }),
					delete: std.delete(Pages, { route: { method: "delete", path } }),
				},
			}),
		],
		pipe: [hono()],
	}).build() as Hono;
	const { id } = await Pages.create(new Page({ title: "Home" }));
	const url = `/pages/${id}`;
	const etag = (await app.request(url)).headers.get("etag") as string;
	expect(etag).toBe('"1"');
	const patch = (title: string) =>
		app.request(url, {
			method: "PATCH",
			headers: { "content-type": "application/json", "if-match": etag },
			body: JSON.stringify({ title }),
		});
	expect((await patch("B")).headers.get("etag")).toBe('"2"');
	const stale = await patch("C");
	expect(stale.status).toBe(409);
	expect(await stale.json()).toMatchObject({
		current: { title: "B", version: 2 },
	});
	const remove = (version: number) =>
		app.request(`${url}?version=${version}`, { method: "DELETE" });
	expect((await remove(1)).status).toBe(409);
	expect((await remove(2)).status).toBe(200);
});
