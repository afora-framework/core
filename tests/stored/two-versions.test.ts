// biome-ignore-all lint/suspicious/noExplicitAny: rows cross between two versions as JSON
/**
 * A deploy in progress: the published 27.1 in a process of its own and the
 * current source in this one, both on one database. The old one makes the
 * schema, the new one adds `User.nickname`, then both work.
 */
import { Database } from "bun:sqlite";
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { drizzleProvider } from "@afora/drizzle";
import { dynamoDbProvider } from "@afora/dynamodb";
import { DeleteTableCommand } from "@aws-sdk/client-dynamodb";
import { SQL } from "bun";
import { drizzle as onPostgres } from "drizzle-orm/bun-sql";
import { drizzle as onSqlite } from "drizzle-orm/bun-sqlite";
import {
	RepositoryConcurrencyConflict,
	RepositoryUniqueViolation,
	resetRuntime,
} from "../../src/index";
import { declare, type Rename } from "./app/repositories";
import { assertPeer, type Hello, PEER_VERSION, startPeer } from "./peer";
import {
	available,
	dynamoClient,
	endpoint,
	postgresUrl,
	STORES,
	type Store,
} from "./stores";

setDefaultTimeout(120_000);

const SECRET = "stored-fixtures-fake-secret-0123456789";
const PASSWORD = "Not-a-real-password-27";
const plain = (value: unknown) =>
	value === undefined ? undefined : JSON.parse(JSON.stringify(value));

process.env.STORED_JWT_SECRET = SECRET;
afterAll(() => resetRuntime());

/** Both versions on one new store. */
async function deploy(store: Store, rename?: Rename) {
	const name = `stored_two_${process.pid}_${Math.floor(Math.random() * 1e9)}`;
	const scratch = join(import.meta.dirname, `.tmp-${name}`);
	const undo: (() => unknown)[] = [];
	let target = name;
	if (store === "sqlite") {
		await mkdir(scratch, { recursive: true });
		target = join(scratch, "store.sqlite");
		undo.push(() => rm(scratch, { recursive: true, force: true }));
	} else if (store === "postgres") {
		const admin = new SQL(postgresUrl as string, { max: 1 });
		await admin.unsafe(`CREATE DATABASE ${name}`);
		const url = new URL(postgresUrl as string);
		url.pathname = `/${name}`;
		target = url.href;
		undo.push(async () => {
			await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
			await admin.close();
		});
	} else {
		target = name.replaceAll("_", "-");
		const client = dynamoClient();
		undo.push(async () => {
			await client.send(new DeleteTableCommand({ TableName: target }));
			client.destroy();
		});
	}
	const peer = startPeer({ STORED_JWT_SECRET: SECRET });
	undo.push(() => peer.stop());
	const close = async () => {
		for (const each of undo.splice(0).reverse()) await each();
	};
	try {
		const hello = await peer.ask<Hello>("hello");
		assertPeer(hello);
		const lock = await peer.ask("open", { store, target, endpoint });

		const { tables, application } = declare(PEER_VERSION, rename);
		let provider: unknown;
		if (store === "sqlite") {
			const db = new Database(target);
			db.run("PRAGMA busy_timeout = 10000");
			undo.push(() => db.close());
			provider = drizzleProvider({
				db: onSqlite(db),
				tables: tables("sqlite"),
				migrations: "apply",
			});
		} else if (store === "postgres") {
			const connection = new SQL(target, { max: 2 });
			undo.push(() => connection.close());
			provider = drizzleProvider({
				db: onPostgres({ client: connection }),
				tables: tables("postgres"),
				migrations: "apply",
			});
		} else {
			const client = dynamoClient();
			undo.push(() => client.destroy());
			provider = dynamoDbProvider({
				table: target,
				client,
				indexes: ["gsi1"],
			});
		}
		const { app } = application(provider, store !== "dynamodb");
		await app.migrate({ mode: "apply", lock });
		return { app, peer, hello, close, sql: store !== "dynamodb" };
	} catch (error) {
		await close();
		throw error;
	}
}

const register = (name: string) => ({
	email: `${name}@example.com`,
	password: PASSWORD,
	name,
	slug: name,
	tags: ["a"],
});

it("the peer is the published 27.1 (#696)", () => {
	const root = join(import.meta.dirname, "../..");
	// The controls: the source of the repository, and this process.
	for (const hello of [
		{ pid: 1, version: PEER_VERSION, path: join(root, "package.json") },
		{ pid: process.pid, version: PEER_VERSION, path: "/elsewhere" },
		{ pid: 1, version: "27.2.0", path: "/elsewhere" },
	])
		expect(() => assertPeer(hello)).toThrow();
	expect(import.meta.resolve("../../src/index")).toContain("/src/");
});

for (const store of STORES) {
	describe.skipIf(!available[store])(`two versions on ${store}`, () => {
		let both: Awaited<ReturnType<typeof deploy>>;
		beforeAll(async () => {
			both = await deploy(store);
		});
		afterAll(() => both?.close());

		it("each version reads what the other wrote (#696)", async () => {
			const { app, peer, hello, sql } = both;
			expect(hello.pid).not.toBe(process.pid);
			const { Users, Posts, Vouchers, Notes, Tickets } = app.repositories;

			const old = (await peer.ask("command", "register", register("old"))).item;
			const fresh = (
				await app.commands.Accounts.run("register", {
					...register("new"),
					// DynamoDB: see the case of the key only the new version has.
					...(sql && { nickname: "added" }),
				})
			).item;
			// Read by id, each by the one that did not write it.
			const seenByNew = await Users.findById(old.id);
			expect(seenByNew?.name).toBe("old");
			expect((await peer.ask("call", "Users", "findById", fresh.id)).name).toBe(
				"new",
			);
			expect(await seenByNew.verifyPassword(PASSWORD)).toBe(true);
			// Each updates the row of the other, and its writer reads that.
			await peer.ask("rename", fresh.id, "renamed by old");
			const mine = await Users.findById(fresh.id);
			expect(mine.name).toBe("renamed by old");
			seenByNew.change.name("renamed by new");
			await Users.update(seenByNew);
			expect((await peer.ask("call", "Users", "findById", old.id)).name).toBe(
				"renamed by new",
			);
			// The key the old version does not know is still there after its write.
			if (sql) expect(mine.nickname).toBe("added");

			const theirs = await peer.ask("createPost", old.id, "from old");
			const ours = await Posts.create({
				author: mine,
				title: "from new",
				views: 0,
			});
			expect((await Posts.findById(theirs.id))?.title).toBe("from old");
			expect((await peer.ask("call", "Posts", "findById", ours.id)).title).toBe(
				"from new",
			);
			await peer.ask("call", "Posts", "increment", ours.id, { views: 2 });
			expect((await Posts.increment(theirs.id, { views: 3 })).views).toBe(3);
			expect((await Posts.findById(ours.id))?.views).toBe(2);
			expect(await peer.ask("call", "Users", "findMany")).toHaveLength(2);
			expect(await Users.findMany({})).toHaveLength(2);

			const until = "2100-01-01T00:00:00.000Z";
			await peer.ask("call", "Vouchers", "create", { code: "OLD", until });
			await Vouchers.create({ code: "NEW", until });
			expect((await Vouchers.findByCode("OLD"))?.code).toBe("OLD");
			expect(
				(await peer.ask("call", "Vouchers", "findByCode", "NEW")).code,
			).toBe("NEW");
			const note = await peer.ask("call", "Notes", "create", {
				title: "old note",
				locale: "en",
			});
			const written = await Notes.create({ title: "new note", locale: "pt" });
			expect((await Notes.findById(note.id))?.title).toBe("old note");
			expect(
				(await peer.ask("call", "Notes", "findById", written.id)).title,
			).toBe("new note");

			if (sql) {
				await peer.ask("call", "Tickets", "create", { title: "old" });
				const ticket = await Tickets.create({ title: "new" });
				expect(ticket.id).toBe(2);
				expect(await peer.ask("call", "Tickets", "findMany")).toHaveLength(2);
			}
		});

		it("one unique value wins across versions (#696)", async () => {
			const { app, peer } = both;
			for (const round of [1, 2, 3, 4]) {
				const input = register(`race-${round}`);
				const ends = await Promise.allSettled([
					peer.ask("command", "register", input),
					app.commands.Accounts.run("register", input),
				]);
				expect(ends.map((end) => end.status).sort()).toEqual([
					"fulfilled",
					"rejected",
				]);
				// The loser lost the value, at the check of `register` or at the
				// write: no other failure, a busy store included, counts.
				const lost = ends.find((end) => end.status === "rejected");
				expect((lost as PromiseRejectedResult).reason.name).toMatch(
					/^(RepositoryUniqueViolation|UseCaseEntityConflict)$/,
				);
				const rows = await app.repositories.Users.findMany({
					where: { slug: input.slug },
				});
				expect(rows).toHaveLength(1);
			}
			// And one taken by the other is refused later, both ways.
			await peer.ask("command", "register", register("taken-by-old"));
			await app.commands.Accounts.run("register", register("taken-by-new"));
			await expect(
				app.commands.Accounts.run("register", register("taken-by-old")),
			).rejects.toThrow();
			await expect(
				peer.ask("command", "register", register("taken-by-new")),
			).rejects.toThrow();
			const until = "2100-01-01T00:00:00.000Z";
			await app.repositories.Vouchers.create({ code: "BY-NEW", until });
			await peer.ask("call", "Vouchers", "create", { code: "BY-OLD", until });
			await expect(
				peer.ask("call", "Vouchers", "create", { code: "BY-NEW", until }),
			).rejects.toMatchObject({ name: "RepositoryUniqueViolation" });
			await expect(
				app.repositories.Vouchers.create({ code: "BY-OLD", until }),
			).rejects.toBeInstanceOf(RepositoryUniqueViolation);
		});

		it("a stale update conflicts across versions (#696)", async () => {
			const { app, peer } = both;
			const { Users } = app.repositories;
			const { item } = await peer.ask("command", "register", register("stale"));

			const stale = await Users.findById(item.id);
			await peer.ask("rename", item.id, "first");
			stale.change.name("late");
			await expect(Users.update(stale)).rejects.toBeInstanceOf(
				RepositoryConcurrencyConflict,
			);

			await peer.ask("hold", item.id);
			const current = await Users.findById(item.id);
			current.change.name("second");
			await Users.update(current);
			await expect(peer.ask("updateHeld", "late")).rejects.toMatchObject({
				name: "RepositoryConcurrencyConflict",
			});
			expect((await Users.findById(item.id))?.name).toBe("second");

			// Soft delete by one, restore by the other.
			await peer.ask("call", "Users", "delete", item.id);
			expect(await Users.findById(item.id)).toBeUndefined();
			await Users.restore(item.id);
			expect((await peer.ask("call", "Users", "findById", item.id)).name).toBe(
				"second",
			);
			await Users.delete(item.id);
			expect(await peer.ask("call", "Users", "findById", item.id)).toBeNull();
			await peer.ask("call", "Users", "restore", item.id);
			expect((await Users.findById(item.id))?.name).toBe("second");
		});

		it("tokens and cursors cross both ways (#696)", async () => {
			const { app, peer } = both;
			const { Users } = app.repositories;
			await peer.ask("command", "register", register("session"));
			const login = { email: "session@example.com", password: PASSWORD };
			const theirs = await peer.ask("command", "login", login);
			const ours = await app.commands.Accounts.run("login", login);
			const taken = await app.commands.Accounts.run("refresh", {
				refreshToken: theirs.refreshToken,
			});
			expect(typeof taken.token).toBe("string");
			const given = await peer.ask("command", "refresh", {
				refreshToken: ours.refreshToken,
			});
			expect(typeof given.token).toBe("string");
			// What one issued on a refresh is taken back by the other.
			await app.commands.Accounts.run("refresh", {
				refreshToken: given.refreshToken,
			});
			await peer.ask("command", "refresh", {
				refreshToken: taken.refreshToken,
			});

			const query = { orderBy: [{ key: "slug" }], limit: 2 };
			const idsOf = (page: any) => page.items.map((item: any) => item.id);
			const first = await peer.ask("call", "Users", "findCursor", query);
			const firstHere = await Users.findCursor(query);
			expect(first.next).toBeTruthy();
			expect(firstHere.next).toBeTruthy();
			const here = await Users.findCursor({ ...query, after: first.next });
			const there = await peer.ask("call", "Users", "findCursor", {
				...query,
				after: firstHere.next,
			});
			expect(idsOf(here)).toHaveLength(2);
			expect(idsOf(plain(here))).toEqual(idsOf(there));
		});

		// Last: it leaves a row the old version cannot read on DynamoDB.
		// SQL ignores a column it does not know; a DynamoDB item is read whole.
		it("a key only the new version has (#696)", async () => {
			const { app, peer, sql } = both;
			const { item } = await app.commands.Accounts.run("register", {
				...register("nick"),
				nickname: "added",
			});
			const read = peer.ask("call", "Users", "findById", item.id);
			if (sql) expect((await read).name).toBe("nick");
			else
				await expect(read).rejects.toMatchObject({
					name: "InvalidRepositoryData",
				});
		});
	});
}

/**
 * The control of the cases above: a change the old version cannot read makes
 * its read fail. A renamed column is one, evolution or not, so it is not a
 * change to deploy while the old version runs.
 */
it("a renamed column makes the old version fail to read (#696)", async () => {
	const { peer, close } = await deploy("sqlite", { evolution: true });
	try {
		await expect(peer.ask("call", "Posts", "findMany")).rejects.toThrow(
			/no such column|title/,
		);
	} finally {
		await close();
	}
});

for (const store of STORES.filter((each) => !available[each])) {
	it.skip(`two versions on ${store}: its server is not set (#696)`, () => {});
}
