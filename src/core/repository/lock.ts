import type { IRepositoryProvider } from "./types/repository.interface";

/** The provider (that of a transaction) each entity a locked read gave was read through. */
const heldBy = new WeakMap<object, IRepositoryProvider>();

/** Notes that `entity` was read, and its row held, through `provider`. */
export function markHeld(entity: object, provider: IRepositoryProvider): void {
	heldBy.set(entity, provider);
}

/** Whether a locked read of one of `providers`, those of a call, gave `entity`. */
export function isHeld(
	entity: object,
	providers: Iterable<IRepositoryProvider>,
): boolean {
	const provider = heldBy.get(entity);
	return provider !== undefined && [...providers].includes(provider);
}
