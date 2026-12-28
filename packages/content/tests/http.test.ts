/** The routes of the formulas of content, served by a real HTTP sink (#657). */
import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintBuilderOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	outputOf,
	repositoryOf,
	resourceOf,
	Std,
} from "@afora/core";
import { localizedPluginOf } from "@afora/core/experimental";
import { hono } from "@afora/hono";
import { ContentFormulas } from "../src/index";

const { revisioned, translated, tree } = ContentFormulas.context;

const localized = localizedPluginOf({ default: "pt", others: ["en"] });
const blueprintOfText = blueprintBuilderOf(Std, localized);

class Post extends entityOf(
	blueprintOfText((ctx) => ({ title: ctx.localizedOf(ctx.text) })),
	{ name: "Post", versioned: true, change: ["title"] },
) {}
class PostRevision extends entityOf(
	blueprintOf(() => ({ entry: optionalOf(Post) })),
	{ name: "PostRevision", formulas: [revisioned, translated] },
) {}
class Page extends entityOf(
	blueprintOf((ctx) => ({ slug: ctx.text, title: ctx.text })),
	{ name: "Page", versioned: true, change: ["title"], formulas: [tree] },
) {}

const open = { public: true };
const SECRET = "a secret of at least 32 characters, one";
process.env.AFORA_TEST_JWT = SECRET;

/** A token of an editor, as `jwt` of the sink reads it. */
async function tokenOf(): Promise<string> {
	const encode = (bytes: Uint8Array) =>
		Buffer.from(bytes).toString("base64url");
	const text = (value: object) =>
		encode(new TextEncoder().encode(JSON.stringify(value)));
	const data = `${text({ alg: "HS256", typ: "JWT" })}.${text({
		sub: "ana",
		scope: "content:write",
		exp: Math.floor(Date.now() / 1000) + 600,
	})}`;
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(SECRET),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(data),
	);
	return `${data}.${encode(new Uint8Array(signature))}`;
}
const each = (...names: string[]) =>
	Object.fromEntries(names.map((name) => [name, open]));

function siteOf() {
	const provider = inMemoryProvider();
	const Posts = repositoryOf({
		entity: Post,
		provider,
		actions: ["findById", "findPage", "create", "update"],
	});
	const Revisions = repositoryOf({
		entity: PostRevision,
		provider,
		relations: [Posts],
		actions: [
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	const Pages = repositoryOf({
		entity: Page,
		provider,
		actions: [
			"findById",
			"findByPath",
			"findMany",
			"findPage",
			"create",
			"update",
			"delete",
		],
	});
	const Content = commandOf({
		name: "Content",
		transaction: true,
		useCases: (ctx) => ({
			...resourceOf(Posts, {
				path: "/posts",
				actions: ["create"],
				access: open,
			})(ctx),
			...resourceOf(Revisions, {
				path: "/revisions",
				actions: [],
				access: each("published", "publishedList"),
			} as never)(ctx),
		}),
	});
	const Site = commandOf({
		name: "Site",
		transaction: true,
		useCases: (ctx) => ({
			...resourceOf(Pages, {
				path: "/pages",
				actions: ["create", "get"],
				access: each("create", "get"),
			} as never)(ctx),
		}),
	});
	const App = applicationOf({
		name: "site",
		commands: { Content, Site },
		repositories: { Posts, Revisions, Pages },
		entities: { Post, PostRevision, Page },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Content, Site],
				pipe: [hono({ auth: { jwt: { secret: { env: "AFORA_TEST_JWT" } } } })],
			}),
		},
	} as never);
	const served = App as never as {
		outputs: { Api: { build(): { request: typeof fetch } } };
	};
	const app = served.outputs.Api.build();
	return async (method: string, path: string, body?: object) => {
		const response = await app.request(path, {
			method,
			...(body && { body: JSON.stringify(body) }),
			headers: {
				authorization: `Bearer ${await tokenOf()}`,
				...(body && { "content-type": "application/json" }),
			},
		});
		return {
			status: response.status,
			// biome-ignore lint/suspicious/noExplicitAny: the answer of any route
			body: (await response.json()) as any,
		};
	};
}

test("revisions and languages are served at their routes (#657)", async () => {
	const call = siteOf();
	const made = await call("POST", "/posts", {
		title: { pt: "Um", en: "One" },
	});
	const id = made.body.item.id;
	const at = `/revisions/${id}`;
	expect((await call("PUT", at, { version: 1 })).body.item.number).toBe(1);
	expect((await call("GET", `${at}/revisions`)).body.total).toBe(1);
	expect((await call("GET", `${at}/revisions/1`)).status).toBe(200);
	expect((await call("GET", `${at}/published`)).status).toBe(404);
	expect((await call("POST", `${at}/publish`, {})).status).toBe(200);
	expect(
		(await call("GET", `${at}/published?lang=en`)).body.item.values,
	).toEqual({ title: "Um" });
	await call("POST", `${at}/languages/publish`, { lang: "en" });
	expect(
		(await call("GET", `${at}/published?lang=en`)).body.item.values,
	).toEqual({ title: "One" });
	expect((await call("GET", "/revisions/published")).body.total).toBe(1);
	expect((await call("GET", "/revisions/missing")).status).toBe(200);
	await call("POST", `${at}/languages/unpublish`, { lang: "en" });
	expect((await call("POST", `${at}/revert`, { number: 1 })).status).toBe(200);
	expect((await call("POST", `${at}/unpublish`, {})).status).toBe(200);
});

test("the tree is served at its routes, beside get (#657)", async () => {
	const call = siteOf();
	const page = async (slug: string) =>
		(await call("POST", "/pages", { slug, title: slug })).body.item.id;
	const [a, b] = [await page("a"), await page("b")];
	expect(
		(await call("POST", `/pages/${b}/move`, { parent: a })).body.item.path,
	).toBe("a/b");
	// `children` and `by-path` are not read as an id of `get`.
	expect((await call("GET", "/pages/children")).body.total).toBe(1);
	expect((await call("GET", "/pages/by-path?path=a/b")).body.item.id).toBe(b);
	expect((await call("GET", `/pages/${b}`)).status).toBe(200);
	expect((await call("POST", "/pages/reorder", { ids: [a] })).status).toBe(200);
	expect((await call("DELETE", `/pages/${a}`)).status).toBe(409);
	expect((await call("DELETE", `/pages/${b}`)).status).toBe(200);
});
