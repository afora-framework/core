import { Kind } from "../symbols/kind";

/** The delivery a use case runs for: the same `id` on every attempt. */
export interface CurrentDeliveryInfo {
	/** What to deduplicate an effect on: it does not change between attempts. */
	readonly id: string;
	/** 1 on the first. */
	readonly attempt: number;
}

/** The type of {@link CurrentDelivery}. */
export interface CurrentDeliveryDeclaration {
	readonly [Kind]: "current-delivery";
}

/**
 * The dependency that tells a use case which delivery it runs for:
 * `dependencies: { delivery: CurrentDelivery }` makes
 * `this.dependencies.delivery` a {@link CurrentDeliveryInfo}, or `undefined`
 * when it was not called by the engine of `app.deliveries`.
 */
export const CurrentDelivery: CurrentDeliveryDeclaration = Object.freeze({
	[Kind]: "current-delivery" as const,
});

/** Whether `value` is {@link CurrentDelivery}. @internal */
export function isCurrentDeliveryDeclaration(
	value: unknown,
): value is CurrentDeliveryDeclaration {
	return value === CurrentDelivery;
}

/** Whether `value` can stand for a delivery (an override in `execute`). @internal */
export function isCurrentDeliveryInfo(
	value: unknown,
): value is CurrentDeliveryInfo {
	if (typeof value !== "object" || value === null) return false;
	const { id, attempt } = value as Record<string, unknown>;
	return (
		typeof id === "string" &&
		id !== "" &&
		Number.isSafeInteger(attempt) &&
		(attempt as number) >= 1
	);
}
