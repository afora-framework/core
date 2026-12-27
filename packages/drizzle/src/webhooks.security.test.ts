import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { applicationOf, repositoryOf } from "@afora/core";
import {
	WebhookEndpoint,
	webhookEndpointOf,
	webhookEndpointsOf,
	webhookPublisher,
} from "@afora/core/experimental";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { drizzleProvider, drizzleTableOf } from "./index";

const ShopEndpoint = webhookEndpointOf({ tenant: true });

for (const tenant of [false, true]) {
	test(`SEC-119: an endpoint turned off during an event leaves out no other one${tenant ? ", with tenants" : ""}, on SQLite`, async () => {
		const Endpoint = tenant ? ShopEndpoint : WebhookEndpoint;
		const Endpoints = repositoryOf({
			entity: Endpoint,
			actions: ["create", "findById", "findMany", "update"],
		});
		const base = drizzleProvider({
			db: drizzle({ client: new Database(":memory:") }),
			migrations: "apply",
			createTables: true,
			tables: {
				WebhookEndpoint: drizzleTableOf(Endpoint, { dialect: "sqlite" }),
			},
		});
		let between: (() => Promise<unknown>) | undefined;
		const app = applicationOf({
			name: "shop",
			entities: { WebhookEndpoint: Endpoint },
			repositories: { Endpoints },
			provider: {
				...base,
				findMany: async (...args: Parameters<typeof base.findMany>) => {
					const rows = await base.findMany(...args);
					const run = between;
					between = undefined;
					await run?.();
					return rows;
				},
			} as typeof base,
		});
		await app.migrate({ mode: "apply" });
		const { Endpoints: stored } = app.repositories;
		const made: { id: string; url: string }[] = [];
		for (let i = 0; i < 150; i++) {
			made.push(
				(await stored.create({
					url: `https://e${i}.example.com/`,
					topics: ["orders/*"],
					...(tenant ? { tenant: "s1" } : {}),
				} as never)) as never,
			);
		}
		const first = made.toSorted((a, b) => (a.id < b.id ? -1 : 1))[0];
		between = async () => {
			const row = (await stored.findById(first?.id as string)) as InstanceType<
				typeof WebhookEndpoint
			>;
			row.change.active(false);
			await stored.update(row as never);
		};
		const got: string[] = [];
		await webhookPublisher({
			endpoints: webhookEndpointsOf(stored, tenant ? { tenant: "shopId" } : {}),
			fetch: async (url) => {
				got.push(url);
				return new Response(null);
			},
		}).publish("orders/o1", {
			name: "placed",
			command: "Shop",
			operation: "place",
			entity: { id: "o1", shopId: "s1" },
		});

		// Each once; the one turned off may have been read before it was.
		const others = (urls: string[]) =>
			urls.filter((url) => url !== first?.url).toSorted();
		expect(others(got)).toEqual(others(made.map(({ url }) => url)));
	});
}
