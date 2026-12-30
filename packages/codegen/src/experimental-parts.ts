/**
 * The experimental parts of afora a spec uses, which `check` warns about until
 * `experimental` lists them. Levels come from `packages/maturity.json`, by way
 * of the generated `maturity-data.ts`.
 */
import { MATURITY_ENTRIES, MATURITY_PARTS } from "./maturity-data";
import { everyStepOf } from "./nested-steps";
import { serviceCallOf } from "./service-step";
import type { CodegenOptions, ResolvedSpec, SpecIssue } from "./spec/types";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
/** Where a spec uses something: the path of one use, the first being told. */
type Found = Path | undefined;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The declarations of a section, with where each is. */
const declared = (spec: Json, section: string): [Json, Path][] => {
	const held = spec[section];
	if (!isObject(held)) return [];
	return Object.entries(held).flatMap(([name, value]) =>
		isObject(value) ? [[value, [section, name]] as [Json, Path]] : [],
	);
};

/** The first declaration of `section` for which `where` gives a path, from it. */
const inSection =
	(section: string, where: (value: Json) => Found) =>
	(spec: Json): Found => {
		for (const [value, path] of declared(spec, section)) {
			const at = where(value);
			if (at) return [...path, ...at];
		}
		return undefined;
	};

const firstOf =
	(...detectors: ((spec: Json) => Found)[]) =>
	(spec: Json): Found => {
		for (const detector of detectors) {
			const at = detector(spec);
			if (at) return at;
		}
		return undefined;
	};

const topKey =
	(...keys: string[]) =>
	(spec: Json): Found => {
		const key = keys.find((each) => spec[each] !== undefined);
		return key === undefined ? undefined : [key];
	};

const keyOf =
	(...keys: string[]) =>
	(value: Json): Found => {
		const key = keys.find((each) => value[each] !== undefined);
		return key === undefined ? undefined : [key];
	};

/** A standard use case with one of these names, or with one of these options. */
const standard = (
	names: readonly string[],
	options: Readonly<Record<string, readonly string[]>> = {},
) =>
	inSection("useCases", (useCase) => {
		const { generic } = useCase;
		if (typeof generic !== "string") return undefined;
		if (names.includes(generic)) return ["generic"];
		const given = isObject(useCase.options) ? useCase.options : {};
		const key = (options[generic] ?? []).find(
			(each) => given[each] !== undefined,
		);
		return key === undefined ? undefined : ["options", key];
	});

/** The stages of the pipes of the outputs, with where each is. */
const stagesOf = (spec: Json): [Json, Path][] =>
	declared(spec, "outputs").flatMap(([output, path]) =>
		(Array.isArray(output.pipe) ? output.pipe : []).flatMap((stage, index) =>
			isObject(stage)
				? [[stage, [...path, "pipe", index]] as [Json, Path]]
				: [],
		),
	);

const stage =
	(where: (name: unknown, options: Json) => Found) =>
	(spec: Json): Found => {
		for (const [entry, path] of stagesOf(spec)) {
			const at = where(
				entry.sink ?? entry.transform,
				isObject(entry.options) ? entry.options : {},
			);
			if (at) return [...path, ...at];
		}
		return undefined;
	};

/** Step kinds that are experimental as a whole. */
const NEW_STEPS = [
	"cases",
	"each",
	"try",
	"service",
	"increment",
	"patch",
	"patchMany",
	"incrementMany",
	"deleteMany",
] as const;

/** Whether a value holds an `{ "expr": ... }` or `"$now"` at any depth, literals aside. */
function computes(value: unknown, depth = 0): boolean {
	if (value === "$now") return true;
	if (depth > 32 || typeof value !== "object" || value === null) return false;
	if (!Array.isArray(value)) {
		if (Object.hasOwn(value, "literal")) return false;
		if (Object.hasOwn(value, "expr")) return true;
	}
	return Object.values(value).some((each) => computes(each, depth + 1));
}

const newStep = (step: Json): boolean =>
	["when", "catch", "retry", ...NEW_STEPS].some((key) =>
		Object.hasOwn(step, key),
	) ||
	// `ensure` with an expression in place of a kind
	isObject(step.ensure) ||
	(typeof step.find === "string" &&
		(step.include !== undefined || /\.(search|aggregate)$/.test(step.find))) ||
	computes(step);

const TEAM = [
	"teamCreate",
	"teamInvite",
	"teamInviteSend",
	"teamInvitations",
	"teamJoin",
	"teamRole",
	"teamRemove",
];

const ACCOUNT = [
	"sessionList",
	"sessionRevoke",
	"sessionRevokeAll",
	"loginVerify",
	"totpStart",
	"totpConfirm",
	"totpStop",
	"totpRecovery",
	"emailLinkStart",
	"emailLinkSend",
	"emailLinkFinish",
	"oauthStart",
	"oauthCallback",
	"oauthLinkStart",
	"oauthLink",
	"passwordResetStart",
	"passwordResetSend",
	"passwordResetFinish",
	"emailVerifyStart",
	"emailVerifySend",
	"emailVerifyFinish",
	"changeEmail",
	"apiKeyCreate",
	"apiKeyRevoke",
];

const access = (key: string) =>
	inSection("useCases", (useCase) =>
		isObject(useCase.access) && useCase.access[key] !== undefined
			? ["access", key]
			: undefined,
	);

/** An entity or a record with one of these plugins. */
const plugin = (...names: string[]) =>
	firstOf(
		...["entities", "records"].map((section) =>
			inSection(section, (value) => {
				const listed = Array.isArray(value.plugins) ? value.plugins : [];
				const index = listed.findIndex((each) =>
					names.includes(isObject(each) ? String(each.use) : String(each)),
				);
				return index === -1 ? undefined : ["plugins", index];
			}),
		),
	);

/**
 * A step that calls `uploadUrl` or `stat` of an `s3Storage`: experimental,
 * though the entry it comes from is stable.
 */
const storageUploads = (spec: Json, services: Json): Found =>
	inSection("useCases", (useCase) => {
		const dependencies = isObject(useCase.dependencies)
			? useCase.dependencies
			: {};
		const found = everyStepOf(useCase.implementation).find(({ step }) => {
			const [key, method] = serviceCallOf(step.service) ?? [];
			if (method !== "uploadUrl" && method !== "stat") return false;
			const service = services[String(dependencies[key as string] ?? key)];
			return isObject(service) && service.use === "s3Storage";
		});
		return found && ["implementation", ...found.path, "service"];
	})(spec);

/**
 * What finds each part of `maturity.json` in a spec, by the id of the part.
 * `services` are those of the spec and of what it extends.
 */
export const PART_DETECTORS: Readonly<
	Record<string, (spec: Json, services: Json) => Found>
> = {
	"storage-uploads": storageUploads,
	delivery: topKey("delivery"),
	queues: topKey("queues"),
	"on-restore": inSection("entities", ({ events }) =>
		isObject(events) && events.onRestore !== undefined
			? ["events", "onRestore"]
			: undefined,
	),
	messages: stage((name) => (name === "messages" ? [] : undefined)),
	jobs: topKey("jobs"),
	schedules: topKey("schedules"),
	subscriptions: topKey("subscriptions"),
	idempotency: topKey("idempotency"),
	audit: firstOf(topKey("audit"), standard(["auditOf", "auditLog"])),
	teams: firstOf(
		topKey("teams"),
		standard(TEAM),
		plugin("teamMember", "teamInvitation"),
	),
	flags: firstOf(
		topKey("flags"),
		access("flag"),
		inSection("useCases", keyOf("flags")),
	),
	notifications: topKey("notifications", "notificationChannels", "recipients"),
	languages: topKey("languages"),
	formulas: inSection("entities", (entity) =>
		Array.isArray(entity.formulas) && entity.formulas.length > 0
			? ["formulas"]
			: undefined,
	),
	resources: inSection("commands", keyOf("resources")),
	views: firstOf(
		topKey("views"),
		...["entities", "blueprints", "records", "useCases"].map((section) =>
			inSection(section, keyOf("presentation")),
		),
	),
	encrypted: inSection("entities", keyOf("encrypted", "acceptPlain")),
	limits: inSection("useCases", keyOf("limits")),
	live: inSection("useCases", keyOf("live")),
	parts: inSection("useCases", keyOf("parts")),
	steps: firstOf(
		inSection("useCases", (useCase) => {
			const found = everyStepOf(useCase.implementation).find(({ step }) =>
				newStep(step),
			);
			return found && ["implementation", ...found.path];
		}),
		// the methods a service declares, for its `service` steps
		inSection("services", keyOf("methods")),
	),
	account: firstOf(
		standard(ACCOUNT, {
			login: ["attempts", "verified", "device", "factors"],
			register: ["verify"],
			changePassword: ["sessions", "identities", "attempts"],
		}),
		access("verified"),
		access("secondFactor"),
		plugin(
			"verifiable",
			"emailLink",
			"accountLink",
			"secondFactor",
			"apiKey",
			"sessionDevice",
			"identity",
		),
	),
	search: firstOf(
		inSection("repositories", ({ indexes }) => {
			const found = Object.entries(isObject(indexes) ? indexes : {}).find(
				([, index]) => isObject(index) && index.search !== undefined,
			);
			return found && ["indexes", found[0], "search"];
		}),
		standard(["search"]),
	),
	report: standard(["report"]),
	transfer: standard([
		"export",
		"exportRun",
		"import",
		"importRun",
		"transferStatus",
	]),
	feeds: stage((name, options) => {
		if (name === "sitemap" || name === "feed") return [];
		const key = ["sitemap", "feed"].find((each) => options[each] !== undefined);
		return key === undefined ? undefined : ["options", key];
	}),
	"real-time": stage((name, options) => {
		if (name === "sse") return [];
		return options.live ? ["options", "live"] : undefined;
	}),
	// `auth.jwt` is stable: only these of `auth` are not
	"sink-auth": stage((_, { auth }) => {
		const key = ["check", "apiKey", "team", "verified"].find(
			(each) => isObject(auth) && auth[each] !== undefined,
		);
		return key === undefined ? undefined : ["options", "auth", key];
	}),
	"no-store": inSection("useCases", (useCase) =>
		isObject(useCase.route) && useCase.route.cache === "no-store"
			? ["route", "cache"]
			: undefined,
	),
};

/** The names a spec takes from a catalog, with the catalog and where. */
function* catalogUses(
	spec: Json,
): Generator<[keyof CodegenOptions, unknown, Path]> {
	for (const [service, path] of declared(spec, "services")) {
		yield ["services", service.use, path];
	}
	if (isObject(spec.provider)) {
		yield ["providers", spec.provider.use, ["provider"]];
	}
	for (const [provider, path] of declared(spec, "providers")) {
		yield ["providers", provider.use, path];
	}
	for (const [repository, path] of declared(spec, "repositories")) {
		if (isObject(repository.provider)) {
			yield ["providers", repository.provider.use, [...path, "provider"]];
		}
	}
	for (const [queue, path] of declared(spec, "queues")) {
		if (isObject(queue.backend)) {
			yield ["queues", queue.backend.use, [...path, "backend"]];
		}
	}
	for (const [entry, path] of stagesOf(spec)) {
		yield ["stages", entry.sink ?? entry.transform, path];
	}
	for (const [command, path] of declared(spec, "commands")) {
		if (isObject(command.events)) {
			yield ["policies", command.events.policy, [...path, "events"]];
		}
	}
	for (const [entity, path] of declared(spec, "entities")) {
		const formulas = Array.isArray(entity.formulas) ? entity.formulas : [];
		for (const [index, formula] of formulas.entries()) {
			const name = isObject(formula) ? formula.use : formula;
			yield ["formulas", name, [...path, "formulas", index]];
		}
	}
}

/** The specs extended, at any depth; their outputs are not inherited. */
function extendedSpecs(
	extended: Readonly<Record<string, ResolvedSpec>>,
	seen = new Set<ResolvedSpec>(),
): [Json, Path][] {
	return Object.entries(extended).flatMap(([ref, resolved]) => {
		if (seen.has(resolved)) return [];
		seen.add(resolved);
		const { outputs: _, ...spec } = resolved.spec as unknown as Json;
		return [
			[spec, ["extends", ref]] as [Json, Path],
			...extendedSpecs(resolved.extends ?? {}, seen),
		];
	});
}

/**
 * One warning for each experimental part, and each experimental package entry,
 * that the spec or what it extends uses and `experimental` of the spec does
 * not list. Never throws.
 */
export function experimentalPartsOf(
	input: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
	options: CodegenOptions,
): SpecIssue[] {
	const found = new Map<string, { path: Path; next: number | null }>();
	const add = (id: string, path: Path, next: number | null) => {
		if (!found.has(id)) found.set(id, { path, next });
	};
	try {
		if (!isObject(input)) return [];
		const specs: [Json, Path][] = [[input, []], ...extendedSpecs(extended)];
		const services: Json = Object.assign(
			{},
			...specs.map(([spec]) => spec.services).reverse(),
		);
		for (const [id, part] of Object.entries(MATURITY_PARTS)) {
			if (part.level !== "experimental") continue;
			for (const [spec, within] of specs) {
				const at = PART_DETECTORS[id]?.(spec, services);
				if (at) add(id, [...within, ...at], part.next);
			}
		}
		for (const [spec, within] of specs) {
			for (const [kind, name, path] of catalogUses(spec)) {
				const catalog = options[kind] as
					| readonly { readonly name: string; readonly module?: string }[]
					| undefined;
				const module = catalog?.find((each) => each.name === name)?.module;
				if (module === undefined || !Object.hasOwn(MATURITY_ENTRIES, module)) {
					continue;
				}
				const entry = MATURITY_ENTRIES[module];
				const level = entry?.catalog?.[name as string] ?? entry?.level;
				if (level === "experimental") {
					add(module, [...within, ...path], entry?.next ?? null);
				}
			}
		}
		const listed = Array.isArray(input.experimental) ? input.experimental : [];
		for (const id of listed) found.delete(id as string);
	} catch {
		// A spec that is not valid is told by its issues.
	}
	return [...found].map(([id, { path, next }]) => ({
		path,
		code: "experimental_part",
		message: `"${id}" is experimental: it may change in any release${next === null ? "" : ` (#${next})`}. List it in "experimental" to acknowledge it.`,
	}));
}
