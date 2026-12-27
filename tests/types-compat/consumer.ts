import {
	blueprintOf,
	checkJsonSchema,
	commandOf,
	type EventDefinition,
	type Exception,
	ExceptionLayers,
	entityOf,
	eventOf,
	exceptionOf,
	guard,
	type IdValue,
	type InMemoryProvider,
	Integer,
	idOf,
	inMemoryProvider,
	type JsonValue,
	Key,
	listOf,
	Meta,
	openapi,
	optionalOf,
	outputOf,
	propertyOf,
	type RecordChange,
	type RecordEffects,
	type RecordValue,
	recordOf,
	repositoryOf,
	Serial,
	type StandardSchemaV1,
	variantOf,
	wrapProvider,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import {
	blueprintOf as clientBlueprintOf,
	contractOf as clientContractOf,
	listOf as clientListOf,
	clientOf,
	handlerTransport,
	type ParseResult,
} from "@afora/core/client";
import { type SliceMask, sliceOf } from "@afora/core/experimental";
import { stepsOf } from "@afora/core/steps";
import { type ContractRunner, providerContract } from "@afora/core/testing";
import { Type } from "typebox";

type Equals<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
		? true
		: false;

const Name = propertyOf({
	name: "name",
	schema: Type.String({ minLength: 3 }),
	preHandle: (value) => value.trim(),
	default: "Jane",
});
const name = new Name("Alice");
export const nameIsString: Equals<typeof name.value, string> = true;

const Address = blueprintOf((ctx) => ({ street: ctx.string, zip: ctx.string }));
const UserBlueprint = blueprintOf((ctx) => ({
	name: ctx.string,
	nickname: ctx.optional.string,
	address: Address,
	billing: optionalOf(Address),
	addresses: listOf(Address),
	tags: listOf(ctx.string, { maxItems: 5 }),
}));

class User extends recordOf(UserBlueprint, { change: ["name", "tags"] }) {}

// toJSON: every key, sensitive ones as the mask.
class Salaried extends recordOf(
	blueprintOf((ctx) => ({ name: ctx.string, salary: ctx.integer })),
	{ sensitive: ["salary"] },
) {}
const salariedJson = new Salaried({ name: "Ana", salary: 1 }).toJSON();
export const jsonIsExact: Equals<
	typeof salariedJson,
	{ readonly name: string; readonly salary: string }
> = true;

const MetadataFields = blueprintOf((ctx) => ({
	blueprint: ctx.string,
	options: ctx.integer,
}));
class MetadataRecord extends recordOf(MetadataFields, {
	change: ["options"],
}) {}
const metadataRecord = new MetadataRecord({ blueprint: "draft", options: 1 });
metadataRecord.change.options(2);
export const metadataBlueprint: Equals<
	(typeof metadataRecord)[typeof Meta]["blueprint"],
	typeof MetadataFields
> = true;
export const metadataValue: Equals<
	RecordValue<MetadataRecord>,
	{ blueprint: string; options: number }
> = true;
export const metadataStaticValue: Equals<
	RecordValue<typeof MetadataRecord>,
	RecordValue<MetadataRecord>
> = true;
// @ts-expect-error metadata cannot be replaced
metadataRecord[Meta] = {
	blueprint: MetadataFields,
	options: MetadataRecord.options,
};

const user = new User({
	name: "Jane",
	address: { street: "Main St", zip: "1" },
	addresses: [],
	tags: ["a"],
});

export const valueIsInferred: Equals<
	RecordValue<User>,
	{
		name: string;
		nickname?: string;
		address: { street: string; zip: string };
		billing?: { street: string; zip: string };
		addresses: { street: string; zip: string }[];
		tags: string[];
	}
> = true;

export const changed: User = user.change.name("Ann").change.tags(["b"]);
// @ts-expect-error only keys listed in `change` get a method
user.change.nickname("x");
// @ts-expect-error the value is typed
user.change.name(1);

export const effects: RecordEffects<User> = {
	name: (value, previous) => {
		const valueIsString: Equals<typeof value, string> = true;
		const previousIsString: Equals<typeof previous, string> = true;
		return [valueIsString, previousIsString];
	},
};

declare const change: RecordChange<User>;
if (change.key === "name") {
	const narrowed: Equals<typeof change.value, string> = true;
	void narrowed;
}

const UserNotCreated = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UserNotCreated",
	message: "Could not create the user.",
});
export const exception: Exception = new UserNotCreated({
	source: "CreateUser",
});
// A member of ExceptionLayers is a type too, as code written for 27.0 uses it.
export const serviceLayer: ExceptionLayers.Service = ExceptionLayers.Service;
export const useCaseLayer: { layer: ExceptionLayers.UseCase } = {
	layer: ExceptionLayers.UseCase,
};

const guarded = guard(
	{ layer: ExceptionLayers.UseCase, source: "CreateUser" },
	() => new Name("abc").value,
	(error, pass) => (error.is(UserNotCreated) ? "abc" : pass()),
);
export const guardedIsString: Equals<typeof guarded, string> = true;

export const nameOutput: Equals<
	StandardSchemaV1.InferOutput<typeof Name>,
	string
> = true;
export const blueprintOutput: Equals<
	StandardSchemaV1.InferOutput<typeof Address>,
	{ street: string; zip: string }
> = true;
const Pin = blueprintOf((ctx) => ({ label: ctx.string }));
const Place = variantOf("kind", { address: Address, pin: Pin });
export const variantOutput: Equals<
	StandardSchemaV1.InferOutput<typeof Place>,
	| { readonly kind: "address"; street: string; zip: string }
	| { readonly kind: "pin"; label: string }
> = true;
const Visit = blueprintOf((ctx) => ({
	at: Place,
	next: ctx.optionalOf(ctx.variantOf("kind", { pin: Pin })),
}));
export const variantInBlueprint: Equals<
	StandardSchemaV1.InferOutput<typeof Visit>,
	{
		next?: { readonly kind: "pin"; label: string };
		at:
			| { readonly kind: "address"; street: string; zip: string }
			| { readonly kind: "pin"; label: string };
	}
> = true;
const OptionalAddress = optionalOf(Address);
export const optionalBlueprintOutput: Equals<
	StandardSchemaV1.InferOutput<typeof OptionalAddress>,
	{ street: string; zip: string } | undefined
> = true;
export const recordOutput: User = {} as StandardSchemaV1.InferOutput<
	typeof User
>;
export const recordInput: Equals<
	StandardSchemaV1.InferInput<typeof User>,
	StandardSchemaV1.InferInput<typeof UserBlueprint>
> = true;

class Member extends entityOf(UserBlueprint, { change: ["name"] }) {}
const member = new Member({
	name: "Jane",
	address: { street: "Main St", zip: "1" },
	addresses: [],
	tags: [],
});
export const memberId: Equals<typeof member.id, string> = true;
export const memberUpdatedAt: Equals<
	typeof member.updatedAt,
	string | undefined
> = true;
export const memberChanged: Member = member.change.name("Ann").destroy();
// @ts-expect-error the identity gets no change method
member.change.id("x");

class Team extends entityOf(
	blueprintOf(() => ({ lead: Member, members: listOf(Member) })),
) {}
export const team = new Team({
	lead: member,
	members: [
		{
			name: "Ann",
			address: { street: "x", zip: "1" },
			addresses: [],
			tags: [],
		},
	],
});

class EventUser extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{
		change: ["name"],
		onCreate: () => UserCreated,
		onUpdate: () => [UserCreated],
		onDelete: () => UserCreated,
	},
) {
	greet(): string {
		return this.name;
	}
	publish(): void {
		this.emit(UserCreated);
	}
}
const UserCreated: EventDefinition = eventOf(
	"user.created",
	EventUser,
	async (entity) => {
		const _inferred: Equals<typeof entity, EventUser> = true;
		entity.greet();
	},
);
const eventUser = new EventUser({ name: "Jane" });
export const changedEventUser: EventUser = eventUser.change.name("Ann");
// @ts-expect-error emit is protected
eventUser.emit(UserCreated);
// @ts-expect-error records cannot define entity events
eventOf("record", User, async () => {});
// @ts-expect-error synchronous handlers are not allowed
eventOf("sync", EventUser, () => {});
// @ts-expect-error handlers must resolve to void
eventOf("result", EventUser, async () => 1);
// @ts-expect-error change inference is preserved
eventUser.change.name(1);
// @ts-expect-error records have no event queue
user.pullEvents();

// UseCase declarations retain inference and abstract contracts across compiler versions.
import {
	listOf as listOfOperations,
	type UseCaseDependencies,
	type UseCaseInput,
	type UseCaseResponse,
	useCaseOf,
	withStatus,
} from "@afora/core";

const OperationInput = blueprintOf((ctx) => ({ name: ctx.string }));
class OperationUser extends entityOf(OperationInput) {}
const OperationOutput = blueprintOf(() => ({ user: OperationUser }));
const CreateOperationBase = useCaseOf({
	name: "CreateOperation",
	blueprint: OperationInput,
	response: OperationOutput,
});
class CreateOperation extends CreateOperationBase {
	override async execute() {
		return { user: new OperationUser(this.input) };
	}
}
const ParentOperationBase = useCaseOf({
	name: "ParentOperation",
	blueprint: OperationInput,
	response: OperationOutput,
	dependencies: { create: CreateOperation },
});
class ParentOperation extends ParentOperationBase {
	override async execute({ create = this.dependencies.create } = {}) {
		return create(this.input);
	}
}
export const operationInputMatches: Equals<
	UseCaseInput<typeof CreateOperation>,
	{ name: string }
> = true;
export const operationResponseMatches: Equals<
	UseCaseResponse<typeof CreateOperation>,
	{ user: OperationUser }
> = true;
export const dependencyMatches: Equals<
	UseCaseDependencies<typeof ParentOperation>["create"],
	(input: { name: string }) => Promise<{ user: OperationUser }>
> = true;
const operation = new ParentOperation({ name: "Ana" });
operation.execute();
new ParentOperation({ name: "Ana" }).execute({
	create: async () => ({ user: new OperationUser({ name: "Stub" }) }),
});
operation.pullEvents();
// @ts-expect-error concrete subclasses must implement execute
class _MissingOperation extends CreateOperationBase {}
// @ts-expect-error abstract declarations cannot be instantiated
new CreateOperationBase({ name: "Ana" });
// @ts-expect-error constructor input is validated by types
new CreateOperation({ name: 42 });
useCaseOf({
	name: "Invalid",
	blueprint: OperationInput,
	response: OperationOutput,
	// @ts-expect-error only concrete UseCases are dependencies
	dependencies: { user: OperationUser },
});
// @ts-expect-error unknown override
operation.execute({ unknown: async () => ({}) });

// A list as the response: execute resolves with a read-only array of the items.
const ListOperationBase = useCaseOf({
	name: "ListOperation",
	blueprint: OperationInput,
	response: listOfOperations(OperationUser),
});
class ListOperation extends ListOperationBase {
	override async execute() {
		return [new OperationUser(this.input)];
	}
}
export const listResponseMatches: Equals<
	UseCaseResponse<typeof ListOperation>,
	readonly OperationUser[]
> = true;
export const listExecuteMatches: Equals<
	Awaited<ReturnType<InstanceType<typeof ListOperationBase>["execute"]>>,
	readonly OperationUser[]
> = true;

// A status chosen at run time: execute accepts withStatus, a call gives the body.
class StatusOperation extends ListOperationBase {
	override async execute() {
		const body = [new OperationUser(this.input)];
		return body.length > 1 ? body : withStatus(503, body);
	}
}
export const statusExecuteMatches: Equals<
	Awaited<ReturnType<StatusOperation["execute"]>>,
	OperationUser[]
> = true;
export const statusIsBody: OperationUser[] = withStatus(503, [
	new OperationUser({ name: "a" }),
]);

// Record plugins
import {
	hasPlugin,
	repositoryOf as pluginRepositoryOf,
	recordPluginCatalogOf,
	recordPluginOf,
	StdRecordPlugins,
} from "@afora/core";

class SluggedRecord extends recordOf(
	blueprintOf((ctx) => ({ slug: ctx.slug, code: ctx.string })),
	{ unique: ["code"], change: ["code"] },
) {
	get path(): string {
		return `/${this.slug}`;
	}
}
const Slugged = recordPluginOf("slugged", SluggedRecord);

class PluggedPost extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ plugins: (ctx) => [ctx.publishable, Slugged] },
) {}
const plugged = new PluggedPost({ title: "Hi", slug: "hi", code: "a" });
export const pluginKey: Equals<typeof plugged.slug, string> = true;
export const pluginGetter: Equals<typeof plugged.path, string> = true;
export const pluginMethod: Equals<
	ReturnType<typeof plugged.publish>,
	PluggedPost
> = true;
plugged.change.code("b");
// @ts-expect-error the keys of a plugin are required like any other
new PluggedPost({ title: "Hi" });
entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		// @ts-expect-error the context has only the catalog's plugins
		plugins: (ctx) => [ctx.nope],
	},
);

const PluggedPosts = pluginRepositoryOf({
	entity: PluggedPost,
	actions: ["findBySlug", "findByCode"],
});
PluggedPosts.findByCode("a");
pluginRepositoryOf({
	entity: PluggedPost,
	// @ts-expect-error title is not unique
	actions: ["findByTitle"],
});

const anything: unknown = plugged;
if (hasPlugin(anything, Slugged)) {
	const path: string = anything.path;
	path.toUpperCase();
}
recordPluginCatalogOf(Slugged, ...StdRecordPlugins.list).resolve("slugged");

// Applications: names are inferred, also through `extends` and `extend`.
import {
	blueprintOf as appBlueprintOf,
	entityOf as appEntityOf,
	applicationOf as appOf,
	repositoryOf as appRepositoryOf,
	type RepositoryInstance,
} from "@afora/core";

const AppUser = appEntityOf(appBlueprintOf((ctx) => ({ name: ctx.string })));
const AppUsers = appRepositoryOf({
	entity: AppUser,
	actions: ["findById", "create"],
});
const AuthApp = appOf({
	name: "auth",
	entities: { AppUser },
	repositories: { AppUsers },
});
const ChildApp = appOf({ name: "child", extends: [AuthApp] });
const sameUsers: typeof AppUsers = ChildApp.repositories.AppUsers;
const namedUsers: RepositoryInstance<typeof AppUsers> =
	ChildApp.repositories.AppUsers;
const namedFrom: Equals<
	RepositoryInstance<typeof AppUsers>,
	typeof AppUsers
> = true;
async function firstUser(users: RepositoryInstance<typeof AppUsers>) {
	return users.create({ name: "Ana" });
}
void namedUsers;
void namedFrom;
void firstUser;
// @ts-expect-error not a repository
export type NotARepository = RepositoryInstance<string>;
const extendedUsers: typeof AppUsers = appOf({ name: "x" }).extend(AuthApp)
	.repositories.AppUsers;
void sameUsers;
void extendedUsers;
// @ts-expect-error an unregistered name
ChildApp.repositories.Nope;

// the experimental subpath
const SlicedAddress = sliceOf(Address, { zip: true });
export const slicedKeys: Equals<keyof typeof SlicedAddress.properties, "zip"> =
	true;
export type AddressMask = SliceMask<typeof Address.properties>;

// stepsOf gives the list it takes, so the checks of strictSteps reach into it.
export class OnTheEngine extends useCaseOf({
	name: "OnTheEngine",
	blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
	response: blueprintOf((ctx) => ({ name: ctx.string })),
	strictSteps: true,
	steps: stepsOf([{ return: { name: "$input.name" } }]),
}) {}
export class OffTheEngine extends useCaseOf({
	name: "OffTheEngine",
	blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
	response: blueprintOf((ctx) => ({ name: ctx.string })),
	strictSteps: true,
	// @ts-expect-error the input has no such key
	steps: stepsOf([{ return: { name: "$input.nope" } }]),
}) {}

// The provider contract kit is runner-agnostic.
declare const runner: ContractRunner;
declare const makeProvider: () => IRepositoryProvider;
providerContract(runner, makeProvider, { transactions: false });

// wrapProvider keeps the type of the provider; args are typed by operation.
const wrapped = wrapProvider(inMemoryProvider(), {
	async around(call, next) {
		if (call.operation === "remove") {
			const id: IdValue = call.args[0];
			void id;
		}
		return next();
	},
});
export const wrappedType: Equals<typeof wrapped, InMemoryProvider> = true;

// Queries, steps, commands and outputs (1.0).
class ClubMember extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		age: ctx.integer,
		email: ctx.email,
	})),
	{ unique: ["email"] },
) {}
const ClubMembers = repositoryOf({
	entity: ClubMember,
	actions: ["findByEmail", "findMany", "findPage", "create"],
	deletion: "soft",
});
export const adults: Promise<ClubMember[]> = ClubMembers.findMany({
	where: { age: { in: [18, 21] } },
	orderBy: [{ key: "name", direction: "desc" }],
	limit: 10,
});
// @ts-expect-error an unknown query key
ClubMembers.findMany({ where: { nope: 1 } });

const ClubMemberExists = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "ClubMemberExists",
	message: "The member exists.",
});
class Join extends useCaseOf({
	name: "Join",
	blueprint: blueprintOf((ctx) => ({
		name: ctx.string,
		age: ctx.integer,
		email: ctx.email,
	})),
	response: blueprintOf(() => ({ member: ClubMember })),
	context: blueprintOf((ctx) => ({ actor: ctx.optional.string })),
	dependencies: { members: ClubMembers },
	errors: [ClubMemberExists],
	steps: [
		{ find: "members.findByEmail", args: ["$input.email"], as: "existing" },
		{ ensure: "absent", value: "$existing", error: ClubMemberExists },
		{ create: "members", value: "$input", as: "member" },
		{ return: { member: "$member" } },
	],
}) {}
const BadInput = blueprintOf((ctx) => ({ email: ctx.email }));
const BadResponse = blueprintOf(() => ({}));
const badDependencies = { members: ClubMembers };
// biome-ignore format: TypeScript 5 and 7 report the overload on different lines of a multi-line call
// @ts-expect-error a find of an action the repository lacks
useCaseOf({ name: "Bad", blueprint: BadInput, response: BadResponse, dependencies: badDependencies, steps: [{ find: "members.findById", args: ["$input.email"] }, { return: {} }] });

// strictSteps: references, args and values checked against what they name.
const JoinInput = blueprintOf((ctx) => ({
	name: ctx.string,
	age: ctx.integer,
	email: ctx.email,
}));
export class StrictJoin extends useCaseOf({
	name: "StrictJoin",
	blueprint: JoinInput,
	response: blueprintOf((ctx) => ({
		member: ClubMember,
		actor: ctx.optional.string,
	})),
	context: blueprintOf((ctx) => ({ actor: ctx.optional.string })),
	dependencies: { members: ClubMembers },
	errors: [ClubMemberExists],
	strictSteps: true,
	steps: [
		{ find: "members.findByEmail", args: ["$input.email"], as: "existing" },
		{ ensure: "absent", value: "$existing.email", error: ClubMemberExists },
		{
			build: ClubMember,
			values: { name: "$input.name", age: "$input.age", email: "$input.email" },
			as: "built",
		},
		{ create: "members", value: "$built", as: "member" },
		{ return: { member: "$member", actor: "$context.actor" } },
	],
}) {}
// biome-ignore format: one error per line, on the line TypeScript 5 and 7 report
useCaseOf({ name: "BadSteps", blueprint: JoinInput, response: BadResponse, dependencies: badDependencies, errors: [ClubMemberExists], strictSteps: true, steps: [
	// @ts-expect-error a reference to a key the input lacks
	{ find: "members.findByEmail", args: ["$input.emial"], as: "a" },
	// @ts-expect-error an arg of the wrong type
	{ find: "members.findByEmail", args: ["$input.age"], as: "b" },
	// @ts-expect-error a value the record does not declare
	{ build: ClubMember, values: { name: "$input.name", age: 1, email: "$input.email", nope: 1 }, as: "c" },
	// @ts-expect-error a name bound by no earlier step
	{ ensure: "exists", value: "$later", error: ClubMemberExists },
	{ return: {} },
] });

const Club = commandOf({
	name: "Club",
	useCases: { join: Join },
	transaction: true,
});
export const joined: Promise<{ readonly member: ClubMember }> = Club.run(
	"join",
	{ name: "Ana", age: 30, email: "ana@example.com" },
	{ context: {} },
);
// @ts-expect-error an unknown operation
Club.run("leave", {});

// The standard use cases, picked from the context of commandOf.
class Article extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ change: ["title"], plugins: (ctx) => [ctx.publishable] },
) {}
const Articles = repositoryOf({
	entity: Article,
	deletion: "soft",
	actions: ["findById", "findPage", "create", "update", "delete", "restore"],
});
const Editorial = commandOf({
	name: "Editorial",
	useCases: (ctx) => ({
		create: ctx.create(Articles, { as: "article", omit: ["publishedAt"] }),
		list: ctx.list(Articles),
		update: ctx.update(Articles),
		publish: ctx.publish(Articles),
		remove: ctx.delete(Articles),
		restore: ctx.restore(Articles),
		join: Join,
	}),
});
export const written: Promise<{ readonly article: Article }> = Editorial.run(
	"create",
	{ title: "Hello" },
);
export const edited: Promise<{ readonly item: Article }> = Editorial.run(
	"update",
	{ id: "0190a6a0-0000-7000-8000-000000000001", title: "Hi" },
);
export const listed: Promise<{
	readonly items: Article[];
	readonly total: number;
	readonly limit: number;
	readonly offset: number;
}> = Editorial.run("list", {});
// @ts-expect-error Articles has no findByEmail action, and Article is not authenticatable
commandOf({ name: "Bad", useCases: (ctx) => ({ login: ctx.login(Articles) }) });

// before and after, typed by the repository and the other options.
const Reviewed = commandOf({
	name: "Reviewed",
	useCases: (ctx) => ({
		create: ctx.create(Articles, {
			omit: ["publishedAt"],
			dependencies: { members: ClubMembers },
			throws: [ClubMemberExists],
			before: async ({ input, dependencies }) => {
				const title: string = input.title;
				await dependencies.members.findByEmail(title);
				return { ...input, title: title.trim() };
			},
			after: ({ entity }) => {
				const created: Article = entity;
				return created;
			},
		}),
		update: ctx.update(Articles, {
			before: ({ input, entity }) => {
				const current: string = entity.title;
				if (input.title === current) return;
				return input;
			},
		}),
	}),
});
export const reviewed: Promise<{ readonly item: Article }> = Reviewed.run(
	"create",
	{ title: "Hello" },
);
// biome-ignore format: the error is reported on one line by every version
// @ts-expect-error get does not write, so it takes no before
commandOf({ name: "Bad", useCases: (ctx) => ({ get: ctx.get(Articles, { before: () => {} }) }) });

// JSON, any or checked by a schema.
const Doc = recordOf(
	blueprintOf((ctx) => ({
		data: ctx.json,
		seo: ctx.jsonOf({
			schema: {
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
		}),
	})),
);
const doc = new Doc({ data: [1, "a"], seo: { title: "Home" } });
export const docData: JsonValue = doc.data;
export const seoTitle: string = doc.seo.title;
export const checked: { body: string } = checkJsonSchema(
	{
		type: "object",
		properties: { body: { type: "string" } },
		required: ["body"],
	},
	{ body: "Hi" },
);

const ClubApi = outputOf({
	name: "ClubApi",
	commands: [Club],
	pipe: [openapi({ info: { title: "Club", version: "1.0.0" } })],
});
export const clubDocument = ClubApi.build();

// The started application, typed by augmenting `Register` once per project.
import { useApplication as useAppOf } from "@afora/core";

declare module "@afora/core" {
	interface Register {
		application: typeof AuthApp;
	}
}
const registered: Equals<ReturnType<typeof useAppOf>, typeof AuthApp> = true;
void registered;
const fromAnywhere: typeof AppUsers = useAppOf().get(AppUsers);
void fromAnywhere;

// A route on the use case: as a setting, and as a standard class decorator.
import { Route, type RouteDeclaration } from "@afora/core";

const RoutedInput = blueprintOf((ctx) => ({
	slug: ctx.string,
	page: ctx.integer,
	session: ctx.string,
}));
const RoutedResponse = blueprintOf((ctx) => ({ total: ctx.integer }));
class RoutedBySetting extends useCaseOf({
	name: "RoutedBySetting",
	blueprint: RoutedInput,
	response: RoutedResponse,
	route: { method: "GET", path: "/posts/{slug}", cookie: { session: "sid" } },
}) {
	override async execute() {
		return { total: this.input.page };
	}
}
@Route("PUT", "/posts/{slug}", {
	query: ["page"],
	cookie: { session: "sid" },
})
class RoutedByDecorator extends useCaseOf({
	name: "RoutedByDecorator",
	blueprint: RoutedInput,
	response: RoutedResponse,
}) {
	override async execute() {
		return { total: this.input.page };
	}
}
export const routes: (RouteDeclaration | undefined)[] = [
	RoutedBySetting.route,
	RoutedByDecorator.route,
];
useCaseOf({
	name: "Bad",
	blueprint: RoutedInput,
	response: RoutedResponse,
	// @ts-expect-error a route has no such method
	route: { method: "head" },
});

// Per-entity id strategies: the id type follows the strategy; a natural key is required.
class Setting extends entityOf(
	blueprintOf((ctx) => ({ value: ctx.string })),
	{ id: Key },
) {}
export const settingId: string = new Setting({ id: "seo", value: "on" }).id;
// @ts-expect-error: the input of an entity with a natural key holds its id.
new Setting({ value: "on" });
class Ticket extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		id: idOf(Integer, () => 1),
	},
) {}
export const ticketId: number = new Ticket({ title: "a" }).id;
// Ids the database assigns: built without one, typed as the stored number.
class Numbered extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ id: Serial },
) {}
export const numberedId: number = new Numbered({ title: "a" }).id;
export const numberedRepository = repositoryOf({
	entity: Numbered,
	actions: ["create", "findById"],
});
export const numberedFind: Equals<
	Parameters<typeof numberedRepository.findById>[0],
	number
> = true;

// The client entry gives the same blueprints: one made there is a field, a
// list item and a record of the main entry, with the same inferred value.
const ClientTag = clientBlueprintOf((ctx) => ({ label: ctx.string }));
class Tagged extends recordOf(
	blueprintOf(() => ({ tag: ClientTag, tags: clientListOf(ClientTag) })),
) {}
export const taggedLabel: string = new Tagged({
	tag: { label: "a" },
	tags: [],
}).tag.label;
export const clientParse: Equals<
	ReturnType<typeof ClientTag.safeParse>,
	ParseResult<{ label: string }>
> = true;

// #306: a client of contracts takes the input of each one and resolves with its response.
const AddTag = clientContractOf({
	name: "AddTag",
	route: { method: "post", path: "/tags" },
	blueprint: clientBlueprintOf((ctx) => ({ label: ctx.string })),
	response: clientBlueprintOf(() => ({ tag: ClientTag })),
});
const tagsApi = clientOf(
	{ AddTag },
	{
		transport: handlerTransport({
			fetch: async () => Response.json({ tag: { label: "a" } }),
		}),
	},
);
export const addTagInput: Equals<
	Parameters<typeof tagsApi.AddTag>[0],
	{ label: string }
> = true;
export const addTagResult: Equals<
	Awaited<ReturnType<typeof tagsApi.AddTag>>,
	{ tag: { label: string } }
> = true;
// @ts-expect-error: the input of AddTag has a label
export const wrongTag = () => tagsApi.AddTag({ name: "a" });

// #246: a use case dependency is assignable to RepositoryInstance of its declaration.
class UsesUsers extends useCaseOf({
	name: "UsesUsers",
	blueprint: appBlueprintOf((ctx) => ({ name: ctx.string })),
	response: appBlueprintOf((ctx) => ({ id: ctx.string })),
	dependencies: { users: AppUsers },
}) {
	override async execute({ users = this.dependencies.users } = {}) {
		const shared: RepositoryInstance<typeof AppUsers> = this.dependencies.users;
		const created = await firstUser(shared);
		const same: Equals<
			typeof users,
			RepositoryInstance<typeof AppUsers>
		> = true;
		void same;
		return { id: created.id };
	}
}
export const usesUsers = UsesUsers;
