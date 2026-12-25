import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

// What a caller sees and ends of their sessions (#669) rests on the queries
// the store runs, and a refresh that meets an end on its atomic write.

process.env.AFORA_DRIZZLE_SESSIONS_SECRET =
	"a-secret-of-at-least-thirty-two-characters";
const token = {
	secret: { env: "AFORA_DRIZZLE_SESSIONS_SECRET" },
	refresh: { expiresIn: 3600 },
} as const;

class User extends entityOf(
	blueprintOf(() => ({})),
	{ name: "User", plugins: (ctx) => [ctx.authenticatable] },
) {}
class Device extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "Device",
		plugins: (ctx) => [ctx.session, ctx.sessionDevice],
		expires: { after: { days: 30 } },
	},
) {}

type Provider = ReturnType<typeof drizzleProvider>;
const PASSWORD = "S3nha!forte";
const owner = { key: "subject", context: "userId" } as const;

function build(provider: Provider) {
	const Users = repositoryOf({
		entity: User,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create"],
	});
	const Devices = repositoryOf({
		entity: Device,
		provider,
		actions: [
			"create",
			"findById",
			"increment",
			"delete",
			"findPage",
			"findMany",
		],
	});
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			register: ctx.register(Users),
			login: ctx.login(Users, {
				token,
				sessions: Devices,
				device: { label: "context.agent" },
			}),
			refresh: ctx.refresh(Users, { token, sessions: Devices }),
			list: ctx.sessionList(Devices, { owner }),
			end: ctx.sessionRevoke(Devices, { owner }),
			endAll: ctx.sessionRevokeAll(Devices, { owner }),
		}),
	});
	const join = async (email: string) => {
		const { item } = await Auth.run("register", { email, password: PASSWORD });
		const own = { context: { userId: item.id } };
		const enter = (agent?: string) =>
			Auth.run("login", { email, password: PASSWORD }, { context: { agent } });
		return { own, enter };
	};
	const refreshes = (refreshToken: string) =>
		Auth.run("refresh", { refreshToken }).then(
			() => true,
			(error: Error) => {
				expect(error.name).toBe("UseCaseInvalidCredentials");
				return false;
			},
		);
	return { Auth, Devices, join, refreshes };
}

async function ofTheCaller(provider: Provider) {
	const { Auth, join, refreshes } = build(provider);
	const ana = await join("ana@x.dev");
	const rui = await join("rui@x.dev");
	const phone = await ana.enter("Phone");
	const desk = await ana.enter();
	const his = await rui.enter("Phone");
	const { items, total } = await Auth.run("list", {}, ana.own);
	expect(total).toBe(2);
	const [lost] = items.filter(({ label }) => label === "Phone");
	const id = lost?.id as string;
	expect(
		await Auth.run("end", { id }, rui.own).catch((error: Error) => error.name),
	).toBe("UseCaseEntityNotFound");
	expect(await Auth.run("end", { id }, ana.own)).toEqual({ done: true });
	expect(await refreshes(phone.refreshToken)).toBe(false);
	expect(await refreshes(desk.refreshToken)).toBe(true);
	expect(await Auth.run("endAll", {}, ana.own)).toEqual({ revoked: 1 });
	expect(await refreshes(his.refreshToken)).toBe(true);
	expect((await Auth.run("list", {}, rui.own)).total).toBe(1);
}

/** Many refreshes, and the end of every session, at once: nothing is left that refreshes. */
async function endedInTheMiddle(provider: Provider) {
	const { Auth, Devices, join, refreshes } = build(provider);
	const ana = await join("ana@x.dev");
	const { refreshToken } = await ana.enter();
	const [next] = await Promise.all([
		Auth.run("refresh", { refreshToken }).catch(() => undefined),
		Auth.run("endAll", {}, ana.own),
	]);
	expect(await refreshes(refreshToken)).toBe(false);
	if (next) expect(await refreshes(next.refreshToken)).toBe(false);
	expect(await Devices.findMany()).toHaveLength(0);
}

setDefaultTimeout(30_000);
const clients: PGlite[] = [];
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => Promise.all(clients.map((client) => client.close())));

const TABLE = `CREATE TABLE device (id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, "expiresAt" text, subject text NOT NULL, generation integer NOT NULL, label text, address text)`;
const stores = {
	sqlite: async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(TABLE);
		return drizzleSqlite(sqlite);
	},
	postgres: async () => {
		const client = new PGlite();
		clients.push(client);
		await client.exec(TABLE);
		return drizzlePglite(client);
	},
} satisfies Record<string, () => Promise<unknown>>;

for (const dialect of ["sqlite", "postgres"] as const) {
	describe(`the sessions of a caller on ${dialect}`, () => {
		const providerOf = async () =>
			drizzleProvider({
				db: (await stores[dialect]()) as DrizzleProviderOptions["db"],
				tables: { Device: drizzleTableOf(Device, { dialect }) },
			});
		test("are listed and ended by the caller alone (#669)", async () =>
			ofTheCaller(await providerOf()));
		test("a refresh that meets the end of its session keeps nothing alive (#669)", async () =>
			endedInTheMiddle(await providerOf()));
	});
}
