/**
 * The rows of docs/support.md (#692): which case of a kit is of which row, and
 * what an adapter does not offer, with the page that says why. `gen-support.ts`
 * fails for a case in no row, a row with no case, and a case that asserted
 * nothing on an adapter that declares no reason for it.
 */

export interface Row {
	readonly id: string;
	readonly title: string;
	/** Matched against the path of a case; the first row that matches takes it. */
	readonly cases: RegExp;
	/** The file that holds the cases, from the root. */
	readonly file: string;
}

const kit = (name: string) => `src/testing/${name}-contract.ts`;
const row = (
	id: string,
	title: string,
	cases: RegExp,
	file = kit("provider"),
): Row => ({ id, title, cases, file });

/** A case of `providerContract`, by its group. */
const group = (name: string) => `^provider contract > ${name} > `;

export const PROVIDER_ROWS: readonly Row[] = [
	row("locks", "Row locks", /transactions > concurrent transactions that lock/),
	row(
		"delivery-transaction",
		"Deliveries and jobs stored in a transaction",
		/^delivery contract > with transactions/,
		kit("delivery"),
	),
	row(
		"delivery",
		"Deliveries, jobs and schedules",
		/^delivery contract > /,
		kit("delivery"),
	),
	row(
		"idempotency-transaction",
		"Idempotent operations in a transaction",
		/^idempotent operations in a transaction > /,
		kit("idempotency"),
	),
	row(
		"idempotency",
		"Idempotent operations",
		/^idempotent operations > /,
		kit("idempotency"),
	),
	row(
		"transactions",
		"Transactions",
		/> transactions > |> .*(in a transaction|inside a transaction|a transaction encrypts|a transaction rolled back)/,
	),
	row(
		"writes",
		"Create, read, update and remove",
		/^provider contract > (writes and reads|limit and offset|withDeleted|copies) > /,
	),
	row("unique", "Unique keys", new RegExp(group("unique keys"))),
	row(
		"where",
		"`where` by equality and `in`, and `orderBy`",
		/^provider contract > (where|orderBy) > /,
	),
	row("groups", "Reads with `include`", new RegExp(group("groups"))),
	row("cursor", "Cursor reads", new RegExp(group("keyset"))),
	row("indexes", "Declared indexes", new RegExp(group("indexes"))),
	row("ranges", "Ranges in `where`", /\(#659\)$/, kit("query")),
	row("or-not", "`or` and `not` in `where`", /\(#661\)$/, kit("query")),
	row(
		"starts-with",
		"`startsWith`",
		/> operators > startsWith .*\(#660\)$/,
		kit("text"),
	),
	row(
		"contains",
		"`contains`",
		/> operators > contains .*\(#660\)$|matches a part of one language/,
		kit("text"),
	),
	row("aggregate", "Aggregates", /\(#663\)$/, kit("aggregate")),
	row("search", "Full-text search", /\(#662\)$/, kit("search")),
	row("localized", "Queries by language", /\(#677\)$/, kit("localized")),
	row("versioning", "Versioned updates", new RegExp(group("versioning"))),
	row("increment", "`increment`", new RegExp(group("atomic"))),
	row("expiry", "Expiring records", new RegExp(group("expiry"))),
	row(
		"many",
		"Writes over many rows",
		/> writes over many rows > |> writeMany encrypts/,
		kit("many"),
	),
	row(
		"patch-unique",
		"`patch` of a unique key",
		/> patch > patch to a unique value/,
		kit("patch"),
	),
	row("patch", "`patch`", /> patch > |> patch encrypts/, kit("patch")),
	row(
		"encrypted",
		"Encrypted keys",
		new RegExp(group("encrypted keys")),
		kit("encryption"),
	),
	row("serial", "Ids the database assigns", new RegExp(group("generated ids"))),
	row("scopes", "Scoped repositories (tenants)", new RegExp(group("scopes"))),
	row("sequences", "Sequences", new RegExp(group("sequences"))),
	row(
		"journal",
		"Migration journal",
		new RegExp(group("schema evolution > journal")),
	),
	row("evolution", "Schema evolution", new RegExp(group("schema evolution"))),
];

export const ADAPTERS = [
	{ id: "memory", title: "In memory", needs: undefined },
	{ id: "sqlite", title: "SQLite", needs: undefined },
	{ id: "postgres", title: "Postgres", needs: "AFORA_POSTGRES_URL" },
	{ id: "mysql", title: "MySQL", needs: "AFORA_MYSQL_URL" },
	{ id: "dynamodb", title: "DynamoDB", needs: "DYNAMODB_ENDPOINT" },
] as const;

export interface Reason {
	readonly reason: string;
	/** From the root, with the anchor. */
	readonly page: string;
}

const at =
	(page: string) =>
	(reason: string): Reason => ({ reason, page });
const dynamo = at("packages/dynamodb/README.md#what-it-does-not-do");
const mysql = at("packages/drizzle/README.md#mysql-and-mariadb");
const sqlite = at("packages/drizzle/README.md#transactions");

/** By adapter, then by row: why a case of it asserts nothing there, or is not run. */
export const NOT_OFFERED: Readonly<
	Record<string, Readonly<Record<string, Reason>>>
> = {
	sqlite: {
		locks: sqlite("SQLite takes one writer at a time and has no row lock"),
	},
	mysql: {
		search: mysql("there is no full-text search"),
	},
	dynamodb: {
		locks: dynamo("there are no transactions"),
		transactions: dynamo("there are no transactions"),
		"delivery-transaction": dynamo("there are no transactions"),
		"idempotency-transaction": dynamo("there are no transactions"),
		groups: dynamo("there is no `include`"),
		contains: dynamo("`contains` is not served, `startsWith` is"),
		aggregate: dynamo("DynamoDB adds up no rows"),
		search: dynamo("DynamoDB finds no word inside a text"),
		many: dynamo("DynamoDB writes by key"),
		"patch-unique": dynamo("a patch of a unique key is refused"),
		serial: dynamo("DynamoDB has no auto-increment"),
		journal: dynamo("there is no migration journal"),
	},
};

export interface RuntimeRow {
	readonly id: string;
	readonly title: string;
	/** By runtime: the test files and which of their cases, or for Node the check of `scripts/smoke.mjs`. */
	readonly on: {
		readonly bun?: Cases;
		readonly node?: string;
		readonly workers?: Cases;
		readonly lambda?: Cases;
		readonly browser?: Cases;
	};
}

export interface Cases {
	readonly file: string;
	/** Matched against the names of a case; every case of the file without it. */
	readonly name?: RegExp;
}

const worker = "packages/workers/tests/workerd/worker.test.ts";
const bundle = "tests/bundle-size/bundle-size.test.ts";

export const RUNTIMES = [
	{ id: "bun", title: "Bun" },
	{ id: "node", title: "Node" },
	{ id: "workers", title: "Workers (workerd)" },
	{ id: "lambda", title: "Lambda (on events, not on Lambda)" },
	{ id: "browser", title: "Browser (bundles, not run)" },
] as const;

export const RUNTIME_ROWS: readonly RuntimeRow[] = [
	{
		id: "records",
		title: "Properties, records and entities",
		on: {
			bun: { file: "src/core/record/record.test.ts" },
			node: "records",
			browser: { file: bundle, name: /blueprintOf with ctx\.string bundles/ },
		},
	},
	{
		id: "passwords",
		title: "Password hashing with argon2",
		on: { bun: { file: "src/std/runtime.test.ts" }, node: "passwords" },
	},
	{
		id: "steps",
		title: "Steps",
		on: {
			bun: { file: "src/core/steps-engine/steps-engine.test.ts" },
			node: "steps",
			browser: { file: bundle, name: /@afora\/core\/steps by itself/ },
		},
	},
	{
		id: "client",
		title: "The client entry, `@afora/core/client`",
		on: {
			bun: { file: "src/core/client/client.test.ts" },
			node: "client",
			browser: { file: bundle, name: /the client entry bundles/ },
		},
	},
	{
		id: "application",
		title: "An application that answers requests",
		on: {
			bun: { file: "packages/hono/tests/contract.test.ts" },
			node: "routes",
			workers: { file: worker, name: /starts once|Elysia output/ },
			lambda: { file: "packages/lambda/tests/handler.test.ts" },
		},
	},
	{
		id: "environment",
		title: "Environment variables and bindings",
		on: {
			bun: { file: "src/core/environment/environment.test.ts" },
			workers: {
				file: worker,
				name: /reads the bindings through process\.env/,
			},
		},
	},
	{
		id: "queue",
		title: "Queue messages",
		on: {
			bun: { file: "src/core/delivery/engine.test.ts" },
			lambda: { file: "packages/lambda/tests/queue.test.ts" },
		},
	},
	{
		id: "jwt",
		title: "JSON Web Tokens",
		on: { bun: { file: "src/core/auth/jwt.test.ts" }, node: "jwt" },
	},
	{
		id: "uploads",
		title: "File uploads",
		on: {
			bun: { file: "src/core/output/http.test.ts", name: /multipart/i },
			node: "uploads",
			lambda: {
				file: "packages/lambda/tests/handler.test.ts",
				name: /multipart upload/,
			},
		},
	},
	{
		id: "webhooks",
		title: "Webhooks, received and sent",
		on: {
			bun: { file: "src/std/webhooks/webhooks.test.ts" },
			node: "webhooks",
		},
	},
	{
		id: "encryption",
		title: "Encrypted keys",
		on: {
			bun: { file: "src/core/repository/encrypted.test.ts" },
			node: "encryption",
		},
	},
	{
		id: "cli",
		title: "The `afora` command",
		on: { bun: { file: "packages/cli/tests/cli.test.ts" }, node: "cli" },
	},
];

/** A service port: its own table, a column per implementation of this repository. */
export interface Service {
	readonly id: string;
	readonly title: string;
	readonly rows: readonly Row[];
	readonly columns: readonly { readonly id: string; readonly title: string }[];
	/** Said under the table. */
	readonly note?: string;
	readonly notOffered: Readonly<
		Record<string, Readonly<Record<string, Reason>>>
	>;
}

const storage = (id: string, title: string, cases: RegExp) =>
	row(id, title, cases, "packages/storage/src/contract.ts");

const mail = (id: string, title: string, cases: RegExp) =>
	row(id, title, cases, "packages/mail/src/testing.ts");

const payments = (id: string, title: string, cases: RegExp) =>
	row(id, title, cases, "packages/payments/src/contract.ts");

const noUrl: Reason = {
	reason: "it gives no URL to upload to",
	page: "packages/storage/README.md#what-it-has",
};

export const SERVICES: readonly Service[] = [
	{
		id: "storage",
		title: "Storage",
		rows: [
			storage(
				"signed",
				"`stat` and `uploadUrl`",
				/> (stat gives|uploadUrl gives|every unsafe key .* by uploadUrl)/,
			),
			storage("upload", "An upload sent to its URL", /> an upload stores/),
			storage("urls", "URLs of objects", /> url gives/),
			storage(
				"refusals",
				"Unsafe keys and requests are refused",
				/> (every unsafe key|a body that is not a Blob)/,
			),
			storage(
				"objects",
				"Put, get, exists and delete",
				/> (put |every byte|an empty object|the content type|keys that differ|exists and delete|a missing key|a key of keyOf)/,
			),
			storage("service", "The rules of a service", /^storage contract > /),
		],
		columns: [
			{ id: "storage-memory", title: "In memory" },
			{ id: "storage-local", title: "Local disk" },
			{ id: "storage-s3", title: "S3 (MinIO)" },
		],
		notOffered: {
			"storage-memory": { upload: noUrl },
			"storage-local": { upload: noUrl },
		},
	},
	{
		id: "mail",
		title: "Mail",
		rows: [
			mail(
				"delivered",
				"What was delivered: no `Bcc`, ASCII, attachments",
				/> (bcc is in no header|the message delivered|an attachment is delivered)/,
			),
			mail(
				"refusals",
				"Injections and invalid messages are refused",
				/> (a line break|an address|a reserved header|more recipients)/,
			),
			mail("send", "`send` gives an id", /> (a valid message|two messages)/),
			mail("service", "The rules of a service", /^mail contract > /),
		],
		columns: [
			{ id: "mail-memory", title: "In memory" },
			{ id: "mail-smtp", title: "SMTP (Mailpit)" },
		],
		notOffered: {},
	},
	{
		id: "payments",
		title: "Payments",
		rows: [
			payments(
				"webhooks",
				"Webhooks and their signatures",
				/> (webhook signatures|a webhook|an event delivered twice)/,
			),
			payments("portal", "Customer portal", /> (a )?customerPortal/),
			payments(
				"checkout",
				"Subscription checkout",
				/> (a |a completed )?subscriptionCheckout/,
			),
			payments(
				"subscriptions",
				"Subscriptions",
				/> (subscribe|findSubscription|changeSubscription)/,
			),
			payments("refund", "Refunds", /refund/),
			payments("capture", "Capture", /captur/),
			payments(
				"charge",
				"Charge and find a payment",
				/> (charge |find |a charge of a method|an amount|Pix in)/,
			),
			payments("service", "The rules of a service", /^payments contract > /),
		],
		columns: [
			{ id: "payments-memory", title: "In memory" },
			{ id: "payments-stripe", title: "Stripe (test mode)" },
			{ id: "payments-api-pix", title: "API Pix (sandbox)" },
		],
		note: "Stripe in test mode and an API Pix sandbox need their credentials, which the run that records this page does not have. The kit also runs over both adapters on servers that imitate them, and those runs are not recorded here.",
		notOffered: {},
	},
];

/** The kits of services that have no table yet, said on the page. */
export const NO_ROWS =
	"No row yet for hubs: `hubContract` takes no `expect`, so a run could not tell a case that asserted from one that returned early.";
