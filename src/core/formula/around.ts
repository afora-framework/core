import { isPlain } from "../use-case/steps/references";
import type { AccessDeclaration } from "../use-case/types/access.interface";
import type { AnyUseCaseClass } from "../use-case/use-case";
import { InvalidFormula } from "./exceptions";
import type {
	FormulaHookDescriptor,
	FormulaHookFunction,
	FormulaKeeps,
	FormulaReplacementDescriptor,
	FormulaReplacing,
} from "./types/formula.interface";

type Refuse = (reason: string) => never;

/** A replacement of a part, read. @internal */
export interface ReadReplacement {
	readonly use: AnyUseCaseClass | FormulaReplacing | string;
	/** Who may call it, when it is not who may call the part. */
	readonly access?: AccessDeclaration;
	/** What else of it is not as in the part. */
	readonly differs: readonly string[];
}

/** A hook of a part, read. @internal */
export interface ReadHook {
	readonly use: AnyUseCaseClass | FormulaHookFunction | string;
	/** The sensitive keys it is given, each with why. */
	readonly sensitive: Readonly<Record<string, string>>;
}

/** What an entry says of the use cases of its formula, by name. @internal */
export interface AroundParts {
	readonly replace: Readonly<Record<string, ReadReplacement>>;
	readonly before: Readonly<Record<string, ReadHook>>;
	readonly after: Readonly<Record<string, ReadHook>>;
}

/** What a replacement may declare to be other than in the part, besides its access. */
const REPLACEMENT_DIFFERENCES = [
	"route",
	"input",
	"response",
	"context",
	"errors",
	"idempotent",
	"limits",
	"owner",
	"scope",
	"options",
] as const;

/** Whether `value` is a use case class, asked without the module that makes them. @internal */
export const isUseCaseLike = (value: unknown): value is AnyUseCaseClass =>
	typeof value === "function" &&
	typeof (value as { readonly useCaseName?: unknown }).useCaseName === "string";

const isReason = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "";

/** `value` as `{ use, ...more }`, whatever its form, with no other key than `keys`. */
function writtenAs(
	value: unknown,
	keys: readonly string[],
	refuse: Refuse,
): Readonly<Record<string, unknown>> {
	const given = isPlain(value) ? value : { use: value };
	const stray = Object.keys(given).find((key) => !keys.includes(key));
	if (stray !== undefined) refuse(`takes ${keys.join(", ")}, not "${stray}"`);
	const { use } = given;
	if (typeof use !== "function" && (typeof use !== "string" || use === "")) {
		refuse(
			"must be a use case, a function, or the name resourceOf has it by in useCases",
		);
	}
	return given;
}

function replacementOf(value: unknown, refuse: Refuse): ReadReplacement {
	const {
		use,
		access,
		differs = [],
	} = writtenAs(value, ["use", "access", "differs"], refuse);
	if (access !== undefined && !isPlain(access)) {
		refuse("takes the access of the use case that replaces it as an object");
	}
	const known: readonly unknown[] = REPLACEMENT_DIFFERENCES;
	if (!Array.isArray(differs)) refuse("takes differs as a list");
	for (const name of differs as readonly unknown[]) {
		if (name === "access") {
			refuse("says who may call it with access: { ... }, not in differs");
		}
		if (!known.includes(name)) {
			refuse(
				`has "${String(name)}" in differs, which takes ${known.join(", ")}`,
			);
		}
	}
	return Object.freeze({
		use: use as ReadReplacement["use"],
		...(access === undefined ? {} : { access: access as AccessDeclaration }),
		differs: Object.freeze([...new Set(differs as readonly string[])]),
	});
}

function hookOf(value: unknown, refuse: Refuse): ReadHook {
	const { use, sensitive = {} } = writtenAs(
		value,
		["use", "sensitive"],
		refuse,
	);
	if (!isPlain(sensitive) || !Object.values(sensitive).every(isReason)) {
		refuse("takes sensitive as an object: a key -> why the hook reads it");
	}
	return Object.freeze({
		use: use as ReadHook["use"],
		sensitive: Object.freeze({ ...(sensitive as Record<string, string>) }),
	});
}

/**
 * What the entry `cut` of the formula `formula` puts in the place of its use
 * cases, or around them. @internal
 */
export function aroundOf(
	formula: string,
	cut: Readonly<Record<string, unknown>>,
	invalid: Refuse,
): AroundParts {
	const read = <Value>(
		key: keyof AroundParts,
		each: (value: unknown, refuse: Refuse) => Value,
	): Readonly<Record<string, Value>> => {
		const given = cut[key];
		if (given === undefined) return Object.freeze({});
		if (!isPlain(given)) {
			invalid(
				`${key} of "${formula}" must be an object: a use case of the formula -> what goes there`,
			);
		}
		return Object.freeze(
			Object.fromEntries(
				Object.entries(given as object).map(([part, value]) => [
					part,
					each(value, (reason) =>
						invalid(`${key}.${part} of "${formula}" ${reason}`),
					),
				]),
			),
		);
	};
	return Object.freeze({
		replace: read<ReadReplacement>("replace", replacementOf),
		before: read<ReadHook>("before", hookOf),
		after: read<ReadHook>("after", hookOf),
	});
}

/**
 * Refuses what `around` says of a part that is not a use case of the formula,
 * that `without` leaves out, that the formula protects, or that it both
 * replaces and has a hook around. @internal
 */
export function checkAround(
	formula: string,
	{ replace, before, after }: AroundParts,
	useCases: readonly string[],
	without: readonly string[],
	/** Why each part that cannot be replaced cannot. */
	reasons: Readonly<Record<string, string>>,
	invalid: Refuse,
): void {
	for (const [key, held] of Object.entries({ replace, before, after })) {
		for (const part of Object.keys(held)) {
			if (!useCases.includes(part)) {
				invalid(
					`${key} names "${part}", which is not a use case of the formula "${formula}"${useCases.length === 0 ? "" : ` (${useCases.join(", ")})`}: only a use case can be replaced, or have something run around it`,
				);
			}
			if (without.includes(part)) {
				invalid(
					`${key} names "${part}" of the formula "${formula}", which without leaves out: say one of the two`,
				);
			}
			if (key === "replace") {
				if (Object.hasOwn(reasons, part)) {
					invalid(
						`the formula "${formula}" does not let its part "${part}" be replaced: ${reasons[part]}. Use before or after to run something around it`,
					);
				}
			} else if (Object.hasOwn(replace, part)) {
				invalid(
					`${key} names "${part}" of the formula "${formula}", which replace puts another use case in the place of: do it in that one`,
				);
			}
		}
	}
}

/**
 * What `keeps` of a formula says: the parts `without` cannot leave out, and
 * why each that cannot be replaced cannot. `invalid` refuses it. @internal
 */
export function readKeeps(
	keeps: unknown,
	invalid: Refuse,
): {
	readonly kept: readonly string[];
	readonly reasons: Readonly<Record<string, string>>;
} {
	if (Array.isArray(keeps)) {
		if (keeps.some((part) => typeof part !== "string" || part === "")) {
			invalid("keeps must be a list of names of its parts");
		}
		return {
			kept: Object.freeze([...keeps]),
			reasons: Object.freeze(
				Object.fromEntries(keeps.map((part) => [part, "the formula needs it"])),
			),
		};
	}
	if (!isPlain(keeps)) {
		return invalid(
			"keeps must be a list of names of its parts, or an object: a part -> why it cannot be replaced",
		);
	}
	const kept: string[] = [];
	const reasons: Record<string, string> = {};
	for (const [part, said] of Object.entries(keeps)) {
		const { reason, omittable, ...rest } = isPlain(said)
			? said
			: { reason: said };
		if (
			!isReason(reason) ||
			(omittable !== undefined && typeof omittable !== "boolean") ||
			Object.keys(rest).length > 0
		) {
			invalid(
				`keeps.${part} must say why the part cannot be replaced: a text, or { reason, omittable: true } for one that without may leave out`,
			);
		}
		if (omittable !== true) kept.push(part);
		reasons[part] = (reason as string).replace(/\.$/, "");
	}
	return { kept: Object.freeze(kept), reasons: Object.freeze(reasons) };
}

/** `keeps` in its shortest form, as data tells it. @internal */
export const keepsData = ({
	keeps,
	protects,
}: {
	readonly keeps: readonly string[];
	readonly protects?: Readonly<Record<string, string>>;
}): FormulaKeeps =>
	protects === undefined
		? [...keeps]
		: Object.fromEntries(
				Object.entries(protects).map(([part, reason]) => [
					part,
					keeps.includes(part) ? reason : { reason, omittable: true as const },
				]),
			);

const nameOf = (use: unknown): string =>
	typeof use === "string"
		? use
		: isUseCaseLike(use)
			? use.useCaseName
			: (use as { readonly name: string }).name || "function";

/** `replacement` as an entity describes it. @internal */
export const describeReplacement = ({
	use,
	access,
	differs,
}: ReadReplacement): FormulaReplacementDescriptor =>
	Object.freeze({
		use: nameOf(use),
		...(typeof use === "string" ? {} : { code: true as const }),
		...(access === undefined ? {} : { access }),
		...(differs.length === 0 ? {} : { differs }),
	});

/** `hook` as an entity describes it. @internal */
export const describeHook = ({
	use,
	sensitive,
}: ReadHook): FormulaHookDescriptor =>
	Object.freeze({
		use: nameOf(use),
		// A use case has a name in the application, which a spec can say.
		...(typeof use === "string" || isUseCaseLike(use)
			? {}
			: { code: true as const }),
		...(Object.keys(sensitive).length === 0 ? {} : { sensitive }),
	});

/** `{ [key]: each of held described }`, and nothing for none. @internal */
export const describedAround = <Key extends string, Held, Described>(
	key: Key,
	held: Readonly<Record<string, Held>>,
	describe: (value: Held) => Described,
): { readonly [Name in Key]?: Readonly<Record<string, Described>> } =>
	(Object.keys(held).length === 0
		? {}
		: {
				[key]: Object.freeze(
					Object.fromEntries(
						Object.entries(held).map(([part, value]) => [
							part,
							describe(value),
						]),
					),
				),
			}) as never;

/**
 * The class or the function of `use`: itself, or what `useCases` of the
 * resource has by its name. @internal
 */
export function resolvedUse<Use>(
	use: Use | string,
	at: string,
	useCases: Readonly<Record<string, unknown>>,
	source: string,
): Use {
	if (typeof use !== "string") return use;
	const found = Object.hasOwn(useCases, use) ? useCases[use] : undefined;
	if (typeof found === "function") return found as Use;
	throw new InvalidFormula({
		source,
		details: {
			reason: `${at} names "${use}", which the resource does not have: give it to resourceOf, as useCases: { ${/^[A-Za-z_$][\w$]*$/.test(use) ? use : JSON.stringify(use)}: ... }`,
		},
	});
}
