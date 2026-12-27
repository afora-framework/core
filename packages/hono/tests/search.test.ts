import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { hono } from "../src/index";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		name: "Post",
		formulas: (ctx) => [ctx.searchable({ keys: ["title"] })],
	},
) {}

describe("the route of searchable", () => {
	test("GET /posts/search is served beside GET /posts/{id}, and no q is an error of the server (#662)", async () => {
		const Posts = repositoryOf({
			entity: Post,
			actions: ["search", "findById", "create"],
		});
		const Blog = commandOf({
			name: "Blog",
			useCases: resourceOf(Posts, {
				path: "/posts",
				actions: ["create", "get"],
				access: { public: true },
			}),
		});
		const app = outputOf({
			name: "Api",
			commands: [Blog],
			pipe: [hono()],
		}).build();
		const post = await Posts.create({ title: "São <b>João</b>" });
		const get = async (path: string) => {
			const response = await app.request(path);
			return [response.status, await response.json()] as [
				number,
				{ total?: number; items?: { id: string }[] },
			];
		};
		const [status, found] = await get("/posts/search?q=sao");
		expect(status).toBe(200);
		expect(found.items?.[0]?.id).toBe(post.id);
		expect((await get(`/posts/${post.id}`))[0]).toBe(200);
		for (const q of ["", "%22", "%00", "a+OR+*", "(", "%ED%A0%80", ":*%26!"]) {
			const [code, page] = await get(`/posts/search?q=${q}`);
			expect([q, code, page.total]).toEqual([q, 200, 0]);
		}
		expect((await get("/posts/search"))[0]).toBe(400);
		expect((await get(`/posts/search?q=${"a".repeat(201)}`))[0]).toBe(400);
	});
});
