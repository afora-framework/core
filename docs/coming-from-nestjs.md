# Coming from NestJS

If you build backends with NestJS, you already think in the pieces afora has: a class per concern, a dependency given from outside, validation at the edge, an exception that becomes a status. This page shows one endpoint written both ways, what moves where, what NestJS does well that afora does not, and what you can keep while you move one piece at a time.

The NestJS code on this page was written against `@nestjs/common` and `@nestjs/core` 12.6.3 with `class-validator` 0.15.1 and `class-transformer` 0.5.1, on Express (`@nestjs/platform-express` 12.6.3). The versions are pinned in [`examples/interop/package.json`](../examples/interop/package.json), and every NestJS block below is in a file of [`examples/interop/guides`](../examples/interop/guides) that `bun run test:interop` type-checks and runs. Only what the NestJS documentation describes is claimed about NestJS; each claim names its page.

## The same endpoint

Registering a user, as in [Coming from Hono + Zod](coming-from-hono-zod.md), so the two pages can be read side by side: a unique email, a hashed password that must never be in a response.

**NestJS**: a module, a controller, a service, a DTO validated by `class-validator`, `@Exclude()` on the password with `ClassSerializerInterceptor`, and a `ConflictException` for a taken email.

<!-- docs:code tested: examples/interop/guides/nestjs.ts -->
```ts
import {
	Body,
	ClassSerializerInterceptor,
	ConflictException,
	Controller,
	Injectable,
	Module,
	Post,
	UseInterceptors,
	ValidationPipe,
} from "@nestjs/common";
import { Exclude, Transform } from "class-transformer";
import { IsEmail, IsString, MinLength } from "class-validator";

export class RegisterUserDto {
	@IsString()
	@MinLength(1)
	name!: string;

	@IsEmail()
	@Transform(({ value }) => String(value).trim().toLowerCase())
	email!: string;

	@MinLength(8)
	password!: string;
}

export class UserView {
	id!: string;
	name!: string;
	email!: string;

	@Exclude()
	password!: string;

	constructor(partial: Partial<UserView>) {
		Object.assign(this, partial);
	}
}

@Injectable()
export class UsersService {
	private readonly users = new Map<string, UserView>();

	async register(dto: RegisterUserDto): Promise<UserView> {
		if (this.users.has(dto.email)) {
			throw new ConflictException("A user with this email already exists.");
		}
		const user = new UserView({
			...dto,
			id: crypto.randomUUID(),
			password: await Bun.password.hash(dto.password),
		});
		this.users.set(dto.email, user);
		return user;
	}
}

@Controller("users")
@UseInterceptors(ClassSerializerInterceptor)
export class UsersController {
	constructor(private readonly users: UsersService) {}

	@Post()
	async register(
		@Body(
			new ValidationPipe({
				whitelist: true,
				forbidNonWhitelisted: true,
				transform: true,
			}),
		)
		dto: RegisterUserDto,
	) {
		return { user: await this.users.register(dto) };
	}
}

@Module({ controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
```

Nest reads `design:paramtypes` to inject `UsersService` and to give `ValidationPipe` the class of the DTO, so the project sets `experimentalDecorators` and `emitDecoratorMetadata` in its `tsconfig.json`. With both, `tsc` and Bun emit that metadata, and the test runs the file as it is.

**afora**: the four declarations of the Hono page. An `authenticatable` entity (a unique email, a hashed and masked password), a repository, a command that registers it, and an output.

<!-- docs:code tested: examples/interop/guides/accounts.ts -->
```ts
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
```

Both answer `POST /users` with a 201, refuse a second user with the same email with a 409, and leave the password out of the response. In NestJS that last guarantee is the `@Exclude()` and the interceptor on each controller that returns the class. In afora it is a property of the field: `sensitive` is masked by `toJSON()` whoever serializes, at any depth.

NestJS readers expect decorators, and afora has them for what a use case declares: `@Route` for the route and `@Access` for who may call. They are a second way to write what `useCaseOf` takes inline (see [Use cases](use-cases.md#routes) and [Auth](auth.md)).

<!-- docs:code tested: examples/interop/guides/decorators.ts -->
```ts
import { Access, blueprintOf, Route, useCaseOf } from "@afora/core";

@Route("POST", "/posts/{slug}/publish")
@Access({ scopes: ["posts:write"] })
export class PublishPost extends useCaseOf({
	name: "PublishPost",
	blueprint: blueprintOf((ctx) => ({ slug: ctx.slug })),
	response: blueprintOf((ctx) => ({ slug: ctx.slug })),
}) {
	override async execute() {
		return { slug: this.input.slug };
	}
}
```

## What moves where

| With NestJS                                                              | With afora                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A DTO class with `class-validator` decorators, and `ValidationPipe`      | The **blueprint** of the use case: `blueprintOf((ctx) => ({ email: ctx.email }))`, validated on every transport. A key the blueprint does not declare is rejected, at any depth; in NestJS, `whitelist` and `forbidNonWhitelisted` are options you set on each pipe ([Blueprints](blueprints.md), [Standard Schema](standard-schema.md)). |
| `@Exclude()` and `ClassSerializerInterceptor`                            | `sensitive`, masked by `toJSON()` whoever serializes, with no interceptor to forget ([Records](records.md)).                                                                                                                                                                                                                              |
| A service with an injected repository                                    | A **use case** with its repository as a dependency, given by method injection: `execute` takes them as arguments, so a test passes a replacement ([Use cases](use-cases.md)).                                                                                                                                                             |
| An `@Injectable()` provider that is not a repository (a cache, a mailer) | An environment, or a service made by `serviceOf`, given per call by `applicationOf({ services })` ([Services](use-cases.md#services)).                                                                                                                                                                                                    |
| A module (`@Module`)                                                     | The declarations an application gathers: `applicationOf` and composition with `extends` ([Applications](applications.md)).                                                                                                                                                                                                                |
| Guards (`@UseGuards`)                                                    | `access` on the use case (scopes, owner, public), enforced before it runs. The authenticator only says who the caller is ([Auth](auth.md)).                                                                                                                                                                                               |
| Exception filters and `HttpException`                                    | An exception made by `exceptionOf` with a layer. The output maps it to a status through `statuses` and answers `application/problem+json` ([Outputs](outputs.md), [Exceptions](exceptions.md)).                                                                                                                                           |
| Interceptors                                                             | The stages of the output, and the middlewares given to its sink (`express(options, { middlewares })`) ([Outputs](outputs.md)).                                                                                                                                                                                                            |
| `@nestjs/swagger` decorators                                             | The `docs` option of the sink: the OpenAPI document is built from the same declarations as the routes ([OpenAPI](openapi.md)).                                                                                                                                                                                                            |
| `@nestjs/cqrs` commands and handlers                                     | Use cases and `commandOf`, the closest parallel: a command is the boundary of a call, and a use case is what it runs ([Commands](commands.md)).                                                                                                                                                                                           |
| `Test.createTestingModule(...).overrideProvider(...)`                    | `testApplicationOf(App)`, `app.with(...)` and the overrides of `execute` ([Testing](testing.md)).                                                                                                                                                                                                                                         |

## What changes in how you think

- **The DTO is not the contract.** In NestJS the DTO, the entity of the ORM and the serialized view are three classes. In afora one blueprint is the input, the entity is built from it, and the response is declared on the use case.
- **Guarantees are properties of the declarations.** Masking, unique keys, undeclared keys and error statuses are not decorators each controller remembers: they hold for every use case, including one added later, or by an agent.
- **A module groups code; an application describes it.** An afora application is an immutable manifest you can inspect (`app.describe()`), serialize as an `afora.json`, or hand to an agent. It does not scope providers.
- **A record is not a plain object.** `{ ...user }` is empty and `user.email = "x"` throws, since a key has only a getter: read with `user.email`, change with `user.change.email("x")`, and call `user.toJSON()` for the plain object ([the tutorial](tutorial.md#a-record-is-not-a-plain-object)).

## What NestJS does well

Said plainly, because several of these are not small:

- **An architecture out of the box.** The introduction of the NestJS documentation says it provides "an out-of-the-box application architecture" ([docs.nestjs.com](https://docs.nestjs.com/)). Teams that need a shared shape for a large codebase get one, with modules and providers ([modules](https://docs.nestjs.com/modules), [providers](https://docs.nestjs.com/providers)).
- **Injection scopes.** Providers are shared by default, created per request (`REQUEST`) or per consumer (`TRANSIENT`) ([injection scopes](https://docs.nestjs.com/fundamentals/injection-scopes)). afora gives services per call, and has no scope of its own beyond that.
- **First-party packages for what is around the API.** The documentation has chapters for [GraphQL](https://docs.nestjs.com/graphql/quick-start), [microservices](https://docs.nestjs.com/microservices/basics), [WebSockets](https://docs.nestjs.com/websockets/gateways), [queues](https://docs.nestjs.com/application/queues) and [task scheduling](https://docs.nestjs.com/application/task-scheduling), and describes itself as "batteries-included" ([why Nest](https://docs.nestjs.com/faq/batteries-included)). afora has no package for GraphQL ([packages](../README.md#packages)); [jobs, queues](jobs.md) and [schedules](schedules.md) are in the core, experimental, and run on the database you have. It serves a use case over REST, as MCP tools and over a WebSocket, and the rest is yours to pick.
- **A choice of HTTP server.** Nest runs on Express by default, or on Fastify through an adapter ([performance](https://docs.nestjs.com/http/performance)). afora's sinks cover Hono, Express, Fastify and Elysia.
- **Track record.** NestJS is a long-established framework with many teams who already know it. afora's first stable release is 27.0.0 ([FAQ](faq.md#choosing-afora)): its contract is frozen, but it has no years behind it, and its ecosystem is small. Its bundle is larger than a validator's ([Performance](performance.md)), which matters more in a browser than on a server.

**When to stay.** If your problem is organizing a large codebase across many teams rather than holding domain rules, afora gains you less than it costs to move. The same if you rely on GraphQL, microservice transports or queues from Nest's own packages.

## What you can keep

You do not have to move at once. Two things are tested in [`examples/interop/guides`](../examples/interop/guides), and are the only ones this page claims.

**Run afora on the server Nest runs on.** `@afora/express` adds its routes to an Express app you give it (`express(options, { app })`, see [its README](../packages/express/README.md)). Nest exposes its Express instance, so one module can move at a time: the routes of afora and the controllers of Nest answer on the same port. Add the routes before Nest starts listening, and give the afora ones a `basePath` so the two do not share a path.

**Validate in a Nest pipe with a field of afora.** Every afora field and blueprint is a [Standard Schema](standard-schema.md). Nest's `StandardSchemaValidationPipe` reads the `schema` given to the `@Body()` decorator ([validation](https://docs.nestjs.com/application/validation), [pipes](https://docs.nestjs.com/pipes)), so a blueprint validates, and with `transform: true` normalizes (the email is trimmed and lowercased), a body that a controller of Nest receives.

<!-- docs:code tested: examples/interop/guides/nestjs-keep.ts -->
```ts
import { blueprintOf, outputOf } from "@afora/core";
import { express } from "@afora/express";
import {
	Body,
	Controller,
	Module,
	Post,
	StandardSchemaValidationPipe,
	UsePipes,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Accounts } from "./accounts";
import { UsersModule } from "./nestjs";

// A field of afora validating inside a Nest pipe: a blueprint is a Standard Schema.
const Contact = blueprintOf((ctx) => ({ name: ctx.text, email: ctx.email }));

@Controller("contacts")
@UsePipes(new StandardSchemaValidationPipe({ transform: true }))
export class ContactsController {
	@Post()
	add(@Body({ schema: Contact }) contact: { name: string; email: string }) {
		return { contact };
	}
}

@Module({ imports: [UsersModule], controllers: [ContactsController] })
export class AppModule {}

export async function createApp() {
	const nest = await NestFactory.create(AppModule);
	const server = nest.getHttpAdapter().getInstance(); // the Express app Nest runs on
	// The routes of afora are added to it, under /api, before Nest starts listening.
	outputOf({
		name: "Api",
		commands: [Accounts],
		pipe: [express({ basePath: "/api" }, { app: server })],
	}).build();
	return nest;
}
```

Nothing else is claimed. Whether afora's `access` and authenticator can read what a Nest guard decided, or the other way round, is not tested, and the page does not say.

## Step by step

The [tutorial](tutorial.md) builds an API from an empty file: a CRUD, a rule of your own, sign in and access, and the document. For the other side of the map, see [Coming from tRPC or oRPC](coming-from-rpc.md).
