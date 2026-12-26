import type { Principal } from "../../use-case/types/access.interface";
import type { OperationDescriptor } from "./output.interface";

/** Who asked for a stream, as the sink authenticated them. */
export interface StreamCaller {
	/** `null` for a stream that is public, when nobody is known to ask. */
	readonly principal: Principal | null;
	/**
	 * The milliseconds the credentials still hold, when they are a token of
	 * `auth.jwt` or a key of `auth.apiKey` that ends.
	 */
	readonly expiresIn?: number;
}

/** A request for a stream, already let in by the `access` of its operation. */
export interface StreamRequest {
	/** The value of a header, by its name in lower case. */
	header(name: string): string | undefined;
	/** Every value the query has for `name`, in order. */
	query(name: string): readonly string[];
	readonly caller: StreamCaller;
	/**
	 * Who the same credentials say now, for a stream that stays open: the
	 * sink authenticates them again, with `auth.check` and the rest, and asks
	 * the `access` again. Rejects when they no longer hold.
	 */
	again(): Promise<StreamCaller>;
}

/**
 * A route that answers with a stream, which a stage of an output adds to the
 * sink that serves it over HTTP: `GET {path}`.
 */
export interface StageStream {
	/** `basePath` is not added. No parameters. */
	readonly path: string;
	/**
	 * What describes the route to an authenticator, to the problems (`errors`)
	 * and to the document. Its `access` is checked before `open`; its `invoke`
	 * is not called.
	 */
	readonly operation: OperationDescriptor;
	/** The status of each exception `open` rejects with, by name; those of the output come first. */
	readonly statuses?: Readonly<Record<string, number>>;
	/** The names of the query, each of which may be repeated, for the document. */
	readonly query?: Readonly<
		Record<
			string,
			{ readonly description: string; readonly required?: boolean }
		>
	>;
	/**
	 * The bytes of the answer, a `text/event-stream`. A rejection is a problem
	 * and no stream. A client that goes away cancels the stream.
	 */
	open(request: StreamRequest): Promise<ReadableStream<Uint8Array>>;
}
