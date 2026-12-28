/** An authenticated editor in a tenant, as a command and over HTTP. */
import { expect, test } from "bun:test";
import { outputOf } from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { hono } from "@afora/hono";
import { refusalOf } from "./content.fixtures";
import { lifeOf } from "./life.fixtures";

const SECRET = "a secret of at least 32 characters, one";
process.env.AFORA_TEST_EDITOR = SECRET;

const draft = { slug: "a", title: { pt: "A", en: "A" } };
const refused = async (call: Promise<unknown>) =>
	statusOf(await refusalOf(call));

test("every operation on an entry works for an editor of the tenant, and for no other (#657)", async () => {
	const site = lifeOf();
	const ana = (tenant: string, operation: string, input: object = {}) =>
		site.run("Blog", tenant, operation, input, "ana");
	const entryId = (await ana("a", "create", draft)).item.id;
	const first = await ana("a", "revise", { entryId, title: { pt: "Um" } });
	expect(first.item).toMatchObject({ number: 1, author: "ana" });
	await ana("a", "publish", { entryId });
	await ana("a", "revise", { entryId, title: { pt: "Dois", en: "Two" } });
	const back = await ana("a", "revert", { entryId, number: 1 });
	expect(back.item).toMatchObject({ number: 3, author: "ana" });
	const { token } = await ana("a", "previewLink", { entryId });
	expect((await ana("a", "preview", { entryId, token })).values.title.pt).toBe(
		"Um",
	);
	for (const [operation, input] of [
		["revise", { entryId }],
		["publish", { entryId }],
		["revert", { entryId, number: 1 }],
		["revision", { entryId, number: 1 }],
		["previewLink", { entryId }],
		["published", { entryId }],
		["unpublish", { entryId }],
	] as const) {
		expect([operation, await refused(ana("b", operation, input))]).toEqual([
			operation,
			404,
		]);
	}
	expect(await refused(ana("b", "preview", { entryId, token }))).toBe(403);
	expect((await ana("b", "revisions", { entryId })).total).toBe(0);
	await ana("a", "unpublish", { entryId });
});

test("an editor adds, moves and reorders pages inside the tenant alone (#677)", async () => {
	const site = lifeOf();
	const ana = (tenant: string, operation: string, input: object = {}) =>
		site.run("Tree", tenant, operation, input, "ana");
	const page = async (slug: string, parent?: string) =>
		(
			await ana("a", "addPage", {
				slug,
				title: slug,
				...(parent && { parent }),
			})
		).item;
	const root = await page("docs");
	const one = await page("one", root.id);
	const two = await page("two", root.id);
	expect(one).toMatchObject({ tenantId: "a", path: "docs/one" });
	await ana("a", "reorder", { parent: root.id, ids: [two.id, one.id] });
	await ana("a", "move", { id: two.id, parent: one.id });
	expect((await ana("a", "byPath", { path: "docs/one/two" })).item.id).toBe(
		two.id,
	);
	expect(
		await refused(
			ana("b", "addPage", { slug: "x", title: "x", parent: root.id }),
		),
	).toBe(404);
	expect(await refused(ana("b", "move", { id: two.id }))).toBe(404);
	expect(await refused(ana("b", "removePage", { id: two.id }))).toBe(404);
	expect(
		await refused(ana("b", "reorder", { parent: one.id, ids: [two.id] })),
	).not.toBe(500);
});

/** A token of an editor of `tenant`. */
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

test("revise, revert, publish and addPage answer an authenticated editor of a tenant over HTTP (#657)", async () => {
	const site = lifeOf();
	const app = outputOf({
		name: "Api",
		commands: site.App,
		pipe: [
			hono({
				auth: { jwt: { secret: { env: "AFORA_TEST_EDITOR" } } },
				context: { headers: { tenantId: "x-tenant" } },
			} as never),
		],
	}).build() as {
		request(path: string, init: object): Promise<Response>;
	};
	const authorization = `Bearer ${await tokenOf()}`;
	const send = async (
		method: string,
		path: string,
		body: object,
		tenant = "a",
	) => {
		const answer = await app.request(path, {
			method,
			headers: {
				"content-type": "application/json",
				"x-tenant": tenant,
				authorization,
			},
			body: JSON.stringify(body),
		});
		return { status: answer.status, body: await answer.text() };
	};
	const entryId = (await site.run("Blog", "a", "create", draft)).item.id;
	const revisions = `/revisions/${entryId}`;
	for (const [method, path, body] of [
		["PUT", revisions, { title: { pt: "Um" } }],
		["POST", `${revisions}/revert`, { number: 1 }],
		["POST", `${revisions}/publish`, {}],
		["POST", "/pages/add", { slug: "p", title: "P" }],
	] as const) {
		const answer = await send(method, path, body);
		expect([path, answer.status < 300 || answer.body]).toEqual([path, true]);
	}
	expect((await send("PUT", revisions, {}, "b")).status).toBe(404);
});
