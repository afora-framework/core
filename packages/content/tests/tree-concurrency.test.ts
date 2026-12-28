import { afterAll, describe, expect, test } from "bun:test";
import { wrapProvider } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { statusOf } from "@afora/core/adapters";
import { refusalOf } from "./content.fixtures";
import { databases, type TestDatabase } from "./stores.fixtures";
import { brokenIn, type Site, siteOf, under } from "./tree.fixtures";

const ROUNDS = 20;

async function opened(
	database: TestDatabase,
	wrap: (provider: IRepositoryProvider) => IRepositoryProvider = (it) => it,
) {
	const site = siteOf(wrap(await database.make()));
	await site.App.migrate({ mode: "apply" });
	return site;
}

/** The status of each of two or more calls made at once: 200 for one that ended well. */
const atOnce = (...calls: Promise<unknown>[]): Promise<number[]> =>
	Promise.all(
		calls.map(async (call) => {
			const error = await refusalOf(call);
			return error === undefined ? 200 : statusOf(error);
		}),
	);

const move = (site: Site, id: string, parent: string) =>
	site.run("move", { id, parent });

const get = async (site: Site, id: string) =>
	(await site.run("get", { id })).item;

for (const database of databases) {
	describe(`the tree under calls at once on ${database.name}`, () => {
		afterAll(() => database.close());

		test("two pages moved to one path at once: one gets it (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const first = await site.page(`first${round}`);
				const second = await site.page(`second${round}`);
				const into = await site.page(`into${round}`);
				const one = await under(site, "same", first);
				const other = await under(site, "same", second);
				const statuses = await atOnce(
					move(site, one, into),
					move(site, other, into),
				);
				expect(statuses.sort()).toEqual([200, 409]);
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 60_000);

		test("two moves crossed, each page under the other: one is refused (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const a = await site.page(`a${round}`);
				const b = await site.page(`b${round}`);
				await under(site, "kid", a);
				await under(site, "kid", b);
				const statuses = await atOnce(move(site, a, b), move(site, b, a));
				expect(statuses.sort()).toEqual([200, 409]);
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 60_000);

		test("three moves that would make a ring never do (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const a = await site.page(`a${round}`);
				const b = await site.page(`b${round}`);
				const c = await site.page(`c${round}`);
				const statuses = await atOnce(
					move(site, a, b),
					move(site, b, c),
					move(site, c, a),
				);
				expect(statuses).toContain(409);
				expect(statuses).toContain(200);
				expect(statuses.every((each) => each === 200 || each === 409)).toBe(
					true,
				);
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 60_000);

		test("a move while its siblings are reordered loses no page (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const from = await site.page(`from${round}`);
				const to = await site.page(`to${round}`);
				const x = await under(site, "x", from);
				const y = await under(site, "y", from);
				const z = await under(site, "z", from);
				await under(site, "deep", x);
				const [moved, reordered] = await atOnce(
					move(site, x, to),
					site.run("reorder", { parent: from, ids: [z, y, x] }),
				);
				expect([200, 409]).toContain(moved as number);
				expect([200, 409]).toContain(reordered as number);
				expect((await get(site, x)).parent).toBe(moved === 200 ? to : from);
				if (reordered === 200) {
					expect((await get(site, z)).position).toBe(0);
				}
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 60_000);

		test("a move of a subtree while a page leaves it, or arrives in it, keeps every path (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const top = await site.page(`top${round}`);
				const to = await site.page(`to${round}`);
				const out = await site.page(`out${round}`);
				const incoming = await site.page(`incoming${round}`);
				const mid = await under(site, "mid", top);
				const low = await under(site, "low", mid);
				const leaf = await under(site, "leaf", low);
				const statuses = await atOnce(
					move(site, mid, to),
					move(site, low, out),
					move(site, incoming, mid),
				);
				expect(statuses.every((each) => each === 200 || each === 409)).toBe(
					true,
				);
				expect((await get(site, mid)).parent).toBe(
					statuses[0] === 200 ? to : top,
				);
				expect((await get(site, low)).parent).toBe(
					statuses[1] === 200 ? out : mid,
				);
				expect((await get(site, incoming)).parent).toBe(
					statuses[2] === 200 ? mid : undefined,
				);
				expect((await get(site, leaf)).parent).toBe(low);
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 120_000);

		test("an update of a page while the page above it moves never writes an old path back (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const top = await site.page(`top${round}`);
				const to = await site.page(`to${round}`);
				const low = await under(site, "low", top);
				const [moved, updated] = await atOnce(
					move(site, top, to),
					site.run("update", { id: low, title: "Edited" }),
				);
				expect([200, 409]).toContain(moved as number);
				expect([200, 409]).toContain(updated as number);
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 60_000);
	});
}

/**
 * Two calls that have both read the tree before either holds a row: the first
 * locked read of each waits for the other's. Only for a database that runs two
 * transactions at once.
 */
const meeting = (provider: IRepositoryProvider) => {
	let waiting: (() => void) | undefined;
	let armed = false;
	const wrapped = wrapProvider(provider, {
		around: async ({ operation, args }, next) => {
			const locked =
				operation === "findOne" &&
				(args[0] as { lock?: boolean }).lock === true;
			if (armed && locked) {
				if (waiting === undefined) {
					await new Promise<void>((resolve) => {
						waiting = resolve;
					});
				} else {
					armed = false;
					waiting();
				}
			}
			return next();
		},
	});
	const arm = () => {
		waiting = undefined;
		armed = true;
	};
	return { wrapped, arm };
};

for (const database of databases.filter(({ name }) => name === "Postgres")) {
	describe("moves that both planned before either held a row, on Postgres", () => {
		afterAll(() => database.close());

		/** A site, and `meet`, after which the next two calls read before either locks. */
		async function raced() {
			let arm = () => {};
			const site = await opened(database, (provider) => {
				const made = meeting(provider);
				arm = made.arm;
				return made.wrapped;
			});
			return { site, meet: () => arm() };
		}

		test("crossed: one is refused (#657)", async () => {
			const { site, meet } = await raced();
			for (let round = 0; round < ROUNDS; round++) {
				const a = await site.page(`a${round}`);
				const b = await site.page(`b${round}`);
				meet();
				const statuses = await atOnce(move(site, a, b), move(site, b, a));
				expect(statuses.sort()).toEqual([200, 409]);
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 60_000);

		test("a subtree and a page of it: both end well or one is refused, with every path right (#657)", async () => {
			const { site, meet } = await raced();
			for (let round = 0; round < ROUNDS; round++) {
				const top = await site.page(`top${round}`);
				const to = await site.page(`to${round}`);
				const out = await site.page(`out${round}`);
				const mid = await under(site, "mid", top);
				const low = await under(site, "low", mid);
				await under(site, "leaf", low);
				meet();
				const statuses = await atOnce(
					move(site, mid, to),
					move(site, low, out),
				);
				// The page leaving first refuses the other; the subtree moving first
				// does not: the page is then moved from where it now is.
				expect(statuses).toContain(200);
				expect(statuses.every((each) => each === 200 || each === 409)).toBe(
					true,
				);
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 60_000);

		test("a page arrives in a subtree being moved: it is not left behind (#657)", async () => {
			const { site, meet } = await raced();
			for (let round = 0; round < ROUNDS; round++) {
				const top = await site.page(`top${round}`);
				const to = await site.page(`to${round}`);
				const incoming = await site.page(`incoming${round}`);
				const mid = await under(site, "mid", top);
				const low = await under(site, "low", mid);
				meet();
				const statuses = await atOnce(
					move(site, mid, to),
					move(site, incoming, low),
				);
				expect(statuses.sort()).toEqual([200, 409]);
			}
			expect(await brokenIn(site)).toEqual([]);
		}, 60_000);

		test("a page created and put under a branch while the branch moves ends where its parent ends (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const branch = await site.page(`branch${round}`);
				const into = await site.page(`into${round}`);
				const add = async () =>
					move(site, await site.page(`new${round}`), branch);
				const statuses = await atOnce(add(), move(site, branch, into));
				expect(
					statuses.every((status) => status === 200 || status === 409),
				).toBe(true);
				expect(await brokenIn(site)).toEqual([]);
			}
		}, 60_000);

		test("a page added under a branch while the branch moves ends where its parent ends (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const branch = await site.page(`added${round}`);
				const into = await site.page(`target${round}`);
				const statuses = await atOnce(
					site.run("addPage", { slug: "leaf", title: "t", parent: branch }),
					move(site, branch, into),
				);
				expect(
					statuses.every((status) => status === 200 || status === 409),
				).toBe(true);
				expect(await brokenIn(site)).toEqual([]);
			}
		}, 60_000);

		test("a page removed while another is moved under it: one of the two is refused (#657)", async () => {
			const site = await opened(database);
			for (let round = 0; round < ROUNDS; round++) {
				const parent = await site.page(`parent${round}`);
				const child = await site.page(`child${round}`);
				const statuses = await atOnce(
					site.run("removePage", { id: parent }),
					move(site, child, parent),
				);
				expect(statuses.filter((status) => status === 200).length).toBe(1);
				expect(await brokenIn(site)).toEqual([]);
			}
		}, 60_000);
	});
}
