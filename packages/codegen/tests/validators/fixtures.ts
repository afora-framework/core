import type { Spec } from "../../src";

/** The hand-written file the opaque property of `validatorsSpec` is imported from. */
export const OPAQUE_FILE = `import { propertyOf } from "@afora/core";
import { Type } from "typebox";

export const Secret = propertyOf({
	name: "secret",
	schema: Type.String(),
	preHandle: (value: string) => value.split("").reverse().join(""),
});
`;

/**
 * Every form a validator covers: each Std property, with options and as a
 * declared property, optional keys, lists with bounds, nested and inline
 * blueprints, variants (in place and named, optional, in a list), files,
 * money, JSON, records and entities with each id strategy and the Std
 * plugins, sensitive keys; and what it does not: an opaque property and a
 * field holding a record.
 */
export const validatorsSpec: Spec = {
	version: 1,
	name: "validators",
	output: { dir: "src/domain" },
	properties: {
		Age: { base: "integer", with: { min: 0, max: 150 } },
		Adult: { base: "Age", with: { min: 18 } },
		Nick: { base: "text", with: { min: 2, max: 12 } },
		Code: { base: "string", with: { pattern: "^[A-Z]{3}$" } },
		Tag: { base: "slug", with: { max: 20, pattern: "^[a-z]" } },
		Ratio: {
			base: "number",
			with: { exclusiveMin: 0, exclusiveMax: 1, multipleOf: 0.05 },
		},
		Secure: { base: "url", with: { max: 100, pattern: "^https:" } },
		MaybeEmail: { base: "email", optional: true },
		Mood: { enum: ["happy", "sad"], default: "sad" },
		Level: { enum: [1, 2, 3], name: "level" },
		Avatar: { file: { types: ["image/*", "application/pdf"], maxBytes: 1000 } },
		Price: { money: { currency: "BRL", nonNegative: true } },
		Cash: { money: { currency: ["BRL", "USD"], min: -1000, max: 1000 } },
		AnyMoney: { money: {} },
		Secret: { opaque: true, import: "./opaque" },
	},
	blueprints: {
		Contact: { fields: { name: "text", email: "email", phone: "phone?" } },
		Click: { fields: { target: "string", at: "dateTime?" } },
		Everything: {
			fields: {
				id: "id",
				createdAt: "createdAt",
				updatedAt: "updatedAt?",
				deletedAt: "deletedAt?",
				slug: "slug",
				email: "email",
				phone: "phone",
				url: "url",
				ip: "ip",
				password: "password",
				string: "string",
				text: "text",
				number: "number",
				integer: "integer",
				boolean: "boolean",
				date: "date",
				dateTime: "dateTime",
				json: "json",
				file: "file?",
				age: "Age",
				adult: "Adult?",
				nick: "Nick",
				code: "Code?",
				tag: "Tag",
				ratio: "Ratio?",
				secure: "Secure?",
				maybe: "MaybeEmail",
				mood: "Mood",
				level: "Level?",
				avatar: "Avatar?",
				price: "Price",
				cash: "Cash?",
				money: "AnyMoney?",
				bounded: { type: "text", with: { max: 5 } },
				enumField: { enum: ["a", "b", 3] },
				emails: { type: "email", list: { minItems: 1, maxItems: 3 } },
				ages: "Age[]?",
				contact: "Contact",
				contacts: { type: "Contact", list: { maxItems: 2 }, optional: true },
				nested: {
					fields: {
						deep: { fields: { x: "integer", y: "string[]" } },
						note: "text?",
					},
					optional: true,
				},
				event: {
					variant: {
						key: "type",
						of: {
							click: "Click",
							signup: { fields: { email: "email", plan: "string?" } },
						},
					},
				},
				history: {
					variant: { key: "kind", of: { click: "Click", contact: "Contact" } },
					list: { maxItems: 4 },
					optional: true,
				},
			},
		},
		Many: { fields: { items: "integer[]", names: "text[]" } },
		WithSecret: { fields: { secret: "Secret", name: "text" } },
		HoldsCard: { fields: { card: "Card" } },
	},
	records: {
		Card: {
			fields: { last4: "string", holder: "text", contact: "Contact?" },
			sensitive: ["holder"],
		},
	},
	entities: {
		Member: {
			fields: {
				name: "text",
				card: "Card?",
				cards: "Card[]",
				note: "text?",
				event: {
					variant: {
						key: "type",
						of: { click: "Click", card: "Card" },
					},
					optional: true,
				},
			},
			plugins: ["authenticatable", "taggable", "publishable", "archivable"],
			sensitive: ["note"],
		},
		Setting: { id: "key", fields: { value: "json" } },
		Ticket: { id: "serial", versioned: true, fields: { title: "text" } },
		Thing: { fields: { label: "text" }, plugins: ["ownable"] },
		Device: { fields: { agent: "text?" }, plugins: ["session"] },
		Legacy: {
			id: "uuid",
			expires: { after: { days: 1 } },
			fields: { label: "text", owner: "Member?" },
		},
	},
	useCases: {
		SignUp: {
			input: {
				fields: {
					email: "email",
					name: "Nick",
					tags: { type: "slug", list: { maxItems: 3 }, optional: true },
					contact: "Contact?",
				},
			},
			response: { fields: { welcome: "text", at: "dateTime?" } },
			implementation: {
				steps: [{ return: { welcome: "$input.name" } }],
			},
		},
		Search: {
			input: { fields: { query: "text", page: "integer?" } },
			response: { fields: { hit: "text" }, list: { maxItems: 20 } },
			implementation: { steps: [{ return: [] }] },
		},
		Ping: {
			input: "Click",
			response: "Click",
			context: { fields: { caller: "text" } },
			implementation: { steps: [{ return: { target: "$input.target" } }] },
		},
	},
};
