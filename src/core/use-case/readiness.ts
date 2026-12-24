/**
 * What a readiness check asks: the providers an application declares. The
 * application gives it to the class of each readiness use case it binds,
 * under a symbol, so the core knows nothing of the use case and the use case
 * nothing of the application.
 */
const ReadinessKey = Symbol("afora.use-case.readiness");
const AsksReadinessKey = Symbol("afora.use-case.asks-readiness");

/**
 * The names of what did not answer within `timeoutMs`; empty when everything
 * did. Never an error, an address or a credential.
 */
export type ReadinessProbe = (timeoutMs: number) => Promise<readonly string[]>;

/** Marks `UseCase` as one that asks for the probe of its application. @internal */
export function setAsksReadiness(UseCase: object): void {
	Object.defineProperty(UseCase, AsksReadinessKey, { value: true });
}

/** Whether `UseCase` asks for the probe of its application. @internal */
export const asksReadiness = (UseCase: object): boolean =>
	(UseCase as { readonly [AsksReadinessKey]?: true })[AsksReadinessKey] ===
	true;

/** Gives `UseCase`, a class an application bound, its probe. @internal */
export function setReadinessProbe(
	UseCase: object,
	probe: ReadinessProbe,
): void {
	Object.defineProperty(UseCase, ReadinessKey, { value: probe });
}

/** The probe of the application that bound `UseCase`, if one did. @internal */
export const readinessProbeOf = (UseCase: object): ReadinessProbe | undefined =>
	(UseCase as { readonly [ReadinessKey]?: ReadinessProbe })[ReadinessKey];

/** What made a use case that answers a platform: its kind and, of readiness, the time limit. */
export interface ProbeOrigin {
	readonly kind: "health" | "ready";
	readonly timeoutMs?: number;
}

const ProbeKey = Symbol("afora.use-case.probe");

/** Says `UseCase` is the probe `origin` tells of. @internal */
export function setProbe(UseCase: object, origin: ProbeOrigin): void {
	const { execute } = (UseCase as { readonly prototype: { execute: unknown } })
		.prototype;
	Object.defineProperty(UseCase, ProbeKey, { value: { origin, execute } });
}

/**
 * The probe `UseCase` is, if it is one: not a class that extends one and
 * writes its own `execute`. @internal
 */
export function probeOf(UseCase: object): ProbeOrigin | undefined {
	const made = (
		UseCase as {
			readonly [ProbeKey]?: { origin: ProbeOrigin; execute: unknown };
		}
	)[ProbeKey];
	return made !== undefined &&
		(UseCase as { readonly prototype: { execute: unknown } }).prototype
			.execute === made.execute
		? made.origin
		: undefined;
}
