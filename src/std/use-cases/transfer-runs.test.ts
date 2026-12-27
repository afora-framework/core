import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { serviceOf } from "../../core/use-case/service";
import { Delivery, deliveriesOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "../../index";
import type { TransferStorage } from "./transfer";

// #665: what the state of a transfer holds when a job fails, runs twice or
// runs late.

const Storage = serviceOf<TransferStorage>("storage");
const Deliveries = deliveriesOf();

class Folder extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{ name: "Folder", plugins: (ctx) => [ctx.ownable] },
) {}

class Memo extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, folder: Folder })),
	{ name: "Memo" },
) {}

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		slug: ctx.slug,
		email: ctx.optional.email,
	})),
	{
		name: "Post",
		derive: { slug: "title" },
		unique: ["title", "slug", "email"],
		plugins: (ctx) => [ctx.ownable],
	},
) {}

const OWNER = "0198a000-0000-7000-8000-000000000001";
const ADMIN = "0198a000-0000-7000-8000-000000000009";

// The command and the application of the tests are built as data.
type Loose = ReturnType<typeof JSON.parse>;

interface Settings {
	readonly transaction?: boolean;
	readonly inlineRows?: number;
	readonly mode?: "all" | "valid";
	readonly requester?: { readonly context: string };
	readonly importing?: Readonly<Record<string, unknown>>;
	readonly running?: Readonly<Record<string, unknown>>;
	readonly exporting?: Readonly<Record<string, unknown>>;
	readonly exportRunning?: Readonly<Record<string, unknown>>;
	readonly provider?: ReturnType<typeof inMemoryProvider>;
	readonly maxAttempts?: number;
}

/** Flags that make the storage or the store fail once. */
interface Faults {
	/** The command's commit, after the state says done. */
	commit?: boolean;
	putFile?: boolean;
	/** The transfer is read as expired while its file is being stored. */
	expireOnPut?: boolean;
	/** A state the next read of it gives, as one read before another run ended. */
	stale?: Blob | undefined;
}

function setUp(settings: Settings = {}) {
	const faults: Faults = {};
	const memory = settings.provider ?? inMemoryProvider();
	let done = false;
	const provider = new Proxy(memory, {
		get: (target, key, receiver) => {
			const value = Reflect.get(target, key, receiver);
			if (key !== "transaction" || value === undefined) return value;
			return (run: (tx: unknown) => Promise<unknown>) =>
				value.call(target, async (tx: unknown) => {
					const result = await run(tx);
					if (done && faults.commit) {
						faults.commit = false;
						throw new Error("commit refused");
					}
					return result;
				});
		},
	}) as never;
	const files = new Map<string, Blob>();
	const storage: TransferStorage = {
		put: async (key, body) => {
			if (faults.putFile && key.endsWith("/file")) {
				faults.putFile = false;
				throw new Error("the storage refused");
			}
			if (faults.expireOnPut && key.endsWith("/file")) {
				faults.expireOnPut = false;
				const at = key.replace(/file$/, "state.json");
				const state = JSON.parse(await (files.get(at) as Blob).text());
				files.set(
					at,
					new Blob([JSON.stringify({ ...state, status: "expired" })]),
				);
			}
			if (key.endsWith("/state.json")) {
				done = (await body.text()).includes('"status":"done"');
			}
			files.set(key, body);
		},
		get: async (key) => {
			if (faults.stale && key.endsWith("/state.json")) {
				const { stale } = faults;
				faults.stale = undefined;
				return stale;
			}
			return files.get(key);
		},
		delete: async (key) => {
			files.delete(key);
		},
		url: async (key) => `https://files.example/${key}`,
	};
	const Posts = repositoryOf({
		entity: Post,
		provider,
		actions: [
			"create",
			"findById",
			"findByTitle",
			"findBySlug",
			"findByEmail",
			"findPage",
			"findCursor",
			"delete",
		],
	} as never);
	const owner = { context: "userId" };
	const requester = settings.requester;
	const importing = {
		owner,
		requester,
		columns: ["title", "email"],
		mode: settings.mode ?? "all",
		job: "importPosts",
		storage: Storage,
		inlineRows: settings.inlineRows ?? 1,
		...settings.importing,
	};
	const Blog = commandOf({
		name: "Blog",
		transaction: settings.transaction ?? false,
		useCases: (ctx: typeof StdUseCases.context) =>
			({
				create: ctx.create(Posts, { owner, omit: ["email"] } as never),
				export: ctx.export(Posts, {
					owner,
					requester,
					columns: ["title"],
					inlineRows: 1,
					job: "exportPosts",
					storage: Storage,
					...settings.exporting,
				} as never),
				exportRun: ctx.exportRun(Posts, {
					storage: Storage,
					...settings.exportRunning,
				} as never),
				import: ctx.import(Posts, importing as never),
				importRun: ctx.importRun(Posts, {
					...importing,
					...settings.running,
				} as never),
				status: ctx.transferStatus(Posts, {
					owner,
					requester,
					storage: Storage,
				} as never),
			}) as never,
		useCasePlugins: StdUseCases,
	} as never) as never as Loose;
	const maxAttempts = settings.maxAttempts ?? 3;
	const app = applicationOf({
		name: "blog",
		provider,
		entities: { Post, Folder, Delivery },
		repositories: { Posts, Deliveries },
		commands: { Blog },
		services: { storage: () => storage },
		delivery: { repository: Deliveries },
		jobs: {
			exportPosts: { run: "Blog.exportRun", maxAttempts },
			importPosts: {
				run: "Blog.importRun",
				maxAttempts,
				context: { userId: "$input.userId" },
			},
		},
	} as never) as never as Loose;
	const context = {
		userId: OWNER,
		...(requester ? { accountId: ADMIN } : {}),
	};
	const run = (name: string, input: object) =>
		app.commands.Blog.run(name, input, { context });
	const stateOf = async (id: string) =>
		JSON.parse(await (files.get(`transfers/${id}/state.json`) as Blob).text());
	const setState = (id: string, state: object) =>
		files.set(`transfers/${id}/state.json`, new Blob([JSON.stringify(state)]));
	const count = async () =>
		(await app.repositories.Posts.findPage()).total as number;
	/** Runs the jobs, those waiting out a backoff too. */
	const drain = async (times = 1) => {
		for (let at = 0; at < times; at++) {
			await app.deliveries.drain();
			setSystemTime(new Date(Date.now() + 120_000));
		}
	};
	/** Deletes the rows of those titles, as a user does. */
	const remove = async (...titles: string[]) => {
		for (const title of titles) {
			const found = await app.repositories.Posts.findByTitle(title);
			await app.repositories.Posts.delete(found);
		}
	};
	return { app, run, files, faults, stateOf, setState, count, drain, remove };
}

const csv = (...lines: string[]) => `${lines.join("\r\n")}\r\n`;
const later = (seconds: number) =>
	setSystemTime(new Date(Date.now() + seconds * 1000));
const two = csv("title", "a", "b");

afterEach(() => {
	setSystemTime();
});

describe("the state of a transfer (#665)", () => {
	test("a commit that fails after done loses nothing: the run stores the rows again (#665)", async () => {
		const { app, run, faults, count, drain, files } = setUp({
			transaction: true,
		});
		const { id } = await run("import", { content: two });
		faults.commit = true;
		await app.deliveries.drain();
		expect(await count()).toBe(0);
		expect(files.has(`transfers/${id}/input`)).toBe(true);
		expect(await run("status", { id })).toMatchObject({ status: "running" });
		later(120);
		await drain();
		expect(await count()).toBe(2);
		expect(await run("status", { id })).toMatchObject({
			status: "done",
			stored: 2,
		});
	});

	test("the owner and who asked may differ (#665)", async () => {
		const { run, count, drain } = setUp({
			requester: { context: "accountId" },
		});
		const { id } = await run("import", { content: two });
		await drain();
		expect(await count()).toBe(2);
		expect(await run("status", { id })).toMatchObject({ status: "done" });
	});

	test("an export with no filter in its state is never run (#665)", async () => {
		const { run, stateOf, setState, files, drain } = setUp();
		await run("create", { title: "a" });
		await run("create", { title: "b" });
		const { id } = await run("export", {});
		const { where, ...rest } = await stateOf(id);
		expect(where).toBeDefined();
		setState(id, rest);
		await drain();
		expect(files.has(`transfers/${id}/file`)).toBe(false);
	});

	test("a queued state past its time is not run, and reading it removes the file and filters (#665)", async () => {
		const { run, stateOf, files, drain, count } = setUp();
		const imported = await run("import", { content: two });
		expect((await stateOf(imported.id)).expiresAt).toBeString();
		later(90_000);
		await drain();
		expect(await count()).toBe(0);
		expect(await run("status", { id: imported.id })).toMatchObject({
			status: "expired",
		});
		expect(files.has(`transfers/${imported.id}/input`)).toBe(false);
	});

	test("an import that failed for good keeps its file only until it expires (#665)", async () => {
		const { run, stateOf, files, drain } = setUp({
			maxAttempts: 1,
			importing: {
				before: () => {
					throw new Error("no");
				},
			},
		});
		const { id } = await run("import", { content: two });
		await drain();
		expect(await stateOf(id)).toMatchObject({ status: "failed" });
		expect((await stateOf(id)).expiresAt).toBeString();
		later(90_000);
		expect(await run("status", { id })).toMatchObject({ status: "expired" });
		expect(files.has(`transfers/${id}/input`)).toBe(false);
	});

	test("a run that fails after another finished leaves the finished file (#665)", async () => {
		const { app, run, stateOf, files, faults, drain } = setUp();
		await run("create", { title: "a" });
		await run("create", { title: "b" });
		const { id } = await run("export", {});
		const queued = files.get(`transfers/${id}/state.json`) as Blob;
		await drain();
		faults.stale = queued;
		faults.putFile = true;
		await app.jobs.exportPosts.enqueue({ transfer: id });
		await drain();
		expect(await stateOf(id)).toMatchObject({ status: "done" });
		expect((await stateOf(id)).file).toBeDefined();
	});

	test("a run that succeeds after a failed one says no error (#665)", async () => {
		const { run, stateOf, faults, drain } = setUp();
		await run("create", { title: "a" });
		await run("create", { title: "b" });
		const { id } = await run("export", {});
		faults.putFile = true;
		await drain(3);
		const state = await stateOf(id);
		expect(state.status).toBe("done");
		expect(state.error).toBeUndefined();
	});

	test("a run that started before another stored the rows counts them as stored (#665)", async () => {
		const { app, run, files, drain } = setUp({ mode: "valid" });
		const { id } = await run("import", { content: two });
		const queued = files.get(`transfers/${id}/state.json`) as Blob;
		await drain();
		files.set(`transfers/${id}/state.json`, queued);
		await app.jobs.importPosts.enqueue({ transfer: id, userId: OWNER });
		await drain();
		expect(await run("status", { id })).toMatchObject({
			status: "done",
			stored: 2,
			failed: 0,
		});
	});

	test("a pair declared with other options is refused, naming the option (#665)", () => {
		for (const [option, running] of [
			["mode", { mode: "valid" }],
			["columns", { columns: ["title"] }],
			["maxRows", { maxRows: 5 }],
			["before", { before: () => {} }],
			["maxCellLength", { maxCellLength: 5 }],
		] as const) {
			expect(() => setUp({ running })).toThrow(`option ${option}`);
		}
		for (const [option, exportRunning] of [
			["delimiter", { delimiter: ";" }],
			["format", { format: "jsonl" }],
			["orderBy", { orderBy: [{ key: "title" }] }],
		] as const) {
			expect(() => setUp({ exportRunning })).toThrow(`option ${option}`);
		}
	});

	test("a job queued under other options ends as failed (#665)", async () => {
		const { run, stateOf, setState, drain, count } = setUp({ maxAttempts: 1 });
		const { id } = await run("import", { content: two });
		setState(id, { ...(await stateOf(id)), fingerprint: "other" });
		await drain();
		expect(await count()).toBe(0);
		expect(await stateOf(id)).toMatchObject({ status: "failed" });
	});

	test("rows deleted after the status said done do not come back (#665)", async () => {
		const { app, run, files, count, drain, remove } = setUp();
		const { id } = await run("import", { content: two });
		await drain();
		expect(await run("status", { id })).toMatchObject({ status: "done" });
		await remove("a", "b");
		// The delivery was never marked done, and the lease ends.
		await app.jobs.importPosts.enqueue({ transfer: id, userId: OWNER });
		await drain();
		expect(await count()).toBe(0);
		expect(files.has(`transfers/${id}/input`)).toBe(true);
	});

	test("an import whose first rows are deleted is still told as done (#665)", async () => {
		const { run, drain, remove } = setUp();
		const titles = Array.from({ length: 30 }, (_, at) => `t${at}`);
		const { id } = await run("import", { content: csv("title", ...titles) });
		await drain();
		await remove(...titles.slice(0, 20));
		expect(await run("status", { id })).toMatchObject({
			status: "done",
			stored: 30,
		});
	});

	test("a run held past the expiry stores no file (#665)", async () => {
		const { app, run, files, faults, drain } = setUp();
		await run("create", { title: "a" });
		await run("create", { title: "b" });
		const { id } = await run("export", {});
		const queued = files.get(`transfers/${id}/state.json`) as Blob;
		await drain();
		later(4000);
		await run("status", { id });
		faults.stale = queued;
		await app.jobs.exportPosts.enqueue({ transfer: id });
		await drain();
		expect(files.has(`transfers/${id}/file`)).toBe(false);
	});

	test("a file stored as the transfer expires is deleted (#665)", async () => {
		const { run, files, faults, drain } = setUp();
		await run("create", { title: "a" });
		await run("create", { title: "b" });
		const { id } = await run("export", {});
		faults.expireOnPut = true;
		await drain();
		expect(files.has(`transfers/${id}/file`)).toBe(false);
	});

	test("a job whose file is gone ends as failed (#665)", async () => {
		const { run, files, drain } = setUp({ maxAttempts: 1 });
		const { id } = await run("import", { content: two });
		files.delete(`transfers/${id}/input`);
		await drain();
		expect(await run("status", { id })).toMatchObject({ status: "failed" });
	});

	test("an encrypted key orders no exportRun (#665)", () => {
		class Card extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string, pan: ctx.string })),
			{ name: "Card", encrypted: ["pan"] },
		) {}
		const Cards = repositoryOf({ entity: Card, actions: ["findCursor"] });
		expect(() =>
			StdUseCases.context.exportRun(Cards, {
				storage: Storage,
				orderBy: [{ key: "pan" }],
			} as never),
		).toThrow("encrypted");
	});
});

describe("the rows of an import (#665)", () => {
	const inline = (settings: Settings = {}) =>
		setUp({ inlineRows: 100, ...settings });
	const noTransaction = () => {
		const memory = inMemoryProvider();
		return new Proxy(memory, {
			get: (target, key, receiver) =>
				key === "transaction" ? undefined : Reflect.get(target, key, receiver),
		});
	};

	test("without a transaction, all stores nothing for keys that collide once built (#665)", async () => {
		for (const content of [
			csv("title,email", "a,Foo@x.com", "b,foo@x.com"),
			csv("title", "Hello World", "b", "hello world"),
		]) {
			const { run, count } = inline({ provider: noTransaction() });
			expect(await run("import", { content })).toMatchObject({
				stored: 0,
				failed: 1,
			});
			expect(await count()).toBe(0);
		}
	});

	test("in valid, a row the database refuses is an issue with no value of it (#665)", async () => {
		const provider = new Proxy(inMemoryProvider(), {
			get: (target, key, receiver) => {
				if (key === "transaction") return undefined;
				const value = Reflect.get(target, key, receiver);
				if (key !== "insert") return value;
				return async (context: unknown, entity: { title: string }) => {
					if (entity.title === "secretive") {
						throw new Error("query failed", {
							cause: Object.assign(new Error("secretive"), { code: "22021" }),
						});
					}
					return value.call(target, context, entity);
				};
			},
		});
		const { run, count } = inline({ provider, mode: "valid" });
		const report = await run("import", {
			content: csv("title", "a", "secretive", "c"),
		});
		expect(report).toMatchObject({
			stored: 2,
			failed: 1,
			issues: [{ row: 3, message: "the database refused the row" }],
		});
		expect(JSON.stringify(report)).not.toContain("secretive");
		expect(await count()).toBe(2);
	});

	test("a refused relation names its column (#665)", async () => {
		const provider = inMemoryProvider();
		const Folders = repositoryOf({
			entity: Folder,
			provider,
			actions: ["create", "findById"],
		});
		const Memos = repositoryOf({
			entity: Memo,
			provider,
			relations: [Folders],
			actions: ["create"],
		} as never);
		const Imports = StdUseCases.context.import(
			Memos as never,
			{
				columns: ["title", "folderId"],
			} as never,
		);
		expect(
			await (Imports as Loose).run({
				content: csv("title,folderId", `a,${ADMIN}`),
			}),
		).toMatchObject({ issues: [{ row: 2, column: "folderId" }] });
	});

	test("a key of any JSON is no column of a CSV, and is one of JSON Lines (#665)", () => {
		class Blob_ extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string, data: ctx.optional.json })),
			{ name: "Held" },
		) {}
		const Held = repositoryOf({
			entity: Blob_,
			actions: ["create", "findCursor"],
		});
		const columns = ["name", "data"];
		for (const declare of [
			() => StdUseCases.context.import(Held, { columns } as never),
			() => StdUseCases.context.export(Held, { columns } as never),
		]) {
			expect(declare).toThrow('format "jsonl"');
		}
		StdUseCases.context.import(Held, { columns, format: "jsonl" } as never);
		StdUseCases.context.export(Held, { columns, format: "jsonl" } as never);
	});

	test("a refused header is told by its position when a column is sensitive (#665)", async () => {
		class Card extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string, pin: ctx.string })),
			{ name: "Card", sensitive: ["pin"] },
		) {}
		const Cards = repositoryOf({ entity: Card, actions: ["create"] });
		for (const [format, content, told] of [
			["csv", csv("hunter2-secret,name"), "column 1"],
			["jsonl", '{"name":"a","hunter2-secret":1}', "key 2"],
		] as const) {
			const Imports = StdUseCases.context.import(Cards, {
				columns: ["name", "pin"],
				format,
			} as never);
			const answered = await (Imports as Loose)
				.run({ content })
				.then(JSON.stringify, (error: Error) =>
					JSON.stringify([error.message, error]),
				);
			expect(answered).toContain(told);
			expect(answered).not.toContain("hunter2");
		}
	});

	test("before is given the row without the id it is stored under (#665)", async () => {
		const seen: object[] = [];
		const { run, drain } = setUp({
			importing: {
				before: ({ input }: { input: object }) => {
					seen.push(input);
				},
			},
		});
		await run("import", { content: two });
		await drain();
		expect(seen.length).toBeGreaterThan(0);
		expect(seen.some((input) => "importedId" in input)).toBe(false);
	});
});
