/** The guide the server gives an agent (the resource afora://spec/guide): the workflow and the rules that keep an application correct, and what a spec leaves out. It names a page only where no card answers: an agent reads what it is pointed at. */
export const GUIDE = `# afora.json guide

\`afora.json\` describes a domain; \`afora_generate\` turns it into TypeScript on \`@afora/core\` under \`output.dir\`
(default \`src/domain\`). Never edit the generated files: change the spec. This guide is the workflow and the rules
of a correct application; for one thing to write, ask \`afora_docs\` with \`need\`. In a project written in
code (\`--app\`), write TypeScript, in its style, not a spec, and do not create an afora.json.

## Workflow

1. \`afora_spec_read\`: the current spec; with \`about\`, one part.
2. \`afora_catalog\`: the names you can use, by section; with \`about\`, what one is. Do not guess names.
3. A new application: \`afora_spec_write\` with the whole spec, once. It also sets top-level keys (\`provider\`,
   \`providers\`, \`services\`, \`log\`, \`publishers\`, \`delivery\`, \`idempotency\`, \`queues\`, \`jobs\`, \`schedules\`, \`teams\`).
   A change: \`afora_spec_upsert\` with \`ops\`, all in one call, or **one declaration at a time**, each after what it references.
   Restore what \`guarantees.lost\` lists, unless meant.
   Each write validates the whole spec, and an invalid one is not written: fix what \`issues\` says and retry.
   \`afora_schema\` with \`kind\`: the shape of one, a line per key.
4. \`generate: true\` on the last write generates too: fix the spec until the TypeScript diagnostics are
   gone. Read \`warnings\` too; an issue may carry \`suggestion\`, the name you meant.

## What you leave out

It is derived when the spec is read, and \`afora_spec_read\` \`{ "derived": true }\` shows each value and where it came from:

- \`actions\` and \`relations\` of a repository. Write \`actions\` only for one that code is given (a handler, a \`run\` step).
- \`commands\`, and the list of them in an output: \`<Entity>Commands\`, an operation per use case. It is all or
  nothing: an output that lists \`commands\` serves only those. So when one command needs \`context\`, \`transaction\` or
  \`events\` of its own, write a command for every use case to serve, and list them all.
- The statuses of the exceptions of afora (404, 409, 401, 403, 400). One of yours takes a \`status\`, or answers 422.

## Rules that keep an application correct

- **Name the owner key by the domain.** The standard use cases take an \`owner\` option (and \`as\`, the response key). So: a field
  \`"organizerId": "id"\` on the entity and \`"owner": { "key": "organizerId", "context": "userId" }\`, which create, get, update,
  delete, list and the rest enforce (\`"key": "id"\` when the entity is the caller, not on create or register). Leaving
  \`key\` out means \`ownerId\`, the key of the \`ownable\` plugin: use \`ownable\` only when a generic \`ownerId\` on the wire is acceptable.
- **A use case that reads and then writes on what it read runs in a transaction.** Seats sold against a capacity, a count
  against a limit, a balance: the command that holds it sets \`transaction: true\` (per command: set it on each command that holds
  the use case; a derived one gets it where the provider is known to isolate). It holds as far as the provider isolates: in
  memory and synchronous SQLite (\`bun:sqlite\`, \`better-sqlite3\`) run transactions one at a time, so
  the read and the write cannot interleave; Postgres and MySQL (Drizzle) run them at the database's default isolation, which
  lets two calls read the same count, so there the \`find\` of the parent row takes \`"lock": true\` (Postgres), or the race must hit a unique key;
  an asynchronous SQLite driver (libsql) needs the unique key; DynamoDB has no transactions and refuses the flag. The validator warns: \`read_then_write_without_transaction\` comes back in \`warnings\`,
  and \`valid\` stays true, so read them.
- **Compare in order with \`ensure\`.** \`ensure\` takes exists | absent | true | false | holds | equals | notEquals | lessThan | atMost |
  atLeast | greaterThan; the comparisons take \`other\`, and the last four (<, <=, >=, >) two finite numbers or two Dates,
  else \`InvalidUseCaseStep\` \`invalid_comparison\` at run time.
  A count guard is \`find <repo>.count\` + \`ensure lessThan\` the capacity, which keeps refusing past it where \`notEquals\` would not.
- **Decide the access of every operation.** No \`access\` on a use case means nothing is checked: say \`{ "public": true }\` for
  anyone, else \`{ "scopes": [...] }\`, \`{ "owner": { "input": "userId" } }\` or \`{}\` for any authenticated caller (\`holds\` needs one).
- **Repository actions follow the keys.** \`findBy<Key>\` only for unique keys (id, \`unique\`, slug fields, unique plugin keys);
  \`findManyBy<Key>\` only for keys that are not unique; \`findMany\`, \`exists\`, \`count\` and \`findPage\` need no key.
- **Prefer a standard use case** (\`{ "generic": "create", "repository": "Posts" }\`: create, get, list, update, delete, restore,
  publish, archive, tag, register, login, changePassword; \`useCases\` of \`afora_catalog\`) to steps, and steps to code. Steps take
  \`cases\` and \`each\`; else code: \`"implementation": { "import": "../handlers/x.ts#Name" }\`.

## Shape

\`\`\`json
{
  "version": 1,
  "provider": "inMemory",
  "properties":   { "Status": { "enum": ["draft", "published"] } },
  "entities":     { "Post": { "fields": { "title": "text", "slug": "slug", "status": "Status", "authorId": "id" } } },
  "repositories": { "Posts": { "entity": "Post" } },
  "useCases":     { "CreatePost": { "generic": "create", "repository": "Posts",
                                    "options": { "owner": { "key": "authorId", "context": "userId" } },
                                    "route": { "method": "post", "path": "/posts", "status": 201 },
                                    "access": { "context": { "userId": "subject" } } } },
  "outputs":      { "Api": { "pipe": [{ "sink": "openapi" }] } }
}
\`\`\`

Fields: \`"email"\`, \`"Age?"\` (optional), \`"string[]"\` (list), a declared name, or the object form
\`{ "type", "optional", "list", "with" }\`.

## Where the rest is

A card (\`need\`) answers most questions. For what none does, \`afora_docs\` \`{ "name": "<page>#<section>" }\`:

- An issue or warning code its message does not explain: \`reference/spec-issue-codes\`, its section.
- A use case in code, and how to write its class: \`agent-guide#steps-or-code\`.
- A project written in code (\`--app\`, \`drift\`): \`agent-guide#a-project-written-in-code\`.
- Money, files and variants as fields: \`agent-guide#fields\`.
`;

/**
 * The guide with the cards `afora_docs` finds by `need`, so an agent asks
 * for one by its id; the guide alone when the package has no cards.
 */
export function guideOf(cards: string): string {
	if (cards === "") return GUIDE;
	return `${GUIDE}
## Cards

A card is a fragment that validates, fitted to this afora.json. Ask for it with \`afora_docs\` \`{ "need": "<id or a few words>" }\`
before writing one of these:

${cards}
`;
}
