import { applicationOf } from "../../core/application/application";
import { ExceptionLayers } from "../../core/exception/enums/exception-layers";
import { exceptionOf } from "../../core/exception/exception";
import { outputOf } from "../../core/output/output";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { useCaseOf } from "../../core/use-case/use-case";
import { blueprintOf } from "../../std/blueprint";
import { commandOf } from "../../std/command";
import { IdempotencyKey, idempotencyKeysOf } from "../../std/idempotency";
import { Account, Note, Person } from "./entities";
import { clientOf } from "./http";
import { holds, same, succeeded, together } from "./support";
import type { Guarantee } from "./types";

const PIN = "pin-of-the-account-7319";

const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "GuaranteeRefused",
	message: "The account may not do this.",
});

const accountsOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Account, provider, actions: ["findMany", "count"] });
const notesOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Note,
		provider,
		actions: ["create", "findMany"],
	});

/** An application served over HTTP; each operation has a careless variant beside it. */
function apiOf(provider: IRepositoryProvider) {
	const Accounts = repositoryOf({ entity: Account, actions: ["create"] });
	const Notes = repositoryOf({
		entity: Note,
		actions: ["findById", "update"],
	});
	const IdempotencyKeys = idempotencyKeysOf();
	const input = blueprintOf((ctx) => ({ email: ctx.string, pin: ctx.string }));
	const of = ({ email, pin }: { email: string; pin: string }) => ({
		email,
		pin,
		handle: email,
		balance: 0,
	});

	class Open extends useCaseOf({
		name: "GuaranteeOpen",
		blueprint: input,
		response: blueprintOf(() => ({ account: Account })),
		dependencies: { accounts: Accounts },
		idempotent: true,
		route: { method: "post", path: "/accounts" },
	}) {
		override async execute({ accounts } = this.dependencies) {
			return { account: await accounts.create(of(this.input)) };
		}
	}
	/** Answers the value as a text of its own, which nothing says is a secret. */
	class CarelessOpen extends useCaseOf({
		name: "GuaranteeCarelessOpen",
		blueprint: input,
		response: input,
		dependencies: { accounts: Accounts },
		idempotent: true,
		route: { method: "post", path: "/careless-accounts" },
	}) {
		override async execute({ accounts } = this.dependencies) {
			await accounts.create(of(this.input));
			return { ...this.input };
		}
	}
	/** Stores whatever the body has. */
	class CarelessBody extends useCaseOf({
		name: "GuaranteeCarelessBody",
		blueprint: blueprintOf((ctx) => ({ body: ctx.json })),
		response: blueprintOf(() => ({})),
		dependencies: { accounts: Accounts },
		route: { method: "post", path: "/careless-bodies" },
	}) {
		override async execute({ accounts } = this.dependencies) {
			const body = this.input.body as { email: string; pin: string };
			await accounts.create({ ...of(body), ...body });
			return {};
		}
	}
	class Spend extends useCaseOf({
		name: "GuaranteeSpend",
		blueprint: blueprintOf((ctx) => ({ careless: ctx.boolean })),
		response: blueprintOf(() => ({})),
		errors: [Refused],
		route: { method: "post", path: "/spend" },
	}) {
		override async execute(): Promise<Record<never, never>> {
			if (this.input.careless) throw new Error("The account may not do this.");
			throw new Refused({ source: "GuaranteeSpend" });
		}
	}
	const Api = commandOf({
		name: "GuaranteeApi",
		useCases: (ctx) => ({
			open: Open,
			carelessOpen: CarelessOpen,
			carelessBody: CarelessBody,
			spend: Spend,
			edit: ctx.update(Notes, {
				name: "GuaranteeEdit",
				owner: { key: "ownerId", context: "userId" },
				access: { context: { userId: "subject" } },
				route: { method: "post", path: "/notes" },
			}),
			carelessEdit: ctx.update(Notes, {
				name: "GuaranteeCarelessEdit",
				access: {},
				route: { method: "post", path: "/careless-notes" },
			}),
		}),
	});
	const app = applicationOf({
		name: "guarantee-api",
		provider,
		entities: {
			GuaranteeAccount: Account,
			GuaranteeNote: Note,
			IdempotencyKey,
		},
		repositories: { Accounts, Notes, IdempotencyKeys },
		commands: { GuaranteeApi: Api },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Api],
				statuses: { GuaranteeRefused: 409 },
			}),
		},
		idempotency: { repository: IdempotencyKeys },
	} as never);
	return clientOf(app);
}

export const answerGuarantees: readonly Guarantee[] = [
	{
		id: "masked-values",
		states: "A `sensitive` value never leaves in an answer.",
		docs: "records.md",
		needs: ["versioning"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"The value is stored in the account alone: in no answer, and in none kept for a repeated call.",
				careless: "answers the value as a text the entity does not mark",
				async run({ provider, callers, careless }) {
					const post = apiOf(provider);
					const path = careless ? "/careless-accounts" : "/accounts";
					const answers = succeeded(
						await together(callers, (n) =>
							post(
								path,
								{ email: `${n}@example.com`, pin: PIN },
								{ "idempotency-key": `key-of-the-account-${n}` },
							),
						),
					);
					const statuses = answers.map(({ status }) => status);
					same("statuses", [...new Set(statuses)], [200]);
					const where = { pin: PIN };
					const stored = await accountsOf(provider).count({ where });
					same("accounts that hold the value", stored, callers);
					const leaked = answers.filter(({ text }) => text.includes(PIN));
					same("answers with the value", leaked.length, 0);
					const Keys = repositoryOf({
						entity: IdempotencyKey,
						provider,
						actions: ["findMany"],
					});
					const kept = await Keys.findMany();
					same("answers kept", kept.length, callers);
					holds(
						kept.every(({ answer }) => !answer?.includes(PIN)),
						"An answer kept for a repeated call has the value.",
					);
				},
			},
		],
	},
	{
		id: "undeclared-keys",
		states: "A key that is not declared is refused, and nothing is stored.",
		docs: "standard-schema.md",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"With a key of the entity that the input does not declare in every body, each answer is a 400 and no account is stored.",
				careless: "stores what the body has",
				async run({ provider, callers, careless }) {
					const post = apiOf(provider);
					const answers = succeeded(
						await together(callers, (n) => {
							const body = { email: `${n}@example.com`, pin: PIN, balance: 99 };
							return careless
								? post("/careless-bodies", { body })
								: post("/accounts", body);
						}),
					);
					same("accounts", await accountsOf(provider).count(), 0);
					const statuses = answers.map(({ status }) => status);
					same("statuses", [...new Set(statuses)], [400]);
				},
			},
		],
	},
	{
		id: "error-statuses",
		states: "An error of the domain is answered with its status, not as a 500.",
		docs: "outputs.md",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"Every one of many calls refused at once gets the declared status.",
				careless: "throws an `Error` that no use case declares",
				async run({ provider, callers, careless }) {
					const post = apiOf(provider);
					const answers = succeeded(
						await together(callers, () => post("/spend", { careless })),
					);
					const statuses = answers.map(({ status }) => status);
					same("statuses", [...new Set(statuses)], [409]);
				},
			},
		],
	},
	{
		id: "ownership",
		states: "A caller changes only what they own.",
		docs: "auth.md",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"With every caller writing to every note at once, each note has the text of its owner.",
				careless: "checks who calls, and not whose note it is",
				async run({ provider, callers, careless }) {
					const Notes = notesOf(provider);
					const notes: Note[] = [];
					for (let n = 0; n < callers; n++) {
						const owner = new Person({ email: `${n}@example.com` });
						const slug = `note-${n}`;
						const note = { tenantId: "a", ownerId: owner.id, slug, text: "-" };
						notes.push(await Notes.create(note));
					}
					const post = apiOf(provider);
					const path = careless ? "/careless-notes" : "/notes";
					const write = (caller: number, note: number) => {
						const { ownerId } = notes[caller] as Note;
						const { id } = notes[note] as Note;
						return post(path, { id, text: ownerId }, { "x-caller": ownerId });
					};
					succeeded(await together(callers, (n) => write(n, n)));
					succeeded(
						await together(callers * callers, (n) =>
							write(n % callers, Math.floor(n / callers)),
						),
					);
					const stored = await Notes.findMany();
					same(
						"notes with the text of their owner",
						stored.filter(({ text, ownerId }) => text === ownerId).length,
						callers,
					);
				},
			},
		],
	},
];
