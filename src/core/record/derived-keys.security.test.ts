import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	recordOf,
	repositoryOf,
} from "../../index";
import { withholding } from "./derived-keys";

class Seo extends recordOf(
	blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.text })),
	{ derive: { slug: "title" } },
) {}

const Base = entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		slug: ctx.optional.text,
		seo: ctx.optionalOf(Seo),
	})),
	{ name: "Page", derive: { slug: "title" } },
);

/** An entity whose constructor builds another record that derives, before and after its own. */
class Page extends Base {
	readonly after: Seo;
	constructor(value: ConstructorParameters<typeof Base>[0]) {
		super({ ...value, seo: new Seo({ title: value.title }) });
		this.after = new Seo({ title: "after" });
	}
}

describe("SEC-99: a key the use case sets is not derived, whatever the entity builds", () => {
	test("create leaves it absent, and the records inside derive their own", async () => {
		const Pages = repositoryOf({
			entity: Page,
			actions: ["create"],
			provider: inMemoryProvider(),
		});
		const { item } = await commandOf({
			name: "Pages",
			useCases: (ctx) => ({
				create: ctx.create(Pages, {
					computed: ["slug"],
					omit: ["seo"],
					before: ({ input }) => ({ ...input, slug: undefined }),
				}),
			}),
		}).run("create", { title: "given" });
		expect(item.slug).toBeUndefined();
		expect(item.seo?.slug).toBe("given");
	});

	test("it is for the class being built and its build alone", () => {
		const page = withholding(Page, ["slug"], () => new Page({ title: "a" }));
		expect([page.slug, page.seo?.slug, page.after.slug]).toEqual([
			undefined,
			"a",
			"after",
		]);
		expect(new Page({ title: "a" }).slug).toBe("a");
	});

	test("a build that throws leaves nothing behind", () => {
		class Refusing extends Base {
			constructor(value: ConstructorParameters<typeof Base>[0]) {
				if (value.title === "no") throw new Error("refused");
				super(value);
			}
		}
		const build = (title: string) => new Refusing({ title });
		expect(() => withholding(Refusing, ["slug"], () => build("no"))).toThrow(
			"refused",
		);
		expect(() =>
			withholding(Refusing, ["slug"], () => build(1 as never)),
		).toThrow();
		expect(build("yes").slug).toBe("yes");
	});

	test("a subclass is withheld too, and so is a record of the class its constructor builds", () => {
		class Nested extends Base {
			readonly inner: string | undefined;
			constructor(value: ConstructorParameters<typeof Base>[0], deep = true) {
				const inner = deep ? new Nested({ title: "inner" }, false) : undefined;
				super(value);
				this.inner = inner?.slug;
			}
		}
		const nested = withholding(
			Base,
			["slug"],
			() => new Nested({ title: "a" }),
		);
		expect([nested.slug, nested.inner]).toEqual([undefined, undefined]);
	});
});
