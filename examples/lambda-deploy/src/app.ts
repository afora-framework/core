import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	environmentOf,
	outputOf,
	repositoryOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { lambdaOf } from "@afora/lambda";

// The variables of the function, read from process.env and checked by start().
const Env = environmentOf(blueprintOf((ctx) => ({ STAGE: ctx.string })));

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		name: "Note",
	},
) {}
const Notes = repositoryOf({ entity: Note, actions: ["create"] });

// What the use case reads of the invocation, through a service.
interface Invocation {
	readonly awsRequestId: string | undefined;
	readonly source: string | undefined;
	readonly stage: string;
}
const InvocationService = serviceOf<Invocation>("invocation");

class CreateNote extends useCaseOf({
	name: "CreateNote",
	blueprint: blueprintOf((ctx) => ({ title: ctx.text })),
	response: blueprintOf(() => ({ note: Note })),
	route: { method: "post", path: "/notes", status: 201 },
	dependencies: { notes: Notes },
}) {
	override async execute({ notes = this.dependencies.notes } = {}) {
		return { note: await notes.create({ title: this.input.title }) };
	}
}

class StartSession extends useCaseOf({
	name: "StartSession",
	blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
	response: blueprintOf((ctx) => ({
		name: ctx.string,
		sid: ctx.string,
		theme: ctx.string,
	})),
	route: {
		method: "post",
		path: "/session",
		setCookie: {
			sid: { name: "sid" },
			theme: { name: "theme", httpOnly: false },
		},
	},
}) {
	override async execute() {
		return { name: this.input.name, sid: crypto.randomUUID(), theme: "dark" };
	}
}

class UploadAvatar extends useCaseOf({
	name: "UploadAvatar",
	blueprint: blueprintOf((ctx) => ({
		name: ctx.string,
		avatar: ctx.fileOf({ types: ["image/png"], maxBytes: 1_000_000 }),
	})),
	response: blueprintOf((ctx) => ({ name: ctx.string, bytes: ctx.integer })),
	route: { method: "put", path: "/avatars/{name}" },
}) {
	override async execute() {
		return { name: this.input.name, bytes: this.input.avatar.size };
	}
}

class Where extends useCaseOf({
	name: "Where",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({
		awsRequestId: ctx.optional.string,
		source: ctx.optional.string,
		stage: ctx.string,
	})),
	route: { method: "get", path: "/where" },
	dependencies: { invocation: InvocationService },
}) {
	override async execute() {
		return { ...this.dependencies.invocation };
	}
}

const Api = commandOf({
	name: "Api",
	useCases: {
		createNote: CreateNote,
		startSession: StartSession,
		uploadAvatar: UploadAvatar,
		where: Where,
	},
});

const Http = outputOf({
	name: "Http",
	commands: [Api],
	pipe: [hono({ requestId: true })],
});

export const App = applicationOf({
	name: "lambda-example",
	environments: { Env },
	entities: { Note },
	repositories: { Notes },
	useCases: { CreateNote, StartSession, UploadAvatar, Where },
	commands: { Api },
	outputs: { Http },
	services: {
		invocation: (scope): Invocation => {
			const lambda = lambdaOf(scope.native);
			return {
				awsRequestId: lambda?.context.awsRequestId,
				source: lambda?.source,
				stage: scope.environment(Env).STAGE,
			};
		},
	},
});
