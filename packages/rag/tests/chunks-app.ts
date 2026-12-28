/** A small application with a declaration of each kind, for the chunk tests. */
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	outputOf,
	propertyOf,
	repositoryOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { Type } from "typebox";

const Nickname = propertyOf({
	name: "Nickname",
	schema: Type.String({ minLength: 3 }),
});

const User = entityOf(
	blueprintOf((ctx) => ({ email: ctx.email, name: Nickname })),
	{ unique: ["email"] },
);
const Users = repositoryOf({
	entity: User,
	actions: ["create", "findByEmail"],
});
const NewUser = blueprintOf((ctx) => ({
	email: ctx.email,
	name: ctx.string,
}));
const EmailTaken = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "EmailTaken",
	message: "The email is taken.",
});
class CreateUser extends useCaseOf({
	name: "CreateUser",
	description: "Registers a user.",
	blueprint: NewUser,
	response: blueprintOf((ctx) => ({ name: ctx.string })),
	dependencies: { users: Users, mail: serviceOf<unknown>("mail") },
	errors: [EmailTaken],
	route: { method: "post", path: "/users" },
}) {
	override async execute() {
		return { name: this.input.name };
	}
}
const Accounts = commandOf({
	name: "Accounts",
	useCases: { create: CreateUser },
});

export const App = applicationOf({
	name: "chunks",
	properties: { Nickname },
	entities: { User },
	blueprints: { NewUser },
	repositories: { Users },
	useCases: { CreateUser },
	commands: { Accounts },
	outputs: { Api: outputOf({ name: "Api", commands: [Accounts] }) },
	exceptions: { EmailTaken },
	services: { mail: () => ({}) },
});
