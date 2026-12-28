import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { stages as hono } from "../../hono/src/index";
import { formulas } from "../../notifications/src/index";
import { stages as ws } from "../../ws/src/index";
import { generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject, run } from "./project";

const GUIDE = readFileSync(
	resolve(import.meta.dir, "../../../docs/notifications.md"),
	"utf8",
);

/** The block of the guide that is the file `path` of its application. */
function file(path: string): string {
	const found = GUIDE.split(`<!-- docs:code file: ${path} -->\n\`\`\`ts\n`)[1];
	if (found === undefined) throw new Error(`No block ${path}`);
	return found.slice(0, found.indexOf("\n```"));
}

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/**
 * The application of the guide, running: a mention reaches the mail and the
 * box, the box says so on its topic, and turned off it sends no mail.
 */
async function works(
	// biome-ignore lint/suspicious/noExplicitAny: an application loaded from the guide
	App: any,
	hub: { subscribe(topic: string, socket: never): void },
	mail: { readonly outbox: readonly unknown[] },
) {
	const topics: string[] = [];
	hub.subscribe("inbox", {
		send: (message: string) => topics.push(JSON.parse(message).topic),
	} as never);
	const as = { context: { userId: "ana" } };
	const write = () =>
		App.commands.Posts.run("write", { to: "ana", post: "p1" });

	await write();
	await App.deliveries.drain();
	expect(mail.outbox).toHaveLength(1);
	expect(topics).toContain("inbox");
	const box = await App.commands.Inbox.run("inboxList", {}, as);
	expect(box.items).toHaveLength(1);
	await App.commands.Inbox.run("inboxReadAll", {}, as);
	await App.commands.Choices.run(
		"preferenceSet",
		{ notification: "mention", channel: "mail", enabled: false },
		as,
	);
	await write();
	await App.deliveries.drain();
	expect(mail.outbox).toHaveLength(1);
}

process.env.JWT_SECRET = "a-secret-of-at-least-thirty-two-characters";

test("the TypeScript application of the guide works by itself (#372)", async () => {
	const dir = await makeProject([], { "src/app.ts": file("src/app.ts") });
	projects.push(dir);
	const checked = await run(dir, "bunx", "tsc", "-p", "tsconfig.json");
	expect(checked.output).toBe("");
	const app = await import(join(dir, "src/app.ts"));
	expect(app.App.outputs.Api.build()).toBeDefined();
	await works(app.App, app.hub, app.mail);
}, 60_000);

test("the afora.json of the guide works by itself (#372)", async () => {
	const block = GUIDE.split("```json afora\n")[1] as string;
	const spec = JSON.parse(block.slice(0, block.indexOf("\n```"))) as Spec;
	const options = { formulas, stages: [...hono, ...ws] as never };
	expect(validateSpec(spec, {}, options)).toEqual([]);
	const dir = await makeProject(generate(spec, {}, options), {
		"src/hub.ts": file("src/hub.ts"),
		"src/mailer.ts": file("src/mailer.ts"),
		"src/recipients.ts": file("src/recipients.ts"),
	});
	projects.push(dir);
	const checked = await run(dir, "bunx", "tsc", "-p", "tsconfig.json");
	expect(checked.output).toBe("");
	const { App } = await import(join(dir, "src/domain/index.ts"));
	const { hub } = await import(join(dir, "src/hub.ts"));
	const { sent } = await import(join(dir, "src/mailer.ts"));
	expect(App.outputs.Api.build()).toBeDefined();
	await works(App, hub, sent);
}, 60_000);
