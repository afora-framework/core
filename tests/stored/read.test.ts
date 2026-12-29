// biome-ignore-all lint/suspicious/noExplicitAny: the application is declared per version, so its types are not known here
/**
 * The rows each published version wrote, read by the current source on the
 * three stores, then one write of each kind over them.
 */
import {
	afterAll,
	afterEach,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { drizzleProvider } from "@afora/drizzle";
import { dynamoDbProvider } from "@afora/dynamodb";
import { DeleteTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { SQL } from "bun";
import { drizzle as onPostgres } from "drizzle-orm/bun-sql";
import { drizzle as onSqlite } from "drizzle-orm/bun-sqlite";
import {
	RepositoryConcurrencyConflict,
	RepositoryUniqueViolation,
	resetRuntime,
} from "../../src/index";
import { manualClock } from "../../src/testing/clock";
import { declare, type Rename, type Version } from "./app/repositories";
import { loadDynamoDb, loadPostgres, loadSqlite } from "./load";

// Argon2 runs for every user, and each test makes its own stores.
setDefaultTimeout(120_000);

const fixtures = join(import.meta.dirname, "fixtures");
const scratch = join(import.meta.dirname, `.tmp-read-${process.pid}`);
const PASSWORD_KEY = "password";

const postgresUrl = process.env.AFORA_POSTGRES_URL;
const endpoint = process.env.DYNAMODB_ENDPOINT;
if (process.env.GITHUB_ACTIONS && !(postgresUrl && endpoint))
	throw new Error("Set AFORA_POSTGRES_URL and DYNAMODB_ENDPOINT in CI.");

const STORES = ["sqlite", "postgres", "dynamodb"] as const;
type Store = (typeof STORES)[number];
const available: Record<Store, boolean> = {
	sqlite: true,
	postgres: postgresUrl !== undefined,
	dynamodb: endpoint !== undefined,
};

const client = new DynamoDBClient({
	endpoint: endpoint ?? "http://localhost:8000",
	region: "local",
	credentials: { accessKeyId: "local", secretAccessKey: "local" },
});

/** What to undo once a test is done with the stores it made. */
const cleanups: (() => Promise<unknown>)[] = [];
let made = 0;

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

afterAll(async () => {
	await rm(scratch, { recursive: true, force: true });
	client.destroy();
	delete process.env.AFORA_ENCRYPTION_KEYS;
	resetRuntime();
});

const fixture = (version: Version, file: string) =>
	Bun.file(join(fixtures, version, file)).json();

/** A fresh store loaded with the fixture of `version`, and a provider on it. */
async function storeOf(version: Version, store: Store, rename?: Rename) {
	const { tables, application } = declare(version, rename);
	const held = await fixture(version, "held.json");
	const dump = await fixture(version, `${store}.json`);
	const name = `stored_${version.replaceAll(/[^a-z0-9]/gi, "_")}_${process.pid}_${++made}`;
	process.env.AFORA_ENCRYPTION_KEYS = held.encryptionKeys ?? "";
	resetRuntime();
	let provider: unknown;
	if (store === "sqlite") {
		await Bun.write(join(scratch, ".keep"), "");
		const db = loadSqlite(dump, join(scratch, `${name}.sqlite`));
		cleanups.push(async () => db.close());
		provider = drizzleProvider({
			db: onSqlite(db),
			tables: tables("sqlite"),
			migrations: "apply",
		});
	} else if (store === "postgres") {
		const admin = new SQL(postgresUrl as string, { max: 1 });
		await admin.unsafe(`CREATE DATABASE ${name.toLowerCase()}`);
		const url = new URL(postgresUrl as string);
		url.pathname = `/${name.toLowerCase()}`;
		const connection = new SQL(url.href, { max: 2 });
		cleanups.push(async () => {
			await connection.close();
			await admin.unsafe(`DROP DATABASE ${name.toLowerCase()}`);
			await admin.close();
		});
		await loadPostgres(dump, connection);
		provider = drizzleProvider({
			db: onPostgres({ client: connection }),
			tables: tables("postgres"),
			migrations: "apply",
		});
	} else {
		const TableName = name.replaceAll("_", "-");
		await loadDynamoDb(dump, client, TableName);
		cleanups.push(() => client.send(new DeleteTableCommand({ TableName })));
		const indexes =
			version === "27.0.0"
				? false
				: version === "27.1.0-rc.4"
					? ["gsi1"]
					: ["gsi1", "gsi2"];
		provider = dynamoDbProvider({ table: TableName, client, indexes });
	}
	const sql = store !== "dynamodb";
	return {
		...application(provider, sql),
		held: held[store],
		lock: held.lock,
		sql,
	};
}

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const byId = (a: { id: unknown }, b: { id: unknown }) =>
	String(a.id).localeCompare(String(b.id), "en", { numeric: true });
const all = (items: readonly unknown[]) => plain(items).sort(byId);
const idsOf = (items: readonly { id: unknown }[]) =>
	items.map((item) => item.id).sort();

/** The clock of the reader: a minute after the fixture was written. */
async function clockOf(version: Version) {
	const { recordedAt } = await fixture(version, "manifest.json");
	manualClock(new Date(Date.parse(recordedAt) + 60_000).toISOString());
}

/** Nothing of the walk of `app.migrate` is left out as invalid. */
async function migrate(app: any, lock?: unknown) {
	const report = await app.migrate({
		mode: "apply",
		...(lock ? { lock } : {}),
	});
	for (const [entity, walked] of Object.entries<any>(report.entities))
		expect([entity, walked.invalid]).toEqual([entity, []]);
	return report;
}

/** Every row, and what finds it: compared with what the old version read. */
async function readAll(
	{ app, inProject, held, sql }: Awaited<ReturnType<typeof storeOf>>,
	/** What `title` of a post is called now. */
	title = "title",
) {
	const { Users, Posts, Tickets, Vouchers, Notes } = app.repositories;
	const users = await Users.findMany({ withDeleted: true });
	expect(all(users)).toEqual(held.users);
	expect(users).toHaveLength(5);
	for (const user of users) {
		// A soft-deleted user keeps its unique values, out of the finds.
		const expected = user.isDeleted ? undefined : user.id;
		expect((await Users.findByEmail(user.email))?.id).toBe(expected);
		expect((await Users.findBySlug(user.slug))?.id).toBe(expected);
		expect((await Users.findById(user.id))?.id).toBe(expected);
		expect(await user.verifyPassword(held.accounts[PASSWORD_KEY])).toBe(true);
		expect(await user.verifyPassword("another")).toBe(false);
	}

	const posts = await Posts.findMany({ withDeleted: true });
	const expected = held.posts.map(({ title: text, ...post }: any) => ({
		...post,
		[title]: text,
	}));
	expect(all(posts)).toEqual(expected);
	expect(posts).toHaveLength(3);
	for (const post of posts) {
		expect((await Posts.findById(post.id))?.id).toBe(post.id);
		const byAuthor = await Posts.findMany({
			where: { author: post.author.id },
		});
		expect(idsOf(byAuthor)).toContain(post.id);
	}

	const vouchers = await Vouchers.findMany({ withExpired: true });
	expect(all(vouchers)).toEqual(held.vouchers);
	// The one past its date is left out, by the clock of the reader.
	expect(all(await Vouchers.findMany({}))).toEqual(held.liveVouchers);
	expect((await Vouchers.findByCode("LIVE"))?.id).toBe(held.liveVouchers[0].id);
	expect(await Vouchers.findByCode("OVER")).toBeUndefined();

	const notes = await Notes.findMany({});
	expect(all(notes)).toEqual(held.notes);
	for (const note of notes)
		expect((await Notes.findById(note.id))?.title).toBe(note.title);

	if (sql) {
		const tickets = await Tickets.findMany({});
		expect(all(tickets)).toEqual(held.tickets);
		for (const ticket of tickets)
			expect((await Tickets.findByTitle(ticket.title))?.id).toBe(ticket.id);
	}
	if (held.imported) {
		const imported = app.repositories.Importeds;
		expect(all(await imported.findMany({}))).toEqual(held.imported);
		expect((await imported.findByCode("A1"))?.id).toBe(held.imported[0].id);
	}
	for (const [project, docs] of Object.entries<any>(held.docs ?? {})) {
		await inProject(project, async (repository) => {
			const items = await repository.findMany({});
			// Decrypted: those of one project under each of the two keys.
			expect(
				all(
					items.map((doc: any) => ({
						...plain(doc),
						secret: doc.secret,
						notes: doc.notes ?? null,
					})),
				),
			).toEqual(docs.items);
			expect(items).toHaveLength(2);
			for (const doc of items) {
				expect((await repository.findById(doc.id))?.id).toBe(doc.id);
				expect((await repository.findBySlug(doc.slug))?.id).toBe(doc.id);
				const byNumber = await repository.findMany({
					where: { number: doc.number },
				});
				expect(idsOf(byNumber)).toEqual([doc.id]);
			}
			const sao = await repository.findMany({
				where: { title: { startsWith: "SÃO" } },
			});
			expect(idsOf(sao)).toEqual(docs.startsWithSao);
			if (sql) {
				expect(idsOf((await repository.search("guide")).items)).toEqual(
					docs.search,
				);
			}
		});
	}
}

/** One write of each kind: what the next write derives from what is stored. */
async function writeEach(
	{ app, inProject, held, sql }: Awaited<ReturnType<typeof storeOf>>,
	version: Version,
) {
	const { Users, Posts, Tickets, Vouchers, Notes } = app.repositories;
	const register = (email: string, slug: string) =>
		app.commands.Accounts.run("register", {
			email,
			slug,
			password: held.accounts[PASSWORD_KEY],
			name: "New",
			tags: [],
		});
	// A duplicate of each unique, that of a soft-deleted user included.
	for (const [email, slug] of [
		["ana@example.com", "new"],
		["new@example.com", "ana"],
		["eva@example.com", "new"],
		["new@example.com", "eva"],
	] as const) {
		await expect(register(email, slug)).rejects.toThrow();
		await expect(
			Users.create({
				...plain(held.users.find((user: any) => user.name === "Ana")),
				id: undefined,
				email,
				slug,
				password: (await Users.findByEmail("ana@example.com")).password,
			}),
		).rejects.toBeInstanceOf(RepositoryUniqueViolation);
	}
	const { item } = await register("new@example.com", "new");
	expect((await Users.findByEmail("new@example.com"))?.id).toBe(item.id);
	await expect(
		Vouchers.create({ code: "LIVE", until: "2100-01-01T00:00:00.000Z" }),
	).rejects.toBeInstanceOf(RepositoryUniqueViolation);

	// A versioned update: the next version, and a stale one conflicts.
	const id = held.users.find((user: any) => user.name === "Caio Lima").id;
	const [first, stale] = [await Users.findById(id), await Users.findById(id)];
	const { version: current } = first;
	first.change.name("Caio");
	await Users.update(first);
	expect((await Users.findById(id))?.version).toBe(current + 1);
	stale.change.name("Caio Stale");
	await expect(Users.update(stale)).rejects.toBeInstanceOf(
		RepositoryConcurrencyConflict,
	);

	// Soft delete and restore of a row of the old version.
	const bia = held.users.find((user: any) => user.name === "Bia").id;
	await Users.delete(bia);
	expect(await Users.findById(bia)).toBeUndefined();
	await Users.restore(bia);
	expect((await Users.findById(bia))?.name).toBe("Bia");

	const post = held.posts.find((each: any) => each.title === "Second");
	expect((await Posts.increment(post.id, { views: 1 })).views).toBe(
		post.views + 1,
	);
	const written = await Posts.create({
		author: await Users.findById(bia),
		title: "Fourth",
		views: 0,
	});
	expect((await Posts.findById(written.id))?.author.name).toBe("Bia");
	// The next number of the sequence of the posts, after the three recorded.
	if (version === "27.2.0-beta.7") expect(written.seq).toBe(4);

	const note = await Notes.create({ title: "Third", locale: "en" });
	expect((await Notes.findById(note.id))?.title).toBe("Third");

	if (sql) {
		await expect(Tickets.create({ title: "one" })).rejects.toBeInstanceOf(
			RepositoryUniqueViolation,
		);
		// The highest was removed for good: its id is not given again.
		const ticket = await Tickets.create({ title: "four" });
		expect(held.deletedHighest).toBe(3);
		expect(ticket.id).toBe(held.deletedHighest + 1);
	}
	for (const [project, docs] of Object.entries<any>(held.docs ?? {})) {
		const doc = (slug: string) => ({
			slug,
			title: "New guide",
			body: "a walking guide",
			secret: "a new secret",
		});
		await inProject(project, async (repository) => {
			// First: on DynamoDB a refused create keeps the number it took.
			const made = await repository.create(doc("gone"));
			expect(docs.deletedHighest).toBe(3);
			expect(made.number).toBe(docs.deletedHighest + 1);
			await expect(repository.create(doc("home"))).rejects.toBeInstanceOf(
				RepositoryUniqueViolation,
			);
			expect((await repository.findById(made.id))?.secret).toBe("a new secret");
			const found = await repository.findMany({
				where: { title: { startsWith: "new" } },
			});
			expect(idsOf(found)).toEqual([made.id]);
		});
	}
}

const readRows = (version: Version, name: string) => async (store: Store) => {
	await clockOf(version);
	const loaded = await storeOf(version, store);
	await migrate(loaded.app);
	const report = await migrate(loaded.app, loaded.lock);
	expect(Object.keys(report.entities), name).not.toHaveLength(0);
	// The journal of the old version still names the plan it applied.
	if (loaded.sql && version !== "27.0.0") {
		const before = plain(loaded.lock);
		delete before.entities.User.fields.nickname;
		const again = await migrate(loaded.app, before);
		expect(again.entities.User.alreadyApplied).toBe(true);
	}
	await readAll(loaded);
	await writeEach(loaded, version);
};

for (const store of STORES) {
	describe.skipIf(!available[store])(`stored rows on ${store}`, () => {
		it("rows of 27.0.0 are read (#696)", async () => {
			await readRows("27.0.0", "27.0.0")(store);
		});
		it("rows of 27.1.0-rc.4 are read (#696)", async () => {
			await readRows("27.1.0-rc.4", "rc.4")(store);
		});
		it("rows of beta 7 are read (#696)", async () => {
			await readRows("27.2.0-beta.7", "beta 7")(store);
		});

		it("a cursor of an earlier version is followed (#696)", async () => {
			for (const version of [
				"27.0.0",
				"27.1.0-rc.4",
				"27.2.0-beta.7",
			] as const) {
				await clockOf(version);
				const { app, inProject, held } = await storeOf(version, store);
				await migrate(app);
				const follow = async (repository: any, cursor: any) => {
					expect(typeof cursor.after).toBe("string");
					expect(cursor.after.length).toBeGreaterThan(0);
					expect(cursor.ids.length).toBeGreaterThan(0);
					const page = await repository.findCursor({
						...cursor.query,
						after: cursor.after,
					});
					expect(page.items.map((item: any) => item.id)).toEqual(cursor.ids);
				};
				expect(held.cursors).toHaveLength(3);
				for (const cursor of held.cursors)
					await follow(app.repositories[cursor.repository], cursor);
				for (const [project, docs] of Object.entries<any>(held.docs ?? {}))
					await inProject(project, (repository) =>
						follow(repository, docs.cursor),
					);
			}
		});

		it("a renamed key with no evolution fails the read (#696)", async () => {
			for (const version of ["27.0.0", "27.2.0-beta.7"] as const) {
				await clockOf(version);
				const read = async (rename: Rename) => {
					const loaded = await storeOf(version, store, rename);
					await migrate(loaded.app, loaded.lock);
					await readAll(loaded, "heading");
				};
				await expect(read({ evolution: false })).rejects.toThrow();
				await read({ evolution: true });
			}
		});
	});
}

for (const store of STORES.filter((each) => !available[each])) {
	it.skip(`stored rows on ${store}: its server is not set (#696)`, () => {});
}
