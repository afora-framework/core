/** The pieces of the JSON Schema of the options, the same for every adapter. */

export const COUNT = { type: "integer", minimum: 1 };
const PER = { type: "string", pattern: "^(subject|context\\.[^.]+)$" };
export const LIMIT = {
	type: "object",
	additionalProperties: false,
	required: ["max", "per", "window"],
	properties: {
		max: COUNT,
		per: { anyOf: [PER, { type: "array", items: PER, minItems: 1 }] },
		window: {
			type: "object",
			additionalProperties: false,
			properties: { days: COUNT, hours: COUNT, minutes: COUNT, seconds: COUNT },
		},
	},
};
