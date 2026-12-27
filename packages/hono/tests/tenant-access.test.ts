import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	Password,
	propertyOf,
	repositoryOf,
} from "@afora/core";
import type { Hono } from "hono";
import { Type } from "typebox";
import { hono } from "../src/index";

const secret = { env: "AFORA_HONO_TENANT_SECRET" } as const;
process.env[secret.env] = "a-secret-of-at-least-thirty-two-characters";

/** The scopes of a member in each project, as the entity stores them. */
const Grants = propertyOf({
	name: "Grants",
	schema: Type.Record(Type.String(), Type.Array(Type.String())),
	default: {},
});
class Member extends entityOf(
	blueprintOf(() => ({ projects: Grants })),
	{ plugins: (ctx) => [ctx.authenticatable] },
) {}
class Entry extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.text })),
) {}

describe("hono sink: access per tenant", () => {
	test("login issues the scopes of each tenant in a claim, and the sink reads them (#363)", async () => {
		const provider = inMemoryProvider();
		const Members = repositoryOf({
			entity: Member,
			provider,
			actions: ["findById", "findByEmail", "create"],
		});
		const Entries = repositoryOf({
			entity: Entry,
			provider,
			actions: ["findPage"],
			scope: { key: "projectId", context: "projectId" },
		});
		const tenant = { context: "projectId" } as const;
		const Api = outputOf({
			name: "Api",
			commands: [
				commandOf({
					name: "Newsroom",
					useCases: (ctx) => ({
						login: ctx.login(Members, {
							token: { secret, claims: { projects: "projects" } },
							route: { method: "post", path: "/login" },
						}),
						list: ctx.list(Entries, {
							route: { method: "get", path: "/entries" },
							access: { scopes: ["entries:read"], tenant },
						}),
					}),
				}),
			],
			pipe: [
				hono({
					auth: { jwt: { secret, tenants: "projects" } },
					context: { headers: { projectId: "x-project" } },
				}),
			],
		});
		const app = Api.build() as Hono;
		await Members.create(
			new Member({
				email: "ana@x.dev",
				password: (await Password.hash("S3nha!forte")).value,
				projects: { news: ["entries:read", "entries:write"], docs: [] },
			}),
		);
		const login = (await (
			await app.request("/login", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ email: "ana@x.dev", password: "S3nha!forte" }),
			})
		).json()) as { token: string };
		const list = async (project: string) =>
			(
				await app.request("/entries", {
					headers: {
						authorization: `Bearer ${login.token}`,
						"x-project": project,
					},
				})
			).status;
		expect(await list("news")).toBe(200);
		expect(await list("docs")).toBe(403);
		expect(await list("other")).toBe(403);
	});
});
