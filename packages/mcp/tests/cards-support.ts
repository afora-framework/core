import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deriveSpec, type Spec, validateSpec } from "@afora/codegen";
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
const BASE = {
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

/**
 * `BASE` with `over` merged in order, as a spec that writes nothing that is
 * derived: a repository something uses lists no `actions`, and an output with
 * no `commands` has none of `BASE` beside it, so what a card leaves out has to
 * be derived for it to be valid.
 */
export function specOf(over: readonly unknown[], base: unknown = BASE): Spec {
	const spec = structuredClone(over.reduce(merge, base)) as {
		repositories: Record<string, { actions?: string[] }>;
		commands: Record<string, unknown>;
		outputs?: Record<string, { commands?: string[] }>;
	};
	const outputs = Object.values(spec.outputs ?? {});
	if (outputs.some(({ commands }) => commands === undefined)) {
		const served = outputs.flatMap(({ commands }) => commands ?? []);
		const own = (base as { commands: Record<string, unknown> }).commands;
		for (const [name, command] of Object.entries(own)) {
			const untouched = Bun.deepEquals(spec.commands[name], command);
			if (untouched && !served.includes(name)) delete spec.commands[name];
		}
	}
	const listed = Object.entries(spec.repositories).map(
		([name, { actions }]) => [name, actions] as const,
	);
	for (const [name] of listed) delete spec.repositories[name]?.actions;
	const derived = deriveSpec(spec as unknown as Spec, {}, CATALOG).spec;
	for (const [name, actions] of listed) {
		const repository = spec.repositories[name];
		if (repository && !derived.repositories?.[name]?.actions && actions) {
			repository.actions = actions;
		}
	}
	return spec as unknown as Spec;
}

/** The cards that go over another one, as their rule says: its fragment comes first. */
const OVER: Readonly<Record<string, string>> = {
	"team-invitations": "team-members",
};

/** The spec the fragment of the card `id` is merged over. */
export function baseOf(id: string, found: readonly Found[]): unknown {
	const under = found.find(({ card }) => card.id === OVER[id]);
	return under === undefined ? BASE : merge(BASE, under.card.fragment);
}

export const issuesOf = (fragment: unknown, base: unknown = BASE) =>
	validateSpec(specOf([fragment], base), {}, CATALOG);
