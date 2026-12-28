import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	publishEvents,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { type IRepositoryProvider, jwtOf } from "@afora/core/adapters";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { hono } from "../../hono/src/index";
import { sse, type WsHub, wsHub } from "../../ws/src/index";
import {
	NotificationChannels,
	NotificationFormulas,
	notificationOf,
	notifierOf,
	Recipients,
} from "../src/index";

const SECRET = "AFORA_NOTIFICATIONS_TEST_SECRET";
process.env[SECRET] = "a-secret-of-at-least-thirty-two-characters";
const jwt = jwtOf({ secret: { env: SECRET } });

/** The headers `subject` of the team `teamId` calls with. */
export const as = async (subject: string, teamId = "north") => ({
	authorization: `Bearer ${await jwt.sign({ subject, claims: { teamId } })}`,
});

export const Mention = notificationOf({
	name: "mention",
	blueprint: blueprintOf((ctx) => ({ by: ctx.string, post: ctx.string })),
	channels: {
		inApp: {
			title: "{{by}} mentioned you",
			text: "In {{post}}",
			link: "/posts/{{post}}",
		},
	},
});

class Notice extends entityOf(
	blueprintOf((ctx) => ({ teamId: ctx.string })),
	{
		name: "Notice",
		formulas: [NotificationFormulas.context.inbox({})],
	},
) {}

/** An application with a box for each caller of each team. */
export function boxOf({
	provider = inMemoryProvider() as IRepositoryProvider,
	hub = wsHub() as WsHub,
} = {}) {
	const Notices = repositoryOf({
		entity: Notice,
		actions: [
			"findById",
			"findByDelivery",
			"findPage",
			"findMany",
			"count",
			"create",
			"update",
			"delete",
		],
		scope: { key: "teamId", context: "teamId" },
	});
	const notifier = notifierOf(Mention, { inbox: Notices });
	const resource = resourceOf(Notices, {
		path: "/inbox",
		actions: ["get", "list", "delete"],
		// The tenant of the caller, by their token.
		access: Object.fromEntries(
			["inboxList", "inboxUnread"].map((name) => [
				name,
				{ context: { userId: "subject", teamId: "claims.teamId" } },
			]),
		) as never,
	});
	const context = blueprintOf((ctx) => ({
		userId: ctx.optional.string,
		teamId: ctx.string,
	}));
	const Desk = commandOf({
		name: "Desk",
		transaction: true,
		context,
		useCases: (ctx) => {
			// biome-ignore lint/suspicious/noExplicitAny: the operations of a formula, by name
			const all = (resource as any)(ctx);
			return {
				mention: notifier.useCases.BoxMention as never,
				read: all.inboxRead,
				readAll: all.inboxReadAll,
				archive: all.inboxArchive,
				delete: all.delete,
			};
		},
		events: publishEvents({ publisher: "live", topic: "inbox" }),
	});
	const Reading = commandOf({
		name: "Reading",
		context,
		useCases: (ctx) => {
			// biome-ignore lint/suspicious/noExplicitAny: the operations of a formula, by name
			const all = (resource as any)(ctx);
			return {
				get: all.get,
				list: all.list,
				inbox: all.inboxList,
				unread: all.inboxUnread,
			};
		},
	});
	const Api = outputOf({
		name: "Api",
		commands: [Reading],
		pipe: [
			sse({
				path: "/events",
				topics: [],
				publisher: "live",
				access: { public: true },
				live: { everyMs: 20 },
			}),
			hono({ auth: { jwt: { secret: { env: SECRET } } } }),
		],
	});
	const Deliveries = deliveriesOf();
	const clock = manualClock();
	const App = applicationOf({
		name: "social",
		provider,
		entities: { Notice, Delivery },
		repositories: { Notices, Deliveries },
		useCases: { ...notifier.useCases },
		commands: { Desk, Reading },
		outputs: { Api },
		publishers: { live: hub },
		delivery: { repository: Deliveries },
		jobs: notifier.jobs({ inbox: "Desk.mention" }),
		services: {
			[NotificationChannels.name]: () => ({}),
			[Recipients.name]: () => ({ addressOf: async () => undefined }),
		},
		runtime: { clock },
	} as never);
	// biome-ignore lint/suspicious/noExplicitAny: an application made as never
	const app = App as any;
	const Send = app.useCases.NotifyMention;
	return {
		App: app,
		Entity: Notice,
		hub,
		notifier,
		Notices,
		clock,
		build: () => app.outputs.Api.build(),
		/** Tells `to` of a mention in `teamId`, and delivers it. */
		async mention(to: string, post = "p1", teamId = "north") {
			await new Send(
				{ to, data: { by: "eva", post } },
				{ context: { teamId } },
			).execute();
			await app.deliveries.drain();
		},
		/** An operation as `userId` of `teamId`. */
		run(name: string, input: unknown, userId = "ana", teamId = "north") {
			const command = ["get", "list", "inbox", "unread"].includes(name)
				? app.commands.Reading
				: app.commands.Desk;
			return command.run(name, input, { context: { userId, teamId } });
		},
	};
}
