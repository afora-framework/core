import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { type Context, Hono } from "hono";
import { lambdaOf } from "../src/index";

/** A small application: JSON, cookies, an upload, a service that reads the invocation, and raw Hono routes. */

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{
		name: "Note",
	},
) {}
const Notes = repositoryOf({ entity: Note, actions: ["create"] });

/** What a service reads of the request and of the invocation. */
interface Invocation {
	readonly url: string;
	readonly awsRequestId: string | undefined;
	readonly source: string | undefined;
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
		return { name: this.input.name, sid: "s-1", theme: "dark" };
	}
}

class WhoAmI extends useCaseOf({
	name: "WhoAmI",
	blueprint: blueprintOf((ctx) => ({ sid: ctx.string, theme: ctx.string })),
	response: blueprintOf((ctx) => ({ sid: ctx.string, theme: ctx.string })),
	route: { method: "get", path: "/me", cookie: { sid: "sid", theme: "theme" } },
}) {
	override async execute() {
		return { sid: this.input.sid, theme: this.input.theme };
	}
}

class UploadAvatar extends useCaseOf({
	name: "UploadAvatar",
	blueprint: blueprintOf((ctx) => ({
		name: ctx.string,
		avatar: ctx.fileOf({ types: ["image/png"], maxBytes: 100_000 }),
	})),
	response: blueprintOf((ctx) => ({
		name: ctx.string,
		bytes: ctx.integer,
		type: ctx.string,
		sha256: ctx.string,
	})),
	route: { method: "put", path: "/avatars/{name}" },
}) {
	override async execute() {
		const { name, avatar } = this.input;
		const digest = await crypto.subtle.digest(
			"SHA-256",
			await avatar.arrayBuffer(),
		);
		return {
			name,
			bytes: avatar.size,
			type: avatar.type,
			sha256: [...new Uint8Array(digest)]
				.map((byte) => byte.toString(16).padStart(2, "0"))
				.join(""),
		};
	}
}

class Where extends useCaseOf({
	name: "Where",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({
		url: ctx.string,
		awsRequestId: ctx.optional.string,
		source: ctx.optional.string,
	})),
	route: { method: "get", path: "/where" },
	dependencies: { invocation: InvocationService },
}) {
	override async execute() {
		const { url, awsRequestId, source } = this.dependencies.invocation;
		return { url, awsRequestId, source };
	}
}

const Api = commandOf({
	name: "Api",
	useCases: {
		createNote: CreateNote,
		startSession: StartSession,
		whoAmI: WhoAmI,
		uploadAvatar: UploadAvatar,
		where: Where,
	},
});

/** The bytes `/raw/logo.png` answers: a PNG signature and bytes that are not UTF-8. */
export const LOGO = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0xc3, 0x28,
]);

/** Routes outside the output: what the app sees of the request, and a binary body. */
function rawRoutes(): Hono {
	const app = new Hono();
	app.get("/raw/logo.png", (c) =>
		c.body(LOGO, 200, { "content-type": "image/png" }),
	);
	app.get("/raw/echo", (c) => {
		const url = new URL(c.req.url);
		return c.json({
			url: c.req.url,
			host: url.host,
			search: url.search,
			tags: url.searchParams.getAll("tag"),
			cookie: c.req.header("cookie") ?? null,
		});
	});
	return app;
}

function application() {
	const Http = outputOf({
		name: "Http",
		commands: [Api],
		pipe: [hono({ requestId: true }, { app: rawRoutes() })],
	});
	return applicationOf({
		name: "lambda-tests",
		entities: { Note },
		repositories: { Notes },
		useCases: { CreateNote, StartSession, WhoAmI, UploadAvatar, Where },
		commands: { Api },
		outputs: { Http },
		services: {
			invocation: (scope): Invocation => {
				const lambda = lambdaOf(scope.native);
				return {
					url: (scope.native as Context).req.url,
					awsRequestId: lambda?.context.awsRequestId,
					source: lambda?.source,
				};
			},
		},
	});
}

export const build = () => {
	const app = application();
	return { app, api: app.outputs.Http.build() as Hono };
};
