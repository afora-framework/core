import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { validateSpec } from "@afora/codegen";
import { type Card, cardsOf } from "../src/cards";

export const ROOT = resolve(import.meta.dir, "../../..");
/** The sink the cards use: `@afora/hono` supplies it to codegen as a stage. */
export const CATALOG = {
	stages: [
		{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
	],
	providers: [
		{ name: "drizzle", module: "@afora/drizzle", export: "drizzleProvider" },
	],
} as const;
export interface Found {
	readonly page: string;
	readonly card: Card;
}

export function pagesWithCards(): Found[] {
	const found: Found[] = [];
	for (const dir of ["docs", "docs/recipes"]) {
		for (const file of readdirSync(join(ROOT, dir)).sort()) {
			if (!file.endsWith(".md")) continue;
			const page = `${dir}/${file}`;
			for (const card of cardsOf(readFileSync(join(ROOT, page), "utf8"))) {
				found.push({ page, card });
			}
		}
	}
	return found;
}

/**
 * The spec every fragment is merged over: the declarations the cards name but
 * do not declare themselves (a user who can sign in, posts with an author,
 * events with tickets, a repository for each, a command or two).
 */
export const BASE = {
	version: 1,
	name: "blog",
	provider: "inMemory",
	entities: {
		User: {
			fields: { name: "text" },
			plugins: ["authenticatable"],
			change: ["name"],
		},
		Post: {
			fields: { title: "text", slug: "slug", authorId: "id" },
			change: ["title"],
		},
		Event: {
			fields: { title: "text", capacity: "integer", organizerId: "id" },
			change: ["title", "capacity"],
		},
		Ticket: { fields: { eventId: "id", holder: "text" } },
	},
	repositories: {
		Users: {
			entity: "User",
			actions: ["findById", "findByEmail", "create", "update"],
		},
		Posts: {
			entity: "Post",
			actions: [
				"findById",
				"findBySlug",
				"findPage",
				"create",
				"update",
				"delete",
			],
		},
		Events: { entity: "Event", actions: ["findById", "create", "update"] },
		Tickets: { entity: "Ticket", actions: ["findById", "create", "count"] },
	},
	exceptions: {
		EventNotFound: { layer: "use-case", message: "No such event." },
		EventSoldOut: { layer: "use-case", message: "The event is sold out." },
	},
	useCases: {
		ListPosts: { generic: "list", repository: "Posts" },
		BuyTicket: {
			input: { fields: { eventId: "id", holder: "text" } },
			response: { fields: { ticket: "Ticket" } },
			dependencies: { tickets: "Tickets" },
			implementation: {
				steps: [
					{
						build: "Ticket",
						values: { eventId: "$input.eventId", holder: "$input.holder" },
						as: "ticket",
					},
					{ create: "tickets", value: "$ticket", as: "saved" },
					{ return: { ticket: "$saved" } },
				],
			},
		},
	},
	commands: {
		Blog: { useCases: { list: "ListPosts" } },
		TicketCommands: { useCases: { buy: "BuyTicket" } },
	},
};

export const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Objects merge key by key; anything else (a list, a scalar) is replaced. */
export function merge(base: unknown, over: unknown): unknown {
	if (!isObject(base) || !isObject(over)) return over;
	const merged: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(over)) {
		merged[key] = key in base ? merge(base[key], value) : value;
	}
	return merged;
}

export const issuesOf = (fragment: unknown, base: unknown = BASE) =>
	validateSpec(merge(base, fragment), {}, CATALOG);
