import {
	type AnyApplication,
	EntityIdStrategy,
	Key,
	Serial,
	Std,
	Uuid,
} from "@afora/core";
import type {
	ApplicationDescription,
	FieldDescription,
	PropertyDescription,
	PropertyReference,
	ProviderDescription,
	ProviderReference,
	ViewDescription,
} from "@afora/core/adapters";
import type { FormulaCatalogEntry } from "@afora/core/experimental";
import { auditSpecOf, ownAuditOf } from "./audit";
import { genericUseCase, stdProperty } from "./catalog";
import { chainedWith } from "./chained-with";
import { isEmailLink } from "./email-link";
import { describedEncryption } from "./encrypted";
import { describedPayload } from "./event-payload";
import { codeAroundOf } from "./formula-around";
import { installFormulas } from "./formula-packages";
import {
	accessInSpec,
	describedFormulas,
	ownFormulaOf,
	secretOptionOf,
} from "./formulas";
import { idempotencySpecOf, ownIdempotencyOf } from "./idempotency";
import { describedJobs, jobDependencyOf } from "./jobs";
import type { Field, VariantTarget } from "./model";
import { withLists } from "./nested-steps";
import { canonicalField, compactSpec } from "./normalize";
import { describedNotifications } from "./notifications";
import { isOAuth } from "./oauth";
import { isPasswordReset } from "./password-reset";
import { canonicalPresentation } from "./presentation";
import { canonicalProbe } from "./probes";
import { withQueueBackends } from "./queue-backend";
import { describedDerive } from "./record-derive";
import { describedSchedules } from "./schedules";
import {
	DEFAULT_OUTPUT_DIR,
	type DeliverySpec,
	type ServiceCatalogEntry,
	type Spec,
} from "./spec/types";
import { describedTeams } from "./team";
import { isEmailVerify } from "./verify-email";

/** What `extractSpec` cannot know from an application. */
export interface ExtractOptions {
	/** The reference (relative path or package) of each extended application, by application name. The name itself by default. */
	readonly extends?: Readonly<Record<string, string>>;
	/** `output.dir` of the spec. `src/domain` by default. */
	readonly outputDir?: string;
	/**
	 * Where a property that cannot be recreated is imported from, by its name
	 * (`./opaque` by default). A provider created without `providerOf` cannot be
	 * described: it needs an entry `"./db.ts#provider"` under the key `provider`
	 * (the application's), `repositories.<Name>.provider` or `providers.<key>`
	 * (one of `providersOf`, e.g. made by `providerFrom`). A use case with a
	 * hand-written `execute` needs `useCases.<Name>`, a `run` function of a
	 * steps use case `useCases.<Name>.run.<name>`, one of a view
	 * `views.<Name>.run.<name>`, the `before` and `after` of
	 * a standard use case `useCases.<Name>.before` and `.after`, a command with a handler
	 * `commands.<Name>.events` and `commands.<Name>.onEventError`, an entity
	 * whose class declares methods of its own `entities.<Name>` (the class that
	 * extends the generated `<Name>Base`; a record of the kind may have
	 * `records.<Name>`, and is extracted without its class when it has none), the handler of
	 * an entity event `entities.<Name>.events.<event>`, a publisher
	 * `publishers.<key>`, the factory of a service `services.<name>`,
	 * the backend of a queue `queues.<name>.backend`, a tracer
	 * `trace`, and a stage
	 * written by hand `outputs.<Name>.pipe.<index>`, all `"./file.ts#export"`.
	 */
	readonly imports?: Readonly<Record<string, string>>;
	/**
	 * The service catalog the spec is validated with (`--services`). With it,
	 * a service described by a `use` the catalog does not list throws an
	 * `ExtractionError` instead of giving a spec that would not validate.
	 */
	readonly services?: readonly ServiceCatalogEntry[];
	/** The formulas of packages a spec may list (`--formulas`): an entity with any other throws an `ExtractionError`. @experimental */
	readonly formulas?: readonly FormulaCatalogEntry[];
}

/** Thrown by `extractSpec` when the application holds something the spec cannot express without help. */
export class ExtractionError extends Error {
	override readonly name = "ExtractionError";
}

type Json = Record<string, unknown>;

const pascalOf = (text: string): string =>
	text
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join("") || "Property";

/**
 * A provider as the spec says it. A named one (`providerOf`) is its name and
 * the JSON options it was given; an import reference that produced an option
 * cannot be recovered, so the options are those values.
 */
function providerSpec(
	description: ProviderDescription | ProviderReference,
	key: string,
	imports: Readonly<Record<string, string>> | undefined,
): unknown {
	// A provider of `providersOf`: its key.
	if (description.kind === "ref") return description.key;
	if (description.kind === "provider") {
		return description.name === "inMemory" &&
			Object.keys(description.options).length === 0
			? "inMemory"
			: {
					use: description.name,
					...(Object.keys(description.options).length > 0
						? { options: description.options }
						: {}),
				};
	}
	const reference = imports?.[key];
	if (reference === undefined) {
		throw new ExtractionError(
			`The provider of ${key === "provider" ? "the application" : key.startsWith("providers.") ? `the key "${key.slice("providers.".length)}" of providers` : `"${key.slice("repositories.".length, -".provider".length)}"`} was not created with providerOf, so it cannot be described. Create it with providerOf({ name, options, create }), or pass imports: { "${key}": "./path/to/file.ts#exportName" } to import it as it is.`,
		);
	}
	return { import: reference };
}

/**
 * The providers of `providersOf` the application registers itself (not
 * inherited ones), by key; one made by `providerFrom` needs an import in
 * `imports` (`"providers.<key>"`).
 */
function providersSpec(
	description: ApplicationDescription,
	imports: Readonly<Record<string, string>> | undefined,
): { providers?: Record<string, unknown> } {
	const own = Object.entries(description.providers ?? {}).filter(
		([, value]) => value.from === description.name,
	);
	if (own.length === 0) return {};
	return {
		providers: Object.fromEntries(
			own.map(([key, { from: _, ...value }]) => [
				key,
				providerSpec(value, `providers.${key}`, imports),
			]),
		),
	};
}

/** The `delivery` as the spec says it: its repository is the one `delivery` generates. */
function deliverySpec(
	description: ApplicationDescription,
	{
		repository,
		retention,
		queues,
	}: NonNullable<ApplicationDescription["delivery"]>,
): DeliverySpec {
	const provider = description.repositories[repository]?.provider;
	if (provider !== undefined && provider.kind !== "ref") {
		throw new ExtractionError(
			`The repository "${repository}" of delivery declares a provider of its own, which "delivery" cannot name. Declare it in providersOf, or leave it out to use the provider of the application.`,
		);
	}
	return {
		...(provider === undefined
			? {}
			: { provider: (provider as ProviderReference).key }),
		...(retention === undefined ? {} : { retention: { ...retention } }),
		...(queues === undefined ? {} : { queues: { ...queues } }),
	};
}

/**
 * The `log` as the spec says it: the built-in console and json providers by
 * name; any other provider, or a `log` of `logFrom`, needs an import in
 * `imports` (`"log"`, or `"log.providers.<index>"`).
 */
function logSpec(
	description: NonNullable<ApplicationDescription["log"]>,
	imports: Readonly<Record<string, string>> | undefined,
): unknown {
	if (!("level" in description)) {
		const reference = imports?.log;
		if (reference === undefined) {
			throw new ExtractionError(
				'The log of the application is made on start (logFrom), so it cannot be described. Pass imports: { "log": "./path/to/file.ts#exportName" } to import it as it is.',
			);
		}
		return { import: reference };
	}
	return {
		...(description.level === "info" ? {} : { level: description.level }),
		providers: description.providers.map((provider, index) => {
			if (
				provider.kind === "log-provider" &&
				(provider.name === "console" || provider.name === "json")
			) {
				return provider.name;
			}
			const key = `log.providers.${index}`;
			const reference = imports?.[key];
			if (reference === undefined) {
				throw new ExtractionError(
					`Log provider ${index} of the application is not "console" or "json", so the spec cannot name it. Pass imports: { "${key}": "./path/to/file.ts#exportName" } to import it as it is.`,
				);
			}
			return { import: reference };
		}),
	};
}

type LocalizedDescription = NonNullable<
	Extract<FieldDescription, { readonly fields: unknown }>["localized"]
>;

class Extraction {
	readonly opaque = new Map<string, string>();
	readonly declared: Set<string>;
	readonly generated: Record<string, Json> = {};
	/** The languages of the localized fields met: the top-level `languages`. */
	languages: Json | undefined;

	constructor(
		readonly description: ApplicationDescription,
		readonly options: ExtractOptions,
	) {
		this.declared = new Set([
			...Object.keys(description.properties),
			...Object.keys(description.blueprints),
			...Object.keys(description.records),
			...Object.keys(description.entities),
			...Object.keys(description.environments),
			...Object.keys(description.repositories),
			...Object.keys(description.exceptions),
			...Object.keys(description.useCases),
			...Object.keys(description.commands),
			...Object.keys(description.outputs),
		]);
	}

	/** A property that is registered nowhere and is not a Std one: declared as an opaque import. */
	opaqueFor(property: PropertyDescription): Field {
		const key = `${property.name}`;
		let name = this.opaque.get(key);
		if (!name) {
			name = pascalOf(property.name);
			while (this.declared.has(name)) name = `${name}Property`;
			this.declared.add(name);
			this.opaque.set(key, name);
			this.generated[name] = {
				opaque: true,
				ref: name,
				import: this.options.imports?.[property.name] ?? "./opaque",
			};
		}
		return { kind: "type", type: name, optional: false };
	}

	property(property: PropertyReference): Field {
		if (!("name" in property)) {
			return { kind: "type", type: property.ref, optional: false };
		}
		const { lineage } = property;
		if (!lineage) {
			return Object.hasOwn(Std.properties, property.name) &&
				stdProperty(property.name)?.usable
				? { kind: "type", type: property.name, optional: false }
				: this.opaqueFor(property);
		}
		switch (lineage.kind) {
			case "refined": {
				const inner = this.property(lineage.base);
				// fill and renamedFrom are keys of the field, not options of `with`.
				const { fill, renamedFrom, ...options } = lineage.options as Record<
					string,
					unknown
				>;
				const evolution = {
					...(fill === undefined ? {} : { fill }),
					...(typeof renamedFrom === "string" ? { renamedFrom } : {}),
				};
				if (inner.kind === "enum" && Object.keys(options).length === 0) {
					return { ...inner, ...evolution };
				}
				if (inner.kind !== "type") return this.opaqueFor(property);
				const merged = chainedWith(inner.type, inner.with, options);
				const { with: _with, ...rest } = inner;
				return {
					...rest,
					...(Object.keys(merged).length > 0 ? { with: merged } : {}),
					...evolution,
				};
			}
			case "optional":
				return { ...this.property(lineage.base), optional: true };
			case "factory": {
				if (lineage.factory === "fileOf") {
					const { types, maxBytes, name, optional } = lineage.args as {
						types?: readonly string[];
						maxBytes?: number;
						name?: string;
						optional?: boolean;
					};
					return {
						kind: "file",
						optional: optional === true,
						...(types === undefined ? {} : { types: [...types] }),
						...(maxBytes === undefined ? {} : { maxBytes }),
						...(name === undefined ? {} : { name }),
					};
				}
				if (lineage.factory === "moneyOf") {
					const { currency, min, max, nonNegative, name } = lineage.args as {
						currency?: string | readonly string[];
						min?: number;
						max?: number;
						nonNegative?: boolean;
						name?: string;
					};
					return {
						kind: "money",
						optional: false,
						...(currency === undefined
							? {}
							: {
									currency:
										typeof currency === "string" ? currency : [...currency],
								}),
						...(min === undefined ? {} : { min }),
						...(max === undefined ? {} : { max }),
						...(nonNegative === true ? { nonNegative: true } : {}),
						...(name === undefined ? {} : { name }),
					};
				}
				if (lineage.factory === "sequenceOf") {
					const { per } = lineage.args as { per?: string };
					return {
						kind: "sequence",
						optional: false,
						...(per === undefined ? {} : { per }),
					};
				}
				if (lineage.factory !== "enumOf") return this.opaqueFor(property);
				const {
					values,
					name,
					optional,
					default: fallback,
				} = lineage.args as {
					values: (string | number)[];
					name?: string;
					optional?: boolean;
					default?: string | number;
				};
				return {
					kind: "enum",
					values,
					optional: optional === true,
					...(name === undefined ? {} : { name }),
					...(fallback === undefined ? {} : { default: fallback }),
				};
			}
		}
	}

	/** A localized field, whose languages are those of the whole spec. */
	private localized(
		info: LocalizedDescription,
		fields: Readonly<Record<string, FieldDescription>>,
		optional: boolean,
	): Field {
		const languages: Json = {
			default: info.default,
			others: [...info.others],
			...(Object.keys(info.fallback).length > 0
				? { fallback: structuredClone(info.fallback) as Json }
				: {}),
		};
		if (
			this.languages !== undefined &&
			JSON.stringify(this.languages) !== JSON.stringify(languages)
		) {
			throw new ExtractionError(
				'The localized fields have two sets of languages, and a spec has one "languages".',
			);
		}
		this.languages = languages;
		const of = this.field(fields[info.default] as FieldDescription);
		return { kind: "localized", optional, of };
	}

	field(field: FieldDescription): Field {
		if (field.clearable) {
			const { clearable, ...cleared } = field;
			return {
				...this.field(cleared as FieldDescription),
				optional: true,
				clearable,
			};
		}
		switch (field.kind) {
			case "property": {
				if ("ref" in field) {
					const declared = this.description.properties[field.ref];
					const optional = !!(field.optional && declared?.optional !== true);
					return { kind: "type", type: field.ref, optional };
				}
				return this.property(field);
			}
			case "list": {
				const item = this.field(field.item);
				return {
					...item,
					optional: field.optional,
					list: {
						...(field.minItems === undefined
							? {}
							: { minItems: field.minItems }),
						...(field.maxItems === undefined
							? {}
							: { maxItems: field.maxItems }),
					},
				};
			}
			case "blueprint":
				if ("fields" in field && field.localized !== undefined) {
					return this.localized(field.localized, field.fields, field.optional);
				}
				return "ref" in field
					? { kind: "type", type: field.ref, optional: field.optional }
					: {
							kind: "inline",
							optional: field.optional,
							fields: this.fields(field.fields),
						};
			case "variant":
				return {
					kind: "variant",
					key: field.key,
					optional: field.optional,
					variants: Object.fromEntries(
						Object.entries(field.variants).map(([tag, variant]) => [
							tag,
							this.variant(field.key, tag, variant),
						]),
					),
				};
			default:
				return { kind: "type", type: field.ref, optional: field.optional };
		}
	}

	/** A variant of a variant field: a blueprint, record or entity by name, or a blueprint in place. */
	variant(key: string, tag: string, variant: FieldDescription): VariantTarget {
		if (variant.kind === "blueprint") {
			return "ref" in variant
				? { type: variant.ref }
				: { fields: this.fields(variant.fields) };
		}
		if (variant.kind === "record" || variant.kind === "entity") {
			return { type: variant.ref };
		}
		throw new ExtractionError(
			`The variant "${tag}" of a field made with variantOf (key "${key}") is not a blueprint, a record or an entity, so this application cannot be described.`,
		);
	}

	fields(
		fields: Readonly<Record<string, FieldDescription>>,
	): Record<string, Field> {
		return Object.fromEntries(
			Object.entries(fields).map(([key, field]) => [key, this.field(field)]),
		);
	}

	json(fields: Readonly<Record<string, FieldDescription>>): Json {
		return Object.fromEntries(
			Object.entries(this.fields(fields)).map(([key, field]) => [
				key,
				canonicalField(field),
			]),
		);
	}

	propertyDeclaration(name: string, property: PropertyDescription): Json {
		if (!property.lineage) {
			if (Object.hasOwn(Std.properties, property.name)) {
				return { base: property.name };
			}
			return {
				opaque: true,
				ref: name,
				import: this.options.imports?.[name] ?? "./opaque",
			};
		}
		const field = this.property(property);
		if (field.kind === "type") {
			return {
				base: field.type,
				...(field.with && Object.keys(field.with).length > 0
					? { with: field.with }
					: {}),
				...(field.optional ? { optional: true } : {}),
			};
		}
		if (field.kind === "enum") {
			return {
				enum: [...field.values],
				...(field.name === undefined ? {} : { name: field.name }),
				...(field.default === undefined ? {} : { default: field.default }),
				...(field.optional ? { optional: true } : {}),
			};
		}
		if (field.kind === "file") {
			return {
				file: {
					...(field.types === undefined ? {} : { types: [...field.types] }),
					...(field.maxBytes === undefined ? {} : { maxBytes: field.maxBytes }),
					...(field.name === undefined ? {} : { name: field.name }),
				},
				...(field.optional ? { optional: true } : {}),
			};
		}
		if (field.kind === "localized") {
			const { optional: _, list: __, ...of } = canonicalField(field.of);
			return {
				localized:
					typeof of.type === "string" && Object.keys(of).length === 1
						? of.type
						: of,
				...(field.optional ? { optional: true } : {}),
			};
		}
		if (field.kind === "money") {
			const { money } = canonicalField({ ...field, optional: false }) as {
				money: Json;
			};
			return { money, ...(field.optional ? { optional: true } : {}) };
		}
		return {
			opaque: true,
			ref: name,
			import: this.options.imports?.[name] ?? "./opaque",
		};
	}
}

/**
 * The `id` of the spec of the entity `name`, from the strategy its class
 * holds: `uuid`, `key` or `serial` for the strategies `Uuid`, `Key` and
 * `Serial` themselves; any other `idOf` cannot be named in a spec.
 */
function idSpecOf(
	entity: unknown,
	name: string,
): { readonly id?: "uuid" | "key" | "serial" } {
	const strategy =
		typeof entity === "function"
			? (entity as { readonly [EntityIdStrategy]?: unknown })[EntityIdStrategy]
			: undefined;
	if (strategy === undefined) return {};
	if (strategy === Uuid) return { id: "uuid" };
	if (strategy === Key) return { id: "key" };
	if (strategy === Serial) return { id: "serial" };
	throw new ExtractionError(
		`The id of the entity "${name}" is made by a custom idOf, which a spec cannot name: use Uuid, Key or Serial, or leave the entity out of the spec.`,
	);
}

function importFor(
	imports: Readonly<Record<string, string>> | undefined,
	key: string,
	what: string,
): string {
	const reference = imports?.[key];
	if (reference === undefined) {
		throw new ExtractionError(
			`${what} cannot be described. Pass imports: { "${key}": "./path/to/file.ts#exportName" } to import it as it is.`,
		);
	}
	return reference;
}

/**
 * A service made by `serviceFactoryOf`, as the spec names it: its builder
 * of the catalog and its options. With the catalog given, a `use` it does
 * not list is an `ExtractionError`: the spec would not validate.
 */
/** `description` without `jobs`, which something else writes. */
const withoutJobs = (
	description: ApplicationDescription,
	jobs: ReadonlySet<string>,
): ApplicationDescription =>
	description.jobs === undefined
		? description
		: {
				...description,
				jobs: Object.fromEntries(
					Object.entries(description.jobs).filter(([name]) => !jobs.has(name)),
				),
			};

/**
 * `notificationChannels`, as the options its factory was made with give it,
 * and `recipients`, imported.
 */
function notificationServicesOf(
	description: ApplicationDescription,
	options: ExtractOptions,
): Json {
	const channels = description.services?.notificationChannels;
	const recipients = description.services?.recipients;
	if (channels !== undefined && channels.kind !== "catalog") {
		throw new ExtractionError(
			'The service "notificationChannels" was written by hand, so it cannot be described: make it by serviceFactoryOf, or write the notifications in TypeScript.',
		);
	}
	return {
		...(channels === undefined || Object.keys(channels.options).length === 0
			? {}
			: {
					notificationChannels: JSON.parse(JSON.stringify(channels.options)),
				}),
		...(recipients === undefined
			? {}
			: {
					recipients: {
						import: importFor(
							options.imports,
							"services.recipients",
							'The service "recipients" was written by hand, so it',
						),
					},
				}),
	};
}

function catalogServiceSpec(
	key: string,
	service: { readonly use: string; readonly options: object },
	catalog: readonly ServiceCatalogEntry[] | undefined,
): Json {
	if (
		catalog !== undefined &&
		!catalog.some((entry) => entry.name === service.use)
	) {
		throw new ExtractionError(
			`The service "${key}" is described as "${service.use}", which the service catalog does not list (${catalog.map((entry) => `"${entry.name}"`).join(", ") || "it is empty"}). Give serviceFactoryOf the name of its catalog entry.`,
		);
	}
	return {
		use: service.use,
		...(Object.keys(service.options).length > 0
			? { options: JSON.parse(JSON.stringify(service.options)) }
			: {}),
	};
}

/** The events an entity declares itself, by cycle: those of its formulas are of the formulas. */
const ownEventsOf = (
	events: ApplicationDescription["entities"][string]["events"],
) =>
	Object.fromEntries(
		Object.entries(events ?? {}).flatMap(([cycle, list]) => {
			const own = (list ?? []).filter(({ origin }) => origin === undefined);
			return own.length === 0 ? [] : [[cycle, own]];
		}),
	);

/** The use cases the resources of the commands give, over entities with formulas. */
function resourceUseCasesOf(
	description: ApplicationDescription,
): ReadonlySet<unknown> {
	return new Set(
		Object.values(description.commands).flatMap((command) =>
			resourceOperationsOf(command, description).map(
				(operation) =>
					description.useCases[command.operations[operation]?.ref as string],
			),
		),
	);
}

/** The operations of a command that its resources give. */
function resourceOperationsOf(
	{ operations, resources = {} }: ApplicationDescription["commands"][string],
	{ useCases }: ApplicationDescription,
): string[] {
	const actions = Object.values(resources).flatMap(({ actions, names }) =>
		actions.map((action) => names?.[action] ?? action),
	);
	return Object.entries(operations).flatMap(([operation, { ref }]) =>
		actions.includes(operation) || useCases[ref]?.origin !== undefined
			? [operation]
			: [],
	);
}

/** The `resources` and the `useCases` of a command. */
function describedOperations(
	command: ApplicationDescription["commands"][string],
	description: ApplicationDescription,
	repositories: Readonly<Record<string, { readonly entity: unknown }>>,
): Json {
	const given = resourceOperationsOf(command, description);
	const resources = Object.fromEntries(
		Object.entries(command.resources ?? {}).map(([repository, resource]) => {
			const { access, replaces: _, ...rest } = resource;
			const own = accessInSpec(
				repositories[repository as keyof typeof repositories]?.entity,
				access,
			);
			return [
				repository,
				structuredClone(own === undefined ? rest : { ...rest, access: own }),
			];
		}),
	);
	const useCases = Object.entries(command.operations)
		.filter(([operation]) => !given.includes(operation))
		.map(([operation, { ref }]) => [operation, ref]);
	return {
		...(command.resources === undefined ? {} : { resources }),
		...(useCases.length === 0 && command.resources !== undefined
			? {}
			: { useCases: Object.fromEntries(useCases) }),
	};
}

/** The flags the application declares itself, as the spec writes them. */
function describedFlags(extraction: Extraction): { flags?: Json } {
	const { description } = extraction;
	const own = Object.entries(description.flags ?? {}).filter(
		([, flag]) => flag.from === description.name,
	);
	if (own.length === 0) return {};
	return {
		flags: Object.fromEntries(
			own.map(([name, flag]) => [
				name,
				{
					field: canonicalField(extraction.field(flag.field)),
					...(flag.default === undefined
						? {}
						: { default: structuredClone(flag.default) }),
					...(flag.visible ? { visible: true } : {}),
				},
			]),
		),
	};
}

/**
 * The `afora.json` of an application: the inverse of `generate`. Only the
 * declarations the application registered itself are included; those it
 * inherits come back as `extends`. A property that cannot be recreated (a
 * custom `propertyOf`) becomes an opaque import. The fields are in
 * shorthand where it says the same.
 */
export function extractSpec(
	app: AnyApplication,
	options: ExtractOptions = {},
): Spec {
	installFormulas(undefined, options.formulas ?? []);
	const description = app.describe();
	const extraction = new Extraction(description, options);
	// What `delivery`, `idempotency` and `audit` generate is written as them, not as declarations.
	const delivery =
		description.delivery?.from === description.name
			? description.delivery
			: undefined;
	const idempotency = ownIdempotencyOf(description);
	const audit = ownAuditOf(description);
	const generated = new Set<unknown>(
		[delivery, idempotency, audit].flatMap((setting) =>
			setting === undefined
				? []
				: [
						description.repositories[setting.repository],
						description.entities[
							description.repositories[setting.repository]?.entity as string
						],
					],
		),
	);
	const keys = idempotency && idempotencySpecOf(description, idempotency);
	if (typeof keys === "string") throw new ExtractionError(keys);
	const log = audit && auditSpecOf(description, audit);
	if (typeof log === "string") throw new ExtractionError(log);
	const noticed = describedNotifications(description);
	// What a formula or its resource gives is written as them.
	const given = resourceUseCasesOf(description);
	const own = <Value extends { readonly from: string }>(
		collection: Readonly<Record<string, Value>>,
	): [string, Value][] =>
		Object.entries(collection).filter(
			([, value]) =>
				value.from === description.name &&
				!generated.has(value) &&
				!given.has(value) &&
				(value as { readonly origin?: unknown }).origin === undefined,
		);

	const subscriptions = own(description.subscriptions ?? {}).map(
		([name, { from: _from, ...subscription }]) =>
			[name, structuredClone(subscription)] as const,
	);
	const properties = Object.fromEntries(
		own(description.properties).map(([name, property]) => [
			name,
			extraction.propertyDeclaration(name, property),
		]),
	);
	const record = ([name, value]: [
		string,
		(typeof description.records)[string],
	]) =>
		[
			value,
			{
				fields: extraction.json(value.fields),
				...describedEncryption(value),
				...(value.options.unique.length > 0
					? { unique: [...value.options.unique] }
					: {}),
				...(value.options.change.length > 0
					? { change: [...value.options.change] }
					: {}),
				...describedDerive(
					value.derive,
					(key) =>
						new ExtractionError(
							`"${name}" derives "${key}" with a function, which a spec cannot hold, so it is not portable. Derive it from a key ("derive: { ${key}: "other" }"), or keep this ${Object.hasOwn(description.entities, name) ? "entity" : "record"} in TypeScript.`,
						),
				),
				...(value.plugins.some(({ origin }) => origin === undefined)
					? {
							plugins: value.plugins
								.filter(({ origin }) => origin === undefined)
								.map((plugin) => plugin.name),
						}
					: {}),
			},
		] as const;
	const entries = <Value extends { readonly from: string }>(
		collection: Readonly<Record<string, Value>>,
		map: (value: Value, name: string) => Json,
	): Json =>
		Object.fromEntries(
			own(collection).map(([name, value]) => [name, map(value, name)]),
		);

	const isView = ([, { view }]: (typeof registered)[number]) =>
		view !== undefined;
	const registered = Object.entries(description.blueprints);
	const blueprints = entries(
		Object.fromEntries(registered.filter((entry) => !isView(entry))),
		(value) => ({
			fields: extraction.json(value.fields),
			...canonicalPresentation(value),
		}),
	);
	const views = entries(
		Object.fromEntries(registered.filter(isView)),
		({ view }, name) => {
			const { of, include, fields } = view as ViewDescription;
			return {
				of,
				...(include === undefined ? {} : { include: { ...include } }),
				fields: Object.fromEntries(
					Object.entries(fields).map(([key, given]) => {
						if (typeof given === "string" || "view" in given) {
							return [key, given];
						}
						const { run, args, params, returns } = given;
						return [
							key,
							{
								run,
								fn: {
									import: importFor(
										options.imports,
										`views.${name}.run.${run}`,
										`The function "${run}" of the view "${name}"`,
									),
								},
								...(args === undefined ? {} : { args }),
								...(params === undefined
									? {}
									: { params: { fields: extraction.json(params) } }),
								returns: canonicalField(extraction.field(returns)),
							},
						];
					}),
				),
			};
		},
	);
	// A record with a class of its own keeps its import only when `imports`
	// maps it: without one it is extracted as before, without its methods.
	const records = entries(description.records, (value, name) => {
		const mapped = options.imports?.[`records.${name}`];
		return {
			...(record([name, value])[1] as Record<string, unknown>),
			...(value.implementation === "class" && mapped !== undefined
				? {
						implementation: {
							import: importFor(
								options.imports,
								`records.${name}`,
								`The record "${name}" has a class with methods of its own, so it`,
							),
						},
					}
				: {}),
		};
	});
	for (const [name] of own(description.entities)) {
		const other = ownFormulaOf(app.entities[name]);
		if (other === undefined) continue;
		throw new ExtractionError(
			`"${name}" has the formula "${other.name}", which is not ${other.namedAsStd ? "the one of that name in" : "one of"} @afora/core${other.namedAsStd ? "" : ", nor what a package of the project tells of the one it has of that name"}: a spec cannot name it, so it is not portable. Declare what it gives by hand, or keep this entity in TypeScript.`,
		);
	}
	for (const [name] of own(description.entities)) {
		const secret = secretOptionOf(app.entities[name]);
		if (secret === undefined) continue;
		throw new ExtractionError(
			`"${name}" gives "${secret.option}" of the formula "${secret.formula}" in code, and it is sensitive: a spec never holds its value. Give it as { env: "NAME" }, the variable of the environment that does.`,
		);
	}
	for (const [name] of own(description.entities)) {
		const code = codeAroundOf(app.entities[name]);
		if (code === undefined) continue;
		throw new ExtractionError(
			`"${name}" has code in "${code.key}" of "${code.part}" of the formula "${code.formula}", which a spec cannot say. Name it in the entity as a spec does, "./file.ts#exportName" from the output directory, and give it to resourceOf by that name in useCases; one with another route, input, response or context stays in TypeScript.`,
		);
	}
	const entities = entries(description.entities, (value, name) => ({
		...(record([name, value])[1] as Record<string, unknown>),
		...describedFormulas(value.formulas),
		...canonicalPresentation(value),
		...idSpecOf(app.entities[name], name),
		...(value.versioned === true ? { versioned: true } : {}),
		...(value.expires === undefined
			? {}
			: { expires: structuredClone(value.expires) as Json }),
		...(value.schemaVersion === undefined
			? {}
			: { schemaVersion: value.schemaVersion }),
		...(value.upgrade === undefined || value.upgrade.length === 0
			? {}
			: {
					upgrade: Object.fromEntries(
						value.upgrade.map((version) => [
							String(version),
							{
								import: importFor(
									options.imports,
									`entities.${name}.upgrade.${version}`,
									`The upgrade step ${version} of the entity "${name}"`,
								),
							},
						]),
					),
				}),
		...(value.previousNames === undefined || value.previousNames.length === 0
			? {}
			: { previousNames: [...value.previousNames].sort() }),
		...(value.implementation === "class"
			? {
					implementation: {
						import: importFor(
							options.imports,
							`entities.${name}`,
							`The entity "${name}" has a class with methods of its own, so it`,
						),
					},
				}
			: {}),
		...(Object.keys(ownEventsOf(value.events)).length === 0
			? {}
			: {
					events: Object.fromEntries(
						Object.entries(ownEventsOf(value.events)).map(([cycle, list]) => [
							cycle,
							list.map((event) =>
								event.handler || event.payload !== undefined
									? {
											name: event.name,
											...describedPayload(
												event.payload,
												(fields) => extraction.json(fields),
												() =>
													new ExtractionError(
														`The payload of the event "${event.name}" of the entity "${name}" is taken with a function, which a spec cannot hold, so it is not portable. Name the key of the entity each key is copied from ("from: { postId: "id" }"), or keep this entity in TypeScript.`,
													),
											),
											...(event.handler
												? {
														handler: {
															import: importFor(
																options.imports,
																`entities.${name}.events.${event.name}`,
																`The handler of the event "${event.name}" of the entity "${name}"`,
															),
														},
													}
												: {}),
										}
									: event.name,
							),
						]),
					),
				}),
	}));
	const environments = entries(description.environments, (value) => ({
		fields: extraction.json(value.fields),
	}));
	const repositories = entries(description.repositories, (value, name) => ({
		entity: value.entity,
		actions: [...value.actions],
		...(value.provider === undefined
			? {}
			: {
					provider: providerSpec(
						value.provider,
						`repositories.${name}.provider`,
						options.imports,
					),
				}),
		...(value.deletion === "soft" ? { deletion: "soft" } : {}),
		...(value.relations.length > 0 ? { relations: [...value.relations] } : {}),
		...(value.environments.length > 0
			? { environments: [...value.environments] }
			: {}),
		...(value.text === undefined || value.text.length === 0
			? {}
			: { text: [...value.text] }),
		...(Object.values(value.indexes ?? {}).some(
			({ origin }) => origin === undefined,
		)
			? {
					indexes: Object.fromEntries(
						Object.entries(value.indexes)
							.filter(([, { origin }]) => origin === undefined)
							.map(
								([index, { where, orderBy, startsWith, search, language }]) => [
									index,
									{
										where: [...where],
										...(orderBy === undefined ? {} : { orderBy }),
										...(startsWith === undefined ? {} : { startsWith }),
										...(search === undefined ? {} : { search: [...search] }),
										...(language === undefined ? {} : { language }),
									},
								],
							),
					),
				}
			: {}),
		...(value.scans === "warn" || value.scans === "reject"
			? { scans: value.scans }
			: {}),
		...(value.audit === true ? { audit: true } : {}),
		...(value.parents === undefined || Object.keys(value.parents).length === 0
			? {}
			: {
					parents: Object.fromEntries(
						Object.entries(value.parents).map(
							([key, { repository, onDelete }]) => [
								key,
								{ repository, onDelete },
							],
						),
					),
				}),
		...(value.scope === undefined
			? {}
			: { scope: { key: value.scope.key, context: value.scope.context } }),
	}));

	const exceptions = entries(description.exceptions, (value, name) => ({
		layer: value.layer,
		// Declared with a function as its message: not recreated, so the default one is used.
		...(value.message === undefined || value.message === `${name}.`
			? {}
			: { message: value.message }),
	}));
	/** The route, the access, the `idempotent`, the `limits` and the `live` a use case declares. */
	const routing = (value: {
		readonly route?: unknown;
		readonly access?: unknown;
		readonly flags?: readonly string[];
		readonly idempotent?: true;
		readonly limits?: unknown;
		readonly live?: {
			readonly topics: readonly string[];
			readonly derived?: true;
		};
	}) => ({
		...(value.route === undefined
			? {}
			: { route: structuredClone(value.route) }),
		...(value.access === undefined
			? {}
			: { access: structuredClone(value.access) }),
		...(value.flags === undefined ? {} : { flags: [...value.flags] }),
		...(value.idempotent ? { idempotent: true } : {}),
		...(value.limits === undefined
			? {}
			: { limits: structuredClone(value.limits) }),
		// One the application derives is not in a spec.
		...(value.live === undefined || value.live.derived
			? {}
			: { live: { topics: [...value.live.topics] } }),
	});
	const written = Object.fromEntries(
		Object.entries(description.useCases).filter(
			([name]) => !noticed.useCases.has(name),
		),
	);
	const described = entries(written, (value, name) => {
		// A standard use case is given back as it was asked for, not as its steps.
		// One made by a plugin of another catalog cannot be named in a spec:
		// it is described by its steps, as a use case written by hand.
		if (value.probe !== undefined) {
			const { kind, timeoutMs } = value.probe;
			return canonicalProbe({
				generic: kind,
				...(timeoutMs === undefined ? {} : { options: { timeoutMs } }),
				...(value.description === undefined
					? {}
					: { description: value.description }),
				tags: value.tags,
				deprecated: value.deprecated,
				...routing(value),
			});
		}
		if (
			value.generic !== undefined &&
			genericUseCase(value.generic.name) !== undefined
		) {
			const {
				name: _name,
				// the one given: a plugin may describe itself when none is
				description,
				tags: _tags,
				deprecated: _deprecated,
				route: _route,
				access: _access,
				idempotent: _idempotent,
				limits: _limits,
				live: _live,
				...given
			} = value.generic.options;
			const generic = structuredClone(given) as Record<string, unknown>;
			// The functions run before and after the write are imported as they are.
			for (const hook of ["before", "after"]) {
				if (generic[hook] !== undefined) {
					generic[hook] = {
						import: importFor(
							options.imports,
							`useCases.${name}.${hook}`,
							`The function "${hook}" of the standard use case "${name}"`,
						),
					};
				}
			}
			return {
				generic: value.generic.name,
				repository: value.generic.repository,
				...(Object.keys(generic).length > 0 ? { options: generic } : {}),
				...(description === undefined ? {} : { description }),
				...(value.tags.length > 0 ? { tags: [...value.tags] } : {}),
				...(value.deprecated ? { deprecated: true } : {}),
				// The class of an email link, or of a provider, has the cookie of the browser in its route
				// too, and those of a link have one when none is declared: the route is
				// the one it was given.
				...routing(
					isEmailLink(value.generic.name) ||
						isOAuth(value.generic.name) ||
						isPasswordReset(value.generic.name) ||
						isEmailVerify(value.generic.name)
						? { ...value, route: value.generic.options.route }
						: value,
				),
			};
		}
		type Described = (typeof value.implementation & {
			kind: "steps";
		})["steps"][number];
		const written = (step: Described): Json => {
			const own: Json = withLists({ ...step }, (steps) =>
				(steps as Described[]).map(written),
			);
			if (!("run" in step && "fn" in step)) return own;
			const key = `useCases.${name}.run.${step.run}`;
			return {
				...own,
				fn: {
					import: importFor(
						options.imports,
						key,
						`The function of the step run "${step.run}" of the use case "${name}"`,
					),
				},
				...(step.params === undefined
					? {}
					: { params: { fields: extraction.json(step.params) } }),
				...(step.returns === undefined
					? {}
					: { returns: canonicalField(extraction.field(step.returns)) }),
			};
		};
		const steps =
			value.implementation.kind === "steps"
				? value.implementation.steps.map(written)
				: undefined;
		return {
			...(value.description === undefined
				? {}
				: { description: value.description }),
			...(value.tags.length > 0 ? { tags: [...value.tags] } : {}),
			...(value.deprecated ? { deprecated: true } : {}),
			...routing(value),
			input: value.refs?.input ?? { fields: extraction.json(value.input) },
			// A list response is written as the list field it is.
			response: value.responseList
				? canonicalField(extraction.field(value.responseList))
				: (value.refs?.response ?? {
						fields: extraction.json(value.response),
					}),
			...(value.context === undefined
				? {}
				: {
						context: value.refs?.context ?? {
							fields: extraction.json(value.context),
						},
					}),
			...(value.parts === undefined
				? {}
				: {
						parts: value.refs?.parts ?? {
							fields: extraction.json(value.parts),
						},
					}),
			...(Object.keys(value.dependencies).length > 0
				? {
						dependencies: Object.fromEntries(
							Object.entries(value.dependencies).map(([key, dep]) => [
								key,
								dep.kind === "job" ? jobDependencyOf(dep.ref) : dep.ref,
							]),
						),
					}
				: {}),
			...(value.errors.length > 0
				? {
						errors: value.errors.map((error) =>
							error.kind === "core" ? error.name : error.ref,
						),
					}
				: {}),
			implementation: steps
				? { steps }
				: {
						import: importFor(
							options.imports,
							`useCases.${name}`,
							`The use case "${name}" has a hand-written execute, so it`,
						),
					},
		};
	});

	const useCases = Object.fromEntries(
		Object.entries(described).map(([name, declaration]) => [
			name,
			{
				...(declaration as Record<string, Json>),
				...canonicalPresentation(description.useCases[name] ?? {}),
			},
		]),
	);

	const commands = entries(description.commands, (value, name) => ({
		...(value.description === undefined
			? {}
			: { description: value.description }),
		...(value.tags.length > 0 ? { tags: [...value.tags] } : {}),
		...(value.context === undefined
			? {}
			: {
					context: value.refs?.context ?? {
						fields: extraction.json(value.context),
					},
				}),
		...describedOperations(value, description, app.repositories as never),
		...(value.transaction ? { transaction: true } : {}),
		...(value.environments && value.environments.length > 0
			? { environments: [...value.environments] }
			: {}),
		...(value.events === "after-commit"
			? {}
			: {
					events:
						value.events === "manual"
							? "manual"
							: value.events.kind === "policy"
								? {
										policy: value.events.name,
										...(Object.keys(value.events.options).length > 0
											? { options: structuredClone(value.events.options) }
											: {}),
									}
								: {
										import: importFor(
											options.imports,
											`commands.${name}.events`,
											`The events handler of the command "${name}"`,
										),
									},
				}),
		...(value.onEventError === undefined
			? {}
			: {
					onEventError: {
						import: importFor(
							options.imports,
							`commands.${name}.onEventError`,
							`The onEventError handler of the command "${name}"`,
						),
					},
				}),
	}));
	const outputs = entries(description.outputs, (value, name) => ({
		commands: [...value.commands],
		...(Object.keys(value.statuses).length > 0
			? { statuses: { ...value.statuses } }
			: {}),
		...(value.access === undefined ? {} : { access: { required: true } }),
		pipe: value.pipe.map((stage, index) => {
			const key = `outputs.${name}.pipe.${index}`;
			if (stage.kind === "opaque") {
				return {
					import: importFor(
						options.imports,
						key,
						`The stage ${index} of the output "${name}" was written by hand, so it`,
					),
				};
			}
			// Hooks (an authenticator, middlewares) are code: the stage is
			// imported as it is, never written as JSON without them.
			if (stage.hooks === true && stage.name === "messages") {
				return {
					sink: stage.name,
					options: {
						...(JSON.parse(JSON.stringify(stage.options)) as object),
						input: {
							import: importFor(
								options.imports,
								key,
								`The function that makes the input of the messages of the output "${name}"`,
							),
						},
					},
				};
			}
			if (stage.hooks === true) {
				return {
					import: importFor(
						options.imports,
						key,
						`The sink "${stage.name}" (stage ${index} of the output "${name}") was given hooks (an authenticator, middlewares), which are code, so it`,
					),
				};
			}
			return {
				[stage.kind]: stage.name,
				...(Object.keys(stage.options).length > 0
					? { options: JSON.parse(JSON.stringify(stage.options)) }
					: {}),
			};
		}),
	}));

	const allProperties = { ...extraction.generated, ...properties };
	// Its own publishers: inherited ones belong to the spec it extends.
	const publishers = Object.fromEntries(
		Object.entries(description.publishers ?? {})
			.filter(([, { from }]) => from === description.name)
			.map(([key]) => [
				key,
				{
					import: importFor(
						options.imports,
						`publishers.${key}`,
						`The publisher "${key}"`,
					),
				},
			]),
	);
	// Its own services: inherited ones belong to the spec it extends. One
	// made by `serviceFactoryOf` is its builder of the catalog and options.
	const services = Object.fromEntries(
		Object.entries(description.services ?? {})
			.filter(([, { from }]) => from === description.name)
			// Written back as top-level keys of their own.
			.filter(
				([key]) =>
					noticed.useCases.size === 0 ||
					(key !== "notificationChannels" && key !== "recipients"),
			)
			.map(([key, service]) => [
				key,
				service.kind === "catalog"
					? catalogServiceSpec(key, service, options.services)
					: {
							import: importFor(
								options.imports,
								`services.${key}`,
								`The factory of the service "${key}" was written by hand, so it`,
							),
							...(service.methods === undefined
								? {}
								: { methods: JSON.parse(JSON.stringify(service.methods)) }),
						},
			]),
	);
	const spec: Json = {
		version: 1,
		name: description.name,
		...(description.extends.length > 0
			? {
					extends: description.extends.map(
						(name) => options.extends?.[name] ?? name,
					),
				}
			: {}),
		output: { dir: options.outputDir ?? DEFAULT_OUTPUT_DIR },
		...(description.provider === undefined
			? {}
			: {
					provider: providerSpec(
						description.provider,
						"provider",
						options.imports,
					),
				}),
		...providersSpec(description, options.imports),
		...(description.log === undefined
			? {}
			: { log: logSpec(description.log, options.imports) }),
		...(description.trace === undefined
			? {}
			: {
					trace: {
						import: importFor(
							options.imports,
							"trace",
							"The tracer of the application",
						),
					},
				}),
		...(Object.keys(publishers).length > 0 ? { publishers } : {}),
		...(delivery === undefined
			? {}
			: { delivery: deliverySpec(description, delivery) }),
		...(keys === undefined ? {} : { idempotency: keys }),
		...(log === undefined ? {} : { audit: log }),
		...describedJobs(
			withQueueBackends(withoutJobs(description, noticed.jobs), (name) =>
				importFor(
					options.imports,
					`queues.${name}.backend`,
					`The backend of the queue "${name}"`,
				),
			),
		),
		...describedSchedules(description),
		...(noticed.useCases.size === 0
			? {}
			: {
					notifications: noticed.notifications,
					...notificationServicesOf(description, options),
				}),
		...describedFlags(extraction),
		...describedTeams(description),
		...(subscriptions.length > 0
			? { subscriptions: Object.fromEntries(subscriptions) }
			: {}),
		...(Object.keys(services).length > 0 ? { services } : {}),
		...(Object.keys(allProperties).length > 0
			? { properties: allProperties }
			: {}),
		...(Object.keys(blueprints).length > 0 ? { blueprints } : {}),
		...(Object.keys(records).length > 0 ? { records } : {}),
		...(Object.keys(entities).length > 0 ? { entities } : {}),
		...(Object.keys(views).length > 0 ? { views } : {}),
		...(Object.keys(environments).length > 0 ? { environments } : {}),
		...(Object.keys(repositories).length > 0 ? { repositories } : {}),
		...(Object.keys(exceptions).length > 0 ? { exceptions } : {}),
		...(Object.keys(useCases).length > 0 ? { useCases } : {}),
		...(Object.keys(commands).length > 0 ? { commands } : {}),
		...(Object.keys(outputs).length > 0 ? { outputs } : {}),
	};
	if (extraction.languages !== undefined) spec.languages = extraction.languages;
	return compactSpec(spec as unknown as Spec);
}
