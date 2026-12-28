# Notifications

`@afora/notifications` declares a notice once and delivers it over the channels its receiver takes: mail, a box in the application, web push and SMS. A use case says who and what; the package renders each channel, keeps sensitive values out of it, asks what the receiver chose and sends after the transaction commits. All of it is **experimental**.

```bash
bun add @afora/core @afora/notifications
# or: npm install @afora/core @afora/notifications
```

`@afora/core` and `typebox` are peer dependencies; `@afora/mail` is an optional one, for the mail channel. It has four entries:

| Entry                             | What it has                                                                 |
| --------------------------------- | --------------------------------------------------------------------------- |
| `@afora/notifications`            | `notificationOf`, `notifierOf`, the services and the three formulas.        |
| `@afora/notifications/testing`    | `memoryNotifications()` and the contract kit `channelContract`.             |
| `@afora/notifications/mail`       | `mailChannel`, over a mail service of [`@afora/mail`](mail.md).             |
| `@afora/notifications/web-push`   | `webPushChannel` and `pushSubscriptionsOf`, with Web Crypto and `fetch`.    |

## Declaring a notification

<!-- docs:code file: src/order-shipped.ts -->
```ts
import { blueprintOf } from "@afora/core";
import { notificationOf } from "@afora/notifications";

export const OrderShipped = notificationOf({
	name: "orderShipped",
	blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
	channels: {
		mail: {
			subject: "Your order {{orderId}} left",
			text: ({ orderId }) => `Order ${orderId} is on its way.`,
		},
		sms: { text: "Order {{orderId}} left" },
	},
});
```

| Channel | Keys                             |
| ------- | -------------------------------- |
| `mail`  | `subject`, `text`, `html?`       |
| `inApp` | `title`, `text`, `link?`         |
| `push`  | `title`, `body`, `link?`         |
| `sms`   | `text`                           |

A template is a string or a function of the data. In a string, `{{key}}` or `{{key.path}}` names one value of the blueprint; there is no logic. In `html` the values are escaped. A `link` is an `http(s)` URL or a path that starts with one `/`, and its values are URL-encoded. A subject has no line break.

`mutable: false` marks a notice the receiver cannot turn off, and `defaults` says which channels are on until they choose.

**Sensitive values do not reach a channel.** A template receives the data without its sensitive keys, at any depth, whether the key is sensitive by its property or by its record. A string template that names one is refused when the notification is declared; a function that reads one gets `undefined`. The delivery stores the masked data too.

## Sending

`notifierOf(notification)` gives the use case a dependency calls, the use cases to register and the jobs that deliver them:

<!-- docs:code context
import { applicationOf, blueprintOf, inMemoryProvider, useCaseOf } from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { NotificationChannels, notifierOf, Recipients } from "@afora/notifications";
import { memoryNotifications } from "@afora/notifications/testing";
import { OrderShipped } from "./src/order-shipped";
declare const addressBook: (subject: string, channel: string) => string | undefined;
const { mail, sms } = memoryNotifications();
const Deliveries = deliveriesOf();
-->
```ts
const notifier = notifierOf(OrderShipped);

class ShipOrder extends useCaseOf({
	name: "ShipOrder",
	blueprint: blueprintOf((ctx) => ({ orderId: ctx.string, buyer: ctx.string })),
	response: blueprintOf((ctx) => ({ queued: ctx.integer, skipped: ctx.integer })),
	dependencies: { notify: notifier.Send },
}) {
	execute({ notify } = this.dependencies) {
		const { orderId, buyer } = this.input;
		return notify({ to: buyer, data: { orderId } });
	}
}

const App = applicationOf({
	name: "shop",
	provider: inMemoryProvider(),
	entities: { Delivery },
	repositories: { Deliveries },
	useCases: { ...notifier.useCases, ShipOrder },
	delivery: { repository: Deliveries },
	jobs: notifier.jobs(),
	services: {
		[NotificationChannels.name]: () => ({ mail, sms }),
		[Recipients.name]: () => ({
			addressOf: (subject: string, channel: string) => addressBook(subject, channel),
		}),
	},
});
```

- `to` is one subject or up to 1000. The answer is `{ queued, skipped }`.
- `key` makes a call repeated with it queue nothing twice.
- One delivery is written for each receiver and channel, in the transaction of the call: run `ShipOrder` in a command with `transaction: true`, and a rollback sends nothing.
- A receiver with no address for a channel is skipped and counted, not an error.
- A channel that fails is tried again by the [outbox](deliveries.md), without sending again on the channels that worked. A channel that answers `DeliveryRejected` (the address is gone) is not tried again.
- Deliveries run at least once: a message may arrive again when a process stops before it writes that it was sent. Each message carries the `id` of its delivery.

A step calls it as any use case dependency: `{ call: "notify", input: { to, data } }`.

## Preferences

The formula `notificationPreferences` keeps what each receiver chose. Its entity gives two use cases, for the caller only: `preferenceList` and `preferenceSet`.

<!-- docs:code context
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
import { NotificationFormulas, notifierOf } from "@afora/notifications";
import { OrderShipped } from "./src/order-shipped";
-->
```ts
class Preference extends entityOf(blueprintOf(() => ({})), {
	name: "Preference",
	formulas: [
		NotificationFormulas.context.notificationPreferences({
			notifications: ["orderShipped"],
		}),
	],
}) {}

const Preferences = repositoryOf({
	entity: Preference,
	actions: ["findByChoice", "findMany", "create", "update"],
});

const notifier = notifierOf(OrderShipped, { preferences: Preferences });
```

`notifications` names those that may be chosen. Preferences are read when the notice is sent, not when its delivery runs.

## The box in the application

The formula `inbox` is a box of notices for each owner; its repository takes `patch`, so that two calls at once lose nothing. `inboxList` (paged, newest first), `inboxUnread`, `inboxRead`, `inboxReadAll` and `inboxArchive` act on the box of the caller only; a notice of another is a 404. `inboxList` and `inboxUnread` are [live queries](real-time.md).

The box is written by a job of its own, which runs as an operation of a command, so that its events reach the live queries:

<!-- docs:code context
import { blueprintOf, commandOf, entityOf, publishEvents, repositoryOf } from "@afora/core";
import { NotificationFormulas, notificationOf, notifierOf } from "@afora/notifications";
const Mention = notificationOf({
	name: "mention",
	blueprint: blueprintOf((ctx) => ({ by: ctx.string })),
	channels: { inApp: { title: "{{by}}", text: "{{by}}" } },
});
class Notice extends entityOf(blueprintOf(() => ({})), {
	name: "Notice",
	formulas: [NotificationFormulas.context.inbox({})],
}) {}
const Notices = repositoryOf({
	entity: Notice,
	actions: ["findById", "findByDelivery", "findPage", "findMany", "count", "create", "patch"],
});
-->
```ts
const notifier = notifierOf(Mention, { inbox: Notices });

const Desk = commandOf({
	name: "Desk",
	transaction: true,
	useCases: { mention: notifier.useCases.BoxMention },
	events: publishEvents({ publisher: "live", topic: "inbox" }),
});

// The `jobs` of applicationOf.
const jobs = notifier.jobs({ inbox: "Desk.mention" });
```

The entity of the box may have keys of its own only when they are optional (the key of its tenant apart): a notification gives no value for them.

## Web push

<!-- docs:code context
import type { Devices } from "./src/devices";
declare const env: { VAPID_PUBLIC_KEY: string; VAPID_PRIVATE_KEY: string };
declare const App: { repositories: { Devices: typeof Devices } };
-->
<!-- docs:code file: src/devices.ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
import { NotificationFormulas } from "@afora/notifications";
class Device extends entityOf(blueprintOf(() => ({})), {
	name: "Device",
	formulas: [NotificationFormulas.context.pushSubscriptions({})],
}) {}
export const Devices = repositoryOf({
	entity: Device,
	actions: ["findByEndpoint", "findMany", "create", "delete"],
});
-->
```ts
import { pushSubscriptionsOf, webPushChannel } from "@afora/notifications/web-push";

const push = webPushChannel({
	vapid: {
		publicKey: env.VAPID_PUBLIC_KEY,
		privateKey: env.VAPID_PRIVATE_KEY,
		subject: "mailto:push@example.com",
	},
	subscriptions: pushSubscriptionsOf(() => App.repositories.Devices),
});
```

The formula `pushSubscriptions` keeps the devices: `pushSubscribe` (with the `endpoint`, `p256dh` and `auth` of the browser) and `pushUnsubscribe`, for the caller only. The three are sensitive: no answer, log, trace or error shows them. The channel reads the devices of the receiver, so `addressOf(subject, "push")` only has to answer something for who may be reached.

- The message is encrypted for each device (RFC 8291) and signed with VAPID (RFC 8292). Its payload, `{ id, notification, title, body, link? }`, holds at most 3993 bytes; use `id` as the `tag` in the service worker, to replace a message received twice.
- A request goes only to the `https` URL, on the default port, of a host of a push service (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com`, `*.push.apple.com`, or one of `hosts`). Redirects are not followed, and the body of the answer is not read.
- Devices are reached five at a time, 10 seconds each and 30 seconds for all (`timeoutMs`, `totalTimeoutMs`): under the lease of a delivery, 5 minutes, so that no second worker starts while the first still sends. Keep the total under the lease if you change either.
- A device answered with 404 or 410 is removed.
- An owner keeps 20 devices. Two subscriptions at once may leave more for a moment: only the newest 20 are reached, and the next subscription removes the rest.

## Testing

`memoryNotifications()` gives the four channels, each keeping what it was sent. `channelContract` checks a channel of your own, an SMS provider for instance.

## In afora.json

`notifications` names each notice, `notificationChannels` what delivers each channel and `recipients` the function that says where a receiver is. A use case depends on `Notify<Name>` and calls it from a step; the box is `Box<Name>`, which the command `inbox.operation` names holds.

```json afora:partial
{
  "delivery": {},
  "notifications": {
    "mention": {
      "blueprint": "MentionData",
      "channels": {
        "mail": { "subject": "{{by}} mentioned you", "text": "In {{post}}" },
        "inApp": { "title": "{{by}}", "text": "In {{post}}" }
      },
      "preferences": "Preferences",
      "inbox": { "repository": "Notices", "operation": "Desk.mention" }
    }
  },
  "notificationChannels": { "mail": { "service": "mailer", "from": "app@example.com" } },
  "recipients": { "import": "../recipients#recipients" },
  "commands": { "Desk": { "useCases": { "mention": "BoxMention" }, "transaction": true } }
}
```

- `mail` and `sms` name a service of `services`. `push` takes `vapid` (`publicKey` and `privateKey` as `{ "env": "NAME" }`, a literal is refused), `subscriptions`, a repository of devices, and optionally `hosts`.
- The templates are strings. One that names a sensitive or unknown key, `inApp` without a box operation and a channel with no service are refused by `validate`.
- The code is generated into `notifications.ts`, and `extractSpec` writes it back.

## Limits

- **A retry is per channel, not per device.** When one device of a receiver may yet take a push, the delivery runs again, and the devices that took it get it once more.
- **SMS is an interface only.** No provider comes with the package.
- **The addresses behind the push hosts are not checked.** A push request is held to a list of host names; the package does not resolve them or check the IPs they answer with. A host you add to `hosts` is trusted as it is.
- **Unique keys with a tenant, on Drizzle.** A repository with a `scope` needs its unique keys declared within the tenant, and the provider refuses one unique alone: `(tenant, delivery)` for a box, `(tenant, choice)` for preferences. Pass `scope` to `drizzleTableOf`, or declare the index yourself.
- **Devices have no tenant.** A device is a person's in every tenant, so the repository of `pushSubscriptions` takes no `scope`.
- An `afora.json` takes string templates over a declared blueprint. A template written as a function, a record as the data, and a notification inherited with `extends` are TypeScript only.
