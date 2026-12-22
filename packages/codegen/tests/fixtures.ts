import type { ResolvedSpec, Spec } from "../src/spec/types";

/** The README quick start: a record with a sensitive password and a unique email. */
export const quickstartSpec: Spec = {
	version: 1,
	name: "quickstart",
	output: { dir: "src/domain" },
	blueprints: {
		Address: { fields: { street: "string", zip: "string" } },
	},
	records: {
		User: {
			fields: {
				email: "email",
				slug: "slug",
				password: "password",
				address: "Address",
				tags: { type: "string", list: { maxItems: 5 } },
			},
			unique: ["email"],
			change: ["password"],
		},
	},
};

/** A blog: custom properties, a blueprint, entities with relations, an environment and repositories. */
export const blogSpec: Spec = {
	version: 1,
	name: "blog",
	output: { dir: "src/domain" },
	properties: {
		Age: {
			base: "integer",
			with: { min: 0, max: 150, description: "In years" },
		},
		Status: { enum: ["draft", "published"] },
	},
	blueprints: {
		Address: {
			fields: {
				street: "string",
				zip: { type: "string", with: { pattern: "^\\d{5}-\\d{3}$" } },
			},
		},
	},
	entities: {
		User: {
			fields: {
				name: "text",
				email: "email",
				slug: "slug",
				password: "password",
				age: "Age?",
				address: "Address",
				tags: "string[]",
			},
			unique: ["email"],
			change: ["name"],
		},
		Post: {
			fields: {
				title: "text",
				status: "Status",
				author: "User",
				coauthors: "User[]",
			},
		},
	},
	environments: {
		Database: { fields: { DATABASE_URL: "url", PORT: "integer" } },
	},
	repositories: {
		Users: {
			entity: "User",
			actions: ["findById", "findByEmail", "findBySlug", "create", "update"],
			environments: ["Database"],
		},
		Posts: {
			entity: "Post",
			actions: ["findById", "findManyByAuthor", "create"],
			relations: ["Users"],
		},
	},
};

/** A spec another one extends. */
export const authSpec: Spec = {
	version: 1,
	name: "auth",
	output: { dir: "src/auth" },
	entities: {
		Account: {
			fields: { name: "text" },
			plugins: ["authenticatable"],
		},
	},
	repositories: {
		Accounts: {
			entity: "Account",
			actions: ["findById", "findByEmail", "create"],
		},
	},
};

/** A blog whose posts belong to the accounts of `authSpec`. */
export const extendsSpec: Spec = {
	version: 1,
	name: "journal",
	output: { dir: "src/journal" },
	extends: ["../auth/afora.json"],
	entities: {
		Entry: {
			fields: { title: "text", owner: "Account", tags: "string[]?" },
		},
	},
	repositories: {
		Entries: {
			entity: "Entry",
			actions: ["findById", "findManyByOwner", "create"],
			relations: ["Accounts"],
		},
	},
};

export const extendsContext: Record<string, ResolvedSpec> = {
	"../auth/afora.json": { spec: authSpec },
};

/** Exercises every form the spec has. */
export const kitchenSpec: Spec = {
	version: 1,
	name: "kitchen",
	output: { dir: "gen" },
	properties: {
		Age: {
			base: "integer",
			with: { min: 0, max: 150, description: "In years" },
		},
		Adult: { base: "Age", with: { min: 18 } },
		MaybeAge: { base: "Age", optional: true },
		Status: { enum: ["draft", "published"] },
		Level: { enum: [1, 2, 3], name: "level", default: 2 },
		Handle: { base: "slug", with: { max: 20 } },
	},
	blueprints: {
		Address: {
			fields: {
				street: "string",
				zip: { type: "string", with: { pattern: "^\\d{5}$" } },
				geo: { fields: { lat: "number", lng: "number" }, optional: true },
			},
		},
		Box: { fields: { address: "Address?", addresses: "Address[]" } },
	},
	records: {
		Money: {
			fields: {
				amount: { type: "number", with: { min: 0 } },
				currency: { enum: ["USD", "BRL"] },
			},
			change: ["amount"],
		},
		Secret: {
			fields: { token: "string", hint: "text?" },
			sensitive: ["token"],
		},
	},
	entities: {
		Account: {
			fields: { name: "text" },
			plugins: ["authenticatable", "taggable"],
			unique: ["name"],
		},
		Profile: {
			fields: {
				handle: "Handle",
				age: "Adult?",
				maybe: "MaybeAge",
				level: "Level",
				labels: { type: "Status", list: { minItems: 1, maxItems: 3 } },
				price: "Money",
				secret: "Secret?",
				account: "Account",
				box: "Box",
				kinds: { enum: ["a", "b"], list: true, optional: true },
				notes: { type: "text", optional: true, with: { max: 200 } },
				nested: { fields: { deep: { fields: { x: "integer" } } } },
				scores: "Age[]",
				mood: { enum: ["happy", "sad"], optional: true },
			},
			unique: ["handle"],
			sensitive: ["notes"],
			change: ["notes", "level"],
		},
	},
	environments: {
		Env: {
			fields: {
				PORT: "integer",
				MODE: { enum: ["dev", "prod"] },
				KEY: "string?",
			},
		},
	},
	repositories: {
		Accounts: {
			entity: "Account",
			actions: [
				"findById",
				"findByEmail",
				"findByName",
				"create",
				"update",
				"delete",
				"count",
			],
			environments: ["Env"],
		},
		Profiles: {
			entity: "Profile",
			actions: [
				"findById",
				"findByHandle",
				"findManyByLevel",
				"findManyByAccount",
				"create",
			],
			relations: ["Accounts"],
		},
	},
};

/**
 * Ticket sales: buying a ticket counts the tickets sold, checks the count
 * against the capacity and then creates one, in a command without
 * `transaction` (the one warning of `specWarnings`).
 */
export const ticketSalesSpec: Spec = {
	version: 1,
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Event: {
			fields: { title: "text", capacity: "integer" },
			change: ["title"],
		},
		Ticket: { fields: { event: "string", holder: "text" } },
		User: { fields: { email: "email" }, unique: ["email"] },
	},
	repositories: {
		Events: { entity: "Event", actions: ["findById", "create", "update"] },
		Tickets: { entity: "Ticket", actions: ["count", "create"] },
		Users: { entity: "User", actions: ["findByEmail", "create"] },
	},
	exceptions: {
		EventNotFound: { layer: "use-case", message: "No such event." },
		EventSoldOut: { layer: "use-case", message: "The event is sold out." },
		EmailTaken: { layer: "use-case", message: "The email is taken." },
	},
	useCases: {
		BuyTicket: {
			input: { fields: { eventId: "string", holder: "text" } },
			response: { fields: { ticket: "Ticket" } },
			dependencies: { events: "Events", tickets: "Tickets" },
			errors: ["EventNotFound", "EventSoldOut"],
			implementation: {
				steps: [
					{ find: "events.findById", args: ["$input.eventId"], as: "event" },
					{ ensure: "exists", value: "$event", error: "EventNotFound" },
					{
						find: "tickets.count",
						args: [{ where: { event: "$input.eventId" } }],
						as: "sold",
					},
					{
						ensure: "notEquals",
						value: "$sold",
						other: "$event.capacity",
						error: "EventSoldOut",
					},
					{
						build: "Ticket",
						values: { event: "$input.eventId", holder: "$input.holder" },
						as: "ticket",
					},
					{ create: "tickets", value: "$ticket", as: "saved" },
					{ return: { ticket: "$saved" } },
				],
			},
		},
		Register: {
			input: { fields: { email: "email" } },
			response: { fields: { user: "User" } },
			dependencies: { users: "Users" },
			errors: ["EmailTaken"],
			implementation: {
				steps: [
					{ find: "users.findByEmail", args: ["$input.email"], as: "taken" },
					{ ensure: "absent", value: "$taken", error: "EmailTaken" },
					{ build: "User", values: { email: "$input.email" }, as: "user" },
					{ create: "users", value: "$user", as: "saved" },
					{ return: { user: "$saved" } },
				],
			},
		},
		Rename: {
			input: { fields: { id: "string", title: "text" } },
			response: { fields: { event: "Event" } },
			dependencies: { events: "Events" },
			errors: ["EventNotFound"],
			implementation: {
				steps: [
					{ find: "events.findById", args: ["$input.id"], as: "event" },
					{ ensure: "exists", value: "$event", error: "EventNotFound" },
					{
						change: "$event",
						key: "title",
						value: "$input.title",
						as: "changed",
					},
					{ update: "events", value: "$changed", as: "saved" },
					{ return: { event: "$saved" } },
				],
			},
		},
	},
	commands: {
		Sales: { useCases: { buy: "BuyTicket" } },
		Accounts: { useCases: { register: "Register" }, transaction: true },
		Agenda: { useCases: { rename: "Rename" } },
	},
} as unknown as Spec;
