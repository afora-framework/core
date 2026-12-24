import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Spec } from "@afora/codegen";
import { isObject, ROOT } from "./cards-support";

// biome-ignore lint/suspicious/noExplicitAny: specs written as data, read by each test
type Loose = any;

/** The recorded specs of `examples/agent-built`, one of each shape: who may call each use case, and what its fields and commands are. */
export function recordedSpecs(): { name: string; spec: Spec }[] {
	const runs = join(ROOT, "examples/agent-built/runs");
	const shapes = new Map<string, { name: string; spec: Spec }>();
	for (const path of [...new Bun.Glob("*/afora.json").scanSync(runs)].sort()) {
		const spec = JSON.parse(readFileSync(join(runs, path), "utf8")) as Loose;
		const shape = JSON.stringify([
			Object.entries(spec.useCases ?? {}).map(([name, value]: Loose) => [
				name,
				value.generic,
				value.repository,
				value.access,
				value.options?.owner,
			]),
			Object.values(spec.entities ?? {}).map((entity: Loose) => entity.fields),
			Object.values(spec.commands ?? {}).map((command: Loose) => [
				command.transaction,
				command.context,
			]),
		]);
		if (!shapes.has(shape)) shapes.set(shape, { name: path, spec });
	}
	return [...shapes.values()];
}

/** A shop written by hand, with `change` applied to it. */
function shop(change: (spec: Loose) => void): Spec {
	const spec: Loose = {
		version: 1,
		provider: "inMemory",
		entities: {
			User: { fields: { name: "text" }, plugins: ["authenticatable"] },
			Invoice: {
				fields: { title: "text", userId: "id", status: "text" },
				change: ["status"],
			},
		},
		repositories: {
			Users: {
				entity: "User",
				actions: ["findById", "findByEmail", "create"],
			},
			Invoices: {
				entity: "Invoice",
				actions: ["findById", "findPage", "create", "delete", "update"],
			},
		},
		useCases: {
			ListInvoices: { generic: "list", repository: "Invoices", access: {} },
			DeleteInvoice: {
				generic: "delete",
				repository: "Invoices",
				access: { scopes: ["admin"] },
			},
		},
		commands: {
			Billing: {
				transaction: true,
				useCases: { list: "ListInvoices", remove: "DeleteInvoice" },
			},
		},
		outputs: {
			Http: {
				commands: ["Billing"],
				statuses: { UseCaseEntityNotFound: 410 },
				pipe: [
					{
						sink: "hono",
						options: { auth: { jwt: { secret: { env: "OTHER_SECRET" } } } },
					},
				],
			},
		},
	};
	change(spec);
	return spec as Spec;
}

const owned = (context: string, source = "subject") => ({
	options: { owner: { key: "userId", context } },
	access: { context: { [context]: source } },
});

/** Specs no run has: each is one way to say who may call a use case, or what a sink does. */
export const SYNTHETIC: readonly { name: string; spec: Spec }[] = [
	{ name: "any signed-in caller, and an admin scope", spec: shop(() => {}) },
	{
		name: "only signed-in callers",
		spec: shop((spec) => {
			spec.useCases.DeleteInvoice.access = {};
		}),
	},
	{
		name: "every use case asks for the admin scope",
		spec: shop((spec) => {
			spec.useCases.ListInvoices.access = { scopes: ["admin"] };
		}),
	},
	{
		name: "an owner by another key of the context",
		spec: shop((spec) => {
			Object.assign(spec.useCases.ListInvoices, owned("accountId"));
			Object.assign(spec.useCases.DeleteInvoice, owned("accountId"));
		}),
	},
	{
		name: "an owner read from a claim",
		spec: shop((spec) => {
			Object.assign(spec.useCases.ListInvoices, owned("me", "claims.account"));
			delete spec.useCases.DeleteInvoice;
			delete spec.commands.Billing.useCases.remove;
		}),
	},
	{
		name: "an owned list, and a delete for the admin",
		spec: shop((spec) => {
			Object.assign(spec.useCases.ListInvoices, owned("userId"));
		}),
	},
	{
		name: "no access at all",
		spec: shop((spec) => {
			delete spec.useCases.ListInvoices.access;
			delete spec.useCases.DeleteInvoice.access;
		}),
	},
	{
		name: "public on purpose",
		spec: shop((spec) => {
			spec.useCases.ListInvoices.access = { public: true };
			spec.useCases.DeleteInvoice.access = { public: true };
		}),
	},
	{
		name: "a team, with nobody invited yet",
		spec: shop((spec) => {
			Object.assign(spec.entities, {
				Workspace: { fields: { title: "text" } },
				Member: { fields: {}, plugins: ["teamMember"], versioned: true },
				Account: { fields: { email: "email" }, unique: ["email"] },
			});
			Object.assign(spec.repositories, {
				Workspaces: { entity: "Workspace" },
				Members: { entity: "Member" },
				Accounts: { entity: "Account" },
			});
			spec.teams = {
				Crew: {
					teams: "Workspaces",
					members: "Members",
					accounts: "Accounts",
					context: "workspaceId",
					roles: { owner: ["members:manage"], reader: [] },
					owner: "owner",
					manage: "members:manage",
				},
			};
		}),
	},
	{
		name: "a token version, with no reset of the password yet",
		spec: shop((spec) => {
			spec.entities.User = {
				fields: { name: "text", sessionVersion: "integer" },
				plugins: ["authenticatable"],
				versioned: true,
				sensitive: ["sessionVersion"],
				change: ["sessionVersion"],
			};
		}),
	},
	{
		name: "a verifiable email, with nothing that proves it yet",
		spec: shop((spec) => {
			spec.entities.User = {
				fields: { name: "text" },
				plugins: ["authenticatable", "verifiable"],
			};
		}),
	},
	{
		name: "an auth of its own",
		spec: shop((spec) => {
			spec.entities.Badge = {
				fields: {},
				plugins: ["apiKey"],
				versioned: true,
			};
			spec.repositories.Badges = { entity: "Badge", actions: ["findById"] };
			spec.outputs.Http.pipe[0].options = {
				auth: { apiKey: { repository: "Badges" } },
			};
		}),
	},
	{
		name: "a sink with no options",
		spec: shop((spec) => {
			spec.outputs.Http.pipe = [{ sink: "hono" }];
		}),
	},
	{
		name: "names of the cards, with another meaning",
		spec: shop((spec) => {
			spec.entities.Post = { fields: { body: "text", userId: "id" } };
			spec.repositories.Posts = {
				entity: "Post",
				actions: ["findById", "create", "update"],
				deletion: "hard",
			};
			spec.useCases.CreatePost = {
				generic: "create",
				repository: "Posts",
				...owned("userId"),
				route: { method: "post", path: "/write", status: 202 },
			};
			spec.useCases.GetPost = {
				generic: "get",
				repository: "Posts",
				access: { scopes: ["staff"] },
			};
			spec.exceptions = {
				PostNotFound: { layer: "use-case", message: "Gone." },
			};
		}),
	},
	{
		name: "a ticket that needs more than the card gives it",
		spec: shop((spec) => {
			Object.assign(spec.entities, {
				Event: { fields: { title: "text", capacity: "integer", userId: "id" } },
				Ticket: { fields: { eventId: "id", holder: "text", seat: "text" } },
			});
			Object.assign(spec.repositories, {
				Events: { entity: "Event", actions: ["findById"] },
				Tickets: { entity: "Ticket", actions: ["findById", "create"] },
			});
		}),
	},
	{
		name: "tickets no use case sells yet",
		spec: shop((spec) => {
			Object.assign(spec.entities, {
				Event: { fields: { title: "text", capacity: "integer" } },
				Ticket: { fields: { eventId: "id", holder: "text" } },
			});
			Object.assign(spec.repositories, {
				Events: { entity: "Event", actions: ["findById"] },
				Tickets: { entity: "Ticket", actions: ["findById", "create"] },
			});
		}),
	},
	{
		name: "a sale with no transaction",
		spec: shop((spec) => {
			spec.useCases.BuyTicket = {
				generic: "create",
				repository: "Invoices",
				access: {},
			};
			spec.commands.Sales = { useCases: { buy: "BuyTicket" } };
		}),
	},
	{
		name: "commands with routes and no output",
		spec: shop((spec) => {
			delete spec.outputs;
			spec.useCases.ListInvoices.route = { method: "get", path: "/mine" };
		}),
	},
	{
		name: "a project with nothing but entities",
		spec: shop((spec) => {
			for (const key of ["useCases", "commands", "outputs"]) delete spec[key];
		}),
	},
];

const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b);
const object = (value: unknown): Record<string, Loose> =>
	isObject(value) ? value : {};

/**
 * What `after` no longer says of `before`, or says otherwise: what a reader
 * would not notice losing. Written apart from the code it checks, kind by kind.
 */
export function losses(before: Loose, after: Loose): string[] {
	const lost: string[] = [];
	const kept = (path: string, was: unknown, is: unknown) => {
		if (!same(was, is)) {
			lost.push(`${path}: ${JSON.stringify(was)} -> ${JSON.stringify(is)}`);
		}
	};
	/** Each key of `was` is in `is`, with the same value. */
	const holds = (path: string, was: unknown, is: unknown) => {
		for (const [key, value] of Object.entries(object(was))) {
			kept(`${path}.${key}`, value, object(is)[key]);
		}
	};
	const lists = (path: string, was: unknown, is: unknown) => {
		for (const item of Array.isArray(was) ? was : []) {
			if (!(Array.isArray(is) && is.includes(item)))
				lost.push(`${path}: ${item}`);
		}
	};
	const each = (
		collection: string,
		check: (path: string, was: Loose, is: Loose) => void,
	) => {
		for (const [name, was] of Object.entries(object(before[collection]))) {
			check(
				`${collection}.${name}`,
				was,
				object(after[collection])[name] ?? {},
			);
		}
	};
	each("useCases", (path, was, is) => {
		const { options, ...rest } = was;
		const { options: now, ...other } = is;
		// Neither changed nor gained: an access it did not have is for it to say.
		kept(path, rest, other);
		kept(`${path}.owner`, object(options).owner, object(now).owner);
		kept(`${path}.as`, object(options).as, object(now).as);
		const { errors, ...set } = object(options);
		holds(`${path}.options`, set, now);
		// An error it did not name may be named; one it names stays.
		holds(`${path}.options.errors`, errors, object(now).errors);
	});
	each("commands", (path, was, is) => {
		holds(`${path}.useCases`, was.useCases, is.useCases);
		kept(`${path}.context`, was.context, is.context);
		if (was.transaction) kept(`${path}.transaction`, true, is.transaction);
		if (was.events) kept(`${path}.events`, was.events, is.events);
	});
	each("outputs", (path, was, is) => {
		kept(`${path}.commands`, was.commands, is.commands);
		holds(`${path}.statuses`, was.statuses, is.statuses);
		kept(`${path}.pipe`, was.pipe, is.pipe);
	});
	each("repositories", (path, was, is) => {
		lists(`${path}.actions`, was.actions, is.actions);
		const { actions: _actions, ...rest } = was;
		holds(path, rest, is);
	});
	each("entities", (path, was, is) => {
		const { fields, ...rest } = was;
		for (const key of Object.keys(object(fields))) {
			const type = object(is.fields)[key];
			// A plain text may become an enum, or a property of the same base,
			// when it is not sensitive: nothing else changes.
			const plain =
				["text", "string"].includes(fields[key]) &&
				!(was.sensitive ?? []).includes(key);
			const refined =
				same(Object.keys(object(type)), ["enum"]) ||
				after.properties?.[String(type)]?.base === fields[key];
			if (plain && refined) continue;
			kept(`${path}.fields.${key}`, fields[key], type);
		}
		holds(path, rest, is);
	});
	each("properties", (path, was, is) => kept(path, was, is));
	each("exceptions", (path, was, is) => {
		holds(path, was, is);
		// The status an output gives it is the one it answers: it gains no other.
		const mapped = Object.values(object(before.outputs)).some(
			(output) => object(object(output).statuses)[path.slice(11)] !== undefined,
		);
		if (mapped) kept(`${path}.status`, was.status, is.status);
	});
	if (before.provider !== "inMemory")
		kept("provider", before.provider, after.provider);
	return lost;
}

const ENTERS = ["register", "login"];
/** The key of the rows of `repository` a use case compares with its caller. */
const ownerOf = (useCase: Loose, repository: string): string | undefined => {
	if (useCase.repository !== undefined) {
		const owner = useCase.options?.owner;
		return owner && useCase.repository === repository
			? (owner.key ?? "ownerId")
			: undefined;
	}
	const steps: Loose[] = useCase.implementation?.steps ?? [];
	const read = steps
		.filter(
			({ find }) =>
				useCase.dependencies?.[String(find).split(".")[0] as string] ===
				repository,
		)
		.map(({ as }) => `$${as}`);
	for (const { ensure, value, other } of steps) {
		if (ensure !== "equals") continue;
		const [row, caller] = String(other).startsWith("$context.")
			? [value, other]
			: [other, value];
		const [root, key] = String(row).split(".");
		if (String(caller).startsWith("$context.") && read.includes(String(root)))
			return key;
	}
	return undefined;
};

/** The repositories a use case has in its hands, itself or through another. */
const reached = (spec: Loose, useCase: Loose, depth = 0): string[] =>
	[useCase.repository, ...Object.values(object(useCase.dependencies))].flatMap(
		(name) =>
			spec.repositories?.[name]
				? [name]
				: spec.useCases?.[name] && depth < 5
					? reached(spec, spec.useCases[name], depth + 1)
					: [],
	);

/** The steps of `after` that name a key an entity has not got, or build one without a key it needs: no issue says so. */
export function brokenSteps(after: Loose): string[] {
	const found: string[] = [];
	const plugged: Record<string, string[]> = {
		authenticatable: ["email", "password"],
		ownable: ["ownerId"],
	};
	for (const [name, useCase] of Object.entries<Loose>(object(after.useCases))) {
		for (const step of useCase.implementation?.steps ?? []) {
			const keysOf = (entity: string) => [
				...Object.entries(object(after.entities[entity]?.fields)),
				...(after.entities[entity]?.plugins ?? []).flatMap((plugin: string) =>
					(plugged[plugin] ?? []).map((key) => [key, "text"]),
				),
			];
			if (step.build) {
				const keys = keysOf(step.build);
				const given = Object.keys(object(step.values));
				for (const key of given) {
					if (!keys.some(([one]) => one === key)) {
						found.push(`${name}: "${step.build}" has no "${key}"`);
					}
				}
				for (const [key, type] of keys) {
					const optional = isObject(type)
						? type.optional
						: String(type).endsWith("?");
					if (!optional && !given.includes(key)) {
						found.push(`${name}: "${step.build}" needs "${key}"`);
					}
				}
			}
			if (step.find) {
				const repository =
					useCase.dependencies[String(step.find).split(".")[0] as string];
				const keys = keysOf(after.repositories[repository]?.entity);
				for (const arg of step.args ?? []) {
					for (const key of Object.keys(object(object(arg).where))) {
						if (!keys.some(([one]) => one === key)) {
							found.push(`${name}: where "${key}"`);
						}
					}
				}
			}
		}
	}
	return found;
}

/** The new use cases of `after` that let in a caller the ones beside them do not. */
export function loosened(before: Loose, after: Loose): string[] {
	const found: string[] = [];
	for (const [name, useCase] of Object.entries<Loose>(object(after.useCases))) {
		if (object(before.useCases)[name] || ENTERS.includes(useCase.generic))
			continue;
		for (const repository of reached(after, useCase)) {
			const beside = Object.values<Loose>(object(before.useCases)).filter(
				(other) =>
					reached(before, other).includes(repository) &&
					!ENTERS.includes(other.generic),
			);
			const owner = beside
				.map((other) => ownerOf(other, repository))
				.find(Boolean);
			if (owner && ownerOf(useCase, repository) !== owner)
				found.push(`${name}: no owner`);
			const closed = beside.filter(
				({ access }) => access !== undefined && !access.public,
			);
			if (
				closed.length > 0 &&
				!closed.some(({ access }) => same(access, useCase.access))
			)
				found.push(`${name}: access ${JSON.stringify(useCase.access)}`);
		}
		const caller = useCase.options?.owner?.context;
		if (caller && useCase.access && !useCase.access.context?.[caller])
			found.push(`${name}: nothing fills "${caller}"`);
	}
	return found;
}
