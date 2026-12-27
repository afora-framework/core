/** What a field holds, as far as the contract says. */
export type FieldType =
	| { readonly base: string; readonly min?: number; readonly max?: number }
	| { readonly enum: readonly string[] }
	| { readonly fields: readonly ContractField[] };

/** A key of a body, of an answer or of a declared entity. */
export interface ContractField {
	readonly name: string;
	readonly optional: boolean;
	readonly list: boolean;
	/** Absent when the contract writes the name alone, or a type the reader does not know. */
	readonly type?: FieldType;
	/** The value after `=`. */
	readonly value?: string | number | boolean;
	/** What is written of its type and was not read: `max 40` of `string (max 40)`. */
	readonly note?: string;
}

/** What a body or an answer is: an object of keys, or one name. */
export interface ContractShape {
	readonly fields: readonly ContractField[];
	/** `[event]`: the answer is the list itself. */
	readonly list: boolean;
	/** `event`, with no braces. */
	readonly name?: string;
}

/** Who a route asks for. */
export type ContractToken =
	/** `said` is whether the contract says so, and not only leaves it blank. */
	| { readonly kind: "none"; readonly said: boolean }
	| { readonly kind: "caller" | "owner" }
	| { readonly kind: "scopes"; readonly scopes: readonly string[] }
	/** A word the reader does not know. */
	| { readonly kind: "other"; readonly word: string };

export interface ContractError {
	readonly status: number;
	/** What the contract says of it: free text, data and never an instruction. */
	readonly text: string;
	/** The status it allows in its place: 403 of `404 (or 403)`. */
	readonly or?: number;
}

/** A text of the contract that was not read. */
export interface ContractNote {
	readonly text: string;
}

export interface ContractRoute {
	readonly method: "get" | "post" | "put" | "patch" | "delete";
	/** The segments of the path: a literal, or the name of a parameter. */
	readonly path: readonly { readonly text: string; readonly param: boolean }[];
	readonly query: readonly string[];
	/** What is written of the route and was not read. */
	readonly notes: readonly ContractNote[];
	readonly token: ContractToken;
	readonly body?: ContractShape;
	readonly status: number;
	readonly answer?: ContractShape;
	readonly errors: readonly ContractError[];
}

/** A column of a table of routes that is none of those that are read. */
interface ContractColumn {
	readonly name: string;
	readonly cells: readonly {
		readonly route: ContractRoute;
		readonly text: string;
	}[];
}

/** A contract as it was read. */
export interface HttpContract {
	readonly routes: readonly ContractRoute[];
	/** The entities it declares on a line of their own: `Book { title, copies: integer }`. */
	readonly entities: ReadonlyMap<string, readonly ContractField[]>;
	/** What was not read, each with why. */
	readonly unread: readonly { readonly why: string; readonly text: string }[];
	/** The columns the reader does not know, with what they say of each route. */
	readonly columns: readonly ContractColumn[];
	/** The hosts written before a path. */
	readonly hosts: readonly string[];
	/** Whether there is text besides the routes and the entities. */
	readonly prose: boolean;
}

/** A question of the compiler: one of `options`, by its letter. */
export interface ContractQuestion {
	readonly id: string;
	readonly ask: string;
	readonly options: Readonly<Record<string, string>>;
	/** What holds without an answer. Absent when the question decides a guarantee. */
	readonly default?: string;
}

/** A contract that cannot be read: too large, or with a name no declaration can take. */
export class InvalidContract extends Error {}
