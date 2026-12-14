import "reflect-metadata";
import { expect, test } from "bun:test";
import { NestFactory } from "@nestjs/core";
import { RegisterUserDto, UsersController, UsersModule } from "./nestjs";

// tsc and SWC emit `design:paramtypes` for decorated classes and methods
// (emitDecoratorMetadata), which Nest reads to inject UsersService and to give
// ValidationPipe the DTO class. Bun does not emit it, so the test defines what
// the compiler would have.
Reflect.defineMetadata(
	"design:paramtypes",
	[(await import("./nestjs")).UsersService],
	UsersController,
);
Reflect.defineMetadata(
	"design:paramtypes",
	[RegisterUserDto],
	UsersController.prototype,
	"register",
);

const headers = { "content-type": "application/json" };
const post = (url: string, body: unknown) =>
	fetch(url, { method: "POST", headers, body: JSON.stringify(body) });

test("nest: the endpoint written in Nest answers 201, hides the password and answers 409 (#326)", async () => {
	const app = await NestFactory.create(UsersModule, { logger: false });
	await app.listen(0);
	const url = (await app.getUrl()).replace("[::1]", "localhost");
	const body = {
		name: "Ana",
		email: " Ana@Example.com ",
		password: "correct horse",
	};
	const first = await post(`${url}/users`, body);
	expect(first.status).toBe(201);
	const { user } = (await first.json()) as { user: Record<string, unknown> };
	expect(user.email).toBe("ana@example.com");
	expect("password" in user).toBe(false);
	expect((await post(`${url}/users`, body)).status).toBe(409);
	expect(
		(
			await post(`${url}/users`, {
				...body,
				email: "b@example.com",
				admin: true,
			})
		).status,
	).toBe(400);
	await app.close();
});

test("nest: an afora output answers on the Express app Nest runs on, beside a controller (#326)", async () => {
	const { createApp } = await import("./nestjs-keep");
	const app = await createApp();
	await app.listen(0);
	const url = (await app.getUrl()).replace("[::1]", "localhost");

	const created = await post(`${url}/api/users`, {
		name: "Bia",
		email: "bia@example.com",
		password: "Correct-horse-1",
	});
	expect(created.status).toBe(201);
	const json = JSON.stringify(await created.json());
	expect(json).not.toContain("Correct-horse-1");
	expect(json).not.toContain('password":"$');
	// the same email is refused by the repository of afora
	expect(
		(
			await post(`${url}/api/users`, {
				name: "Bia",
				email: "bia@example.com",
				password: "Correct-horse-1",
			})
		).status,
	).toBe(409);
	// a route of Nest answers on the same server
	const nestRoute = await post(`${url}/users`, {
		name: "Cai",
		email: "cai@example.com",
		password: "Correct-horse-1",
	});
	expect(nestRoute.status).toBe(201);
	await app.close();
});

test("nest: a blueprint of afora validates a body in a Nest pipe, by Standard Schema (#326)", async () => {
	const { createApp } = await import("./nestjs-keep");
	const app = await createApp();
	await app.listen(0);
	const url = (await app.getUrl()).replace("[::1]", "localhost");

	const ok = await post(`${url}/contacts`, {
		name: "Dan",
		email: " Dan@Example.COM ",
	});
	expect(ok.status).toBe(201);
	expect(await ok.json()).toEqual({
		contact: { name: "Dan", email: "dan@example.com" },
	});
	const bad = await post(`${url}/contacts`, { name: "Dan", email: "nope" });
	expect(bad.status).toBe(400);
	await app.close();
});

test("afora: the decorators declare the route and the access of a use case (#326)", async () => {
	const { PublishPost } = await import("./decorators");
	expect(PublishPost.route).toMatchObject({
		method: "post",
		path: "/posts/{slug}/publish",
	});
	expect(PublishPost.access).toMatchObject({ scopes: ["posts:write"] });
});
