# @afora/notifications

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

Notices for the users of an [afora](https://github.com/afora-framework/core#readme) application: you declare one once, and it is rendered for each channel it has, mail, a box in the application, web push and SMS. **Experimental.** SMS is an interface, with no provider, and web push was tested against a fake push service, not in a real browser.

```bash
bun add @afora/core @afora/notifications
# or: npm install @afora/core @afora/notifications
```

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
		inApp: {
			title: "Order shipped",
			text: "Order {{orderId}}",
			link: "/orders/{{orderId}}",
		},
	},
});
```

The guide, with sending, preferences, the box, web push and the limits: [docs/notifications.md](https://github.com/afora-framework/core/blob/main/docs/notifications.md).
