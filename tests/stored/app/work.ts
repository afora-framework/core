// biome-ignore-all lint/suspicious/noExplicitAny: the library is a parameter, of the version that runs it
/**
 * The application that stores work and accounts: deliveries, idempotency,
 * audit, sessions, links, factors and keys. The library is a parameter, so the
 * recorder of beta 7 declares it with its own packages and the reader with the
 * current source. It may change when the API does; the fixtures may not.
 */

/** The packages of one version. */
export interface Library {
	readonly core: any;
	readonly experimental: any;
	readonly adapters: any;
	readonly drizzle: any;
}

/** Fake, fixed, and long enough for HS256. */
export const WORK_SECRET = "stored-fixtures-fake-secret-0123456789";
export const WORK_PASSWORD = "Not-a-real-password-27";
export const NEW_PASSWORD = "Not-a-real-password-28";
/** Of the shape of a webhook secret, and obviously fake. */
export const WEBHOOK_SECRET = `whsec_${"A".repeat(43)}=`;
export const IDEMPOTENCY_KEY = "stored-idempotency-key-0001";
/** Of the call that was running when the recorder stopped. */
export const HELD_KEY = "stored-idempotency-key-0002";
/** What a call that opens a session is told of its device. */
export const DEVICE = {
	context: { agent: "a browser", address: "203.0.113.7" },
};
const YEARS = 60 * 60 * 24 * 365 * 30;
const LINK_COOKIE = "__Host-email-link";

/** The six digits of an authenticator app, `away` steps from the one of `at`. */
export async function totpAt(
	secret: string,
	at: number,
	away = 0,
): Promise<string> {
	const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
	const bits = [...secret]
		.map((letter) => letters.indexOf(letter).toString(2).padStart(5, "0"))
		.join("");
	const bytes = new Uint8Array(Math.floor(bits.length / 8)).map((_, index) =>
		Number.parseInt(bits.slice(index * 8, index * 8 + 8), 2),
	);
	const key = await crypto.subtle.importKey(
		"raw",
		bytes,
		{ name: "HMAC", hash: "SHA-1" },
		false,
		["sign"],
	);
	const counter = new DataView(new ArrayBuffer(8));
	counter.setBigUint64(0, BigInt(Math.floor(at / 30_000) + away));
	const mac = new DataView(
		await crypto.subtle.sign("HMAC", key, counter.buffer),
	);
	const offset = mac.getUint8(19) & 15;
	const number = (mac.getUint32(offset) & 0x7fffffff) % 1_000_000;
	return String(number).padStart(6, "0");
}

/**
 * The application over `provider`. With `sql`, commands run in transactions,
 * so events go to the outbox; DynamoDB has none, so it publishes nothing.
 */
export function declareWork(
	lib: Library,
	{
		provider,
		sql,
		clock,
	}: {
		readonly provider: unknown;
		readonly sql: boolean;
		readonly clock?: () => number;
	},
) {
	const {
		applicationOf,
		blueprintOf,
		commandOf,
		entityOf,
		eventOf,
		outputOf,
		repositoryOf,
		StdUseCases,
		serviceOf,
		useCaseOf,
		withStatus,
	} = lib.core;
	const experimental = lib.experimental;
	const ctx = StdUseCases.context;
	process.env.STORED_WORK_SECRET = WORK_SECRET;

	/** The names of what ran, in order. */
	const ran: string[] = [];
	const outbox: { readonly to: string; readonly text: string }[] = [];
	const Mail = serviceOf("mail");

	const account = (name: string) =>
		class extends entityOf(
			blueprintOf((c: any) => ({ sessionVersion: c.integer })),
			{
				name,
				versioned: true,
				change: ["sessionVersion"],
				sensitive: ["sessionVersion"],
				plugins: (c: any) => [c.authenticatable, c.verifiable],
			},
		) {};
	const User = account("User");
	const plugged = (name: string, plugin: string, settings: object = {}) =>
		class extends entityOf(
			blueprintOf(() => ({})),
			{ name, plugins: (c: any) => [c[plugin]], ...settings },
		) {};
	class Device extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Device", plugins: (c: any) => [c.session, c.sessionDevice] },
	) {}
	const Factor = plugged("Factor", "secondFactor", { versioned: true });
	const Link = plugged("Link", "accountLink", { versioned: true });
	const EmailLink = plugged("EmailLink", "emailLink", { versioned: true });
	const Identity = plugged("Identity", "identity");
	const Member = plugged("Member", "teamMember", { versioned: true });
	const Invitation = plugged("Invitation", "teamInvitation", {
		versioned: true,
	});
	class Key extends entityOf(
		blueprintOf((c: any) => ({ name: c.string })),
		{
			name: "Key",
			versioned: true,
			change: ["name"],
			plugins: (c: any) => [c.apiKey],
		},
	) {}
	class Reader extends entityOf(
		blueprintOf((c: any) => ({ email: c.email, plan: c.string })),
		{ name: "Reader", unique: ["email"] },
	) {}
	class Workspace extends entityOf(
		blueprintOf((c: any) => ({ title: c.string })),
		{ name: "Workspace" },
	) {}
	class Order extends entityOf(
		blueprintOf((c: any) => ({ item: c.string, status: c.string })),
		{ name: "Order", change: ["status"], emits: () => [Placed, Confirmed] },
	) {
		confirm() {
			this.change.status("confirmed");
			this.emit(Placed);
			this.emit(Confirmed);
		}
	}
	const Placed: any = eventOf("placed", Order, async () => {});
	const Confirmed: any = eventOf("confirmed", Order, async () => {});

	const repository = (entity: object, actions: string[], settings = {}) =>
		repositoryOf({ entity, actions, ...settings });
	const Users = repository(User, [
		"findById",
		"findByEmail",
		"create",
		"update",
		"increment",
		"delete",
	]);
	const Devices = repository(Device, [
		"create",
		"findById",
		"findMany",
		"increment",
		"delete",
	]);
	const Factors = repository(Factor, [
		"findBySubject",
		"findByChallenge",
		"findMany",
		"create",
		"update",
	]);
	const Links = repository(Link, [
		"findBySlot",
		"findByDigest",
		"findMany",
		"create",
		"update",
	]);
	const EmailLinks = repository(EmailLink, [
		"findByEmail",
		"findByDigest",
		"findMany",
		"create",
		"update",
	]);
	const Identities = repository(Identity, [
		"findByIdentity",
		"findMany",
		"create",
	]);
	const Keys = repository(Key, [
		"create",
		"findById",
		"findPage",
		"findMany",
		"update",
	]);
	const Readers = repository(Reader, ["findById", "findByEmail", "create"]);
	const Workspaces = repository(Workspace, [
		"findById",
		"findMany",
		"create",
		"delete",
	]);
	const Members = repository(Member, [
		"findMany",
		"count",
		"create",
		"update",
		"delete",
	]);
	const Invitations = repository(Invitation, [
		"findById",
		"findMany",
		"findCursor",
		"create",
		"update",
		"delete",
	]);
	const Orders = repository(
		Order,
		["create", "findById", "findMany", "update", "delete", "restore"],
		{ audit: true, deletion: "soft" },
	);
	const Deliveries = experimental.deliveriesOf();
	const IdempotencyKeys = experimental.idempotencyKeysOf();
	const AuditEntries = experimental.auditEntriesOf();
	const Endpoints = repository(experimental.WebhookEndpoint, [
		"findById",
		"findMany",
		"create",
		"update",
	]);

	class SendReceipt extends useCaseOf({
		name: "SendReceipt",
		blueprint: blueprintOf((c: any) => ({ note: c.string })),
		response: blueprintOf(() => ({})),
	}) {
		async execute() {
			ran.push(`receipt:${this.input.note}`);
			return {};
		}
	}
	/** Set by the recorder: the job that was running when the process stopped. */
	const stuck = { forever: false };
	class Slow extends useCaseOf({
		name: "Slow",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf(() => ({})),
	}) {
		async execute() {
			ran.push("slow");
			if (stuck.forever) await new Promise(() => {});
			return {};
		}
	}
	class Broken extends useCaseOf({
		name: "Broken",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf(() => ({})),
	}) {
		async execute(): Promise<object> {
			ran.push("broken");
			throw new experimental.DeliveryRejected({
				source: "Broken",
				message: "never succeeds",
			});
		}
	}
	class Place extends useCaseOf({
		name: "Place",
		blueprint: blueprintOf((c: any) => ({ item: c.string })),
		response: blueprintOf((c: any) => ({ id: c.string })),
		dependencies: { orders: Orders },
		route: { method: "post", path: "/orders", statuses: [202] },
		idempotent: true,
	}) {
		async execute({ orders } = this.dependencies) {
			ran.push(`place:${this.input.item}`);
			const order = await orders.create({
				item: this.input.item,
				status: "placed",
			});
			// A status of its own, stored with the answer.
			return withStatus(202, { id: order.id });
		}
	}
	class Confirm extends useCaseOf({
		name: "Confirm",
		blueprint: blueprintOf((c: any) => ({ id: c.string })),
		response: blueprintOf(() => ({})),
		dependencies: { orders: Orders },
	}) {
		async execute({ orders } = this.dependencies) {
			const order = await orders.findById(this.input.id);
			order.confirm();
			await orders.update(order);
			return {};
		}
	}
	/** Run by the subscription to `Order.confirmed`. */
	class Noted extends useCaseOf({
		name: "Noted",
		blueprint: blueprintOf((c: any) => ({ id: c.string })),
		response: blueprintOf(() => ({})),
	}) {
		async execute() {
			ran.push(`noted:${this.input.id}`);
			return {};
		}
	}
	/** Set by the recorder: a call that never ends holds its key. */
	class Hold extends useCaseOf({
		name: "Hold",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf(() => ({})),
		route: { method: "post", path: "/hold" },
		idempotent: true,
	}) {
		async execute() {
			ran.push("hold");
			if (stuck.forever) await new Promise(() => {});
			return {};
		}
	}
	class Who extends useCaseOf({
		name: "Who",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((c: any) => ({ subject: c.string })),
		context: blueprintOf((c: any) => ({ subject: c.string })),
		route: { method: "get", path: "/who" },
		access: { scopes: ["read"], context: { subject: "subject" } },
	}) {
		async execute() {
			return { subject: this.context.subject };
		}
	}

	const roles = {
		boss: ["entries:read", "crew:manage"],
		writer: ["entries:read"],
	};
	const Crew = experimental.teamOf({
		name: "Crew",
		teams: Workspaces,
		members: Members,
		accounts: Users,
		invitations: Invitations,
		context: "workspaceId",
		roles,
		owner: "boss",
		manage: "crew:manage",
		verified: undefined,
	});
	const caller = { context: { userId: "subject" } };
	const team = { team: Crew, access: caller };

	const token = {
		secret: { env: "STORED_WORK_SECRET" },
		issuer: "stored",
		expiresIn: YEARS,
		scopes: ["read"],
		versionFrom: "sessionVersion",
		refresh: { expiresIn: YEARS },
	};
	const attempts = { max: 10, window: { minutes: 15 } };
	const device = { label: "context.agent", address: "context.address" };
	const owner = { key: "id", context: "userId" };
	const factor = { factors: Factors, attempts, owner, access: caller };

	const SendInvite = ctx.teamInviteSend(Workspaces, {
		name: "SendInvite",
		team: Crew,
		mail: Mail,
		url: "https://app.stored.test/join",
	});
	const SendLink = ctx.emailLinkSend(Readers, {
		name: "SendLink",
		links: EmailLinks,
		mail: Mail,
		url: "https://app.stored.test/enter",
		signUp: false,
	});
	const SendVerify = ctx.emailVerifySend(Users, {
		name: "SendVerify",
		links: Links,
		mail: Mail,
		url: "https://app.stored.test/verify",
	});
	const SendReset = ctx.passwordResetSend(Users, {
		name: "SendReset",
		links: Links,
		mail: Mail,
		url: "https://app.stored.test/reset",
	});

	const Auth = commandOf({
		name: "Auth",
		useCases: (c: any) => ({
			register: c.register(Users, {
				omit: ["emailVerifiedAt"],
				values: { sessionVersion: 0 },
			}),
			login: c.login(Users, {
				token,
				sessions: Devices,
				factors: Factors,
				device,
			}),
			verify: c.loginVerify(Users, {
				device,
				token,
				sessions: Devices,
				factors: Factors,
				attempts,
			}),
			refresh: c.refresh(Users, { token, sessions: Devices }),
			start: c.totpStart(Users, { ...factor, issuer: "Stored" }),
			confirm: c.totpConfirm(Users, factor),
			changeEmail: c.changeEmail(Users, {
				job: "sendVerify",
				attempts: { ...attempts, by: "email" },
				owner,
			}),
			verifyEmail: c.emailVerifyFinish(Users, { links: Links }),
			resetStart: c.passwordResetStart(Users, {
				job: "sendReset",
				attempts: { ...attempts, by: "email" },
				route: { method: "post", path: "/reset" },
			}),
			resetFinish: c.passwordResetFinish(Users, {
				links: Links,
				token: { versionFrom: "sessionVersion" },
				job: "sendReset",
			}),
		}),
	});
	const Enter = commandOf({
		name: "Enter",
		useCases: (c: any) => ({
			start: c.emailLinkStart(Readers, {
				job: "sendLink",
				route: { method: "post", path: "/link" },
			}),
			finish: c.emailLinkFinish(Readers, {
				links: EmailLinks,
				token: { secret: token.secret, expiresIn: YEARS },
				route: { method: "post", path: "/enter" },
			}),
		}),
	});
	/** A team locks a row until its transaction ends: SQL only. */
	const Crews =
		sql &&
		commandOf({
			name: "Crews",
			transaction: true,
			useCases: (c: any) => ({
				create: c.teamCreate(Workspaces, team),
				invite: c.teamInvite(Workspaces, { ...team, job: "sendInvite" }),
				join: c.teamJoin(Workspaces, team),
			}),
		});
	const Access = commandOf({
		name: "Access",
		useCases: (c: any) => ({
			create: c.apiKeyCreate(Keys, {
				access: { scopes: ["read"] },
				prefix: "stored_fixture",
				scopes: ["read"],
				route: { method: "post", path: "/keys" },
			}),
			revoke: c.apiKeyRevoke(Keys, {
				access: { scopes: ["read"] },
				route: { method: "post", path: "/keys/revoke" },
			}),
			who: Who,
		}),
	});
	const Held = commandOf({ name: "Held", useCases: { hold: Hold } });
	const Side = commandOf({ name: "Side", useCases: { note: Noted } });
	const Shop = commandOf({
		name: "Shop",
		useCases: { place: Place, confirm: Confirm },
		transaction: sql,
		...(sql && {
			events: experimental.outboxEvents({ publisher: "broker", topic: "t" }),
		}),
	});

	/** What the webhook endpoint received, and whether it answers. */
	const published: string[] = [];
	const endpoint = { down: false };
	const auth = {
		jwt: { secret: token.secret, issuer: "stored" },
		apiKey: { repository: "Keys" },
	};
	const capture = lib.adapters.sinkOf({
		name: "capture",
		build: (operations: unknown, _options: unknown, context: unknown) => ({
			operations,
			context,
		}),
	});
	const app = applicationOf({
		name: "stored",
		provider,
		entities: {
			User,
			Device,
			Factor,
			Link,
			EmailLink,
			Identity,
			Key,
			Reader,
			Workspace,
			Member,
			Invitation,
			Order,
			Delivery: experimental.Delivery,
			IdempotencyKey: experimental.IdempotencyKey,
			AuditEntry: experimental.AuditEntry,
			WebhookEndpoint: experimental.WebhookEndpoint,
		},
		repositories: {
			Users,
			Devices,
			Factors,
			Links,
			EmailLinks,
			Identities,
			Keys,
			Readers,
			Workspaces,
			Members,
			Invitations,
			Orders,
			Deliveries,
			IdempotencyKeys,
			AuditEntries,
			Endpoints,
		},
		useCases: {
			SendReceipt,
			Slow,
			Broken,
			SendInvite,
			SendLink,
			SendReset,
			SendVerify,
		},
		commands: {
			Auth,
			Enter,
			Access,
			Shop,
			Held,
			Side,
			...(Crews && { Crews }),
		},
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Auth, Enter, Access, Shop, Held, ...(Crews ? [Crews] : [])],
				pipe: [capture({ auth })],
			}),
		},
		services: {
			mail: () => ({
				send: async (message: { to: string; text: string }) => {
					outbox.push(message);
				},
			}),
		},
		publishers: {
			broker: experimental.webhookPublisher({
				endpoints: experimental.webhookEndpointsOf(Endpoints),
				fetch: async (_url: string, init: { readonly body: Uint8Array }) => {
					if (endpoint.down) throw new Error("the endpoint is down");
					const { type } = JSON.parse(new TextDecoder().decode(init.body));
					published.push(type);
					return new Response(null);
				},
			}),
		},
		delivery: { repository: Deliveries, retention: { days: 365 } },
		idempotency: { repository: IdempotencyKeys, retention: { days: 365 } },
		audit: { repository: AuditEntries, retention: { days: 3650 } },
		jobs: {
			receipt: { run: SendReceipt },
			broken: { run: Broken },
			slow: { run: Slow, queue: "slow" },
			sendInvite: { run: SendInvite },
			sendLink: { run: SendLink },
			sendReset: { run: SendReset },
			sendVerify: { run: SendVerify },
		},
		...(sql && {
			subscriptions: {
				noteConfirmed: {
					on: "Order.confirmed",
					run: "Side.note",
					input: { id: "$event.id" },
				},
			},
		}),
		queues: { slow: {} },
		schedules: {
			tick: { job: "receipt", every: { minutes: 5 }, input: { note: "tick" } },
		},
		...(clock && { runtime: { clock } }),
	});

	const served = app.outputs.Api.build();
	const table = lib.adapters.compileRoutes(
		served.operations,
		{
			auth,
			docs: { path: "/openapi.json", info: { title: "x", version: "1" } },
		},
		served.context,
		{ source: "stored" },
	);
	/** A call over HTTP, as a client of the version that wrote would make it. */
	const http = async (
		path: string,
		body: unknown,
		headers: Readonly<Record<string, string>> = {},
	) => {
		const route = table.routes.find((each: any) => each.path === path);
		if (!route) throw new Error(`No route ${path}.`);
		const result = await route.handle({
			param: () => undefined,
			query: () => ({}),
			header: (name: string) =>
				headers[name] ??
				(name === "content-type" ? "application/json" : undefined),
			text: () => JSON.stringify(body),
		});
		return { ...result, json: JSON.parse(result.body ?? "null") };
	};

	/** Every stored delivery, of each status. */
	const deliveries = async () =>
		(
			await Promise.all(
				["default", "events", "slow"].flatMap((queue) =>
					["pending", "held", "done", "dead"].map((status) =>
						app.repositories.Deliveries.findMany({
							where: { queue, status },
							limit: 100,
						}),
					),
				),
			)
		)
			.flat()
			.map((row: any) => JSON.parse(JSON.stringify(row)))
			.sort((a: any, b: any) => a.id.localeCompare(b.id));

	/** The token of the last message to `to`. */
	const tokenTo = (to: string) =>
		outbox
			.filter((message) => message.to === to)
			.at(-1)
			?.text.match(/#token=(\S+)/)?.[1];

	return {
		app,
		ran,
		stuck,
		published,
		endpoint,
		outbox,
		http,
		deliveries,
		tokenTo,
		cookie: LINK_COOKIE,
		tables: (dialect: "sqlite" | "postgres") => {
			const table = (entity: object, name: string, options = {}) =>
				lib.drizzle.drizzleTableOf(entity, { dialect, name, ...options });
			return {
				User: table(User, "w_users"),
				Device: table(Device, "w_devices"),
				Factor: table(Factor, "w_factors"),
				Link: table(Link, "w_links"),
				EmailLink: table(EmailLink, "w_email_links"),
				Identity: table(Identity, "w_identities"),
				Key: table(Key, "w_keys"),
				Reader: table(Reader, "w_readers"),
				Workspace: table(Workspace, "w_workspaces"),
				Member: table(Member, "w_members"),
				Invitation: table(Invitation, "w_invitations"),
				Order: table(Order, "w_orders"),
				Delivery: table(experimental.Delivery, "w_deliveries", {
					indexes: experimental.DeliveryIndexes,
				}),
				IdempotencyKey: table(experimental.IdempotencyKey, "w_idempotency"),
				AuditEntry: table(experimental.AuditEntry, "w_audit", {
					indexes: experimental.AuditIndexes,
				}),
				WebhookEndpoint: table(experimental.WebhookEndpoint, "w_endpoints"),
			};
		},
	};
}
