import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintBuilderOf,
	commandOf,
	blueprintOf as coreBlueprintOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	resourceOf,
	Std,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { hono } from "@afora/hono";
import { ImageFormulas, imagePlugin } from "@afora/storage/images";
import { memoryImageProcessor, memoryStorage } from "@afora/storage/testing";
import { gif, gifFrame } from "./fixtures/images";
import { photo } from "./image-formula.fixtures";

const SECRET = "a-secret-of-thirty-two-bytes-or-more!";
process.env.IMAGE_TEST_SECRET = SECRET;

/** A token of HS256 for `sub`, as the sink checks it. */
async function tokenOf(sub: string): Promise<string> {
	const encode = (bytes: Uint8Array) =>
		bytes.toBase64({ alphabet: "base64url", omitPadding: true });
	const text = (value: object) =>
		encode(new TextEncoder().encode(JSON.stringify(value)));
	const exp = Math.floor(Date.now() / 1000) + 60;
	const data = `${text({ alg: "HS256", typ: "JWT" })}.${text({ sub, exp })}`;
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

const headersOf = async (
	user: string | undefined,
): Promise<Record<string, string>> =>
	user === undefined
		? {}
		: { "x-user": user, authorization: `Bearer ${await tokenOf(user)}` };

// An owned entity served over HTTP: the multipart body, the status and the owner.
const storage = memoryStorage();
const blueprintOf = blueprintBuilderOf(Std, imagePlugin);
class Album extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		cover: ctx.optionalOf(
			ctx.image.with({
				variants: { thumb: { width: 10 } },
				formats: ["webp"],
			}),
		),
	})),
	{
		name: "Album",
		change: ["title", "cover"],
		formulas: (ctx) => [
			ctx.ownable,
			ImageFormulas.context.illustrated({ image: "cover" }),
		],
	},
) {}
const Albums = repositoryOf({
	entity: Album,
	actions: ["findById", "patch", "create"],
});
const Library = commandOf({
	name: "Library",
	context: coreBlueprintOf((ctx) => ({ userId: ctx.optional.id })),
	useCases: resourceOf(Albums, { path: "/albums", actions: ["create"] }),
	transaction: true,
});
const Api = outputOf({
	name: "Api",
	commands: [Library],
	pipe: [
		hono({
			auth: { jwt: { secret: { env: "IMAGE_TEST_SECRET" } } },
			context: { headers: { userId: "x-user" } },
		}),
	],
});
const Deliveries = deliveriesOf();
const app = applicationOf({
	name: "library",
	entities: { Album, Delivery },
	repositories: { Albums, Deliveries },
	commands: { Library },
	outputs: { Api },
	provider: inMemoryProvider(),
	delivery: { repository: Deliveries },
	services: {
		storage: () => storage,
		imageProcessor: () => memoryImageProcessor(),
	},
});
const api = app.outputs.Api.build();

const ANA = "01900000-0000-7000-8000-00000000000a";
const BIA = "01900000-0000-7000-8000-00000000000b";

const send = async (id: string, user: string | undefined, file: Blob) => {
	const body = new FormData();
	body.set("file", file);
	return api.request(`/albums/${id}/image`, {
		method: "POST",
		body,
		headers: await headersOf(user),
	});
};

const create = async (): Promise<string> => {
	const response = await api.request("/albums", {
		method: "POST",
		body: JSON.stringify({ title: "Trip" }),
		headers: {
			"content-type": "application/json",
			...(await headersOf(ANA)),
		},
	});
	return ((await response.json()) as { item: { id: string } }).item.id;
};

describe("setImage over HTTP", () => {
	test("takes a multipart file from the owner, and nobody else (#678)", async () => {
		const id = await create();
		expect((await send(id, undefined, photo())).status).toBe(401);
		expect((await send(id, BIA, photo())).status).toBe(404);
		expect(storage.keys()).toEqual([]);
		const response = await send(id, ANA, photo());
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			item: { cover: { state: "pending", type: "image/png" } },
		});
		expect(storage.keys()).toHaveLength(1);
		await app.deliveries.drain();
		await app.deliveries.drain();
		expect((await app.repositories.Albums.findById(id))?.cover).toMatchObject({
			state: "ready",
		});
	});

	test("lets the owner alone take the image away (#678)", async () => {
		const id = await create();
		await send(id, ANA, photo());
		const remove = async (user: string | undefined) =>
			api.request(`/albums/${id}/image`, {
				method: "DELETE",
				headers: await headersOf(user),
			});
		expect((await remove(undefined)).status).toBe(401);
		expect((await remove(BIA)).status).toBe(404);
		const response = await remove(ANA);
		expect(response.status).toBe(200);
		expect(await response.json()).not.toHaveProperty("item.cover");
		await app.deliveries.drain();
		await app.deliveries.drain();
		expect((await app.repositories.Albums.findById(id))?.cover).toBeUndefined();
	});

	test("answers 400, with an issue at the file, for a file that is not an image it takes (#678)", async () => {
		const id = await create();
		const before = storage.keys();
		const response = await send(
			id,
			ANA,
			new File([gif(2, 2, gifFrame(2, 2))], "a.gif", { type: "image/gif" }),
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			issues: [
				{
					code: "invalid_value",
					path: ["file"],
					message: expect.stringContaining("JPEG, PNG, WebP and AVIF"),
				},
			],
		});
		expect(storage.keys()).toEqual(before);
	});
});
