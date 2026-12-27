import { Database } from "bun:sqlite";
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	Key,
	repositoryOf,
} from "@afora/core";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { drizzleProvider } from "./index";

const secret = { env: "AFORA_UNDATED_ACCOUNT_TEST_SECRET" } as const;
process.env[secret.env] = "a-secret-of-at-least-thirty-two-characters";
const token = { secret, refresh: { expiresIn: 86_400 } } as const;
const START = Date.parse("2027-01-01T09:00:00Z");
const ana = { email: "ana@x.dev", password: "S3nha!forte" };

class Account extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Account", id: Key, plugins: (ctx) => [ctx.authenticatable] },
) {}

/** A table of an application that did not always keep when an account was created. */
const account = sqliteTable("account", {
	id: text("id").primaryKey(),
	createdAt: text("created_at"),
	updatedAt: text("updated_at"),
	deletedAt: text("deleted_at"),
	email: text("email").notNull().unique(),
	password: text("password").notNull(),
});

describe("an account stored without a createdAt", () => {
	afterEach(() => {
		setSystemTime();
	});

	function build() {
		setSystemTime(START);
		const client = new Database(":memory:");
		client.run(
			"CREATE TABLE account (id text PRIMARY KEY, created_at text, updated_at text, deleted_at text, email text NOT NULL UNIQUE, password text NOT NULL)",
		);
		const Accounts = repositoryOf({
			entity: Account,
			provider: drizzleProvider({
				db: drizzle({ client }),
				tables: { Account: account },
			}),
			actions: ["findById", "findByEmail", "create"],
		});
		const Auth = commandOf({
			name: "Auth",
			useCases: (ctx) => ({
				register: ctx.register(Accounts),
				login: ctx.login(Accounts, { token }),
				refresh: ctx.refresh(Accounts, { token }),
			}),
		});
		const forget = () => client.run("UPDATE account SET created_at = NULL");
		return { Auth, forget };
	}

	test("SEC-113: goes on refreshing, however long after its login", async () => {
		const { Auth, forget } = build();
		await Auth.run("register", { id: "ana", ...ana });
		forget();
		let { refreshToken } = await Auth.run("login", ana);
		for (const later of [5_000, 60_000, 3_600_000]) {
			setSystemTime(START + later);
			({ refreshToken } = await Auth.run("refresh", { refreshToken }));
		}
		expect(refreshToken).toBeString();
	});

	test("SEC-113: a token that says when its account was created is not of one that does not", async () => {
		const { Auth, forget } = build();
		await Auth.run("register", { id: "ana", ...ana });
		const { refreshToken } = await Auth.run("login", ana);
		forget();
		await expect(Auth.run("refresh", { refreshToken })).rejects.toMatchObject({
			name: "UseCaseInvalidCredentials",
		});
	});
});
