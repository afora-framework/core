import { describe, expect, test } from "bun:test";
import { blueprintOf, entityOf, repositoryOf } from "../../index";
import { StdUseCases } from ".";

const { context: ctx } = StdUseCases;

class Note extends entityOf(
	blueprintOf((ctx) => ({
		ownerId: ctx.id,
		body: ctx.string,
		title: ctx.string,
	})),
	{ name: "Note", encrypted: ["ownerId", "body"] },
) {}
const Notes = repositoryOf({
	entity: Note,
	actions: ["findPage", "findById", "delete", "restore", "exists"],
	deletion: "soft",
});
const owner = { context: "userId" };

describe("an encrypted key in the options of a standard use case", () => {
	test("list refuses to order by one, and one that says who owns the entity (#197)", () => {
		expect(() =>
			ctx.list(Notes, {
				orderBy: [{ key: "body", direction: "asc" }],
			} as never),
		).toThrow('orderBy.key "body" is encrypted: the store cannot read it');
		expect(() => ctx.list(Notes, { owner })).toThrow(
			'owner.key "ownerId" is encrypted: the store cannot read it',
		);
		expect(() =>
			ctx.list(Notes, { orderBy: [{ key: "title", direction: "asc" }] }),
		).not.toThrow();
	});

	test("restore refuses it too, and get, which compares the entity it loaded, does not (#197)", () => {
		expect(() => ctx.restore(Notes, { owner })).toThrow(
			'owner.key "ownerId" is encrypted: the store cannot read it',
		);
		expect(() => ctx.get(Notes, { owner })).not.toThrow();
	});

	test("the use cases of the sessions need to match the subject (#197)", () => {
		class Session extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Session",
				plugins: (ctx) => [ctx.session],
				expires: { after: { days: 30 } },
				encrypted: ["subject"],
			},
		) {}
		const Sessions = repositoryOf({
			entity: Session,
			actions: ["findPage", "findById"],
		});
		expect(() =>
			ctx.sessionList(Sessions, {
				owner: { key: "subject", context: "userId" },
			}),
		).toThrow('the key "subject" is encrypted: the store cannot read it');
	});
});
