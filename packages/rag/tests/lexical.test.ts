import { describe, expect, test } from "bun:test";
import {
	type Chunk,
	type Filter,
	InvalidRetrieval,
	lexicalRanker,
} from "@afora/rag/experimental";
import { lexicalIndexOf } from "../src/lexical";
import { tokenize } from "../src/tokens";

const chunk = (
	id: string,
	name: string,
	text = "",
	more: Partial<Chunk> = {},
): Chunk => ({ id, name, text, kind: "useCase", refs: [], ...more });

const ids = (hits: readonly { id: string }[]) => hits.map((hit) => hit.id);

const search = (chunks: readonly Chunk[], query: string, limit = 10) =>
	ids(lexicalRanker(chunks).rank(query, { limit }));

describe("tokenize", () => {
	test("lower cases and folds accents, of composed and decomposed text (#395)", () => {
		expect(tokenize("Ação")).toEqual(["acao"]);
		expect(tokenize("Ac\u0327a\u0303o")).toEqual(["acao"]);
		expect(tokenize("İstanbul")).toEqual(["istanbul"]);
	});

	test("keeps words of other scripts whole (#395)", () => {
		expect(tokenize("пароль, パスワード, हिन्दी")).toEqual([
			"пароль",
			"パスワード",
			"हिन्दी",
		]);
	});

	test("splits camelCase, snake_case and kebab-case and keeps the whole (#395)", () => {
		for (const written of [
			"CreateUser",
			"createUser",
			"create_user",
			"create-user",
		]) {
			expect(tokenize(written)).toEqual(["createuser", "create", "user"]);
		}
		expect(tokenize("HTTPServer")).toEqual(["httpserver", "http", "server"]);
		expect(tokenize("sha256 v2Api")).toEqual(["sha256", "v2api", "v2", "api"]);
		expect(tokenize("ÉcoleNationale")).toEqual([
			"ecolenationale",
			"ecole",
			"nationale",
		]);
	});

	test("gives no token for a text with no word (#395)", () => {
		expect(tokenize(" -- _ ?! ")).toEqual([]);
	});
});

describe("lexicalRanker", () => {
	const chunks = [
		chunk("mention", "ListOrders", "create user create user before listing"),
		chunk("exact", "CreateUser", "Registers an account."),
		chunk("other", "DeleteInvoice", "Removes an invoice."),
	];

	test("puts the exact name first (#395)", () => {
		expect(search(chunks, "CreateUser")[0]).toBe("exact");
	});

	test("finds CreateUser by 'create user' and by 'CreateUser' (#395)", () => {
		const only = [chunks[1] as Chunk, chunks[2] as Chunk];
		for (const query of ["create user", "CreateUser", "create_user"]) {
			expect(search(only, query)).toEqual(["exact"]);
		}
	});

	test("finds an accented text by a query with no accent (#395)", () => {
		const accented = [chunk("a", "Cadastro", "Validação do usuário.")];
		expect(search(accented, "validacao usuario")).toEqual(["a"]);
		expect(search([chunk("b", "x", "validacao")], "Validação")).toEqual(["b"]);
	});

	test("weighs a rare word above a common one (#395)", () => {
		const corpus = [
			chunk("common", "a", "account one"),
			chunk("rare", "b", "password one"),
			chunk("c", "c", "account two"),
			chunk("d", "d", "account three"),
		];
		expect(search(corpus, "account password")[0]).toBe("rare");
	});

	test("weighs a word of the name above the same word of the text (#395)", () => {
		const corpus = [
			chunk("in-text", "alpha", "password beta"),
			chunk("in-name", "password", "alpha beta"),
		];
		expect(search(corpus, "password")).toEqual(["in-name", "in-text"]);
	});

	test("gives only the chunks that share a word, [] for a query with none (#395)", () => {
		expect(search(chunks, "invoice")).toEqual(["other"]);
		expect(search(chunks, "nothing here")).toEqual([]);
		expect(search(chunks, " -- ")).toEqual([]);
		expect(search([], "invoice")).toEqual([]);
	});

	test("gives positive scores, and is deterministic with ties by id (#395)", () => {
		const same = ["b", "a10", "a2", "B"].map((id) =>
			chunk(id, "Same", "same text"),
		);
		const hits = lexicalRanker(same).rank("same", { limit: 10 });
		expect(ids(hits)).toEqual(["B", "a10", "a2", "b"]);
		expect(hits.every((hit) => hit.score > 0)).toBe(true);
		expect(lexicalRanker(same).rank("same", { limit: 10 })).toEqual(hits);
		expect(
			lexicalRanker([...same].reverse()).rank("same", { limit: 10 }),
		).toEqual(hits);
	});

	test("does not count a word of the query twice (#395)", () => {
		const ranker = lexicalRanker(chunks);
		expect(ranker.rank("invoice invoice", { limit: 1 })).toEqual(
			ranker.rank("invoice", { limit: 1 }),
		);
	});

	test("keeps the last chunk of a repeated id (#395)", () => {
		const twice = [chunk("a", "old"), chunk("a", "new")];
		expect(search(twice, "old")).toEqual([]);
		expect(search(twice, "new")).toEqual(["a"]);
	});

	test("filters by metadata, kind and name before the limit (#395)", () => {
		const many = [
			...Array.from({ length: 100 }, (_, index) =>
				chunk(`near-${index}`, "password", "password password"),
			),
			chunk("far", "Far", "a password in a much longer text of many words", {
				kind: "entity",
				metadata: { entity: "User", tags: ["x", "y"] },
			}),
		];
		const ranker = lexicalRanker(many);
		const filters: Filter[] = [
			{ kind: "entity" },
			{ name: "Far" },
			{ entity: "User" },
			{ tags: "y" },
		];
		for (const filter of filters) {
			expect(ids(ranker.rank("password", { limit: 1, filter }))).toEqual([
				"far",
			]);
		}
		expect(
			ranker.rank("password", { limit: 1, filter: { entity: "Order" } }),
		).toEqual([]);
	});

	test("indexes once: a query visits only the postings of its words (#395)", () => {
		const corpus = Array.from({ length: 5000 }, (_, index) =>
			chunk(`c${index}`, `name${index}`, `shared text group${index % 100}`),
		);
		const index = lexicalIndexOf(corpus);
		for (let query = 0; query < 100; query++) {
			expect(index.rank(`group${query}`, { limit: 5 })).toHaveLength(5);
		}
		// 100 queries of one word each, 50 chunks hold each word
		expect(index.visited()).toBe(100 * 50);
	});
});

test("rank refuses a limit that is not a positive integer (#404)", () => {
	const ranker = lexicalRanker([]);
	for (const limit of [-1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
		expect(() => ranker.rank("query", { limit })).toThrow(InvalidRetrieval);
	}
	expect(ranker.rank("query", { limit: 5000 })).toEqual([]);
});
