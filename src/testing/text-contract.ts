import { InvalidRepositoryQuery } from "../core/repository/exceptions";
import type { ProviderQuery } from "../core/repository/types/query.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
} from "../core/repository/types/repository.interface";
import { blueprintOf } from "../std/blueprint";
import { entityOf } from "../std/entity";
import type { QueryCases } from "./query-contract";

type Row = Record<string, unknown>;

/** An entity whose `name` is searched, in the table of the other cases, and the indexes a store may need. */
function searchedContextOf(): RepositoryContext {
	class Account extends entityOf(
		blueprintOf((ctx) => ({
			email: ctx.string,
			name: ctx.string,
			group: ctx.optional.integer,
		})),
	) {}
	return {
		entity: Account,
		name: "Accounts",
		unique: ["id", "email"],
		indexes: {
			byStart: { where: ["group"], startsWith: "name" },
			byName: { where: ["group"], orderBy: "name" },
		},
		text: ["name"],
		env: {},
	} as unknown as RepositoryContext;
}

const NAMES = [
	"São Paulo",
	"SAO TOMÉ",
	"sa\u0303o joa\u0303o",
	"Straße",
	"100% a_b",
	"100 axb",
	"back\\slash",
	"がく",
	"かく",
	"한글",
	"ΟΔΟΣ",
	"\u{1F600} ok",
];

/** Each text, and the names that start with it and that hold it, regardless of case and accents. */
const FOLDED: readonly (readonly [
	string,
	readonly string[],
	readonly string[],
])[] = [
	["SÃO", NAMES.slice(0, 3), NAMES.slice(0, 3)],
	["joao", [], ["sa\u0303o joa\u0303o"]],
	["STRASSE", ["Straße"], ["Straße"]],
	["100%", ["100% a_b"], ["100% a_b"]],
	["a_b", [], ["100% a_b"]],
	["\\", [], ["back\\slash"]],
	["%", [], ["100% a_b"]],
	["が", ["がく"], ["がく"]],
	["한", ["한글"], ["한글"]],
	["οδός", ["ΟΔΟΣ"], ["ΟΔΟΣ"]],
	["\u{1F600}", ["\u{1F600} ok"], ["\u{1F600} ok"]],
	["zzz", [], []],
];

/** The cases of `startsWith` and `contains` in a `where` (#660). */
export function textCases(kit: QueryCases): void {
	const { expect, it, makeProvider, row, failure } = kit;

	const over = async (provider: IRepositoryProvider) => {
		const context = searchedContextOf();
		const rows = [
			...NAMES.map((name) => row({ name, group: 1 })),
			// Of another group: no search of the first one finds it.
			row({ name: "São Luís", group: 2 }),
		];
		for (const data of rows) await provider.insert(context, data);
		const queryOf = (search: Row, exact = false): ProviderQuery => ({
			where: { group: 1, name: search },
			index: exact ? "byName" : "byStart",
		});
		const names = async (search: Row, exact = false) =>
			(await provider.findMany(context, queryOf(search, exact)))
				.map(({ name }) => name)
				.sort();
		return { context, rows, queryOf, names };
	};
	type Over = Awaited<ReturnType<typeof over>>;

	const searched = (
		operator: "startsWith" | "contains",
		name: string,
		body: (over_: Over, provider: IRepositoryProvider) => Promise<void>,
	) =>
		it(`${name} (#660)`, async () => {
			const provider = await makeProvider();
			// Without its indexes, a store that needs one refuses these queries.
			if (!kit.serves(provider, operator)) return;
			if (provider.capabilities?.indexes === false) return;
			await body(await over(provider), provider);
		});

	/** Whether the table of the cases keeps the folded text of `name`: a search is refused otherwise. */
	const folds = async (
		{ context, queryOf }: Over,
		provider: IRepositoryProvider,
		operator: string,
	): Promise<boolean> => {
		const refused = await failure(
			provider.findMany(context, queryOf({ [operator]: "sao" })),
		);
		if (refused === undefined) return true;
		// Thrown, not asserted: a case that only saw a refusal holds nothing.
		if (!(refused instanceof InvalidRepositoryQuery)) throw refused;
		return false;
	};

	for (const [at, operator] of (
		["startsWith", "contains"] as const
	).entries()) {
		searched(
			operator,
			`${operator} finds a text regardless of case and accents, or refuses`,
			async (made, provider) => {
				if (!(await folds(made, provider, operator))) return;
				for (const [text, ...found] of FOLDED) {
					expect([text, await made.names({ [operator]: text })]).toEqual([
						text,
						[...(found[at] as readonly string[])].sort(),
					]);
				}
				expect(
					await provider.count(
						made.context,
						made.queryOf({ [operator]: "são" }),
					),
				).toBe(3);
			},
		);

		searched(
			operator,
			`${operator} finds what is written after the first search`,
			async (made, provider) => {
				if (!(await folds(made, provider, operator))) return;
				const { context, names, rows } = made;
				await provider.insert(context, row({ name: "SÃO NOVO", group: 1 }));
				expect(await names({ [operator]: "sao n" })).toEqual(["SÃO NOVO"]);
				await provider.update(context, { ...rows[0], name: "Pôrto" } as Row);
				expect(await names({ [operator]: "sao p" })).toEqual([]);
				expect(await names({ [operator]: "PORTO" })).toEqual(["Pôrto"]);
			},
		);

		searched(
			operator,
			`${operator} never gives back what a store keeps to search`,
			async (made, provider) => {
				const [found] = await provider.findMany(made.context, {
					where: { id: made.rows[0]?.id },
				});
				expect(found).toEqual(made.rows[0]);
			},
		);

		searched(
			operator,
			`${operator} with exact compares the text as it is stored`,
			async ({ names }) => {
				const found = async (text: string) =>
					names({ [operator]: text, exact: true }, true);
				expect(await found("São")).toEqual(["São Paulo"]);
				expect(await found("são")).toEqual([]);
				expect(await found("100%")).toEqual(["100% a_b"]);
				expect(await found("back\\")).toEqual(["back\\slash"]);
				expect(await found("\u{1F600}")).toEqual(["\u{1F600} ok"]);
			},
		);
	}
}
