import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { express } from "@afora/express";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{ plugins: (ctx) => [ctx.authenticatable] }, // a unique email, a hashed and masked password
) {}

const Users = repositoryOf({
	entity: User,
	actions: ["findByEmail", "create"],
});

export const Accounts = commandOf({
	name: "Accounts",
	useCases: (ctx) => ({
		register: ctx.register(Users, {
			route: { method: "post", path: "/users", status: 201 },
		}),
	}),
});

export const Api = outputOf({
	name: "Api",
	commands: [Accounts],
	pipe: [express()],
});
