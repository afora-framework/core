import { Database } from "bun:sqlite";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	Forbidden,
	inMemoryProvider,
	memoryLogProvider,
	optionalOf,
	outputOf,
	repositoryOf,
	resourceOf,
	StdUseCases,
	serviceOf,
	UseCaseEntityConflict,
	UseCaseLimitReached,
	useCaseOf,
} from "@afora/core";
import {
	compileRoutes,
	type IRepositoryProvider,
	jwtOf,
	sinkOf,
} from "@afora/core/adapters";
import { Delivery, deliveriesOf, teamOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { drizzleProvider, drizzleTableOf } from "@afora/drizzle";
import { SQL } from "bun";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { meterUse, PlanFormulas } from "../src/plans";
import { type MemoryGateway, memoryGateway } from "../src/testing";

const { planned, seated, billable, metered } = PlanFormulas.context;

const secret = "a-secret-of-at-least-thirty-two-characters";
const named = { env: "AFORA_PLANS_TEST_SECRET" } as const;
process.env[named.env] = secret;

const plans = {
	free: { seats: 2, limits: { exports: 2 } },
	pro: {
		price: "price_pro",
		seats: 4,
		limits: { exports: 5, calls: "unlimited" },
		flags: ["reports"],
	},
	small: { price: "price_small", seats: 3, limits: { exports: 0 } },
} as const;

class Workspace extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{
		name: "Workspace",
		versioned: true,
		change: ["name"],
		formulas: [
			planned({ plans } as never),
			seated,
			billable({
				returnUrl: "https://app.test/billing",
				cancelUrl: "https://app.test/plans",
			}),
		],
	},
) {}
class Person extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email })),
	{ name: "Person", unique: ["email"] },
) {}
class Member extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Member", versioned: true, plugins: (ctx) => [ctx.teamMember] },
) {}
class Invitation extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "Invitation",
		versioned: true,
		plugins: (ctx) => [ctx.teamInvitation],
	},
) {}
class Usage extends entityOf(
	blueprintOf((ctx) => ({
		workspaceId: ctx.string,
		tenant: optionalOf(Workspace),
	})),
	{
		name: "Usage",
		formulas: [
			metered({ meters: { exports: "month", calls: "day" } } as never),
		],
	},
) {}

const entities = { Workspace, Person, Member, Invitation, Usage };

const Workspaces = repositoryOf({
	entity: Workspace,
	actions: ["findById", "findBySubscriptionId", "create", "update"],
});
const People = repositoryOf({
	entity: Person,
	actions: ["findById", "create"],
});
const Members = repositoryOf({
	entity: Member,
	actions: ["findMany", "count", "create", "update", "delete"],
});
const Invitations = repositoryOf({
	entity: Invitation,
	actions: ["findById", "findMany", "create", "update", "delete"],
});
const Usages = repositoryOf({
	entity: Usage,
	relations: [Workspaces],
	scope: { key: "workspaceId", context: "workspaceId" },
	actions: ["findBySlot", "create", "incrementMany"],
});
const Crew = teamOf({
	name: "Crew",
	teams: Workspaces,
	members: Members,
	accounts: People,
	invitations: Invitations,
	context: "workspaceId",
	roles: {
		owner: ["crew:manage", "billing:manage", "usage:read"],
		reader: ["usage:read"],
	},
	owner: "owner",
	manage: "crew:manage",
});

type Served = Parameters<typeof compileRoutes>;
const capture = sinkOf<
	{ readonly operations: Served[0]; readonly context: Served[2] },
	{ readonly auth?: unknown }
>({
	name: "capture",
	build: (operations, _options, context) => ({ operations, context }),
});
const AUTH = {
	jwt: { secret: named },
	team: { repository: "Members" },
} as const;

export const repositories = {
	Workspaces,
	People,
	Members,
	Invitations,
	Usages,
};

/** An application with teams that pay, over `provider`. */
export async function plansApp(
	provider: IRepositoryProvider = inMemoryProvider(),
	gateway: MemoryGateway = memoryGateway(),
	/** Where lines are logged, besides nowhere. */
	log = memoryLogProvider(),
) {
	const clock = manualClock("2026-12-30T10:00:00.000Z");
	const caller = { context: { userId: "subject" } } as const;
	const tenant = { context: "workspaceId" } as const;
	const manage = { scopes: ["billing:manage"], tenant };
	const outbox: string[] = [];
	const Deliveries = deliveriesOf();
	const inTenant = blueprintOf((ctx) => ({ workspaceId: ctx.string }));
	const Shown = blueprintOf((ctx) => ({ ok: ctx.boolean }));
	class Report extends useCaseOf({
		name: "Report",
		blueprint: blueprintOf(() => ({})),
		response: Shown,
		context: inTenant,
		route: { method: "get", path: "/report" },
		access: { scopes: ["plan:reports"], tenant },
	}) {
		override async execute() {
			return { ok: true };
		}
	}
	/** Counts first, and then does what it counted, which may fail. */
	const Count = meterUse.make(
		Usages as never,
		{ name: "Count" } as never,
	) as never;
	const Export = useCaseOf({
		name: "Export",
		blueprint: blueprintOf((ctx) => ({ fails: ctx.boolean })),
		response: Shown,
		context: inTenant,
		dependencies: { meter: Count },
		errors: [UseCaseEntityConflict, Forbidden, UseCaseLimitReached],
		access: { scopes: ["usage:read"], tenant },
		route: { method: "post", path: "/export" },
		steps: [
			{ call: "meter", input: { meter: "exports" } },
			{ ensure: { eq: ["$input.fails", false] }, error: UseCaseEntityConflict },
			{ return: { ok: true } },
		],
	} as never);
	const Crews = commandOf({
		name: "Crews",
		transaction: true,
		useCases: (ctx: typeof StdUseCases.context) => ({
			create: ctx.teamCreate(Workspaces, { team: Crew, access: caller }),
			invite: ctx.teamInvite(Workspaces, {
				team: Crew,
				access: caller,
				job: "sendInvite",
			}),
			join: ctx.teamJoin(Workspaces, { team: Crew, access: caller }),
			remove: ctx.teamRemove(Workspaces, { team: Crew, access: caller }),
			rename: ctx.update(Workspaces, { access: { public: true } }),
			report: Report,
			export: Export,
			...(resourceOf(Workspaces, {
				path: "/workspaces",
				actions: [],
				access: {
					subscribe: manage,
					changePlan: manage,
					manageBilling: manage,
					billingEvent: { public: true },
				},
			} as never)(ctx as never) as object),
			...(resourceOf(Usages, {
				path: "/usage",
				actions: [],
				access: {
					usageGet: { scopes: ["usage:read"], tenant },
					meterUse: { scopes: ["usage:read"], tenant },
				},
			} as never)(ctx as never) as object),
		}),
	} as never);
	const Send = StdUseCases.context.teamInviteSend(Workspaces, {
		name: "SendInvite",
		team: Crew,
		mail: serviceOf<{ send(message: { text: string }): Promise<unknown> }>(
			"mail",
		),
		url: "https://app.test/join",
	});
	const App = applicationOf({
		name: "plans",
		provider,
		entities: { ...entities, Delivery },
		repositories: { ...repositories, Deliveries },
		useCases: { SendInvite: Send, Count },
		commands: { Crews },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Crews],
				pipe: [capture({ auth: AUTH })],
			} as never),
		},
		services: {
			payments: () => gateway,
			mail: () => ({
				send: async ({ text }: { text: string }) => {
					outbox.push(/#token=(\S+)/.exec(text)?.[1] as string);
				},
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendInvite: { run: Send } },
		runtime: { clock },
		log: { providers: [log] },
		// biome-ignore lint/suspicious/noExplicitAny: the names are those above
	} as never) as any;
	await App.migrate({ mode: "apply" });
	const run = (
		operation: string,
		input: object = {},
		context: object = {},
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> => App.commands.Crews.run(operation, input, { context });
	const person = async (name: string): Promise<string> =>
		(await App.repositories.People.create({ email: `${name}@example.com` })).id;
	const { operations, context: stage } = App.outputs.Api.build();
	const { routes } = compileRoutes(
		operations,
		{ auth: AUTH, context: { headers: { workspaceId: "x-workspace" } } },
		stage,
		{ source: "test" },
	);
	/** An answer over a sink, as `subject` in the tenant `workspaceId`. */
	const call = async (
		path: string,
		subject: string,
		workspaceId: string,
		body?: object,
		scopes: string[] = [],
	) => {
		const token = await jwtOf({ secret }).sign(
			{ subject, scopes },
			{ expiresIn: 3600 },
		);
		const answer = await routes
			.find((route) => route.path === path)
			?.handle({
				param: () => undefined,
				query: () => ({}),
				header: (name: string) =>
					({
						authorization: `Bearer ${token}`,
						"x-workspace": workspaceId,
						"content-type": "application/json",
					})[name],
				text: () => JSON.stringify(body ?? {}),
			});
		return {
			status: answer?.status,
			body: JSON.parse(answer?.body ?? "null"),
			headers: answer?.headers,
		};
	};
	const rows = App.repositories;
	const tenantOf = async (name: string) => {
		const owner = await person(`owner-${name}`);
		const { item } = await run("create", { name }, { userId: owner });
		return { id: item.id as string, owner };
	};
	const read = (id: string) => rows.Workspaces.findById(id);
	/** Subscribes at the gateway, and gives the subscription and its webhook. */
	const subscribed = async (id: string, plan = "pro") => {
		const { redirectUrl } = await run(
			"subscribe",
			{ plan },
			{ workspaceId: id },
		);
		const subscription = gateway.completeCheckout(
			redirectUrl.split("/").at(-1),
		);
		const event = gateway.raise("subscription.started", subscription.id);
		return { id: subscription.id, event };
	};
	const told = async (...events: object[]) =>
		(await run("billingEvent", JSON.parse(JSON.stringify({ events }))))
			.outcomes;
	return {
		App,
		rows,
		run,
		call,
		person,
		tenantOf,
		read,
		subscribed,
		told,
		gateway,
		clock,
		outbox,
		log,
	};
}

/** What is a store of its own for each test. */
interface TestDatabase {
	readonly name: string;
	make(): Promise<IRepositoryProvider>;
	close(): Promise<void>;
}

const providerOf = (db: never, dialect: "sqlite" | "postgres") =>
	drizzleProvider({
		db,
		tables: {
			WorkspaceRepository: drizzleTableOf(Workspace, { dialect }),
			PersonRepository: drizzleTableOf(Person, { dialect }),
			MemberRepository: drizzleTableOf(Member, { dialect }),
			InvitationRepository: drizzleTableOf(Invitation, { dialect }),
			UsageRepository: drizzleTableOf(Usage, { dialect, scope: "workspaceId" }),
			DeliveryRepository: drizzleTableOf(Delivery, { dialect }),
		},
		migrations: "apply",
		createTables: true,
	} as never);

function sqlite(): TestDatabase {
	const open: Database[] = [];
	return {
		name: "SQLite",
		make: async () => {
			const database = new Database(":memory:");
			open.push(database);
			return providerOf(drizzleSqlite(database) as never, "sqlite");
		},
		close: async () => {
			for (const database of open.splice(0)) database.close();
		},
	};
}

/** A schema of its own for each store, in the server at `url`. */
function postgres(url: string): TestDatabase {
	const open: { client: SQL; schema: string }[] = [];
	let made = 0;
	return {
		name: "Postgres",
		make: async () => {
			made += 1;
			const schema = `afora_plans_${process.pid}_${made}`;
			const client = new SQL(url, {
				max: 10,
				connection: { search_path: schema, lock_timeout: "10s" },
			} as never);
			await client.unsafe(`CREATE SCHEMA ${schema}`);
			open.push({ client, schema });
			return providerOf(drizzlePostgres({ client }) as never, "postgres");
		},
		close: async () => {
			for (const { client, schema } of open.splice(0)) {
				await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
				await client.close();
			}
		},
	};
}

const url = process.env.AFORA_POSTGRES_URL;

/** Memory and SQLite, and Postgres when `AFORA_POSTGRES_URL` names a server. */
export const databases: readonly TestDatabase[] = [
	{
		name: "memory",
		make: async () => inMemoryProvider(),
		close: async () => {},
	},
	sqlite(),
	...(url === undefined ? [] : [postgres(url)]),
];

/** What a call threw; `undefined` for one that ended well. */
export const refusalOf = (call: Promise<unknown>) =>
	call.then(
		() => undefined,
		(error: Error & { details?: Record<string, unknown> }) => error,
	);
