/**
 * Code as users write it, from the README and the docs. `perf` cases are valid code whose
 * edit cost is budgeted; every case records what the editor shows at its
 * probes (`/*@hover*\/`, `/*@complete*\/`, `/*@signature*\/`) and its
 * diagnostics, so that type changes keep the writing experience.
 */
export interface Case {
	readonly name: string;
	readonly perf: boolean;
	readonly code: string;
}

export const cases: readonly Case[] = [
	{
		name: "bare blueprint",
		perf: true,
		code: `import { blueprintOf } from "@afora/core";
blueprintOf((ctx) => ({}));
`,
	},
	{
		name: "quick start",
		perf: true,
		code: `import {
	blueprintOf,
	ExceptionLayers,
	exceptionOf,
	guard,
	listOf,
	Password,
	recordOf,
	type StandardSchemaV1,
} from "@afora/core";

const Address = blueprintOf((ctx) => ({ street: ctx.string, zip: ctx.string }));

const UserBlueprint = blueprintOf((ctx) => ({
	email: ctx.email,
	slug: ctx.slug,
	password: ctx.password,
	address: Address,
	tags: listOf(ctx.string, { maxItems: 5 }),
}));

export class User extends recordOf(UserBlueprint, {
	unique: ["email"],
	change: ["password"],
}) {}

const SignUpBody = blueprintOf((ctx) => ({
	email: ctx.email,
	slug: ctx.slug,
	plainPassword: ctx.string,
	address: Address,
	tags: listOf(ctx.string, { maxItems: 5 }),
}));

const UserAlreadyExists = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "UserAlreadyExists",
	message: "A user with this email or slug already exists.",
});

class UserRepository {
	readonly #users: User[] = [];

	save(user: User): User {
		for (const key of User.options./*@hover*/unique) {
			if (this.#users.some((saved) => saved[key] === user[key])) {
				throw new UserAlreadyExists({ source: "UserRepository" });
			}
		}
		this.#users.push(user);
		return user;
	}
}

const users = new UserRepository();

async function signUp({ plainPassword, ...data }: /*@hover*/SignUpData) {
	const password = await Password.hash(plainPassword);
	return users.save(new /*@hover*/User({ ...data, password: password.value }));
}

export function changePassword(user: User, value: string) {
	return guard(
		{ layer: ExceptionLayers.Output, source: "PATCH /password" },
		() =>
			guard({ layer: ExceptionLayers.UseCase, source: "ChangePassword" }, () =>
				user.change./*@hover*/password(value),
			),
	);
}

const /*@hover*/json = new User({
	email: "a@b.co",
	slug: "a",
	password: "x",
	address: { street: "s", zip: "z" },
	tags: [],
}).toJSON();

type SignUpData = StandardSchemaV1.InferOutput<typeof SignUpBody>;
`,
	},
	{
		name: "entity",
		perf: true,
		code: `import { blueprintOf, entityOf, listOf, optionalOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, nickname: ctx.optional.string })),
	{ change: ["name"] },
) {}

const /*@hover*/user = new User({ name: "Jane" });
user./*@hover*/id;
user.change.name("Ann")./*@hover*/updatedAt;

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		author: User,
		reviewer: optionalOf(User),
		coauthors: listOf(User),
	})),
) {}
const /*@hover*/post = new Post({ title: "Hi", author: { name: "Jane" }, coauthors: [user] });
post./*@hover*/reviewer;
`,
	},
	{
		name: "entity with formulas",
		perf: true,
		code: `import { blueprintOf, entityOf, repositoryOf, resourceOf, StdUseCases } from "@afora/core";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, body: ctx.text })),
	{
		change: ["title"],
		formulas: (ctx) => [{ use: ctx./*@complete*/publishable, without: ["unpublish"] }],
	},
) {}

const /*@hover*/post = new Post({ title: "Hi", body: "..." });
post.publish()./*@hover*/publishedAt;

const Posts = repositoryOf({ entity: Post, actions: ["findById", "create", "update"] });
const useCases = resourceOf(Posts, {
	path: "/posts",
	actions: ["create"],
	access: { publish: { scopes: ["posts:publish"] } },
})(StdUseCases.context);
useCases./*@complete*/publish;
`,
	},
	{
		name: "standard formula with options",
		perf: true,
		code: `import { blueprintOf, entityOf, repositoryOf, resourceOf, StdUseCases } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text })),
	{
		formulas: (ctx) => [
			ctx.authenticatable({
				token: { secret: { env: "JWT_SECRET" }, /*@complete*/refresh: { expiresIn: 3600 } },
			}),
		],
	},
) {}

const Users = repositoryOf({ entity: User, actions: ["findById", "findByEmail", "create", "update"] });
const open = { public: true } as const;
const useCases = resourceOf(Users, {
	path: "/users",
	actions: ["get"],
	access: { register: open, login: open, refresh: open, logout: open },
})(StdUseCases.context);
useCases./*@complete*/login;
`,
	},
	{
		name: "repository",
		perf: true,
		code: `import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email, slug: ctx.slug })),
	{ unique: ["email"] },
) {}

const /*@hover*/Users = repositoryOf({
	entity: User,
	actions: ["findById", "findByEmail", "findBySlug", "findManyByName", "create", "update", "delete", "count"],
});

const user = await Users.create({ name: "Ana", email: "ana@example.com", slug: "ana" });
const /*@hover*/found = await Users.findByEmail("ana@example.com");
const /*@hover*/many = await Users.findManyByName("Ana");
`,
	},
	{
		name: "named providers",
		perf: true,
		code: `import { applicationOf, blueprintOf, entityOf, inMemoryProvider, providerFrom, providersOf, repositoryOf } from "@afora/core";

const /*@hover*/Providers = providersOf({
	main: inMemoryProvider(),
	audit: providerFrom(() => inMemoryProvider()),
});

class Entry extends entityOf(blueprintOf((ctx) => ({ event: ctx.string }))) {}

const Entries = repositoryOf({
	entity: Entry,
	actions: ["create", "count"],
	provider: Providers./*@complete*/audit,
});

const App = applicationOf({
	name: "audit",
	entities: { Entry },
	repositories: { Entries },
	providers: Providers,
	provider: Providers./*@hover*/main,
});
const /*@hover*/instance = App.get(Providers.audit);
`,
	},
	{
		name: "use case",
		perf: true,
		code: `import { blueprintOf, entityOf, useCaseOf } from "@afora/core";

const UserInput = blueprintOf((ctx) => ({ name: ctx.string }));
class User extends entityOf(UserInput) {}
const UserResponse = blueprintOf(() => ({ user: User }));

class CreateUser extends useCaseOf({
	name: "CreateUser",
	blueprint: UserInput,
	response: UserResponse,
}) {
	override async execute() {
		return { user: new User(this./*@hover*/input) };
	}
}

class RegisterUser extends useCaseOf({
	name: "RegisterUser",
	blueprint: UserInput,
	dependencies: { createUser: CreateUser },
	response: UserResponse,
}) {
	override async execute({ createUser = this.dependencies./*@hover*/createUser } = {}) {
		return await createUser(this.input);
	}
}

const operation = new RegisterUser({ name: "Ana" });
const { /*@hover*/user } = await operation.execute();
await new RegisterUser({ name: "Ana" }).execute({
	createUser: async (/*@hover*/input) => ({ user: new User(input) }),
});
`,
	},
	{
		name: "use case with a service",
		perf: true,
		code: `import { applicationOf, blueprintOf, serviceOf, useCaseOf } from "@afora/core";

interface CacheClient {
	get(key: string): Promise<string | null>;
}
const Cache = serviceOf<CacheClient>("cache");

class GetContent extends useCaseOf({
	name: "GetContent",
	blueprint: blueprintOf((ctx) => ({ key: ctx.string })),
	response: blueprintOf((ctx) => ({ value: ctx.optional.string })),
	dependencies: { cache: Cache },
}) {
	override async execute({ cache = this.dependencies./*@hover*/cache } = {}) {
		return { value: (await cache.get(this.input.key)) ?? undefined };
	}
}

const App = applicationOf({
	name: "content",
	useCases: { GetContent },
	services: { cache: (/*@hover*/scope) => ({ get: async () => null }) },
});
await new App.useCases.GetContent({ key: "home" }).execute();
await new GetContent({ key: "home" }).execute({ cache: { get: async () => "cached" } });
`,
	},
	{
		name: "use case replace",
		perf: true,
		code: `import { blueprintOf, environmentOf, useCaseOf } from "@afora/core";

const Settings = environmentOf(
	blueprintOf((ctx) => ({ GREETING: ctx.string })),
	{ source: () => ({ GREETING: "Hello" }) },
);

class Greet extends useCaseOf({
	name: "Greet",
	blueprint: blueprintOf((ctx) => ({ name: ctx.text })),
	response: blueprintOf((ctx) => ({ text: ctx.string })),
	dependencies: { settings: Settings },
}) {
	override async execute({ settings = this.dependencies.settings } = {}) {
		return { text: \`\${settings.GREETING}, \${this.input.name}\` };
	}
}

class Welcome extends useCaseOf({
	name: "Welcome",
	blueprint: blueprintOf((ctx) => ({ name: ctx.text })),
	response: blueprintOf((ctx) => ({ text: ctx.string })),
	dependencies: { greet: Greet },
}) {
	override async execute({ greet = this.dependencies.greet } = {}) {
		return { text: \`\${(await greet(this.input)).text}!\` };
	}
}

const /*@hover*/nested = await Welcome.run(
	{ name: "Ana" },
	{ replace: [[Settings, { GREETING: "Oi" }]] },
);
const /*@hover*/replaced = await Welcome.run(
	{ name: "Ana" },
	{ replace: [[Greet, async (input) => ({ text: input.name })]] },
);
const /*@hover*/withEvents = await Welcome.run({ name: "Ana" }, { events: true });
`,
	},
	{
		name: "application with",
		perf: true,
		code: `import {
	applicationOf,
	blueprintOf,
	entityOf,
	environmentOf,
	repositoryOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";

const Amount = blueprintOf((ctx) => ({ amount: ctx.number }));
class Payment extends entityOf(Amount) {}
const Payments = repositoryOf({ entity: Payment, actions: ["create", "findById"] });
const Mail = environmentOf(
	blueprintOf((ctx) => ({ MAIL_TO: ctx.email })),
	{ source: () => ({ MAIL_TO: "team@example.com" }) },
);
const Mailer = serviceOf<{ send(to: string): void }>("mailer");

class Quote extends useCaseOf({
	name: "Quote",
	blueprint: Amount,
	response: blueprintOf((ctx) => ({ total: ctx.number })),
	dependencies: { mailer: Mailer },
}) {
	override async execute() {
		return { total: this.input.amount };
	}
}

const Blog = applicationOf({
	name: "blog",
	entities: { Payment },
	environments: { Mail },
	repositories: { Payments },
	useCases: { Quote },
	services: { mailer: () => ({ send: () => {} }) },
});

const /*@hover*/TestBlog = Blog.with({
	services: { mailer: () => ({ send: (_to: string) => {} }) },
	environments: { Mail: { MAIL_TO: "editors@example.com" } },
	repositories: { Payments: { create: async () => { throw new Error("down"); } } },
	useCases: { Quote: async ({ amount }) => ({ total: amount }) },
});
const /*@hover*/Complete = Blog.with(
	{ repositories: { Payments: { create: async () => { throw new Error("down"); } } } },
	{ complete: true },
);
const /*@hover*/Some = Blog.with({}, { complete: ["Payments"] });
`,
	},
	{
		name: "queries",
		perf: true,
		code: `import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, age: ctx.integer, email: ctx.email })),
	{ unique: ["email"] },
) {}

const Users = repositoryOf({
	entity: User,
	actions: ["findMany", "exists", "findPage", "count", "create"],
	deletion: "soft",
});

const /*@hover*/adults = await Users.findMany({
	where: { age: { in: [18, 21] } },
	orderBy: [{ key: "name" }],
	limit: 20,
});
const /*@hover*/page = await Users.findPage({ where: { name: "Ana" } });
await Users.exists({ where: { email: "ana@example.com" } });
`,
	},
	{
		name: "queries with ranges",
		perf: true,
		code: `import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Reading extends entityOf(
	blueprintOf((ctx) => ({
		n0: ctx.integer,
		n1: ctx.string,
		n2: ctx.optional.dateTime,
		n3: ctx.boolean,
		n4: ctx.optional.number,
		n5: ctx.email,
		n6: ctx.integer,
		n7: ctx.string,
		n8: ctx.optional.dateTime,
		n9: ctx.boolean,
		n10: ctx.optional.number,
		n11: ctx.email,
		n12: ctx.integer,
		n13: ctx.string,
		n14: ctx.optional.dateTime,
		n15: ctx.boolean,
		n16: ctx.optional.number,
		n17: ctx.email,
		n18: ctx.integer,
		n19: ctx.string,
		n20: ctx.optional.dateTime,
		n21: ctx.boolean,
		n22: ctx.optional.number,
		n23: ctx.email,
		n24: ctx.integer,
		n25: ctx.string,
		n26: ctx.optional.dateTime,
		n27: ctx.boolean,
		n28: ctx.optional.number,
		n29: ctx.email,
	})),
) {}

const Readings = repositoryOf({
	entity: Reading,
	actions: ["findMany", "count", "create"],
});

const /*@hover*/recent = await Readings.findMany({
	where: { n0: { gte: 18, lt: 65 }, n1: "a", n2: { gt: "2027-01-01T00:00:00Z" } },
	orderBy: [{ key: "n2" }],
});
await Readings.count({ where: { n4: { lte: 0.5 }, createdAt: { gte: "2027-01-01T00:00:00Z" } } });
`,
	},
	{
		name: "steps use case",
		perf: true,
		code: `import { blueprintOf, entityOf, ExceptionLayers, exceptionOf, repositoryOf, useCaseOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email })),
	{ unique: ["email"] },
) {}
const Users = repositoryOf({ entity: User, actions: ["findByEmail", "create"] });
const UserAlreadyExists = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UserAlreadyExists",
	message: "A user with this email already exists.",
});

class Register extends useCaseOf({
	name: "Register",
	blueprint: blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email })),
	response: blueprintOf(() => ({ user: User })),
	dependencies: { users: Users },
	errors: [UserAlreadyExists],
	steps: [
		{ find: "users.findByEmail", args: ["$input.email"], as: "existing" },
		{ ensure: "absent", value: "$existing", error: UserAlreadyExists },
		{ build: User, values: "$input", as: "user" },
		{ create: "users", value: "$user", as: "saved" },
		{ return: { user: "$saved" } },
	],
}) {}

const { /*@hover*/user } = await new Register({ name: "Ana", email: "ana@example.com" }).execute();
`,
	},
	{
		name: "strict steps use case",
		perf: true,
		code: `import { blueprintOf, entityOf, ExceptionLayers, exceptionOf, repositoryOf, useCaseOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email })),
	{ unique: ["email"] },
) {}
const Users = repositoryOf({ entity: User, actions: ["findByEmail", "create"] });
const UserAlreadyExists = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UserAlreadyExists",
	message: "A user with this email already exists.",
});

class Register extends useCaseOf({
	name: "Register",
	blueprint: blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email })),
	response: blueprintOf(() => ({ user: User })),
	dependencies: { users: Users },
	errors: [UserAlreadyExists],
	strictSteps: true,
	steps: [
		{ find: "users.findByEmail", args: ["$input.email"], as: "existing" },
		{ ensure: "absent", value: "$existing", error: UserAlreadyExists },
		{ build: User, values: "$input", as: "user" },
		{ create: "users", value: "$user", as: "saved" },
		{ return: { user: "$saved" } },
	],
}) {}

const { /*@hover*/user } = await new Register({ name: "Ana", email: "ana@example.com" }).execute();
`,
	},
	{
		name: "command and output",
		perf: true,
		code: `import { blueprintOf, commandOf, entityOf, openapi, outputOf, repositoryOf, useCaseOf } from "@afora/core";

class User extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
const Users = repositoryOf({ entity: User, actions: ["create"] });

class CreateUser extends useCaseOf({
	name: "CreateUser",
	blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
	response: blueprintOf(() => ({ user: User })),
	context: blueprintOf((ctx) => ({ userId: ctx.optional.id })),
	dependencies: { users: Users },
}) {
	override async execute({ users = this.dependencies.users } = {}) {
		return { user: await users.create(this.input) };
	}
}

const Accounts = commandOf({ name: "Accounts", useCases: { create: CreateUser }, transaction: true });
const { /*@hover*/user } = await Accounts.run("create", { name: "Ana" }, { context: {} });

const Api = outputOf({
	name: "Api",
	commands: [Accounts],
	pipe: [openapi({ info: { title: "Accounts", version: "1.0.0" } })],
});
const /*@hover*/document = Api.build();
`,
	},
	{
		name: "standard use cases",
		perf: true,
		// One entity: two with plugins cost 75k before any use case.
		code: `import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, status: ctx.string })),
	{ change: ["title", "status"], plugins: (ctx) => [ctx.publishable] },
) {}
const Posts = repositoryOf({
	entity: Post,
	actions: ["findById", "findPage", "create", "update", "delete"],
});

const Blog = commandOf({
	name: "Blog",
	useCases: (/*@hover*/ctx) => ({
		create: ctx./*@hover*/create(Posts, {
			as: "post",
			omit: ["publishedAt"],
			values: { status: "draft" },
		}),
		list: ctx.list(Posts),
		update: ctx.update(Posts),
		publish: ctx.publish(Posts, { set: { status: "published" } }),
		remove: ctx.delete(Posts),
	}),
});
const { /*@hover*/post } = await Blog.run("create", /*@signature*/{ title: "Hi" });
const { /*@hover*/items } = await Blog.run("list", {});
await Blog.run("update", { id: post.id, /*@complete*/ });
`,
	},
	{
		name: "errors: standard use cases",
		perf: false,
		code: `import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";
class Note extends entityOf(blueprintOf((ctx) => ({ text: ctx.string })), { change: ["text"] }) {}
const Notes = repositoryOf({ entity: Note, actions: ["findById", "create"] });
commandOf({
	name: "Notebook",
	useCases: (ctx) => ({
		update: ctx.update(Notes),
		publish: ctx.publish(Notes),
		create: ctx.create(Notes, { omit: ["nope"] }),
		get: ctx.get(Notes, { owner: {} }),
	}),
});
`,
	},
	{
		name: "completions: blueprint context",
		perf: false,
		code: `import { blueprintOf } from "@afora/core";
blueprintOf((ctx) => ({ a: ctx./*@complete*/ }));
blueprintOf((ctx) => ({ a: ctx.optional./*@complete*/ }));
blueprintOf((ctx) => ({ a: ctx.list./*@complete*/ }));
blueprintOf((ctx) => ({ a: ctx.string(/*@signature*/) }));
blueprintOf((/*@hover*/ctx) => ({ a: ctx./*@hover*/email }));
`,
	},
	{
		name: "completions: records and repositories",
		perf: false,
		code: `import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email, slug: ctx.slug })),
	{ unique: ["email"], change: ["name"] },
) {}
const user = new User(/*@signature*/{ name: "a", email: "a@b.co", slug: "a" });
user./*@complete*/;
user.change./*@complete*/;
User./*@complete*/;
const Users = repositoryOf({ entity: User, actions: ["/*@complete*/"] });
`,
	},
	{
		name: "completions: strict steps",
		perf: false,
		code: `import { blueprintOf, entityOf, repositoryOf, useCaseOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email, age: ctx.integer })),
	{ unique: ["email"], change: ["name"] },
) {}
const Users = repositoryOf({ entity: User, actions: ["findByEmail", "create"] });
const Address = blueprintOf((ctx) => ({ zip: ctx.string }));

useCaseOf({
	name: "Rename",
	blueprint: blueprintOf((ctx) => ({ email: ctx.email, name: ctx.string, age: ctx.integer, address: Address })),
	response: blueprintOf(() => ({ user: User })),
	dependencies: { users: Users },
	strictSteps: true,
	steps: [
		{ find: "users.findByEmail", args: ["$/*@complete*/"], as: "user" },
		{ change: "$user", key: "/*@complete*/", value: "$input.name", as: "renamed" },
		{ return: { user: "$/*@complete*/" } },
	],
});
`,
	},
	{
		name: "errors: strict steps",
		perf: false,
		code: `import { blueprintOf, entityOf, repositoryOf, useCaseOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email, age: ctx.integer })),
	{ unique: ["email"] },
) {}
const Users = repositoryOf({ entity: User, actions: ["findByEmail", "create"] });
const Address = blueprintOf((ctx) => ({ zip: ctx.string }));

useCaseOf({
	name: "Register",
	blueprint: blueprintOf((ctx) => ({ email: ctx.email, name: ctx.string, age: ctx.integer, address: Address })),
	response: blueprintOf(() => ({ user: User })),
	dependencies: { users: Users },
	strictSteps: true,
	steps: [
		{ find: "users.findByEmail", args: ["$input.adress.zip"], as: "existing" },
		{ find: "users.findByEmail", args: ["$input.age"], as: "other" },
		{ build: User, values: { name: "$input.name", email: "$input.email", age: "$input.age", nickname: "x" }, as: "user" },
		{ create: "users", value: "$user", as: "saved" },
		{ return: { user: "$saved" } },
	],
});
`,
	},
	{
		name: "client of contracts",
		perf: true,
		code: `import { blueprintOf, clientOf, contractOf, fetchTransport, listOf } from "@afora/core";

const Todo = blueprintOf((ctx) => ({ id: ctx.string, title: ctx.text, done: ctx.boolean }));
const AddTodo = contractOf({
	name: "AddTodo",
	route: { method: "post", path: "/todos", status: 201 },
	blueprint: blueprintOf((ctx) => ({ title: ctx.text })),
	response: blueprintOf(() => ({ todo: Todo })),
});
const ListTodos = contractOf({
	name: "ListTodos",
	route: { method: "get", path: "/todos" },
	blueprint: blueprintOf((ctx) => ({ done: ctx.optional.boolean })),
	response: listOf(Todo),
});

const /*@hover*/api = clientOf({ AddTodo, ListTodos }, { transport: fetchTransport({ baseUrl: "/api" }) });
const { /*@hover*/todo } = await api.AddTodo(/*@signature*/{ title: "Buy milk" });
const /*@hover*/todos = await api.ListTodos();
await api./*@complete*/ListTodos({ done: true });
`,
	},
	{
		name: "remote service",
		perf: true,
		code: `import { applicationOf, blueprintOf, contractOf, fetchTransport, remoteServiceOf, useCaseOf } from "@afora/core";

const Charge = contractOf({
	name: "Charge",
	route: { method: "post", path: "/charges", status: 201 },
	blueprint: blueprintOf((ctx) => ({ amount: ctx.integer, card: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string, amount: ctx.integer })),
});
const /*@hover*/Payments = remoteServiceOf("payments", { Charge }, { transport: fetchTransport({ baseUrl: "/payments" }) });

class Checkout extends useCaseOf({
	name: "Checkout",
	blueprint: blueprintOf((ctx) => ({ amount: ctx.integer, card: ctx.string })),
	response: blueprintOf((ctx) => ({ charge: ctx.string })),
	dependencies: { payments: Payments },
}) {
	override async execute({ payments = this.dependencies.payments } = {}) {
		const /*@hover*/charge = await payments./*@complete*/Charge(/*@signature*/this.input);
		return { charge: charge.id };
	}
}

const Shop = applicationOf({ name: "shop", useCases: { Checkout }, services: { payments: Payments.factory } });
await new Shop.useCases.Checkout({ amount: 1, card: "x" }).execute();
`,
	},
	{
		name: "errors",
		perf: false,
		code: `import { blueprintOf, entityOf, recordOf, repositoryOf } from "@afora/core";
class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, email: ctx.email })),
	{ unique: ["email"], change: ["name"] },
) {}
new User({ name: 1, email: "a@b.co" });
new User({ email: "a@b.co" });
new User({ name: "a", email: "a@b.co", extra: true });
const user = new User({ name: "a", email: "a@b.co" });
user.change.email("b@b.co");
user.change.id("x");
repositoryOf({ entity: User, actions: ["findByName"] });
repositoryOf({ entity: User, actions: ["findManyByEmail"] });
blueprintOf((ctx) => ({ a: ctx.nope }));
recordOf(blueprintOf((ctx) => ({ n: ctx.number })), { unique: ["missing"] });
`,
	},
];
