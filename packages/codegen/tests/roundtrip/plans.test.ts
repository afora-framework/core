/**
 * Plans, seats and meters of `@afora/payments/plans` declared in an
 * `afora.json` (#658): valid, with no use case written by hand, and the same
 * spec back. What they do is tested in `packages/payments`.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { stages } from "../../../hono/src";
import { formulas } from "../../../payments/src/plans";
import { extractSpec, type Spec, specWarnings, validateSpec } from "../../src";
import { run } from "../project";
import { type Any, buildProject, canonical, cleanProjects } from "./harness";

const tenant = { context: "workspaceId" };
const manage = { scopes: ["billing:manage"], tenant };
const caller = { context: { userId: "subject" } };

const specOf = () =>
	({
		version: 1,
		name: "plans",
		output: { dir: "src/domain" },
		provider: "inMemory",
		delivery: {},
		services: { payments: { import: "../gateway.ts#payments" } },
		entities: {
			Workspace: {
				fields: { name: "text" },
				versioned: true,
				change: ["name"],
				formulas: [
					{
						use: "planned",
						plans: {
							free: { seats: 2, limits: { exports: 5 } },
							pro: {
								price: "price_pro",
								seats: 20,
								limits: { exports: "unlimited" },
								flags: ["reports"],
							},
						},
					},
					"seated",
					{ use: "billable", returnUrl: "https://app.example/billing" },
				],
			},
			Person: { fields: { email: "email" }, unique: ["email"] },
			Member: { fields: {}, versioned: true, plugins: ["teamMember"] },
			Usage: {
				fields: { workspaceId: "string", tenant: "Workspace?" },
				formulas: [
					{
						use: "metered",
						meters: { exports: "month" },
						without: ["meterUse"],
					},
				],
			},
		},
		repositories: {
			Workspaces: {
				entity: "Workspace",
				actions: ["findById", "findBySubscriptionId", "create", "update"],
			},
			People: { entity: "Person", actions: ["findById", "create"] },
			Members: {
				entity: "Member",
				actions: ["findMany", "count", "create", "update", "delete"],
			},
			Usages: {
				entity: "Usage",
				actions: ["findBySlot", "create", "incrementMany"],
				relations: ["Workspaces"],
				scope: { key: "workspaceId", context: "workspaceId" },
			},
		},
		teams: {
			Crew: {
				teams: "Workspaces",
				members: "Members",
				accounts: "People",
				context: "workspaceId",
				roles: {
					owner: ["crew:manage", "billing:manage"],
					reader: [],
				},
				owner: "owner",
				manage: "crew:manage",
			},
		},
		useCases: {
			OpenWorkspace: {
				generic: "teamCreate",
				repository: "Workspaces",
				options: { team: "Crew" },
				access: caller,
				route: { method: "post", path: "/workspaces" },
			},
			CountUse: { generic: "meterUse", repository: "Usages" },
			ExportAll: {
				input: { fields: {} },
				response: { fields: { plan: "string" } },
				context: { fields: { workspaceId: "string" } },
				dependencies: { count: "CountUse", tenants: "Workspaces" },
				errors: ["Forbidden", "UseCaseEntityNotFound", "UseCaseLimitReached"],
				access: { scopes: ["plan:reports"], tenant },
				route: { method: "post", path: "/exports" },
				implementation: {
					steps: [
						{ call: "count", input: { meter: "exports" } },
						{
							find: "tenants.findById",
							args: ["$context.workspaceId"],
							as: "tenant",
						},
						{
							ensure: "exists",
							value: "$tenant",
							error: "UseCaseEntityNotFound",
						},
						{ return: { plan: "$tenant.currentPlan" } },
					],
				},
			},
		},
		commands: {
			Main: {
				transaction: true,
				useCases: { open: "OpenWorkspace", export: "ExportAll" },
				resources: {
					Workspaces: {
						path: "/workspaces",
						actions: [],
						access: {
							subscribe: manage,
							changePlan: manage,
							manageBilling: manage,
							billingEvent: { public: true },
						},
					},
					Usages: { path: "/usage", actions: [], access: manage },
				},
			},
		},
		outputs: {
			Api: {
				commands: ["Main"],
				access: { required: true },
				pipe: [
					{
						sink: "hono",
						options: {
							auth: {
								jwt: { secret: { env: "JWT_SECRET" } },
								team: { repository: "Members" },
							},
							context: { headers: { workspaceId: "x-workspace" } },
							webhooks: {
								"Main.billingEvent": {
									scheme: "standard-webhooks",
									secret: { env: "PAYMENTS_WEBHOOK_SECRET" },
									unknownKeys: "strip",
								},
							},
						},
					},
				],
			},
		},
	}) as unknown as Spec;

describe("plans in an afora.json", () => {
	afterAll(cleanProjects);

	test("the spec is valid, with no warning (#658)", () => {
		const spec = specOf();
		expect(validateSpec(spec, undefined, { stages, formulas } as Any)).toEqual(
			[],
		);
		expect(specWarnings(spec, undefined, { stages, formulas } as Any)).toEqual(
			[],
		);
	});

	test("a scope of a flag that no plan has is warned of, with the nearest (#658)", () => {
		const spec = specOf() as Any;
		spec.useCases.ExportAll.access.scopes = ["plan:report"];
		const [found] = specWarnings(spec, undefined, {
			stages,
			formulas,
		} as Any);
		expect(found?.code).toBe("team_scope_without_role");
		expect(found?.message).toContain('"plan:reports"');
	});

	test("an API key is refused a scope of the plan (SEC-127)", () => {
		const issuesOf = (scopes: string[], planned = true) => {
			const spec = specOf() as Any;
			spec.entities.TeamKey = {
				fields: { workspaceId: "string" },
				versioned: true,
				plugins: ["apiKey"],
			};
			spec.repositories.TeamKeys = {
				entity: "TeamKey",
				scope: { key: "workspaceId", context: "workspaceId" },
				actions: ["create"],
			};
			spec.useCases.NewKey = {
				generic: "apiKeyCreate",
				repository: "TeamKeys",
				options: { scopes },
				access: {
					scopes: ["crew:manage"],
					tenant: { context: "workspaceId" },
				},
			};
			if (!planned) spec.teams = undefined;
			return validateSpec(spec, undefined, { stages, formulas } as Any).filter(
				({ path }) => path.includes("NewKey"),
			);
		};
		expect(issuesOf(["plan:reports", "entries:read"])).toMatchObject([
			{
				path: ["useCases", "NewKey", "options", "scopes"],
				code: "invalid_generic_option",
			},
		]);
		expect(issuesOf(["entries:read"])).toEqual([]);
		expect(issuesOf(["plan:reports"], false)).toEqual([]);
	});

	test("it generates code that type checks and loads, and gives the same spec back (#658)", async () => {
		const spec = specOf();
		(spec as Any).outputs = undefined;
		const { dir, domains } = await buildProject(
			[{ root: ".", spec: JSON.parse(JSON.stringify(spec)) }],
			{ formulas } as Any,
			{
				"src/gateway.ts":
					'import { memoryGateway } from "@afora/payments/testing";\n\nexport const payments = () => memoryGateway();\n',
			},
		);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = domains["."] as Any;
		const extracted = extractSpec(App, {
			formulas,
			outputDir: "src/domain",
			imports: { "services.payments": "../gateway.ts#payments" },
		} as Any);
		expect(canonical(extracted)).toEqual(
			canonical(JSON.parse(JSON.stringify(spec))),
		);
		expect(
			await Bun.file(join(dir, "src/domain/entities.ts")).text(),
		).toContain("@afora/payments/plans");
	}, 180_000);
});
