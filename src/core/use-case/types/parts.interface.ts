/**
 * Takes one part of an answer given in parts, already checked by the `parts`
 * of the use case. The next part is asked for once it resolves; what it throws
 * ends the call, which rejects with it.
 *
 * @experimental
 */
export type OnPart = (part: unknown) => void | Promise<void>;
