/** What the recipe and the Worker of the tests use of the types of Workers. */
declare module "cloudflare:workers" {
	export class DurableObject {
		constructor(ctx: unknown, env: unknown);
		fetch?(request: Request): Response | Promise<Response>;
	}
	export const env: {
		REALTIME: {
			idFromName(name: string): unknown;
			get(id: unknown): {
				fetch(request: Request): Promise<Response>;
				publish(
					topic: string,
					event: import("@afora/core").PublishedEvent,
				): Promise<void>;
				kit(): Promise<{ name: string; error?: string }[]>;
			};
		};
	};
}
declare const WebSocketPair: new () => {
	0: WebSocket & { accept(): void };
	1: WebSocket & { accept(): void };
};
interface ResponseInit {
	webSocket?: WebSocket;
}
