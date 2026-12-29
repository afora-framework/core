import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { formulas } from "../../notifications/src/index";
import { keys } from "../../notifications/tests/web-push.fixtures";
import { extractSpec, generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const spec = {
	version: 1,
	name: "shop",
	provider: "inMemory",
	delivery: {},
	publishers: { live: { import: "../hub#hub" } },
	services: {
		mailer: { import: "../mailer#mailer" },
		texts: { import: "../texts#texts" },
	},
	records: { Login: { fields: { token: "string" }, sensitive: ["token"] } },
	blueprints: {
		MentionData: {
			fields: { by: "string", post: "string", key: "Login" },
		},
	},
	entities: {
		Notice: { fields: {}, formulas: ["inbox"] },
		Preference: {
			fields: {},
			formulas: [
				{
					use: "notificationPreferences",
					notifications: ["mention"],
				},
			],
		},
		Device: { fields: {}, formulas: ["pushSubscriptions"] },
	},
	repositories: {
		Notices: {
			entity: "Notice",
			actions: [
				"findById",
				"findByDelivery",
				"findPage",
				"findMany",
				"count",
				"create",
				"patch",
			],
		},
		Preferences: {
			entity: "Preference",
			actions: ["findByChoice", "findMany", "create", "update"],
		},
		Devices: {
			entity: "Device",
			actions: ["findByEndpoint", "findMany", "create", "delete"],
		},
	},
	notifications: {
		mention: {
			blueprint: "MentionData",
			channels: {
				mail: { subject: "{{by}} mentioned you", text: "In {{post}}" },
				inApp: { title: "{{by}}", text: "In {{post}}", link: "/p/{{post}}" },
				push: { title: "{{by}}", body: "{{post}}" },
				sms: { text: "{{by}}" },
			},
			defaults: { sms: false },
			preferences: "Preferences",
			inbox: { repository: "Notices", operation: "Desk.mention" },
		},
	},
	notificationChannels: {
		mail: { service: "mailer", from: "app@example.com" },
		push: {
			vapid: {
				publicKey: { env: "VAPID_PUBLIC_KEY" },
				privateKey: { env: "VAPID_PRIVATE_KEY" },
				subject: "mailto:push@example.com",
			},
			subscriptions: "Devices",
		},
		sms: { service: "texts" },
	},
	recipients: { import: "../recipients#recipients" },
	useCases: {
		Mention: {
			input: { fields: { who: "string", post: "string", token: "string" } },
			response: { fields: { queued: "integer" } },
			dependencies: { notify: "NotifyMention" },
			implementation: {
				steps: [
					{
						call: "notify",
						input: {
							to: "$input.who",
							data: {
								by: "eva",
								post: "$input.post",
								key: { token: "$input.token" },
							},
						},
						as: "done",
					},
					{ return: { queued: "$done.queued" } },
				],
			},
		},
	},
	commands: {
		Shop: { useCases: { mention: "Mention" }, transaction: true },
		Desk: { useCases: { mention: "BoxMention" }, transaction: true },
	},
} as unknown as Spec;

const options = { formulas };

const HAND = {
	"src/hub.ts": "export const hub = { publish: async () => {} };\n",
	"src/mailer.ts": `import type { MailService } from "@afora/mail";
export const sent: unknown[] = [];
export const mailer = (): MailService => ({ send: async (mail: unknown) => { sent.push(mail); return { id: "1", accepted: [] }; } }) as never;
`,
	"src/texts.ts": `export const sent: unknown[] = [];
export const texts = () => ({ name: "sms" as const, send: async (message: unknown) => { sent.push(message); } });
`,
	"src/recipients.ts":
		"export const recipients = () => ({ addressOf: (subject: string) => subject });\n",
};

const codes = (value: unknown) =>
	validateSpec(value as Spec, {}, options).map(
		(one) => `${one.path.join(".")}: ${one.message}`,
	);

describe("notifications in a spec", () => {
	test("generate a project that type-checks and keeps keys out of the code (#372)", async () => {
		expect(codes(spec)).toEqual([]);
		const files = generate(spec, {}, options);
		const made = files.find((file) => file.path.endsWith("notifications.ts"));
		expect(made?.contents).toContain("notificationOf(");
		expect(made?.contents).toContain("keys.VAPID_PRIVATE_KEY");
		const dir = await makeProject(files, HAND);
		projects.push(dir);
		const checked = await run(dir, "bunx", "tsc", "-p", "tsconfig.json");
		expect(checked.output).toBe("");

		const domain = await import(join(dir, "src/domain/index.ts"));
		// The application runs: one call, and each channel gets its message.
		process.env.VAPID_PUBLIC_KEY = keys().publicKey;
		process.env.VAPID_PRIVATE_KEY = keys().privateKey;
		const mail = await import(join(dir, "src/mailer.ts"));
		const texts = await import(join(dir, "src/texts.ts"));
		const done = await domain.App.commands.Shop.run("mention", {
			who: "ana",
			post: "p1",
			token: "s3cr3t-marker",
		});
		expect(done).toEqual({ queued: 4 - 1 });
		await domain.App.deliveries.drain();
		expect(mail.sent.map((one: { subject: string }) => one.subject)).toEqual([
			"eva mentioned you",
		]);
		expect(texts.sent).toEqual([]);
		expect(await domain.App.repositories.Notices.count({ where: {} })).toBe(1);

		// And reads back as the spec it came from, with no key in it.
		const extracted = extractSpec(domain.App, {
			formulas,
			outputDir: "src/domain",
			imports: {
				"services.mailer": "../mailer#mailer",
				"services.texts": "../texts#texts",
				"services.recipients": "../recipients#recipients",
				"publishers.live": "../hub#hub",
			},
		});
		expect(extracted.notifications).toEqual(spec.notifications);
		expect(extracted.notificationChannels).toEqual(spec.notificationChannels);
		expect(extracted.recipients).toEqual(spec.recipients);
		expect(codes(extracted)).toEqual([]);
		expect(generate(extracted, {}, options)).toEqual(files);
		expect(JSON.stringify(extracted)).not.toContain(
			process.env.VAPID_PRIVATE_KEY,
		);
	}, 60_000);

	test("names what a template, a box or a channel is missing (#372)", () => {
		const refused = (change: (copy: Record<string, never>) => void) => {
			const copy = structuredClone(spec) as unknown as Record<string, never>;
			change(copy);
			return codes(copy);
		};
		const mention = (copy: Record<string, never>) =>
			// biome-ignore lint/suspicious/noExplicitAny: a spec changed to be wrong
			(copy as any).notifications.mention;
		const channels = (copy: Record<string, never>) =>
			// biome-ignore lint/suspicious/noExplicitAny: a spec changed to be wrong
			(copy as any).notificationChannels;
		const cases: [string, (copy: Record<string, never>) => void][] = [
			[
				"{{key.token}} names a sensitive key",
				(copy) => {
					mention(copy).channels.sms.text = "{{key.token}}";
				},
			],
			[
				'{{nope}} names no key "nope"',
				(copy) => {
					mention(copy).channels.sms.text = "{{nope}}";
				},
			],
			[
				"{{key}} names no one value",
				(copy) => {
					mention(copy).channels.sms.text = "{{key}}";
				},
			],
			[
				'inApp needs "inbox"',
				(copy) => {
					delete mention(copy).inbox;
				},
			],
			[
				'holds "BoxMention"',
				(copy) => {
					mention(copy).inbox.operation = "Shop.mention";
				},
			],
			[
				'No service delivers "sms"',
				(copy) => {
					delete channels(copy).sms;
				},
			],
			[
				'No notification "mentoin" reads these preferences',
				(copy) => {
					// biome-ignore lint/suspicious/noExplicitAny: a spec changed to be wrong
					(copy as any).entities.Preference.formulas[0].notifications = [
						"mention",
						"mentoin",
					];
				},
			],
			[
				'do not list "mention"',
				(copy) => {
					// biome-ignore lint/suspicious/noExplicitAny: a spec changed to be wrong
					(copy as any).entities.Preference.formulas[0].notifications = [
						"other",
					];
				},
			],
			[
				"A key is never written here",
				(copy) => {
					channels(copy).push.vapid.privateKey = "a-literal-key";
				},
			],
			[
				'Give "recipients"',
				(copy) => {
					delete (copy as Record<string, unknown>).recipients;
				},
			],
			[
				'Notifications need "delivery"',
				(copy) => {
					delete (copy as Record<string, unknown>).delivery;
				},
			],
			[
				'needs the formula "pushSubscriptions"',
				(copy) => {
					channels(copy).push.subscriptions = "Notices";
				},
			],
		];
		for (const [message, change] of cases) {
			expect(refused(change).join("\n")).toContain(message);
		}
		// A literal is named, and not repeated.
		expect(
			refused((copy) => {
				channels(copy).push.vapid.privateKey = "a-literal-key";
			}).join(),
		).not.toContain("a-literal-key");
		expect(() =>
			generate(
				{ ...spec, notificationChannels: undefined } as unknown as Spec,
				{},
				options,
			),
		).toThrow();
	});

	/** The same notices, each repository of a team. */
	const scoped = () => {
		// biome-ignore lint/suspicious/noExplicitAny: a spec changed by hand
		const copy = structuredClone(spec) as any;
		for (const name of ["Notice", "Preference"]) {
			copy.entities[name].fields.teamId = "string";
		}
		for (const name of ["Notices", "Preferences"]) {
			copy.repositories[name].scope = { key: "teamId", context: "teamId" };
		}
		copy.useCases.Mention.context = { fields: { teamId: "string" } };
		copy.commands.Shop.context = { fields: { teamId: "string" } };
		copy.commands.Desk.context = { fields: { teamId: "string" } };
		return copy;
	};

	test("with tenants, the generated application loads, sends and reads back (#372)", async () => {
		const tenants = scoped();
		expect(codes(tenants)).toEqual([]);
		const files = generate(tenants as Spec, {}, options);
		const dir = await makeProject(files, HAND);
		projects.push(dir);
		const checked = await run(dir, "bunx", "tsc", "-p", "tsconfig.json");
		expect(checked.output).toBe("");

		const domain = await import(join(dir, "src/domain/index.ts"));
		process.env.VAPID_PUBLIC_KEY = keys().publicKey;
		process.env.VAPID_PRIVATE_KEY = keys().privateKey;
		const done = await domain.App.commands.Shop.run(
			"mention",
			{ who: "ana", post: "p1", token: "s3cr3t-marker" },
			{ context: { teamId: "north" } },
		);
		expect(done).toEqual({ queued: 3 });
		await domain.App.deliveries.drain();
		const mail = await import(join(dir, "src/mailer.ts"));
		expect(mail.sent).toHaveLength(1);

		const extracted = extractSpec(domain.App, {
			formulas,
			outputDir: "src/domain",
			imports: {
				"services.mailer": "../mailer#mailer",
				"services.texts": "../texts#texts",
				"services.recipients": "../recipients#recipients",
				"publishers.live": "../hub#hub",
			},
		});
		expect(extracted.notifications).toEqual(tenants.notifications);
		expect(generate(extracted, {}, options)).toEqual(files);
	}, 60_000);

	test("asks who notifies for the context of the tenant (#372)", () => {
		const forgot = scoped();
		delete forgot.useCases.Mention.context;
		expect(codes(forgot).join("\n")).toContain(
			'useCases.Mention.context: "notify" needs the context key "teamId"',
		);
		const named = structuredClone(spec) as unknown as ReturnType<typeof scoped>;
		named.notifications.mention.tenant = "orgId";
		expect(codes(named).join("\n")).toContain('needs the context key "orgId"');
	});
});
