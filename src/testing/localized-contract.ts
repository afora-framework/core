import { Type } from "typebox";
import { blueprintBuilderOf } from "../core/blueprint/blueprint";
import { propertyOf } from "../core/property/property";
import { InvalidRepositoryQuery } from "../core/repository/exceptions";
import { repositoryOf } from "../core/repository/repository";
import type { ProviderQuery } from "../core/repository/types/query.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
} from "../core/repository/types/repository.interface";
import { Std } from "../std/blueprint-plugin";
import { entityOf } from "../std/entity";
import { localizedPluginOf } from "../std/localized";
import type { QueryCases } from "./query-contract";

type Row = Record<string, unknown>;

const I18n = localizedPluginOf({ default: "pt", others: ["en", "pt-BR"] });
const localizedBlueprintOf = blueprintBuilderOf(Std, I18n);

/** A text of a bound length, which every store can order by. */
const Title = propertyOf({
	name: "title",
	schema: Type.String({ maxLength: 40 }),
	default: "title",
});

/** An entity with a localized text and a localized number, in a table of its own. */
class ContractLocalized extends entityOf(
	localizedBlueprintOf((ctx) => ({
		group: ctx.integer,
		title: ctx.optionalOf(ctx.localizedOf(Title)),
		rank: ctx.optionalOf(ctx.localizedOf(ctx.integer)),
	})),
	{ name: "LocalizedAccounts" },
) {}

/** The context of its repository, with the index of each case. */
const localizedContext = (): RepositoryContext =>
	({
		entity: ContractLocalized,
		name: "LocalizedAccounts",
		unique: ["id"],
		indexes: {
			byTitle: { where: ["group"], orderBy: "title.en" },
			byRank: { where: ["group"], orderBy: "rank.en" },
			byName: { where: ["title.pt"] },
		},
		env: {},
	}) as unknown as RepositoryContext;

const ids = (rows: readonly Row[]) => rows.map(({ id }) => id);

/** Whether it serves no operator at all, having no index to read one by. */
const unindexed = ({ capabilities }: IRepositoryProvider): boolean =>
	capabilities?.indexedOperators === true && capabilities.indexes === false;

/** The cases of a `where` and an order over one language of a localized field (#677). */
export function localizedCases(
	kit: Pick<
		QueryCases,
		"expect" | "it" | "makeProvider" | "row" | "serves" | "keyset" | "failure"
	>,
): void {
	const { expect, it, makeProvider, row, serves, keyset } = kit;

	/** Rows of group 1: two with English, one without it, one without a title. */
	const titled = async () => {
		const provider = await makeProvider();
		const context = localizedContext();
		const rows = [
			{ title: { pt: "Beta", en: "b" }, rank: { pt: 1, en: 10 } },
			{
				title: { pt: "Alfa", en: 'a "quoted" o\'one' },
				rank: { pt: 2, en: 9 },
			},
			{ title: { pt: "Gama" }, rank: { pt: 3 } },
			{},
		].map((data): Row => ({ id: row().id, group: 1, ...data }));
		for (const data of rows) await provider.insert(context, data);
		const [beta, alfa, gama, bare] = ids(rows);
		const find = async (
			where: Row,
			rest: ProviderQuery = {},
		): Promise<unknown[]> =>
			ids(
				await provider.findMany(context, {
					orderBy: [{ key: "id" }],
					...rest,
					where: { group: 1, ...where },
				}),
			);
		return { provider, context, find, beta, alfa, gama, bare };
	};

	it("matches one language by equality and in (#677)", async () => {
		const { find, beta, alfa, gama } = await titled();
		expect(await find({ "title.pt": "Alfa" })).toEqual([alfa]);
		expect(await find({ "title.en": "b" })).toEqual([beta]);
		expect(await find({ "title.pt": { in: ["Beta", "Gama"] } })).toEqual(
			[beta, gama].sort(),
		);
		expect(await find({ "rank.en": 9 })).toEqual([alfa]);
		expect(await find({ "rank.pt": { in: [1, 3] } })).toEqual(
			[beta, gama].sort(),
		);
		expect(await find({ "title.pt-BR": "Alfa" })).toEqual([]);
	});

	it("binds a value with quotes as a value (#677)", async () => {
		const { find, alfa } = await titled();
		expect(await find({ "title.en": 'a "quoted" o\'one' })).toEqual([alfa]);
		expect(await find({ "title.en": "' OR 1=1 --" })).toEqual([]);
	});

	it("matches a missing language with no condition (#677)", async () => {
		const { find } = await titled();
		expect(await find({ "title.en": null })).toEqual([]);
	});

	it("leaves a missing language out under not (#677)", async () => {
		const { find, provider } = await titled();
		if (!serves(provider, "not") || unindexed(provider)) return;
		const rest = { index: "byTitle", orderBy: [{ key: "title.en" }] };
		expect((await find({ "title.en": { not: "b" } }, rest)).length).toBe(1);
	});

	/** A store may serve a range by an index alone. */
	const through = (index: string, key: string): ProviderQuery => ({
		index,
		orderBy: [{ key }, { key: "id" }],
	});

	it("compares ranges of one language (#677)", async () => {
		const { find, provider, alfa, beta } = await titled();
		if (unindexed(provider) || !serves(provider, "gt")) return;
		expect(
			await find({ "title.en": { gt: "a" } }, through("byTitle", "title.en")),
		).toEqual([alfa, beta]);
		expect(
			await find({ "rank.en": { gte: 10 } }, through("byRank", "rank.en")),
		).toEqual([beta]);
	});

	it("matches the start of one language (#677)", async () => {
		const { find, provider, alfa } = await titled();
		if (unindexed(provider) || !serves(provider, "startsWith")) return;
		expect(
			await find(
				{ "title.en": { startsWith: 'a "', exact: true } },
				through("byTitle", "title.en"),
			),
		).toEqual([alfa]);
	});

	it("matches a part of one language (#677)", async () => {
		const { find, provider, gama } = await titled();
		if (unindexed(provider) || !serves(provider, "contains")) return;
		expect(await find({ "title.pt": { contains: "am", exact: true } })).toEqual(
			[gama],
		);
	});

	it("orders by one language, a missing one first ascending (#677)", async () => {
		const { find, alfa, beta, gama, bare } = await titled();
		for (const index of [undefined, "byTitle"]) {
			const order = (direction: "asc" | "desc"): ProviderQuery => ({
				...(index === undefined ? {} : { index }),
				orderBy: [
					{ key: "title.en", direction },
					{ key: "id", direction },
				],
			});
			expect(await find({}, order("asc"))).toEqual([
				...[gama, bare].sort(),
				alfa,
				beta,
			]);
			expect(await find({}, order("desc"))).toEqual([
				beta,
				alfa,
				...[gama, bare].sort().reverse(),
			]);
		}
		expect(
			await find({}, { orderBy: [{ key: "rank.en" }, { key: "id" }] }),
		).toEqual([...[gama, bare].sort(), alfa, beta]);
	});

	it("reads by cursor in the order of one language (#677)", async () => {
		const { find, provider, alfa, beta, gama, bare } = await titled();
		if (!keyset(provider)) return;
		for (const direction of ["asc", "desc"] as const) {
			const orderBy = [
				{ key: "title.en", direction },
				{ key: "id", direction },
			] as const;
			const expected = [...[gama, bare].sort(), alfa, beta];
			if (direction === "desc") expected.reverse();
			const given: Record<string, unknown> = {
				[String(alfa)]: 'a "quoted" o\'one',
				[String(beta)]: "b",
			};
			for (const [at, id] of expected.entries()) {
				expect(
					await find(
						{},
						{
							orderBy,
							index: "byTitle",
							limit: 1,
							after: [given[String(id)], id],
						},
					),
				).toEqual(expected.slice(at + 1, at + 2));
			}
		}
	});

	it("follows an update of one language (#677)", async () => {
		const { find, provider, context, alfa } = await titled();
		const stored = async () =>
			(await provider.findOne(context, { where: { id: alfa } })) as Row;
		await provider.update(context, {
			...(await stored()),
			title: { pt: "Delta", en: "d" },
		});
		const read = (title: string) =>
			find(
				{ "title.en": title },
				{ index: "byTitle", orderBy: [{ key: "title.en" }] },
			);
		expect(await read("d")).toEqual([alfa]);
		expect(await find({ "title.pt": "Delta" }, { index: "byName" })).toEqual([
			alfa,
		]);
		// A flat copy of a language is never part of the row.
		expect(Object.keys(await stored()).includes("title.en")).toBe(false);
	});

	it("follows a patch of one language (#677)", async () => {
		const { find, provider, context, alfa } = await titled();
		if (provider.patch === undefined) return;
		const read = (title: string) =>
			find(
				{ "title.en": title },
				{ index: "byTitle", orderBy: [{ key: "title.en" }] },
			);
		const stored = await provider.findOne(context, { where: { id: alfa } });
		await provider.update(context, {
			...(stored as Row),
			title: { pt: "Delta", en: "d" },
		});
		await provider.patch(
			context,
			String(alfa),
			{ title: { pt: "Eta", en: "e" } },
			{ where: { "title.en": "d" } },
		);
		expect(await read("e")).toEqual([alfa]);
		expect(await read("d")).toEqual([]);
		expect(
			await provider.patch(
				context,
				String(alfa),
				{ group: 2 },
				{ where: { "title.en": "d" } },
			),
		).toBe(undefined);
		expect(
			(await provider.patch(
				context,
				String(alfa),
				{ group: 2 },
				{ absent: ["title.pt-BR"] },
			)) === undefined,
		).toBe(false);
	});

	it("refuses an undeclared language, naming the declared ones (#677)", async () => {
		const Accounts = repositoryOf({
			entity: ContractLocalized,
			provider: await makeProvider(),
			actions: ["findMany"],
		});
		const error = await kit.failure(
			Accounts.findMany({ where: { "title.fr": "x" } as never }),
		);
		expect(error instanceof InvalidRepositoryQuery).toBe(true);
		expect(
			String(
				(error as InstanceType<typeof InvalidRepositoryQuery>).details?.reason,
			),
		).toBe('"fr" is not a language of "title": pt, en, pt-BR.');
	});
}
