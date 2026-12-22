import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
	serviceOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

// The writes of the email link (#560) rest on the versions the store checks.

class Reader extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email })),
	{ name: "Reader", unique: ["email"] },
) {}
class Link extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Link", versioned: true, plugins: (ctx) => [ctx.emailLink] },
) {}
const Mail = serviceOf<{ send(message: { text: string }): Promise<unknown> }>(
	"mail",
);
process.env.AFORA_LINK_STORE_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

type Provider = ReturnType<typeof drizzleProvider>;

/** An application whose links are in `base`; `between.first` runs right before the next update of a link. */
function build(base: Provider) {
	const between: { first?: (() => Promise<unknown>) | undefined } = {};
	const provider = {
		...base,
		update: async (...args: Parameters<Provider["update"]>) => {
			const { first } = between;
			between.first = undefined;
			await first?.();
			return base.update(...args);
		},
	} as Provider;
	const clock = manualClock("2027-01-01T09:00:00Z");
	const Readers = repositoryOf({
		entity: Reader,
		actions: ["findByEmail", "create"],
	});
	const Links = repositoryOf({
		entity: Link,
		provider,
		actions: ["findByEmail", "findByDigest", "create", "update"],
	});
	const Deliveries = deliveriesOf();
	const texts: string[] = [];
	const SendLink = StdUseCases.context.emailLinkSend(Readers, {
		name: "SendLink",
		links: Links,
		mail: Mail,
		url: "https://app.example/enter",
		signUp: true,
	});
	const App = applicationOf({
		name: "link-store",
		provider: inMemoryProvider(),
		entities: { Reader, Link, Delivery },
		repositories: { Readers, Links, Deliveries },
		useCases: { SendLink },
		commands: {
			Entrance: commandOf({
				name: "Entrance",
				useCases: (ctx) => ({
					start: ctx.emailLinkStart(Readers, { job: "sendLink" }),
					finish: ctx.emailLinkFinish(Readers, {
						links: Links,
						token: { secret: { env: "AFORA_LINK_STORE_SECRET" } },
						create: true,
					}),
				}),
			}),
		},
		services: {
			mail: () => ({
				send: async ({ text }: { text: string }) => void texts.push(text),
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendLink: { run: SendLink } },
		runtime: { clock },
	});
	const { Entrance } = App.commands;
	const start = () => Entrance.run("start", { email: "ana@x.dev" });
	const ask = async () => {
		const { browser } = await start();
		await App.deliveries.drain();
		const token = texts.at(-1)?.match(/#token=([\w-]+)/)?.[1] as string;
		return { browser, token };
	};
	const enter = (link: { browser: string; token: string }) =>
		Entrance.run("finish", link).then(
			() => "in",
			(error: Error) => error.name,
		);
	return { App, between, clock, texts, start, ask, enter };
}

const REFUSED = "UseCaseInvalidCredentials";

async function usedOnce(provider: Provider) {
	const { ask, enter } = build(provider);
	const link = await ask();
	const answers = await Promise.all([1, 2, 3, 4].map(() => enter(link)));
	expect(answers.sort()).toEqual([REFUSED, REFUSED, REFUSED, "in"]);
	expect(await enter(link)).toBe(REFUSED);
}

async function replacedWhileUsed(provider: Provider) {
	const { ask, enter, between, clock } = build(provider);
	const old = await ask();
	clock.advance({ seconds: 1 });
	let newer = old;
	between.first = async () => {
		newer = await ask();
	};
	expect(await enter(old)).toBe(REFUSED);
	expect(newer).not.toBe(old);
	expect(await enter(newer)).toBe("in");
}

async function newestStays(provider: Provider) {
	const { App, ask, start, between, clock, texts } = build(provider);
	await ask();
	clock.advance({ seconds: 1 });
	await start();
	const { Links } = App.repositories;
	between.first = async () => {
		const link = await Links.findByEmail("ana@x.dev");
		if (!link) throw new Error("no link");
		link.change.digest("newer");
		link.change.requestedAt("2027-01-01T09:00:30.000Z");
		await Links.update(link);
	};
	const sent = texts.length;
	expect(await App.deliveries.drain()).toMatchObject({ failed: 0 });
	expect((await Links.findByEmail("ana@x.dev"))?.digest).toBe("newer");
	expect(texts).toHaveLength(sent);
}

const cases = {
	"of several uses at once, one signs in": usedOnce,
	"a link replaced while it is used is refused, and the newer one works":
		replacedWhileUsed,
	"an older request leaves the newer link stored while it ran": newestStays,
};

setDefaultTimeout(30_000);
const clients: PGlite[] = [];
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(() => Promise.all(clients.map((client) => client.close())));

const COLUMNS = `id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text, version integer, email text NOT NULL UNIQUE, digest text NOT NULL UNIQUE, browser text NOT NULL, "requestedAt" text NOT NULL, "expiresAt" text NOT NULL, uses integer NOT NULL`;

const stores = {
	sqlite: async () => {
		const sqlite = new Database(":memory:");
		sqlite.run(`CREATE TABLE link (${COLUMNS})`);
		return drizzleSqlite(sqlite);
	},
	postgres: async () => {
		const client = new PGlite();
		clients.push(client);
		await client.exec(`CREATE TABLE link (${COLUMNS})`);
		return drizzlePglite(client);
	},
} satisfies Record<string, () => Promise<unknown>>;

for (const dialect of ["sqlite", "postgres"] as const) {
	describe(`the email link on ${dialect}`, () => {
		for (const [name, run] of Object.entries(cases)) {
			test(`${name} (#560)`, async () => {
				const db = (await stores[dialect]()) as DrizzleProviderOptions["db"];
				await run(
					drizzleProvider({
						db,
						tables: { Link: drizzleTableOf(Link, { dialect }) },
					}),
				);
			});
		}
	});
}
