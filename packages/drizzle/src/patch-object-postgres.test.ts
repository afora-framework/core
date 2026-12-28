import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { blueprintOf, entityOf, propertyOf, repositoryOf } from "@afora/core";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { Type } from "typebox";
import { drizzleProvider, drizzleTableOf } from "./index";

/** A `where` on a key that holds an object: runs on a server, as patch-postgres. */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_patch_object_test_${process.pid}`;

const Variant = Type.Object({
	key: Type.String(),
	width: Type.Integer(),
});
const Cover = propertyOf({
	name: "cover",
	schema: Type.Object({
		key: Type.String(),
		width: Type.Integer(),
		state: Type.String(),
		variants: Type.Record(Type.String(), Variant),
	}),
});

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		cover: ctx.optionalOf(Cover),
	})),
	{ name: "Post", change: ["title", "cover"] },
) {}

describe.skipIf(url === undefined)("patch where on an object, Postgres", () => {
	let client: SQL;
	const tables = { Post: drizzleTableOf(Post, { dialect: "postgres" }) };
	const pending = {
		key: "uploads/a",
		width: 40,
		state: "pending",
		variants: {},
	};
	const ready = {
		key: "images/a/original.png",
		width: 40,
		state: "ready",
		// longer and shorter names: jsonb keeps the keys in an order of its own
		variants: {
			"thumb.webp": { key: "images/a/thumb.webp", width: 10 },
			"a.png": { key: "images/a/a.png", width: 5 },
		},
	};

	beforeAll(async () => {
		client = new SQL(
			url as string,
			{ max: 4, connection: { search_path: schema } } as never,
		);
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		await client.unsafe(
			`CREATE TABLE ${schema}.post (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, title text NOT NULL, cover jsonb)`,
		);
	});

	afterAll(async () => {
		await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await client.close();
	});

	const posts = () =>
		repositoryOf({
			entity: Post,
			actions: ["create", "patch", "findById"],
			provider: drizzleProvider({ db: drizzle({ client }), tables }),
		});

	it("holds only while the object is the one read, none included (#678)", async () => {
		const rows = posts();
		const { id } = await rows.create({ title: "a" });
		const none = (await rows.findById(id))?.cover;
		expect(
			await rows.patch(id, { cover: pending }, { where: { cover: none } }),
		).toBeDefined();
		expect(
			await rows.patch(id, { cover: ready }, { where: { cover: none } }),
		).toBeUndefined();
		expect(
			await rows.patch(
				id,
				{ cover: ready },
				{ where: { cover: { ...pending, width: 41 } } },
			),
		).toBeUndefined();
		const read = (await rows.findById(id))?.cover;
		expect(
			await rows.patch(id, { cover: ready }, { where: { cover: read } }),
		).toBeDefined();
		const marked = (await rows.findById(id))?.cover;
		expect(marked).toEqual(ready);
		expect(
			await rows.patch(id, { cover: null }, { where: { cover: marked } }),
		).toBeDefined();
	});

	it("of N calls on one value, one writes (#678)", async () => {
		const rows = posts();
		const { id } = await rows.create({ title: "b", cover: pending });
		const given = await Promise.all(
			Array.from({ length: 8 }, (_, width) =>
				rows.patch(
					id,
					{ cover: { ...ready, width } },
					{ where: { cover: pending } },
				),
			),
		);
		expect(given.filter((row) => row !== undefined)).toHaveLength(1);
	});
});
