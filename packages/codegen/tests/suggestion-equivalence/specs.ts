/**
 * Invalid specs whose issues must keep the code, the path and the order they
 * had before issues carried `suggestion` (27.1.0-beta.5). `baseline.json`
 * holds what beta.5 gave for each, but that a wrong reference is since #295
 * told where it stands in its field; `suggestion-equivalence.test.ts` checks the
 * current validator against it. This module imports nothing, so the same file
 * can be run against an older checkout to capture the baseline again.
 */

const base = {
	version: 1,
	blueprints: { Address: { fields: { street: "string" } } },
	entities: {
		User: {
			fields: { name: "text", email: "email" },
			unique: ["email"],
			change: ["name"],
		},
	},
	repositories: { Users: { entity: "User", actions: ["findById", "create"] } },
	exceptions: { UserMissing: { layer: "use-case" } },
	environments: { Mail: { fields: { URL: "url" } } },
};

function withUser(user: Record<string, unknown>): unknown {
	return { ...base, entities: { User: { ...base.entities.User, ...user } } };
}

function withActions(actions: unknown[]): unknown {
	return {
		...base,
		repositories: { Users: { entity: "User", actions } },
	};
}

function withUseCase(useCase: Record<string, unknown>): unknown {
	return {
		...base,
		useCases: {
			Get: {
				input: { fields: { id: "id" } },
				response: { fields: { user: "User?", url: "url?" } },
				dependencies: { users: "Users", mail: "Mail" },
				errors: ["UserMissing"],
				implementation: {
					steps: [
						{ find: "users.findById", args: ["$input.id"], as: "user" },
						{ ensure: "exists", value: "$user", error: "UserMissing" },
						{ return: { user: "$user" } },
					],
				},
				...useCase,
			},
		},
	};
}

function withSteps(steps: unknown[]): unknown {
	return withUseCase({ implementation: { steps } });
}

export const SPECS: Readonly<Record<string, unknown>> = {
	"type: a Std property misspelled": withUser({
		fields: { name: "text", email: "emial" },
	}),
	"type: a Std property in the wrong case": withUser({
		fields: { name: "Text", email: "Email" },
	}),
	"type: a declared type in the wrong case": withUser({
		fields: { name: "text", email: "email", home: "address" },
	}),
	"type: a declared type misspelled": withUser({
		fields: { name: "text", email: "email", home: "Adress" },
	}),
	"type: one- and two-character names": withUser({
		fields: { name: "text", email: "email", b: "d", c: "ur" },
	}),
	"type: nothing close": withUser({
		fields: { name: "text", email: "zzzzzz" },
	}),
	"key: misspelled entity key": withUser({ uniqe: ["email"] }),
	"unique: a field misspelled": withUser({ unique: ["emial"] }),
	"sensitive: a field misspelled": withUser({ sensitive: ["nmae"] }),
	"change: a field misspelled": withUser({ change: ["nmae"] }),
	"repository: entity misspelled": {
		...base,
		repositories: { Users: { entity: "Usr", actions: ["create"] } },
	},
	"repository: entity in the wrong case": {
		...base,
		repositories: { Users: { entity: "user", actions: ["create"] } },
	},
	"actions: a key and an action misspelled": withActions([
		"findByEmial",
		"craete",
	]),
	"actions: findBy of a key that is not unique": withActions([
		"fndByName",
		"findByNmae",
	]),
	"actions: findManyBy of a key misspelled": withActions([
		"findManyByNmae",
		"findManyByEmial",
	]),
	"actions: a bare prefix": withActions(["findBy", "findManyBy"]),
	"errors: an exception misspelled": withUseCase({
		errors: ["UserMising", "RepositoryUniqueViolaton"],
	}),
	"dependencies: a repository misspelled": withUseCase({
		dependencies: { users: "Userss", mail: "Mail" },
	}),
	"dependencies: an environment in the wrong case": withUseCase({
		dependencies: { users: "Users", mail: "mail" },
	}),
	"step: kind misspelled": withSteps([
		{ fnd: "users.findById", args: ["$input.id"], as: "user" },
		{ return: { user: "$user" } },
	]),
	"step: ensure kind misspelled": withSteps([
		{ find: "users.findById", args: ["$input.id"], as: "user" },
		{ ensure: "exist", value: "$user", error: "UserMissing" },
		{ return: { user: "$user" } },
	]),
	"step: action of a dependency misspelled": withSteps([
		{ find: "users.findByld", args: ["$input.id"], as: "user" },
		{ return: { user: "$user" } },
	]),
	"step: error misspelled": withSteps([
		{ find: "users.findById", args: ["$input.id"], as: "user" },
		{ ensure: "exists", value: "$user", error: "UserMising" },
		{ return: { user: "$user" } },
	]),
	"$reference: a binding misspelled": withSteps([
		{ find: "users.findById", args: ["$input.id"], as: "user" },
		{ return: { user: "$usr" } },
	]),
	"$reference: input misspelled": withSteps([
		{ find: "users.findById", args: ["$inptu.id"], as: "user" },
		{ return: { user: "$user" } },
	]),
	"$reference: an environment misspelled": withSteps([
		{ find: "users.findById", args: ["$input.id"], as: "user" },
		{ return: { user: "$user", url: "$env.mial.URL" } },
	]),
	"layer: misspelled": {
		...base,
		exceptions: { UserMissing: { layer: "use-cse" } },
	},
	"layer: wrong case": {
		...base,
		exceptions: { UserMissing: { layer: "Repository" } },
	},
	"provider and stage misspelled": {
		...base,
		provider: "inMemroy",
		useCases: {},
		commands: { Accounts: { useCases: {} } },
		outputs: { Api: { commands: ["Accounts"], pipe: [{ sink: "openap" }] } },
	},
};
