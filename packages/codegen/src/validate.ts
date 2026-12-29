import { checkAccessContext } from "./access-context";
import { checkAudit } from "./audit";
import {
	catalog,
	identityKeysOf,
	KEYLESS_REPOSITORY_ACTIONS,
	knownRecordPlugins,
	recordPlugin,
} from "./catalog";
import { checkNotClearable } from "./clearable";
import { checkCommand } from "./command";
import { type CompleteSpec, completeSpec, issuesOnRaw } from "./complete";
import { checkContent } from "./content";
import { checkDelivery } from "./delivery";
import { whyNoActions } from "./derive";
import {
	checkEncrypted,
	checkEncryptedRepository,
	maskedKeysOf,
} from "./encrypted";
import { checkEntityEvents } from "./entity-events";
import { checkEntityExpires } from "./entity-expires";
import { checkEntitySchema } from "./entity-schema";
import { checkFlags } from "./flags";
import { checkDeliveries } from "./formula-declarations";
import { installedFormulas, resumeFormulasOf } from "./formula-installed";
import { withFormulaIssues } from "./formulas";
import {
	entitiesIn,
	fieldsOfDecl,
	flagOf,
	orderOf,
	parentRepositoriesOf,
	type Root,
	rootOf,
} from "./graph";
import { checkIdempotency } from "./idempotency";
import { numericChangeKeysOf } from "./increment";
import { keeperOf } from "./kept-keys";
import { checkLanguages } from "./languages";
import { checkLocalized, localizedPath } from "./localized-check";
import { isManyKind } from "./many-kinds";
import { checkManyAction } from "./many-step";
import { checkMessages } from "./messages";
import {
	checkEnum,
	checkFile,
	checkMoney,
	type Field,
	isScalarField,
	parseFields,
	targetOf,
} from "./model";
import { checkNotifications } from "./notifications";
import { checkOutput, checkStageCatalog, stageEntries } from "./output";
import { checkPartsTransaction } from "./parts";
import { checkPatchAction } from "./patch-step";
import {
	checkPolicyCatalog,
	checkPublishers,
	checkServiceCatalog,
	checkServices,
	policyEntries,
} from "./policy";
import { checkPresentations } from "./presentation";
import {
	checkCatalog,
	checkImport,
	checkLog,
	checkProvider,
	checkProviders,
	checkTrace,
	isImportObject,
} from "./provider";
import { checkQueueBackends, checkQueueCatalog } from "./queue-backend";
import { checkRecordDerive } from "./record-derive";
import { checkRemotes } from "./remotes";
import { checkRepositoryScope } from "./repository-scope";
import { checkRetrieval } from "./retrieval";
import { checkRetriesInTransactions } from "./retry";
import { isRooted } from "./rooted";
import { checkSchedules } from "./schedules";
import {
	checkEnvironmentNames,
	type Decl,
	issue,
	type Scope,
	scopeOf,
	usableProviderKeys,
} from "./scope";
import {
	isSearchIndex,
	searchActionProblem,
	searchIndexProblems,
} from "./search";
import {
	checkEntitySequences,
	checkRepositorySequences,
	checkSharedCounters,
	misplacedSequence,
} from "./sequence";
import { checkServiceCalls } from "./service-step";
import { checkSites } from "./site";
import { isIdentifier, isObject } from "./spec/field";
import {
	COLLECTIONS,
	type CodegenOptions,
	DEFAULT_OUTPUT_DIR,
	type EventPolicyCatalogEntry,
	type ProviderCatalogEntry,
	type QueueCatalogEntry,
	type ResolvedSpec,
	type ServiceCatalogEntry,
	type SpecIssue,
	type StageCatalogEntry,
} from "./spec/types";
import { checkTeams } from "./team";
import { checkRepositoryText, startsWithProblem } from "./text";
import { uniqueKeysOf } from "./unique-keys";
import { urlOptionProblem } from "./url-options";
import { checkException, checkUseCase, type InlineChecker } from "./use-case";
import {
	classFileIssues,
	classFiles,
	fileLayoutOf,
	generatedFileIssues,
	useCaseFileIssues,
	useCaseFiles,
} from "./use-case-files";
import { checkView, collectionOfDecl } from "./views";
import { isRangeInput } from "./where-operators";

const TOP_LEVEL_KEYS = [
	"$schema",
	"version",
	"name",
	"languages",
	"extends",
	"output",
	"experimental",
	"provider",
	"providers",
	"log",
	"trace",
	"publishers",
	"delivery",
	"idempotency",
	"audit",
	"queues",
	"jobs",
	"schedules",
	"flags",
	"teams",
	"notifications",
	"notificationChannels",
	"recipients",
	"subscriptions",
	"services",
	"remotes",
	...COLLECTIONS,
];

type Path = readonly (string | number)[];

const METADATA_TYPES: Readonly<Record<string, string>> = {
	title: "string",
	description: "string",
	deprecated: "boolean",
	readOnly: "boolean",
	writeOnly: "boolean",
};

/** Checks `with` against the properties it applies to. */
function checkWith(
	options: Readonly<Record<string, unknown>>,
	root: Root | undefined,
	path: Path,
	issues: SpecIssue[],
): void {
	if (root === undefined) return;
	if (root.kind === "opaque") {
		issues.push(
			issue(
				path,
				"invalid_with",
				'"with" cannot refine an opaque property: its options are not known.',
			),
		);
		return;
	}
	const allowed =
		root.kind === "std"
			? root.info.options
			: [
					"title",
					"description",
					"examples",
					"deprecated",
					"readOnly",
					"writeOnly",
					"default",
				];
	const kind = root.kind === "std" ? root.info.schemaType : "enum";
	for (const [key, value] of Object.entries(options)) {
		const here = [...path, key];
		if (!allowed.includes(key)) {
			issues.push(
				issue(
					here,
					"invalid_with",
					`"${key}" is not an option of ${root.kind === "std" ? `"${root.info.name}" (a ${kind} property)` : "an enum"}. Valid options: ${allowed.join(", ")}.`,
				),
			);
			continue;
		}
		const wanted = METADATA_TYPES[key];
		if (wanted !== undefined) {
			if (typeof value !== wanted) {
				issues.push(
					issue(here, "invalid_with", `"${key}" must be a ${wanted}.`),
				);
			}
		} else if (key === "examples") {
			if (!Array.isArray(value)) {
				issues.push(
					issue(here, "invalid_with", '"examples" must be an array.'),
				);
			}
		} else if (key === "pattern") {
			let valid = typeof value === "string";
			if (valid) {
				try {
					new RegExp(value as string);
				} catch {
					valid = false;
				}
			}
			if (!valid) {
				issues.push(
					issue(
						here,
						"invalid_with",
						'"pattern" must be a valid regular expression, as a string.',
					),
				);
			}
		} else if (key === "min" || key === "max") {
			const lengthLike = kind === "string";
			const ok =
				typeof value === "number" &&
				Number.isFinite(value) &&
				(!lengthLike || (Number.isInteger(value) && value >= 0));
			if (!ok) {
				issues.push(
					issue(
						here,
						"invalid_with",
						lengthLike
							? `"${key}" is a length: a non-negative integer.`
							: `"${key}" must be a number.`,
					),
				);
			}
		} else if (key === "exclusiveMin" || key === "exclusiveMax") {
			if (typeof value !== "number" || !Number.isFinite(value)) {
				issues.push(issue(here, "invalid_with", `"${key}" must be a number.`));
			}
		} else if (key === "multipleOf") {
			if (typeof value !== "number" || !(value > 0)) {
				issues.push(
					issue(
						here,
						"invalid_with",
						'"multipleOf" must be a number greater than 0.',
					),
				);
			}
		} else {
			const problem = urlOptionProblem(key, value);
			if (problem) issues.push(issue(here, "invalid_with", problem));
		}
		// "default" is the demo value of the property: any JSON value.
	}
	const bound = (key: string) =>
		typeof options[key] === "number" ? (options[key] as number) : undefined;
	const [min, max] = [bound("min"), bound("max")];
	if (min !== undefined && max !== undefined && min > max) {
		issues.push(
			issue(path, "invalid_with", '"min" cannot be greater than "max".'),
		);
	}
}

type OwnerKind = "blueprint" | "record" | "entity" | "environment" | "inline";

/** Checks the semantics of one parsed field: its type, its options and, for inline fields, its keys. */
function checkField(
	field: Field,
	path: Path,
	scope: Scope,
	owner: OwnerKind,
	issues: SpecIssue[],
): void {
	if (owner === "environment" && field.list) {
		issues.push(
			issue(
				path,
				"invalid_environment_field",
				"An environment variable cannot be a list.",
			),
		);
	}
	if (field.kind === "enum") return;
	if (field.kind === "sequence") {
		// Of an entity, checked with the rest of it.
		if (owner !== "entity") issues.push(misplacedSequence(path));
		return;
	}
	if (field.kind === "file") {
		if (owner === "environment") {
			issues.push(
				issue(
					path,
					"invalid_environment_field",
					"An environment variable cannot be a file.",
				),
			);
		}
		return;
	}
	if (field.kind === "money") {
		if (owner === "environment" && typeof field.currency !== "string") {
			issues.push(
				issue(
					path,
					"invalid_environment_field",
					'An environment variable is a property, not an object: an amount of money in one "currency" is an integer, and can be one.',
				),
			);
		}
		return;
	}
	if (field.kind === "localized") {
		checkLocalized(field.of, path, scope, owner, issues);
		return;
	}
	if (field.kind === "inline") {
		if (owner === "environment") {
			issues.push(
				issue(
					path,
					"invalid_environment_field",
					"An environment variable is a property, not an object.",
				),
			);
			return;
		}
		checkKeys(field.fields, [...path, "fields"], "inline", issues);
		for (const [key, inner] of Object.entries(field.fields)) {
			checkField(inner, [...path, "fields", key], scope, "inline", issues);
		}
		return;
	}
	if (field.kind === "variant") {
		checkVariant(field, path, scope, owner, issues);
		return;
	}
	const target = targetOf(field.type, scope);
	const typePath = [...path, "type"];
	if (!target) {
		issues.push(
			issue(
				/^[a-z]/.test(field.type) ? typePath : typePath,
				"unknown_type",
				/^[a-z]/.test(field.type)
					? `"${field.type}" is not a Std property. Available: ${catalog()
							.properties.filter((property) => property.usable)
							.map((property) => property.name)
							.join(", ")}.`
					: `"${field.type}" is not declared in this spec (or the specs it extends). Declare it under properties, blueprints, records or entities.`,
				{ name: field.type, among: typeNames(field.type, scope) },
			),
		);
		return;
	}
	if (target.kind === "std") {
		const info = catalog().properties.find((p) => p.name === target.name);
		if (!info) {
			issues.push(
				issue(
					typePath,
					"unknown_type",
					`"${field.type}" is not a Std property. Available: ${catalog()
						.properties.filter((property) => property.usable)
						.map((property) => property.name)
						.join(", ")}.`,
					{ name: field.type, among: typeNames(field.type, scope) },
				),
			);
			return;
		}
		if (!info.usable) {
			issues.push(
				issue(
					typePath,
					"unusable_type",
					`"${field.type}" needs a TypeBox schema, which JSON cannot carry. Declare an opaque property that imports it.`,
				),
			);
			return;
		}
	} else {
		const { kind } = target.decl;
		const allowed =
			owner === "environment"
				? ["property"]
				: ["property", "blueprint", "record", "entity"];
		if (!allowed.includes(kind)) {
			issues.push(
				issue(
					typePath,
					"wrong_kind",
					`"${field.type}" is a ${kind}, which a field of ${owner === "environment" ? "an environment" : "this kind"} cannot have. ${owner === "environment" ? "An environment holds properties only." : "Use a property, a blueprint, a record or an entity."}`,
				),
			);
			return;
		}
	}
	if (field.with) {
		const root = rootOf(field.type, scope);
		if (target.kind === "decl" && target.decl.kind !== "property") {
			issues.push(
				issue(
					[...path, "with"],
					"invalid_with",
					`"with" applies to properties; "${field.type}" is a ${target.decl.kind}.`,
				),
			);
		} else {
			checkWith(field.with, root, [...path, "with"], issues);
		}
	}
}

/**
 * Checks a variant field: each variant is a declared blueprint, record or
 * entity (a class names one variant only) or a blueprint declared in place,
 * and none declares the key, which the field adds.
 */
function checkVariant(
	field: Extract<Field, { kind: "variant" }>,
	path: Path,
	scope: Scope,
	owner: OwnerKind,
	issues: SpecIssue[],
): void {
	if (owner === "environment") {
		issues.push(
			issue(
				path,
				"invalid_environment_field",
				"An environment variable is a property, not one of several objects.",
			),
		);
		return;
	}
	const classes = new Map<string, string>();
	for (const [tag, target] of Object.entries(field.variants)) {
		const here = [...path, "variant", "of", tag];
		let keys: string[];
		if ("fields" in target) {
			checkKeys(target.fields, [...here, "fields"], "inline", issues);
			for (const [key, inner] of Object.entries(target.fields)) {
				checkField(inner, [...here, "fields", key], scope, "inline", issues);
			}
			keys = Object.keys(target.fields);
		} else {
			const decl = scope.decls.get(target.type);
			if (!decl) {
				issues.push(
					issue(
						here,
						"unknown_type",
						`"${target.type}" is not declared in this spec (or the specs it extends). Declare it under blueprints, records or entities.`,
						{ name: target.type, among: typeNames(target.type, scope) },
					),
				);
				continue;
			}
			if (
				decl.kind !== "blueprint" &&
				decl.kind !== "record" &&
				decl.kind !== "entity"
			) {
				issues.push(
					issue(
						here,
						"wrong_kind",
						`"${target.type}" is a ${decl.kind}; a variant is a blueprint, a record or an entity.`,
					),
				);
				continue;
			}
			if (decl.kind !== "blueprint") {
				const other = classes.get(decl.name);
				if (other !== undefined) {
					issues.push(
						issue(
							here,
							"invalid_variant",
							`"${target.type}" is already the variant "${other}": a record or an entity is told apart by its class, so it names one variant only.`,
						),
					);
				} else classes.set(decl.name, tag);
			}
			keys =
				decl.kind === "blueprint"
					? Object.keys(fieldsOfDecl(decl) ?? {})
					: keysOf(decl);
		}
		if (keys.includes(field.key)) {
			issues.push(
				issue(
					[...path, "variant", "key"],
					"invalid_variant",
					`The variant "${tag}" declares "${field.key}", which the field adds with the name of the variant for its value. Rename the key or the field of the variant.`,
				),
			);
		}
	}
}

/** Keys that would reach the prototype of an object (`ReservedBlueprintKey` of @afora/core). */
const PROTOTYPE_KEYS: readonly string[] = [
	"__proto__",
	"constructor",
	"prototype",
];

function checkKeys(
	fields: Readonly<Record<string, unknown>>,
	path: Path,
	owner: OwnerKind,
	issues: SpecIssue[],
	identity: readonly string[] = catalog().identityKeys,
): void {
	const entries = catalog();
	for (const key of Object.keys(fields)) {
		const here = [...path, key];
		if (!isIdentifier(key) && !isRangeInput(key, path)) {
			issues.push(
				issue(
					here,
					"invalid_key",
					`"${key}" is not a valid key: use letters, digits, "_" or "$", not starting with a digit.`,
				),
			);
			continue;
		}
		if (owner === "entity" && identity.includes(key)) {
			issues.push(
				issue(
					here,
					"identity_key",
					`"${key}" is part of every entity's identity (${identity.join(", ")}) and is added by entityOf; remove it from the fields.`,
				),
			);
			continue;
		}
		if (PROTOTYPE_KEYS.includes(key)) {
			issues.push(
				issue(
					here,
					"reserved_key",
					`"${key}" is a key of the prototype of every object, which @afora/core refuses as a key of a blueprint; rename the field.`,
				),
			);
			continue;
		}
		const reserved = [
			...(owner === "record" || owner === "entity"
				? entries.reservedRecordKeys
				: []),
			...(owner === "entity" ? entries.reservedEntityKeys : []),
		];
		if (reserved.includes(key)) {
			issues.push(
				issue(
					here,
					"reserved_key",
					`"${key}" is reserved (a member of every ${owner}); rename the field.`,
				),
			);
		}
	}
}

/** The names of the keys a plugin list adds, for the plugins that exist. */
function pluginKeysOf(spec: Record<string, unknown>): string[] {
	if (!Array.isArray(spec.plugins)) return [];
	return spec.plugins.flatMap((name) =>
		typeof name === "string" ? (recordPlugin(name)?.keys ?? []) : [],
	);
}

/** All keys of a record or entity declaration: fields, plugin keys and, for an entity, identity. */
function keysOf(decl: Decl): string[] {
	const fields = fieldsOfDecl(decl) ?? {};
	return [
		...(decl.kind === "entity" ? identityKeysOf(decl.spec) : []),
		...Object.keys(fields),
		...pluginKeysOf(decl.spec),
	];
}

function checkStringList(
	value: unknown,
	path: Path,
	issues: SpecIssue[],
): string[] | undefined {
	if (value === undefined) return undefined;
	if (
		!Array.isArray(value) ||
		!value.every((item) => typeof item === "string")
	) {
		issues.push(issue(path, "invalid_option", "Must be an array of strings."));
		return undefined;
	}
	return value;
}

function checkProperty(decl: Decl, scope: Scope, issues: SpecIssue[]): void {
	const path = ["properties", decl.name];
	const { spec } = decl;
	const forms = ["base", "enum", "file", "money", "opaque"].filter(
		(key) => key in spec,
	);
	if (forms.length !== 1) {
		issues.push(
			issue(
				path,
				"invalid_property",
				'A property declares exactly one of "base" (a Std or declared property), "enum", "file", "money" or "opaque".',
			),
		);
		return;
	}
	const allowKeys = (keys: string[]) => {
		for (const key of Object.keys(spec)) {
			if (!keys.includes(key)) {
				issues.push(
					issue(
						[...path, key],
						"unknown_key",
						`"${key}" is not valid here. Valid keys: ${keys.join(", ")}.`,
						{ name: key, among: keys },
					),
				);
			}
		}
	};
	if (spec.optional !== undefined && typeof spec.optional !== "boolean") {
		issues.push(
			issue(
				[...path, "optional"],
				"invalid_property",
				'"optional" must be a boolean.',
			),
		);
	}
	if (forms[0] === "opaque") {
		allowKeys(["opaque", "ref", "import"]);
		if (spec.opaque !== true) {
			issues.push(
				issue(
					[...path, "opaque"],
					"invalid_property",
					'"opaque" must be true.',
				),
			);
		}
		if (typeof spec.import !== "string" || spec.import === "") {
			issues.push(
				issue(
					[...path, "import"],
					"invalid_property",
					'"import" must be the module the property is exported from, relative to the output directory.',
				),
			);
		}
		if (
			spec.ref !== undefined &&
			(typeof spec.ref !== "string" || !isIdentifier(spec.ref))
		) {
			issues.push(
				issue(
					[...path, "ref"],
					"invalid_property",
					'"ref" must be the name the property is exported under.',
				),
			);
		}
		return;
	}
	if (forms[0] === "enum") {
		allowKeys(["enum", "name", "default", "optional"]);
		checkEnum(spec, path, issues);
		return;
	}
	if (forms[0] === "file") {
		allowKeys(["file", "optional"]);
		checkFile(spec.file, [...path, "file"], issues);
		return;
	}
	if (forms[0] === "money") {
		allowKeys(["money", "optional"]);
		checkMoney(spec.money, [...path, "money"], issues);
		return;
	}
	allowKeys(["base", "with", "optional"]);
	if (typeof spec.base !== "string") {
		issues.push(
			issue(
				[...path, "base"],
				"invalid_property",
				'"base" must be the name of a Std property or a declared property.',
			),
		);
		return;
	}
	const target = targetOf(spec.base, scope);
	if (
		!target ||
		(target.kind === "std" &&
			!catalog().properties.some((p) => p.name === spec.base && p.usable))
	) {
		issues.push(
			issue(
				[...path, "base"],
				"unknown_type",
				`"${spec.base}" is not a Std property or a declared property.`,
			),
		);
		return;
	}
	if (target.kind === "decl" && target.decl.kind !== "property") {
		issues.push(
			issue(
				[...path, "base"],
				"wrong_kind",
				`"${spec.base}" is a ${target.decl.kind}; a property is based on another property.`,
			),
		);
		return;
	}
	if (spec.with !== undefined) {
		if (!isObject(spec.with)) {
			issues.push(
				issue(
					[...path, "with"],
					"invalid_with",
					'"with" must be an object of options.',
				),
			);
		} else {
			checkWith(spec.with, rootOf(spec.base, scope), [...path, "with"], issues);
		}
	}
}

/**
 * Whether `field` holds a file: a `file` field, the Std `file`, a declared
 * property made by `file` (or based on one), or a nested object with one.
 */
function holdsFile(
	field: Field,
	scope: Scope,
	seen: Set<string> = new Set(),
): boolean {
	if (field.kind === "file") return true;
	if (field.kind === "inline") {
		return Object.values(field.fields).some((inner) =>
			holdsFile(inner, scope, seen),
		);
	}
	if (field.kind !== "type") return false;
	if (field.type === "file") return true;
	const decl = scope.decls.get(field.type);
	if (decl?.kind !== "property" || seen.has(decl.name)) return false;
	seen.add(decl.name);
	const { spec } = decl;
	if (typeof spec.file === "object" && spec.file !== null) return true;
	return (
		typeof spec.base === "string" &&
		holdsFile({ kind: "type", type: spec.base, optional: false }, scope, seen)
	);
}

function checkFieldsOf(
	decl: Decl,
	collection: string,
	owner: OwnerKind,
	scope: Scope,
	issues: SpecIssue[],
): Record<string, Field> | undefined {
	const path = [collection, decl.name];
	const keys = Object.keys(decl.spec);
	const allowed =
		owner === "entity"
			? [
					"fields",
					"sensitive",
					"encrypted",
					"acceptPlain",
					"unique",
					"change",
					"derive",
					"plugins",
					"formulas",
					"events",
					"id",
					"versioned",
					"expires",
					"schemaVersion",
					"upgrade",
					"previousNames",
					"implementation",
					"presentation",
				]
			: owner === "record"
				? [
						"fields",
						"sensitive",
						"unique",
						"change",
						"derive",
						"plugins",
						"implementation",
					]
				: owner === "blueprint"
					? ["fields", "presentation"]
					: ["fields"];
	for (const key of keys) {
		if (!allowed.includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid here. Valid keys: ${allowed.join(", ")}.`,
					{ name: key, among: allowed },
				),
			);
		}
	}
	const fields = parseFields(decl.spec.fields, [...path, "fields"], issues);
	if (!fields) return undefined;
	checkKeys(
		fields,
		[...path, "fields"],
		owner,
		issues,
		owner === "entity" ? identityKeysOf(decl.spec) : undefined,
	);
	if (owner !== "blueprint") {
		checkNotClearable(fields, [...path, "fields"], scope, issues);
	}
	for (const [key, field] of Object.entries(fields)) {
		checkField(field, [...path, "fields", key], scope, owner, issues);
	}
	return fields;
}

function checkRecord(
	decl: Decl,
	collection: "records" | "entities",
	scope: Scope,
	inline: InlineChecker,
	issues: SpecIssue[],
): void {
	const owner = decl.kind as "record" | "entity";
	const path = [collection, decl.name];
	const fields = checkFieldsOf(decl, collection, owner, scope, issues);
	if (
		decl.spec.id !== undefined &&
		!["uuid7", "uuid", "key", "serial"].includes(decl.spec.id as string)
	) {
		issues.push(
			issue(
				[...path, "id"],
				"invalid_option",
				'Expected "uuid7" (the default), "uuid", "key" or "serial".',
			),
		);
	}
	if (
		decl.spec.versioned !== undefined &&
		typeof decl.spec.versioned !== "boolean"
	) {
		issues.push(
			issue(
				[...path, "versioned"],
				"invalid_option",
				"Expected true or false.",
			),
		);
	}
	// A file is read and passed on: never stored, compared nor masked.
	for (const [key, field] of Object.entries(fields ?? {})) {
		if (owner === "entity" && holdsFile(field, scope)) {
			issues.push(
				issue(
					[...path, "fields", key],
					"entity_file",
					`"${key}" holds a file, which an entity cannot store: store where the file went (a URL, a storage key) instead, and keep the file in the input of a use case.`,
				),
			);
		}
		for (const option of ["sensitive", "unique"] as const) {
			const keys = decl.spec[option];
			if (
				Array.isArray(keys) &&
				keys.includes(key) &&
				field.kind !== "inline" &&
				holdsFile(field, scope)
			) {
				issues.push(
					issue(
						[...path, option, keys.indexOf(key)],
						"invalid_file",
						`"${key}" holds a file, which cannot be ${option}.`,
					),
				);
			}
		}
	}
	const identityKeys = owner === "entity" ? identityKeysOf(decl.spec) : [];
	if (owner === "entity" && decl.spec.events !== undefined) {
		checkEntityEvents(decl, [...path, "events"], scope, inline, issues);
	}

	if (owner === "entity") {
		checkEntitySchema(decl.name, decl.spec, path, issues);
		if (fields) checkEntitySequences(decl, fields, path, scope, issues);
	}
	if (fields) checkRecordDerive(decl, fields, path, scope, issues);

	if (
		(owner === "entity" || owner === "record") &&
		decl.spec.implementation !== undefined
	) {
		const implementation = decl.spec.implementation;
		const implPath = [...path, "implementation"];
		if (!isObject(implementation) || !isImportObject(implementation)) {
			issues.push(
				issue(
					implPath,
					"invalid_implementation",
					`"implementation" of ${owner === "entity" ? "an entity" : "a record"} is { "import": "./file.ts#Class" }: the class written by hand that extends the generated base.`,
				),
			);
		} else {
			checkImport(implementation, implPath, issues);
			if (scope.decls.has(`${decl.name}Base`)) {
				issues.push(
					issue(
						implPath,
						"name_collision",
						`"${decl.name}Base" is the generated base of "${decl.name}" and is already a declaration.`,
					),
				);
			}
		}
	}

	if (owner === "entity" && decl.spec.expires !== undefined) {
		checkEntityExpires(
			decl.spec.expires,
			fields,
			[...path, "expires"],
			scope,
			issues,
		);
	}

	const plugins = checkStringList(
		decl.spec.plugins,
		[...path, "plugins"],
		issues,
	);
	const pluginKeys = new Set<string>();
	/** The keys of the plugins that they do not open to `change`, with the plugin of each. */
	const closed = new Map<string, string>();
	const taken = new Set<string>([
		...Object.keys(fields ?? {}),
		...identityKeys,
	]);
	const seenPlugins = new Set<string>();
	for (const [index, name] of (plugins ?? []).entries()) {
		const plugin = recordPlugin(name);
		const here = [...path, "plugins", index];
		if (!plugin) {
			issues.push(
				issue(
					here,
					"unknown_plugin",
					`"${name}" is not a Std record plugin. Available: ${knownRecordPlugins()
						.map((p) => p.name)
						.join(", ")}.`,
				),
			);
			continue;
		}
		if (seenPlugins.has(name)) {
			issues.push(
				issue(here, "duplicate_plugin", `"${name}" is listed twice.`),
			);
			continue;
		}
		seenPlugins.add(name);
		for (const key of plugin.keys) {
			if (taken.has(key)) {
				issues.push(
					issue(
						here,
						"plugin_conflict",
						`The plugin "${name}" adds the key "${key}", which ${Object.hasOwn(fields ?? {}, key) ? "the fields already declare" : "is already taken (by an identity key or another plugin)"}.`,
					),
				);
			}
			taken.add(key);
			pluginKeys.add(key);
			if (!plugin.change.includes(key)) closed.set(key, name);
		}
	}

	const known = new Set<string>([...Object.keys(fields ?? {}), ...pluginKeys]);
	const identity = new Set<string>(identityKeys);
	if (owner === "entity") checkEncrypted(decl, known, path, scope, issues);
	for (const option of ["unique", "sensitive", "change"] as const) {
		const keys = checkStringList(decl.spec[option], [...path, option], issues);
		for (const [index, key] of (keys ?? []).entries()) {
			const here = [...path, option, index];
			const keeper =
				option === "change" ? keeperOf(key, seenPlugins) : undefined;
			if (option === "change" && owner === "entity" && identity.has(key)) {
				issues.push(
					issue(
						here,
						"change_identity",
						`"${key}" is part of the identity of an entity and cannot be changed (no change.${key}).`,
					),
				);
			} else if (keeper !== undefined) {
				issues.push(
					issue(
						here,
						"plugin_conflict",
						`"${key}" is a key of the plugin "${keeper}", which no input may give: it cannot be in the "change" of "${decl.name}".`,
					),
				);
			} else if (option === "change" && closed.has(key)) {
				issues.push(
					issue(
						here,
						"invalid_change_key",
						`"${key}" is a key of the plugin "${closed.get(key)}", which does not open it to change: it cannot be in the "change" of "${decl.name}". Leave it out, and write it with what the plugin gives.`,
					),
				);
			} else if (
				!known.has(key) &&
				!(owner === "entity" && option !== "change" && identity.has(key))
			) {
				issues.push(
					issue(
						here,
						"unknown_field",
						`"${key}" in ${option} is not a field of "${decl.name}"${pluginKeys.size ? " or of its plugins" : ""}. Fields: ${[...known].join(", ") || "(none)"}.`,
						{ name: key, among: known },
					),
				);
			}
		}
	}
}

/**
 * The `indexes` of a repository: `{ name: { where: [keys], orderBy?: key } }`
 * over the keys of `entity` (when it is known), none of them sensitive, with
 * a scalar `orderBy` or a `startsWith` of the `text` of the repository, and no
 * two the same.
 */
function checkIndexes(
	indexes: unknown,
	text: unknown,
	path: Path,
	entity: Decl | undefined,
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (indexes === undefined) return;
	if (!isObject(indexes)) {
		issues.push(
			issue(
				path,
				"invalid_index",
				"Expected an object of indexes by name: { name: { where: [keys], orderBy?: key } }.",
			),
		);
		return;
	}
	const keys = entity ? new Set(keysOf(entity)) : undefined;
	const fields = entity ? (fieldsOfDecl(entity) ?? {}) : {};
	const sensitive = new Set<string>(maskedKeysOf(entity?.spec ?? {}));
	for (const [key, field] of Object.entries(fields)) {
		if (flagOf(field, "sensitive", scope)) sensitive.add(key);
	}
	const seen = new Map<string, string>();
	for (const [name, index] of Object.entries(indexes)) {
		const here = [...path, name];
		if (!isIdentifier(name)) {
			issues.push(
				issue(here, "invalid_index", `"${name}" must be an identifier.`),
			);
			continue;
		}
		if (isSearchIndex(index)) {
			const problems = searchIndexProblems(
				index,
				entity,
				[...(keys ?? [])],
				scope,
			);
			for (const [at, message, code = "invalid_index"] of problems)
				issues.push(issue([...here, ...at], code, message));
			const other = seen.get("search");
			if (other !== undefined) {
				issues.push(
					issue(
						here,
						"invalid_index",
						`"${other}" and "${name}" both have "search", and a repository has one at most: put their keys in one.`,
					),
				);
			}
			seen.set("search", name);
			continue;
		}
		if (
			!isObject(index) ||
			Object.keys(index).some(
				(key) => !["where", "orderBy", "startsWith"].includes(key),
			) ||
			!Array.isArray(index.where) ||
			(index.where.length === 0 &&
				index.orderBy === undefined &&
				index.startsWith === undefined) ||
			index.where.some((key) => typeof key !== "string") ||
			(index.orderBy !== undefined && typeof index.orderBy !== "string") ||
			(index.startsWith !== undefined && typeof index.startsWith !== "string")
		) {
			issues.push(
				issue(
					here,
					"invalid_index",
					'Expected { "where": [keys], "orderBy"?: key, "startsWith"?: key }, with a key in where, an orderBy or a startsWith.',
				),
			);
			continue;
		}
		const where = index.where as string[];
		const orderBy = index.orderBy as string | undefined;
		const startsWith = index.startsWith as string | undefined;
		let valid = true;
		const named: [Path, string][] = [
			...where.map((key, at): [Path, string] => [[...here, "where", at], key]),
			...(orderBy === undefined
				? []
				: [[[...here, "orderBy"], orderBy] as [Path, string]]),
			...(startsWith === undefined
				? []
				: [[[...here, "startsWith"], startsWith] as [Path, string]]),
		];
		for (const [at, key] of named) {
			// One language of a localized field, as "title.pt".
			const path = localizedPath(key, fields, scope);
			if (path?.refusal !== undefined) {
				issues.push(issue(at, "unknown_index_key", path.refusal));
				valid = false;
			} else if (keys && !keys.has(path?.base ?? key)) {
				issues.push(
					issue(
						at,
						"unknown_index_key",
						`"${key}" is not a key of "${entity?.name}". Keys: ${[...keys].join(", ")}.`,
					),
				);
				valid = false;
			} else if (at.at(-1) === "orderBy" && sensitive.has(path?.base ?? key)) {
				issues.push(
					issue(
						at,
						"invalid_index",
						`"${key}" is sensitive and cannot order an index.`,
					),
				);
				valid = false;
			}
		}
		if (new Set(where).size !== where.length) {
			issues.push(
				issue(
					[...here, "where"],
					"invalid_index",
					"A key is listed twice in where.",
				),
			);
			valid = false;
		}
		const ordered = orderBy === undefined ? undefined : fields[orderBy];
		if (ordered && !isScalarField(ordered, scope)) {
			issues.push(
				issue(
					[...here, "orderBy"],
					"invalid_index",
					`"${orderBy}" is not scalar; an index orders by a scalar key.`,
				),
			);
			valid = false;
		}
		const searched = startsWithProblem(index, text);
		if (valid && searched !== undefined) {
			issues.push(issue([...here, "startsWith"], "invalid_index", searched));
			valid = false;
		}
		if (!valid) continue;
		const signature = JSON.stringify([
			[...where].sort(),
			orderBy ?? null,
			startsWith ?? null,
		]);
		const other = seen.get(signature);
		if (other !== undefined) {
			issues.push(
				issue(
					here,
					"invalid_index",
					`"${name}" is the same index as "${other}".`,
				),
			);
			continue;
		}
		seen.set(signature, name);
	}
}

function checkRepository(
	decl: Decl,
	scope: Scope,
	providers: readonly ProviderCatalogEntry[],
	issues: SpecIssue[],
): void {
	const path = ["repositories", decl.name];
	const { spec } = decl;
	for (const key of Object.keys(spec)) {
		if (
			![
				"entity",
				"actions",
				"provider",
				"deletion",
				"relations",
				"environments",
				"text",
				"indexes",
				"scans",
				"parents",
				"scope",
				"audit",
			].includes(key)
		) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid here. Valid keys: entity, actions, provider, deletion, relations, environments, text, indexes, scans, parents, scope, audit.`,
					{
						name: key,
						among: [
							"entity",
							"actions",
							"provider",
							"deletion",
							"relations",
							"environments",
							"text",
							"indexes",
							"scans",
							"parents",
							"scope",
							"audit",
						],
					},
				),
			);
		}
	}
	if (spec.provider !== undefined) {
		checkProvider(
			spec.provider,
			[...path, "provider"],
			providers,
			issues,
			usableProviderKeys(scope),
		);
	}
	if (
		spec.deletion !== undefined &&
		spec.deletion !== "hard" &&
		spec.deletion !== "soft"
	) {
		issues.push(
			issue(
				[...path, "deletion"],
				"invalid_deletion",
				'Expected "hard" or "soft".',
			),
		);
	}
	if (
		spec.scans !== undefined &&
		spec.scans !== "allow" &&
		spec.scans !== "warn" &&
		spec.scans !== "reject"
	) {
		issues.push(
			issue(
				[...path, "scans"],
				"invalid_option",
				'Expected "allow", "warn" or "reject".',
			),
		);
	}
	const target =
		typeof spec.entity === "string" ? scope.decls.get(spec.entity) : undefined;
	checkRepositoryText(
		spec.text,
		[...path, "text"],
		target?.kind === "entity" ? target : undefined,
		target?.kind === "entity" ? keysOf(target) : [],
		scope,
		issues,
	);
	checkIndexes(
		spec.indexes,
		spec.text,
		[...path, "indexes"],
		target?.kind === "entity" ? target : undefined,
		scope,
		issues,
	);
	if (target?.kind !== "entity") {
		issues.push(
			issue(
				[...path, "entity"],
				"unknown_entity",
				target
					? `"${spec.entity}" is a ${target.kind}; a repository is of an entity.`
					: `"entity" must name a declared entity${typeof spec.entity === "string" ? ` ("${spec.entity}" is not)` : ""}.`,
				target
					? undefined
					: {
							name: spec.entity,
							among: [...scope.decls.values()]
								.filter((decl) => decl.kind === "entity")
								.map((decl) => decl.name),
						},
			),
		);
	}
	const actions = checkStringList(spec.actions, [...path, "actions"], issues);
	if (spec.actions === undefined) {
		issues.push(
			issue(
				[...path, "actions"],
				"invalid_option",
				whyNoActions(decl.name, scope),
			),
		);
	}
	if (target?.kind === "entity" && actions) {
		const keys = keysOf(target);
		const unique = uniqueKeysOf(target, scope);
		const byAction = new Map(
			keys.map((key) => [key.charAt(0).toUpperCase() + key.slice(1), key]),
		);
		/** The keyed actions that would pass: findBy of a unique key, findManyBy of another. */
		const keyedActions = (prefix: "findBy" | "findManyBy"): string[] =>
			[...byAction]
				.filter(([, key]) => unique.has(key) === (prefix === "findBy"))
				.map(([name]) => `${prefix}${name}`);
		const seen = new Set<string>();
		for (const [index, action] of actions.entries()) {
			const here = [...path, "actions", index];
			if (seen.has(action)) {
				issues.push(
					issue(here, "duplicate_action", `"${action}" is listed twice.`),
				);
				continue;
			}
			seen.add(action);
			if (action === "restore" && spec.deletion !== "soft") {
				issues.push(
					issue(
						here,
						"restore_needs_soft",
						'"restore" needs "deletion": "soft" on the repository.',
					),
				);
				continue;
			}
			if (isManyKind(action)) {
				checkManyAction(action, decl, target, scope, here, issues);
				continue;
			}
			if (action === "patch") {
				checkPatchAction(decl, target, here, issues);
				continue;
			}
			if (action === "search") {
				const why = searchActionProblem(spec.indexes);
				if (why !== undefined) issues.push(issue(here, "invalid_option", why));
				continue;
			}
			if (action !== "increment" && KEYLESS_REPOSITORY_ACTIONS.includes(action))
				continue;
			if (action === "increment") {
				if (numericChangeKeysOf(target, scope).length === 0) {
					issues.push(
						issue(
							here,
							"increment_needs_number",
							`"increment" needs a number key in the change list of ${target.name}.`,
						),
					);
				}
				continue;
			}
			const match = /^(findBy|findManyBy)(.+)$/.exec(action);
			if (!match) {
				issues.push(
					issue(
						here,
						"unknown_action",
						`"${action}" is not an action. Use ${KEYLESS_REPOSITORY_ACTIONS.join(", ")}, findBy<Key> or findManyBy<Key>.`,
						// A bare "findBy" names no key, so no one action is meant.
						/^find(Many)?By$/.test(action)
							? undefined
							: {
									name: action,
									among: [
										...KEYLESS_REPOSITORY_ACTIONS,
										...keyedActions("findBy"),
										...keyedActions("findManyBy"),
									],
								},
					),
				);
				continue;
			}
			const key = byAction.get(match[2] as string);
			if (key === undefined) {
				issues.push(
					issue(
						here,
						"action_unknown_key",
						`"${action}" names "${match[2]}", which is not a key of "${target.name}". Keys: ${keys.join(", ")}.`,
						{
							name: action,
							among: keyedActions(match[1] as "findBy" | "findManyBy"),
						},
					),
				);
			} else if (match[1] === "findBy" && !unique.has(key)) {
				issues.push(
					issue(
						here,
						"action_not_unique",
						`"${action}" requires "${key}" to be a unique key of ${target.name}; use "findManyBy${match[2]}" or add "${key}" to the entity's unique.`,
					),
				);
			} else if (match[1] === "findManyBy" && unique.has(key)) {
				issues.push(
					issue(
						here,
						"action_unique",
						`"findManyBy${match[2]}" is not available for the unique key "${key}"; use "findBy${match[2]}".`,
					),
				);
			}
		}
	}

	const relations =
		checkStringList(spec.relations, [...path, "relations"], issues) ?? [];
	const covered = new Map<string, string>();
	let relationsOk = true;
	for (const [index, name] of relations.entries()) {
		const here = [...path, "relations", index];
		const other = scope.decls.get(name);
		if (other?.kind !== "repository") {
			issues.push(
				issue(
					here,
					"unknown_relation",
					`"${name}" is not a declared repository.`,
				),
			);
			relationsOk = false;
			continue;
		}
		const entity =
			typeof other.spec.entity === "string" ? other.spec.entity : "";
		if (covered.has(entity)) {
			issues.push(
				issue(
					here,
					"invalid_relations",
					`"${name}" and "${covered.get(entity)}" are both repositories of "${entity}"; list one per entity.`,
				),
			);
			relationsOk = false;
			continue;
		}
		covered.set(entity, name);
	}
	if (target?.kind === "entity" && relationsOk) {
		const needed = entitiesIn(fieldsOfDecl(target) ?? {}, scope);
		for (const entity of [...needed].sort()) {
			if (!covered.has(entity)) {
				issues.push(
					issue(
						[...path, "relations"],
						"missing_relation",
						`"${target.name}" holds the entity "${entity}" (at any depth, not through another entity); list the repository of "${entity}" in relations.`,
					),
				);
			}
		}
		for (const [entity, name] of covered) {
			if (!needed.has(entity)) {
				issues.push(
					issue(
						[...path, "relations"],
						"extra_relation",
						`"${name}" is a repository of "${entity}", which "${target.name}" does not hold; remove it from relations.`,
					),
				);
			}
		}
	}

	checkEnvironmentNames(
		spec.environments,
		[...path, "environments"],
		scope,
		issues,
	);
	checkParents(
		decl,
		target?.kind === "entity" ? target : undefined,
		scope,
		issues,
	);
	checkEncryptedRepository(
		decl,
		target?.kind === "entity" ? target : undefined,
		path,
		issues,
	);
	checkRepositorySequences(
		decl,
		target?.kind === "entity" ? target : undefined,
		issues,
	);
	checkRepositoryScope(
		decl,
		target?.kind === "entity" ? target : undefined,
		scope,
		issues,
	);
}

/**
 * The `parents` of a repository: `{ key: { repository, onDelete } }`, each
 * key holding one scalar of its entity (the id of the parent), each
 * repository declared, and no repository above it of its own entity (a
 * cycle, which a delete could not walk).
 */
function checkParents(
	decl: Decl,
	entity: Decl | undefined,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { parents } = decl.spec;
	const path = ["repositories", decl.name, "parents"];
	if (parents === undefined) return;
	if (!isObject(parents)) {
		issues.push(
			issue(
				path,
				"invalid_parents",
				'Expected an object of parents by the key holding the id of the parent: { "moduleId": { "repository": "Modules", "onDelete": "cascade" } }.',
			),
		);
		return;
	}
	const fields = entity ? (fieldsOfDecl(entity) ?? {}) : undefined;
	const identity = new Set(["id", "createdAt", "updatedAt", "deletedAt"]);
	for (const [key, parent] of Object.entries(parents)) {
		const here = [...path, key];
		if (
			!isObject(parent) ||
			Object.keys(parent).some(
				(option) => option !== "repository" && option !== "onDelete",
			) ||
			typeof parent.repository !== "string" ||
			(parent.onDelete !== "cascade" && parent.onDelete !== "restrict")
		) {
			issues.push(
				issue(
					here,
					"invalid_parents",
					'Expected { "repository": name, "onDelete": "cascade" | "restrict" }.',
				),
			);
			continue;
		}
		if (fields !== undefined) {
			const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
			if (field === undefined || identity.has(key)) {
				issues.push(
					issue(
						here,
						"invalid_parents",
						identity.has(key)
							? `"${key}" is an identity key; a parent is held by a key of its own.`
							: `"${key}" is not a key of "${entity?.name}". Keys: ${Object.keys(fields).join(", ")}.`,
					),
				);
				continue;
			}
			if (!isScalarField(field, scope)) {
				issues.push(
					issue(
						here,
						"invalid_parents",
						`"${key}" must hold the id of the parent, a single value, not an entity, a record or a list.`,
					),
				);
				continue;
			}
		}
		const other = scope.decls.get(parent.repository);
		if (other?.kind !== "repository") {
			issues.push(
				issue(
					[...here, "repository"],
					"unknown_repository",
					`"${parent.repository}" is not a declared repository.`,
				),
			);
			continue;
		}
		// Walks the repositories above it: none may be of its own entity.
		const above = [other];
		for (let index = 0; index < above.length; index++) {
			const current = above[index] as Decl;
			if (current.spec.entity === decl.spec.entity) {
				issues.push(
					issue(
						[...here, "repository"],
						"parent_cycle",
						`"${parent.repository}" makes a cycle: "${current.name}" is a repository of "${String(decl.spec.entity)}", the entity of this repository. A delete walks parents to children, so they cannot loop.`,
					),
				);
				break;
			}
			for (const name of parentRepositoriesOf(current.spec.parents)) {
				const next = scope.decls.get(name);
				if (next?.kind === "repository" && !above.includes(next)) {
					above.push(next);
				}
			}
		}
	}
}

/**
 * The names a field type could have meant: the usable Std properties for a
 * lowercase one, else the declared types, and from the other of the two only
 * a name that differs in case (`"Email"` for `email`, `"address"` for a
 * declared `Address`).
 */
function typeNames(type: string, scope: Scope): string[] {
	const std = catalog()
		.properties.filter((property) => property.usable)
		.map((property) => property.name);
	const declared = [...scope.decls.values()]
		.filter((decl) => TYPE_KINDS.has(decl.kind))
		.map((decl) => decl.name);
	const [own, other] = /^[a-z]/.test(type) ? [std, declared] : [declared, std];
	const lower = type.toLowerCase();
	return [...own, ...other.filter((name) => name.toLowerCase() === lower)];
}
const TYPE_KINDS: ReadonlySet<string> = new Set([
	"property",
	"blueprint",
	"record",
	"entity",
]);

/**
 * Everything that makes `input` an invalid `afora.json`, never throwing. What
 * `input` leaves out is derived first (see `deriveSpec`); an issue of a
 * derived value has the path of the declaration it came from.
 */
export function validateSpec(
	input: unknown,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
	options: CodegenOptions = {},
): SpecIssue[] {
	return issuesOfComplete(completeSpec(input, extended, options), options);
}

/** The issues of a complete spec, on the one the author wrote. */
export function issuesOfComplete(
	complete: CompleteSpec,
	options: CodegenOptions,
): SpecIssue[] {
	const issues: SpecIssue[] = [];
	const { spec } = complete;
	if (!isObject(spec)) {
		return [issue([], "invalid_spec", "The spec must be a JSON object.")];
	}
	try {
		check(
			spec,
			complete.extended,
			options.providers ?? [],
			options.stages ?? [],
			options.policies ?? [],
			options.services ?? [],
			options.queues ?? [],
			issues,
		);
	} catch (error) {
		issues.push(
			issue(
				[],
				"internal_error",
				`The validator failed: ${error instanceof Error ? error.message : String(error)}`,
			),
		);
	}
	const all = withFormulaIssues(spec, issues);
	return complete.derived.length === 0
		? all
		: issuesOnRaw(all, complete).sort(byPathThenCode);
}

/** Stable output: by path, then code. */
const byPathThenCode = (a: SpecIssue, b: SpecIssue): number =>
	a.path.join("/").localeCompare(b.path.join("/")) ||
	a.code.localeCompare(b.code);

function check(
	input: Record<string, unknown>,
	extended: Readonly<Record<string, ResolvedSpec>>,
	providers: readonly ProviderCatalogEntry[],
	stages: readonly StageCatalogEntry[],
	policies: readonly EventPolicyCatalogEntry[],
	services: readonly ServiceCatalogEntry[],
	queues: readonly QueueCatalogEntry[],
	issues: SpecIssue[],
): void {
	checkCatalog(providers, issues);
	checkStageCatalog(stages, issues);
	checkPolicyCatalog(policies, issues);
	checkServiceCatalog(services, issues);
	checkQueueCatalog(queues, issues);
	resumeFormulasOf(input);
	issues.push(...installedFormulas().issues);
	const stageMap = stageEntries(stages);
	const policyMap = policyEntries(policies);
	checkPublishers(input.publishers, issues);
	checkProviders(input.providers, providers, issues);
	if (input.log !== undefined) checkLog(input.log, ["log"], issues);
	if (input.trace !== undefined) checkTrace(input.trace, ["trace"], issues);
	for (const key of Object.keys(input)) {
		if (!TOP_LEVEL_KEYS.includes(key)) {
			issues.push(
				issue(
					[key],
					"unknown_key",
					`"${key}" is not a valid key. Valid keys: ${TOP_LEVEL_KEYS.join(", ")}.`,
					{ name: key, among: TOP_LEVEL_KEYS },
				),
			);
		}
	}
	if (input.version !== 1) {
		issues.push(
			issue(["version"], "unsupported_version", '"version" must be 1.'),
		);
	}
	if (
		input.name !== undefined &&
		(typeof input.name !== "string" || input.name === "")
	) {
		issues.push(
			issue(["name"], "invalid_name", '"name" must be a non-empty string.'),
		);
	}
	if (input.extends !== undefined) {
		if (
			!Array.isArray(input.extends) ||
			!input.extends.every((ref) => typeof ref === "string" && ref !== "")
		) {
			issues.push(
				issue(
					["extends"],
					"invalid_extends",
					'"extends" must be an array of references: relative paths to another afora.json, or package names.',
				),
			);
		} else if (new Set(input.extends).size !== input.extends.length) {
			issues.push(
				issue(
					["extends"],
					"invalid_extends",
					'"extends" lists a reference twice.',
				),
			);
		}
	}
	const { experimental } = input;
	if (
		experimental !== undefined &&
		(!Array.isArray(experimental) ||
			!experimental.every((id) => typeof id === "string") ||
			new Set(experimental).size !== experimental.length)
	) {
		issues.push(
			issue(
				["experimental"],
				"invalid_experimental",
				'"experimental" must be an array of strings, each once: the parts and package entries the project accepts.',
			),
		);
	}
	if (input.output !== undefined) {
		const { output } = input;
		const dir = isObject(output) ? output.dir : undefined;
		if (
			typeof dir !== "string" ||
			dir === "" ||
			isRooted(dir) ||
			/(^|[\\/])\.\.([\\/]|$)/.test(dir)
		) {
			issues.push(
				issue(
					["output", "dir"],
					"invalid_output",
					'"output.dir" must be a relative directory inside the project (no "..").',
				),
			);
		}
	}

	checkLanguages(input.languages, issues);
	const scope = scopeOf(input, extended, issues);
	checkServices(
		input.services,
		(name) => scope.decls.has(name),
		services,
		issues,
	);
	checkSharedCounters(input, scope, issues);
	checkDelivery(input, scope, issues);
	checkIdempotency(input, scope, issues);
	checkAudit(input, scope, issues);
	checkDeliveries(input, scope, issues, (kind, all, over, found) =>
		checkQueueBackends(kind, all, over, queues, found),
	);
	checkMessages(input, scope, issues);
	checkSites(scope, issues);
	checkSchedules(input, scope, issues);
	checkTeams(input, scope, catalog().reservedDeclarationNames, issues);
	checkRetriesInTransactions(scope, issues);
	checkServiceCalls(scope, services, issues);
	checkRemotes(
		input.remotes,
		(name) => scope.decls.has(name),
		input.services,
		issues,
	);
	if (input.provider !== undefined) {
		checkProvider(
			input.provider,
			["provider"],
			providers,
			issues,
			usableProviderKeys(scope),
		);
	}
	const own = [...scope.decls.values()].filter(
		(decl) => decl.via === undefined,
	);
	const checkInline = (value: unknown, path: readonly (string | number)[]) => {
		const fields = parseFields(value, path, issues);
		if (!fields) return undefined;
		checkKeys(fields, path, "inline", issues);
		for (const [key, field] of Object.entries(fields)) {
			checkField(field, [...path, key], scope, "inline", issues);
		}
		return fields;
	};
	checkPresentations(own, scope, issues);
	checkFlags(input, scope, checkInline, issues);
	checkNotifications(input, scope, issues);
	checkRetrieval(own, scope, issues);
	checkContent(own, scope, issues);
	for (const decl of own) {
		switch (decl.kind) {
			case "property":
				checkProperty(decl, scope, issues);
				break;
			case "blueprint":
				if (decl.view !== undefined) {
					checkView(decl, {
						scope,
						issues,
						inline: checkInline,
						importOf: (value, path) => checkImport(value, path, issues),
					});
					break;
				}
				checkFieldsOf(decl, "blueprints", "blueprint", scope, issues);
				break;
			case "record":
				checkRecord(decl, "records", scope, checkInline, issues);
				break;
			case "entity":
				checkRecord(decl, "entities", scope, checkInline, issues);
				break;
			case "environment":
				checkFieldsOf(decl, "environments", "environment", scope, issues);
				break;
			case "repository":
				checkRepository(decl, scope, providers, issues);
				break;
			case "exception":
				checkException(decl, issues);
				break;
			case "useCase":
				checkUseCase(decl, scope, checkInline, issues);
				break;
			case "command":
				checkCommand(decl, scope, checkInline, issues, policyMap);
				checkPartsTransaction(decl, scope, issues);
				break;
			case "output":
				checkOutput(decl, scope, stageMap, issues);
				break;
		}
	}
	checkAccessContext(scope, issues);
	for (const cycle of orderOf(own, scope).cycles) {
		const first = scope.decls.get(cycle[0] as string);
		const collection = first && collectionOfDecl(first);
		issues.push(
			issue(
				collection ? [collection, cycle[0] as string] : [],
				"cycle",
				`Circular reference ${cycle.join(" -> ")}. v1 does not support cycles between declarations (the class types would be circular); break the loop, e.g. store an id instead of the entity.`,
			),
		);
	}
	// The files of the use cases and entities hand-written classes need, and imports of generated files.
	const useCases = useCaseFiles(own, scope);
	issues.push(...useCaseFileIssues(useCases, scope));
	const classes = classFiles(own, scope);
	const files = new Map([...useCases, ...classes]);
	if (!issues.some((i) => i.code === "cycle")) {
		issues.push(
			...classFileIssues(classes, own, scope, fileLayoutOf(own, scope, files)),
		);
	}
	const dir = isObject(input.output) ? input.output.dir : DEFAULT_OUTPUT_DIR;
	if (
		!issues.some((i) => i.code === "invalid_output") &&
		typeof dir === "string"
	) {
		issues.push(...generatedFileIssues(input, files, dir));
	}
	issues.sort(byPathThenCode);
}
