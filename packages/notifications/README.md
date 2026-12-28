# @afora/notifications

One notice, declared once, rendered for each channel it has: mail, the application, push and SMS. Experimental.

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
