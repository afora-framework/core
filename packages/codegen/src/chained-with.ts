import * as core from "@afora/core";
import { Demo } from "@afora/core/adapters";
import { stdProperty } from "./catalog";

interface Refinable {
	readonly type: object;
	with(options: object): Refinable;
}

const demoOf = (Property: Refinable): unknown =>
	(Property.type as { readonly [Demo]?: unknown })[Demo];

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);

/**
 * The one `with` of the chain `.with(inner).with(options)` of the Std property
 * `type`. A `default` of `inner` that the new options reject is no longer the
 * demo value: written with them it would be kept as given, so it is left out,
 * or replaced by the demo value of the chain when nothing else gives it.
 */
export function chainedWith(
	type: string,
	inner: Readonly<Record<string, unknown>> | undefined,
	options: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...inner, ...options };
	const info = stdProperty(type);
	if (!info || inner?.default === undefined || options.default !== undefined) {
		return merged;
	}
	const Std = (core as unknown as Record<string, Refinable>)[
		info.export
	] as Refinable;
	const demo = demoOf(Std.with(inner).with(options));
	if (same(demo, inner.default)) return merged;
	delete merged.default;
	if (!same(demoOf(Std.with(merged)), demo)) merged.default = demo;
	return merged;
}
