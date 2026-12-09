import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	type CodegenOptions,
	extractSpec,
	type Spec,
	validateSpec,
} from "../../src";
import {
	type Any,
	buildProject,
	canonical,
	cleanProjects,
	lintAndTypecheck,
} from "./harness";
import type * as MailSupport from "./support/mail";

afterAll(cleanProjects);

/** The `--services` catalog: a builder of `support/mail.ts`, seen from the output directory. */
const OPTIONS: CodegenOptions = {
	services: [
		{
			name: "memoryMail",
			module: "../support/mail",
			export: "memoryMail",
			options: {
				type: "object",
				properties: { from: { type: "string" } },
				additionalProperties: false,
			},
		},
	],
};

/** A mail service from the catalog, with and without options, read by a hand-written use case. */
const mailingSpec: Spec = {
	version: 1,
	name: "mailing",
	output: { dir: "src/domain" },
	services: {
		mail: { use: "memoryMail" },
		alerts: { use: "memoryMail", options: { from: "alerts@example.com" } },
	},
	useCases: {
		Notify: {
			input: { fields: { to: "string" } },
			response: { fields: { sent: "integer" } },
			dependencies: { mail: "mail", alerts: "alerts" },
			implementation: { import: "../handlers/notify#Notify" },
		},
	},
	commands: { Mailing: { useCases: { notify: "Notify" } } },
};

const IMPORTS = { "useCases.Notify": "../handlers/notify#Notify" };

const HANDLERS = {
	"src/handlers/notify.ts": `import { NotifyBase } from "../domain/notify.use-case";

export class Notify extends NotifyBase {
	override async execute() {
		const { mail, alerts } = this.dependencies;
		await mail.send(this.input.to);
		await alerts.send(this.input.to);
		return { sent: mail.outbox().length + alerts.outbox().length };
	}
}
`,
};

describe("JSON -> app -> JSON: services by catalog (#313)", () => {
	test("a spec with services.mail = { use: memoryMail } generates an application that registers it, and extracts to the same spec without an imports entry for it (#313)", async () => {
		expect(validateSpec(mailingSpec, {}, OPTIONS)).toEqual([]);
		const project = await buildProject(
			[{ root: ".", spec: mailingSpec }],
			OPTIONS,
			HANDLERS,
		);
		await lintAndTypecheck(project);
		const { App } = project.domains["."] as Any;

		expect(App.describe().services).toEqual({
			mail: {
				from: "mailing",
				kind: "catalog",
				use: "memoryMail",
				options: {},
			},
			alerts: {
				from: "mailing",
				kind: "catalog",
				use: "memoryMail",
				options: { from: "alerts@example.com" },
			},
		});
		const out = await App.commands.Mailing.run("notify", {
			to: "ada@example.com",
		});
		expect(out).toEqual({ sent: 2 });
		// The copy of support/mail.ts the generated application imports.
		const mail = (await import(
			join(project.dir, "src/support/mail.ts")
		)) as typeof MailSupport;
		expect(mail.delivered).toEqual([
			"noreply -> ada@example.com",
			"alerts@example.com -> ada@example.com",
		]);

		const extracted = extractSpec(App, {
			imports: IMPORTS,
			services: OPTIONS.services,
		});
		expect(validateSpec(extracted, {}, OPTIONS)).toEqual([]);
		expect(canonical(extracted)).toEqual(canonical(mailingSpec));
	}, 180_000);
});
