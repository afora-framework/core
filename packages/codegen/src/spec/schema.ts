import { type TSchema, Type } from "typebox";
import { EXPRESSION_OPERATORS } from "../expression-operators";
import { MAX_RETRIES, MAX_RETRY_DELAY } from "../retry-bounds";

const NAME = "^[A-Z][A-Za-z0-9]*$";
const IMPORT = "^[^#\\s]+#[A-Za-z_$][A-Za-z0-9_$]*$";
const KEY = "^[A-Za-z_$][A-Za-z0-9_$]*$";
const PROVIDER_KEY = "^[a-z][A-Za-z0-9]*$";
const PUBLISHER_KEY = "^[A-Za-z_$][A-Za-z0-9_$]*$";

const Bounds = Type.Object(
	{
		minItems: Type.Optional(Type.Integer({ minimum: 0 })),
		maxItems: Type.Optional(Type.Integer({ minimum: 0 })),
	},
	{ additionalProperties: false, description: "Bounds of a list." },
);

const Modifiers = {
	optional: Type.Optional(
		Type.Boolean({ description: "The key may be absent." }),
	),
	list: Type.Optional(
		Type.Union([Type.Boolean(), Bounds], {
			description:
				"A list of the type (the options in `with` apply to each item). `true` or { minItems, maxItems }.",
		}),
	),
	clearable: Type.Optional(
		Type.Boolean({
			description: "Optional, and null clears it. Only in an input.",
		}),
	),
};

const EnumValues = Type.Array(Type.Union([Type.String(), Type.Number()]), {
	minItems: 1,
	uniqueItems: true,
});

const WithOptions = Type.Record(Type.String(), Type.Unknown(), {
	description:
		'Options of the property: title, description, examples, deprecated, readOnly, writeOnly, default; min, max, pattern for strings; min, max, exclusiveMin, exclusiveMax, multipleOf for numbers; protocols and hosts ("public") for url. See afora_catalog for what each property takes.',
});

const FieldRef = Type.Ref("#/$defs/Field");

/** What a file accepts, as `fileOf` takes it. */
const FileOptions = Type.Object(
	{
		types: Type.Optional(
			Type.Array(
				Type.String({
					pattern: "^[^\\s/]+/[^\\s/]+$",
					description: 'A media type, "image/png", or "image/*" for any image.',
				}),
				{ minItems: 1 },
			),
		),
		maxBytes: Type.Optional(
			Type.Integer({ minimum: 0, description: "The largest size, in bytes." }),
		),
		name: Type.Optional(Type.String({ minLength: 1 })),
	},
	{
		additionalProperties: false,
		description:
			"A file (fileOf), sent in a multipart/form-data body: the media types it accepts and its largest size. {} takes any file.",
	},
);

/** An ISO 4217 code, as `moneyOf` checks it: three upper-case letters. */
const Currency = Type.String({
	pattern: "^[A-Z]{3}$",
	description: 'An ISO 4217 code, "BRL".',
});

/** What an amount of money accepts, as `moneyOf` takes it. */
const MoneyOptions = Type.Object(
	{
		currency: Type.Optional(
			Type.Union([
				Currency,
				Type.Array(Currency, { minItems: 1, uniqueItems: true }),
			]),
		),
		min: Type.Optional(
			Type.Integer({
				description: "The smallest amount, in minor units (cents).",
			}),
		),
		max: Type.Optional(
			Type.Integer({
				description: "The largest amount, in minor units (cents).",
			}),
		),
		nonNegative: Type.Optional(
			Type.Boolean({ description: "Rejects an amount below zero." }),
		),
		name: Type.Optional(Type.String({ minLength: 1 })),
	},
	{
		additionalProperties: false,
		description:
			'An amount of money (ctx.money), an integer of minor units: with one "currency" the value is the integer alone; with a list of currencies, or none (any ISO 4217 code), it is { amount, currency }.',
	},
);

/** `fill` and `renamedFrom` of a type or enum field (not a list). */
const Evolution = {
	fill: Type.Optional(
		Type.Unknown({
			description:
				"The value a repository gives the key when a stored row lacks it, on read and in app.migrate; unlike `default` (the demo value), it fills real data. Not for list fields.",
		}),
	),
	renamedFrom: Type.Optional(
		Type.String({
			pattern: "^[A-Za-z_$][A-Za-z0-9_$]*$",
			description:
				"The key that held the value in rows stored before the key was renamed: moved on read and in app.migrate. Not for list fields.",
		}),
	),
};

const FieldsOf = Type.Record(Type.String({ pattern: KEY }), FieldRef, {
	additionalProperties: false,
	description: "Fields by key.",
});

/** A field: shorthand string, or the object form. */
export const fieldDefinition = Type.Union(
	[
		Type.String({
			pattern: "^[A-Za-z][A-Za-z0-9]*(\\[\\])?\\??$",
			description:
				'Shorthand: a Std property ("email"), a declaration ("Address"), "Age?" for optional, "string[]" for a list, "User[]?" for an optional list.',
		}),
		Type.Object(
			{
				type: Type.String({
					pattern: "^[A-Za-z][A-Za-z0-9]*$",
					description:
						"A Std property (lowercase: email, text, integer...) or a declaration of this spec (PascalCase).",
				}),
				with: Type.Optional(WithOptions),
				...Evolution,
				...Modifiers,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				enum: EnumValues,
				name: Type.Optional(Type.String()),
				default: Type.Optional(Type.Union([Type.String(), Type.Number()])),
				...Evolution,
				...Modifiers,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{ file: FileOptions, ...Modifiers },
			{ additionalProperties: false },
		),
		Type.Object(
			{ money: MoneyOptions, ...Modifiers },
			{ additionalProperties: false },
		),
		Type.Object(
			{
				sequence: Type.Object(
					{
						per: Type.Optional(
							Type.String({
								minLength: 1,
								description:
									"A required key of the entity (text, number or entity), which then never changes.",
							}),
						),
					},
					{ additionalProperties: false },
				),
			},
			{
				additionalProperties: false,
				description:
					'A number create assigns, 1, 2, 3... (ctx.sequence), only in an entity: counted inside each value of the key "per", or in the whole repository with {}, and in each tenant of a scope. No input takes it, and it never changes.',
			},
		),
		Type.Unsafe<object>({
			type: "object",
			required: ["localized"],
			description: 'One per language: { "localized": "text" }.',
		}),
		Type.Object(
			{ fields: FieldsOf, ...Modifiers },
			{
				additionalProperties: false,
				description: "A nested object, declared in place.",
			},
		),
		Type.Object(
			{
				variant: Type.Object(
					{
						key: Type.String({
							minLength: 1,
							description:
								"The key whose value names the variant. No variant declares it: the field adds it.",
						}),
						of: Type.Record(
							Type.String(),
							Type.Union([
								Type.String({
									pattern: NAME,
									description:
										"The name of a declared blueprint, record or entity.",
								}),
								Type.Object(
									{ fields: FieldsOf },
									{
										additionalProperties: false,
										description: "A blueprint declared in place.",
									},
								),
							]),
							{
								minProperties: 1,
								description:
									'The variants, by the value the key has for each: { "card": "Card", "pix": "Pix" }.',
							},
						),
					},
					{ additionalProperties: false },
				),
				...Modifiers,
			},
			{
				additionalProperties: false,
				description:
					'One of several objects, told apart by the value of "key" (variantOf): { "variant": { "key": "type", "of": { "click": "Click", "signup": "Signup" } } }.',
			},
		),
	],
	{ description: "A field of a blueprint, record, entity or environment." },
);

const Fields = FieldsOf;

const Names = (schema: TSchema, description: string) =>
	Type.Record(Type.String({ pattern: NAME }), schema, {
		additionalProperties: false,
		description,
	});

const Property = Type.Union(
	[
		Type.Object(
			{
				base: Type.String({
					description:
						"A Std property (lowercase) or another declared property.",
				}),
				with: Type.Optional(WithOptions),
				optional: Type.Optional(Type.Boolean()),
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				enum: EnumValues,
				name: Type.Optional(Type.String()),
				default: Type.Optional(Type.Union([Type.String(), Type.Number()])),
				optional: Type.Optional(Type.Boolean()),
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{ file: FileOptions, optional: Type.Optional(Type.Boolean()) },
			{ additionalProperties: false },
		),
		Type.Object(
			{ money: MoneyOptions, optional: Type.Optional(Type.Boolean()) },
			{ additionalProperties: false },
		),
		Type.Object(
			{
				opaque: Type.Literal(true),
				ref: Type.Optional(
					Type.String({
						description: "The exported name; the declared name by default.",
					}),
				),
				import: Type.String({
					description:
						"The module it is exported from, relative to the output directory.",
				}),
			},
			{ additionalProperties: false },
		),
	],
	{
		description:
			"A custom property: `base` + `with` (a refined Std property), an `enum`, a `file`, an amount of `money`, or an `opaque` import of a hand-written property.",
	},
);

const ImportRef = Type.Object(
	{
		import: Type.String({
			pattern: IMPORT,
			description:
				'A hand-written export: "./file.ts#name" or "package#name", relative to the output directory. Never evaluated by the validator.',
		}),
	},
	{ additionalProperties: false },
);

const OptionValue = Type.Union(
	[
		Type.String(),
		Type.Number(),
		Type.Boolean(),
		Type.Null(),
		ImportRef,
		Type.Array(Type.Unknown()),
		Type.Record(Type.String(), Type.Unknown()),
	],
	{
		description:
			'A JSON value, or { "import": "./file.ts#name" } for a value created by hand (nested at any depth).',
	},
);

const ProviderForms = [
	Type.Literal("inMemory"),
	Type.Object(
		{
			use: Type.String({
				description:
					"A provider of the catalog given to codegen (inMemory is built in).",
			}),
			options: Type.Optional(
				Type.Record(Type.String(), OptionValue, {
					description: "Options passed to the provider factory.",
				}),
			),
		},
		{ additionalProperties: false },
	),
	ImportRef,
] as const;

const Provider = Type.Union([...ProviderForms], {
	description:
		'"inMemory", { "use": "<catalog name>", "options": {...} } or { "import": "./file.ts#provider" }.',
});

const ProviderKey = Type.String({
	pattern: PROVIDER_KEY,
	description:
		'A key of the top-level "providers" (camelCase; "inMemory" is the built-in provider).',
});

const ProviderOrKey = Type.Union([...ProviderForms, ProviderKey], {
	description:
		'"inMemory", { "use": ... }, { "import": ... }, or a key of the top-level "providers", e.g. "audit".',
});

const Providers = Type.Record(
	Type.String({ pattern: PROVIDER_KEY }),
	Provider,
	{
		description:
			'Named providers, by camelCase key (generated as `Providers` with providersOf): a repository or the application names one with "provider": "<key>".',
	},
);

const EventPolicy = Type.Object(
	{
		policy: Type.String({
			description: '"publishEvents", "outboxEvents" or one of --policies.',
		}),
		options: Type.Optional(
			Type.Record(Type.String(), Type.Unknown(), {
				description:
					'Its JSON options. publishEvents: { "publisher": "<key of publishers>", "topic": "posts/{id}", "events"?: [names], "handle"?: true, "onPublishError"?: "log" | "throw" }. outboxEvents (needs transaction and delivery): "queue"? and no onPublishError.',
			}),
		),
	},
	{ additionalProperties: false },
);

const Publishers = Type.Record(
	Type.String({ pattern: PUBLISHER_KEY }),
	ImportRef,
	{
		description:
			'Where event policies publish, by key (applicationOf({ publishers })): a publisher written by hand, { "import": "./realtime.ts#hub" }.',
	},
);

const ServiceUse = Type.Object(
	{
		use: Type.String({
			description:
				"The name of a service builder of the catalog given to codegen (--services).",
		}),
		options: Type.Optional(
			Type.Record(Type.String(), Type.Unknown(), {
				description:
					"JSON options of the builder, checked against the schema its catalog entry declares.",
			}),
		),
	},
	{ additionalProperties: false },
);

const ArgumentCount = Type.Integer({ minimum: 0 });

/** A factory written by hand: what `ImportRef` is, and the methods it may declare. */
const ServiceImport = Type.Object(
	{
		import: ImportRef.properties.import,
		methods: Type.Optional(
			Type.Record(
				Type.String({ pattern: "^[A-Za-z_][A-Za-z0-9_]*$" }),
				Type.Union([
					ArgumentCount,
					Type.Array(ArgumentCount, { minItems: 2, maxItems: 2 }),
				]),
				{
					description:
						'Experimental. The methods of the value and how many arguments each takes, a count or [fewest, most]: { "index": 1, "remove": [1, 2] }. With it, a service step naming another method, or with another number of args, is reported.',
				},
			),
		),
	},
	{ additionalProperties: false },
);

const Services = Type.Record(
	Type.String({ pattern: PUBLISHER_KEY }),
	Type.Union([ServiceImport, ServiceUse]),
	{
		description:
			'The services of the use cases, by name (applicationOf({ services })): the factory written by hand that makes the value of each per call, { "import": "./services.ts#cache" }, or a builder of the service catalog given to codegen, { "use": "smtpMail", "options": { ... } }. A use case names one in its dependencies.',
	},
);

const EnvRef = Type.Object(
	{
		env: Type.String({
			pattern: "^[A-Za-z_][A-Za-z0-9_]*$",
			description:
				"An environment variable of the caller, read by the generated code at each call.",
		}),
	},
	{ additionalProperties: false },
);

const Remote = Type.Object(
	{
		spec: Type.String({
			description:
				"Where the contracts document of the application is read, only by `generate` (never by `check` or an MCP tool): an https: URL (http: only to the machine itself), such as its /.afora/contracts, or a JSON file of the project. It is read as data, validated as a spec and pinned beside the spec; a document with code (import, run) is refused.",
		}),
		baseUrl: Type.Union([Type.String(), EnvRef], {
			description:
				'Where the application is called: an https: URL, or { "env": "NAME" } read at each call.',
		}),
		headers: Type.Optional(
			Type.Record(
				Type.String({ pattern: "^[a-z0-9!#$%&'*+.^_`|~-]+$" }),
				Type.Object(
					{
						env: EnvRef.properties.env,
						prefix: Type.Optional(
							Type.String({
								description: 'Written before the value: "Bearer ".',
							}),
						),
					},
					{ additionalProperties: false },
				),
				{
					description:
						"Headers sent with each call, by lower-case name, each read from an environment variable of the caller: credentials are named here, never written.",
				},
			),
		),
		description: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

const Remotes = Type.Record(
	Type.String({ pattern: "^[a-z][A-Za-z0-9]*$" }),
	Remote,
	{
		description:
			'Deployed afora applications the use cases call, by name, each a service of the application (remoteServiceOf) that a use case names in its dependencies: { "payments": { "spec": "https://payments.example.com/.afora/contracts", "baseUrl": "https://payments.example.com" } }. Resolved to contracts, never to code.',
	},
);

const Log = Type.Union(
	[
		Type.Object(
			{
				level: Type.Optional(
					Type.Union(
						[
							Type.Literal("debug"),
							Type.Literal("info"),
							Type.Literal("warn"),
							Type.Literal("error"),
						],
						{ description: "The lowest level kept; info by default." },
					),
				),
				providers: Type.Array(
					Type.Union([
						Type.Literal("console"),
						Type.Literal("json"),
						ImportRef,
					]),
					{
						description:
							'Where the lines go: "console", "json" or { "import": "./file.ts#provider" }.',
					},
				),
			},
			{ additionalProperties: false },
		),
		ImportRef,
	],
	{
		description:
			'How the application logs: { "level", "providers" }, or { "import": "./file.ts#log" } for a log made by hand (logFrom).',
	},
);

const StringList = (description: string) =>
	Type.Array(Type.String(), { description });

const BlueprintRef = Type.Union(
	[
		Type.String({
			pattern: NAME,
			description: "The name of a declared blueprint.",
		}),
		Type.Object({ fields: Fields }, { additionalProperties: false }),
	],
	{
		description:
			'A blueprint by name ("RegisterInput") or declared in place ({ "fields": {...} }).',
	},
);

/** The definition of an event of an entity, `$defs.EntityEvent`. */
const EntityEvent = Type.Union([
	Type.String({ pattern: KEY, description: "An event without a handler." }),
	Type.Object(
		{
			name: Type.String({ pattern: KEY }),
			handler: Type.Optional(ImportRef),
			payload: Type.Optional(BlueprintRef),
			from: Type.Optional(
				Type.Record(Type.String({ pattern: "^.+$" }), Type.String(), {
					additionalProperties: false,
					description:
						'The key of the entity each key of the payload is copied from, or a path inside an object: { "postId": "id" }. A key left out takes the one of its own name.',
				}),
			),
		},
		{ additionalProperties: false },
	),
]);

const EntityEventRef = Type.Ref("#/$defs/EntityEvent");

const EntityEventList = Type.Union([
	EntityEventRef,
	Type.Array(EntityEventRef, { minItems: 1 }),
]);

const EntityEvents = Type.Object(
	{
		onCreate: Type.Optional(EntityEventList),
		onUpdate: Type.Optional(EntityEventList),
		onDelete: Type.Optional(EntityEventList),
		onRestore: Type.Optional(EntityEventList),
		emits: Type.Optional(EntityEventList),
	},
	{
		additionalProperties: false,
		description:
			'Entities only: the events each cycle raises (onRestore: after a repository restore) and, in emits, those its methods raise (this.emit), generated as <Name>Events with eventOf. An event is a name ("created"), raised for a policy such as publishEvents, or { "name": "created", "handler": { "import": "./events.ts#onCreated" } }. With a "payload" (a blueprint, by name or in place) it carries that instead of the whole entity.',
	},
);

const DurationAmount = Type.Optional(Type.Number({ exclusiveMinimum: 0 }));

const Duration = (description: string) =>
	Type.Record(
		Type.String({ pattern: "^(days|hours|minutes|seconds)$" }),
		Type.Number({ exclusiveMinimum: 0 }),
		{ additionalProperties: false, minProperties: 1, description },
	);

const Queues = Type.Record(
	Type.String({ pattern: "^.+$" }),
	Type.Object(
		{
			concurrency: Type.Optional(Type.Integer({ minimum: 1 })),
			backend: Type.Optional(
				Type.Union(
					[
						ImportRef,
						Type.Object(
							{
								use: Type.String(),
								options: Type.Optional(
									Type.Record(Type.String(), Type.Unknown()),
								),
							},
							{ additionalProperties: false },
						),
					],
					{
						description:
							'What holds its jobs; the database without one. { "use": "sqs", "options": { "url" } } of @afora/sqs. It owns the attempts: its jobs take no maxAttempts, lease or backoff.',
					},
				),
			),
		},
		{ additionalProperties: false },
	),
	{
		additionalProperties: false,
		description: "How many jobs of each run at once per process; default 5.",
	},
);

const Jobs = Type.Record(
	Type.String({ pattern: KEY }),
	Type.Object(
		{
			run: Type.String({
				description: 'A use case, or "<Command>.<operation>".',
			}),
			queue: Type.Optional(Type.String({ default: "default" })),
			maxAttempts: Type.Optional(Type.Integer({ minimum: 1, default: 10 })),
			lease: Type.Optional(
				Duration("The longest one attempt takes; default 5 minutes."),
			),
			backoff: Type.Optional(
				Type.Object(
					{
						first: Type.Optional(Duration("Default 10 seconds.")),
						factor: Type.Optional(Type.Number({ minimum: 1, default: 2 })),
						max: Type.Optional(Duration("Default 1 hour.")),
					},
					{ additionalProperties: false },
				),
			),
			context: Type.Optional(
				Type.Record(Type.String(), Type.Unknown(), {
					description:
						'The context of a run, which no user gives; "$input.<key>" takes a required key of the input.',
				}),
			),
		},
		{ additionalProperties: false },
	),
	{
		additionalProperties: false,
		description:
			'Use cases run later, by name. Needs delivery. The step "enqueue", or a dependency "jobs.<name>" in code, asks for one.',
	},
);

const Schedules = Type.Record(
	Type.String({ pattern: KEY }),
	Type.Object(
		{
			job: Type.String({ description: "A key of jobs." }),
			every: Type.Optional(
				Duration("1 minute to 365 days, counted from 1970 in UTC."),
			),
			cron: Type.Optional(
				Type.String({ description: 'Five fields, in UTC: "0 3 * * *".' }),
			),
			input: Type.Optional(
				Type.Record(Type.String(), Type.Unknown(), {
					description: "The input of every run.",
				}),
			),
		},
		{ additionalProperties: false },
	),
	{
		additionalProperties: false,
		description: "When jobs are enqueued by themselves: every or cron.",
	},
);

const Teams = Type.Record(
	Type.String({ pattern: NAME }),
	Type.Object(
		{
			teams: Type.String({
				description:
					"The repository of the tenant. None of the three has a scope.",
			}),
			members: Type.String({
				description:
					'The repository of the members: an entity with the plugin "teamMember", versioned.',
			}),
			accounts: Type.String({ description: "The repository of the accounts." }),
			context: Type.String({
				description: "The context key that says the team of a call.",
			}),
			roles: Type.Record(Type.String(), Type.Array(Type.String()), {
				description: "The scopes of each role.",
			}),
			owner: Type.String({
				description: "The role that owns, with every scope of the others.",
			}),
			manage: Type.String({
				description: "The scope that manages the members.",
			}),
			keys: Type.Optional(
				Type.String({
					description:
						"The repository of the API keys of a tenant, with a scope: one ends with who made it.",
				}),
			),
			invitations: Type.Optional(
				Type.String({
					description:
						'The repository of the invitations: an entity with the plugin "teamInvitation", versioned, without a scope.',
				}),
			),
			verified: Type.Optional(
				Type.String({
					description:
						"The key of the accounts that holds their proven email, to list and accept invitations without the link.",
				}),
			),
		},
		{ additionalProperties: false },
	),
	{
		additionalProperties: false,
		description:
			'Who is in a tenant and with which role, by PascalCase name: the option "team" of team* and apiKeyCreate. Experimental; docs/teams.md.',
	},
);

const Delivery = Type.Object(
	{
		provider: Type.Optional(Type.String()),
		retention: Type.Optional(Duration("1 day to 100 years; default 7.")),
		queues: Type.Optional(
			Type.Record(
				Type.String({ pattern: "^.+$" }),
				Type.Object(
					{ concurrency: Type.Optional(Type.Integer({ minimum: 1 })) },
					{ additionalProperties: false },
				),
				{ additionalProperties: false },
			),
		),
	},
	{
		additionalProperties: false,
		description:
			"Where outboxEvents and subscriptions store events; provider is a key of providers.",
	},
);

const Subscriptions = Type.Record(
	Type.String({ pattern: KEY }),
	Type.Object(
		{
			on: Type.String({ description: '"<Entity>.<event>".' }),
			run: Type.String({ description: '"<Command>.<operation>".' }),
			input: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
			context: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
			queue: Type.Optional(Type.String({ minLength: 1 })),
		},
		{ additionalProperties: false },
	),
	{
		additionalProperties: false,
		description:
			'Operations run when an event is raised, by name (kept between deploys): { "confirmOnPaid": { "on": "Payment.paid", "run": "Bookings.confirm", "input": { "paymentId": "$event.id" } } }. "$event.<key>" is a key of the entity; context is written the same way. Needs delivery, and transaction: true on the commands that raise the event.',
	},
);

const Audit = Type.Object(
	{
		provider: Type.Optional(Type.String()),
		retention: Type.Optional(
			Duration("1 day to 100 years; kept for good without it."),
		),
		tenant: Type.Optional(
			Type.String({
				pattern: KEY,
				description:
					"The context key of the scope of the audited repositories.",
			}),
		),
	},
	{
		additionalProperties: false,
		description:
			'Where the entries of repositories with "audit": true are kept: gives the repository AuditEntries, which auditOf and auditLog read. Experimental; docs/audit.md.',
	},
);

const Idempotency = Type.Object(
	{
		provider: Type.Optional(Type.String()),
		retention: Type.Optional(
			Type.Record(
				Type.String({ pattern: "^(days|hours|minutes|seconds)$" }),
				Type.Number({ exclusiveMinimum: 0 }),
				{
					additionalProperties: false,
					minProperties: 1,
					description: "1 minute to 100 years; default 1 day.",
				},
			),
		),
	},
	{
		additionalProperties: false,
		description:
			"Where idempotent use cases keep answers; provider is a key of providers.",
	},
);

const EntityExpires = Type.Union(
	[
		Type.Object(
			{
				after: Type.Object(
					{
						days: DurationAmount,
						hours: DurationAmount,
						minutes: DurationAmount,
						seconds: DurationAmount,
					},
					{
						additionalProperties: false,
						minProperties: 1,
						description:
							'A duration from createdAt, e.g. { "days": 400 }; the entity gets an expiresAt identity key.',
					},
				),
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				at: Type.String({
					description:
						"A date field (dateTime or date, optional or not) holding when the record expires; without a value it never does.",
				}),
			},
			{ additionalProperties: false },
		),
	],
	{
		description:
			'Entities only: when their records expire, which reads then leave out (unless withExpired): { "after": { "days": 400 } } or { "at": "until" }. Unique keys still count expired records.',
	},
);

const FormulaHooks = (when: string, note: string) =>
	Type.Record(
		Type.String(),
		Type.Union([
			Type.String({ pattern: NAME }),
			Type.Object(
				{
					use: Type.Optional(Type.String({ pattern: NAME })),
					import: Type.Optional(Type.String({ pattern: IMPORT })),
					sensitive: Type.Optional(
						Type.Record(Type.String(), Type.String(), {
							description: "Sensitive key it is given -> why.",
						}),
					),
				},
				{ additionalProperties: false },
			),
		]),
		{
			description: `Use case of the formula -> what runs ${when} it (${note}): a declared use case, or an imported function.`,
		},
	);

const FormulaEntry = Type.Union([
	Type.String({ minLength: 1 }),
	Type.Object(
		{
			use: Type.String({ minLength: 1 }),
			without: Type.Optional(
				StringList("The parts of the formula to leave out."),
			),
			replace: Type.Optional(
				Type.Record(
					Type.String(),
					Type.Object(
						{
							import: Type.String({ pattern: IMPORT }),
							access: Type.Optional(
								Type.Unsafe<object>({
									type: "object",
									description:
										"Who may call it, when not who may call the part.",
								}),
							),
							differs: Type.Optional(
								StringList(
									"errors, idempotent, limits, owner, scope or options.",
								),
							),
						},
						{ additionalProperties: false },
					),
					{
						description:
							'Use case of the formula -> the class in its place: { "publish": { "import": "./publish.ts#MyPublish" } }.',
					},
				),
			),
			before: Type.Optional(FormulaHooks("before", "a throw stops it")),
			after: Type.Optional(
				FormulaHooks("after", "in its transaction, a throw undoes it"),
			),
		},
		{
			additionalProperties: true,
			description:
				'{ "use": "publishable", "without": ["unpublish"] }, with the options of the formula beside them.',
		},
	),
]);

/** `$defs.Presentation`: `validateSpec` checks what is in it. */
const Text = Type.Unknown();
const Keys = Type.Array(Type.String());
const presentationDefinition = Type.Object(
	{
		label: Type.Optional(Text),
		title: Type.Optional(Text),
		columns: Type.Optional(Keys),
		search: Type.Optional(Keys),
		filters: Type.Optional(Keys),
		order: Type.Optional(Keys),
		fields: Type.Optional(
			Type.Record(
				Type.String(),
				Type.Object(
					{ label: Type.Optional(Text), values: Type.Optional(Text) },
					{ additionalProperties: false },
				),
			),
		),
	},
	{
		additionalProperties: false,
		description:
			'For interfaces only, plain text. A text, or one by language; title: "Order #{number}". Experimental.',
	},
);

const Presentation = Type.Optional(Type.Ref("#/$defs/Presentation"));

const BlueprintDeclaration = Type.Object(
	{ fields: FieldsOf, presentation: Presentation },
	{ additionalProperties: false },
);

const RecordDeclaration = Type.Object(
	{
		fields: Fields,
		sensitive: Type.Optional(
			StringList(
				"Keys always masked by toJSON(); `password` properties already are.",
			),
		),
		encrypted: Type.Optional(
			StringList(
				"Entities only: keys stored encrypted (AFORA_ENCRYPTION_KEYS), masked as sensitive; never unique, matched, ordered by, indexed or incremented. Experimental.",
			),
		),
		acceptPlain: Type.Optional(
			StringList(
				"Entities only: those of encrypted still stored in clear, until app.migrate. Experimental.",
			),
		),
		unique: Type.Optional(
			StringList(
				"Keys that are unique (repositories get findBy<Key>); `slug` properties already are.",
			),
		),
		change: Type.Optional(
			StringList("Keys that get a change.<key>(value) method."),
		),
		derive: Type.Optional(
			Type.Record(Type.String(), Type.String({ minLength: 1 }), {
				description:
					'Keys filled when a new value omits them, each copied from another key or a path in an object: { "slug": "title", "city": "address.city" }.',
			}),
		),
		plugins: Type.Optional(
			StringList(
				"Std record plugins: publishable, archivable, taggable, ownable (ownerId), authenticatable, verifiable (emailVerifiedAt), session, emailLink, accountLink, secondFactor, apiKey, teamMember, teamInvitation; or one a formula of a package brings.",
			),
		),
		formulas: Type.Optional(
			Type.Array(FormulaEntry, {
				description:
					'Entities only: behaviors, each a record plugin with its use cases, routes and indexes: ["publishable"]. The "resources" of a command serve them. Standard ones, or those of a package. Experimental.',
			}),
		),
		events: Type.Optional(EntityEvents),
		id: Type.Optional(
			Type.Union(
				[
					Type.Literal("uuid7"),
					Type.Literal("uuid"),
					Type.Literal("key"),
					Type.Literal("serial"),
				],
				{
					description:
						'Entities only: how ids are made. "uuid7" (default) generates and accepts UUID v7; "uuid" accepts any UUID version (v4 from an existing database) and generates v7; "key" is a natural key (1 to 256 characters) the input must hold, never generated; "serial" is a positive integer the database assigns on create (an auto-increment, serial or identity column), which needs a provider with capabilities.generatedIds. On the wire the id is a string for "uuid7", "uuid" and "key", and an integer (a JSON number) for "serial": the type a client gives it, and the one toOpenAPI and jsonSchemaOf give it.',
				},
			),
		),
		versioned: Type.Optional(
			Type.Boolean({
				description:
					"Entities only: adds a version identity key that update checks (optimistic concurrency, RepositoryConcurrencyConflict on a stale write) and bumps.",
			}),
		),
		expires: Type.Optional(EntityExpires),
		schemaVersion: Type.Optional(
			Type.Integer({
				minimum: 1,
				description:
					"Entities only: the version of the stored shape (1 when absent). Rows store it under $v; reads bring older rows up through upgrade.",
			}),
		),
		upgrade: Type.Optional(
			Type.Record(Type.String({ pattern: "^[1-9][0-9]*$" }), ImportRef, {
				additionalProperties: false,
				description:
					'Entities only: the hand-written step that brings a stored row up to each version: { "2": { "import": "./upgrades.ts#toV2" } }, each (data) => data. Keys from 2 to schemaVersion.',
			}),
		),
		previousNames: Type.Optional(
			StringList(
				"Entities only: the names the entity had before; app.migrate moves their rows and start({ lock }) accepts the rename.",
			),
		),
		presentation: Presentation,
		implementation: Type.Optional(
			Type.Object(
				{ import: ImportRef.properties.import },
				{
					additionalProperties: false,
					description:
						'The class written by hand that extends the generated <Name>Base, { "import": "../domain/booking.ts#Booking" }. Repositories, events, fields, lists and the application use it.',
				},
			),
		),
	},
	{ additionalProperties: false },
);

const RepositoryDeclaration = Type.Object(
	{
		entity: Type.String({ description: "The entity it stores." }),
		deletion: Type.Optional(
			Type.Union([Type.Literal("hard"), Type.Literal("soft")], {
				default: "hard",
				description: "Physical removal or retained rows hidden by deletedAt.",
			}),
		),
		actions: Type.Optional(
			Type.Array(Type.String(), {
				description:
					"Omitted: those the use cases use. findById, findBy<Key> (unique keys), findManyBy<Key> (other keys), findMany, exists, findPage, findCursor, explain (how a query would be read, without reading), forEachPage (walks the pages of a cursor query; not a step), create, update, delete, restore (soft deletion only), increment (number keys in change, atomic), patch (change keys, atomic, without reading), patchMany, incrementMany and deleteMany (every row that matches, up to a limit), count, aggregate (counts and sums by group), search (the words of an index with search).",
			}),
		),
		provider: Type.Optional(ProviderOrKey),
		relations: Type.Optional(
			StringList(
				"Repositories of every entity the entity holds, at any depth. Omitted: the one of each.",
			),
		),
		environments: Type.Optional(StringList("Environments it depends on.")),
		text: Type.Optional(StringList("Keys searched without case and accents.")),
		indexes: Type.Optional(
			Type.Record(
				Type.String({ pattern: KEY }),
				Type.Object(
					{
						where: Type.Array(Type.String(), {
							description:
								"Keys matched by equality; [] for a range of orderBy.",
						}),
						orderBy: Type.Optional(
							Type.String({
								description: "The scalar key it reads in order of.",
							}),
						),
						startsWith: Type.Optional(
							Type.String({ description: "Or a key of text." }),
						),
						search: Type.Optional(
							StringList("Alone: the keys of full-text search."),
						),
						language: Type.Optional(
							Type.String({ description: 'That of search: "english".' }),
						),
					},
					{ additionalProperties: false },
				),
				{
					description:
						"Access patterns by name; a query that matches one reads through it, and the provider can build it (a GSI, an SQL index).",
				},
			),
		),
		scans: Type.Optional(
			Type.Union(
				[Type.Literal("allow"), Type.Literal("warn"), Type.Literal("reject")],
				{
					default: "allow",
					description:
						"A query only a scan serves: runs, logs repository-scan, or throws InvalidRepositoryQuery.",
				},
			),
		),
		parents: Type.Optional(
			Type.Record(
				Type.String({ pattern: KEY }),
				Type.Object(
					{
						repository: Type.String({
							pattern: NAME,
							description: "The repository of the parent.",
						}),
						onDelete: Type.Union(
							[Type.Literal("cascade"), Type.Literal("restrict")],
							{
								description:
									"What the delete of the parent does to the entities: deletes them with it, hard or soft as this repository deletes (cascade), or refuses with RepositoryDeleteRestricted, a 409, while any is left (restrict).",
							},
						),
					},
					{ additionalProperties: false },
				),
				{
					description:
						"The parents of its entities, by the key of the entity holding the id of the parent (a single value, not an entity). The delete of a parent repository walks them, at any depth, once the application registers them; they cannot form a cycle.",
				},
			),
		),
		scope: Type.Optional(
			Type.Object(
				{
					key: Type.String({
						description: "A required text or number.",
					}),
					context: Type.String({
						pattern: KEY,
					}),
				},
				{
					additionalProperties: false,
					description:
						"Keeps tenants apart: reads, writes and unique keys stay in the tenant the context gives. A use case depending on it declares the context key.",
				},
			),
		),
		audit: Type.Optional(
			Type.Boolean({
				default: false,
				description:
					"Each write leaves an entry in the audit log: who, what, when, the values before and after, none sensitive. Needs the top-level audit.",
			}),
		),
	},
	{ additionalProperties: false },
);

/** The input of a use case, whose keys may be the ends of a range of a `list` with `filter`. */
const InputRef = Type.Union(
	[
		Type.String({ pattern: NAME }),
		Type.Object(
			{
				fields: Type.Record(
					Type.String({
						pattern: "^[A-Za-z_$][A-Za-z0-9_$]*(\\.(gte?|lte?))?$",
					}),
					FieldRef,
					{ additionalProperties: false },
				),
			},
			{ additionalProperties: false },
		),
	],
	{ description: 'A blueprint name, or { "fields": {...} }.' },
);

const Exception = Type.Object(
	{
		layer: Type.String({
			description:
				"One of: schema, property, blueprint, record, entity, use-case, repository, environment, event, command, application, output, interface, service.",
		}),
		message: Type.Optional(
			Type.String({ description: 'The message. "<Name>." when omitted.' }),
		),
		status: Type.Optional(
			Type.Integer({
				minimum: 400,
				maximum: 599,
				description: "Its status in every output whose statuses omit it.",
			}),
		),
	},
	{ additionalProperties: false },
);

const StepValue = Type.Unknown({
	description:
		'A value: a "$reference" ($input.key, $context.key, $env.dep.VAR, $now, $name.path), a JSON literal ({ "literal": "$5" } for a string that starts with $), { "expr": <expression> } or a mapping of values.',
});
const StepArgs = Type.Optional(
	Type.Union([Type.Array(StepValue), Type.String({ pattern: "^\\$" })], {
		description:
			'The arguments: a list of values, or one "$reference" to a list, which is spread.',
	}),
);
const StepAs = Type.Optional(Type.String({ description: "Binds the result." }));
const StepClear = Type.Optional(
	Type.Union([Type.Literal("null"), Type.Literal("empty")], {
		description:
			'What clears an optional key: null, or "empty" for null and "".',
	}),
);
const StepTrim = Type.Optional(Type.Boolean());
const StepErrorRef = Type.Union([
	Type.String(),
	Type.Object({ core: Type.String() }, { additionalProperties: false }),
]);

/** The definition of an expression, `$defs.StepExpression`. */
const stepExpressionDefinition = Type.Object(
	Object.fromEntries(
		Object.entries(EXPRESSION_OPERATORS).map(([operator, takes]) => [
			operator,
			Type.Optional(
				takes === "one"
					? Type.Unknown()
					: Type.Array(
							Type.Unknown(),
							takes === "pair" ? { minItems: 2, maxItems: 2 } : { minItems: 1 },
						),
			),
		]),
	),
	{
		additionalProperties: false,
		minProperties: 1,
		maxProperties: 1,
		description:
			'Experimental: one operator. An operand is a "$reference", a literal, a list, { "literal": <object> } or an expression. Only true holds.',
	},
);

const ViewPath = Type.String({ pattern: "^\\$(\\.[A-Za-z0-9_]+)*$" });

const View = Type.Object(
	{
		of: Type.String({
			pattern: NAME,
			description: "The entity, record or blueprint it is of.",
		}),
		include: Type.Optional(
			Type.Record(
				Type.String({ pattern: KEY }),
				Type.Union([
					Type.String({ pattern: NAME }),
					Type.Object(
						{ count: Type.Literal(true) },
						{ additionalProperties: false },
					),
				]),
				{
					minProperties: 1,
					description:
						'For the result of a find with include: the entity of the children, or { "count": true }. Paths start at $.entity and $.<include>.',
				},
			),
		),
		fields: Type.Record(
			Type.String({ pattern: KEY }),
			Type.Union([
				ViewPath,
				Type.Object(
					{ view: Type.String({ pattern: NAME }), of: ViewPath },
					{ additionalProperties: false },
				),
				Type.Object(
					{
						run: Type.String(),
						fn: ImportRef,
						args: Type.Optional(Type.Array(Type.Unknown())),
						params: Type.Optional(BlueprintRef),
						returns: Type.Ref("#/$defs/Field"),
					},
					{ additionalProperties: false },
				),
			]),
			{
				minProperties: 1,
				description:
					'Each a path ("$.author.name"), { "view", "of" } for a view of a value or of each item of a list, or { "run", "fn", "returns" }, a function given paths.',
			},
		),
	},
	{ additionalProperties: false },
);

const StepExpression = Type.Ref("#/$defs/StepExpression");
const StepWhen = Type.Optional(StepExpression);
const ManyWhere = Type.Record(Type.String(), Type.Unknown(), {
	minProperties: 1,
	description: "Which rows, as in findMany, with its keys written out.",
});
const ManyLimit = Type.Integer({
	minimum: 1,
	maximum: 10000,
	description: "When more match, none is written.",
});
const StepRef = Type.Ref("#/$defs/Step");
const StepList = Type.Optional(Type.Array(StepRef));

/** The definitions of what a step makes of its errors, `$defs.StepCatch` and `$defs.StepRetry`. */
const stepCatchDefinition = Type.Record(Type.String(), StepErrorRef, {
	minProperties: 1,
	description: "Exception name -> one of `errors`.",
});
const stepRetryDefinition = Type.Object(
	{
		times: Type.Integer({ minimum: 1, maximum: MAX_RETRIES }),
		delay: Type.Optional(
			Type.Integer({
				minimum: 0,
				maximum: MAX_RETRY_DELAY,
				description: "Milliseconds.",
			}),
		),
		when: Type.Array(Type.String({ minLength: 1 }), {
			minItems: 1,
			description: "Exception names.",
		}),
	},
	{ additionalProperties: false },
);
const StepCatch = Type.Optional(Type.Ref("#/$defs/StepCatch"));
const StepRetry = Type.Optional(Type.Ref("#/$defs/StepRetry"));

const StepInclude = Type.Optional(
	Type.Record(
		Type.String(),
		Type.Object(
			{
				where: Type.Optional(StepValue),
				orderBy: Type.Optional(StepValue),
				limit: Type.Optional(StepValue),
				count: Type.Optional(Type.Literal(true)),
				by: Type.Optional(
					Type.String({ description: "The parent key, if several." }),
				),
				give: Type.Optional(
					Type.Record(
						Type.String(),
						Type.Union([
							Type.Literal("count"),
							Type.Record(Type.String(), Type.String()),
						]),
						{ description: 'What to aggregate of them, as "aggregate".' },
					),
				),
			},
			{ additionalProperties: false },
		),
		{
			minProperties: 1,
			description:
				'Experimental: children per entity, by repository dependency whose "parents" name this one, or their count; `as` is { entity, <dependency> }.',
		},
	),
);

/** The definition of a step, `$defs.Step`: its lists hold steps. */
const stepDefinition = Type.Union(
	[
		Type.Object(
			{
				find: Type.String({
					description:
						'"<repository>.<read action>", e.g. "users.findByEmail".',
				}),
				args: StepArgs,
				include: StepInclude,
				lock: Type.Optional(
					Type.Literal(true, {
						description:
							"findBy<Key> only: holds the row until the transaction ends.",
					}),
				),
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				ensure: Type.Union(
					[
						Type.Literal("exists"),
						Type.Literal("absent"),
						Type.Literal("equals"),
						Type.Literal("notEquals"),
						Type.Literal("lessThan"),
						Type.Literal("atMost"),
						Type.Literal("atLeast"),
						Type.Literal("greaterThan"),
						Type.Literal("true"),
						Type.Literal("false"),
						Type.Literal("holds"),
					],
					{
						description:
							"What to check; throws `error` when it fails. `equals`/`notEquals` compare `value` with `other` structurally; `lessThan` (<), `atMost` (<=), `atLeast` (>=) and `greaterThan` (>) compare two finite numbers or two Dates, and any other operand throws InvalidUseCaseStep (invalid_comparison). `holds`: the caller has the scope `value`, in the tenant of `access.tenant` or everywhere. The comparing kinds require `other`; the others refuse it.",
					},
				),
				value: StepValue,
				other: Type.Optional(StepValue),
				error: StepErrorRef,
				details: Type.Optional(StepValue),
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				ensure: StepExpression,
				error: StepErrorRef,
				details: Type.Optional(StepValue),
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				build: Type.String({ description: "A declared record or entity." }),
				values: StepValue,
				as: Type.String(),
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				change: Type.String({ description: "A $reference to a record." }),
				key: Type.String(),
				value: StepValue,
				ifPresent: Type.Optional(
					Type.Boolean({
						description:
							"Skips the step when the value is absent: a partial update.",
					}),
				),
				clear: StepClear,
				trim: StepTrim,
				as: StepAs,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				change: Type.String({ description: "A $reference to a record." }),
				from: StepValue,
				keys: Type.Array(Type.String(), {
					minItems: 1,
					description:
						'The change keys that "from" gives; an absent one is kept.',
				}),
				clear: StepClear,
				trim: StepTrim,
				as: StepAs,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				invoke: Type.String({ description: "A $reference to a record." }),
				method: Type.String(),
				args: StepArgs,
				as: StepAs,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				create: Type.String({ description: "A repository dependency." }),
				value: StepValue,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				update: Type.String({ description: "A repository dependency." }),
				value: StepValue,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				delete: Type.String({ description: "A repository dependency." }),
				value: StepValue,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				restore: Type.String({
					description: "A repository dependency with soft deletion.",
				}),
				value: StepValue,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				increment: Type.String({
					description:
						"Experimental: adds to a stored entity in one atomic write. A repository dependency.",
				}),
				id: Type.Unknown({ description: "The id, or the entity." }),
				by: Type.Record(Type.String(), Type.Unknown(), {
					minProperties: 1,
					description:
						"Number key of the entity's change -> a number or a $reference.",
				}),
				create: Type.Optional(
					Type.Unknown({
						description: "The values to create it with when the id holds none.",
					}),
				),
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				patch: Type.String({
					description:
						"Experimental: stores keys of an entity in one atomic write, without reading it. A repository dependency.",
				}),
				id: Type.Unknown({ description: "The id, or the entity." }),
				set: Type.Record(Type.String(), Type.Unknown(), {
					minProperties: 1,
					description:
						"Change key -> value; null clears an optional one, an absent value keeps it.",
				}),
				where: Type.Optional(
					Type.Record(Type.String(), Type.Unknown(), {
						description:
							"What the stored entity must hold: a value, { in } or null (none). No match: nothing written, as is undefined.",
					}),
				),
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				patchMany: Type.String({
					description:
						"Experimental: a patch of every row that matches, all or none.",
				}),
				where: ManyWhere,
				set: Type.Record(Type.String(), Type.Unknown(), {
					minProperties: 1,
				}),
				limit: ManyLimit,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				incrementMany: Type.String({
					description: "Experimental: an increment of every row that matches.",
				}),
				where: ManyWhere,
				by: Type.Record(Type.String(), Type.Unknown(), {
					minProperties: 1,
				}),
				limit: ManyLimit,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				deleteMany: Type.String({
					description: "Experimental: deletes every row that matches.",
				}),
				where: ManyWhere,
				limit: ManyLimit,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				call: Type.String({ description: "A use case dependency." }),
				input: StepValue,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				service: Type.String({
					description: "<service dependency>.<method>. Experimental.",
				}),
				args: StepArgs,
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				enqueue: Type.String({ description: "A key of jobs." }),
				input: StepValue,
				delay: Type.Optional(
					Type.Unknown({ description: '{ "minutes": 5 }. Not with at.' }),
				),
				at: Type.Optional(
					Type.Unknown({ description: "A date with its offset." }),
				),
				key: Type.Optional(
					Type.Unknown({ description: "Stores it once per key." }),
				),
				as: StepAs,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				run: Type.String({ description: "A name, unique in the use case." }),
				fn: ImportRef,
				args: StepArgs,
				params: Type.Optional(BlueprintRef),
				returns: Type.Optional(Type.Ref("#/$defs/Field")),
				as: StepAs,
				catch: StepCatch,
				retry: StepRetry,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{ return: StepValue, when: StepWhen },
			{ additionalProperties: false },
		),
		Type.Object(
			{
				each: Type.String({
					pattern: "^\\$",
					description:
						"A $reference to a list: `steps` run once per item, in order.",
				}),
				item: Type.String(),
				steps: Type.Array(StepRef, { minItems: 1 }),
				collect: Type.Optional(
					Type.String({
						pattern: "^\\$",
						description: "What each run gives to the list of `as`.",
					}),
				),
				limit: Type.Optional(Type.Integer({ minimum: 1 })),
				as: StepAs,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				try: Type.Array(StepRef, {
					minItems: 1,
					description:
						"Steps that may fail; in a transaction, what they did is undone when they do.",
				}),
				catch: Type.Array(
					Type.Object(
						{
							on: Type.Optional(
								Type.Array(Type.String({ minLength: 1 }), {
									minItems: 1,
									description: "Exception names; without it, any.",
								}),
							),
							when: StepWhen,
							as: Type.Optional(
								Type.String({
									description: "Binds { name }, of the error, in `steps`.",
								}),
							),
							steps: Type.Array(StepRef),
						},
						{ additionalProperties: false },
					),
					{
						minItems: 1,
						description: "The first entry whose on and when match runs.",
					},
				),
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				cases: Type.String({
					pattern: "^\\$",
					description:
						"A $reference: absent runs when it is undefined or null, else present.",
				}),
				present: StepList,
				absent: StepList,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				cases: Type.String({
					pattern: "^\\$",
					description: "A $reference: its value names the list of `of` to run.",
				}),
				of: Type.Record(Type.String(), Type.Array(StepRef), {
					minProperties: 1,
				}),
				default: StepList,
				when: StepWhen,
			},
			{ additionalProperties: false },
		),
	],
	{
		description:
			"A step: find, ensure, build, change, invoke, create, update, delete, restore, patch, call, service, enqueue, run, cases, each, try or return (last). Experimental: when skips the step unless it is true, and a return with it ends early; cases runs the list its value chooses, each its steps per item, and try the steps that follow an error. On a step that calls something, catch maps errors and retry runs it again.",
	},
);

const RouteCookie = Type.Object(
	{
		name: Type.String({ description: "The name of the cookie." }),
		httpOnly: Type.Optional(Type.Boolean({ default: true })),
		secure: Type.Optional(Type.Boolean({ default: true })),
		sameSite: Type.Optional(
			Type.Union(
				[Type.Literal("strict"), Type.Literal("lax"), Type.Literal("none")],
				{ default: "lax" },
			),
		),
		path: Type.Optional(Type.String({ default: "/" })),
		domain: Type.Optional(Type.String()),
		maxAge: Type.Optional(
			Type.Integer({ minimum: 0, description: "Seconds the cookie lives." }),
		),
	},
	{ additionalProperties: false },
);

const UseCaseRoute = Type.Object(
	{
		method: Type.Union(
			[
				"get",
				"post",
				"put",
				"patch",
				"delete",
				"GET",
				"POST",
				"PUT",
				"PATCH",
				"DELETE",
			].map((method) => Type.Literal(method)),
			{ description: "The HTTP method, in either case." },
		),
		path: Type.Optional(
			Type.String({
				pattern: "^/",
				description:
					'After the basePath of the sink, e.g. "/posts/{slug}": a {name} segment fills the scalar input key "name". Without it, the default of the sink: /{command}/{operation}.',
			}),
		),
		status: Type.Optional(
			Type.Union(
				[
					Type.Literal(200),
					Type.Literal(201),
					Type.Literal(202),
					Type.Literal(204),
				],
				{ default: 200, description: "The status of a success." },
			),
		),
		statuses: Type.Optional(
			Type.Array(
				Type.Integer({
					minimum: 200,
					maximum: 599,
					not: {
						anyOf: [
							{ enum: [204, 205, 400, 500] },
							{ minimum: 300, maximum: 399 },
						],
					},
				}),
				{
					uniqueItems: true,
					description:
						"The other statuses execute may choose with withStatus(status, body) (hand-written code, or a run step whose result the return gives), each with the same response, e.g. [503] for a health check. A 2xx with a body (not 204 or 205), a 4xx or a 5xx, but not 400 or 500 (kept for problems), nor the status itself. An HTTP sink answers an undeclared one with UndeclaredStatus, a masked 500.",
				},
			),
		),
		query: Type.Optional(
			StringList(
				"Scalar input keys read from the query string. A get or delete already reads from the query every key with no other place.",
			),
		),
		headers: Type.Optional(
			Type.Record(Type.String({ pattern: KEY }), Type.String(), {
				description:
					'Scalar input keys read from request headers: { "locale": "accept-language" }.',
			}),
		),
		cookie: Type.Optional(
			Type.Record(Type.String({ pattern: KEY }), Type.String(), {
				description:
					'Scalar input keys read from cookies: { "session": "sid" }.',
			}),
		),
		setCookie: Type.Optional(
			Type.Record(Type.String({ pattern: KEY }), RouteCookie, {
				description:
					"Scalar response keys sent as cookies instead of in the body. An empty text removes the cookie.",
			}),
		),
		cache: Type.Optional(Type.Literal("no-store")),
		body: Type.Optional(
			Type.Boolean({
				default: false,
				description:
					"Only on a delete: true reads the input keys with no other place from a JSON body instead of the query (an empty body is {}). A get never reads a body, and a post, put or patch always does.",
			}),
		),
	},
	{
		additionalProperties: false,
		description:
			"Where the use case is served over HTTP. The input stays the only description of what it takes: the route says where each key is read from. What is left is the JSON body of a post, put or patch (or of a delete with body: true), and the query of a get or delete. The route option of a sink overrides method, path, status, statuses and body.",
	},
);

const AccessFlag = Type.Optional(
	Type.String({
		description:
			"A boolean flag of flags that must be on for the caller: off is a 403. Experimental.",
	}),
);

const UseCaseAccess = Type.Union(
	[
		Type.Object(
			{ public: Type.Literal(true), flag: AccessFlag },
			{ additionalProperties: false, description: "Anyone may call." },
		),
		Type.Object(
			{
				public: Type.Optional(Type.Literal(false)),
				flag: AccessFlag,
				scopes: Type.Optional(
					StringList("Scopes the caller must have, all of them."),
				),
				owner: Type.Optional(
					Type.Object(
						{
							input: Type.String({
								pattern: KEY,
								description:
									"A scalar input key that must equal the subject of the caller.",
							}),
							claim: Type.Optional(
								Type.String({
									description:
										"Compare with this claim of the caller instead of its subject.",
								}),
							),
						},
						{ additionalProperties: false },
					),
				),
				context: Type.Optional(
					Type.Record(
						Type.String({ pattern: KEY }),
						Type.String({ pattern: "^(subject|scopes|claims\\.[^.]+)$" }),
						{
							description:
								'Context keys filled from the caller, over what the request sent: "subject", "scopes" or "claims.<name>".',
						},
					),
				),
				tenant: Type.Optional(
					Type.Object(
						{ context: Type.String({ pattern: KEY }) },
						{
							additionalProperties: false,
							description:
								"The scopes may be held in the tenant this context key gives, or everywhere. Needs scopes.",
						},
					),
				),
				verified: Type.Optional(
					Type.Literal(true, {
						description:
							'The caller has a verified email (docs/auth.md). The sink says who: "auth": { "verified": { "repository" } }. Experimental.',
					}),
				),
				secondFactor: Type.Optional(
					Type.Literal(true, {
						description:
							"Signed in with a second factor (docs/auth.md). Experimental.",
					}),
				),
			},
			{
				additionalProperties: false,
				description:
					"An authenticated caller ({} asks for nothing more), with these scopes, that is the owner, and whose values fill the context.",
			},
		),
	],
	{
		description:
			"Who may call the use case through an output, enforced before it runs: a caller without it gets a 401 or a 403. Without access, nothing is checked.",
	},
);

const UseCaseIdempotent = Type.Boolean({
	default: false,
	description:
		"A call repeated with its Idempotency-Key is answered once; needs the top-level idempotency.",
});

const UseCaseLimits = Type.Array(
	Type.Object(
		{
			max: Type.Integer({ minimum: 1 }),
			per: Type.Union([Type.String(), Type.Array(Type.String())], {
				description:
					'"subject", "claims.<name>", "context.<key>" or "input.<key>"; a list counts the values together.',
			}),
			window: Duration("1 second to 366 days."),
		},
		{ additionalProperties: false },
	),
	{ minItems: 1, description: "Calls past max in the window get a 429." },
);

const UseCaseLive = Type.Object(
	{ topics: Type.Array(Type.String(), { minItems: 1 }) },
	{
		additionalProperties: false,
		description:
			'Of a read: topics that change its answer, "orders/{input.id}"; a list or get derives them.',
	},
);

const GenericUseCaseDeclaration = Type.Object(
	{
		generic: Type.String({
			description:
				"A standard use case (afora_catalog useCases): create, get, list, report, update, delete, restore, publish, unpublish, archive, unarchive, tag, untag, register, login, changePassword, refresh, logout, sessionList, sessionRevoke, sessionRevokeAll, loginVerify, totpStart, totpConfirm, totpStop, totpRecovery, emailLinkStart, emailLinkSend, emailLinkFinish, oauthStart, oauthCallback, oauthLinkStart, oauthLink, passwordResetStart, passwordResetSend, passwordResetFinish, emailVerifyStart, emailVerifySend, emailVerifyFinish, changeEmail, apiKeyCreate, apiKeyRevoke, teamCreate, teamInvite, teamInviteSend, teamInvitations, teamJoin, teamRole, teamRemove, auditOf, auditLog, export, exportRun, import, importRun or transferStatus; health or ready (GET /health, /ready); or one a formula of a package brings.",
		}),
		repository: Type.Optional(
			Type.String({
				pattern: NAME,
				description:
					"The repository it is made for, with its actions and entity plugins; none for health and ready.",
			}),
		),
		options: Type.Optional(
			Type.Record(Type.String({ pattern: KEY }), Type.Unknown(), {
				description:
					'"errors" ({ "notFound" | "conflict" | "invalid" | "owner": an exception name }) and those of each in afora_catalog useCases: "as" (response key), "owner" ({ "key"?, "context" }; "key": "id" for an entity that is the caller, not for create and register), and per use case "omit", "values", "relations" (create, register and update: { <key>: { "shared": true } } lets the input name an entity of another owner), "takesTokenKeys" (register: true lets it take the keys a token is made from, which a public register refuses; only with an access that asks for scopes, and never the token version key), "set", "clear" (update: "empty"), "computed" (create: a list of keys of the entity that the input does not take and that "before", which it needs, gives back; they may be required keys of the entity), "where" (list: a list of keys of the entity, each a required key of the input matched by equality, e.g. the parent of the children it lists), "filter" (list: optional input keys, or { "key", "range": true }: "<key>.gt", ".gte", ".lt", ".lte"), "search" (list: keys of the text of the repository, searched by the optional input "q"), "orderBy", "maxLimit" (list: the largest limit, 100 by default), "by", "give" and "maxGroups" (report: those of "aggregate", written out; it takes "where" and "filter" as list does), "columns", "storage" and "job" for export, import and transferStatus (docs/std-use-cases.md), and "token" for login and refresh ({ "secret": { "env": "NAME" }, "issuer"?, "audience"?, "expiresIn"?, "algorithm"?, "refresh"?: { "expiresIn" }, "scopes"?, "scopesFrom"?, "claims"?, "versionFrom"?, "rotate"? }: login then answers a token; "versionFrom" names a required, integer, sensitive key listed in change, the token version that each refresh token carries and refresh compares with the stored one; "rotate": true makes refresh add 1 to it, so a refresh token is used once), and for logout and changePassword (the same object, or { "versionFrom" }: they add 1 to the token version, ending the refresh tokens issued before; logout then needs "owner": { "key": "id", "context" }), "sessions" for login, refresh and logout (the name of a repository of an entity with the plugin "session", with create, findById, increment and delete: a session per device, each refresh token used once, a reuse ends the session; logout then takes the refreshToken and ends that session only; needs token.refresh, not with rotate), for changePassword and passwordResetFinish (with findMany and delete: they end every session of the account); "device" for login and emailLinkFinish ({ "label"?: "context.<key>", "address"?: "context.<key>" }, kept in the session with the plugin "sessionDevice"); sessionList, sessionRevoke and sessionRevokeAll need "owner": { "key": "subject", "context" }; "factors" for login, emailLinkFinish, oauthCallback, loginVerify and totp* (the name of a repository of a versioned entity with the plugin "secondFactor": login then answers a challenge to an account with a second factor on; docs/auth.md); "attempts" for login, emailLinkStart, passwordResetStart, emailVerifyStart, changeEmail and an emailVerifyFinish of codes ({ "max": 5, "window": { "minutes": 15 }, "by": ["email", "context.address"] }; then a 429); "verified": true for login (403 until the email is proven) and "verify" for register ({ "job", "expiresIn"? }); those of emailLink*, oauth*, passwordReset*, emailVerify*, changeEmail and apiKey* (apiKeyCreate: "scopes", "prefix", "maxLife") are in docs/auth.md, those of teamInvit* in docs/teams.md; "team" for team* and apiKeyCreate (a key of "teams"); those that write also take "before" and "after" ({ "import": "./file.ts#function" }, run before and after the write), "dependencies" (key -> name of a use case, repository or environment, for them) and "throws" (as in "errors").',
			}),
		),
		description: Type.Optional(Type.String()),
		tags: Type.Optional(StringList("Tags, for documentation.")),
		deprecated: Type.Optional(Type.Boolean({ default: false })),
		route: Type.Optional(UseCaseRoute),
		access: Type.Optional(UseCaseAccess),
		idempotent: Type.Optional(UseCaseIdempotent),
		limits: Type.Optional(UseCaseLimits),
		live: Type.Optional(UseCaseLive),
		presentation: Presentation,
	},
	{
		additionalProperties: false,
		description:
			"A standard use case made for a repository: its input, response, dependencies and steps follow the repository and its entity.",
	},
);

const UseCaseParts = Type.Union(BlueprintRef.anyOf, {
	description:
		"What each part of an answer given in parts must be, yielded by async *execute() (docs/parts.md). Experimental.",
});

const WrittenUseCaseDeclaration = Type.Object(
	{
		description: Type.Optional(Type.String()),
		tags: Type.Optional(StringList("Tags, for documentation.")),
		deprecated: Type.Optional(Type.Boolean({ default: false })),
		route: Type.Optional(UseCaseRoute),
		access: Type.Optional(UseCaseAccess),
		idempotent: Type.Optional(UseCaseIdempotent),
		limits: Type.Optional(UseCaseLimits),
		live: Type.Optional(UseCaseLive),
		presentation: Presentation,
		flags: Type.Optional(
			StringList(
				"The flags it reads, in this.flags or $flags.<name>. Experimental.",
			),
		),
		versioned: Type.Optional(
			Type.Boolean({
				default: false,
				description:
					"Only on a contract with an input version: it also takes that version as If-Match.",
			}),
		),
		input: InputRef,
		response: Type.Union([BlueprintRef, FieldRef], {
			description:
				'A blueprint, or a list written as a field: "Article[]", { "type": "Article", "list": { "maxItems": 50 } } or { "fields": {...}, "list": true }. The use case then answers an array.',
		}),
		context: Type.Optional(BlueprintRef),
		parts: Type.Optional(UseCaseParts),
		dependencies: Type.Optional(
			Type.Record(Type.String({ pattern: KEY }), Type.String(), {
				description:
					'Key -> name of a declared use case, repository or environment, a key of "services", "jobs.<name>", "CurrentDelivery" or "Logger".',
			}),
		),
		errors: Type.Optional(
			StringList(
				"Declared exceptions, or exceptions exported by @afora/core (afora_catalog coreExceptions), a caller should expect.",
			),
		),
		implementation: Type.Optional(
			Type.Union(
				[
					Type.Object(
						{ steps: Type.Array(StepRef, { minItems: 1 }) },
						{ additionalProperties: false },
					),
					ImportRef,
				],
				{
					description:
						'Omitted, the use case is a contract (contractOf): what a client calls, which no command runs. { "steps": [...] } (complete, no hand-written file) or { "import": "./file.ts#Class" } (a class extending the generated <Name>Base).',
				},
			),
		),
	},
	{ additionalProperties: false },
);

const UseCaseDeclaration = Type.Union(
	[WrittenUseCaseDeclaration, GenericUseCaseDeclaration],
	{
		description:
			'A use case written here (input, response, implementation) or a standard one made for a repository ({ "generic": "create", "repository": "Posts" }).',
	},
);

const Resource = Type.Object(
	{
		path: Type.String({ pattern: "^/" }),
		actions: Type.Optional(
			Type.Array(
				Type.Unsafe<string>({
					enum: ["create", "get", "list", "update", "delete"],
				}),
				{
					uniqueItems: true,
					description:
						"All by default; [] gives only the operations of the formulas.",
				},
			),
		),
		names: Type.Optional(
			Type.Unsafe<object>({
				type: "object",
				additionalProperties: { type: "string", pattern: KEY },
				description: "Operation -> its name in the command.",
			}),
		),
		access: Type.Optional(
			Type.Unsafe<object>({
				type: "object",
				description:
					'One for every operation, or one by operation: { "publish": { "scopes": ["posts:publish"] } }.',
			}),
		),
	},
	{ additionalProperties: false },
);

const CommandDeclaration = Type.Object(
	{
		description: Type.Optional(Type.String()),
		tags: Type.Optional(StringList("Tags, for documentation.")),
		context: Type.Optional(BlueprintRef),
		useCases: Type.Optional(
			Type.Record(Type.String({ pattern: KEY }), Type.String(), {
				minProperties: 1,
				description:
					'Operation name -> name of a declared use case (e.g. { "register": "Register" }). Required without "resources".',
			}),
		),
		resources: Type.Optional(
			Type.Record(Type.String({ pattern: NAME }), Resource, {
				description:
					'Repository -> { "path": "/posts" }: create, get, list, update and delete over it with their routes, and the use cases of the formulas of its entity. Experimental.',
			}),
		),
		transaction: Type.Optional(
			Type.Boolean({
				default: false,
				description:
					"Runs every call in a transaction of the provider of the repositories (checked when the code runs: the provider must support it). Set it on a command whose use cases read and then write on what they read: in memory and synchronous SQLite run the calls one at a time; Postgres and MySQL use their default isolation (hold a limit there with a lock or a unique key); DynamoDB refuses it.",
			}),
		),
		environments: Type.Optional(
			StringList(
				"Environments it depends on: command.env, the event handlers and the use cases that declare them get their variables.",
			),
		),
		events: Type.Optional(
			Type.Union(
				[
					Type.Literal("after-commit"),
					Type.Literal("manual"),
					EventPolicy,
					ImportRef,
				],
				{
					default: "after-commit",
					description:
						'"after-commit" (default), "manual", a policy of the catalog ({ "policy": "publishEvents", "options": { "publisher": "realtime", "topic": "posts/{id}" } }) or { "import": "./events.ts#dispatch" } (a handler written by hand).',
				},
			),
		),
		onEventError: Type.Optional(ImportRef),
	},
	{ additionalProperties: false },
);

const StageOptions = Type.Record(Type.String(), Type.Unknown(), {
	description: "JSON options of the stage factory.",
});

/** The options of the `messages` sink; `validateSpec` checks what they mean. */
const MessagesOptions = Type.Object(
	{
		queue: Type.String({ description: "A queue with a backend, and no jobs." }),
		operation: Type.String({
			description: 'What each message runs: "Orders.receive".',
		}),
		input: Type.Optional(
			Type.Union([ImportRef, Type.Record(Type.String(), Type.Unknown())], {
				description:
					'Input keys: "$message.order.id" or a constant; or the function that makes the input. Without it, the message is the input.',
			}),
		),
		context: Type.Optional(
			Type.Record(Type.String(), Type.Unknown(), {
				description: "Context keys, as in input.",
			}),
		),
		principal: Type.Optional(
			Type.Record(Type.String(), Type.Unknown(), {
				description:
					'Who the messages run as, required by an access: { "subject", "scopes"? }.',
			}),
		),
	},
	{ additionalProperties: false },
);

const SiteOptions = {
	origin: Type.String({ description: '"https://site.example".' }),
	maxAge: Type.Optional(Type.Integer({ minimum: 0, maximum: 3600 })),
};
const SiteInput = Type.Optional(Type.Record(Type.String(), Type.Unknown()));

/** The options of the `sitemap` sink; `validateSpec` checks what they mean. */
const SitemapOptions = Type.Object(
	{
		...SiteOptions,
		path: Type.Optional(Type.String()),
		entries: Type.Array(
			Type.Object(
				{
					from: Type.String({ description: 'A public listing: "Site.pages".' }),
					page: Type.String({ description: '"/posts/{slug}", of a row.' }),
					lastmod: Type.Optional(Type.String()),
					input: SiteInput,
					languages: Type.Optional(Type.Array(Type.String(), { minItems: 1 })),
				},
				{ additionalProperties: false },
			),
		),
		static: Type.Optional(Type.Array(Type.String())),
	},
	{ additionalProperties: false },
);

const Key = Type.String();

/** The options of the `feed` sink; `validateSpec` checks what they mean. */
const FeedOptions = Type.Object(
	{
		...SiteOptions,
		path: Type.String(),
		format: Type.Union([Type.Literal("atom"), Type.Literal("json")]),
		from: Type.String({ description: 'A public listing: "Site.posts".' }),
		title: Type.String(),
		id: Type.Optional(Key),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		input: SiteInput,
		map: Type.Object(
			{
				title: Key,
				link: Key,
				updated: Key,
				id: Type.Optional(Key),
				summary: Type.Optional(Key),
				content: Type.Optional(Key),
				published: Type.Optional(Key),
				author: Type.Optional(Key),
			},
			{ additionalProperties: false, description: "Keys of the row." },
		),
	},
	{ additionalProperties: false },
);

const PipeEntry = Type.Union(
	[
		Type.Object(
			{
				sink: Type.Literal("messages", {
					description: "Runs the messages another system puts in a queue.",
				}),
				options: MessagesOptions,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				sink: Type.Literal("sitemap"),
				options: SitemapOptions,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				sink: Type.Literal("feed"),
				options: FeedOptions,
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				transform: Type.String({
					description:
						"A transform of the stage catalog (afora_catalog stages).",
				}),
				options: Type.Optional(StageOptions),
			},
			{ additionalProperties: false },
		),
		Type.Object(
			{
				sink: Type.String({
					description: "A sink of the stage catalog; only the last stage.",
				}),
				options: Type.Optional(StageOptions),
			},
			{ additionalProperties: false },
		),
		ImportRef,
	],
	{
		description:
			'{ "transform": name, "options"? }, { "sink": name, "options"? } or { "import": "./stages.ts#auth" } (a stage written by hand).',
	},
);

const OutputDeclaration = Type.Object(
	{
		commands: Type.Optional(
			Type.Array(Type.String({ pattern: NAME }), {
				minItems: 1,
				uniqueItems: true,
				description:
					"Names of declared commands. Omitted: one derived per entity, over the use cases in no command.",
			}),
		),
		statuses: Type.Optional(
			Type.Record(Type.String(), Type.Integer({ minimum: 400, maximum: 599 }), {
				description:
					"HTTP-style status by exception name (declared or exported by @afora/core).",
			}),
		),
		access: Type.Optional(
			Type.Object(
				{
					required: Type.Optional(
						Type.Boolean({
							description:
								'With true, an operation whose use case declares no access is refused (access_required); { "public": true } says anyone may call it.',
						}),
					),
				},
				{ additionalProperties: false },
			),
		),
		pipe: Type.Array(PipeEntry, {
			description: "Transforms, then at most one sink as the last stage.",
		}),
	},
	{ additionalProperties: false },
);

/** The JSON Schema of `afora.json`, version 1. */
const closed = { additionalProperties: false } as const;
const text = () => Type.String();
const optionalText = () => Type.Optional(Type.String());
const Variable = Type.Object({ env: Type.String() }, closed);

const Notifications = Type.Record(
	Type.String({ pattern: "^[a-z][A-Za-z0-9]*$" }),
	Type.Object(
		{
			blueprint: Type.String({ pattern: NAME }),
			channels: Type.Object(
				{
					mail: Type.Optional(
						Type.Object(
							{ subject: text(), text: text(), html: optionalText() },
							closed,
						),
					),
					inApp: Type.Optional(
						Type.Object(
							{ title: text(), text: text(), link: optionalText() },
							closed,
						),
					),
					push: Type.Optional(
						Type.Object(
							{ title: text(), body: text(), link: optionalText() },
							closed,
						),
					),
					sms: Type.Optional(Type.Object({ text: text() }, closed)),
				},
				closed,
			),
			mutable: Type.Optional(Type.Boolean()),
			defaults: Type.Optional(Type.Record(Type.String(), Type.Boolean())),
			preferences: optionalText(),
			inbox: Type.Optional(
				Type.Object(
					{ repository: text(), operation: text() },
					{ ...closed, description: 'operation: "Command.op" of Box<Name>.' },
				),
			),
			tenant: optionalText(),
		},
		closed,
	),
	{
		description:
			"Notices by name, strings with {{key}}; Notify<Name> is a dependency. Experimental.",
	},
);

const NotificationChannels = Type.Object(
	{
		mail: Type.Optional(
			Type.Object({ service: text(), from: optionalText() }, closed),
		),
		push: Type.Optional(
			Type.Object(
				{
					vapid: Type.Object(
						{ publicKey: Variable, privateKey: Variable, subject: text() },
						closed,
					),
					subscriptions: text(),
					hosts: Type.Optional(Type.Array(Type.String())),
				},
				closed,
			),
		),
		sms: Type.Optional(Type.Object({ service: text() }, closed)),
	},
	{ ...closed, description: "What delivers each channel; keys only by env." },
);

export const specSchema = Type.Object(
	{
		$schema: Type.Optional(Type.String()),
		version: Type.Literal(1),
		languages: Type.Optional(
			Type.Unsafe<object>({ description: '{ "default", "others": [] }' }),
		),
		name: Type.Optional(
			Type.String({ description: "The name of the generated application." }),
		),
		extends: Type.Optional(
			Type.Array(Type.String(), {
				description:
					"Other specs whose declarations this one uses: relative paths to their afora.json, or package names.",
			}),
		),
		experimental: Type.Optional(
			Type.Array(Type.String(), {
				uniqueItems: true,
				description:
					"Part or package ids check stays silent on; enables nothing.",
			}),
		),
		output: Type.Optional(
			Type.Object(
				{
					dir: Type.String({
						description:
							"Where the code is generated, relative to the project. src/domain by default.",
					}),
				},
				{ additionalProperties: false },
			),
		),
		provider: Type.Optional(ProviderOrKey),
		providers: Type.Optional(Providers),
		log: Type.Optional(Log),
		trace: Type.Optional(
			Type.Object(
				{ import: ImportRef.properties.import },
				{
					additionalProperties: false,
					description:
						'What traces the application (applicationOf({ trace })): a tracer written by hand, { "import": "./trace.ts#tracer" }, e.g. otelTracer() of @afora/otel.',
				},
			),
		),
		publishers: Type.Optional(Publishers),
		delivery: Type.Optional(Delivery),
		idempotency: Type.Optional(Idempotency),
		audit: Type.Optional(Audit),
		queues: Type.Optional(Queues),
		jobs: Type.Optional(Jobs),
		schedules: Type.Optional(Schedules),
		flags: Type.Optional(
			Type.Record(
				Type.String({ pattern: KEY }),
				Type.Object(
					{
						field: FieldRef,
						default: Type.Optional(Type.Unknown()),
						visible: Type.Optional(Type.Boolean({ default: false })),
					},
					{ additionalProperties: false },
				),
				{
					description:
						'Flags by name: { "newCheckout": { "field": "boolean", "default": false, "visible": true } }. A visible flag is told to clients. Experimental.',
				},
			),
		),
		notifications: Type.Optional(Notifications),
		notificationChannels: Type.Optional(NotificationChannels),
		recipients: Type.Optional(ImportRef),
		teams: Type.Optional(Teams),
		subscriptions: Type.Optional(Subscriptions),
		services: Type.Optional(Services),
		remotes: Type.Optional(Remotes),
		properties: Type.Optional(
			Names(Property, "Custom properties, by PascalCase name."),
		),
		blueprints: Type.Optional(
			Names(BlueprintDeclaration, "Object shapes without identity, by name."),
		),
		records: Type.Optional(
			Names(RecordDeclaration, "Value objects (records), by name."),
		),
		entities: Type.Optional(
			Names(
				RecordDeclaration,
				"Entities (a record plus id, createdAt, updatedAt, deletedAt), by name.",
			),
		),
		views: Type.Optional(
			Names(
				View,
				'What a response shows of an entity, a record or a blueprint, by name. A view is a blueprint too: name it as a response or a field, and make it with { "return": { "view": "PostView", "of": "$posts" } }.',
			),
		),
		environments: Type.Optional(
			Names(
				Type.Object({ fields: Fields }, { additionalProperties: false }),
				"Environment variables, read from process.env, by name.",
			),
		),
		repositories: Type.Optional(
			Names(RepositoryDeclaration, "Repositories of entities, by name."),
		),
		exceptions: Type.Optional(
			Names(Exception, "Exceptions (exceptionOf), by name."),
		),
		useCases: Type.Optional(Names(UseCaseDeclaration, "Use cases, by name.")),
		commands: Type.Optional(
			Names(CommandDeclaration, "Commands (commandOf), by name."),
		),
		outputs: Type.Optional(
			Names(OutputDeclaration, "Outputs (outputOf), by name."),
		),
	},
	{
		additionalProperties: false,
		title: "afora.json",
		$defs: {
			Field: fieldDefinition,
			EntityEvent,
			Step: stepDefinition,
			StepExpression: stepExpressionDefinition,
			StepCatch: stepCatchDefinition,
			StepRetry: stepRetryDefinition,
			Presentation: presentationDefinition,
		},
	},
);

/** The schema of one declaration, by kind (as `afora_spec_upsert` takes it). */
export const declarationSchemas = {
	property: Property,
	blueprint: BlueprintDeclaration,
	record: RecordDeclaration,
	entity: RecordDeclaration,
	view: View,
	environment: Type.Object({ fields: Fields }, { additionalProperties: false }),
	repository: RepositoryDeclaration,
	exception: Exception,
	useCase: UseCaseDeclaration,
	command: CommandDeclaration,
	output: OutputDeclaration,
} as const;
