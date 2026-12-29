// biome-ignore-all lint/suspicious/noExplicitAny: declared per version, so its types are not known here
/**
 * The application of the recorders, declared with the current API: what a
 * project that stored those rows deploys next. It may change when the API
 * does; the fixtures may not.
 */
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	Serial,
	useCaseOf,
} from "@afora/core";
import { drizzleSequencesTable, drizzleTableOf } from "@afora/drizzle";

/**
 * Every recorded version: one folder of `fixtures/` each, and each read by
 * `read.test.ts`.
 */
export const VERSIONS = ["27.0.0", "27.1.0-rc.4", "27.2.0-beta.7"] as const;

export type Version = (typeof VERSIONS)[number];

/** A key of `Post` renamed by a test: with `renamedFrom`, or with nothing. */
export interface Rename {
	readonly evolution: boolean;
}

export function declare(version: Version, rename?: Rename) {
	const beta7 = version === "27.2.0-beta.7";
	const rc4 = version === "27.1.0-rc.4";

	class User extends entityOf(
		blueprintOf((ctx) => ({
			name: ctx.string,
			slug: ctx.slug,
			age: ctx.optional.integer,
			active: ctx.optional.boolean,
			balance: ctx.optional.number,
			tags: ctx.listOf(ctx.string),
			address: ctx.optionalOf(
				blueprintOf((c) => ({ city: c.string, zip: c.optional.string })),
			),
			bornAt: ctx.optional.dateTime,
			phone: ctx.optional.string,
			nickname: ctx.optional.string,
		})),
		{
			name: "User",
			versioned: true,
			change: ["name", "active", "age"],
			sensitive: ["phone"],
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {}

	const title = rename ? "heading" : "title";
	class Post extends entityOf(
		blueprintOf((ctx: any) => ({
			author: User,
			[title]: rename?.evolution
				? ctx.string.with({ renamedFrom: "title" })
				: ctx.string,
			views: ctx.integer,
			...(beta7 && { seq: ctx.sequence() }),
		})) as any,
		{ name: "Post", change: [title, "views"] } as any,
	) {}

	class Ticket extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{ name: "Ticket", id: Serial, unique: ["title"] },
	) {}

	class Voucher extends entityOf(
		blueprintOf((ctx) => ({ code: ctx.string, until: ctx.dateTime })),
		{ name: "Voucher", unique: ["code"], expires: { at: "until" } },
	) {}

	class Note extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text.with({ renamedFrom: "name" }),
			locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
		})),
		{ name: "Note", schemaVersion: 2 },
	) {}

	/** Only beta 7: the legacy entity rc.4 moved, and the scoped one of beta 7. */
	class Imported extends entityOf(
		blueprintOf((ctx) => ({ code: ctx.string, label: ctx.string })),
		{ name: "Imported", unique: ["code"] },
	) {}

	class Doc extends entityOf(
		blueprintOf((ctx) => ({
			projectId: ctx.string,
			number: ctx.sequence({ per: "projectId" }),
			slug: ctx.string,
			title: ctx.string,
			body: ctx.optional.string,
			secret: ctx.string,
			notes: ctx.optionalOf(ctx.listOf(ctx.string)),
		})),
		{ name: "Doc", unique: ["slug"], encrypted: ["secret", "notes"] },
	) {}

	const indexes = {
		byTitle: { where: ["projectId"], startsWith: "title" },
		byNumber: { where: ["projectId"], orderBy: "number" },
	} as const;
	const words = {
		words: { where: [], search: ["title", "body"], language: "english" },
	} as const;
	const byAuthor = { byAuthor: { where: ["author"], orderBy: title } };

	/** The tables of a SQL database; 27.0.0 wrote its own, with these columns. */
	function tables(dialect: "sqlite" | "postgres"): Record<string, any> {
		const table = (entity: object, name: string, options = {}) =>
			drizzleTableOf(entity, { dialect, name, ...options });
		return {
			User: table(User, "users"),
			Post: table(Post, "posts", {
				...(version !== "27.0.0" && { indexes: byAuthor }),
			}),
			Ticket: table(Ticket, "tickets"),
			Voucher: table(Voucher, "vouchers"),
			Note: table(Note, "notes"),
			...(beta7 && {
				Doc: table(Doc, "docs", {
					scope: "projectId",
					text: ["title"],
					indexes: { ...indexes, ...words },
				}),
				afora_sequences: drizzleSequencesTable(dialect),
			}),
		};
	}

	/**
	 * The application over `provider`. `sql` providers assign `Serial` ids and
	 * search; DynamoDB does neither.
	 */
	function application(provider: any, sql: boolean) {
		const Users = repositoryOf({
			entity: User,
			deletion: "soft",
			actions: [
				"create",
				"findById",
				"findByEmail",
				"findBySlug",
				"findMany",
				"findCursor",
				"update",
				"delete",
				"restore",
			],
		});
		const Posts = repositoryOf({
			entity: Post,
			relations: [Users],
			deletion: "soft",
			...(version !== "27.0.0" && { indexes: byAuthor }),
			actions: ["create", "findById", "findMany", "findCursor", "increment"],
		} as any);
		const Tickets = repositoryOf({
			entity: Ticket,
			actions: ["create", "findMany", "findByTitle", "delete"],
		});
		const Vouchers = repositoryOf({
			entity: Voucher,
			actions: ["create", "findMany", "findByCode"],
		});
		const Notes = repositoryOf({
			entity: Note,
			actions: ["create", "findById", "findMany"],
		});
		const Importeds = repositoryOf({
			entity: Imported,
			actions: ["findById", "findByCode", "findMany"],
		});
		const Docs = repositoryOf({
			entity: Doc,
			scope: { key: "projectId", context: "projectId" },
			text: ["title"],
			indexes: (sql ? { ...indexes, ...words } : indexes) as typeof indexes,
			actions: [
				"create",
				"findById",
				"findBySlug",
				"findMany",
				"findCursor",
				"update",
				"delete",
				...(sql ? (["search"] as never[]) : []),
			],
		});
		let work: (docs: any) => Promise<unknown>;
		let given: unknown;
		class InProject extends useCaseOf({
			name: "InProject",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ done: ctx.boolean })),
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			dependencies: { docs: Docs },
		}) {
			override async execute() {
				given = await work(this.dependencies.docs);
				return { done: true };
			}
		}
		/** As the `login` of 27.0.0 and rc.4 was declared, which `refresh` follows. */
		const token = {
			secret: { env: "STORED_JWT_SECRET" },
			issuer: "stored",
			expiresIn: 60 * 60 * 24 * 365 * 30,
			refresh: { expiresIn: 60 * 60 * 24 * 365 * 30 },
		};
		const Accounts = commandOf({
			name: "Accounts",
			useCases: (ctx) => ({
				register: ctx.register(Users),
				login: ctx.login(Users, { token }),
				refresh: ctx.refresh(Users, { token }),
			}),
		});
		const legacy = rc4 && !sql;
		const app = applicationOf({
			name: "stored",
			provider,
			entities: {
				User,
				Post,
				Voucher,
				Note,
				...(sql && { Ticket }),
				...(legacy && { Imported }),
				...(beta7 && { Doc }),
			},
			repositories: {
				Users,
				Posts,
				Vouchers,
				Notes,
				...(sql && { Tickets }),
				...(legacy && { Importeds }),
				...(beta7 && { Docs }),
			},
			useCases: { ...(beta7 && { InProject }) },
			commands: { Accounts },
		} as any) as any;
		/** Runs `run` with the repository of `Doc` inside the project. */
		const inProject = async <Result>(
			projectId: string,
			run: (docs: any) => Promise<Result>,
		): Promise<Result> => {
			work = run;
			await app.useCases.InProject.run({}, { context: { projectId } });
			return given as Result;
		};
		return { app, inProject };
	}

	return { tables, application };
}
