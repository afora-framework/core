/** The declarations of one kind, by name, each read key by key. */
type Declarations = Readonly<Record<string, object>>;

/**
 * What `chunksOf` reads of a project. What `app.describe()` gives fits it, and
 * so does what `projectDescriptionOf` of `@afora/codegen` reads from an
 * `afora.json`. Every section is optional, and what a chunk does not say is
 * not read.
 */
export interface ProjectDescription {
	/** `schema` (type, limits, enum), `sensitive`, `optional`, `unique`, `lineage.base`. */
	readonly properties?: Declarations;
	/** `fields`, `view.of`, `origin`. */
	readonly blueprints?: Declarations;
	/** `fields`, `options`, `encrypted`, `plugins`, `formulas`, `events`, `derive`. */
	readonly entities?: Declarations;
	/** Read for their sensitive and encrypted keys, and given no chunk. */
	readonly records?: Declarations;
	/** `entity`, `actions`, `deletion`, `indexes`, `scope`, `relations`, `parents`. */
	readonly repositories?: Declarations;
	/**
	 * `description`, `tags`, `route`, `access`, `limits`, `input`, `response`,
	 * `responseList`, `context`, `refs`, `errors`, `dependencies`,
	 * `implementation`, `generic`.
	 */
	readonly useCases?: Declarations;
	/** `description`, `tags`, `operations`, `context`, `refs`, `transaction`, `events`, `resources`. */
	readonly commands?: Declarations;
	/** `commands`, `statuses`, `access`, `pipe`. */
	readonly outputs?: Declarations;
	/** `layer`, `message`. */
	readonly exceptions?: Declarations;
	/** `use`, and the names of its `options`. */
	readonly services?: Declarations;
	/** `run`, `queue`, `maxAttempts`. */
	readonly jobs?: Declarations;
	/** `job`, `every`, `cron`, `timezone`. */
	readonly schedules?: Declarations;
	/** `on`, `run`, `queue`. */
	readonly subscriptions?: Declarations;
}
