/**
 * The server of the image, with a way in for the test: no route pays at the
 * memory gateway, which lives in this process. scripts/e2e.ts mounts this file
 * into the container; it is not in the image.
 */
import "../src/server.ts";
import { gateway } from "../src/gateway.ts";

Bun.serve({
	port: 3999,
	async fetch(request) {
		const { redirectUrl } = (await request.json()) as { redirectUrl: string };
		const paid = await gateway().completeCheckout(
			redirectUrl.split("/").at(-1) as string,
		);
		const webhook = await gateway().webhookOf([
			gateway().raise("subscription.started", paid.id),
		]);
		const names = ["webhook-id", "webhook-timestamp", "webhook-signature"];
		return Response.json({
			headers: Object.fromEntries(
				names.map((name) => [name, webhook.header(name)]),
			),
			body: new TextDecoder().decode(webhook.body),
		});
	},
});
