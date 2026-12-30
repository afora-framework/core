// Written by `bun run docs:support` from tests/support/results.json.

/** A cell of docs/support.md. */
export interface SupportCell {
	readonly state: "holds" | "not offered" | "fails" | "not run";
	readonly partial?: boolean;
	/** The code changed after the run that gave the cell. */
	readonly stale?: boolean;
	readonly reason?: string;
	/** From the root of the repository. */
	readonly page: string;
}

/** The title of each row. */
export const SUPPORT_ROWS: Readonly<Record<string, string>> = {
	"locks": "Row locks",
	"delivery-transaction": "Deliveries and jobs stored in a transaction",
	"delivery": "Deliveries, jobs and schedules",
	"idempotency-transaction": "Idempotent operations in a transaction",
	"idempotency": "Idempotent operations",
	"transactions": "Transactions",
	"writes": "Create, read, update and remove",
	"unique": "Unique keys",
	"where": "`where` by equality and `in`, and `orderBy`",
	"groups": "Reads with `include`",
	"cursor": "Cursor reads",
	"indexes": "Declared indexes",
	"ranges": "Ranges in `where`",
	"or-not": "`or` and `not` in `where`",
	"starts-with": "`startsWith`",
	"contains": "`contains`",
	"aggregate": "Aggregates",
	"search": "Full-text search",
	"localized": "Queries by language",
	"versioning": "Versioned updates",
	"increment": "`increment`",
	"expiry": "Expiring records",
	"many": "Writes over many rows",
	"patch-unique": "`patch` of a unique key",
	"patch": "`patch`",
	"encrypted": "Encrypted keys",
	"serial": "Ids the database assigns",
	"scopes": "Scoped repositories (tenants)",
	"sequences": "Sequences",
	"journal": "Migration journal",
	"evolution": "Schema evolution",
	"records": "Properties, records and entities",
	"passwords": "Password hashing with argon2",
	"steps": "Steps",
	"client": "The client entry, `@afora/core/client`",
	"application": "An application that answers requests",
	"environment": "Environment variables and bindings",
	"queue": "Queue messages",
	"jwt": "JSON Web Tokens",
	"uploads": "File uploads",
	"webhooks": "Webhooks, received and sent",
	"encryption": "Encrypted keys",
	"cli": "The `afora` command"
};

/** The row of a case, by its path: what reads the report of a package. */
export const SUPPORT_CASES: Readonly<Record<string, string>> = {
	"provider contract > transactions > concurrent transactions that lock one row keep a limit": "locks",
	"delivery contract > with transactions, a call that rolls back leaves no delivery, and a repeated key does not undo the rest (#484)": "delivery-transaction",
	"delivery contract > with transactions, a command that rolls back leaves no job, and a repeated key does not undo it (#486)": "delivery-transaction",
	"delivery contract > delivers what was stored and marks it done (#484)": "delivery",
	"delivery contract > two workers run each delivery once (#484)": "delivery",
	"delivery contract > leaves a delivery that is not due until it is (#484)": "delivery",
	"delivery contract > runs what is due from the oldest to the newest (#484)": "delivery",
	"delivery contract > a delivery that fails twice and then succeeds has three attempts (#484)": "delivery",
	"delivery contract > one that always fails ends dead, logged and still stored (#484)": "delivery",
	"delivery contract > gives up at once on what can never succeed (#484)": "delivery",
	"delivery contract > a worker stopped between the handler and the mark has its delivery run again after the lease (#484)": "delivery",
	"delivery contract > a worker stopped on the last attempt leaves a dead delivery, not run again (#484)": "delivery",
	"delivery contract > a worker whose lease ended leaves the delivery to the one that took it (#484)": "delivery",
	"delivery contract > a worker whose lease ended still marks a delivery nobody took (#484)": "delivery",
	"delivery contract > keeps the order of a chain, and a dead one lets the next go (#484)": "delivery",
	"delivery contract > a worker stopped after it let the next go does not run the next twice (#484)": "delivery",
	"delivery contract > a next the store fails to let go does not run the one before it again (#484)": "delivery",
	"delivery contract > a stored row the entity refuses does not hold its queue, nor the one before it (#484)": "delivery",
	"delivery contract > stores a key once, until the delivery that holds it is removed (#484)": "delivery",
	"delivery contract > removes only what is done and past its retention (#484)": "delivery",
	"delivery contract > retries and discards what is dead, and one of the two wins a race (#484)": "delivery",
	"delivery contract > never runs more of a queue than its concurrency, and a full one does not hold another (#484)": "delivery",
	"delivery contract > puts off a target this process does not know, and the rest of the queue goes on (#484)": "delivery",
	"delivery contract > a delivery the store refuses to claim does not hold the rest of its queue (#484)": "delivery",
	"delivery contract > a process does not run again what it still runs after the lease (#484)": "delivery",
	"delivery contract > a pass that waits for a place ends when its time is over (#484)": "delivery",
	"delivery contract > says there may be more when a full read gave nothing to claim (#484)": "delivery",
	"delivery contract > a read that is behind runs nothing twice, and the pass ends (#484)": "delivery",
	"delivery contract > the worker delivers until it is stopped, and stop waits for what runs, up to its grace (#484)": "delivery",
	"delivery contract > reads by its index, never by a scan (#484)": "delivery",
	"delivery contract > runs a job with the input it was given, again after a failure, and keeps the dead one with its key (#486)": "delivery",
	"delivery contract > two instances store the tick of a schedule once, and one of them runs it (#198)": "delivery",
	"idempotent operations in a transaction > answers a repeated call with what it answered, and changes nothing (#371)": "idempotency-transaction",
	"idempotent operations in a transaction > two instances at once write once and give equal answers (#371)": "idempotency-transaction",
	"idempotent operations in a transaction > a key sent with another input is refused (#371)": "idempotency-transaction",
	"idempotent operations in a transaction > a failure frees the key, for any input (#371)": "idempotency-transaction",
	"idempotent operations in a transaction > an answer is kept for the retention (#371)": "idempotency-transaction",
	"idempotent operations in a transaction > the key of another principal is not seen (#371)": "idempotency-transaction",
	"idempotent operations in a transaction > a call that lost its key to another one undoes its change (#371)": "idempotency-transaction",
	"idempotent operations > answers a repeated call with what it answered, and changes nothing (#371)": "idempotency",
	"idempotent operations > two instances at once write once and give equal answers (#371)": "idempotency",
	"idempotent operations > a key sent with another input is refused (#371)": "idempotency",
	"idempotent operations > a failure frees the key, for any input (#371)": "idempotency",
	"idempotent operations > an answer is kept for the retention (#371)": "idempotency",
	"idempotent operations > the key of another principal is not seen (#371)": "idempotency",
	"idempotent operations > a call waits for the one that holds its key, and is then refused (#371)": "idempotency",
	"idempotent operations > a process that died frees its key (#371)": "idempotency",
	"provider contract > transactions > commits the writes when the callback resolves": "transactions",
	"provider contract > transactions > rolls back every write when the callback rejects": "transactions",
	"provider contract > transactions > rolls back after a failed write inside": "transactions",
	"provider contract > transactions > does not lose writes made outside meanwhile": "transactions",
	"provider contract > transactions > rejects the scoped provider after the callback": "transactions",
	"provider contract > transactions > treats a nested transaction as a savepoint": "transactions",
	"provider contract > transactions > rolls the outer back even if an inner one committed": "transactions",
	"provider contract > transactions > SEC-80: a write of the scope around is kept when a nested transaction open beside it rolls back": "transactions",
	"provider contract > transactions > SEC-81: a write made outside just before a transaction that rolls back is kept": "transactions",
	"provider contract > writes over many rows > writeMany in a transaction that fails is undone (#664)": "transactions",
	"provider contract > patch > a patch in a transaction that fails is undone": "transactions",
	"provider contract > patch > a patch in a transaction that commits is stored, one that matches nothing included": "transactions",
	"provider contract > encrypted keys > a transaction encrypts what it writes": "transactions",
	"provider contract > scopes > holds inside a transaction": "transactions",
	"provider contract > sequences > a transaction rolled back leaves no gap": "transactions",
	"provider contract > writes and reads > inserts and finds by id, empty provider counts zero": "writes",
	"provider contract > writes and reads > findOne is undefined when nothing matches": "writes",
	"provider contract > writes and reads > update replaces the stored value": "writes",
	"provider contract > writes and reads > gives a JSON value back as it was stored, a text that looks like JSON included": "writes",
	"provider contract > writes and reads > remove deletes the row": "writes",
	"provider contract > writes and reads > update and remove of an unknown id throw RepositoryEntityNotFound": "writes",
	"provider contract > writes and reads > keeps tables of different contexts apart": "writes",
	"provider contract > limit and offset > limit takes the first rows, offset skips rows before it": "writes",
	"provider contract > limit and offset > limit 0 returns nothing": "writes",
	"provider contract > limit and offset > findOne returns the first row after the offset": "writes",
	"provider contract > limit and offset > count ignores order, limit and offset": "writes",
	"provider contract > withDeleted > excludes deleted rows by default": "writes",
	"provider contract > withDeleted > includes them with withDeleted": "writes",
	"provider contract > copies > does not share data with the caller on write": "writes",
	"provider contract > copies > does not share data with the caller on read": "writes",
	"provider contract > unique keys > insert throws RepositoryUniqueViolation for a repeated id": "unique",
	"provider contract > unique keys > insert throws for a repeated unique key": "unique",
	"provider contract > unique keys > update throws when taking the unique value of another row": "unique",
	"provider contract > unique keys > update may keep the unique values of its own row": "unique",
	"provider contract > unique keys > update clears a value that is left out": "unique",
	"provider contract > unique keys > soft-deleted rows keep occupying unique values": "unique",
	"provider contract > where > matches scalars by equality": "where",
	"provider contract > where > matches structured values by structure": "where",
	"provider contract > where > matches membership with in": "where",
	"provider contract > where > SEC-46: a missing value (undefined or null) matches no row, also inside in": "where",
	"provider contract > where > ANDs conditions on several keys": "where",
	"provider contract > orderBy > is ascending by default and descending on request": "where",
	"provider contract > orderBy > sorts numbers numerically": "where",
	"provider contract > orderBy > sorts strings by code point": "where",
	"provider contract > orderBy > puts missing values first when ascending and last when descending": "where",
	"provider contract > orderBy > keeps the insertion order of ties": "where",
	"provider contract > orderBy > sorts by several keys in turn": "where",
	"provider contract > groups > gives at most limit rows of each value, in order": "groups",
	"provider contract > groups > limits after where and without deleted rows": "groups",
	"provider contract > groups > counts the rows of each value that has any": "groups",
	"provider contract > keyset > gives the rows strictly after the position, ascending": "cursor",
	"provider contract > keyset > follows a descending order": "cursor",
	"provider contract > keyset > missing values are first ascending and last descending": "cursor",
	"provider contract > keyset > compares strings by code point": "cursor",
	"provider contract > keyset > combines with where, withDeleted and limit; count ignores it": "cursor",
	"provider contract > indexes > an indexed query gives what the scan gives": "indexes",
	"provider contract > indexes > an index on a key whose value must stay private serves its lookup and leaks nothing": "indexes",
	"provider contract > operators > a range of numbers keeps its ends, and no missing value (#659)": "ranges",
	"provider contract > operators > a range of texts compares them by code point (#659)": "ranges",
	"provider contract > operators > a range of dates and times goes by time (#659)": "ranges",
	"provider contract > operators > an index of a range alone serves it (#659)": "ranges",
	"provider contract > operators > a range goes with the other conditions, and with count and findOne (#659)": "ranges",
	"provider contract > operators > an end no column holds is before or after every number (#659)": "ranges",
	"provider contract > operators > a cursor over a range gives each row once, either way (#659)": "ranges",
	"provider contract > operators > an index of more keys that does not order the range gives way to one that does (#659)": "ranges",
	"provider contract > operators > a range no index serves is refused, or gives its rows (#659)": "ranges",
	"provider contract > operators > not leaves out a value, or a list, and every missing value (#661)": "or-not",
	"provider contract > operators > or gives a row that meets a branch once, with the other conditions (#661)": "or-not",
	"provider contract > operators > no branch reaches a deleted row, nor one outside the other conditions (#661)": "or-not",
	"provider contract > operators > a cursor over an or gives each row once, either way (#661)": "or-not",
	"provider contract > operators > an or no index serves is refused, or gives its rows (#661)": "or-not",
	"provider contract > operators > startsWith finds a text regardless of case and accents, or refuses (#660)": "starts-with",
	"provider contract > operators > startsWith finds what is written after the first search (#660)": "starts-with",
	"provider contract > operators > startsWith never gives back what a store keeps to search (#660)": "starts-with",
	"provider contract > operators > startsWith with exact compares the text as it is stored (#660)": "starts-with",
	"provider contract > operators > contains finds a text regardless of case and accents, or refuses (#660)": "contains",
	"provider contract > operators > contains finds what is written after the first search (#660)": "contains",
	"provider contract > operators > contains never gives back what a store keeps to search (#660)": "contains",
	"provider contract > operators > contains with exact compares the text as it is stored (#660)": "contains",
	"provider contract > operators > matches a part of one language (#677)": "contains",
	"provider contract > operators > aggregate counts and adds up each group (#663)": "aggregate",
	"provider contract > operators > aggregate of no row gives one group, or none (#663)": "aggregate",
	"provider contract > operators > aggregate tells texts apart byte by byte (#663)": "aggregate",
	"provider contract > operators > aggregate gives at most limit groups (#663)": "aggregate",
	"provider contract > operators > aggregate leaves out what a read does (#663)": "aggregate",
	"provider contract > operators > aggregate groups by the period of a zone (#663)": "aggregate",
	"provider contract > operators > search finds the rows that hold every word, best first, or refuses (#662)": "search",
	"provider contract > operators > matches one language by equality and in (#677)": "localized",
	"provider contract > operators > binds a value with quotes as a value (#677)": "localized",
	"provider contract > operators > matches a missing language with no condition (#677)": "localized",
	"provider contract > operators > leaves a missing language out under not (#677)": "localized",
	"provider contract > operators > compares ranges of one language (#677)": "localized",
	"provider contract > operators > matches the start of one language (#677)": "localized",
	"provider contract > operators > orders by one language, a missing one first ascending (#677)": "localized",
	"provider contract > operators > reads by cursor in the order of one language (#677)": "localized",
	"provider contract > operators > follows an update of one language (#677)": "localized",
	"provider contract > operators > follows a patch of one language (#677)": "localized",
	"provider contract > operators > refuses an undeclared language, naming the declared ones (#677)": "localized",
	"provider contract > versioning > update writes with the expected version, and throws RepositoryConcurrencyConflict with a stale one": "versioning",
	"provider contract > versioning > two updates with the same expected version: exactly one succeeds": "versioning",
	"provider contract > versioning > update without an expected version ignores the stored one": "versioning",
	"provider contract > versioning > a row stored without a version counts as version 1, once (#263)": "versioning",
	"provider contract > versioning > two updates of a row stored without a version: exactly one succeeds (#263)": "versioning",
	"provider contract > versioning > an unknown id is still RepositoryEntityNotFound": "versioning",
	"provider contract > atomic > increment adds the deltas, stores set and gives the row": "increment",
	"provider contract > atomic > N concurrent increments sum to N": "increment",
	"provider contract > atomic > a missing id is RepositoryEntityNotFound without create, and inserted with it": "increment",
	"provider contract > atomic > concurrent increments with create lose nothing": "increment",
	"provider contract > atomic > soft-deleted rows are not incremented": "increment",
	"provider contract > atomic > an increment of version makes an update with the old one conflict": "increment",
	"provider contract > atomic > an expired row counts as absent: not found, or replaced by create": "increment",
	"provider contract > expiry > reads leave out rows whose date is at or before now": "expiry",
	"provider contract > expiry > a row without a date never expires": "expiry",
	"provider contract > expiry > withExpired gives the expired rows too": "expiry",
	"provider contract > expiry > leaves expired rows out of a read after a position": "expiry",
	"provider contract > expiry > unique keys still count expired rows": "expiry",
	"provider contract > expiry > an entity that does not expire ignores now": "expiry",
	"provider contract > writes over many rows > writeMany stores, clears, adds and removes in every row that matches (#664)": "many",
	"provider contract > writes over many rows > writeMany past its limit writes none, and gives undefined (#664)": "many",
	"provider contract > writes over many rows > writeMany that takes a number out of its bounds writes none, and says which (#664)": "many",
	"provider contract > writes over many rows > writeMany leaves out what a read does (#664)": "many",
	"provider contract > writes over many rows > writeMany of many calls at once writes each row once (#664)": "many",
	"provider contract > writes over many rows > writeMany never reaches the rows of another tenant (#664)": "many",
	"provider contract > encrypted keys > writeMany encrypts what it writes": "many",
	"provider contract > patch > patch to a unique value of another row throws and stores nothing": "patch-unique",
	"provider contract > patch > patch stores the keys given, clears others and gives the row": "patch",
	"provider contract > patch > patch of an unknown id gives undefined and stores nothing": "patch",
	"provider contract > patch > patch writes only a row that matches where and absent": "patch",
	"provider contract > patch > concurrent patches of different keys keep both": "patch",
	"provider contract > patch > of N concurrent patches from one value to another, one gives the row": "patch",
	"provider contract > patch > patch adds 1 to the version, a row with none counting as 1": "patch",
	"provider contract > patch > a soft-deleted row is not patched": "patch",
	"provider contract > patch > an expired row is not patched": "patch",
	"provider contract > patch > a row of another tenant is never patched": "patch",
	"provider contract > encrypted keys > patch encrypts what it writes": "patch",
	"provider contract > encrypted keys > an encrypted key is never stored in clear, and is read back as it was": "encrypted",
	"provider contract > encrypted keys > increment encrypts what it sets and creates": "encrypted",
	"provider contract > encrypted keys > a value in clear, or moved from another key, is refused": "encrypted",
	"provider contract > encrypted keys > a key is replaced: old rows are read, and app.migrate writes them with the new one": "encrypted",
	"provider contract > encrypted keys > a table in clear is encrypted by app.migrate, with acceptPlain": "encrypted",
	"provider contract > generated ids > an insert without an id gives the one assigned, a positive integer, increasing": "serial",
	"provider contract > generated ids > unique keys still hold, and a rejected insert stores nothing": "serial",
	"provider contract > generated ids > integer ids order and page by cursor": "serial",
	"provider contract > generated ids > a cursor over integer ids compares numbers": "serial",
	"provider contract > scopes > a unique value is free in another tenant": "scopes",
	"provider contract > scopes > a unique value is taken in its own tenant": "scopes",
	"provider contract > scopes > concurrent inserts keep one value in each tenant": "scopes",
	"provider contract > scopes > an id is unique in every tenant": "scopes",
	"provider contract > scopes > update refuses the row of another tenant": "scopes",
	"provider contract > scopes > remove refuses the row of another tenant": "scopes",
	"provider contract > scopes > writes of its own tenant, and of a missing id, are as ever": "scopes",
	"provider contract > scopes > a read is narrowed by its where alone": "scopes",
	"provider contract > scopes > without a value, writes reach every tenant": "scopes",
	"provider contract > scopes > a value of another type than the key is another tenant": "scopes",
	"provider contract > scopes > another tenant's row is refused before its version is compared": "scopes",
	"provider contract > scopes > increment refuses the row of another tenant": "scopes",
	"provider contract > scopes > increment refuses another tenant's row that is deleted or expired": "scopes",
	"provider contract > scopes > increment creates a unique value another tenant holds": "scopes",
	"provider contract > sequences > numbers the rows of each parent from 1, and stores the number": "sequences",
	"provider contract > sequences > concurrent inserts get consecutive numbers": "sequences",
	"provider contract > sequences > each tenant of a scope has its own numbers": "sequences",
	"provider contract > sequences > counted per the key of a scope, repositories with it and without share the numbers": "sequences",
	"provider contract > sequences > the number of a removed row is not given again": "sequences",
	"provider contract > sequences > the first number follows the highest one stored before the sequence": "sequences",
	"provider contract > sequences > a row that comes with a number keeps it, and the next is higher": "sequences",
	"provider contract > sequences > a rejected insert repeats no number, and leaves no gap with transactions": "sequences",
	"provider contract > schema evolution > journal > a plan is applied once recorded, by entity and checksum": "journal",
	"provider contract > schema evolution > journal > only the last plan recorded for an entity counts as applied": "journal",
	"provider contract > schema evolution > journal > app.migrate records an applied plan and skips it on the next run": "journal",
	"provider contract > schema evolution > reads a row of an older shape back in the current one": "evolution",
	"provider contract > schema evolution > reads a row of an older version through upgrade": "evolution",
	"provider contract > schema evolution > the backfill reports in check and rewrites in apply": "evolution",
	"provider contract > schema evolution > the backfill stores the schema version": "evolution",
	"provider contract > schema evolution > the backfill moves the rows of a previous name": "evolution"
};

/** By target, then by row. */
export const SUPPORT: Readonly<Record<string, Readonly<Record<string, SupportCell>>>> = {
	"memory": {
		"locks": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"delivery-transaction": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"delivery": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"idempotency-transaction": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"idempotency": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"transactions": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"writes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"unique": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"where": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"groups": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"cursor": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"indexes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"ranges": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"or-not": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"starts-with": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"contains": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"aggregate": {
			"state": "holds",
			"page": "src/testing/aggregate-contract.ts"
		},
		"search": {
			"state": "holds",
			"page": "src/testing/search-contract.ts"
		},
		"localized": {
			"state": "holds",
			"page": "src/testing/localized-contract.ts"
		},
		"versioning": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"increment": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"expiry": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"many": {
			"state": "holds",
			"page": "src/testing/many-contract.ts"
		},
		"patch-unique": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"patch": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"encrypted": {
			"state": "holds",
			"page": "src/testing/encryption-contract.ts"
		},
		"serial": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"scopes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"sequences": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"journal": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"evolution": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		}
	},
	"sqlite": {
		"locks": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"delivery-transaction": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"delivery": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"idempotency-transaction": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"idempotency": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"transactions": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"writes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"unique": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"where": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"groups": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"cursor": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"indexes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"ranges": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"or-not": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"starts-with": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"contains": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"aggregate": {
			"state": "holds",
			"page": "src/testing/aggregate-contract.ts"
		},
		"search": {
			"state": "holds",
			"page": "src/testing/search-contract.ts"
		},
		"localized": {
			"state": "holds",
			"page": "src/testing/localized-contract.ts"
		},
		"versioning": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"increment": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"expiry": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"many": {
			"state": "holds",
			"page": "src/testing/many-contract.ts"
		},
		"patch-unique": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"patch": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"encrypted": {
			"state": "holds",
			"page": "src/testing/encryption-contract.ts"
		},
		"serial": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"scopes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"sequences": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"journal": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"evolution": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		}
	},
	"postgres": {
		"locks": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"delivery-transaction": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"delivery": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"idempotency-transaction": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"idempotency": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"transactions": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"writes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"unique": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"where": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"groups": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"cursor": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"indexes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"ranges": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"or-not": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"starts-with": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"contains": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"aggregate": {
			"state": "holds",
			"page": "src/testing/aggregate-contract.ts"
		},
		"search": {
			"state": "holds",
			"page": "src/testing/search-contract.ts"
		},
		"localized": {
			"state": "holds",
			"page": "src/testing/localized-contract.ts"
		},
		"versioning": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"increment": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"expiry": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"many": {
			"state": "holds",
			"page": "src/testing/many-contract.ts"
		},
		"patch-unique": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"patch": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"encrypted": {
			"state": "holds",
			"page": "src/testing/encryption-contract.ts"
		},
		"serial": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"scopes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"sequences": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"journal": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"evolution": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		}
	},
	"mysql": {
		"locks": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"delivery-transaction": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"delivery": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"idempotency-transaction": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"idempotency": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"transactions": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"writes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"unique": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"where": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"groups": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"cursor": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"indexes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"ranges": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"or-not": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"starts-with": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"contains": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"aggregate": {
			"state": "holds",
			"page": "src/testing/aggregate-contract.ts"
		},
		"search": {
			"state": "not offered",
			"reason": "there is no full-text search",
			"page": "packages/drizzle/README.md#mysql-and-mariadb"
		},
		"localized": {
			"state": "holds",
			"page": "src/testing/localized-contract.ts"
		},
		"versioning": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"increment": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"expiry": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"many": {
			"state": "holds",
			"page": "src/testing/many-contract.ts"
		},
		"patch-unique": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"patch": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"encrypted": {
			"state": "holds",
			"page": "src/testing/encryption-contract.ts"
		},
		"serial": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"scopes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"sequences": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"journal": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"evolution": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		}
	},
	"dynamodb": {
		"locks": {
			"state": "not offered",
			"reason": "there are no transactions",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"delivery-transaction": {
			"state": "not offered",
			"reason": "there are no transactions",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"delivery": {
			"state": "holds",
			"page": "src/testing/delivery-contract.ts"
		},
		"idempotency-transaction": {
			"state": "not offered",
			"reason": "there are no transactions",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"idempotency": {
			"state": "holds",
			"page": "src/testing/idempotency-contract.ts"
		},
		"transactions": {
			"state": "not offered",
			"reason": "there are no transactions",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"writes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"unique": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"where": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"groups": {
			"state": "not offered",
			"reason": "there is no `include`",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"cursor": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"indexes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"ranges": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"or-not": {
			"state": "holds",
			"page": "src/testing/query-contract.ts"
		},
		"starts-with": {
			"state": "holds",
			"page": "src/testing/text-contract.ts"
		},
		"contains": {
			"state": "not offered",
			"reason": "`contains` is not served, `startsWith` is",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"aggregate": {
			"state": "not offered",
			"reason": "DynamoDB adds up no rows",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"search": {
			"state": "not offered",
			"reason": "DynamoDB finds no word inside a text",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"localized": {
			"state": "holds",
			"page": "src/testing/localized-contract.ts"
		},
		"versioning": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"increment": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"expiry": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"many": {
			"state": "not offered",
			"reason": "DynamoDB writes by key",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"patch-unique": {
			"state": "not offered",
			"reason": "a patch of a unique key is refused",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"patch": {
			"state": "holds",
			"page": "src/testing/patch-contract.ts"
		},
		"encrypted": {
			"state": "holds",
			"page": "src/testing/encryption-contract.ts"
		},
		"serial": {
			"state": "not offered",
			"reason": "DynamoDB has no auto-increment",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"scopes": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"sequences": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		},
		"journal": {
			"state": "not offered",
			"reason": "there is no migration journal",
			"page": "packages/dynamodb/README.md#what-it-does-not-do"
		},
		"evolution": {
			"state": "holds",
			"page": "src/testing/provider-contract.ts"
		}
	},
	"bun": {
		"records": {
			"state": "holds",
			"page": "src/core/record/record.test.ts"
		},
		"passwords": {
			"state": "holds",
			"page": "src/std/runtime.test.ts"
		},
		"steps": {
			"state": "holds",
			"page": "src/core/steps-engine/steps-engine.test.ts"
		},
		"client": {
			"state": "holds",
			"page": "src/core/client/client.test.ts"
		},
		"application": {
			"state": "holds",
			"page": "packages/hono/tests/contract.test.ts"
		},
		"environment": {
			"state": "holds",
			"page": "src/core/environment/environment.test.ts"
		},
		"queue": {
			"state": "holds",
			"page": "src/core/delivery/engine.test.ts"
		},
		"jwt": {
			"state": "holds",
			"page": "src/core/auth/jwt.test.ts"
		},
		"uploads": {
			"state": "holds",
			"page": "src/core/output/http.test.ts"
		},
		"webhooks": {
			"state": "holds",
			"page": "src/std/webhooks/webhooks.test.ts"
		},
		"encryption": {
			"state": "holds",
			"page": "src/core/repository/encrypted.test.ts"
		},
		"cli": {
			"state": "holds",
			"page": "packages/cli/tests/cli.test.ts"
		}
	},
	"node": {
		"records": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		},
		"passwords": {
			"state": "not run",
			"page": "scripts/smoke.mjs"
		},
		"steps": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		},
		"client": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		},
		"application": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		},
		"environment": {
			"state": "not run",
			"page": ""
		},
		"queue": {
			"state": "not run",
			"page": ""
		},
		"jwt": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		},
		"uploads": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		},
		"webhooks": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		},
		"encryption": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		},
		"cli": {
			"state": "holds",
			"page": "scripts/smoke.mjs"
		}
	},
	"workers": {
		"records": {
			"state": "not run",
			"page": ""
		},
		"passwords": {
			"state": "not run",
			"page": ""
		},
		"steps": {
			"state": "not run",
			"page": ""
		},
		"client": {
			"state": "not run",
			"page": ""
		},
		"application": {
			"state": "holds",
			"page": "packages/workers/tests/workerd/worker.test.ts"
		},
		"environment": {
			"state": "holds",
			"page": "packages/workers/tests/workerd/worker.test.ts"
		},
		"queue": {
			"state": "not run",
			"page": ""
		},
		"jwt": {
			"state": "not run",
			"page": ""
		},
		"uploads": {
			"state": "not run",
			"page": ""
		},
		"webhooks": {
			"state": "not run",
			"page": ""
		},
		"encryption": {
			"state": "not run",
			"page": ""
		},
		"cli": {
			"state": "not run",
			"page": ""
		}
	},
	"lambda": {
		"records": {
			"state": "not run",
			"page": ""
		},
		"passwords": {
			"state": "not run",
			"page": ""
		},
		"steps": {
			"state": "not run",
			"page": ""
		},
		"client": {
			"state": "not run",
			"page": ""
		},
		"application": {
			"state": "holds",
			"page": "packages/lambda/tests/handler.test.ts"
		},
		"environment": {
			"state": "not run",
			"page": ""
		},
		"queue": {
			"state": "holds",
			"page": "packages/lambda/tests/queue.test.ts"
		},
		"jwt": {
			"state": "not run",
			"page": ""
		},
		"uploads": {
			"state": "holds",
			"page": "packages/lambda/tests/handler.test.ts"
		},
		"webhooks": {
			"state": "not run",
			"page": ""
		},
		"encryption": {
			"state": "not run",
			"page": ""
		},
		"cli": {
			"state": "not run",
			"page": ""
		}
	},
	"browser": {
		"records": {
			"state": "holds",
			"page": "tests/bundle-size/bundle-size.test.ts"
		},
		"passwords": {
			"state": "not run",
			"page": ""
		},
		"steps": {
			"state": "holds",
			"page": "tests/bundle-size/bundle-size.test.ts"
		},
		"client": {
			"state": "holds",
			"page": "tests/bundle-size/bundle-size.test.ts"
		},
		"application": {
			"state": "not run",
			"page": ""
		},
		"environment": {
			"state": "not run",
			"page": ""
		},
		"queue": {
			"state": "not run",
			"page": ""
		},
		"jwt": {
			"state": "not run",
			"page": ""
		},
		"uploads": {
			"state": "not run",
			"page": ""
		},
		"webhooks": {
			"state": "not run",
			"page": ""
		},
		"encryption": {
			"state": "not run",
			"page": ""
		},
		"cli": {
			"state": "not run",
			"page": ""
		}
	}
};
