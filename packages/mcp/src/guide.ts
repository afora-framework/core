/** The guide the server gives an agent (the resource afora://spec/guide): the workflow and the rules that keep an application correct, with an index into the pages of afora_docs. The full reference is docs/agent-guide.md. */
export const GUIDE = `# afora.json guide

\`afora.json\` describes a domain; \`afora_generate\` turns it into TypeScript on \`@afora/core\` under \`output.dir\`
(default \`src/domain\`). Never edit the generated files: change the spec. This guide is the workflow and the rules
that keep an application correct; the rest is in the pages of \`afora_docs\` (index at the end). In a project written in
code (\`--app\`), write TypeScript, in its style, not a spec, and do not create an afora.json.

## Workflow

1. \`afora_spec_read\`: the current spec.
2. \`afora_catalog\` with \`{ "section": "index" }\`, then the sections you need (\`properties\`, \`recordPlugins\`,
   \`repositoryActions\`, \`useCases\`, \`coreExceptions\`...): do not guess names.
3. A new application: \`afora_spec_write\` with the whole spec, once. It also sets the top-level keys (\`provider\`,
   \`providers\`, \`services\`, \`log\`, \`publishers\`, \`delivery\`).
   A change: \`afora_spec_upsert\`, **one declaration at a time**, each after what it references (a blueprint before the
   entity that uses it, the entity before its repository, both before the use cases, then the command, then the output).
   The whole spec is validated on each write and an invalid one is not written: fix what \`issues\` says and retry.
   \`afora_schema\`: the shape of a \`kind\`.
4. \`generate: true\` on the last write generates too: fix the spec until the TypeScript diagnostics are
   gone. Read \`warnings\` too; an issue may carry \`suggestion\`, the name you meant.

## Rules that keep an application correct

- **Name the owner key by the domain.** The standard use cases take an \`owner\` option. Options: \`as\` (the response key), \`owner\` and the others
  (\`agent-guide\`, Exceptions and use cases). So: a field \`"organizerId": "id"\` on the entity
  and \`"owner": { "key": "organizerId", "context": "userId" }\`, which create, get, update, delete, list and the rest enforce
  (\`"key": "id"\` when the entity is the caller, not on create or register). Leaving \`key\` out means \`ownerId\`, the key of the \`ownable\` plugin:
  use \`ownable\` only when a generic \`ownerId\` on the wire is acceptable.
- **A use case that reads and then writes on what it read runs in a transaction.** Seats sold against a capacity, a count
  against a limit, a balance: the command that holds it sets \`transaction: true\` (per command: set it on each command that holds
  the use case). It holds as far as the provider isolates: in memory and synchronous SQLite (\`bun:sqlite\`, \`better-sqlite3\`) run
  transactions one at a time, so the read and the write cannot interleave; Postgres and MySQL (Drizzle) run them at the
  database's default isolation, which lets two calls read the same count, so there the race must hit a unique key (one row per
  seat) or the use case goes in code; an asynchronous SQLite driver (libsql) is held like Postgres and MySQL; DynamoDB has no
  transactions and refuses the flag. The validator warns: \`read_then_write_without_transaction\` comes back in \`warnings\`
  beside \`issues\`, and \`valid\` stays true, so read the warnings.
- **Compare in order with \`ensure\`.** \`ensure\` takes exists | absent | true | false | holds (a scope of the caller) | equals | notEquals | lessThan | atMost |
  atLeast | greaterThan; the comparisons take \`other\`, and the last four (<, <=, >=, >) two finite numbers or two Dates,
  else \`InvalidUseCaseStep\` \`invalid_comparison\` at run time.
  A count guard is \`find <repo>.count\` + \`ensure lessThan\` the capacity, which keeps refusing past it where \`notEquals\` would not.
- **Decide the access of every operation.** No \`access\` on a use case means nothing is checked: say \`{ "public": true }\` where
  anyone may call, else \`{ "scopes": [...] }\`, \`{ "owner": { "input": "userId" } }\` or \`{}\` for any authenticated caller.
- **Repository actions follow the keys.** \`findBy<Key>\` only for unique keys (id, \`unique\`, slug fields, unique plugin keys);
  \`findManyBy<Key>\` only for keys that are not unique; \`findMany\`, \`exists\`, \`count\` and \`findPage\` need no key.
  \`actions\` and \`relations\` may be left out: they are derived.
- **Prefer a standard use case** (\`{ "generic": "create", "repository": "Posts" }\`: create, get, list, update, delete, restore,
  publish, archive, tag, register, login, changePassword; \`useCases\` of \`afora_catalog\`) to steps, and steps to code. A rule that
  branches or loops goes in code: \`"implementation": { "import": "../handlers/x.ts#Name" }\`.

## Shape

\`\`\`json
{
  "version": 1,
  "provider": "inMemory",
  "properties":   { "Status": { "enum": ["draft", "published"] } },
  "entities":     { "Post": { "fields": { "title": "text", "slug": "slug", "status": "Status", "authorId": "id" } } },
  "repositories": { "Posts": { "entity": "Post", "actions": ["findById", "findBySlug", "findManyByAuthorId", "create", "update"] } },
  "useCases":     { "CreatePost": { "generic": "create", "repository": "Posts",
                                    "options": { "owner": { "key": "authorId", "context": "userId" } },
                                    "route": { "method": "post", "path": "/posts", "status": 201 },
                                    "access": { "context": { "userId": "subject" } } } },
  "commands":     { "Blog": { "context": { "fields": { "userId": "id?" } }, "useCases": { "create": "CreatePost" } } },
  "outputs":      { "Api": { "commands": ["Blog"], "pipe": [{ "sink": "openapi" }] } }
}
\`\`\`

Fields: \`"email"\`, \`"Age?"\` (optional), \`"string[]"\` (list), a declared name, or the object form
\`{ "type", "optional", "list", "with" }\`.

## Where the rest is

Read a page with \`afora_docs\` \`{ "name": ... }\`; \`agent-guide\` is the full reference of this guide.

| Topic | Page |
| --- | --- |
| Shape, Fields (money, files, variants, properties of your own) | \`agent-guide\`, sections Shape and Fields |
| Rules the validator enforces (names, identity keys, ids, providers, deletion, indexes, expires, relations, extends) | \`agent-guide\`, Rules the validator enforces |
| Exceptions and use cases: steps, values, standard use cases and their options, \`afora_extract\` imports | \`agent-guide\`, Exceptions and use cases |
| Commands and outputs: transactions, events and policies, statuses, pipes | \`agent-guide\`, Commands and outputs |
| Routes and access: \`route\`, \`access\`, auth on the sink | \`agent-guide\`, Routes and access |
| Steps or code: when a use case is code, how to write its class | \`agent-guide\`, Steps or code |
| A project written in code (\`--app\`, \`drift\`) | \`agent-guide\`, A project written in code |
| Every issue and warning code | \`reference/spec-issue-codes\` |
| The format of afora.json, for people | \`afora-json\` |
| The standard use cases | \`std-use-cases\` |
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
