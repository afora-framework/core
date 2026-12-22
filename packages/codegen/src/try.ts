import { catalog } from "./catalog";
import { everyStepOf } from "./nested-steps";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
/** The names in scope, with the record each is known to hold. */
type BoundNames = Map<string, { readonly record: Decl | undefined }>;

const HANDLER_KEYS = ["on", "when", "as", "steps"];

/** The error the engine throws for a step it cannot run, which no entry of a `catch` is for. */
const ENGINE_ERROR = "InvalidUseCaseStep";

/** What the check of a list of steps gives to that of a `try` in it. */
interface TryReport {
	readonly fail: (
		code: string,
		message: string,
		at: Path,
		meant?: Parameters<typeof issue>[3],
	) => void;
	/** The names in scope at the step, which the check adds to. */
	readonly bound: BoundNames;
	readonly checkCondition: (expression: unknown, at: Path) => void;
	/** Why a name cannot be bound in a nested list, if so. */
	readonly refusedName: (name: unknown) => string | undefined;
	/** Checks a list at `at` in the step, adding to `names`, and gives whether it always returns. */
	readonly checkList: (
		steps: readonly unknown[],
		at: Path,
		names: BoundNames,
	) => boolean;
}

/** Adds to `bound` the names that every one of the `ends` of the lists of a step binds. */
export function bindCommon(
	bound: BoundNames,
	ends: readonly BoundNames[],
): void {
	const [first, ...others] = ends;
	for (const [name, { record }] of [...(first ?? [])]) {
		if (bound.has(name) || !others.every((end) => end.has(name))) continue;
		const same = others.every((end) => end.get(name)?.record === record);
		bound.set(name, { record: same ? record : undefined });
	}
}

/**
 * Checks the lists of a `try` step, each in a scope of its own, and gives
 * whether every way through it returns; `undefined` when they are malformed.
 */
export function checkTry(step: Json, report: TryReport): boolean | undefined {
	const { fail, bound, checkCondition, refusedName, checkList } = report;
	const { try: tried, catch: handlers } = step;
	const invalid = (message: string, at: Path) =>
		fail("invalid_step", message, at);
	if (!Array.isArray(tried) || tried.length === 0) {
		invalid("try must be a list of steps.", ["try"]);
		return undefined;
	}
	if (!Array.isArray(handlers) || handlers.length === 0) {
		invalid(
			'The catch of a try must be a list of { "on"?, "when"?, "as"?, "steps" }.',
			["catch"],
		);
		return undefined;
	}
	const around: BoundNames = new Map(bound);
	const ends: BoundNames[] = step.when === undefined ? [] : [around];
	const names: BoundNames = new Map(around);
	if (!checkList(tried, ["try"], names)) ends.push(names);
	let malformed = false;
	for (const [index, handler] of handlers.entries()) {
		const at = ["catch", index];
		if (!isObject(handler)) {
			invalid(
				'An entry of catch must be { "on"?, "when"?, "as"?, "steps" }.',
				at,
			);
			malformed = true;
			continue;
		}
		const { on, when, as, steps } = handler;
		for (const key of Object.keys(handler)) {
			if (HANDLER_KEYS.includes(key)) continue;
			fail("invalid_step", `An entry of catch has no "${key}".`, [...at, key], {
				name: key,
				among: HANDLER_KEYS,
			});
		}
		if (
			on !== undefined &&
			(!Array.isArray(on) ||
				on.length === 0 ||
				on.some((name) => typeof name !== "string" || name === ""))
		) {
			invalid("on must list the names of the exceptions it is for.", [
				...at,
				"on",
			]);
		} else if (Array.isArray(on) && on.includes(ENGINE_ERROR)) {
			invalid(
				`${ENGINE_ERROR} says that a step is declared wrong, and no catch is for it.`,
				[...at, "on", on.indexOf(ENGINE_ERROR)],
			);
		}
		if (when !== undefined) checkCondition(when, [...at, "when"]);
		if (on === undefined && when === undefined && index < handlers.length - 1) {
			invalid(
				'An entry of catch with no "on" and no "when" is for every error, so it must be the last.',
				at,
			);
		}
		const inner: BoundNames = new Map(around);
		if (as !== undefined) {
			const refused = refusedName(as);
			if (refused !== undefined) {
				fail("invalid_step_name", refused, [...at, "as"]);
			}
			if (typeof as === "string") inner.set(as, { record: undefined });
		}
		if (!Array.isArray(steps)) {
			invalid('An entry of catch needs "steps", a list of steps.', [
				...at,
				"steps",
			]);
			malformed = true;
			continue;
		}
		if (checkList(steps, [...at, "steps"], inner)) continue;
		if (typeof as === "string" && !around.has(as)) inner.delete(as);
		ends.push(inner);
	}
	bindCommon(bound, ends);
	return malformed ? undefined : ends.length === 0;
}

/** The names of what the calls of a use case throw that is neither declared nor exported by the core. */
const OTHER_ERRORS = [
	"UnexpectedError",
	"InvalidUseCaseInput",
	"InvalidUseCaseContext",
	"InvalidUseCaseResponse",
	"Error",
	"AggregateError",
	"EvalError",
	"RangeError",
	"ReferenceError",
	"SyntaxError",
	"TypeError",
	"URIError",
	"AbortError",
	"TimeoutError",
];

/** The exceptions of the packages of afora whose services and providers a use case calls. */
export const PACKAGE_ERRORS = [
	"DynamoDbDuplicateInTenant",
	"DynamoDbLimitExceeded",
	"DynamoDbRetriesExhausted",
	"InvalidBrCode",
	"InvalidMail",
	"InvalidMailOptions",
	"InvalidPaymentDeclaration",
	"InvalidPaymentRequest",
	"InvalidPaymentResponse",
	"InvalidStorageDeclaration",
	"InvalidStorageKey",
	"InvalidStorageRequest",
	"MailRejected",
	"MailTransportFailed",
	"PaymentCapabilityMissing",
	"PaymentCustomerNotFound",
	"PaymentDeclined",
	"PaymentGatewayFailed",
	"PaymentMethodNotSupported",
	"PaymentNotFound",
	"StorageObjectNotFound",
	"StorageTransportFailed",
];

/**
 * `unknown_handled_exception`: a name in the `on` of a `catch` that no
 * exception the spec can tell of has. It is right when code throws it, so it
 * is a warning; misspelt, the entry is for nothing.
 */
export function unknownHandledOf(scope: Scope): SpecIssue[] {
	const declared = [...scope.decls.values()]
		.filter(({ kind }) => kind === "exception")
		.map(({ name }) => name);
	const known = [
		...declared,
		...catalog().coreExceptions,
		...OTHER_ERRORS,
		...PACKAGE_ERRORS,
	];
	return [...scope.decls.values()]
		.filter(({ kind, via }) => kind === "useCase" && via === undefined)
		.flatMap(({ name: useCase, spec }) =>
			everyStepOf(spec.implementation).flatMap(({ step, path }) =>
				(Array.isArray(step.try) && Array.isArray(step.catch)
					? step.catch
					: []
				).flatMap((handler, index) =>
					(isObject(handler) && Array.isArray(handler.on)
						? handler.on
						: []
					).flatMap((name, at) =>
						typeof name !== "string" || known.includes(name)
							? []
							: [
									issue(
										[
											"useCases",
											useCase,
											"implementation",
											...path,
											"catch",
											index,
											"on",
											at,
										],
										"unknown_handled_exception",
										`No exception of the spec, of the core or of a package of afora is named "${name}", so this entry may be for nothing. If code of yours throws it, declare it in "exceptions".`,
										{ name, among: known },
									),
								],
					),
				),
			),
		);
}
