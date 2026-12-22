import { isView } from "../../view/definition";
import type { AnyView } from "../../view/types/view.interface";
import type { ExpressionPath } from "./expression";
import { isPlain } from "./references";

/** `{ view, of }` in a `return`: the view of the value `of` references, or of each item of a list. */
interface ViewValue {
	readonly view: AnyView;
	readonly of: string;
}

/** Whether `value` applies a view; an object whose `view` is not one is a mapping like any other. */
const isViewValue = (value: unknown): value is ViewValue =>
	isPlain(value) && isView(value.view);

/**
 * `value`, of a `return`, with what `change` gives for each view it applies,
 * at any depth; what holds none is given back as it is.
 */
function mapViews(
	value: unknown,
	change: (applied: ViewValue, path: ExpressionPath) => unknown,
	path: ExpressionPath = [],
): unknown {
	if (isViewValue(value)) return change(value, path);
	if (Array.isArray(value)) {
		const items = value.map((item, at) =>
			mapViews(item, change, [...path, at]),
		);
		return items.some((item, at) => item !== value[at]) ? items : value;
	}
	if (!isPlain(value)) return value;
	const entries = Object.entries(value).map(
		([key, item]) => [key, mapViews(item, change, [...path, key])] as const,
	);
	return entries.some(([key, item]) => item !== value[key])
		? Object.fromEntries(entries)
		: value;
}

/** `value` with the reference of each view in its place: what is checked as any other value. */
export const withoutViews = (
	value: unknown,
	fail: (reason: string, path: ExpressionPath) => never,
): unknown =>
	mapViews(value, (applied, path) => {
		const { of } = applied;
		if (
			Object.keys(applied).length !== 2 ||
			typeof of !== "string" ||
			!of.startsWith("$")
		) {
			return fail("A view takes { view, of }, with of a reference.", path);
		}
		return of;
	});

/** The views applied in `value`, of a `return`. */
export function viewsIn(value: unknown): readonly AnyView[] {
	const found: AnyView[] = [];
	mapViews(value, ({ view }) => found.push(view));
	return found;
}

/** `value` as `describe()` gives it: each view by its name. */
export const describeViews = (
	value: unknown,
	nameOf: (view: AnyView) => unknown,
): unknown => mapViews(value, ({ view, of }) => ({ view: nameOf(view), of }));

/** The value a `return` gives, its views made. */
export function returnedValue(
	raw: unknown,
	value: (raw: unknown) => unknown,
): unknown {
	if (isViewValue(raw)) return raw.view.present(value(raw.of));
	// Without a view in it, it is a value like that of any step.
	if (mapViews(raw, () => undefined) === raw) return value(raw);
	if (Array.isArray(raw)) return raw.map((item) => returnedValue(item, value));
	return Object.fromEntries(
		Object.entries(raw as object).map(([key, item]) => [
			key,
			returnedValue(item, value),
		]),
	);
}
