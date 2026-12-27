const NOTES = new WeakMap<object, string>();

/**
 * Keeps `note` for the `lastError` of the delivery that fails with `error`,
 * after its message. The message goes to the log as well; the note does not.
 * @internal
 */
export function noteForLastError<Failure extends object>(
	error: Failure,
	note: string,
): Failure {
	if (note !== "") NOTES.set(error, note);
	return error;
}

/** What `noteForLastError` kept for `error`. @internal */
export const lastErrorNoteOf = (error: unknown): string | undefined =>
	typeof error === "object" && error !== null ? NOTES.get(error) : undefined;
