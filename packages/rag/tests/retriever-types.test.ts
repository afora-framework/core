/** What the compiler says of `retrieverOf`: the entity of its repository, and its keys as filters. */
import { expect, test } from "bun:test";
import { blueprintOf, entityOf, repositoryOf, useCaseOf } from "@afora/core";
import { RagFormulas, retrieverOf } from "@afora/rag/domain";

const { retrievable } = RagFormulas.context;

class Note extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		status: ctx.text,
		stars: ctx.number,
	})),
	{
		name: "Note",
		formulas: [retrievable({ text: ["title"], filters: ["status"] })],
	},
) {}

const Notes = repositoryOf({ entity: Note, actions: ["findById"] });
const Find = retrieverOf(Notes, { access: { public: true } });

class Ask extends useCaseOf({
	name: "Ask",
	blueprint: blueprintOf((ctx) => ({ query: ctx.string })),
	response: blueprintOf((ctx) => ({ titles: ctx.list.string })),
	dependencies: { notes: Find },
}) {
	async execute() {
		const { items } = await this.dependencies.notes({
			query: this.input.query,
			filters: { status: "live", stars: 5 },
		});
		return { titles: items.map((item) => item.entity.title) };
	}
}

test("types items as the entity and filters as its keys (#402)", () => {
	const wrong = async (ask: Ask) => {
		const notes = ask.dependencies.notes;
		// @ts-expect-error not a key of Note
		await notes({ query: "x", filters: { colour: "red" } });
		// @ts-expect-error status is a string
		await notes({ query: "x", filters: { status: 1 } });
		// @ts-expect-error the index keeps it
		await notes({ query: "x", filters: { owner: "ana" } });
		const { items } = await notes({ query: "x" });
		// @ts-expect-error not a key of Note
		items[0]?.entity.colour;
		const score: number | undefined = items[0]?.score;
		return score;
	};
	expect(typeof wrong).toBe("function");
	expect(typeof Ask).toBe("function");
	const Writes = repositoryOf({ entity: Note, actions: ["create"] });
	// @ts-expect-error a repository without findById
	const bad = () => retrieverOf(Writes, { access: { public: true } });
	expect(typeof bad).toBe("function");
});
