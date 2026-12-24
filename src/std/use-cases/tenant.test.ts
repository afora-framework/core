import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
	StdUseCases,
	UseCaseEntityNotFound,
	UseCaseInvalidCredentials,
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

describe("an owner on the key of the scope", () => {
	it("is refused from another context key (#352)", () => {
		const { get } = StdUseCases.context;
		expect(() =>
			get(pagesOf(), { owner: { key: "projectId", context: "userId" } }),
		).toThrow(UseCaseUnavailable);
		expect(() =>
			get(pagesOf(), { owner: { key: "projectId", context: "projectId" } }),
		).not.toThrow();
	});
});

describe("authentication of a scoped repository", () => {
	beforeAll(() => {
		process.env.AFORA_TENANT_SECRET =
			"a-secret-of-at-least-thirty-two-characters";
	});
	afterAll(() => {
		delete process.env.AFORA_TENANT_SECRET;
	});

	class Member extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string })),
		{ name: "Member", plugins: (ctx) => [ctx.authenticatable] },
	) {}
	const token = {
		secret: { env: "AFORA_TENANT_SECRET" },
		issuer: "tests",
		expiresIn: 60,
		refresh: { expiresIn: 3600 },
	};
	const email = "x@example.com";
	const passwords = { a: "S3nha!forteA", b: "S3nha!forteB" };

	const membersOf = () =>
		repositoryOf({
			entity: Member,
			actions: ["findById", "findByEmail", "create", "update"],
			scope,
		});
	const failureOf = async (promise: Promise<unknown>): Promise<unknown> =>
		promise.then(
			() => undefined,
			(error: unknown) => {
				let root = error;
				while (root instanceof Error && root.cause !== undefined) {
					root = root.cause;
				}
				return root;
			},
		);

	function sessionsRepository(scoped: boolean) {
		const actions = ["create", "findById", "increment", "delete"] as const;
		if (!scoped) {
			class Session extends entityOf(
				blueprintOf(() => ({})),
				{ name: "Session", plugins: (ctx) => [ctx.session] },
			) {}
			return repositoryOf({ entity: Session, actions });
		}
		class Session extends entityOf(
			blueprintOf((ctx) => ({ projectId: ctx.string })),
			{ name: "Session", plugins: (ctx) => [ctx.session] },
		) {}
		return repositoryOf({ entity: Session, actions, scope });
	}

	for (const scoped of [true, false]) {
		it(`register, login, refresh and logout stay in the tenant, with ${scoped ? "scoped" : "shared"} sessions (#352)`, async () => {
			const Members = membersOf();
			const sessions = sessionsRepository(scoped);
			const std = StdUseCases.context;
			const Register = std.register(Members);
			const Login = std.login(Members, { token, sessions } as never);
			const Refresh = std.refresh(Members, { token, sessions } as never);
			const Logout = std.logout(Members, { sessions } as never);
			const run = (UseCase: unknown, input: object, tenant: string) =>
				(
					UseCase as {
						run(input: object, options: object): Promise<never>;
					}
				).run(input, as(tenant)) as Promise<{
					refreshToken: string;
					item: { projectId: string };
				}>;

			for (const tenant of ["a", "b"] as const) {
				await run(Register, { email, password: passwords[tenant] }, tenant);
			}
			// Taken in its own tenant.
			expect(
				await failureOf(run(Register, { email, password: passwords.a }, "a")),
			).toBeDefined();
			expect(
				await failureOf(run(Login, { email, password: passwords.a }, "b")),
			).toBeInstanceOf(UseCaseInvalidCredentials);

			const { refreshToken } = await run(
				Login,
				{ email, password: passwords.a },
				"a",
			);
			expect(
				await failureOf(run(Refresh, { refreshToken }, "b")),
			).toBeInstanceOf(UseCaseInvalidCredentials);
			if (scoped) {
				// Another tenant does not see the session, so it cannot end it.
				await run(Logout, { refreshToken }, "b");
				const next = await run(Refresh, { refreshToken }, "a");
				await run(Logout, { refreshToken: next.refreshToken }, "a");
				expect(
					await failureOf(
						run(Refresh, { refreshToken: next.refreshToken }, "a"),
					),
				).toBeInstanceOf(UseCaseInvalidCredentials);
			}
		}, 60_000);
	}

	it("changePassword changes it in the tenant of the call (#352)", async () => {
		const Members = membersOf();
		const std = StdUseCases.context;
		const { item } = (await std
			.register(Members, { as: "item" })
			.run({ email, password: passwords.a }, as("a"))) as {
			item: { id: string };
		};
		const Change = std.changePassword(Members, {
			owner: { key: "id", context: "userId" },
		} as never) as unknown as {
			readonly blueprint: { readonly properties: object };
			run(input: object, options: object): Promise<unknown>;
		};
		expect(Object.keys(Change.blueprint.properties)).not.toContain("projectId");
		const values: Record<string, string> = {
			id: item.id,
			currentPassword: passwords.a,
			password: passwords.b,
		};
		const input = Object.fromEntries(
			Object.keys(Change.blueprint.properties).map((key) => [key, values[key]]),
		);
		const context = (projectId: string) => ({
			context: { projectId, userId: item.id },
		});
		expect(await failureOf(Change.run(input, context("b")))).toBeDefined();
		const Login = std.login(Members) as unknown as {
			run(input: object, options: object): Promise<unknown>;
		};
		await Login.run({ email, password: passwords.a }, as("a"));
		await Change.run(input, context("a"));
		await Login.run({ email, password: passwords.b }, as("a"));
		expect(
			await failureOf(Login.run({ email, password: passwords.a }, as("a"))),
		).toBeInstanceOf(UseCaseInvalidCredentials);
	}, 60_000);
});
