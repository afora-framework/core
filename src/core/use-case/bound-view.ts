const views = new WeakMap<object, object>();

/** Keeps `view`, the repository as its own methods see it in a use case, for `bound`, what the use case gets of it. */
export function keepBoundView(bound: object, view: object): void {
	views.set(bound, view);
}

/**
 * The repository a use case got as `bound`, in its call: with the provider
 * and the tenant of that call.
 */
export function boundViewOf(bound: object): object {
	return views.get(bound) ?? bound;
}
