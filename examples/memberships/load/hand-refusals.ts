/** What the routes by hand (`hand.ts`) refuse, and how they say it. */
import type { Context } from "hono";
import Type from "typebox";
import { Compile } from "typebox/compile";

const text = { type: "string", minLength: 1 } as const;
export const draft = Compile(
	Type.Object(
		{
			title: Type.String({
				...{ ...text, maxLength: 200 },
				pattern: "^[^\\u0000-\\u001f\\u007f-\\u009f]*$",
			}),
			body: Type.String(text),
		},
		{ additionalProperties: false },
	),
);
export const page = Compile(
	Type.Object(
		{
			limit: Type.Integer({ minimum: 0, maximum: 100 }),
			offset: Type.Integer({ minimum: 0 }),
		},
		{ additionalProperties: false },
	),
);

const PROBLEMS = {
	InvalidUseCaseInput: [400, "Invalid UseCase input.", "use-case"],
	InvalidRequestBody: [400, "The request body is not valid JSON."],
	UnsupportedMediaType: [415, "The body is read as application/json only."],
	Unauthenticated: [401, "Authentication is required.", "output"],
	Forbidden: [403, "The caller may not do this.", "output"],
	MembershipNotFound: [404, "Membership not found.", "use-case"],
} as const;

export const problem = (
	c: Context,
	title: keyof typeof PROBLEMS,
	rest?: object,
) => {
	const [status, detail, layer] = PROBLEMS[title];
	const type = `urn:afora:exception:${title}`;
	const body = { type, title, status, detail, layer, ...rest };
	return c.body(JSON.stringify(body), status, {
		"content-type": "application/problem+json",
	});
};

/** The 400 of what a check refuses, with where and why. */
export const invalid = (
	c: Context,
	check: typeof draft | typeof page,
	on: unknown,
) => {
	const issues = [...check.Errors(on)].map((error) => ({
		path: error.instancePath.split("/").slice(1),
		code: "invalid_value",
		message: error.message,
	}));
	return problem(c, "InvalidUseCaseInput", { issues });
};
