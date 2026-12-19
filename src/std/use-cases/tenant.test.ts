import { describe, expect, it } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
	StdUseCases,
	UseCaseEntityNotFound,
	UseCaseUnavailable,
} from "../../index";

class Page extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.string })),
	{ name: "Page", unique: ["title"], change: ["title", "projectId"] },
) {}

const scope = { key: "projectId", context: "projectId" } as const;
const pagesOf = () =>
	repositoryOf({
		entity: Page,
		actions: [
			"create",
			"findById",
			"findPage",
			"update",
			"delete",
			"restore",
			"exists",
		],
		deletion: "soft",
		scope,
	});

const as = (projectId: string) => ({ context: { projectId } });

describe("standard use cases of a scoped repository", () => {
	it("take the tenant from the context, never from the input (#352)", async () => {
		const Pages = pagesOf();
		const {
			create,
			get,
			list,
			update,
			delete: remove,
			restore,
		} = StdUseCases.context;
		const Create = create(Pages);
		const Update = update(Pages);
		expect(Object.keys(Create.blueprint.properties)).toEqual(["title"]);
		expect(Object.keys(Update.blueprint.properties)).toEqual(["id", "title"]);
		expect(Object.keys(Create.context.properties)).toEqual(["projectId"]);

		const { item } = await Create.run({ title: "Home" }, as("a"));
		expect(item.projectId).toBe("a");
		await Create.run({ title: "Home" }, as("b"));
		const page = await list(Pages).run({}, as("a"));
		expect([page.total, page.items[0]?.id]).toEqual([1, item.id]);

		const byId = { id: item.id };
		const foreign = [
			get(Pages).run(byId, as("b")),
			Update.run({ ...byId, title: "Mine" }, as("b")),
			remove(Pages).run(byId, as("b")),
			restore(Pages).run(byId, as("b")),
		];
		for (const call of foreign) {
			expect(await call.catch((error: unknown) => error)).toBeInstanceOf(
				UseCaseEntityNotFound,
			);
		}
		await remove(Pages).run(byId, as("a"));
		const restored = await restore(Pages).run(byId, as("a"));
		expect(restored.item.id).toBe(item.id);
	});

	it("a resource runs in the tenant of the command (#352)", async () => {
		const Site = commandOf({
			name: "Site",
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			useCases: resourceOf(pagesOf(), { path: "/pages" }),
		});
		await Site.run("create", { title: "Home" }, as("a"));
		expect((await Site.run("list", {}, as("a"))).total).toBe(1);
		expect((await Site.run("list", {}, as("b"))).total).toBe(0);
	});

	it("refuse options that would set the tenant (#352)", () => {
		const Pages = pagesOf();
		expect(() =>
			StdUseCases.context.create(Pages, { values: { projectId: "b" } }),
		).toThrow(UseCaseUnavailable);
		expect(() =>
			StdUseCases.context.list(Pages, { where: ["projectId"] }),
		).toThrow(UseCaseUnavailable);
	});
});
