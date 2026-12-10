# Changelog

## Unreleased

### `@afora/payments`: payments over any gateway (#316)

- A new package, `@afora/payments`, the contract of a payment service independent of any gateway: `PaymentGateway` (`charge`, `find`, and the optional `capture`, `refund`, `subscribe`/`cancel` and `verifyWebhook`), `Payment`, `Charge`, `Refund`, `Subscription` and `PaymentEvent` (`paid`, `failed`, `refunded`, `subscription.cancelled`, each with its `method`). Amounts are `moneyOf` values. `Payments` is the service `serviceOf<PaymentGateway>("payments")`. See [Payments](docs/payments.md).
- Payment methods are plugins: `paymentMethodOf({ name, input, instructions, currencies?, capture?, check? })`. `charge(intent)` takes the method and gives the instructions of that method, typed by it. `card` gives a `redirectUrl`; `pix` follows the specification of the Banco Central do Brasil: BRL only, no capture, a txid of 26 to 35 letters and digits, an immediate charge or one with a due date, a BR Code checked with its CRC16 before the payer sees it, and refunds by `endToEndId`. `readBrCode`, `brCodeOf`, `crc16`, `isTxid`, `isEndToEndId` and `txidOf` are exported.
- `paymentGatewayOf({ name, methods, charge, find, capabilities })` makes a gateway. Before the gateway's own code runs, it refuses with `InvalidPaymentRequest` an amount that is not a positive integer, a currency the method does not take, an input its blueprint rejects, a capture above what was authorized, and a refund above what was captured or in another currency. A method it does not take throws `PaymentMethodNotSupported`, and a capability it does not declare `PaymentCapabilityMissing`. The exceptions are of the layer `service`; a webhook it does not trust throws `InvalidWebhookSignature` of `@afora/core`.
- `paymentRouterOf({ card: a, pix: b })` joins gateways into one service: each method goes to its gateway, a method with no route throws `PaymentMethodNotSupported`, and each webhook goes to the gateway of its route.
- `@afora/payments/testing` has `memoryGateway()` (card and Pix, every capability, no network) and `paymentGatewayContract({ describe, it, expect }, settings)`, the contract test kit, built on `serviceContract`. It tests only what a gateway declares.
- `@afora/payments/std`, experimental, has `stripe(...)` (card over Stripe's HTTP API through `fetch`, with webhooks verified by `verifyWebhook` of `@afora/core/adapters`) and its catalog builder `stripePayments(...)`, named in the package's `"afora".services` field; and `apiPix(...)`, a gateway over the Pix API specification for any provider that follows it, with OAuth2 client credentials and mutual TLS from the `fetch` the application passes. Each is promoted to stable when the kit also passes against the provider's test mode or sandbox in a scheduled CI job. A gateway published by a third party exports a gateway made with `paymentGatewayOf`, runs the kit, and names itself in its own `"afora".services` field.
- `capture` and `refund` read the payment again with the gateway's `find` and check the amounts, the currency, the status and the `endToEndId` it holds; a copy of the payment that disagrees with them (an older one, or one edited) is refused with `InvalidPaymentRequest`. The refund id rule of 1 to 35 letters and digits is Pix's; other methods take any id of 1 to 255 characters.
- Capabilities of a router are per method: `has(capability, method)` answers for the route of `method`, and a capture or refund whose route lacks the capability throws `PaymentCapabilityMissing`. `paymentsOf(...methods)` types the `"payments"` service for methods of third-party packages; `Payments` is `paymentsOf(card, pix)`. `charge` requires `input` in its type when the method's input has a required field.
- Captures and refunds of one payment run one at a time within a process (the provider keeps the cap across processes); what `find` gives is checked (`InvalidPaymentResponse` for nothing, a malformed payment or another id); `has(capability, method)` follows the method's rules; `readBrCode` refuses field `63` before the end and a location in a BR Code that is not dynamic; one Stripe refund gives one `refunded` event.
- The kit exercises each declared capability and reads its effect back with `find`, `capture` and `refund` per method; `settle` is required when a gateway declares `capture` or `refund`, `subscription` when it declares `subscribe`, and `unexercised` names on purpose what a test account cannot exercise.
- The Stripe adapter converts amounts between ISO 4217 minor units and Stripe's own form (ISK and UGX as a multiple of 100, MGA in whole units) and refuses before any call an amount with no exact form there; a `refund.created` or `refund.updated` event is `refunded` only when the refund succeeded. The webhook options of `stripe` and `apiPix` are checked when the adapter is made.
- `webhookOptionsIssue(options, where)` in `@afora/core/adapters`: the check `http({ webhooks })` makes of one webhook entry, for an adapter with webhook options of its own. Additive.
- `@afora/payments` is built, tested and published with the other packages; `bash scripts/release-setup.sh` has to be run once by hand for it before its first publish.

### Deployed afora applications as services, by URL, as data (#315)

- `afora.json` takes `remotes`, additive for `version: 1`: `{ "payments": { "spec": "https://payments.example.com/.afora/contracts", "baseUrl": "https://payments.example.com", "headers"?: { "authorization": { "env": "PAYMENTS_TOKEN", "prefix": "Bearer " } } } }`. A remote is a service of the application: a use case lists it in `dependencies` and calls it typed by its contracts, and `describe()` lists it. `afora.schema.json` gains the key; `validateSpec` checks it without reading anything (`invalid_remote_url`, `remote_credential`, `invalid_remote`, `duplicate_name`). Credentials are named as environment variables of the caller, never written in the spec or the document. See [Deployed applications as services](docs/afora-json.md#deployed-applications-as-services).
- `afora generate` (and `afora-codegen generate`) reads the document of each remote, an `https:` URL (`http:` only to the machine itself) or a JSON file of the project, at most `--max-bytes` within `--timeout`, following a redirect only to the same origin. It refuses a document with code with `remote_code` (a key `import`, `run`, `fn`, `use`, `handler`, `steps`, `implementation` or `extends` where the spec gives it that meaning; a field name, a variant tag or a value of data is never code), validates it as a spec, writes `remotes/<name>.contracts.ts` and a `remoteServiceOf` service in `remotes/<name>.ts`, binds it in `application.ts`, and pins the document with its sha256 in `afora.remotes.lock.json` beside the spec. Any refusal (a `file:` or `javascript:` URL, `http:` to another host, a body too large, a timeout, a redirect to another origin, a pin that is a symbolic link or leaves the project) exits `1` and writes nothing. A use case of a remote that a client cannot call is printed as `skipped`, as `afora client` prints it. A remote named with a reserved word of JavaScript is `invalid_name`.
- `afora check` (with `--out`, where `generate --out` wrote) and `generate --check` read the pin, never the network, and `generate --check` reports a pin no remote needs as stale: a missing, stale or hand-edited pin fails, and a file of a remote that differs from what the pin gives is printed as a diff. `afora_generate` of `@afora/mcp` generates the services from the pin and answers `remote_unpinned` without one; no MCP tool reads the network. `generate()` takes the pinned documents as `options.remotes`; `remoteDocumentIssues`, `remoteDocumentsOfPin`, `remotePinPath` and `documentHash` are exported.
- Not done, by decision: no TypeScript or JavaScript is downloaded, nothing of a document is passed to `import()`, `eval` or `new Function` or compiled (a test reads the fetch path to keep it so), and a remote cannot `import`. `afora client --from <url>` goes through the same fetch path and the same `remote_code` refusal: an `http:` URL to another host, a URL with credentials, a redirect to another origin and a document with code now exit `1`.

### Another application as a service (#314)

- `remoteServiceOf(name, contracts, { transport, requestId? })` in `@afora/core` makes a service from the contracts of another afora application. Its value is the client `clientOf` gives for them, typed by `ContractInput` and `ContractResponse`, so a use case lists it in `dependencies` and calls `this.dependencies.payments.Charge({ ... })`. An application binds it with its `factory` (`services: { payments: Payments.factory }`); `describe()` reports it as `{ kind: "service", ref: name }`, an application without it throws `UnregisteredUseCaseDependency`, and `execute({ payments: fake })` replaces it, as for any service. `transport` is a transport, or a function of the scope of the call that makes one (the address of the callee from an environment); a function that throws fails the call. See [Another application as a service](docs/use-cases.md#another-application-as-a-service).
- A problem that names a declared error of the contract is raised as that class, of layer `Service`, with a frame naming the remote call (`payments.Charge`) after the frames of the caller. Any other answer, and a transport that fails, is one `ContractCallFailed` of layer `Service` with the `status`, the `problem` and the error of the transport as its cause; an input or a response the contract refuses is a `ContractCallFailed` too, its cause the `InvalidBlueprintValue`, so a sink of the caller answers 500 with a masked detail rather than a 400 with the paths of the callee's response. A `transport` function that gives something other than a transport fails the call with `InvalidClientDeclaration`.
- When the callee runs with `debug`, the frames of the trace text of its problem follow the frame of the remote call in `trace` and `toString()`, in order, so the trace of the exception no longer ends at the HTTP edge. They are not exceptions of the chain: `origin`, and the status and the problem a sink gives, are the same with or without `debug` on the callee. Each is marked `remote: true` in `trace` and `toJSON()` (`ExceptionFrame` gains the optional `remote`) and `(remote)` in `toString()`; line breaks and control characters become spaces, and at most 32 frames, 1,000 characters per message and 16 KB in all are kept. Exceptions without a remote cause print and serialize as before.
- Each call sends the request id of the use case call in `x-request-id` (`requestId: "<header>"` names another, `false` sends none): the `requestId` of the context of the call, else one made for the call, the same for every remote call of that use case call, across services and child use cases. `ServiceScope` gains `requestId`, so the factory of any service reads it; an invalid one (in the context, or in a scope made by hand) is replaced by a fresh id. The callee reads it into its context with `context.headers` of its HTTP sink, and the logger of the caller writes a `remote-service` line (debug) per call with the service, the call, the request id, the outcome and the time.
- The types `RemoteService<Contracts>` and `RemoteServiceOptions`. Stable, as `clientOf` and `serviceOf` are.

### Contract tests for properties and use case plugins (#323)

- `propertyContract(runner, Property, { valid, invalid, stored?, converts? })` in `@afora/core/testing` checks a property against what records, stores and schema tools rely on: valid inputs construct and parse to the same value with `safeParse` and `~standard.validate`; the stored value is accepted again unchanged, as reading a row back does (a `preHandle` that hashes again fails here, naming the property), and so is what the `convert` of a `PropertyInput` gives, for `converts`, the `valid` inputs its `accepts` takes and the demo value of `accepts` (the case fails when there is none of them); invalid inputs throw `InvalidPropertyValue` (or another exception of layer `property`, `PropertyRequired` for `undefined`) and parse to issues without throwing; `demo()` is valid; `with(...)` keeps the flags and the static members; a sensitive property is masked by `toJSON()` of a record (an input stored as `undefined` is skipped); and `jsonSchemaOf` accepts the JSON of every stored value (a file, or a stored value that is itself a bigint, a symbol or a function, is skipped; one whose JSON throws fails, and so do valid inputs none of which has JSON). A sensitive property must have a valid input stored as a value, and `converts` must be a list of inputs its `accepts` takes. Every Std property passes it.
- `useCasePluginContract(runner, plugin, { target, options?, missing? })` checks a use case plugin: the shape of `toJSON()`, one class per repository and equal options and its `useCaseOriginOf`, a class that registers in an application which describes it, `UseCaseUnavailable` with `details.missing` for a repository that lacks what `requires` names, `InvalidUseCasePlugin` for options that are not a plain object, and `resolve` of a catalog by name and by `name@version`. Every plugin of `StdUseCases` passes it.
- Both follow the calling convention of `providerContract` (`ContractRunner` first), import nothing of the Std catalog and use only Web APIs. The types `PropertyContractOptions` and `UseCasePluginContractOptions`. A case added later is a minor change, listed here, since it can fail a package that passed before. See [Properties and use case plugins](docs/testing.md#properties-and-use-case-plugins); the custom property recipe and [Plugins](docs/use-cases.md#plugins) run them.

### Package catalogs by convention (#318)

- A package states the providers, stages, event policies and services it gives in an `"afora"` field of its `package.json`: `{ "providers"?: [...], "stages"?: [...], "policies"?: [...], "services"?: [...] }`, each entry as the catalog flags take it, `module` defaulting to the package and a relative one being a path inside it. `@afora/drizzle`, `@afora/dynamodb`, `@afora/hono`, `@afora/fastify`, `@afora/express`, `@afora/elysia`, `@afora/ws` and `@afora/mcp` have it, generated from the arrays they export (`bun scripts/afora-fields.ts`), and a test in each keeps the two equal.
- `discoverCatalog(root)` of `@afora/codegen` reads the field of each package the project lists in `dependencies` or `devDependencies`, and of the project's own `package.json`, as JSON: nothing is imported. It reads only from `<root>/node_modules` and only a package really inside the root: a dependency of a dependency, a package linked from outside the root and a `module` that leaves its package are not read. Each entry carries its `package`. A field that is not an object is an `invalid_afora_field` issue; a bad entry and a name two packages give are `invalid_provider_catalog`, `invalid_stage_catalog`, `invalid_policy_catalog` or `invalid_service_catalog` issues naming the packages, and nothing is chosen silently. `mergeCatalogs` adds the catalogs of the flags.
- A `module` or `tables.module` of a dependency's field is refused, as an issue of the catalog, when it could leave the package or is not a package: a `..`, `.` or empty segment (`evil/../../outside.js` too), a `%` (`./a/%2e%2e/x.js`), `?`, `#`, backslash or control character, an absolute path, a URL or scheme (`file:`, `data:`, `node:`) and a module built into the runtime (`fs`, `bun`).
- `afora-codegen check`, `generate`, `validators`, `client` and `diagram`, and `afora-mcp`, use it by default: a project that installs `@afora/drizzle` and `@afora/hono` validates `{ "use": "drizzle" }` and `{ "sink": "hono" }` with no flag. `--providers`, `--stages`, `--policies` and `--services` add to it, an entry of a flag replacing a found one of the same name with a line that says so, and `--no-discover` turns it off. `afora_catalog` re-reads it on each call, so a package installed while the server runs is listed without a restart, with its `package`. `afora.schema.json` is unchanged. See [Catalogs](docs/cli.md#catalogs).

### One command line: `@afora/cli` (#319)

- A new package, `@afora/cli`, with one binary, `afora`: `check`, `generate [--check]`, `extract`, `schema lock|check`, `validators`, `diagram`, `client`, `init` and `mcp`, plus `--version` and `--help`. Each command runs `main(argv)` of the package that owns it, which `@afora/codegen/cli` and `@afora/mcp/cli` now export, so `afora check|generate|extract|schema` give the output and exit code of `afora-codegen`. The arguments are parsed once with `parseArgs`: an unknown command or flag exits `2` with the usage on standard error, `--help` exits `0`.
- `@afora/codegen` is a dependency at the same version, and `@afora/mcp` an optional peer: without it, `afora mcp` exits `1` and prints the command that installs it. `afora` never installs a package, never runs `npx` or `bunx`, and never looks for a command on the `PATH`. `afora --version` prints the versions of `@afora/cli`, `@afora/codegen` and `@afora/mcp` and of the `@afora/core` the project resolves, with a warning when it is outside the peer range.
- `afora-codegen` and `afora-mcp` stay, with the same arguments and output; their usage names the `afora` equivalent. The README and [Command line](docs/cli.md) now use `afora` (`bun add -d @afora/cli`), with the old binaries as aliases. `bun run smoke` runs `afora --help` and `afora check` on Node.
- The output is the plain output of `afora-codegen`; a terminal interface comes later.
- `main(argv, { bin })` of `@afora/codegen/cli` takes the command that was typed, and `afora` passes its own: the usage and the hints (`run afora generate`, `write it with afora schema lock`) name it, and `afora init` writes `afora check && afora generate --check` (as does any `init` in a project that lists `@afora/cli`). With an isolated linker a project that lists only `@afora/cli` has no `afora-codegen`; calling it directly needs `@afora/codegen` as a direct dependency.
- When a package that `@afora/codegen` or `@afora/mcp` imports is missing (a peer such as `@afora/core` or `typebox`), `afora` names that package and its install command, not `@afora/codegen`; a subpath it lacks (an older `@afora/core`) says that the package is too old.
- The first publish (`scripts/release-setup.sh`) and the release workflow pin every `workspace:` range of the packages to the released version through `bun scripts/release-channel.ts pin-workspace <version>`, so `@afora/cli` is not published depending on `workspace:*`.

### Webhooks in every HTTP sink (#329)

- `webhooks` is now an option of every sink that serves HTTP (`@afora/hono`, `@afora/fastify`, `@afora/express`, `@afora/elysia`), through `HttpOptions`, `HTTP_OPTION_KEYS` and `httpOptionsIssue`. `compileRoutes` verifies the signature over the raw body before anything is parsed (401 `InvalidWebhookSignature`, 500 `WebhookSecretMissing`), strips undeclared keys with `unknownKeys: "strip"`, refuses at build a webhook route that reads an input key from the path, the query, a header or a cookie, or that has no body, and adds the signature headers, the `401` and `x-afora-webhook` to the OpenAPI document. An `afora.json` with `webhooks` under `{ "sink": "fastify" }` (or `express`, `elysia`) is now served with its verification. See [Webhooks](docs/outputs.md#webhooks).
- `verifyWebhook`, `signatureHeadersOf`, `WEBHOOK_SCHEMES` and the types `WebhookOptions`, `WebhookRequest`, `WebhookFailure` and `WebhookScheme` move to `@afora/core/adapters`; `InvalidWebhookSignature` and `WebhookSecretMissing` to `@afora/core`. `@afora/hono` re-exports all of them under the same names, so nothing changes for its users; `HonoOptions` is now `HttpOptions`, which holds `webhooks`.
- `HttpRequest` gains an optional `bytes()`, the body as it was received, which a webhook route reads in place of `text()`; `CompileRoutesSettings` gains `bytes` (the requests of the sink have it; without it a webhook route throws `InvalidOutputStage` at build, since a body re-encoded from parsed text is not what was signed) and `bindings(request)`, where secrets are looked up before `process.env` (read through `globalThis`, never imported). Each first-party sink implements it: Hono and Elysia from the `Request`, Fastify through a content type parser that keeps the buffer of those routes, Express through `express.raw()` on those routes. `@afora/express` exports `RawBodyAlreadyRead`, the 500 of a webhook body another parser of the app already read.
- `@afora/express` takes a `bodyLimit` option (bytes, 1 MiB by default, as Fastify's `bodyLimit`) for the body of its webhook routes; a larger one is a 413 problem `RequestBodyTooLarge` (new export), with or without an `app` hook.
- The timestamp check of `"stripe"` and `"standard-webhooks"` now reads the clock of the core (`currentTime()`, set by `configure({ clock })`, `manualClock` or an application's runtime) instead of `Date.now()`. Nothing changes unless a test or an application sets the clock, in which case the `tolerance` is measured against that clock.
- `httpProviderContract` gains a webhook group: a good signature runs the operation; a bad signature, a stale timestamp, a changed body and a missing secret answer 401 or 500 before the use case runs; a webhook route with a path parameter throws at build. The four first-party sinks pass it.

## 27.1.0-beta.2 — 2026-12-09

### Contracts served by the backend (#311)

- The HTTP sinks take a `contracts` option (`@afora/hono`, `@afora/express`, `@afora/fastify`, `@afora/elysia`, through `HttpOptions`). With it, a `GET` at `contracts.path` (`/.afora/contracts` by default) answers an `afora.json` document (`version: 1`): each use case of the output with the route it is served at, its input, response and declared `errors`, and the records, entities and exceptions they name. Off by default; without it the path is a 404.
- By default only the operations with no `access` or `{ public: true }` are listed. `access: "all"` lists the others too: their route, input, response and errors, never their `access` rules. `include` lists only the operations it names, by id or use case name; a name that matches none, or only operations `access` leaves out, throws `InvalidOutputStage` when the sink compiles its routes, with the reason. A use case held by two operations is listed once, at the route of the first.
- The document is checked as a spec when the routes are compiled. Names that are not PascalCase, that `@afora/core` exports, or that two declarations share (use cases, records, entities and exceptions have one namespace), keys a spec cannot write, and an entity whose `idOf` property is neither a string (`key`) nor an integer (`serial`) throw `InvalidOutputStage`, naming each clash; nothing is renamed. A `contracts.path` or `docs.path` that the pattern of a `GET` route matches (`/.afora/{name}`) throws as an equal path does.
- The route checks no access of its own: whoever reaches the server can read the document. It holds no repository, provider, environment, step, `import`, command, output, `access` or exception message. A sensitive key or property is described by its type, never with a value, at any depth: an object it holds is `json`, a list `json[]`, an enum `string`. What it does hold is public: the `description` and `tags` of each use case, enum values, and the options of `with` (`examples` and `default` included) of the properties that are not sensitive.
- `contractsDocumentOf(operations, options)` in `@afora/core/adapters` gives the same document; `RouteTable` has the matching `contracts` route, which the sinks mount as they mount `docs`.
- `afora-codegen client --from <url | afora.json> [--out dir] [--max-bytes n] [--timeout ms] [--allow-skipped]`, with the catalog flags of `generate`, writes `contracts.ts` (a `contractOf` per use case, with the blueprints, the JSON of the records and entities, and the exceptions it names) and `client.ts` (`client({ transport })`, `clientOf` of them all), importing only `@afora/core/client`. A URL (`http` or `https` only, redirects included) is fetched as JSON, at most 1,000,000 bytes and 30 seconds by default, and validated as any spec; nothing is loaded or run from it, and a document from a URL may not `extends` another spec. An answer that is not a 2xx, not JSON, too large, too slow or not a valid spec exits `1` and writes nothing. A use case the client cannot call (a standard use case, one without a route, a response that is a list of values other than objects) is reported and left out, and the command exits `1` after writing the rest, unless `--allow-skipped`. `generateClient(spec, extended?, options?)` gives the files and the issues without writing (`GeneratedClient`); its `GenerateClientOptions` are the `CodegenOptions` (the catalogs) and `dir`, and it throws `InvalidSpecError` for a spec that does not validate.
- In the spec, `implementation` of a use case is now optional: a use case without it is a contract, which `generate` writes as `contractOf` (without its `access`, which the server enforces). A contract with `context` or `dependencies`, a command that names one and a use case that depends on one are `contract_only` issues. `afora.schema.json` changes accordingly, and so does the type `UseCaseSpec` of `@afora/codegen`: `implementation` is optional, so code that reads it handles `undefined`. A contract is not part of the generated application, so `extractSpec` of it does not give the contract back.

### `@afora/mvc`: use-case contracts bound to views (#312)

- A new package, `@afora/mvc`. `controllerOf({ client, bindings })` takes a client made by `clientOf` and bindings `{ [name]: { contract, view } }`, and holds the state of each binding, typed from its contract: `idle`, `pending`, `success` with the checked response, or `failure` with an instance of a class of the contract `errors`, a `ContractCallFailed` or an `InvalidBlueprintValue`, and the `issues` it carries. See [Views over contracts](docs/views.md).
- `call(name, input, { signal }?)` checks the input with the blueprint of the contract before the call: an input the blueprint refuses goes straight to `failure` with its issues, and no request is made; a value the client refuses itself (a path value of `""`, `"."` or `".."`) goes `pending`, then `failure`. It resolves with the state the call ends in; a failed call does not reject. `state(name)`, `subscribe(name, listener)` and `handle(name)` read the state. Every listener is given every state in order, even when a listener calls again, and overlapping calls give `pending` once. A listener that throws is reported to `onListenerError` and does not stop the others. The `issues` of a failure keep only the items shaped like an issue, since they can come from a server.
- `mount(controller, host)` mounts the view of each binding (`controller.views`) on a `ViewHost` (`mount(view, handle)`, which returns `unmount`). Its unmount removes every listener added through the handles it gave, whether or not the view host removed it. `mount` and `ViewHost` are in `@afora/mvc/experimental` until one view host outside this repository passes the contract test.
- `@afora/mvc/testing` has `memoryViewHost()`, the reference view host, which records every state it is shown, and `viewHostContract({ describe, it, expect }, () => host)`, the contract test of a view host.
- The package imports nothing from `@afora/core` beyond `@afora/core/client`, which a test over its sources checks. `bun run docs:code` now resolves the other entries of a package (`@afora/mvc/testing`) to its `src`.

### A typed client of contracts (#306)

- `clientOf(contracts, { transport })` in `@afora/core/client` (and `@afora/core`) gives one function per contract, typed by `ContractInput` and `ContractResponse`. Each checks the input with the blueprint of the contract before the request, sends it as the `route` says (`{name}` segments of the path, query, headers and cookies, the JSON body), and resolves with the response checked by the response blueprint or list. A `204` route resolves with `undefined`, and the keys a route sends as cookies (`setCookie`) are left out of the result. See [Calling a contract](docs/use-cases.md#calling-a-contract).
- An invalid input, a path key with no value, a path value of `""`, `"."` or `".."` (which the URL parser would not keep as one segment) and a response that does not fit throw `InvalidBlueprintValue` with the `issues`, before any request for the input.
- A problem that names a class of the contract `errors` is raised as that class, with the `detail` as its message; its `details` are always an object, `{ issues? }`, with the `issues` of the problem when they are a list. Any other answer, and a failed transport, is `ContractCallFailed` (layer `interface`) with the `status` and the `problem`, a `ContractProblem` whose fields the client checked.
- Each call takes `{ signal }` as an optional second argument, which reaches the transport in `TransportRequest` and, through both transports, `fetch` or the handler `Request`.
- The exported types are those code names: `ClientOf`, `Transport`, `TransportRequest`, `FetchTransportOptions`, `HandlerTransportOptions` and `ContractProblem`.
- Two transports: `fetchTransport({ baseUrl, fetch?, headers? })` over the network, and `handlerTransport(handler, { baseUrl?, headers? })` for anything with `fetch(request)`, such as a Hono app, in the same process. A contract without a route path is refused by the types and by `InvalidClientDeclaration`.
- `@afora/core/client` still reaches no module only a server runs, and the size of its bundle in `bun run bench:guard` is unchanged.

### Test data and assertions on events (#310)

- `exampleOf(blueprint, overrides?)` in `@afora/core/testing` gives a valid input for a blueprint. Each required property comes from its sample (its `default`), nested blueprints, records and lists included, and the optional keys are left out. `overrides` are checked with the rest (`InvalidBlueprintValue`), and a required property with no `default` throws `MissingSample`, naming the key. See [Test data](docs/testing.md#test-data).
- `factoryOf(Class, defaults?)` gives `build(overrides?)` and `input(overrides?)` for a record or an entity class. `sequence((n) => ...)` gives a value per build, and each unique key of the class gets a numbered sample, so two builds do not collide.
- `sequentialIds()` gives ids that count from `00000000-0000-7000-8000-000000000001`. `testApplicationOf(app, { ids })` sets it as the id generator of that application only.
- `eventsOf(source)` takes the events of an entity, a use case or a `memoryPublisher()` as `{ name, topic?, payload }`. `expectEvents(source, names)` asserts their names in order and empties the queue; when they differ, `UnexpectedEvents` lists what was raised.

### `@afora/core/experimental` settled (#305)

The experimental entry now says, for each export, what would promote it. It is outside the compatibility policy, so these changes are not breaking, but code that imports the names below needs the change in Migration.

- `stageDescriptionOf`, `providerDescriptionOf`, `eventPolicyCatalogOf`, `propertyLineageOf` and the type `PropertyLineage` move to `@afora/core/adapters`, stable. Their signatures do not change.
- The deprecated re-exports are removed from `@afora/core/experimental`: `jwtOf`, `InvalidJwtOptions` and the types `Jwt`, `JwtOptions`, `DescribedJwtOptions`, `JwtAlgorithm`, `JwtSubject`, `JwtTokenOptions` (stable in `/adapters` since #186), and `selectRows`, `matchesQuery`, `sameValue`, `prepareQuery` (stable in `/adapters` since #262).
- The types `AbstractPropertyConstructor` and `IPropertyCollection` are removed. Nothing named them.
- Each export left in `src/experimental.ts` has a `// promote when:` comment right above it, and a new one comes with that comment: `src/experimental.test.ts` fails without it. [API tiers](docs/api-tiers.md#aforacoreexperimental) lists every export with its condition.

#### Migration

**The promoted helpers.** Before:

```ts
import { propertyLineageOf, stageDescriptionOf } from "@afora/core/experimental";
```

After:

```ts
import { propertyLineageOf, stageDescriptionOf } from "@afora/core/adapters";
```

The same goes for `providerDescriptionOf`, `eventPolicyCatalogOf`, `PropertyLineage`, and the JWT and query helpers that `/experimental` still re-exported. `eventPolicyDescriptionOf` stays in `@afora/core/experimental`.

**The two removed types.** `IPropertyCollection` was `Record<string, AnyPropertyConstructor>`: write that instead. `AbstractPropertyConstructor` has no replacement; name a property class with `PropertyClass` or `AnyPropertyConstructor`.

### Validators for a client (#301)

- `afora-codegen validators [afora.json | <file.ts>#App] [--out dir] [--allow-skipped]` writes one validator per property, blueprint, record and entity, for a client that should not load `@afora/core` or TypeBox. A record or an entity `Name` gives `NameJson`, which checks what its `toJSON()` gives, and the inline input and response of a use case `Name` give `NameInput` and `NameResponse`. Any name a spec allows works, `Validator` included, and the code type-checks on a strict client without the DOM library (a file is typed `FileLike`). Each validator has `safeParse` and `~standard` (Standard Schema V1, vendor `afora`) and exports its output type; the folder holds a `runtime.ts` they share. See [Validators for a client](docs/client-validators.md).
- A validator gives what the blueprint gives for every value: the same value, with the steps of the Std properties (trim, lowercase, `toSlug`...), or the same issues (`code`, `path`, `message`, `source`, order, at most 100). A differential test of `@afora/codegen` compares both on more than 120,000 values of ten fixtures (twelve specs), and another checks the messages, keywords and formats the runtime copies against TypeBox, and its `toSlug` against the one of `@afora/core`.
- 7.2 kB gzipped for the flat object of the benchmarks with its runtime, against 57.4 kB for `@afora/core/client`, and 8.3 kB for a form of forty fields: the runtime is about 7 kB, paid once, and a validator adds 0.2 to 1.1 kB. `bun run bench:guard` holds them under 8 kB (`afora-aot`) and 10 kB (`afora-aot-realistic`). A validator checks and normalizes a value; records, entities, `unique` keys and use cases stay on the server.
- What has no validator is reported, never dropped: an opaque property (a `propertyOf` with steps of its own, `jsonOf({ schema })`, `SchemaProperty`), a field or a variant of a blueprint that holds a record, a schema with a keyword or format the runtime does not check, what `@afora/core` refuses to build (`build_failed`), and what uses them. The command prints each and exits `1`, unless `--allow-skipped`.
- `generateValidators(spec, extended?, { dir? })` and `generateApplicationValidators(app, { dir? })` in `@afora/codegen` give the same files and issues, and write nothing.
- `validateSpec` refuses `__proto__`, `constructor` and `prototype` as field keys (`reserved_key`), which `@afora/core` refuses as keys of a blueprint. A field `__proto__` was dropped by `generate` without a word.

### Typed MCP results (#307)

- Each tool of `mcpTools` has an `outputSchema`, the JSON Schema of the operation response as it is sent, inline like `inputSchema`. `McpToolDefinition.outputSchema` is optional on the type. A response made by `listOf` is described as `{ items: [...] }`, since MCP asks for an object, and a sensitive key as it is sent, the string `"********"`.
- A call answers `structuredContent` with the response, valid against the `outputSchema`, beside the text content, which stays as it was (an array for a list). Sensitive values are masked in both, and an error result has none. Before, a result had the text content only. See [Expose an output as MCP tools](packages/mcp/README.md#expose-an-output-as-mcp-tools).
- `toTypeScript(tools)` in `@afora/mcp` gives the text of a `.d.ts` for a tool list, one function per tool typed from its schemas with its description as a doc comment, for `mcp.tools` or the tools a client read with `tools/list`. Its grammar is small (objects, arrays, unions, string, number, boolean, null), and a schema outside it is `unknown` with a comment saying why. See [Typed results and declarations](packages/mcp/README.md#typed-results-and-declarations).

- `responseSchemaOf(response)` in `@afora/core/adapters` gives the JSON Schema of a use case response as a sink sends it: `toOpenAPI` of it, with the keys a record declares `sensitive` marked `writeOnly` also where the record's blueprint, or one derived from it (`join`, `sliceOf`, `optionalOf`), is used outside the record. `mcpTools` builds `outputSchema` from it, so such a response validates on the client. See [API tiers](docs/api-tiers.md).
- `toTypeScript` types an object with no keys that takes no others as `Record<string, never>`.

### Diagrams of a spec (#308)

- `diagramOf(spec, { format, view })` in `@afora/codegen` draws an application as Mermaid or PlantUML text. `entities` gives the entities and records, their keys (unique ones marked `UK`, sensitive ones marked `sensitive`, never with a value or an example) and their relations; `operations` gives the outputs, commands and use cases with their declared route and access, and what each use case uses and throws; `events` gives the entity events, the commands whose `events` (a policy, a handler or `manual`) takes them, and the publishers they reach. The output is sorted and has no dates, and a spec and the application generated from it draw the same. The node names are not part of the contract.
- `afora-codegen diagram [afora.json | <file.ts>#App] [--view] [--format] [--out]` prints it, with exit `2` for an unknown view or format and `1` for an invalid spec. See [the command line](docs/cli.md#afora-diagram).
- `afora_diagram`, a read-only tool of `@afora/mcp`, gives it to an agent, from `afora.json` or the application.

### Setting up an agent (#309)

- `afora-codegen init --agent claude|agents|cursor [--app] [--dry-run] [--force]` writes, inside the project, the MCP entry of the client (`claude` and `cursor`; `agents` has none), a block of instructions between markers and an `afora:check` script, which never touches a `check` script of the project. It merges into the files that are there, and a second run changes nothing. An `afora` MCP entry or an `afora:check` script that someone changed is refused, and nothing is written, unless `--force` is given; the block between the markers belongs to `init` and is rewritten on each run. A file that links to another file of the project is written through the link; a path that resolves outside the project, or into `node_modules` or `.git`, is refused, and then nothing is written. See [the command line](docs/cli.md#afora-init) and [Building with an agent](docs/building-with-an-agent.md).
- `afora-codegen generate --check` writes nothing and exits `1` when a generated file differs from what the spec gives, printing `stale <path>` for each. See [the command line](docs/cli.md#afora-generate).
- `afora_docs`, a read-only tool of `@afora/mcp`, serves the documentation packaged with the installed version: the list of pages, a page by name from that list, or the pages that contain a term. A name is never read as a path.
- `@afora/mcp` ships the pages of `docs/nav.json` under `docs/`, except the ones about the repository (contributing, the brand, the site, the benchmark tables), and `llms.txt` at its root, an index of them with one line each.
- No afora package declares an install script (`preinstall`, `install` or `postinstall`), and a test keeps it so: installing one runs no script of afora and writes nothing into the project.

### Services by catalog, and a contract for services (#313)

- `services.<name>` in `afora.json` also takes `{ "use": "<name>", "options": { ... } }`, which names a builder of the service catalog the way `provider.use` names a provider. The `import` form keeps working. See [Services from a catalog](docs/afora-json.md#services-from-a-catalog).
  - The catalog is a module given with `--services` to `afora-codegen` and `afora-mcp`, exporting `services` (or a default export): entries `{ name, module, export, description?, options? }`, where `options` is the JSON Schema of the builder's options.
  - The validator checks the options against that schema, `{}` when they are left out, and refuses an entry whose `options` is not a JSON Schema. `"options": {}` normalizes to no options. An unknown `use` is `unknown_service`, options that do not fit are `invalid_service_options` at the key that fails, a service with both `use` and `import` is `invalid_service`, and a bad entry is `invalid_service_catalog`.
  - The generated application calls the builder with the options (`services: { mail: smtpMail({ ... }) }`), and the use case types the service by what the builder's factory makes.
  - `afora_catalog` of `@afora/mcp` lists the services of `--services`, each with its description and the schema of its options.
  - `loadCatalog(path, key)` of `@afora/codegen` reads a catalog module, as the four flags of both CLIs now do.
- `serviceFactoryOf({ name, options, create(scope, options) })` in `@afora/core/adapters` makes a service factory that says where it comes from. `create` gets a frozen copy of the options, which are kept exactly as given (defaults go inside `create`; keys valued `undefined` are dropped) and are public: secrets go through `scope.environment(...)`. `describe()` reports a service made with it as `{ from, kind: "catalog", use, options }` (a factory written by hand stays `{ from }`), so `extractSpec` gives `{ "use": ..., "options": ... }` back without an `imports` entry; given the catalog (`extractSpec(app, { services })`), it refuses a `use` the catalog does not list. The type is `ServiceDescription`. See [Services](docs/use-cases.md#services).
- `serviceContract({ describe, it, expect }, { name?, use?, key?, create, cases, failure?, scope? })` in `@afora/core/testing` runs the cases a kind of service declares (each `{ name, run(service, expect) }`) against an implementation, with the checks every service shares: `create` may be sync or async, two calls do not give the same value, nothing leaks between two values, and what the service throws is an `Exception` of the layer `service` (or wrapped into one with `guard`), so `statusOf` and the problem carry `layer: "service"`. With `use`, it checks that the factory is described by that catalog name. It watches a service that is a function, nested members and frozen objects. A failure names its case. See [Services](docs/testing.md#services).
- Generated code breaks a service dependency after its key when the line is too long, as Biome formats it.

## 27.1.0-beta.1 — 2026-12-09

Testing an application without touching the process: a test application with a store of its own (`testApplicationOf`), registrations replaced across the graph (`app.with`, `replace`), a clock the test moves (`manualClock`) and runtime services per application and per call (`runtime`, `withRuntime`), among them a `random` source for ids where `crypto.getRandomValues` is missing. A command now registers the use cases it holds, and a repository method that a spy tries to assign says what to do instead.

Sessions that can be ended: all at once through a token version, one per device, and a token checked against its entity on each request, the last two experimental.

The same blueprints on the server and in a client: `@afora/core/client`, `safeParse` on lists and variants, and an exception layer for interfaces. Money in Std, and an index that may look up a sensitive key by equality.

An application that `afora.json` describes further: entities with methods and the events they raise, the wire type of an id, and the parents of an entity, which the delete of a parent cascades to or is refused by. A standard `list` filtered by the keys of a parent, a `create` whose `before` computes keys the input does not take, a journal of the migration plans a provider applied, and MCP tools served over HTTP.

Providers that do more: `@afora/dynamodb` serves declared indexes and adopts a table written by hand, and the query helpers of providers are stable. A plain blueprint makes a smaller browser bundle (57.4 kB gzipped, from 60.4 kB), and `@afora/core` depends on nothing but its `typebox` peer.

### Behavior changes

- `extends` of a package of a workspace (a link in `node_modules` to a directory inside the project) works with a project root, and an `extends` that cannot be resolved is one `invalid_extends` issue on its entry in `@afora/mcp` (#278, #279). See the JSON guide, docs/afora-json.md.
- `invoke` of an output's operation without access rules passes only the context and the caller to its command, as an operation with `access` does (#175). See [Outputs](docs/outputs.md).
- Assigning a method of a repository (`Users.findMany = ...`) throws `RepositoryIsFrozen` instead of the engine's `TypeError`. The actions of a repository are now accessors on the prototype of its declared class, and they cannot be configured (#177). See [Spying on the database](docs/testing.md#spying-on-the-database).

### A test application (#174)

- `testApplicationOf(app, { provider, runtime, seed, strict })` in `@afora/core/testing` gives an application that extends `app`:
  - It has a new `inMemoryProvider()` in place of every provider the app declares, or the `provider` you give, such as a `spyProvider`.
  - It is already started, without becoming the application of the process.
  - It is stopped by `await using`, also when an assertion throws.
  - `seed(app)` runs once it has started. When `seed` throws, the application is stopped and `testApplicationOf` rejects with that error.

  Its type is `TestApplication<typeof App>`, and its options are `TestApplicationOptions`. See [An application and its API](docs/testing.md#an-application-and-its-api).
- `strict: true`: while the application runs, a write (`create`, `update`, `delete`, `restore`, `increment`) through a repository that no application bound throws `RepositoryWrittenOutsideApplication`, naming the application. Reads are left alone. With `AsyncLocalStorage`, the check covers the test that made the application and every use case of that application. Without it, the check applies to the whole process until the application stops.
- `inMemoryProvider().clear(entity?)` empties one entity (`clear("Note")` or `clear(Note)`), or every entity when given no argument. With no argument it also starts the `Serial` ids again at 1. It waits for a running transaction, and `spyProvider` has it too. See [Repositories](docs/testing.md#repositories).

### Replacing registrations (#176)

- `app.with({ repositories, useCases, environments, services, publishers })` gives an application that extends `app`, with the registrations it names replaced by key everywhere in the graph: every use case at any depth, the commands and outputs, `app.repositories`, `context.env` and `get`. `app` itself is left as it is.
  - A repository replacement gives only the methods it changes.
  - A use case is replaced by a function of its input, checked as `execute` is.
  - An environment is checked by its blueprint when `with` is called.
  - A key the application does not register throws `UnregisteredApplicationReference`, and a value of the wrong kind throws `InvalidApplicationDeclaration`.
  - `describe().replacements` gives each one as `{ kind: "opaque" }`.
  - `app.with(replacements, { complete: true })` holds the fake of each repository it replaces to every action the repository declares, and `{ complete: ["Payments"] }` only the keys named; a fake that lacks one throws `InvalidApplicationDeclaration` naming the repository and each missing action. Without it, a method the fake leaves out runs on the real repository. The options are typed `ApplicationReplacementOptions`.
  - The derived application shares the providers of `app`, as `extend()` does, so in a test give it to `testApplicationOf` for a store of its own.

  See [Replacing registrations](docs/applications.md#replacing-registrations) and [Testing](docs/testing.md#replacing-registrations).

### Run and replace (#175)

- `UseCase.run(input, { context, dependencies, replace, events })` builds a new instance and executes it. With `events: true` it gives `{ value, events }` (`UseCaseExecution`). See [Run and replace](docs/use-cases.md#run-and-replace).
- `replace` is a list of `[declaration, replacement]` pairs (`UseCaseReplacements`). A replacement reaches every use case of the call that declares it, at any depth: a use case, a repository (some of its methods), an environment (its variables), `Logger` or a service. Replacements are checked as direct overrides are (`InvalidUseCaseDependencies`), and a replaced use case has its input and response validated. A replacement that no use case of the call declares rejects with `UnusedUseCaseReplacement`, whose `details.replacements` names it, so a renamed dependency cannot leave a test passing against the real one. `app.run`, `command.run` and `command.execute` take the same `replace`. See [the recipe](docs/recipes/override-repository-method.md) and [Troubleshooting](docs/troubleshooting.md#unusedusecasereplacement).

### A clock (#172)

- `configure({ clock })` takes a `Clock`, a function that returns epoch milliseconds. Every read of the current time goes through it: the `createdAt`, `updatedAt` and `deletedAt` stamps, `DateTime.now()`, `publish()` and `archive()`, the millisecond of a default UUID v7, the `iat`, `exp` and `nbf` of a JWT and their checks, the expiry of a query (unless `query.now` is given) and the `until` deadline of a walk. `resetRuntime()` restores the platform clock. The logger's `at` keeps the real time. The ids of the default generator stay in order for the process even when the clock goes back: an id never takes a millisecond earlier than the last one. See [Time](docs/runtime.md#time).
- `manualClock(start?)` in `@afora/core/testing` gives a `ManualClock` that moves only when told: `now()`, `set(date | ms | iso)` and `advance(ms | ClockSpan)`, where a `ClockSpan` is something like `{ minutes: 16 }`.

### Runtime services per application and per call (#173)

- `applicationOf({ runtime: { clock, idGenerator, hasher } })` gives one application its own services. Its use cases, commands, outputs and repositories use them, as do the entities they build and the passwords they hash. An application that extends it inherits them, its own winning each service, and `extend()` keeps them. A service that is not what `configure` takes throws `InvalidApplicationDeclaration`. `describe().runtime` names each service given as `{ kind: "opaque" }`. See [Runtime services](docs/applications.md#runtime-services).
- `withRuntime(services, fn)` gives the services to what `fn` runs, sync or async, and returns what `fn` returns. Calls nest. A service comes from, in order: `withRuntime`, then the application's `runtime`, then `configure`, then the default. The services follow `await` through `AsyncLocalStorage` where the runtime has it (Bun, Node, Deno, Workers with `nodejs_compat`). It is looked up the first time a scope is entered, never at import. Where there is none (a browser), the services cover only the synchronous part of `fn`, up to its first `await`. See [Per application and per call](docs/runtime.md#per-application-and-per-call).
- A sink's authenticator runs before any use case, so a JWT it verifies reads the clock of `withRuntime` around the request, or of `configure`, never the clock of the application's `runtime`.

### A random source for ids, and a named error without crypto (#282)

- Added: `random`, a runtime service, `(bytes: Uint8Array) => void`, that fills the bytes of the default ids. It is given to `configure({ random })`, `withRuntime({ random }, fn)` and the `runtime` of an application (shown by `describe()` as opaque), and resolved as the other services are: scope, application, `configure`, platform. A runtime without `crypto.getRandomValues` can now make ids without touching `globalThis`. `RandomSource` is its type. See [Runtime](docs/runtime.md#the-random-source).
- Fixed: where `crypto.getRandomValues` is missing (React Native with Hermes), the first id threw an opaque `TypeError`. It throws `RandomSourceRequired` now, whose message names `expo-crypto`, `react-native-get-random-values` and `configure({ random })`.

### A repository says why it cannot be patched (#177)

- `RepositoryIsFrozen` (layer `repository`, `details: { repository, member }`) is thrown when a method of a repository is assigned. Its message names `spyProvider`, the overrides of `execute` and [Spying on the database](docs/testing.md#spying-on-the-database). A spy that redefines the property (`vi.spyOn`, `jest.spyOn`) throws it too: a repository is now a `Proxy` over the frozen object, with `set` and `defineProperty` traps and no `get` or `has` trap, so reads, `in`, `instanceof` and its identity are those of the object. `spyOn` of `bun:test` does not go through a `Proxy` and keeps Bun's own message (`does not support accessor properties yet`); it never replaces the method silently. `delete` of a member changes nothing and does not throw, since vitest and jest restore a failed spy by deleting it. [Troubleshooting](docs/troubleshooting.md#testing) lists the message of each runner, and the answer is the same for all of them: spy on the provider, or replace the method for one call.
- The bench compares three repository rows with the base on a pull request (`findById`, `update` and a use case's `findById`, awaited, on an in-memory store of 1,000 rows); a row over 1.1x its base fails, as `blueprint.safeParse` does. `examples/interop` runs vitest and jest on a repository (`bun run test:interop`).

### A command registers its use cases (#194)

- Registering a command in `applicationOf({ commands })` also registers the use cases it holds, whether written by hand or made by a use case plugin (`ctx.create(Posts)`), under their `useCaseName`. They go through the checks of any other use case: their dependencies must be registered, and two different use cases with one name throw `ApplicationConflict`. Listing one in `useCases` as well stays valid, and the class is registered once. The type of `app.useCases` does not change: reach such a use case as `app.commands.Blog.useCases.create`. See [Commands](docs/commands.md) and [Applications](docs/applications.md).
- It registers the exceptions those use cases declare as well (their `errors`, and the `throws` of a standard use case and of its `before` and `after` hooks) under their `name`, so they need no listing in `exceptions`. Listing one there stays valid, and two different exceptions with one name throw `ApplicationConflict`. An exception that no registered command holds still has to be in `exceptions` (`UnregisteredApplicationReference`). See [Commands](docs/commands.md) and [Applications](docs/applications.md).

### Tokens and sessions (#193, #215)

- `token.versionFrom`, a new option of the `token` of `login`, `refresh`, `logout` and `changePassword`, names a required, integer, `sensitive` key in the `change` list of the entity. `login` and `refresh` copy its value into each refresh token, and `refresh` refuses a refresh token whose version is no longer the stored one with `UseCaseInvalidCredentials` (401), the answer to any invalid token. `logout` (with `owner: { key: "id", context }`, so it ends the sessions of the caller) and `changePassword` add 1 to it with `increment`, so every refresh token issued before stops refreshing. Access tokens are not read again: one issued before stays valid until it expires, so keep `expiresIn` short. A key that does not fit, or a repository without `increment`, throws `UseCaseUnavailable` at declaration. Without the option nothing changes; turning it on refuses the refresh tokens issued before it, which carry no version, so their sessions sign in again. See [Tokens and sessions](docs/auth.md#tokens-and-sessions).
- `token.rotate: true` (needs `versionFrom`) makes `refresh` add 1 too, so a refresh token is used once. The version belongs to the entity, not to a device: a refresh ends the sessions of the other devices. Of two concurrent refreshes of one token, exactly one succeeds.
- Sessions per device: `login`, `refresh` and `logout` take `sessions`, a repository of an entity with the new `session` record plugin (`subject`, `generation`; `ctx.session`) and the actions `create`, `findById`, `increment` and `delete`. Each login stores a session, and its refresh token carries `sid`, `gen` and `jti`. Experimental. See [Sessions per device](docs/auth.md#sessions-per-device).
- `refresh` uses a session once: it adds 1 to the generation with `increment` and accepts the token only when the stored value is the one it carries plus 1, so the check holds under concurrency on the in-memory provider, drizzle and DynamoDB. A refresh token used again, two refreshes of one token at once included, deletes the session: every refresh token of it is refused. There is no grace window.
- `logout` with `sessions` takes `{ refreshToken }` and ends that session only; a token that does not verify changes nothing. Other devices keep their sessions.
- A `logout` with `sessions` run where no `login` or `refresh` of the same entity and sessions repository is declared throws `UseCaseUnavailable` instead of answering as if it ended the session.
- A `refresh` declared without `sessions` refuses a refresh token that names a session, so a session's token is used once and not after its logout whatever refresh it reaches.
- `sessions` composes with `token.versionFrom` (an increment of the version still ends every session). It throws `UseCaseUnavailable` at declaration with `token.rotate`, without `token.refresh`, or for a repository without the plugin or one of the actions. Without `sessions`, tokens and steps do not change.
- A token checked on each request: the HTTP sinks take `auth.check: { repository, versionFrom }`, JSON beside `auth.jwt`. On each request with a token, the sink reads the entity of the token and answers 401 when it is gone, when its token version is not the one the token carries, or when the read fails, without saying why. A request with no token reads nothing. Experimental. See [Checking the token on each request](docs/auth.md#checking-the-token-on-each-request).
- The repository is the one the application that serves the output registers under that name, bound to its provider (`StageContext.repositories`); `CompileRoutesSettings.repositories`, and the `repositories` hook of `@afora/hono`, `@afora/express`, `@afora/fastify` and `@afora/elysia`, give it outside an application and come first. A name found nowhere throws `InvalidOutputStage` when the output is built. `mcpTools` refuses the option.
- With `token.versionFrom`, the access token now carries the version in its `ver` claim too (it was only in the refresh token), and `token.claims` cannot name `ver` then.
- `afora.json`: `logout` takes `owner` and `token`, and `changePassword` takes `token` (see [Standard use cases](docs/std-use-cases.md#options)). `"sessions": "<Repository>"` names the repository, and an entity takes `"plugins": ["session"]`; `@afora/codegen` validates, generates and extracts it, and counts the numeric change keys of a plugin for `increment`.

### An administrator-only register can take the token keys (#216)

- `register` takes `takesTokenKeys: true`, which lets its input take the keys a token is made from (`token.scopesFrom`, `token.claims`). It is accepted only with an `access` that asks for `scopes`: no `access`, a public one, `authenticated: true` alone or any value other than `true` throws `UseCaseUnavailable` at declaration. A public `register` keeps refusing those keys, and every `register` refuses the key of `token.versionFrom`: a new entity starts at its default version (set it with `values`). `afora.json` takes the option too, checked against the access of the use case. See [Tokens and sessions](docs/auth.md#tokens-and-sessions) and [Standard use cases](docs/std-use-cases.md#options).
- `takesTokenKeys` is checked per process: the record of the keys a token is made from stays per process, across applications, since two applications can share one database. [docs/auth.md](docs/auth.md) says so and why, and a test pins it.

### `jwtOf` is stable (#186)

- `jwtOf`, `InvalidJwtOptions` and the types `Jwt`, `JwtOptions`, `DescribedJwtOptions`, `JwtAlgorithm`, `JwtSubject` and `JwtTokenOptions` come from `@afora/core/adapters` and follow the compatibility policy. `@afora/core/experimental` still re-exports the same objects, each marked `@deprecated`: import them from `@afora/core/adapters`. The ready-made sessions (`login`, `refresh`, `logout` with `StdTokenOptions`) stay experimental. See [API tiers](docs/api-tiers.md) and [Tokens and sessions](docs/auth.md#tokens-and-sessions).

### `@afora/core/client` (#185)

- `@afora/core/client` is a stable entry with what a client needs to declare blueprints and parse values: `blueprintOf`, `listOf`, `optionalOf`, `variantOf`, `enumOf`, `propertyOf`, `exceptionOf`, `ExceptionLayers` and the types `StandardSchemaV1`, `Issue`, `IssueCode`, `ParseResult` and `AnyParsable`. They are the objects of `@afora/core`, so a blueprint made from either entry is a field, a list item or a record of the other, and a project declares its blueprints once for the API and the interface. See [In a client](docs/blueprints.md#in-a-client) and [API tiers](docs/api-tiers.md#the-tiers).
- The entry reaches no module only a server runs (records, entities, repositories, use cases, outputs), and `src/client.test.ts` checks it. That is a guarantee about the module graph, for where nothing tree-shakes, such as an unbundled ESM dev server or a CDN. It does not make a smaller bundle: a bundler that drops unused modules gives the same size from either entry, about 60 kB gzipped, most of it TypeBox. `bun run bench:guard` holds the size of the client entry to a budget in `bench/guard.limits.ts`.

### Contracts of use cases

- `contractOf({ name, blueprint, response, route?, description?, tags?, deprecated?, errors? })` declares the public part of a use case, what a caller needs and nothing it runs with, checked as `useCaseOf` checks it and frozen (the method of the route in lower case). It throws `InvalidContractDeclaration` (layer `use-case`) for what `useCaseOf` refuses and for `dependencies`, `context`, `access` or `steps`. `isContract` tells one apart. See [Contracts](docs/use-cases.md#contracts).
- `implementationOf(contract, { dependencies?, context?, access?, steps?, strictSteps? }?)` implements a contract: the class `useCaseOf` gives for the same settings written inline, so it runs, is served, documented by `openapi` and extracted by `@afora/codegen` the same way. Settings that repeat the contract, and a first argument that is not a contract, throw `InvalidUseCaseDeclaration`. `useCaseOf` is unchanged.
- `recordJsonOf(Record)` is the blueprint of what `toJSON` of a record or an entity gives (an entity's identity included), its sensitive keys as their mask and its nested records as their own JSON, typed as `RecordJsonBlueprint`; one class gives one blueprint, and `InvalidRecordJson` (layer `record`) is thrown for what is not a record class. A response that holds it and is given the record itself is still sent masked. See [The blueprint of toJSON](docs/records.md#the-blueprint-of-tojson).
- `@afora/core/client` exports `contractOf`, `isContract`, `InvalidContractDeclaration`, `recordJsonOf`, `InvalidRecordJson` and the types `UseCaseContract`, `AnyContract`, `ContractSettings`, `ContractInput`, `ContractResponse`, `ContractMethod`, `ContractPath`, `ContractRouteOf`, `RecordJsonBlueprint`, `ResponseOf`, `ResponseValue`, `UseCaseOutput`, `RouteDeclaration`, `RouteMethod` and `RouteSuccessStatus`; `@afora/core` exports the same, `implementationOf` and the type `UseCaseImplementation`. The client entry still reaches no repository, use case execution, environment, logging or output code (`src/client.test.ts` names its new leaves: the check of a route, and `recordJsonOf` with its exception).
- Whether a key of a route is scalar is now read from the TypeBox schema of its property instead of its OpenAPI schema (the same `type` and `format`), so declaring a route no longer loads the OpenAPI walker.

### `safeParse` and `parse` on lists and variants (#188)

- What `listOf` and `variantOf` return, and their `optionalOf` forms, have `safeParse(value)`. It gives `{ value }` or `{ issues }`, the same result and the same issues as `~standard.validate`; for a list, the path of an issue starts at the index (`[1, "id"]`). See [Blueprints](docs/blueprints.md).
- Blueprints, lists and variants, and their `optionalOf` forms, have `parse(value)` too: the value `safeParse` gives, or it throws `InvalidBlueprintValue` (layer `blueprint`, exported by `@afora/core` and `@afora/core/client`). Its `details.issues` are the issues of `safeParse` (not enumerable, as in `InvalidRecordValue`), its message comes from the first, and `statusOf` answers 400. `parse` is not an enumerable key, so a spread copy of a list gets its own. Record classes do not get it: their constructor already throws `InvalidRecordValue`.
- `AnyParsable` is the type of anything that parses: a blueprint, a list, a variant or a record class. It needs only `safeParse` and `~standard`. `AnyBlueprint` does not change.

### Exception layers for interfaces and services (#187)

- `ExceptionLayers.Interface` is the layer of an error of an interface: a page used outside its router, a hook used outside its provider. An exception declares it as any other layer, `exceptionOf({ layer: ExceptionLayers.Interface, ... })`.
- `ExceptionLayers.Service` (`"service"`) is the layer of an error of a service the application calls that is not its own storage. It passes through use cases as any layer does, `statusOf` gives 500 (or the status in `statuses`, or 422 when declared in `errors`) and `problemOf` carries `layer: "service"`. In `afora.json`, an exception may declare `"layer": "service"`. See [Exceptions](docs/exceptions.md).
- [VERSIONING.md](VERSIONING.md#additive-changes) says the set of layers is closed: a package cannot declare a layer of its own, and a new layer ships only in a minor and is listed in this CHANGELOG. Code that switches on `layer` should have a fallback for unknown values.

### Money (#196)

- `ctx.money` (`moneyOf`) holds an amount of money as an integer of the minor unit of its currency, so no floating point rounds it: `1999` is R$ 19.99. `ctx.money({ currency: "BRL" })` is an amount in one currency, and its value, on the wire and in a record, is the integer alone. `ctx.money({ currency: ["BRL", "USD"] })` carries one of the currencies listed, and `ctx.money()` any of them: the value is `{ amount, currency }` (`MoneyValue`). A currency is an ISO 4217 code of three upper-case letters.
- `min` and `max` bound the amount in minor units, and `nonNegative: true` rejects one below zero; an amount is always a safe integer. A value that is not an integer, a currency that is not accepted, or a key missing or extra gives `invalid_value` issues. Options that are not valid (a currency such as `"R$"`, a `min` above `max`) throw `InvalidMoneyOptions` when the property is declared.
- `currencyDecimals(code)` gives the decimals of a currency in ISO 4217 (`currencyDecimals("JPY")` is 0). The property checks and holds a value: no arithmetic, rounding, formatting or exchange.
- `moneyFromDecimal(value, currency)` and `moneyToDecimal(amount, currency)` convert between a decimal string of major units (`"12.34"`) and the integer of minor units, by the decimals of the currency, with no rounding. `InvalidMoneyAmount` (layer `property`) is thrown for a string that is not a plain decimal of that currency or an amount that is not a safe integer. The wire of `moneyOf` is unchanged.
- `afora.json`: a field or a property declaration is `{ "money": { "currency": "BRL" } }`, with `min`, `max`, `nonNegative` and `name`; the validator checks the options as `moneyOf` does (`invalid_money`).
- New exports of `@afora/core`: `moneyOf`, `currencyDecimals`, `InvalidMoneyOptions` and the types `MoneyOptions`, `MoneyValue` and `TMoney`. See [Money](docs/std-properties.md#money) and [Money in afora.json](docs/afora-json.md#money).

### Entities with methods in afora.json (#200, #201)

- `entityOf(blueprint, { emits })` declares the events the methods of an entity raise: a definition, a list, or a function that gives either, so the definitions may follow the class. Nothing queues them and `emit` still accepts an event that is not listed: `emits` tells `describe()`, the spec and the tools built on it which events the entity can raise. `describe().entities.<Name>.events` lists them under `emits`. See [Entities](docs/entities.md).
- `describe().entities.<Name>.implementation` is `"class"` when the registered class adds members of its own (methods, getters) to the class `entityOf` made; an empty subclass is described as the class it extends.
- `afora.json`: an entity names its class written by hand with `implementation` (`{ "import": "../handlers/booking#Booking" }`), and its events take `emits`. `generate` writes `<Name>Base` in `<kebab-name>.entity.ts`, your class extends it, and the repositories, fields, `build` steps and `application.ts` use your class. Extraction gives the same spec back. See [Entities with methods](docs/afora-json.md#entities-with-methods).
- Records take `implementation` too: `generate` writes `<Name>Base` in `<kebab-name>.record.ts`, and the fields, lists, variants and entities that name the record, and `application.ts`, use your class. `describe().records.<Name>.implementation` is `"class"` when the record class declares members of its own. Extraction writes the `implementation` only when `imports` maps `records.<Name>`; without the mapping a record is extracted as before.

### The wire type of an id (#189)

- In `afora.json`, the `id` of an entity declares its type on the wire: a string for `"uuid7"`, `"uuid"` and `"key"`, an integer for `"serial"`. A client built from the spec types an `id` as `string` or `number`, and need not accept any JSON. `toOpenAPI` and `jsonSchemaOf` give the generated entity the same type, and `@afora/codegen` gives it with `idWireTypeOf(entity)` and `catalog().idStrategies`. See [Ids](docs/afora-json.md#ids).
- Each use case says where its ids are on the wire: `useCaseIdsOf(spec, name)` of `@afora/codegen` gives the paths of its input and response that hold an id (`id`, `authorId`, `item.id`, `items[].author.id`), each `"string"` or `"integer"`, and `catalog().useCases` lists the paths of the id of each standard use case's entity. `afora_project` of `@afora/mcp` shows `id: { strategy, wire }` on each entity and `ids` on each operation, from the file or the application, and its drift reports an entity whose ids are made another way. The paths are those `toOpenAPI` describes.

### Parents (#244)

- `repositoryOf({ parents: { courseId: { repository: Courses, onDelete } } })` names the parents of its entities, by the key that holds the id of the parent. Once an application registers both repositories, the `delete` of the parent walks its children. `onDelete: "cascade"` deletes them, and theirs in turn, at any depth, each as its own repository deletes (soft-deleted with `deletion: "soft"`, removed otherwise). `onDelete: "restrict"` refuses the delete while a child is left, with `RepositoryDeleteRestricted` (layer `repository`, 409 from an output, `details: { child, key, id }`); a soft-deleted or expired child does not hold its parent back.
- The delete reads first and writes after: every child is read level by level, and every restriction checked, before anything is written. Then the children are deleted, the deepest first, and the parent last, and their `onDelete` events are queued on the parent. In a command with `transaction: true` the whole delete is one transaction, and a child on another provider makes the command throw `InvalidCommandDeclaration`. Without a transaction, a failure midway leaves the writes already done.
- It does not cover a tree of one entity (a category with a `parentId`), the owner of the children (an `owner` on `delete` checks the parent only) or `restore`, which brings back only the entity it is given. A cycle, an unknown key, a key that does not hold a single value or an `onDelete` other than `"cascade"` and `"restrict"` throws `InvalidRepositoryDeclaration`, and a registered child whose parent repository is not registered throws `UnregisteredRepositoryDependency`.
- `describe()` gives the `parents` of each repository that declares some. `afora.json`: a repository takes `parents`, checked as `invalid_parents`, `unknown_repository` and `parent_cycle`.
- New exports of `@afora/core`: `RepositoryDeleteRestricted` and the type `RepositoryParent`. See [Parents](docs/repositories.md#parents) and [Parents in afora.json](docs/afora-json.md#parents).

### Naming a declared repository (#246)

- `RepositoryInstance<typeof Users>` is the type of a repository `repositoryOf` made, from its declaration: the type of `app.repositories.Users` and of a use case dependency. A helper that takes a repository as a parameter stays in step with the actions it declares, without restating them. See [Repositories](docs/repositories.md).

### A list by a key (#243)

- `ctx.list(Lessons, { where: ["moduleId"] })` lists the children of a parent: each key of `where` is matched by equality, is a required key of the input (a path parameter, for a route) and reaches `findPage` as a `where`. A missing value is invalid input, so `undefined` and `null` never reach the query. It works with `owner`, `orderBy` and `maxLimit`.
- A key the entity lacks, one named twice, one that is optional or sensitive, one that does not hold a scalar value, and `limit` or `offset` throw `UseCaseUnavailable` at declaration. When a declared index of the repository serves the keys with the first `orderBy` as its order, `describe()` names it as `generic.index`. `afora.json` takes `where` in the options of `list`. See [List by a key](docs/std-use-cases.md#list-by-a-key).

### Computed keys (#247)

- `ctx.create(Lessons, { computed: ["position"], before })` takes keys the caller should not choose but the entity requires: the input does not take them, nor do the OpenAPI document and the MCP input schema show them, and `before` gives them back with the input. The entity validates them as any other key. The type of `before` is the input and the computed keys, and it cannot give nothing back; one that forgets a key is an invalid input that names the key.
- `computed` without `before`, a key that is unknown, an identity key, the owner key, a key that holds an entity or one also in `omit` or `values` throws `UseCaseUnavailable` at declaration. In `afora.json`, `options.computed` and `options.before` are written together and survive the round trip. See [Computed keys](docs/std-use-cases.md#computed-keys).

### A sensitive key in an index (#195)

- An index may name a sensitive key among its `where` keys, so a deterministic hash of a personal identifier, such as a national id, is looked up by equality and still stays out of `toJSON`, logs and responses. It cannot be the `orderBy` of an index, as it cannot order a cursor: that still throws `InvalidRepositoryDeclaration`. `repositoryOf` and `afora.json` accept it, and in `afora.json` only a sensitive `orderBy` is `invalid_index`.
- The value never leaves the repository: exceptions (`RepositoryUniqueViolation`, `InvalidRepositoryQuery`), `explain`, scan logs and cursors name keys, not values. Masking does not change. See [Indexes](docs/repositories.md#indexes) and [Indexes and query cost](docs/afora-json.md#indexes-and-query-cost).

### A journal of applied migrations (#157)

- A provider may have a `journal` (`MigrationJournal`): `applied(entity, checksum)` says whether a plan is the last one recorded for the entity, and `record(entry)` records one. `app.migrate({ mode: "apply", lock })` records each plan it applied and did not defer, as `{ entity, plan, checksum, appliedAt }` (`MigrationJournalEntry`), and on a later run does not call `provider.migrate` for a plan that is still the last of its entity: the report says `alreadyApplied: true`, and the rows are walked as before, since the backfill is idempotent.
- The checksum is the SHA-256 of `{ from, plan }` as canonical JSON, where `from` is the entry of the lock the plan was diffed from, so the same changes from another starting shape are another plan, and the checksum is the same on every run and runtime. Only the last plan recorded counts: a key added, dropped and added back is applied again. `check`, a plan without changes and a deferred plan never touch the journal, and a provider without one gets the plan on every run, as before.
- `inMemoryProvider` keeps its journal in memory (emptied by `clear()`, and by `clear(entity)` for that entity). `@afora/drizzle` with `migrations: "apply"` keeps it in a table of its own, `afora_migrations`, so a run in another process over the same database skips the plan too. `providerContract` runs journal cases for a provider with a `journal` (or with `{ journal: true }`).
- New types of `@afora/core/adapters`: `MigrationJournal` and `MigrationJournalEntry`. See [Providers](docs/schema-evolution.md#providers) in Schema evolution and [Storing data](docs/storing-data.md).

### The query helpers of providers are stable (#262)

- `selectRows`, `matchesQuery`, `sameValue` and `prepareQuery`, the rules of `inMemoryProvider` for a provider that filters, orders and pages rows itself, come from `@afora/core/adapters` and follow the compatibility policy. `@afora/core/experimental` still re-exports the same objects, each marked `@deprecated`: import them from `@afora/core/adapters`. See [API tiers](docs/api-tiers.md) and [Repositories](docs/repositories.md).

### `@afora/dynamodb` serves declared indexes (#260)

- `@afora/dynamodb` serves the `indexes` a repository declares from the GSIs of its table and says `capabilities.indexes: true`. The first index of a repository is served by `gsi1` (keys `gsi1pk` and `gsi1sk`), the second by `gsi2`, up to `gsi5`, shared by every repository: a new index needs no change to the table. A read that `explain` plans as `index` is one `Query` on the GSI, and `findCursor` over it pages in DynamoDB (`Limit`, `ExclusiveStartKey`). The option `indexes` names the GSIs (as many names as indexes a repository may declare), or is `false` for a table without them, whose reads query the partition as before. `app.migrate({ mode: "apply" })` writes the keys of the items written before an index was declared. Reads through a GSI are eventually consistent; reads by id and by unique key stay strong. An index with a `sensitive` key in its `where` (#195) keys its GSI partition by the SHA-256 of the values, so the value is in no key attribute. See [the dynamodb README](packages/dynamodb/README.md#indexes).

### `@afora/dynamodb` adopts a table written by hand (#261)

- `dynamoDbProvider({ legacy: { entityPk, markerSk, markerPk? } })` reads a table whose entities and markers a hand-written provider wrote under other keys, as afora-cms did, and moves it while the application runs: reads see both layouts, writes go to the current keys and delete the legacy items in the same transaction, and a unique value stays unique across both layouts during the move, each write checking both markers inside its transaction. `app.migrate({ mode: "apply" })` moves what is left (the provider's `migrate` takes the plan and still writes the GSI keys of #260), and `provider.legacyRemaining(context)` says how many entities are left, which the report of `app.migrate` gives for each entity as `legacyRemaining` (in `check`, what `apply` would move; in `apply`, what is left); once it gives 0, the option is removed. `EntityMigrationReport.legacyRemaining` is present only for a provider with a method `legacyRemaining(context)`. `migrateTable({ client, from, to, contexts, legacy })` copies a table to a new one in the current layout instead, leaving the source as it was. See [the dynamodb README](packages/dynamodb/README.md#adopting-a-table-written-by-hand).

### Advice in `afora_project` (#263)

- `afora_project` of `@afora/mcp` gives `advice`: repositories that list with no declared indexes, `update` on an entity that is not `versioned`, and hand-written use cases that may be a `serviceOf`. Advice, never an error. See [`@afora/mcp`](packages/mcp/README.md#advice).

### MCP tools over HTTP (#245, #217)

- `@afora/mcp`: `fetch(request)`, a new member of what an `mcpTools` output builds, serves its tools over Streamable HTTP, stateless, on web `Request` and `Response`. With an authenticator, a request without a principal is a 401 before the handshake, and `requiredScopes` refuses a principal that lacks a scope with a 403. `@afora/hono`: `mountMcp(app, "/mcp", tools)` mounts it on the app of the `hono` sink. See [Serve over HTTP](packages/mcp/README.md#serve-over-http).
- `@afora/mcp`: `afora_project` reads a stage that `afora.json` names by an import from the application, so its sink, options and hooks show as for a stage written in JSON.

### Editing the specs a project extends (#281)

- `@afora/mcp`: the tools that read, edit, validate and generate a spec take `spec` (`path` for `afora_spec_write`), the path of a spec that the root `afora.json` extends, at any depth. A spec outside that chain, or a file of it that is not named `afora.json`, is refused. A change to an extended spec is written when it stays valid on its own, and the issues it causes in the root are reported with the file they are in. See [Specs the project extends](packages/mcp/README.md#specs-the-project-extends).

### The services of an extended package are typed (#280)

- `ServiceOf<typeof App, "name">` is what the factory of a service of an application makes, awaited, those it inherits through `extends` included; a name the application does not give is a type error. An application now keeps the types of its service factories (`IApplication` and `ApplicationSettings` take them as a type parameter with a default). See [Services](docs/use-cases.md#services).
- `@afora/codegen`: a use case that depends on a service of a spec extended as a package is generated with `serviceOf<ServiceOf<typeof LibApp, "name">>("name")` and `import type { App as LibApp }` from the package, instead of an `unknown` value. A service of the spec itself, or one whose factory is importable from the child, keeps the type of its factory. See [afora.json](docs/afora-json.md).

### Performance

- A lighter plain blueprint (#235): a browser bundle of `blueprintOf((ctx) => ({ name: ctx.string }))` and one `safeParse` goes from 210 kB minified and 60.4 kB gzipped to 190 kB and 57.4 kB, and `@afora/core/client` validating one object from 60.0 kB to 57.4 kB gzipped. Every Std member stays in `ctx`, and what each one accepts, gives and reports is the same. `Slug` no longer uses slugify: it makes the same slugs from slugify's character map, reduced to what its strict mode keeps (a test compares the two on every character of the BMP and on random text), so `@afora/core` has no dependency left. `ctx.schema` and `jsonOf` check against the JSON Schema draft 2020-12 meta-schema held by afora, the same object as TypeBox's, instead of TypeBox's `Meta`, which brought five other drafts with it. The rest is mostly TypeBox: any compiled validator takes its format registry, the URI and IDNA formats included. `bun run bench:guard` holds the plain blueprint under 58.5 kB gzipped and the client entry under 59 kB (was 62 kB). See [Performance](docs/performance.md#what-the-numbers-say).
- A blueprint whose fields cannot take the specialized paths of the parse (a nested blueprint, a list, a record or a variant among them) goes straight to the general path once that is known, and the general path reads each value of the input without a function call. `blueprint.safeParse` of a value nested six levels deep is about 3% faster on Node 22 and Bun, valid or not, which brings the invalid case back within a few percent of 0.0.13 (#169). The parse accepts and rejects the same values with the same issues.

### Security

- `@afora/drizzle`: a query refused by the database for a reason other than a unique key (a `CHECK`, `NOT NULL` or foreign key constraint, a type or length, a closed connection), in a read, a write, a transaction, a migration or the journal, throws an `UnexpectedError` of the repository layer whose message is the database's own, cut before the first value it quotes, and whose `details` are the `operation` and the `code`, `constraint`, `table` and `column` the driver names (a failed migration also names its DDL statement). The SQL, the bound parameters and the Postgres `detail`, which can hold the values of a row, sensitive ones included, are no longer in the error, its cause or the log of the application. Unique violations are still `RepositoryUniqueViolation`. See [the drizzle README](packages/drizzle/README.md#driver-errors). (SEC-57)
- `Exception.from`, the log of a failure and `problemOf` never copy the message of an error that holds a query with its parameters (a `query` and `params`, as the `DrizzleQueryError` of drizzle-orm, or a message that starts with `Failed query:`): it reads `A database query failed; its SQL and parameters are not kept.`, and the cause `Exception.from` keeps is a copy with that message, the name and the `code` of the error. See [Logging](docs/logging.md). (SEC-57)

### Fixed

- Turning `versioned` on for an entity with stored rows no longer makes every `update` of an old row throw `RepositoryConcurrencyConflict`: a stored row without a `version` matches the expected version 1 (the one an entity read from it has) in `inMemoryProvider`, `@afora/drizzle` (null column) and `@afora/dynamodb` (absent key, in the condition of the write), and two writers of the same old row still conflict. `providerContract` checks it (#263). See [Versioned entities](docs/entities.md#turning-versioned-on-for-stored-rows).
- `@afora/drizzle`: a transaction of a synchronous SQLite driver (`bun:sqlite`, `better-sqlite3`) that cannot begin no longer holds the operations that come after it.

### Documentation

- [Testing](docs/testing.md) is rewritten around `testApplicationOf`, `app.with`, `spyProvider` and the runtime services, and the tests of the [tutorial](docs/tutorial.md) use `testApplicationOf`.
- [From a hand-written application to the current core](docs/recipes/from-hand-written.md) covers six features an application may have written by hand before afora had them: what replaces each, how to move without downtime and what to delete. [VERSIONING.md](VERSIONING.md#changelog-template) adds an Adopt section to the changelog template (#263).

### Adopt

Migration says what breaks; Adopt says what your application can now delete. The full list, across releases, is in [From a hand-written application to the current core](docs/recipes/from-hand-written.md), and the advice of `afora_project` points to some candidates.

**A DynamoDB provider of your own.** If you wrote an `IRepositoryProvider` over one table, with your own keys and markers, `@afora/dynamodb` replaces it and can now adopt your table. `dynamoDbProvider({ legacy: { entityPk, markerSk } })` reads your layout beside its own and moves your items while the application runs. `app.migrate({ mode: "apply" })` moves the rest and reports `legacyRemaining`, and `migrateTable` copies to a new table instead. Delete your provider and its tests, then the `legacy` option once `legacyRemaining` is 0. See [Adopting a table written by hand](packages/dynamodb/README.md#adopting-a-table-written-by-hand) in the dynamodb README.

**Listings that query the whole DynamoDB partition.** If you added access patterns of your own beside the repository because every listing read the partition, declare them as `indexes`. `@afora/dynamodb` now serves them from the GSIs of the table, and `app.migrate({ mode: "apply" })` writes the keys of the items stored before. With `scans: "warn"`, then `"reject"`, a listing that no index serves is logged, then refused. Delete the query helpers and the filters in memory. See [Indexes](docs/repositories.md#indexes), [Query cost](docs/repositories.md#query-cost) and [Indexes](packages/dynamodb/README.md#indexes) in the dynamodb README.

**The query rules copied into a provider.** If your provider filters, orders and pages rows itself with its own copy of the rules, or with the experimental helpers, import `selectRows`, `matchesQuery`, `sameValue` and `prepareQuery` from `@afora/core/adapters`. They are stable now, and they apply the rules of `inMemoryProvider`. Delete your copy. See [A custom provider](docs/recipes/custom-provider.md) and [API tiers](docs/api-tiers.md).

**The type of a service of an extended package, written by hand.** If a use case of an application that `extends` a package restated the type of a service the package gives, or read it as `unknown`, use `serviceOf<ServiceOf<typeof App, "name">>("name")`: the type follows the factory. Delete the restated interface. See [Services](docs/use-cases.md#services).

## 27.0.0 — 2026-12-01

The first stable release of afora. Its code is that of 27.0.0-rc.6: only the versions, the changelogs and a FAQ answer change. `@afora/core` and the `@afora/*` packages move from the `rc` dist-tag to `latest`, so `npm install @afora/core` now installs 27.0.0 instead of 0.0.13. The candidate period closed seven days after rc.6, before the two weeks of [Release candidates](VERSIONING.md#release-candidates): the 27.0 milestone had no open issue left.

From here, [VERSIONING.md](VERSIONING.md) holds. Within 27, nothing in the contract breaks: the stable entry, `/adapters` and `/testing`, the Standard Schema behavior and its issue codes, the `afora.json` spec (`version: 1`, which only receives additions) and the reserved keys. A minor adds, a patch fixes, and a breaking change waits for 28.0.0, after it has been deprecated with a `@deprecated` note and a warning. Error messages, `@afora/core/experimental` and performance numbers are not part of the contract.

Coming from 0.0.13, read the candidates below, from 27.0.0-rc.1 up. rc.1, rc.3, rc.5 and rc.6 each break something, on purpose, before the contract froze. Most of those changes come from the security reviews of rc.3, rc.5 and rc.6, each finding with a `SEC-<n>` regression test, and every breaking entry says what to change.

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

### Documentation

- [VERSIONING.md](VERSIONING.md#a-release-candidate-on-its-own-branch) lets a release candidate close on the branch of its line while `dev` moves on: once `release/27.0` exists, it publishes `27.0.0-rc.<n>` to `rc` and `27.0.0` to `latest`, the Next is `27.1.0-alpha.<n>`, and `dev` prepares the betas of `27.1.0` for `main`.

## 27.0.0-rc.6 — 2026-11-24

The sixth candidate of 27.0.0: security fixes from a hunt of 27.0.0-rc.5. Every finding has a regression test named `SEC-<n>`. Seven are breaking, before the contract freezes, and each of those entries says what to change: a missing value in `where` matches no entity, a refresh token is accepted only by the `refresh` of its entity, a write checks that the entities it references exist, the HTTP sinks read a body only as JSON, a parse collects at most 100 issues, a held JSON Schema must be cheap to check, and `@afora/codegen` reads an `extends` package from the project only. No export is added or removed (see [Release candidates](VERSIONING.md#release-candidates)).

### Security

- **Breaking.** A query gives no entity for a missing value in `where`: in `findMany`, `exists`, `count`, `findPage`, `findCursor` and `forEachPage`, a key given `undefined` or `null` matches nothing, so they give `[]`, `false`, `0` or an empty page without calling the provider, and such a value inside `{ in: [...] }` is left out of the list. This is the rule of `findBy<Key>` (SEC-20), and it holds on every provider: `inMemoryProvider`, `@afora/drizzle` (which no longer reads it as `IS NULL`), `@afora/dynamodb` and `providerContract`, which checks it. It holds too for a declarative use case step given an optional input that is absent. A query that looked for the entities lacking a value now finds none: leave the key out of `where` and filter the entities. See [Repositories](docs/repositories.md). (SEC-46)
- **Breaking.** A refresh token issued by the standard `login` or `refresh` of an entity is accepted only by the `refresh` of that entity: its `use` names the entity (`refresh:<Entity>`), and the `refresh` of another entity sharing the secret answers it as any invalid token, whatever the ids. A refresh token issued before this change is no longer accepted; signing in again gives a new one. [Tokens and sessions](docs/auth.md#tokens-and-sessions) says what an access token names. (SEC-42)
- The keys a record or entity declares `sensitive` stay masked in a use case response, and `writeOnly` in its OpenAPI schema, when the response holds a blueprint derived from the record's: an optional copy (`optionalOf(Account.blueprint)`, `optionalOf` of the blueprint the entity was declared from), at any depth of blueprints, lists and variants, a join (`Fields.join(Other)`, in either order) and a slice (`sliceOf`, for the keys it keeps). See [Outputs](docs/outputs.md) and [Records](docs/records.md). (SEC-43, SEC-44)
- A response is masked by the response its operation declares even when a transform's `invoke` resolves with a copy of what the use case gave (`structuredClone`, a spread): `compileRoutes` masks the body by `operation.response`, and `outputValueOf` masks what the operations of an output resolve with the same way. (SEC-45)
- **Breaking.** A write checks that the entities a record references exist before it stores their ids: `create`, `update`, a soft `delete` given the entity and the entity `increment` creates throw `RepositoryEntityNotFound` (404), and store nothing, for an id the repository of its relation does not hold (a soft-deleted or expired entity counts as held, as when it is read). The ids are read in one `findMany` with `in` for each relation, through the providers of the use case that runs the write. An entity held by a record is now stored through its own repository before the record. See [Repositories](docs/repositories.md). (SEC-47)
- **Breaking.** The route table of the sinks that serve HTTP (`compileRoutes`, so `hono`, `express`, `fastify` and `elysia`) reads a body only as JSON: a request whose `content-type` is `application/json` or an `application/*+json` type (parameters such as `charset` allowed). Any other type (`text/plain`, `application/x-www-form-urlencoded`, `multipart/form-data` on a route whose input has no file), or a non-empty body with no `content-type`, is a 415 `UnsupportedMediaType` problem, and the operation does not run; an empty body with no `content-type` is `{}`, as before. A client that sent JSON without its `content-type` sends `content-type: application/json`. `httpProviderContract` checks it. See [Outputs](docs/outputs.md) and [Sessions in cookies](docs/auth.md#tokens-and-sessions). (SEC-48)
- **Breaking.** A parse collects at most 100 issues: `safeParse`, `~standard.validate`, a record's constructor and every input an operation parses stop at the hundredth issue and give the first 100 found, in order, so the issues of a value, and the memory and time they take, stay bounded whatever its size. `problemOf` lists at most 100 `issues`, for an exception raised with a longer `details.issues` too, and so does every sink of afora (`http`, `hono`, `express`, `fastify`, `elysia`, `websocket`, `mcpTools`). A value with fewer issues still gets every one. See [Standard Schema](docs/standard-schema.md) and [Outputs](docs/outputs.md). (SEC-50)
- **Breaking.** A JSON Schema held as a value (`SchemaProperty`, `ctx.schema`: `safeParse`, the constructor, `deserialize`) or given to `checkJsonSchema` and `jsonSchemaIssues` is accepted only when checking data against it has a bounded cost: each `$ref` is a JSON Pointer into the schema that resolves to a schema, no chain of `$ref`s makes a cycle (a recursive schema is refused; `jsonOf`, declared in code, still takes one), `$dynamicRef`, `$recursiveRef` and a `$id` below the root are refused, the schema expands to at most 20000 schemas with each `$ref` counted as a copy of its target, and each `pattern` and key of `patternProperties` is a valid regular expression without a repeated group holding a quantifier or an alternation, a backreference or a lookaround, and with at most 4 quantifiers that vary. `checkJsonSchema` and `jsonSchemaIssues` also check the depth of the schema (128 levels) and throw only `InvalidJsonSchema` for a schema they cannot check. See [Standard properties](docs/std-properties.md#json-and-schemas) and [Properties](docs/properties.md#json). (SEC-51)
- `@afora/mcp`: `afora_generate` runs `tsc` with `--pretty false`, so a project whose tsconfig sets `pretty` gets its diagnostics parsed and redacted like any other, and a `tsc` that fails without a diagnostic is reported by its exit code, never with what it printed. (SEC-53)
- **Breaking.** `@afora/codegen` and `@afora/mcp`: with a project root (`resolveExtended(..., { root })`, so every `extends` `@afora/mcp` reads), a package named by `extends` is looked up in the `node_modules` of the project only, never in a parent directory, a package cache or the registry, and its spec, with what that spec extends, must really be inside `<root>/node_modules`; otherwise the issue is `unresolved_extends`. `loadSpec` (the CLI) resolves a package as before. See [the mcp README](packages/mcp/README.md#safety). (SEC-54)
- `@afora/codegen` and `@afora/mcp`: with a project root, the messages of `resolveExtended`, so `unresolved_extends`, name a file from the root and never by an absolute path. (SEC-55)

### Fixed

- A query key named like a member of `Object.prototype` (`constructor`, `toString`, `hasOwnProperty`) on a route of an HTTP sink is read as any other key the input does not declare (a 400), and a file part of a multipart body whose declared type is such a name is read as a file, instead of a 500. (SEC-49)
- A record keeps no object or array nested more than 1000 levels below a key, whatever the schema of the property (`Type.Unknown()` included): `safeParse` gives an `invalid_value` issue at the key (`is nested too deeply`, the limit of `ctx.json`), and the constructor, `set` and `change` throw it, so `toJSON` and `JSON.stringify` output every record on Bun, Node and browsers. Masking a `sensitive` key stays within the stack whatever the key holds. See [Records](docs/records.md). (SEC-52)
- `@afora/codegen`: `generate` writes a key of a free-form JSON value (the options of a stage) as a shorthand property only when it is an identifier, so `{ "200": 200, "true": true }` prints as `{ "200": 200, true: true }` and the generated module parses. (SEC-56)

### Documentation

- [VERSIONING.md](VERSIONING.md#what-blocks-a-release) says what blocks a stable release: a fix that is a breaking change of the contract, a vulnerability of high or critical severity with no documented mitigation, or a loss or corruption of stored data. Only such a fix makes a new release candidate and restarts the two weeks; any other fix ships in the first patch (`27.0.1`), and the stable release has the code of the last candidate.

## 27.0.0-rc.5 — 2026-11-24

The fifth candidate of 27.0.0: security fixes from a hunt of 27.0.0-rc.4, and the fix of #199, a blocking issue of the 27.0 milestone. Every finding has a regression test named `SEC-<n>`. Two are breaking, before the contract freezes: a standard `register` no longer takes the keys a token is made from, and a webhook of `@afora/hono` reads its input from the signed body only (see Migration below). The public API gains one optional field, `hooks` on `StageDescription` (#199); nothing else in it changes (see [Release candidates](VERSIONING.md#release-candidates)).

### Security

- `findBy<Key>` and `findManyBy<Key>` give no entity for a missing value: `undefined` or `null` gives `undefined` and `[]` without calling the provider, on every provider, including a declarative use case step given an optional input that is absent. See [Repositories](docs/repositories.md). (SEC-20)
- **Breaking.** A standard `register` whose input takes a key that a `login` or `refresh` of the same entity makes its tokens from (`token.scopesFrom`, the keys of `token.claims`) now throws `UseCaseUnavailable` at declaration, whichever is declared first and in whatever command; the key is given by `values` or left out with `omit`. The example of [Tokens and sessions](docs/auth.md#tokens-and-sessions) sets `roles` with `values`. (SEC-22)
- `@afora/codegen` prints a spec string holding a long run of spaces in linear time. (SEC-31)
- `@afora/codegen` and `@afora/mcp`: `output.dir` is relative on every platform. `validateSpec` gives `invalid_output` for one that starts with `/` or `\` (a root or UNC path) or with a drive (`D:`), a spec it extends is refused for the same, and `confinePath` (so `writeGenerated`) holds a path on another Windows drive outside the project. See [the codegen README](packages/codegen/README.md). (SEC-39)
- `@afora/mcp`: the diagnostics `afora_generate` returns carry the file, line, column, TS code and a message whose literal values and quoted types are redacted (`"…"`, `'…'`; a plain name such as `'ServiceFactory'` is kept), so a type of a project module never brings its values into the answer. (SEC-32)
- A spec file that is not valid JSON is reported by its path (and, where the runtime gives it, a line and column), never with the parser's message, which could quote the file; `@afora/mcp` gives the paths of what a spec extends from the project root. (SEC-33)
- The response of a use case declared by a blueprint or a list (`response: Account.blueprint`, `listOf(...)`, a blueprint holding a `Password`) is sent masked as a record's `toJSON` masks it: every property declared `sensitive` (a `Password` always) at any depth, through nested blueprints, lists and variants, and the keys a record or entity declares `sensitive` where the blueprint is the record's (its `.blueprint` or the blueprint it was declared from). This holds in `outputValueOf` and so in every sink of afora (`http`, `hono`, `express`, `fastify`, `elysia`, `websocket`, `mcpTools`), as [Outputs](docs/outputs.md) promised. A direct call (`execute()`, a dependency) still reads the real values, and a key a route sends with `setCookie` keeps its value. (SEC-19)
- **Breaking.** `@afora/hono`: every input key of a webhook operation comes from the signed body. A webhook whose route reads an input key from the path (`{name}`), the query, a header or a cookie now throws `InvalidOutputStage` when the app is built, since the signature covers only the body. The README says which values a webhook can be deduplicated on: one in the body, or `webhook-id` with `"standard-webhooks"`. See [Webhooks](packages/hono/README.md#webhooks) and Migration below. (SEC-37)

### Fixed

- The OpenAPI document of an output marks `writeOnly` every key a use case response is sent masked by: where the response is a record's blueprint (`response: Account.blueprint`), the keys the record declares `sensitive`, at any depth of blueprints, lists and variants, as well as every `sensitive` property. See [Outputs](docs/outputs.md). (SEC-34)
- `@afora/codegen` and `@afora/mcp`: `output.dir` and `confinePath` refuse `node_modules` and `.git` in the spellings Windows reads as them too: with trailing dots or spaces, with a stream suffix (`:...`) and as a short name (`NODE_M~1`, `GIT~1`), on every platform. (SEC-40)
- `@afora/mcp`: `afora_generate` type-checks with the TypeScript installed in the project (`node_modules/typescript` of the project directory), run by the server's own runtime, and only with it: a `tsc` of a parent directory, the `PATH` or a package cache is never run. A project without TypeScript gets `typecheck: { ran: false }` with the reason. See [Building with an agent](docs/building-with-an-agent.md). (SEC-41)
- The default route of an operation (`/{command}/{operation}` in kebab case, in `openapi` and the sinks that serve HTTP) is computed in linear time. Routes are unchanged.
- `findBy<Key>` and `findManyBy<Key>` take one value: `{ in: [...] }` throws `InvalidRepositoryQuery` instead of being read as a membership, which only the queries (`findMany`, `exists`, `findPage`, `count`) take. (SEC-21)
- `PlainPassword` and `Password.hash` apply the same password rules to a value with line breaks: the schema pattern of `PlainPassword` looks for each required character across the whole value, as `Password.hash` does.
- `blueprint.safeParse`, `~standard.validate` and the records that parse through them never throw for a value too deep for the stack in a property with a recursive schema: they give an issue at the property's path. (SEC-27)
- `jsonOf` checks the depth of a value (1000 at most, `is nested too deeply`) before its schema walks it, for a recursive schema too, as [Properties](docs/properties.md#json) says. (SEC-28)
- `SchemaProperty` (`ctx.schema`) rejects a schema nested more than 128 JSON levels deep, with an `is nested too deeply` issue at its path, in `safeParse`, the constructor and `deserialize`, so a schema it holds can always be checked against quickly, on Bun, Node and browsers. See [Standard properties](docs/std-properties.md#json-and-schemas). (SEC-29)
- `new SchemaProperty(value)` checks the depth of `value` before its shape, so a schema nested far deeper than the limit throws `InvalidPropertyValue` (`is nested too deeply`), as `safeParse` and `deserialize` give. (SEC-35)
- `@afora/ws`: a session holds at most 1000 topics. Past the limit a new subscription is a 403 `WsTopicForbidden`, the answer to a topic that is not allowed; a topic the session already holds does not count twice, and unsubscribing frees a place. See [the ws README](packages/ws/README.md#protocol). (SEC-30)
- `@afora/ws`: a topic is at most 512 bytes (UTF-8). A longer `subscribe` or `unsubscribe` is a 400 `InvalidWsMessage`, before the topics of the options and `authorize` are asked, so the topics a session holds stay bounded in size as in number. See [the ws README](packages/ws/README.md#protocol). (SEC-36)
- `jwtOf`: a scope is a scope token (RFC 6749): `sign` rejects with `InvalidJwtOptions` a scope that is empty or holds a space or a control character, so the scopes a token is verified with are the ones it was signed with. The option `token` of `login` and `refresh` throws `UseCaseUnavailable` for such a fixed scope, and `login` gives no token to an entity that holds one. See [Access](docs/auth.md#tokens-and-sessions). (SEC-23)
- `jwtOf`: `sign` leaves out of the token a claim named like a registered one (`sub`, `scope`, `iat`, `exp`, `nbf`, `iss`, `aud`, `use`), so `issuer`, `audience` and `use` come only from the options; the option `token.claims` of `login` and `refresh` throws `UseCaseUnavailable` for such a name. (SEC-24)
- `jwtOf`: `verify` accepts a signature only in the base64url encoding `sign` gives (no padding, no other unused bits), so a token has one valid form. (SEC-25)
- The default password hashers (`Bun.password`, native `node:crypto`) verify a stored hash they cannot read (argon2i or argon2d on Node, another argon2 version, settings out of range, a salt or tag too short) as `false`, after the same work as a wrong password, so `login` answers it with `UseCaseInvalidCredentials` (401) in the same time instead of a 500. See [Runtime](docs/runtime.md#password-hashing). (SEC-38)
- `jwtOf`: a top-level `__proto__` key is not a claim: `sign` leaves it out and `verify` does not copy it into `principal.claims`, which stays a plain object.
- Extracting an application no longer drops the hooks of a sink (#199). `hono(options, { authenticator, middlewares })` was extracted as `{ "sink": "hono", "options": {...} }`, so the code generated from the spec served the API with no authenticator and no middlewares, and an `--import outputs.<Name>.pipe.<index>` mapping was ignored. The description of a sink given hooks (`stageDescriptionOf`, `app.describe().outputs.<Name>.pipe`) now carries `hooks: true`, an optional field added to `StageDescription` (`@afora/core/adapters`); `extractSpec` of `@afora/codegen` throws an `ExtractionError` naming `outputs.<Name>.pipe.<index>` for such a stage until it is mapped, and then writes `{ "import": "..." }`. A sink without hooks is extracted as before. `afora_project` of `@afora/mcp` shows `hooks: true` on such an output. See [Routes and access](docs/afora-json.md#routes-and-access).
- `@afora/codegen` names the file of a use case, and `afora_project` of `@afora/mcp` gives the default route of an operation, in linear time for a name with a long run of capitals; the names are the same as before.

### Repository

- The Release workflow sets `coreVersion` in afora CMS's `site-values` entry after a release that npm serves as `latest` (once its tag and GitHub release exist), so getafora.com shows the new version without a hand edit. It uses the repository secret `CMS_TOKEN`, an afora CMS token limited to `site-values`, and the variable `CMS_API_URL`; without them it only warns. See [CONTRIBUTING.md](CONTRIBUTING.md).

### Documentation

- [Outputs](docs/outputs.md) says that a key a route sends with `setCookie` keeps its real value in the cookie (masking applies to the body), and that a blueprint shared by several records masks the `sensitive` keys of all of them in a response; [Standard use cases](docs/std-use-cases.md) describes at `register` the declaration check on the keys a token is made from.
- [Blueprints](docs/blueprints.md#the-type-of-a-value) shows how to get the type of a blueprint's value: `StandardSchemaV1.InferOutput<typeof Task>`, and `InferInput` for what it accepts. `BlueprintValue` takes a collection of properties, not a blueprint.

### Migration

**`register` does not take the keys a token is made from.** Before:

```ts
useCases: (ctx) => ({
	register: ctx.register(Users), // the input took `roles`
	login: ctx.login(Users, { token: { secret: { env: "JWT_SECRET" }, scopesFrom: "roles" } }),
}),
```

After:

```ts
useCases: (ctx) => ({
	register: ctx.register(Users, { values: { roles: [] } }),
	login: ctx.login(Users, { token: { secret: { env: "JWT_SECRET" }, scopesFrom: "roles" } }),
}),
```

Roles are then given by a use case only an administrator can call (`ctx.create` or `ctx.update` with `access`). An optional key can be left out with `omit` instead.

**A webhook reads its input from the body only.** Before:

```ts
class PaymentReceived extends useCaseOf({
	name: "PaymentReceived",
	blueprint: blueprintOf((ctx) => ({
		tenant: ctx.string,
		amount: ctx.integer,
	})),
	route: { method: "post", path: "/tenants/{tenant}/stripe" },
}) {}
```

After:

```ts
class PaymentReceived extends useCaseOf({
	name: "PaymentReceived",
	// `tenant` is read from the signed body (for Stripe, the metadata you set on the object).
	blueprint: blueprintOf((ctx) => ({
		tenant: ctx.string,
		amount: ctx.integer,
	})),
	route: { method: "post", path: "/stripe" },
}) {}
```

A value that only the URL or a header carries is not signed: send it in the body, or check it against the body in `execute`.

## 27.0.0-rc.4 — 2026-11-16

The fourth candidate of 27.0.0: the open code scanning alerts of the repository are closed (#170). Nothing in the public API changes.

### Security

- Every open code scanning alert is closed. Regular expressions that took quadratic time on crafted input now run in linear time: the route key of `openapi` on a path with many `{` (paths are validated before, so it was not reachable), the trailing `/` of `output.dir` in `@afora/codegen` (and of an import module, not reachable either), and the parser of `tsc` output in `@afora/mcp`, which took seconds on a long line repeating `(0,0): error TS0: `.
- Repository: Dependabot proposes a new version only once it is 7 days old (security updates are not delayed), so a compromised release is usually pulled before it reaches a pull request. `release.yml` calls `ci.yml` and `bench.yml` with GitHub's self-repository syntax (`uses: $/...`). The docs scripts escape `\` in Markdown table cells and every regular expression character in export names. The pull request of the benchmark results now carries `docs/performance.md`, which it left out (#171).

## 27.0.0-rc.3 — 2026-11-16

The third candidate of 27.0.0: security fixes from an audit of 27.0.0-rc.1 (#165). Every finding has a regression test named `SEC-<n>`. The breaking ones change the standard use cases, `Url` and the reserved keys of a blueprint before the contract freezes, as blocking issues of the 27.0 milestone (see [Release candidates](VERSIONING.md#release-candidates)).

### Security

- **Breaking.** `update` (and so the `update` of `resourceOf`) no longer takes sensitive keys as input, such as the `password` of `authenticatable`: any caller who could reach it could set another user's password. Use the new `changePassword`. An `update` whose change keys are all sensitive throws `UseCaseUnavailable`, so `resourceOf` on such an entity needs `update` left out of its `actions`. See Migration below. (SEC-01)
- **Breaking.** With `owner`, `create` and `register` load an entity the input names (`<key>Id`) only if it is the caller's, when it has the same owner key; another owner's gives `notFound`. `relations: { <key>: { shared: true } }` opts a key out. See Migration below. (SEC-03)
- **Breaking.** With `owner`, `update` throws `UseCaseUnavailable` when a change key it would take holds the owner (the caller could give the entity away). See Migration below. (SEC-09)
- **Breaking.** `list` caps `limit` at `maxLimit`, 100 by default: a larger `limit` is `InvalidUseCaseInput` (400, issue `invalid_value`), and the input schema says `maximum`. See Migration below. (SEC-10)
- The `owner` of an `access` is compared on the value the use case acts on: the input key goes through its property (`preHandle`, validation, `afterHandle`) first, so an `Email` is trimmed and lowercased and a `Slug` slugified. Before, the raw input was compared, so a token whose claim was ` Victim@Example.com` passed the check and the use case acted on `victim@example.com`. The subject or claim is compared as it was issued: it must already be canonical (an authenticator that gets `Ana@Example.com` from its identity provider issues `ana@example.com`). An owner value the property rejects, or a claim that is not a string, number or boolean, is a `Forbidden` (`details.reason: "owner"`). This is what [Access](docs/auth.md) already said. (SEC-02)
- `InvalidUseCaseResponse` and `InvalidUseCaseStep` are answered as a 500 whose `detail` is `"Internal error."` with no `issues`, instead of a 400 that listed the paths of the server's own response. Every internal exception is a 500 from `statusOf`, and `problemOf` masks its `detail` and drops its `issues` at any status, even one chosen by `statuses`, unless `debug` is set. Client errors (`InvalidUseCaseInput`, `InvalidUseCaseContext`, `InvalidRecordValue`…) are still a 400 with their issues. (SEC-12)
- `login` takes as long for an unknown email as for a known one: it verifies the password against a dummy hash, made once by the configured hasher on first use, so the time no longer tells which emails are registered. (SEC-11)
- `restore` takes `owner`: a caller no longer brings back another owner's deleted entity. The docs said a deleted entity could not be read to check its owner; it can, with `withDeleted`. (SEC-08)
- **Breaking.** `Url` (`ctx.url`) rejects the protocols `javascript:`, `data:`, `vbscript:` and `file:`, which run script or read local files in a link, however they are written (any case, after leading spaces and control characters, with tabs or newlines inside: the check matches the protocol the URL parser reads). Every other URL that parses is still accepted (`https:`, `postgres:`, `redis:`, `memory:`, `mailto:`…). `Url.with({ protocols: ["https:"] })` accepts only the protocols it lists; protocols that are not schemes throw the new `InvalidUrlOptions` when the class is declared. The check is a `pattern` in the schema, so OpenAPI documents it. `Url` is now a class, and `UrlOptions` is exported. See Migration below. (SEC-13)
- **Breaking.** A blueprint cannot declare `__proto__`, `constructor` or `prototype`: `blueprintOf` and `join` throw `ReservedBlueprintKey`. A blueprint declaring `__proto__` let the input set the prototype of the value `safeParse` gave. See Migration below. (SEC-16)
- `ctx.json`, `jsonOf`, `jsonSchemaIssues` and `checkJsonSchema` reject a value nested more than 1000 deep (`invalid_value`, `is nested too deeply`), before a schema walks it. The check copied its ancestors at every level, so a 31 KB body nested 15000 deep took over a second; it now runs in linear time. Cycles are still `is circular`. (SEC-04)
- A record keeps a frozen copy of the plain objects and arrays a property gives it (`ctx.json`, `jsonOf`, a property with an object schema), as [Records](docs/records.md) already promised: changing the object passed in no longer changes the record. Other objects (a `File`) are kept as they are; `blueprint.safeParse` still hands back the caller's value, unfrozen. (SEC-14)
- Parsing no longer reads a value only `Object.prototype` gives: after `Object.prototype.role = "admin"`, a key `role` the input lacks stays absent, as does a hole of a list that `Array.prototype` would fill, and the tag of a variant; a record's getter does the same. Values from a class's own prototype, such as getters, are still read, so class instances stay valid input. (SEC-15)
- `@afora/codegen` / `@afora/mcp`: a relative module or `extends` is checked against every file a runtime may load for it (an added extension, the `.ts` of a `.js`, a directory's `index.*` or `package.json` entry, the `afora.json` of an extended directory), not only the path as written; any of them that is a symbolic link out of the project is `outside_project`. (SEC-05)
- `@afora/codegen` / `@afora/mcp`: the `output.dir` of a spec extended by a path, at any depth, is held to the rules of `output.dir` from its own directory; the generated code imported the extended application from wherever it pointed. (SEC-06)
- `@afora/codegen` / `@afora/mcp`: `output.dir` is refused in `node_modules` or `.git` however a file system may fold its name (`node_moduleſ`, fullwidth letters, combining marks), and `confinePath` / `writeGenerated` refuse to write there. (SEC-17)
- `@afora/mcp`: the `app` of `afora_project` and `afora_extract` must be a `.ts`, `.tsx`, `.mts`, `.js` or `.mjs` module outside `node_modules` and `.git`, and only the `--app` module when the server was started with one. A failed import is reported by a code (`import_failed`, `not_an_application`, `extract_failed`), never with what the runtime printed. (SEC-18)
- Release: the npm publish runs in a job that only holds the OIDC token, checks out nothing and runs `npm publish <tarball> --provenance --ignore-scripts`; install, build, checks and `npm pack` run in a job with a read-only token, and the tag and GitHub release in a job of their own. Every GitHub Action is pinned to a commit SHA, no checkout keeps git credentials, and benchmarks of pull requests run with a read-only token. CodeQL and zizmor run on `main`, `dev` and weekly, and `.github/CODEOWNERS` covers CI, releases and the code in the scope of `SECURITY.md`. (SEC-07, SEC-19)

### Added

- `ctx.changePassword(Users, options?)`: `{ id, currentPassword, password }`, for an `authenticatable` entity with `findById` and `update`; checks the current password with `verifyPassword` (`UseCaseInvalidCredentials`, as `login`) before storing the hash of the new one. Takes `as`, `owner`, `errors` and the hooks. See [Changing a password](docs/auth.md#changing-a-password).
- `owner: { key: "id", context }` for an entity that is the caller (a user): its own id is compared with the context. Refused by `create` and `register`.
- `restore` takes `owner` (the repository then needs the `exists` action, except for `key: "id"`), `list` takes `maxLimit`, and `create` takes `relations`.
- `@afora/codegen` describes and generates these options.

### Changed

- Every `@afora/*` package ships its `LICENSE` file.
- `SECURITY.md` lists the supported versions of the channels of `VERSIONING.md` instead of the `0.x` policy, and states the boundary rules of `@afora/mcp` and `@afora/codegen` in full.

### Migration

**`update` does not take the password.** Before:

```ts
useCases: (ctx) => ({ update: ctx.update(Users) }),
	await Accounts.run("update", { id, password: "New@1234" });
```

After:

```ts
useCases: (ctx) => ({
	update: ctx.update(Users, { owner: { key: "id", context: "userId" } }),
	changePassword: ctx.changePassword(Users, {
		owner: { key: "id", context: "userId" },
	}),
}),
	await Accounts.run(
		"changePassword",
		{ id, currentPassword: "Old@1234", password: "New@1234" },
		{ context: { userId: id } },
	);
```

An entity whose only change key is the password drops `update`, or `resourceOf`'s `update` with `actions: ["create", "get", "list", "delete"]`.

**`create` with `owner` checks the owner of what the input names.** Before:

```ts
create: ctx.create(Notes, { owner: { context: "userId" } }),
// any folderId was accepted, whoever owned the folder
```

After:

```ts
create: ctx.create(Notes, {
	owner: { context: "userId" },
	relations: { folder: { shared: true } }, // only if folders are meant to be shared
}),
```

**`update` with `owner` and the owner key in `change`.** Before:

```ts
class Note extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.text, ownerId: ctx.id })),
	{
		change: ["text", "ownerId"],
	},
) {}
```

After:

```ts
class Note extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.text, ownerId: ctx.id })),
	{
		change: ["text"], // a transfer is a use case written by hand
	},
) {}
```

**`list` caps `limit`.** Before:

```ts
list: ctx.list(Posts), await Blog.run("list", { limit: 500 });
```

After:

```ts
list: ctx.list(Posts, { maxLimit: 500 }),
	await Blog.run("list", { limit: 500 });
```
**`Url` and the four protocols.** A `Url` that held a `data:`, `file:`, `javascript:` or `vbscript:` URL lists the protocols it accepts. Before:

```ts
const Image = blueprintOf((ctx) => ({ src: ctx.url })); // "data:image/png;base64,..." was accepted
```

After:

```ts
const ImageUrl = Url.with({ protocols: ["https:", "data:"] });
const Image = blueprintOf(() => ({ src: ImageUrl }));
```

**Reserved blueprint keys.** A key named `__proto__`, `constructor` or `prototype` is renamed. Before:

```ts
const Doc = blueprintOf((ctx) => ({ prototype: ctx.string }));
```

After:

```ts
const Doc = blueprintOf((ctx) => ({ prototypeName: ctx.string }));
```

## 27.0.0-rc.2 — 2026-11-16

The second candidate of 27.0.0: faster parsing of entities and of blueprints without handlers, with no change to the API, the values or the issues (#161).

### Changed

- **Performance.** A `date-time` or `date` string in the form `toISOString` writes (and `YYYY-MM-DD`) is checked by comparing its characters, without TypeBox's regular expressions; any other string is left to TypeBox, so exactly the same strings are accepted, and an application that replaces the format with `Format.Set` keeps its own check. `CreatedAt.safeParse` goes from 266 to 44 ns on Bun, and an entity read back from a stored row (its `id` and `createdAt` given) takes about 40% less time. An entity that makes both its `createdAt` and its id reads the clock once, and with the default generator its UUID v7 holds the millisecond of its `createdAt`. A blueprint whose fields only check their value against a schema, with no handler, is checked by one compiled check of the whole value once it has parsed 8 values; a value it rejects takes the usual path, so the issues are the same. Against 0.0.13, `blueprint.safeParse` on valid input is 1.9x faster on the small object without transforms and 2.7x (Bun) / 1.5x (Node) on a list of 1,000 objects, and `Entity.safeParse` on that small object goes from 604 to 369 ns on Bun.

## 27.0.0-rc.1 — 2026-11-16

The first release candidate of 27.0, the first stable release. It has the API of 0.0.13 with one breaking change, taken before the contract freezes: the value `safeParse` gives is no longer frozen (records and entities still are; see [Behavior changes](#behavior-changes) and [Migration](#migration)). It is published under the `rc` dist-tag (`npm i @afora/core@rc`). From here until 27.0.0, only fixes go in: the contract described in [VERSIONING.md](VERSIONING.md) (the stable entry, `/adapters`, `/testing`, the Standard Schema behavior and the issue codes) is frozen, and anything that would change it waits for 28.0.

### Behavior changes

- **Breaking.** `blueprint.safeParse`, `listOf(...).safeParse`, `~standard.validate` of a blueprint, list or variant, and the `input` of a use case give a new object or array made for that call that is **not frozen**: it is typed read-only as before, belongs to the caller, and changing it changes neither the input nor any other result. Records and entities still freeze every object and array they keep, at any depth (so `record.tags.push(x)` still throws), as do their `toJSON()`, the value of an environment, the context of a use case and its response. It is made before the contract freezes: on JavaScriptCore (Bun), freezing an array costs about 75 ns per item (76 µs for 1,000 items, where copying them takes 1 µs; `Object.seal` and `Object.preventExtensions` are as costly), which was about 45% of `blueprint.safeParse` on a list of 1,000 objects, while on V8 it costs nothing. A value handed to the caller is a copy of its own, so freezing it guarded nothing; what is shared stays frozen. See Migration below.

### Added

- **Release channels.** Besides `latest` (stable), each version goes to the npm dist-tag of its channel: `-rc.<n>` to `rc`, `-beta.<n>` to `beta`, and the Next, `<base>-alpha.<n>`, to `next`, published on its own on every push to `dev` that changes the code (`npm install @afora/core@next`). Patches of an older line are published from `release/<YY>.<minor>` branches, to `latest` when they are the newest version and to the `release-<YY>.<minor>` dist-tag otherwise. No dist-tag moves backwards. `bun run release:version <v>` sets the version of every package and the peer ranges on `@afora/core`: `>=<v>` for a prerelease, `^<v>` for a stable version. See [Channels](VERSIONING.md#channels).
- **Prepare release.** `gh workflow run prepare-release.yml -f channel=rc` (or `beta`, `stable`, `patch`) prepares a release up to the pull request that publishes it: it computes the version of the channel (the next candidate, the stable of a candidate, the next patch of a `release/<YY>.<minor>` branch, or a version given, checked against the scheme, the tags and the dist-tags; a version bumped but never published is refused, so none is skipped), writes it in every package, dates the `## Unreleased` sections of the changelogs (a stable after candidates links to their sections since the previous stable), and opens the bump pull request, with auto-merge once CI passes, and the pull request `dev` → `main` titled `Release <version>`, whose merge publishes and stays with a human unless `auto_merge_release` is checked. Locally, `bun scripts/release-channel.ts prepare --channel <channel>` does the same writes. It needs a GitHub App (Contents, Pull requests and Workflows: Read and write; or a fine-grained token) set up once; see [CONTRIBUTING.md](CONTRIBUTING.md#prepare-a-release-in-one-command).

### Changed

- Every package is versioned `27.0.0-rc.1`, and needs `@afora/core >=27.0.0-rc.1`: a prerelease does not satisfy a plain range such as `>=0.0.13`, so the packages of the candidate name it.
- **Performance.** A collection whose fields are all properties parsing through their definition (no nested blueprint, list, record or variant) is parsed by one loop over their parsers, the path of an issue made only when there is one; the values and issues are the same, which a differential test checks against the general path on generated inputs. With the change above, `blueprint.safeParse` on valid input takes, on Bun, 62% less time on a list of 1,000 objects (183 → 69 µs), 51% less on the nested user, 63% less on the union of 12 events and 16–26% less on a flat object; on Node, 20% less on the list and 20–31% less on a flat object. `bench:guard` no longer needs its own limit for `large-list valid` (0.44x of Zod 4, was 1.0x).

### Migration

Code that relied on the result of a blueprint being frozen (an `Object.isFrozen` check, or a `TypeError` expected when it is changed) freezes it itself, or makes a record of it, which keeps its values frozen.

```ts
// before
const result = Order.safeParse(body);
if (!result.issues) Object.isFrozen(result.value); // true

// after
const result = Order.safeParse(body);
if (!result.issues) Object.freeze(result.value); // when a frozen value is needed
// or keep it in a record: new OrderRecord(result.value) freezes what it keeps, at any depth
```

## 0.0.13 — 2026-11-16

This release adds per-entity ids (integers and natural keys included), services as dependencies, file uploads, list responses, a status chosen at run time, a body on `DELETE`, the JSON Schema of any field, and a provider wrapper with a spy for tests. Read the behavior changes first: one is a security fix that changes what a request may set.

### Behavior changes

- **Security fix.** A key a use case route reads from a header, a cookie or its `query` keys is read only from there; a value sent for it in the body is dropped (#119). See [A body on DELETE routes](#a-body-on-delete-routes-119).
- **Problem details.** An exception the output declares (in `statuses` or the operation's `errors`) keeps its `detail` at a 5xx, where it read `"Internal error."` (#120). See [Problem details](#problem-details-declared-exceptions-keep-their-detail-120).
- **Issue messages.** The issue of an error thrown by a `preHandle`, `handle` or `afterHandle` that is not an `Exception` no longer starts with `Invalid value for property "<key>": ` (#123). See [JSON Schema and issue messages](#json-schema-and-issue-messages-123).
- **The provider contract.** `IRepositoryProvider.insert` may give `{ id }`, `remove` and `increment` take an `IdValue` (a string or a number), and the `id` in the details of the repository exceptions is an `IdValue` (#122). A provider of your own keeps working with string ids. See [Ids](#ids-per-entity-and-ids-the-database-assigns-122).
- **Types.** `RouteDeclaration` and `RouteSettings` are type aliases that take `body` only with a `delete` method (#119).
- **`OwnerId`** of the `ownable` plugin holds the id of an entity of any strategy, not only a UUID v7 (#122).

### Security (#69)

- `@afora/codegen` and `@afora/mcp` (#69): `projectBoundaryIssues`, which `@afora/mcp` runs on every spec an agent sends, refuses (`outside_project`) the imports and `extends` that left the project or ran the runtime's own modules: `pkg/../../../x`, a backslash or percent-encoded `..` in a relative module, a `?` that a URL reads as a query, a built-in module such as `child_process`, a symlink out of the project, an `output.dir` in `node_modules` or `.git` (any case), and the same in a spec extended inside the project, at any depth (`resolveExtended(spec, file, { root })`). `generate` keeps a `__proto__` key of a JSON value an own property. `afora_generate` runs `bunx --no-install tsc`. See `SECURITY.md`.

### Ids per entity, and ids the database assigns (#122)

- **Per-entity id strategies** (#122). UUID v7 stays the default of `entityOf`; the new `id` option replaces it for one entity. `Uuid` accepts a UUID of any version (lower-cased) and still generates v7; `Key` is a natural key (1 to 256 characters) that the input must hold, required by the constructor type too; `idOf(property, generate?)` takes any required property and an optional generator, so ids can be integers. The type of `entity.id`, `findById`, `delete`/`restore`/`increment` by id, query values and the `{id}` of the standard use cases follow the property; the standard `create` takes the id when the entity makes none, and an integer `{id}` in an HTTP path is read as a number. Only the default generator (and `Uuid` with it) skips the check of the id it made. New exports: `idOf`, `isIdStrategy`, `isIdValue`, `Uuid`, `Key` (and their properties `UuidKey`, `TextKey`), `InvalidIdStrategy`, `EntityIdStrategy`, and the types `IdStrategy`, `IdValue`, `IdValueOf`, `IdentityWithId`, `RequiredIdInput`, `EntityIdOptions`, `EntityConstructorWithId`, `EntityIdOf`. `app.describe().entities.<Name>.id` gives `{ property, generated }` for an entity with the option. See `docs/entities.md#ids`.
- `@afora/codegen`: an entity of `afora.json` takes `"id": "uuid7" | "uuid" | "key"`, generated as `{ id: Uuid }` / `{ id: Key }` and extracted back (by the strategy itself: any other `idOf` throws `ExtractionError`). `afora.schema.json` has it.
- **Ids the database assigns** (#122). `entityOf(blueprint, { id: Serial })` gives an entity a positive integer id that the database assigns as it stores it (an auto-increment, `serial` or identity column). Built without an id, the entity is valid and has none (`id` reads `undefined`, typed `number`, and `toJSON()` leaves it out; it equals only itself) until `repository.create` inserts the row without `id` and sets the one the provider gives back. Its `onCreate` events wait for the id: `create` queues them, before any event emitted since the entity was built. `IRepositoryProvider.insert` now gives `Promise<void | { readonly id: IdValue }>` (`ProviderResults["insert"]` follows), and `ProviderCapabilities.generatedIds?: true` advertises a provider that assigns ids: the in-memory provider (a counter per entity that never gives an id twice, a rolled back transaction included) and `@afora/drizzle` (SQLite and Postgres, through `RETURNING`). A repository with `create` over a provider without it throws the new `UnsupportedIdentity` when declared, when an application binds it, or on `app.start()` for a provider made on start; `@afora/dynamodb` has no such capability. The standard `create` use case and `resourceOf` do not take the id; `{id}` in a path is read as a number. `app.describe().entities.<Name>.id.generated` is `"database"` for it. `providerContract` runs the cases of assigned ids with `capabilities.generatedIds` (or `{ generatedIds: true }`) on an entity named `Serials`. New exports: `Serial`, `SerialKey`, `UnsupportedIdentity`, `UnstoredEntity`; `IdStrategy` takes `"database"` as its second parameter and has `generatedBy`. A new Serial entity given an id of its own is refused by `create` and by `increment` with `create` (`UnsupportedIdentity`), as it would leave the database sequence behind; an id from the provider is validated by `SerialKey` (a positive integer up to `Number.MAX_SAFE_INTEGER`). An entity not created yet is refused with the new `UnstoredEntity` by `update`, `delete` (before `destroy()`), `restore`, `increment`, and when another entity holds it. See `docs/entities.md#ids-the-database-assigns`.
- `@afora/codegen`: `"id": "serial"` is accepted, generated as `{ id: Serial }` and extracted back; `afora.schema.json` has it. `@afora/mcp`: the guide names it.
- Integer ids work with auth: the standard `refresh` finds an entity whose id is an integer from the text subject of its token, and an `access.context` key that is an integer (or a number, or a boolean) gets the subject or claim as one, instead of failing with `InvalidUseCaseContext`. The JWT subject stays a string.
- `OwnerId`: the `ownerId` of the `ownable` plugin now holds the id of an entity of any strategy (text of 1 to 256 characters, a UUID kept in lower case, or a positive integer), not only a UUID v7. `isOwnedBy` and `transferTo` take a string or a number; `isOwnedBy` compares a UUID in any case and a number by value. A UUID v7 owner behaves as before.
- Repositories handle ids as strings or numbers (`IdValue`): the in-memory provider, references between entities (loaded in batches by id), `delete`/`restore`/`increment` by id. `IRepositoryProvider.remove` and `increment` take an `IdValue`; the `id` in the details of `DeletedEntity`, `RepositoryEntityNotFound`, `RepositoryConcurrencyConflict`, `InvalidStoredSchemaVersion` and `SchemaMigrationInvalidRow` is an `IdValue`. The DynamoDB provider still needs a non-empty string id (`Uuid` and `Key` qualify).

### Services as dependencies (#115)

- **Services as dependencies** (#115). `serviceOf<T>(name)` declares a service, a dependency of use cases next to use cases, repositories, environments and `Logger`: a cache, a storage, a client of another API. `applicationOf({ services: { cache: (scope) => value } })` gives its value by name, made once per call (the use cases a call runs share it) from a `ServiceScope`: the `context` of the call, the `principal` an output authenticated, its `logger`, `environment(Env)`, and `native`, the request of the sink (the Hono context, for `waitUntil` on Workers). A factory may be async: the services a use case declares are made when its `execute` starts, so `this.dependencies.cache` is the value, read without `await`. `execute({ cache })` replaces it, like any dependency. Reading a service nothing gives throws the new `ServiceNotBound`, and reading one before or after `execute` the new `ServiceOutsideExecution`; an application with a use case that declares a service it does not give throws `UnregisteredUseCaseDependency`; `describe()` reports `{ kind: "service", ref }` for the dependency and `services` for the application. `OperationCallOptions` takes `native`, which the HTTP sinks give. New exports: `serviceOf`, `isService`, `ServiceNotBound`, `ServiceOutsideExecution` and the types `ServiceDeclaration`, `AnyService`, `ServiceScope`, `ServiceFactory`, `ServiceValueOf`. See `docs/use-cases.md#services`.
- `@afora/codegen`: a top-level `services` (`{ "cache": { "import": "../services.ts#cache" } }`) and a use case dependency that names one, generated as `serviceOf<Awaited<ReturnType<typeof cache>>>("cache")` (the factory imported with `import type`) and `applicationOf({ services })`, extracted back with `imports["services.<name>"]`. New issues `invalid_services` and `duplicate_name` (a service named like a declaration); a service named `Logger` is `invalid_name`. `afora.schema.json` describes it.

### File uploads with multipart/form-data (#118)

- `ctx.file` (`FileProperty`) holds any file and `ctx.fileOf({ types?, maxBytes?, name?, optional? })` (`fileOf`) a file of the media types given (`"image/*"` takes any image) of at most `maxBytes`. The value is a `File` (any `Blob`), checked and kept as it is, never copied; a value it rejects throws `InvalidFile`, an issue at its key (a 400), and invalid options throw `InvalidFileOptions`. Its schema is `format: "binary"`, which OpenAPI and JSON Schema write as `type: "string", format: "binary"` (`contentMediaType` for one exact type). New types `FileClass`, `FileOptions`, `TFile`. See [`docs/std-properties.md#files`](docs/std-properties.md#files).
- `compileRoutes` reads the input of an operation that holds a file from a `multipart/form-data` body when the request sends one, through the new optional `HttpRequest.form()` (type `FormParts`): files as they are, text coerced to numbers and booleans, objects as JSON text, repeated keys as a list; the path, route query, headers and cookies are placed over it as over JSON (#119 hardening kept). A server without `form` answers 415 `UnsupportedMediaType`, an unreadable body 400 `InvalidRequestBody`. A JSON body still reads the other keys. A file on a `get`, a `delete` without a body, or as a path, query, header or cookie key throws `InvalidOutputStage`. The body size is for the server or proxy to limit; `maxBytes` checks each file. See [`docs/outputs.md`](docs/outputs.md).
- The `openapi` sink gives such an operation a `multipart/form-data` `requestBody`.
- `@afora/hono`, `@afora/express`, `@afora/fastify` and `@afora/elysia` read multipart bodies with the platform `Request.formData()`, no new dependency (Fastify registers a `multipart/form-data` parser that keeps the bytes; Elysia reads `FormData` only for multipart requests). `httpProviderContract` checks uploads: the file the handler sees, a wrong type and a large file as 400 issues at the key, text parts coerced, repeated keys as a list.
- **Hardening.** A multipart body is walked once and capped at `maxParts` parts (a new `HttpOptions` key, 1000 by default; more is a 413 `TooManyParts`); of the undeclared keys only the first is kept. A file declared as a PNG, JPEG, GIF, WebP or AVIF must start with the bytes of that format (400 `InvalidFileContent`), and `image/*` does not take `image/svg+xml`, which only its own name does. An `Exception` thrown by `form()` keeps its status (500 by default). A file cannot be `sensitive` or `unique` (`InvalidRecordDeclaration`), and an entity cannot hold one (new `EntityHoldsFile`). `@afora/express` answers a body another parser read with a 500 `MultipartBodyAlreadyRead`; `@afora/elysia` reads a multipart body only when the route asks, so a malformed one is a 400; on Elysia and Fastify a multipart body to a route without a file is read as text, a 400 as on Hono and Express. `httpProviderContract` checks malformed bodies, a missing boundary, a disguised image and multipart on a JSON route.
- `@afora/codegen`: a field (and a property declaration) `{ "file": { "types": [...], "maxBytes": n } }`, and the Std `"file"`, generated as `ctx.fileOf(...)` / `fileOf(...)`, extracted back and checked (`invalid_file`; not an environment variable). `afora.schema.json` has it. `@afora/mcp`: the guide shows it.

### A list as the response (#117)

- The `response` of `useCaseOf` can be a list made by `listOf` (`response: listOf(ArticleSummary)`), not only an object blueprint: `execute` resolves with the frozen array of the items, typed as a read-only array of their value (`readonly { slug: string; title: string }[]`; `UseCaseResponse`, a dependency function and `strictSteps` follow it). The array and each item are validated (an invalid item is an `InvalidUseCaseResponse` whose issue paths start with the index), the events of the entities in it are collected, and a child use case may answer one. An optional list, or a `route.setCookie` with a list response, throws `InvalidUseCaseDeclaration`. The HTTP sinks send the array as the JSON body, OpenAPI documents it as `type: array` with `items` (its records become components), and the MCP and WebSocket sinks send it as is. `OperationDescriptor.response` and the `response` static are `AnyUseCaseResponse` (an object blueprint or a list); `app.describe()` gives a list response as `responseList` (with `response: {}`). New types `AnyUseCaseResponse`, `UseCaseOutput`, `ResponseOf`, `ResponseValue`, `ResponseBlueprint`, `ResponseSetting` and `BlueprintListValue`; the `Output` parameter of `UseCaseSettings`, `UseCaseConstructor` and the other use case types extends `UseCaseOutput`, and an object response keeps its types as they were. See [`docs/use-cases.md#a-list-as-the-response`](docs/use-cases.md#a-list-as-the-response).

### A status chosen at run time (#116)

- `withStatus(status, body)`: the `execute` of a use case may return the body of its response with another HTTP status, e.g. a health check that answers `200` or `503` with the same body (`return ok ? body : withStatus(503, body)`). The body is validated against the `response` and its events are collected as for any return. The route declares each status other than its own in `route.statuses` (`{ method: "get", path: "/health", statuses: [503] }`): each a 2xx with a body (not 204 or 205), a 4xx or a 5xx, but not 400 or 500 (kept for the problems every operation documents), nor the route `status`, each once, else `InvalidUseCaseDeclaration`; the `route` option of the sinks takes `statuses` too, over the use case route (`InvalidOutputStage` for the same mistakes). The HTTP sinks (`hono`, `express`, `fastify`, `elysia`, through `compileRoutes`) send the body as JSON with that status, and answer a status the route does not declare with the new `UndeclaredStatus` (`Output` layer), a 500 whose detail is always masked. A 5xx chosen this way is a success-shaped body, not a problem. The `openapi` document has one response per status, with the same content (a status that is also an error status gets both media types), and descriptions such as `Service unavailable.` for 503. `httpProviderContract` checks it.
- The status only travels to the sinks: `execute()`, `command.run` and a use case called as a dependency resolve with the body, and the `mcpTools` and `websocket` sinks send the body. `withStatus` gives a view of the body made for the call, typed as the body and reading as it (fields, record getters and methods, `Array.isArray`), so the return type of `execute` and of a direct call stays the response; the status belongs to the view, never to the body, so a shared or frozen body cannot carry it to another call, concurrent or after a throw. `operation.invoke` resolves with such a view, and `chosenStatusOf(value)` in `@afora/core/adapters` gives its status, for the HTTP sinks; a transform that wraps `invoke` must resolve with the same value for the status to survive. In steps, a `run` step may return it and `return` give its result. `operationRoutes` gives each route its `statuses`. See [`docs/use-cases.md#a-status-chosen-at-run-time`](docs/use-cases.md#a-status-chosen-at-run-time).
- `@afora/codegen`: a use case route in `afora.json` takes `"statuses": [503]`, checked (`invalid_route`), generated and extracted back; `afora.schema.json` has it. `withStatus` itself is written in a hand-written `execute` or in the function of a `run` step.

### A body on DELETE routes (#119)

- **Security fix, behavior change** (`@afora/core` and every HTTP sink). An input key the use case route reads from a header, a cookie or its `query` keys is now read only from there: a value the client sends for it in the body (or, on a `get` or `delete`, in the query string) is dropped. Before, a request without the header kept the body's value, so `{ "tenant": "evil" }` without `x-tenant` gave the tenant `"evil"`. A missing header or cookie now leaves the key absent, and the blueprint decides (a required key is a 400). `httpProviderContract` checks it.
- `route: { method: "delete", body: true }` reads the input keys with no other place from a JSON body instead of the query, merged as for the other methods (the path, the route query keys, headers and cookies win); an empty body is `{}`. It is an opt-in, so existing `delete` routes, their clients and their documents do not change. It is taken by the use case route (`route` setting and `@Route`) and by the `route` option of the sinks (`openapi`, `hono`, `express`, `fastify`, `elysia`), which wins; `body` on a `get`, `post`, `put` or `patch` is rejected (`InvalidUseCaseDeclaration`, `InvalidOutputStage`). The `openapi` document gives such a route a JSON `requestBody`, `required` only when a field left in it is, and `operationRoutes` reports it as `body: true`. `httpProviderContract` checks that every HTTP sink delivers the body of a `DELETE`. See [`docs/use-cases.md#routes`](docs/use-cases.md#routes).
- **Types.** `RouteDeclaration` and `RouteSettings` are now type aliases that take `body` only with a `delete` method, as do `@Route` (generic over its method) and the `route` option of the sinks; `body` on another method is a type error. New types `RouteFields` (what a route says besides its method and `body`) and `RouteBody<Method>`.
- `@afora/hono`: a `delete` route with `body: true` can be a webhook.
- `@afora/codegen`: a use case route in `afora.json` takes `"body": true`, checked (`invalid_route` off a `delete`), generated and extracted back. `afora.schema.json` has it.

### Problem details: declared exceptions keep their detail (#120)

- **Problem details** (`@afora/core`, `@afora/hono`, `@afora/express`, `@afora/fastify`, `@afora/elysia`, `@afora/ws`, `@afora/mcp`). An exception the output declares keeps its `detail` at a 5xx (#120): `statuses: { PublishFailed: 502 }` answers with the message of `PublishFailed` instead of `"Internal error."`. Declared means its name is in the output `statuses` or it matches a class of `operation.errors`: listing an exception there exposes its message at a 5xx, afora's own exceptions included when you list them on purpose. Exceptions the output does not list stay masked unless `debug` is on, and `UnexpectedError` (an error that is not an exception, with its raw message, or any exception carrying that message), `InvalidCommandEnvironment`, `InvalidEnvironment`, `InvalidApplicationEnvironment` and `InvalidUseCaseResponse` are never exposed, even when listed. `problemOf` takes `statuses` and `operation` to decide it, and every sink passes them. In `@afora/ws`, an error outside an operation call (a message the endpoint fails to handle) now also gets the status the output `statuses` give it.

### Wrapping and spying on a provider (#124, #121)

- `wrapProvider(provider, { around })` runs `around({ operation, context, args }, next)` around each operation of a repository provider that takes a context, for logs, traces and spies. The result is typed as the provider it wraps, with no cast, and has the same shape: a plain frozen object with the same operations (`increment`, `migrate`, `transaction` and `close` stay absent when the provider has none), `capabilities` read live, and the other members bound at wrap time. `args` is typed by operation, and `around` must give the result of the operation, which `next()` gives (a missing `return` is a type error). The provider a `transaction` gives is wrapped with the same interceptor, and wraps compose. A provider of `providersOf` is rejected with `InvalidRepositoryDeclaration`: wrap the provider before giving it to `providersOf`. New types `ProviderOperation` (the union of the operations taking a context), `ProviderCall`, `ProviderResults` and `ProviderInterceptor`. See `docs/repositories.md#wrapping-a-provider`.
- `spyProvider(provider)` in `@afora/core/testing`: a provider for tests that forwards to `provider` (through `wrapProvider`) and records each call as `{ operation, entity, args }` (`entity` is `recordNameOf` the entity), transactions included. `calls(entity?, operation?)` reads them (by entity name or class), `fail(entity, operation, error, { times })` makes an operation reject the next `times` calls (or until `reset()`), and `reset()` forgets both. The spy is the provider, typed as it, so it goes to `applicationOf({ provider })` and lets a test count reads or inject a failure behind an HTTP sink, where repositories, being frozen, cannot be spied on. `docs/testing.md` explains why repositories are frozen and shows both ways: `spyProvider` behind a sink, overrides in `execute()` for a direct call.

### JSON Schema and issue messages (#123)

- `jsonSchemaOf(field)` (#123): the JSON Schema (draft 2020-12) of a property, blueprint, list, variant, record or entity, as a standalone document with `$schema`, each record held inside defined once under `$defs` by its name and referenced as `#/$defs/<Name>`, variants as `oneOf` without the OpenAPI `discriminator`, the read-only identity of an entity left out of `required`, and the schema of a property with an `$id` defined once under `$defs`, without it, so the document is self-contained. It shares the walker of `toOpenAPI`, whose output does not change, and keeps its `writeOnly` sensitive keys and `readOnly` entity identity. For whatever reads JSON Schema rather than OpenAPI, such as an MCP `describe_schema` tool. Type `JSONSchema`. See [`docs/openapi.md#json-schema`](docs/openapi.md#json-schema).
- **Behavior change.** When a `preHandle`, `handle` or `afterHandle` throws an error that is not an `Exception`, the issue `safeParse`, `~standard.validate` and problem+json `issues[]` give has the error's message as it is (`"Use lowercase letters, numbers and hyphens."`), no longer prefixed with `Invalid value for property "slug": `, since the issue `path` already names the property (#123). An error with an empty message gives `"is invalid"`. The `InvalidPropertyValue` a property's constructor throws and its `cause` keep the prefix. The message of the exception a record throws for that key (built from its first issue, as `InvalidRecordValue` is) loses the inner prefix: `Invalid value for "slug" of record "Post": Use lowercase letters, numbers and hyphens.`, where it read `...: Invalid value for property "slug": Use lowercase...`. A client that stripped the prefix can stop. See [`docs/properties.md`](docs/properties.md).

### Documentation (#93, #67)

- The [exceptions reference](docs/reference/exceptions.md) lists the problems the HTTP layer answers by itself (`InvalidRequestBody`, `UnsupportedMediaType`, `TooManyParts`, `InvalidFileContent`) and the exceptions a sink package throws (`MultipartBodyAlreadyRead` in `@afora/express`). The `@afora/mcp` README and the CLI page give the type check as `bunx --no-install tsc`, with `npx --no-install tsc` as the fallback.
- New guides: [Building with an agent](docs/building-with-an-agent.md) (`@afora/mcp`, what to review, the CI checks), [Storing data](docs/storing-data.md) (from memory to Drizzle or DynamoDB, what each provider can do) and [Real time](docs/real-time.md) (`@afora/ws`, from the command to the socket). [Schema evolution](docs/schema-evolution.md#from-commit-to-production) gains the steps of a change from commit to production.
- A tested recipe, [Uploading a file to a storage](docs/recipes/file-upload.md) (`fileOf` and a service), run by `bun run test:interop`.
- The features of this release are in the tutorial, the Hono + Zod guide, the FAQ, the glossary and troubleshooting.

### The agent-built evaluation, ready for N runs per model (#58)

- `examples/agent-built`: `bun run eval:agent-built -- --runs 20 --models <a>,<b> --briefs 2,3 [--db sqlite]` makes N runs per side, model, brief and database with the Claude API (`scripts/eval.ts`), retries a run that hits an API error, then evaluates every run; `--dry-run` prints the plan and a rough token estimate without a key. Without a key it still exits before any run. A third brief (`BRIEF.v3.md`) describes the same product and contract without listing the guarantees, and is checked with the same invariants, ownership included. A sixth invariant checks that the capacity holds when the last seats are bought at once. `--db sqlite` runs both sides on SQLite: the baseline on `bun:sqlite`, the afora run on the `drizzle` provider of `@afora/drizzle`, offered through the providers catalog of the MCP server. Both sides run the same tool loop with the same model, effort and turns: the baseline gets tools to write and read its files, type-check them and send requests to its app, in place of the MCP tools, and for brief 3 neither side's instructions say which guarantees hold. Only API errors are retried; any other failure, or an evaluation past its timeout, counts as a run failing every invariant. `eval/RESULTS.md` now reports the pass rate of each invariant per model, effort, brief, database and side with a 95% Wilson interval, and labels the committed Claude Code runs as not scripted; they pass the new check too. No scripted run has been made yet.

## 0.0.12 — 2026-11-11

### Changed

- **Docs.** A new line, "Simple to write. Built to hold.", and a shorter README: why afora, what it gives developers and agents, the quick start (its `afora.json` version folded), the packages and the chart. The benchmark tables, their analysis and the comparison with other validators moved to `docs/performance.md`, generated from the same `bench/results/latest.json`; `docs/brand.md` holds the line, the descriptions, the voice and the palette. The benchmark chart uses the colors of the brand, in light and dark.
- **Breaking** (`@afora/codegen`, `@afora/mcp`). In an `afora.json`, a `run` step with `args` must declare `params` (#98): `check`, `generate` and the validation of the MCP tools (`afora_spec_validate`, `afora_spec_upsert`, `afora_spec_write`) report the new error `run_without_params` at the `args` of the step. A `run` without `args` needs no `params`. An agent writing the spec has no compile step that knows the parameters of the function, so without `params` the function ran on whatever the args resolved to. In TypeScript `useCaseOf` does not require it (`strictSteps` checks the parameters of `fn` at compile time); a hand-written use case without `params` still extracts, but the spec fails validation until it is declared. The README quick start, the MCP guide and `docs/use-cases.md` and `docs/afora-json.md` declare it. See Migration below.

### Docs

- `examples/agent-built` checks ownership (#60). Its brief is now version 2 (`BRIEF.md`): logging in gives a JWT, and only its organizer can read or change an event (`PATCH /api/events/{id}` is new). The evaluation gains a fifth invariant, "only its organizer reads or changes an event": 401 without a token or with a malformed or forged one, 404 or 403 for another organizer, and an event cannot be created for someone else. A new afora run, `runs/claude-code-2`, declares it with `access` and the `owner` option of the standard use cases, without code, and a new Hono + Zod baseline writes it by hand. Both pass all five. Each run names in `run.json` the version of the brief it is evaluated against, so the brief 1 runs (`BRIEF.v1.md`) keep their results.
- `docs/use-cases.md#strict-steps` says how the `"$..."` references of steps behave under an editor rename (#97): with `strictSteps: true` every stale reference is a compile error offering the names in scope; without it the dependency and action names are checked by TypeScript and a stale `$input.<key>` throws `InvalidUseCaseStep` at declaration. It recommends `strictSteps: true` for hand-written steps; no language service plugin or typed references are planned.

### Migration

`@afora/codegen`: give each `run` step with `args` a `params` whose fields match the args by position, as a blueprint by name or inline.

```jsonc
// before
{ "run": "hashPassword", "fn": { "import": "../hash#hashPassword" }, "args": ["$input.plainPassword"], "as": "hash" }
// after
{ "run": "hashPassword", "fn": { "import": "../hash#hashPassword" }, "args": ["$input.plainPassword"], "params": { "fields": { "plain": "string" } }, "as": "hash" }
```

In TypeScript, for a use case you extract with `extractSpec`, declare `params: blueprintOf((ctx) => ({ plain: ctx.string }))` on the step.

## 0.0.11 — 2026-11-11

The `@afora/core` 0.0.10 was not released: these changes ship in 0.0.11. `@afora/otel` 0.0.10, published by hand to create the package on npm, requires `@afora/core` >= 0.0.11; use `@afora/otel` 0.0.11.

### Changed

- This release republishes every `@afora` package through npm trusted publishing (OIDC): `@afora/fastify`, `@afora/express`, `@afora/elysia` and `@afora/dynamodb` 0.0.9 went out through a token, without provenance, and their trusted publisher stayed pending validation. The Release workflow no longer passes a token, so every package is published with provenance or the release fails.
- **Messages.** A property exception raised through a record names the key and the record: `Property "password" of record "User" is required.` and `Invalid value for "email" of record "User": ...`, instead of `Property "string" is required.` (the name of the property, which says nothing of where it failed). The name, class, `details` (`{ key }`) and `trace` are the same, and the exception of the property in the trace keeps its own message. Code that matches the whole message of a record rejection must follow; see `docs/records.md`.
- **Messages.** `InvalidUseCaseInput`, `InvalidUseCaseContext` and `InvalidUseCaseResponse` name their first issue: `Invalid UseCase response: "user" is required.`, with `(and N more)` when there are others, instead of `Invalid UseCase response.`. `details.issues` is the same. For a 400 this message is the `detail` of the problem+json; the `detail` of a 5xx stays `"Internal error."`.
- With `strictSteps`, TypeScript checks the `return` step against what the response blueprint takes, as it checks the `values` of a `build`: a missing key, a value of another type or a result that may be `undefined` is an error (it was checked as references only, and a wrong response failed when the use case ran). A wrong value now names the type that is taken instead of `never` (`Type 'string' is not assignable to type 'number'`), and a reference that only fails because it may be `undefined` is offered the hint `"<ref> may be undefined: ensure it exists first"`. It costs about 3% more per edit on a strict steps use case; without `strictSteps` nothing changes. See `docs/use-cases.md#strict-steps`.
- The quick start of the README declares `strictSteps: true`.

- **Breaking.** The stable surface is cut before the 27.0 freeze (#59). These moved from `@afora/core` to `@afora/core/experimental`, outside the contract (15), all types: `AbstractPropertyConstructor`, `IPropertyCollection`, `EntityStorageSettings`, `RepositoryCount`, `RepositoryCreate`, `RepositoryDelete`, `RepositoryIncrement`, `RepositoryRestore`, `RepositoryUpdate`, `RepositoryExists`, `RepositoryExplain`, `RepositoryFindCursor`, `RepositoryFindMany`, `RepositoryFindPage` and `RepositoryForEachPage` (name a repository with `RepositoryOf`). Nothing changes at run time. Twenty-six other unused exports were weighed and stay stable; `docs/api-tiers.md` ("Moved before 27.0") gives the reason for each, moved or kept, and what would promote a moved one back. See Migration below.
- The version scheme is year-based, `YY.minor.patch` (#62): the first stable release is 27.0.0, the major is the year of the cycle and only a major may break the contract. `VERSIONING.md` describes it, drops "A major is not planned", says that a breaking change ships only in the next year's major after a deprecation, and has the changelog template at `27.1.0`. `docs/api-tiers.md` and `docs/README.md` say 27.0 where they said 1.0.
- `VERSIONING.md` has the rules of release candidates (#63): `27.0.0-rc.1` goes to `next` once the blocking issues of the 27.0 milestone are closed, only fixes land during the rc, it stays open at least two weeks after the last candidate, and `27.0.0` ships when no blocking issue is open.
- The Release workflow fails on a version that is neither `0.0.<n>` nor `<YY>.<minor>.<patch>[-rc.<n>]` with `YY` at 27 or more, or whose numbers have leading zeros.
- `CONTRIBUTING.md` describes how a change is reviewed and how any maintainer makes a release (#70), and lists every package.
- **Breaking** (`@afora/codegen`). A use case implemented by `{ "import" }` can be a dependency of another use case and be `call`ed by its steps (#64); the `import_dependency` issue is gone. To make this possible, each use case that hand-written code needs (the `<Name>Base` of every `import` use case, and every steps use case such a class depends on) is generated in its own `<kebab-name>.use-case.ts` in `output.dir`, and `use-cases.ts` re-exports it. New issues: `import_cycle` (a hand-written module that would import itself back through the generated files), `file_collision` (two use cases that would get the same file name) and `generated_file` (an `{ "import" }` of a file the generator writes in `output.dir`, such as `./greet.use-case`). `writeGenerated` removes stale generated `*.use-case.ts` files. See Migration below.
- Every export of `@afora/core`, `/adapters`, `/experimental` and `/testing` has JSDoc (#92). The main builders (`propertyOf`, `blueprintOf`, `recordOf`, `entityOf`, `eventOf`, `repositoryOf`, `useCaseOf`, `environmentOf`, `exceptionOf`, `guard`, `applicationOf`) have an `@example` that is type-checked; functions that throw name the exception with `@throws`, and settings with a default carry `@default`. The block of `IRepositoryProvider` was attached to the wrong declaration.
- `@afora/core` is smaller in a bundle and loads faster (#86), with no change to its API. Measured on an Apple M2 with Bun 1.4.4 and Node 22, on the cold start entry of `bench/` (`blueprintOf` with three properties and one `safeParse`, bundled with `Bun.build` minified): 418 kB minified / 110 kB gzip before, 190 kB / 53 kB after, from `src/index.ts` or from the built `dist/index.js` (422 / 111 kB before); 24 TypeBox compiles at import before, 3 after (the entry's own); a new process imports that bundle in about 17 ms on Node and on Bun, from 60 to 68 ms on Node and 44 to 47 ms on Bun measured side by side on the same loaded machine (38 and 26 ms on a quieter run). What changed:
  - Reading the TypeBox schema of a property, a blueprint or a record no longer compiles it. Twelve places only read it back through `schema.type.Type()`, which compiled first; the JSON Schema meta-schema of `ctx.schema` alone took 10 to 50 ms to compile at import.
  - `ctx.optional.*`, `ctx.list.*` and `ctx.list.optional.*` are made when they are first read, and kept. They were made for every field of every source on each `blueprintOf` (95 objects per blueprint with Std). They are still frozen, with the same keys, and `ctx.list.optional.x` is still `optionalOf(ctx.list.x)`; they are getters now, not data properties.
  - The TypeBox locales are no longer all kept by a bundler: `Locale` and `Settings` are imported by name (about 100 kB minified with Bun; esbuild still keeps them as soon as `Locale` is referenced).
  - `package.json` declares `"sideEffects": false`, so a bundler drops the modules an application does not import. No module of the package is imported for what it does at import.
  - `dist/` has one module per module of `src/`, transpiled and not bundled (`scripts/build.ts`), instead of four entries bundled with code splitting into shared chunks, which left a bundler no whole module to drop. The `exports` are the same, and the entries still share one copy of each class, symbol and registry. Imported without a bundler, the package has 133 files instead of 9: on Node that load takes about as long as before (the changes above pay for the extra files; about 20% longer than the same code in chunks would), and on Bun less.
- `bench/` bundles every entry with the TypeBox copy afora uses, the TypeBox entry included; it used the version `bench/package.json` pins.
- `Entity.safeParse` and `new Entity(value)` make the id, `createdAt` and `expiresAt` that the defaults of `entityOf` vouch for (#66) only once the rest of the value is known to be valid, so invalid input no longer pays for a UUID v7 and a time stamp, and the issues are the same, in the same order. A key that a configured `idGenerator`, an `entityBuilderOf` maker or the value brings is still checked first, as before. The default time stamp keeps its last formatted millisecond, and the record loop compares the few vouched keys as locals. On Bun, in the `bench:guard` cases, as a multiple of Zod 4 `safeParse` in the same process (it moves 10% to 20% with the load of the machine): flat valid 2.49x to 1.5x-1.8x (889 ns to about 550-850), flat invalid 2.24x to 1.4x-1.8x (1403 ns to about 875-1300), no-transform valid 3.43x to 2.0x-2.2x, no-transform invalid 2.48x to 1.4x-1.8x; `bench:guard` now holds `Entity.safeParse` to 2x Zod 4 (`ENTITY_LIMITS` in `bench/guard.limits.ts`). An entity built from plain objects that nest entities gets its id after theirs (UUID v7 ids sort the same way). When the entity makes `createdAt`, a `RangeError` from a lifetime too large for `expires: { after }` is raised for valid input only. `bench/RESULTS.md` is regenerated by the runner after the merge.

### Added

- `params` on a `run` step: a blueprint whose keys match the `args` by position. The args are parsed before `fn` is called, `fn` gets the values as the keys handled them, and a rejected arg throws `InvalidUseCaseStep` (`code: "invalid_args"`, the issues in `details.issues`) without running `fn`. Without `params` the args are still not checked at run time, as before. `useCaseOf` checks that it is a blueprint and that a list of args has as many items as it has keys; `describe()` gives it by its fields. `@afora/codegen` reads `"params"` (a blueprint by name or `{ "fields": {...} }`) in `afora.json`, checks it (`invalid_args`), generates it and extracts it back; `afora.schema.json` has it, and the `@afora/mcp` guide recommends it. See `docs/use-cases.md#steps`.

- Tracing (#65). `applicationOf({ trace })` takes an `ITracer`, a small structural interface of the core (`startSpan(name, attributes, parent)`, optional `withSpan(span, run)`; spans have `end(status, attributes)`), and makes a span per command operation (`command Posts.publish`), use case (`use-case Publish`) and repository call made through a use case (`repository Post.create`), at the points that log, nested as the calls are: a use case run by another nests in it, a repository method called through `this` nests in the call that made it, and the parent is passed explicitly, so nesting holds without a context manager. A span starts before the checks of its call (context, environment, dependency overrides), and the span of `command.run` covers its event policy, failing when a handler or publisher fails. Attributes are names and outcomes only (`afora.command`, `afora.operation`, `afora.use_case`, `afora.repository`, `afora.method`, `afora.outcome`); a failed span has `afora.exception.layer`, `afora.exception.name` and `afora.exception.unexpected` of the exception where it was first raised, never its message or details, and no span holds an input, argument, response or sensitive value. Without a `trace` the execution path is unchanged (no allocation or closure added). A tracer that throws (in `startSpan`, `end` or `withSpan`) breaks no call. The `trace` is inherited by `extends` and kept by `app.extend()`; `describe()` gives it as `{ kind: "opaque" }` (`ApplicationDescription.trace`). New exports: `memoryTracer` (keeps the spans with their parent, for tests), `InvalidTraceDeclaration`, and the types `ITracer`, `ITraceSpan`, `TraceAttributes`, `TraceStatus`, `MemoryTracer`, `MemorySpan`. See `docs/tracing.md`.
- New package `@afora/otel`: `otelTracer(tracer?)` adapts an OpenTelemetry `Tracer` (by default `trace.getTracer("@afora/otel")`) to `ITracer`. A command span is a child of the active span; failures set the status to `ERROR`. `@opentelemetry/api` is a peer dependency.
- `@afora/codegen`: `"trace": { "import": "./trace.ts#tracer" }` in `afora.json` generates `applicationOf({ trace })`; extraction needs `imports.trace`.
- `bun run stable:usage` (`scripts/stable-usage.ts`, after `bun run build`) writes `docs/plans/stable-usage.md`: each stable export of `@afora/core`, the examples, packages and docs that name it, and the used exports whose declarations name it (#59).

### Docs

- `docs/use-cases.md` states what steps are for and what they will never have (branching, loops, expressions), and `docs/afora-json.md` shows a use case that outgrows its steps and moves to `import` (#64).
- The content of the documentation site (#93, #67): `docs/nav.json` and `docs/site.md` give its sections, order and page types; new pages `std-properties.md`, `runtime.md`, `testing.md`, `cli.md`, `performance.md`, `faq.md`, `troubleshooting.md`, `glossary.md`, eight recipes in `docs/recipes/` (their code is run by `examples/interop/recipes.test.ts`), and the references `reference/api.md` (from the JSDoc), `reference/exceptions.md` (every exception, its layer, status and handling) and `reference/issue-codes.md`. Code examples that no longer matched the API were fixed.
- New checks, run in CI: `tests/api-surface/jsdoc.test.ts` (in `test:api`) fails on an export without JSDoc or an `@example` that does not compile; `docs:code` type-checks every ts block of `README.md`, `docs/` and the package READMEs (`<!-- docs:code skip: reason -->` and `<!-- docs:code continue -->` markers); `docs:coverage` fails when a stable, adapters or testing export is on no page; `docs:api:check` keeps the generated references up to date; `docs:links` checks that `docs/nav.json` lists every page.

### Migration

`@afora/codegen`: a handler of an `import` use case imports its base from the new file. Importing it from `use-cases.ts` keeps working only as long as no other use case (steps or `import`) depends on that handler: the dependent's `<kebab-name>.use-case.ts` imports the handler, the handler imports `use-cases.ts`, and `use-cases.ts` re-exports the dependent's file, a loop of imports that can reach the handler before its class is defined. The validator does not read handler code, so it cannot report this.

```ts
// before
import { RegisterBase } from "../domain/use-cases";
// after
import { RegisterBase } from "../domain/register.use-case";
```

**Types moved to `@afora/core/experimental` (#59).** Before:

```ts
import type { EntityStorageSettings, RepositoryCreate } from "@afora/core";
```

After: the same names, from the experimental entry; a repository method type can also be taken from `RepositoryOf`, which stays stable:

```ts
import type {
	EntityStorageSettings,
	RepositoryCreate,
} from "@afora/core/experimental";

// or, staying on the stable entry
import type { RepositoryOf } from "@afora/core";
type Create = RepositoryOf<typeof Post, ["create"]>["create"];
```

## 0.0.9 — 2026-11-11

### Changed

- Every `@afora` package (`codegen`, `mcp`, `hono`, `fastify`, `express`, `elysia`, `ws`, `drizzle`, `dynamodb`) requires `@afora/core` 0.0.9 or later: they import exports added or moved in this release (`@afora/core/adapters`, routes and access of a use case, the variant field).
- **Breaking.** The exports of `@afora/core` are split into tiers (#42); see `docs/api-tiers.md` for the tier of each one, with the reason. Application code keeps importing from `@afora/core`: everything the README and the docs show for declaring, running and serving a domain stays there (468 of 557 exports). See Migration below.
- **Breaking.** New stable subpath `@afora/core/adapters`, for authors of sinks, providers and code generators. These moved there from `@afora/core` (49): `coerceTextValues`, `outputValueOf`, `problemOf`, `PROBLEM_MEDIA_TYPE`, `statusOf`, `sinkOf`, `stageCatalogOf`, `stageKindOf`, `operationRoutes`, `routeOptionsIssue`, `requestIdHeaderOf`, `ROUTE_OPTION_KEYS`, `ENTITY_IDENTITY_KEYS`, `RESERVED_ENTITY_KEYS`, `RESERVED_RECORD_KEYS`, the symbols `Kind` and `Demo`; the provider types `IRepositoryProvider`, `RepositoryContext`, `RepositoryData`, `ProviderQuery`, `ProviderCapabilities`, `ProviderIncrementOptions`, `ProviderKeyset`, `ProviderUpdateOptions`; the sink types `OperationDescriptor`, `OperationRoute`, `Problem`, `ProblemOptions`, `SinkFactory`, `SinkSettings`, `SinkStage`; and the `app.describe()` types `ApplicationDescription`, `CommandDescription`, `ExceptionDescription`, `FieldDescription`, `FieldsDescription`, `LogDescription`, `OutputDescription`, `PropertyDescription`, `PropertyLineageDescription`, `PropertyReference`, `ProviderReference`, `RecordDescription`, `UseCaseDependencyDescription`, `UseCaseDescription`, `ProviderDescription`, `EventPolicyDescription`, `StageDescription`. Like the main entry and `@afora/core/testing`, it is part of the contract of `VERSIONING.md`.
- **Breaking.** Moved to `@afora/core/experimental`, outside the contract (9): `providerDescriptionOf`, `eventPolicyCatalogOf`, `eventPolicyDescriptionOf`, `stageDescriptionOf`, `propertyLineageOf`, `useCaseOriginOf`, `useCaseTargetOf` and the types `PropertyLineage` and `UseCaseOriginInfo`. `app.describe()` gives the same descriptions.
- **Breaking.** No longer exported (31): the base classes `AbstractProperty`, `AbstractDefineProperty`, `AbstractRecord`, `AbstractEntity`, `AbstractRepository` and `AbstractUseCase` (extend what `propertyOf`, `recordOf`, `entityOf`, `repositoryOf` and `useCaseOf` return); the guards `isApplication`, `isProviderSlot`, `isProviderStorage`, `isLogFactory`, `isBlueprint`, `isBlueprintList`, `isOptionalRecord`, `isRecordClass`, `isEnvironment`, `isProperty`, `isRecordPlugin`, `isRepository` and `isPasswordHash`; `recordFieldOf`, `schemaOf` and its type `SchemaClass`; `PropertyStates` and `UNEXPECTED_ERROR`; `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`, `PASSWORD_SPECIAL_CHARACTERS` and `passwordIssues`; and the `@internal` types `UseCaseContextOf`, `UseCasePluginContext` and `UseCasePluginsByName`.
- `@afora/hono`, `@afora/mcp`, `@afora/ws`, `@afora/drizzle` and `@afora/codegen` import their plumbing from `@afora/core/adapters` (and their tests `stageDescriptionOf` from `@afora/core/experimental`), so they need a `@afora/core` with that subpath. Code generated from an `afora.json` imports only from `@afora/core`, unchanged; the names it reserves for declarations (`afora_catalog` `reservedDeclarationNames`) are those of `@afora/core` only, so the names that moved can now be declared.
- `VERSIONING.md` lists `@afora/core/adapters` and `@afora/core/testing` as contract and `@afora/core/experimental` as not, uses the `**Breaking.**` marker of this file, and has the CHANGELOG template: from now on every breaking change has a Migration block, before and after. `docs/README.md` explains the tiers.
- **Breaking.** A value rejected by a property whose schema is a discriminated union (every variant an object that requires one same key with a literal, a different one in each) is told by the variant its key names, and by that one alone (#77); see `docs/properties.md`. It was told with the errors of every variant, as TypeBox `Errors` gives them: fifteen issues and more for one value, most of them about variants it was never meant to be. An object whose key names no variant, or has none, gets one issue at the key (`must be equal to one of the allowed values`, `invalid_value`). Unions that are not discriminated, and values that are not objects, are told as before. Code that counts or matches the issues of such a union gets fewer.
- A value rejected by a property whose schema is an object, an array or a union is told why without TypeBox `Errors`, as a string or a number already was: the schema is read once into its own explanation, which gives the same errors, in the same order, with the same paths, messages, locale and `maxErrors` (each variant of an `anyOf` with the limit to itself, as in TypeBox). It covers schemas made of the keywords of a leaf, `required`, `properties`, `additionalProperties: false`, `items` with one schema, `minItems`, `maxItems` and `anyOf`, at every depth; a schema with any other keyword (`allOf`, `not`, references, refinements) still goes to `Errors`. With the change above, an invalid value of the `union` case of `bench/` takes about 0.5x the time of Zod 4 `safeParse`, from 9.4x, and that case is back under the default guard limit of 1.15x.
- An entity does not check again the id and the `createdAt` it has just made with the defaults of `entityOf` (the built-in UUID v7 generator and `new Date().toISOString()`), which `Id` and `CreatedAt` keep as they are: `Entity.safeParse` takes about a quarter less time on a small object. Nothing else is trusted: the id of a generator set with `configure({ idGenerator })`, what a builder made with `entityBuilderOf` generates, and any `id` or `createdAt` the value brings are checked and handled as before.
- Creating an entity is faster (measured with `bun run bench -- --compare`, on Bun): `Entity.safeParse` takes 0.44x to 0.72x the time it took on an object of up to twenty values, about half on a small one. The default id generator builds a UUID v7 from a table of hexadecimal digits and takes its random bytes from a pool filled by `crypto.getRandomValues` every 64 ids, instead of one call and about 45 allocations per id; the ids are the same (RFC 9562, time-ordered, counting up within a millisecond). An entity also hands its `id` and `createdAt` to its record in the order of its blueprint.
- `blueprint.safeParse`, `blueprint["~standard"].validate` and the constructor of a record look up what they need of the blueprint and of the class on the first value and keep it, instead of on every value: about 5% less time on a small object for `blueprint.safeParse` and up to 12% for `Record.safeParse`. A class reads its record name (the `name` option or a `static recordName`) when its first record is built; changing a `static recordName` after that no longer changes the `source` of its issues.
- `inMemoryProvider` keys the table of an entity that declares a name (`entityOf(blueprint, { name })` or a `static recordName`) by that name instead of by its class, so a context made for a previous name of an entity reads its rows: two entity classes declaring the same name and sharing one provider now share a table. An entity without a name keeps a table of its own class.
- `useCaseOf` validates the paths of `$input` and `$context` at any depth when a steps use case is declared (through nested blueprints, list indices and `length`, and record fields; below a primitive there is no key; `$input.tags.length` is typed `number` with `strictSteps`), and `afora-codegen check` does the same; only the first key was checked.
- `useCaseOf` has one signature (it had one with `steps` and one without, so a wrong step was reported as "No overload matches this call" on the call): a type error in the settings or the steps is reported where it is. The returned class is the same; the settings type is the new `UseCaseDeclaration`. `UseCaseStepsSettings` takes `strictSteps?: boolean`.
- Validation is faster, with the same values and the same issues (#41). On the four cases of `bench/` (flat and nested, valid and invalid), `blueprint.safeParse` went from between 1.1x and 3.4x the time of Zod 4 `safeParse` to between 0.65x and 0.9x on Bun (and on Node), and `Record.safeParse` from between 1.4x and 6.4x to between 0.75x and 1.25x on Bun; see `bench/RESULTS.md`. What changed underneath:
  - A property that declares no `preHandle` skips the shape check that protects it, so its value goes through TypeBox once, not twice; `propertyOf` no longer gives every property a `preHandle` and an `afterHandle` that do nothing. A definition written on `AbstractDefineProperty` with a `handle` of its own keeps the shape check.
  - A rejected string, number, boolean, literal or enum is told why by each keyword of its schema, compiled once, instead of TypeBox `Errors`, which walks the schema on every call. The errors, their order and their messages are the same, and follow TypeBox's locale and `maxErrors`; object, array and union schemas got the same treatment later (see above), and refined schemas still go to `Errors`.
  - The path of a value is made only for an issue, and a field gives its value back without a result object.
  - `Record.safeParse` still builds the record through its constructor, for every class (a subclass with a constructor of its own and an entity included), but the record it is building no longer builds the exception of a value it rejects, with its stack and its trace: it hands its issues over. A constructor that wraps `super(...)` in `try`/`catch` catches, during a `safeParse`, a stand-in that answers as that exception (`instanceof`, `name`, `details`, `trace`...) and builds it only when it is read; see `docs/standard-schema.md`. `new Record(value)` is unchanged, inside a constructor too.
  - The `cause` of an issue raised by a property is a getter of the issue's class instead of a non-enumerable property of its own: `issue.cause`, `Object.keys(issue)`, spreading and `JSON.stringify` give what they gave; `Object.getOwnPropertyDescriptor(issue, "cause")` is now `undefined`. The issues of a rejected `Record.safeParse` are no longer a frozen array.

### Added

- `resourceOf(repository, { path, actions?, access? })` (#68): the standard `create`, `get`, `list`, `update` and `delete` for the `useCases` of `commandOf`, each with the route of a REST resource. Only a shortcut: the command is an ordinary one, typed by the repository and described by `describe()` as if written with `ctx`. With the types `ResourceAction`, `ResourceOptions` and `ResourceUseCases`. See `docs/std-use-cases.md#a-resource-in-one-line`.
- Docs (#67, #68): `docs/README.md` opens with a CRUD API that fits on one screen; `docs/tutorial.md` builds an API step by step, with Node commands beside the Bun ones and what a record is; `docs/coming-from-hono-zod.md` shows one endpoint both ways. Their listings are `examples/interop/crud.ts` and `tutorial.ts`, run by `bun run test:interop`. The quick start of the README declares the route of its use case (`POST /api/users`, 201).
- `@afora/mcp` (#75, #64, #69): the tool `afora_project` maps a project (operations, routes, access, entities), reading a TypeScript application with no `afora.json`; the guide says when a use case is steps and when it is code; the `mcpTools` sink enforces access; and what a spec names (`import`, `extends`) may not leave the project. `@afora/ws` enforces access too, from the principal of a session or an authenticator hook. `SECURITY.md` states the trust model of `@afora/mcp` and `@afora/codegen`.
- `@afora/codegen`: `route` and `access` in the `useCases` of `afora.json`, generated as settings and kept by the round trip (#75, #60); see `docs/afora-json.md#routes-and-access`.
- `@Route` and `@Access` accept the declaration the class already has, so a hand-written class may repeat what its generated base carries; a different one still throws `InvalidUseCaseDeclaration`.
- Three new packages, sinks that serve an output on other servers (#75): `@afora/fastify`, `@afora/express` and `@afora/elysia`. Each takes the options of `@afora/hono` (the `HttpOptions`) and the hooks `authenticator`, `middlewares` (of its server) and `app`, and is built on `compileRoutes`. See `docs/providers.md`.
- `httpProviderContract(name, { sink, fetch, close? }, runner)` in `@afora/core/testing`: the cases every sink that serves HTTP must pass, on real requests (declared routes, input from each place, context, problems, statuses, masking, access, cookies, request id, the document), with the type `HttpProviderContractSettings`. The four HTTP packages run it.
- Tokens and sessions, **experimental** (#60, #75), see `docs/auth.md#tokens-and-sessions`:
  - `jwtOf(options)` in `@afora/core/experimental`: JSON Web Tokens signed with a shared secret (HS256, HS384, HS512) on Web Crypto, with `sign`, `verify` (a `Principal`, or `Unauthenticated`) and `authenticator({ header?, cookie? })`; `InvalidJwtOptions` and the types `Jwt`, `JwtOptions`, `DescribedJwtOptions`, `JwtAlgorithm`, `JwtSubject`, `JwtTokenOptions` and `StdTokenOptions`.
  - The option `auth: { jwt: { secret: { env }, issuer?, audience?, algorithm?, header?, cookie? } }` of the sinks that serve HTTP (`HttpOptions`) authenticates callers from such a token and gives the OpenAPI document its security scheme.
  - The standard `login` takes `token: { secret: { env }, issuer?, audience?, expiresIn?, algorithm?, refresh?, scopes?, scopesFrom?, claims? }` and then answers a `token` (and a `refreshToken`) with the entity; new standard use cases `refresh` (a refresh token for new tokens) and `logout` (empty tokens, which remove cookies). Without the option `login` is as before.
  - Where these options are described (`describe()`, `afora.json`), the secret is named by its environment variable and a written secret is rejected.
- Every standard use case takes `route` and `access`, passed to `useCaseOf`.
- A route can send keys of the response as cookies: `setCookie: { [responseKey]: { name, httpOnly?, secure?, sameSite?, path?, domain?, maxAge? } }` (by default `HttpOnly; Secure; SameSite=Lax; Path=/`). The key leaves the body, an empty text removes the cookie, and the `openapi` sink leaves the key out of the response schema and documents `set-cookie`. An `OperationRoute` gains `setCookies`.
- `compileRoutes(operations, options, context, { source, authenticator?, document? })` in `@afora/core/adapters` (#75): the route table of an output for a sink that serves HTTP on any server. Reading the body, query, path, headers and cookies, coercion, the context, the caller, statuses, problems, the request id and the docs route are decided once, and a sink only routes each `{ method, path }` to `handle(request)` and sends its `{ status, headers, cookies, body }`. With it: `HTTP_OPTION_KEYS`, `httpOptionsIssue` and the types `HttpOptions`, `HttpRequest`, `HttpResult`, `CompiledRoute`, `RouteTable`, `CompileRoutesSettings`, `Authenticator` and `AuthRequest`.
- `sinkOf` factories take a second argument, the hooks (`sink(options, hooks)`), for what JSON cannot hold; `build` receives it as its fourth argument and the description of the stage leaves it out. `SinkSettings` and `SinkFactory` have a third type parameter for it.
- Authorization declared and enforced (#60, #75): the `access` setting of `useCaseOf` or the decorator `@Access(...)` says who may call a use case: `{ public: true }`, or an authenticated caller with all the `scopes`, that is the `owner` named by an input key (its subject, or a `claim`), with keys of the `context` filled from the caller over what the request sent. The check is made once per operation and runs in `invoke(input, { context, principal })`, before the input is validated, so every sink enforces it, and one that passes no principal fails closed. New exports of `@afora/core`: `Access`, the exceptions `Unauthenticated` (401) and `Forbidden` (403, `details.reason` `"scope"` or `"owner"`), both of the `Output` layer and known to `statusOf`, and the types `AccessDeclaration` and `Principal`. See `docs/auth.md`.
  - An `OperationDescriptor` has an optional `access`, and `OperationCallOptions` an optional `principal`.
  - The `openapi` sink derives the `security` of an operation from its access (the `default` scheme, else the only one, with the declared scopes; `security: []` for a public one under a `default`) and documents its `401` and `403`. `security.operations[id]: false` on an operation with an access throws `InvalidOutputStage`.
  - `app.describe().useCases.<name>.access` carries the declaration.
  - A call in process (`execute`, `app.run`, `command.run`) is not checked.
- A use case can declare its HTTP route (#75, #68): the `route` setting of `useCaseOf` (`{ method, path?, status?, query?, headers?, cookie? }`) or the class decorator `@Route(method, path?, options?)`, which record the same frozen data in the static `route`. The blueprint stays the only description of the input; the route says which keys are read from the path, the query, a header or a cookie, and those must be scalar keys with one place each (`InvalidUseCaseDeclaration` otherwise). `@Route` is a standard decorator (no `experimentalDecorators`, no `Symbol.metadata`) that also runs as a legacy one. New exports of `@afora/core`: `Route` and the types `RouteDeclaration` and `RouteSettings`. See `docs/use-cases.md#routes`.
  - An `OperationDescriptor` has an optional `route`, and `operationRoutes` resolves method, path and status from the `route` option of the sink, then the route of the use case, then the default. An `OperationRoute` gains `body`, `query`, `requestHeaders` and `cookies`.
  - The `openapi` sink documents the keys a route reads elsewhere as `in: query`, `in: header` and `in: cookie` parameters and leaves them out of the request body.
  - `app.describe().useCases.<name>.route` carries the declaration.
  - The error for two operations on one method and path names both operation ids.
- `variantOf(key, variants)` and `ctx.variantOf` (#80): a field that holds one of several blueprints, told apart by the value of `key`, which is the name of the variant; see `docs/blueprints.md`. The blueprints do not declare the key, the field adds it, first. A value is handled by the blueprint its key names as a nested blueprint handles it (handlers, issues with their codes and paths, frozen result), and its type is the union of the variants, narrowed by the key. `optionalOf` and `listOf` take it; it has a `~standard`; `toJSON` masks the sensitive properties of a variant; `stripUndeclared`, `describe()` (a new `kind: "variant"` of `FieldDescription`), the schema lock and `diffSchemas` (each variant by its name) and `toOpenAPI` (`oneOf` with a `discriminator`) handle it. `variantOf` is a reserved key of the blueprint context, so a plugin that declared a property or a factory with that name now throws `ReservedBlueprintKey`. New types: `IBlueprintVariant`, `AnyBlueprintVariant`, `OptionalBlueprintVariant`, `BlueprintVariants`; new exception: `InvalidBlueprintVariant`. A variant can also be a record class or an entity: the value is then an instance, told apart by its class, and the key is only in the plain value given, in `toJSON` and in what is stored; an entity is stored by reference as `{ [key]: name, id }` and read back through the relations of the repository. Not yet: `sliceOf` by the keys of a variant, and the schema evolution options of the properties inside a variant on read. A union that needs no properties of its own is still faster as the schema of one property (about half the time on valid values), which is what the `union` case of `bench/` measures.
- `afora.json` has a variant field (#80): `{ "variant": { "key": "type", "of": { "click": "Click", "visit": { "fields": { "path": "string" } } } } }`, where each variant is a declared blueprint, record or entity, or a blueprint declared in place, and `optional` and `list` apply as to the other forms; see `docs/afora-json.md`. `@afora/codegen` validates it (new issue code `invalid_variant`: an empty key, no variant, a variant that declares the key, a record or an entity named by two variants; `unknown_type`, `wrong_kind`, `missing_relation` for an entity among the variants, `invalid_environment_field`, and `invalid_index` for an `orderBy` on it), follows `$input` paths into it, generates it as `ctx.variantOf(...)`, and extracts it back from `describe()`, where it threw an `ExtractionError`. `afora.schema.json` and the field schema of the `@afora/mcp` tools have the new form, and the `@afora/mcp` guide teaches it. New types `VariantField` and `VariantSpec` in `@afora/codegen`. The generated code hugs a last object argument of `listOf` as Biome prints it (`listOf(X, {` on the first line) when the call does not fit on one line; such a call was broken argument by argument, which Biome reformats.
- A new kind of field costs the editor about 3% more type work per edit in every case of `tests/type-perf`; its ceilings were raised by that, and the largest case is at 98% of the target.
- `examples/agent-built`: a ticketing backend built only through the `@afora/mcp` tools from a written brief (`BRIEF.md`), with the tool calls committed and replayed byte for byte (`scripts/replay.ts`), and an invariant evaluation on the running API (`eval/`): no sensitive value in any response, undeclared keys rejected, business errors as problem+json with the right status and never a 5xx, unique keys enforced, checked on every afora run and on a hand-rolled Hono + Zod baseline from the same brief. `scripts/build-with-agent.ts` and `scripts/build-baseline.ts` make N runs with the Claude API (`bun run eval:agent-built`, needs `ANTHROPIC_API_KEY`); the committed runs are one Claude Code session and its baseline, see `examples/agent-built/README.md`. Its tests run in CI (`bun run test:agent-built`).
- The README leads with the application as data and agent-written backends (#40): a 30-second path from an `afora.json` to a running API, and a "Why afora" section mapping the guarantees an agent-written backend usually breaks to the mechanism that keeps each one.
- The Strata Matéria brand (#46): README banners for the light and dark themes in `.github/assets/`, and the fluid, mono and app icon symbols in `.github/assets/brand/`.
- Schema evolution (#28), see `docs/schema-evolution.md`:
  - Property options `fill` (the value a stored row lacking the key gets, on read and in a backfill; unlike `default`, the demo value) and `renamedFrom` (the key that held the value before), in `.with()`; both kept in the lineage `describe()` gives.
  - Entity options `schemaVersion`, `upgrade: { [version]: (data) => data }` and `previousNames`. Every write of an entity with `schemaVersion` stores it in the row under `SCHEMA_VERSION_KEY` (`"$v"`), which such an entity cannot declare (`ReservedEntityKey`); a row without it is version 1. Invalid options throw the new `InvalidEntitySchemaVersion` (layer `entity`); a previous name equal to the record name of an entity without `name` (its class name) throws it when its repository is declared, and `app.migrate` skips a previous name equal to the entity's own, which a destructive run would otherwise empty. `describe().entities.<Name>` has `schemaVersion`, `upgrade` (the versions with a step) and `previousNames` when declared.
  - Upcast on read: for an entity declaring any of them, each row read (and each row of a related entity) runs its `upgrade` steps from the stored version, then the automatic steps of the current blueprint (renames, fills, keys no longer declared left out), at any depth, before it is parsed. Other entities are read as before. A stored version that is not a positive integer or is above `schemaVersion` throws `InvalidRepositoryData` caused by the new `InvalidStoredSchemaVersion` (layer `repository`). `increment` of a key with `renamedFrom` first writes the row brought up when it still holds the old key, so the delta adds to the stored value.
  - `app.migrate({ entities?, mode: "check" | "apply", destructive?, pageSize?, lock? })` walks each provider and gives, per entity, `{ scanned, upToDate, upgraded, removalPending, invalid, movedFromPreviousNames, removedKeys, deferred }`: in `apply` it calls `provider.migrate(context, plan)` (which gives `{ deferred: true }`, `ProviderMigrationResult`, when it only wrote the plan for later: the backfill of that entity is then skipped and reported `deferred`), rewrites the rows below the version or with a fill or rename pending, and moves the rows of previous names; keys and old rows are removed only with `destructive: true`. Idempotent and resumable. Invalid options throw the new `InvalidSchemaMigration` (layer `application`). New types `SchemaMigrationOptions`, `SchemaMigrationReport`, `EntityMigrationReport`, `SchemaMigrationInvalidRow`.
  - `schemaLockOf(app.describe())` (the normalized lock, `afora.lock.json`; `SchemaLockEntity.upgrade` lists the versions with a step), `diffSchemas(lock, current)` (each change classed `automatic`, `declared` or `check`, with `satisfied` and `destructive`) and `schemaLockProblemsOf(lock, current)`. `app.start({ lock })` throws the new `SchemaLockMismatch` (layer `application`) when an entity of the lock is gone without a `previousNames` naming it, or when a `schemaVersion` is lower than the lock's.
  - `providerContract` has schema evolution cases (`{ schemaEvolution }`, default `true`), and `{ schemaVersionKey }` (default `true`) for those storing `$v`. Providers made with `providersOf` and `providerFrom` forward `migrate`.
- `@afora/dynamodb`, a new package (#33): `dynamoDbProvider({ table, client })`, a repository provider on one DynamoDB table (`pk` / `sk`; entities at `E#<repository name>`, unique keys enforced by marker items written in the same transaction), with `keyset`, `versioning`, `atomic` and `expiry`, verified by `providerContract` on DynamoDB Local in CI. `migrate` is a no-op: the schema version key and any other key stay in the item data. See `packages/dynamodb/README.md`.
- `@afora/drizzle`: opt-in `migrations: "apply" | { file }` gives the provider a `migrate(context, plan)` that turns a `SchemaPlan` into DDL for SQLite and Postgres (added, renamed and, when destructive, removed columns, unique indexes, the schema version column), run on the database or written as a drizzle-kit compatible SQL file (then `migrate` returns `{ deferred: true }` and the backfill waits for the next `app.migrate`); `$v` maps to a `schema_version` column. See `packages/drizzle/README.md#schema-evolution`.
- `strictSteps: true` in `useCaseOf` checks the steps written inline at compile time (#43): every `$` reference must name a value in scope at any depth (the input, the context, an environment or the result of an earlier step, typed from what it calls or builds), the `args` of `find`, `invoke` and `run` must fit the parameters of the repository method, record method or function, the `values` of `build` the input of the record class (unknown and missing keys included), the `value` of `change` and of the repository writes and the `input` of `call` what they take, `invoke.method` a public method and `change.key` a change key of the record. A wrong reference is reported with the references that fit, which the editor completes inside a `"$"` string. Opt-in, as it costs about 17% more per edit on a five-step use case; no effect at run time. New types `CheckedSteps`, `StepReferenceType`, `StepReferencesOf`, `StepValueCheck`, `StepsInitialScope` and `UseCaseDeclaration`. See `docs/use-cases.md#strict-steps`.
- `@afora/codegen` generates steps use cases with `strictSteps: true`, so type-checking the generated code checks their steps.
- `bun run bench:guard` (and the `bench` job in CI) fails when `blueprint.safeParse` takes more than 1.15x the time of Zod 4 `safeParse` in any of the four cases.
- The benchmark (`bench/`) has seven scenarios instead of two (`flat`, `nested`, `api-payload`, `large-list`, `union`, `deep`, `no-transform`) and five more libraries (Ajv, Typia, Effect Schema, Yup and Joi, next to TypeBox, Zod 4, Valibot and ArkType). Every contender is checked before it is timed (it accepts the valid input, rejects the invalid one and rejects an undeclared key), each row is timed by a process of its own, after a warm-up and in three rounds taking turns with the others (in one process a row depended on the rows before it), the tables give p75, p99 and the margin of the mean, and rows whose intervals overlap are reported as tied. It also measures the bundle size and the cold start of each library. The report is `bench/results/latest.json` (with the version of every library), from which `bench/RESULTS.md` is generated; `bench/README.md` tells how it is measured and how to contest a row. `bun run bench -- --only <ids>` runs some scenarios, `--rounds <n>` sets the rounds and `--jobs <n>` runs rows side by side to iterate (its times are not published).
- The Performance section of the README has a table and a chart generated from `bench/results/latest.json` (`bun run bench -- --render`), and `bun run bench:check`, in CI, fails when they, `bench/RESULTS.md` or the chart were edited by hand.
- A pull request is timed against its base (`bun run bench -- --compare <checkout>`, the `Benchmark against the base` workflow): it fails when `blueprint.safeParse` takes more than 1.1x its base on a case, and the table is posted on the pull request. The same workflow runs the cases on CodSpeed once the repository variable `CODSPEED_ENABLED` is `true`.
- The cold start of `bench/` is timed by a file that imports the bundle, not by an inline script (`-e`), which Bun runs 1.5x to 4x slower: afora was reported at 62 ms on Bun where it takes 23 ms (Apple M2), and ArkType, Ajv and Joi were overstated the same way. The entry of afora is bundled with one copy of TypeBox instead of two. The numbers published so far for cold start on Bun are from before this (#86).
- `bench/RESULTS.md`, the table and the chart of the README are those of a GitHub runner (AMD EPYC, Linux, Bun 1.4.4 and Node 24), measured by the `Benchmark results` workflow instead of on a laptop, and kept as `bench/results/history/0.0.8.json`.
- The `Benchmark results` workflow, run by hand or after a release, measures everything on a GitHub runner and opens a pull request with the results, kept per version in `bench/results/history/`.
- `bun run bench:guard` covers the fourteen cases of the seven scenarios, each with its limit against Zod 4 in `bench/guard.limits.ts` (1.15x unless stated, with the reason).
- The benchmark runs on several versions of Node: `BENCH_NODE_BINS` lists the Node binaries (paths separated by `:`, or `;` on Windows), one run per binary, and the `Benchmark results` workflow measures Node 22 and Node 24. `bench/RESULTS.md` names each run by its version, the cold start has a column per version, and the block of the README leads with the newest Node. `bench/results/latest.json` is now `schema: 2` (a run per Node version; the cold start keyed by the version of the runtime instead of `bun` and `node`); `bench/render.ts` still reads schema 1.
- `bun run bench:guard` and `bun run bench -- --compare` warm each contender up for 400 ms before its first round, as a row of the benchmark is, so that no ratio is taken on code the engine has not optimized yet.

### Fixed

- The README's steps to generate and serve the quick start's `afora.json` passed `--stages @afora/hono`, which `afora-codegen` resolves as a path and fails on; they now use a `stages.ts` that re-exports `stages` from `@afora/hono`. The three files are `examples/interop/from-json`, generated and served by `bun run test:interop`.

### Migration

**Sinks and providers import their plumbing from `@afora/core/adapters`.** Before:

```ts
import {
	exceptionOf,
	type IRepositoryProvider,
	type OperationDescriptor,
	outputValueOf,
	problemOf,
	type RepositoryData,
	RepositoryUniqueViolation,
	sinkOf,
	statusOf,
} from "@afora/core";
```

After: the exceptions and the declaration API stay in `@afora/core`, the rest comes from the adapters entry. Both entries share one module state, so classes and symbols are the same objects.

```ts
import { exceptionOf, RepositoryUniqueViolation } from "@afora/core";
import {
	type IRepositoryProvider,
	type OperationDescriptor,
	outputValueOf,
	problemOf,
	type RepositoryData,
	sinkOf,
	statusOf,
} from "@afora/core/adapters";
```

**Description helpers come from `@afora/core/experimental`.** Before:

```ts
import {
	providerDescriptionOf,
	stageDescriptionOf,
	useCaseTargetOf,
} from "@afora/core";
```

After (or read the same data from `app.describe()`, typed `ApplicationDescription` from `@afora/core/adapters`):

```ts
import {
	providerDescriptionOf,
	stageDescriptionOf,
	useCaseTargetOf,
} from "@afora/core/experimental";
```

**Base classes and guards are gone.** Before:

```ts
import { AbstractEntity, isRepository } from "@afora/core";

if (value instanceof AbstractEntity) save(value);
if (isRepository(dependency)) register(dependency);
```

After: test against your own declarations, or the guards that stay (`isEntity`, `isEntityClass`, `isUseCase`, `isUseCaseClass`, `isCommand`, `isOutput`, `isUseCasePlugin`, `isUseCaseCatalog`, `isProviderFactory`):

```ts
import { isEntity } from "@afora/core";

if (isEntity(value)) save(value);
if (dependency === Posts) register(dependency);
```

**Password rules.** Before, `PASSWORD_MIN_LENGTH` and `passwordIssues(plain)` were exported. After, check a plain password with `PlainPassword`, which holds the same rules, or let `Password.hash` reject it:

```ts
import { InvalidPropertyValue, Password, PlainPassword } from "@afora/core";

const result = PlainPassword.safeParse(plain); // { success: false, issues } when a rule is broken
try {
	await Password.hash(plain);
} catch (error) {
	if (error instanceof InvalidPropertyValue) error.details; // { errors: [...] }, what passwordIssues gave
}
```

## 0.0.8 — 2026-11-10

### Changed

- Every `@afora` package (`codegen`, `mcp`, `hono`, `drizzle`, `ws`) requires `@afora/core` 0.0.8 or later: they import exports added in this release, and specs with indexes, records that expire, versioned entities or use case hooks generate code that uses them.
- `CommandEventInfo` has `publisher(name)`, and a handler policy that throws a `CommandEventFailed` itself has it passed up as it is instead of wrapped.
- An application with `publishers` rebinds its use cases and commands, as one with a `provider` or a `log` does, so `app.commands.X` is not the declared command.
- **Breaking.** A repository declared at module level throws the new `RepositoryUsedOutsideApplication` (layer `repository`) once an application with a provider binds it, instead of reading and writing its own store; the message points to `app.repositories.X`, `app.run` and `execute`. Repositories no application binds work as before. See Migration below and `docs/repositories.md`.
- **Breaking (types).** `findCursor` is left out of the repository type when the declared `provider` cannot read by cursor (the type of its `capabilities` has a `keyset` that cannot be `true`; a provider with no `capabilities` keeps it in the type and is rejected at declaration); `inMemoryProvider()` (now typed `InMemoryProvider`), `providerOf` and `drizzleProvider` (`DrizzleProvider`) keep literal capabilities. Declaring `findCursor` with such a provider throws `InvalidRepositoryDeclaration`, and `app.start()` throws `InvalidApplicationDeclaration` when the provider it makes lacks `keyset` and a repository declares `findCursor`. `RepositoryOf` (type) takes a fourth parameter, `Keyset`, and `RepositorySettings` a fourth, `Provider`.
- `app.describe().repositories.<Name>` has `indexes` and `scans`.
- The function of a `run` step gets `{ context, dependencies }` after its args: the dependencies as the call resolved them, overrides included (it got `{ context }`).
- `routeOptionsIssue` rejects a `route[id].path` with `:` or `*`, which used to pass and was ignored by the document; a parameter is written `{name}`.

### Added

- `stripUndeclared(shape, value)`: a copy of `value` with only the keys `shape` declares, at any depth (nested blueprints, list items, `optionalOf`, records and entities held as fields), for payloads that carry more than an operation reads, before parsing. It does not validate, never throws and does not change `value`. See `docs/standard-schema.md`.
- Event policies: `eventPolicyOf({ name, validate?, handle, publishers? })` makes a factory of `events` handlers with JSON options, which an application describes as `{ kind: "policy", name, options }` instead of `{ kind: "opaque" }`; `eventPolicyDescriptionOf`, `eventPolicyCatalogOf` and `StdEventPolicies` go with it. The built-in `publishEvents({ publisher, topic, events?, handle?, onPublishError? })` runs each event's handler, then publishes `{ name, command, operation, entity }` (the entity masked by `toJSON`) to a publisher of the application, with topic placeholders `{event}`, `{command}`, `{operation}` and `{id}`; a failed publish is logged (`event-publish-failed`) or thrown. `applicationOf({ publishers })` declares publishers by key (inherited, checked against the policies of its commands, `describe().publishers`), and `CommandEventInfo.publisher(name)` resolves one for a handler. New exceptions `InvalidEventPolicy` and `PublisherNotBound`; new types `IEventPublisher`, `PublishedEvent`, `PublishEventsOptions`, `EventPolicySettings`, `EventPolicyFactory`, `EventPolicyDescription`, `EventPolicyOptions`, `IEventPolicyCatalog`. `memoryPublisher()` in `@afora/core/testing`. See `docs/commands.md#event-policies`.
- `eventOf(name, Entity)` takes no handler: such an event only carries the entity, for a policy such as `publishEvents`. `describe()` gives the lifecycle events of an entity (`entities.<Name>.events`, by cycle, `{ name, handler }`).
- `afora.json`: an entity declares its lifecycle events, `"events": { "onCreate": "created", "onUpdate": [{ "name": "audited", "handler": { "import": ... } }] }`, generated as `<Name>Events` with `eventOf` and the entity's `onCreate`/`onUpdate`/`onDelete`, extracted back (`entities.<Name>.events.<event>` in `imports` for a handler); new issues `invalid_event` and `event_conflict`.
- `afora.json`: `"events": { "policy": "publishEvents", "options": {...} }` on a command and the top-level `"publishers": { key: { "import": ... } }`, validated (`unknown_event_policy`, `invalid_event_policy_options`, `unknown_publisher`, `invalid_publishers`), generated and extracted (`publishers.<key>` in `imports`); `--policies <module>` (codegen and `afora-mcp`) adds event policies of other catalogs.
- `@afora/ws`, a new package: the `websocket` sink serves the operations of an output over JSON messages (`{ id?, op, input? }`), on any runtime, with topic subscriptions (`{ subscribe }`) that `publishEvents` fills through `wsHub()`. See `packages/ws/README.md`.
- `coerceTextValues(blueprint, texts)`: text values as the scalar fields of a blueprint take them (numbers, booleans), for sinks that read text; `@afora/hono` and `@afora/mcp` now use it instead of their own copies.
- `@afora/hono`: the `webhooks` option verifies the signatures of incoming webhooks (Stripe, GitHub, Standard Webhooks, plain HMAC-SHA256) and can strip undeclared keys. See `packages/hono/README.md#webhooks`.
- Repositories declare indexes: `repositoryOf({ indexes: { byTypeStatus: { where: ["type", "status"], orderBy: "publishedAt" } } })`, typed by the entity keys and checked at declaration (unknown, sensitive or repeated keys, a non-scalar `orderBy`, duplicate indexes throw `InvalidRepositoryDeclaration`). The provider gets them as `context.indexes` and the one that serves a query as `ProviderQuery.index`; `ProviderCapabilities.indexes` says a provider serves them from storage. See `docs/repositories.md#indexes`.
- Query cost: each read is planned as `id`, `unique`, `index` or `scan`; the new `explain(query)` action gives the plan without reading, and `scans: "allow" | "warn" | "reject"` runs a scan, logs `repository-scan` and runs it, or throws `InvalidRepositoryQuery` (`details.scan: true`) before the provider is called. New types `RepositoryIndex`, `RepositoryPlan`, `RepositoryScans`, `RepositoryExplain`, `ProviderKeyset`, `InMemoryProvider`. See `docs/repositories.md#query-cost`.
- `providerContract` takes `{ indexes }` (default `capabilities.indexes`) and checks that a query given `index` answers as the scan does; `inMemoryProvider` and `@afora/drizzle` pass it.
- `afora.json`: repositories take `indexes` and `scans` and the action `explain`, validated (new issues `unknown_index_key` and `invalid_index`), generated, normalized and extracted. See `docs/afora-json.md#indexes-and-query-cost`.
- `@afora/drizzle`: accepts `ProviderQuery.index` with the same rows, and its README tells how to declare the matching SQL index.
- Standard use cases that write (`create`, `update`, `delete`, `restore`, `publish`, `unpublish`, `archive`, `unarchive`, `tag`, `untag`, `register`) take `before`, `after`, `dependencies` and `throws`: `before({ input, entity?, dependencies, context })` runs before the write and may give back the input to go on with; `after({ entity, input, dependencies, context })` runs after it, within the transaction of the command; `dependencies` (repositories, use cases, environments, `Logger`) join those the use case makes; `throws` adds exception classes to its `errors`, so `describe()` and the statuses of outputs know them. Typed from the repository and the options; `get`, `list` and `login` reject them (a type error, and `UseCaseUnavailable`). `describe()` names the dependencies among the options of a standard use case by their registered names. New types `StdHookArgs`, `StdHookOptions` and `StdNoHookOptions`. See `docs/std-use-cases.md#before-and-after`.
- JSON properties: `ctx.json` (`JsonProperty`) holds any JSON value (typed `JsonValue`), rejecting `undefined`, functions, `NaN`, class instances and cycles; `jsonOf({ schema })` (`ctx.jsonOf`) holds JSON checked by a JSON Schema known at declaration, typed by it; `checkJsonSchema(schema, value, { source })` checks data against a schema loaded at runtime with TypeBox `Value` (no compiling, so it runs on Workers) and throws the new `InvalidJsonData`, whose `details.issues` are afora issues (a 400), and `jsonSchemaIssues` gives those issues without throwing. A schema that is not a JSON Schema throws the new `InvalidJsonSchema`. Also exported: `JsonClass`. See `docs/properties.md#json`.
- `afora.json`: the standard use cases that write take `before` and `after` (`{ "import": ... }`), `dependencies` and `throws` in their `options`, validated, generated and extracted (`useCases.<Name>.before` and `.after` in `imports`); `"json"` is a field type.
- `openapi` sink and `RouteOptions`: path parameters (`route[id].path: "/entries/{slug}"`, each `{name}` a whole segment naming a scalar input key, documented as a required `in: path` parameter and left out of the body or query), `route[id].status` (`200 | 201 | 202 | 204`; `204` without content), `responses: { [operationId]: { headers } }` (static headers of successes), `requestId: true | "<header>"` (documented on every response) and `security: { schemes, operations?, default? }` (`components.securitySchemes`, the document `security` and each operation's; `false` marks an operation public). `OperationRoute` gains `parameters`, `status` and `headers`; new exports `ROUTE_OPTION_KEYS`, `requestIdHeaderOf` and the types `RouteStatus`, `OpenAPISecurityScheme`, `SecurityRequirement`. See `docs/outputs.md`.
- `@afora/hono`: serves the path parameters (the path wins over the body or query), the success `status` (`204` without a body), the `responses` headers and `requestId` (propagated or generated with `crypto.randomUUID`, on successes and problems), and takes context from middleware with `context.variables: { [contextKey]: variableName }` (`c.get`, not coerced). `security` reaches the document only. See `packages/hono/README.md`.

### Migration

**Module-level repositories after binding.** Before, the module-level repository silently read another store once an application bound it:

```ts
const app = applicationOf({ name: "blog", repositories: { Users }, provider });
await Users.findById(id); // read the in-memory store of the declaration, not `provider`
```

After, it throws `RepositoryUsedOutsideApplication`; go through the application:

```ts
await app.repositories.Users.findById(id);
await app.run(Register, input); // or new app.useCases.Register(input).execute()
await new Register(input).execute({ users: app.repositories.Users });
```

**`findCursor` and providers without keyset.** Before, the type offered `findCursor` on any provider, and the call threw at run time:

```ts
const Posts = repositoryOf({
	entity: Post,
	actions: ["findCursor"],
	provider: kv,
});
await Posts.findCursor(); // InvalidRepositoryQuery: the provider does not read by cursor
```

After, `repositoryOf` throws `InvalidRepositoryDeclaration` and the type has no `findCursor`. Page with `findPage`, or give the provider `capabilities: { keyset: true }` and honor `after` in its `findMany`. A provider typed as the wide `IRepositoryProvider` keeps `findCursor` in the type; `const kv = { ..., capabilities: { keyset: true } } as const` (or `providerOf`) keeps the literal.

### Page walker (#37)

- The repository action `forEachPage(query, fn, { until? })` walks the pages of a `findCursor` query and awaits `fn(items, { index, next })` on each, for bulk work (deleting entries, rewriting rows, migrations), and gives `{ done, next?, pages, items }`. `until`, a deadline (`Date` or epoch milliseconds) or a function, is checked before each page; when it stops the walk, `done` is `false` and `next` is the `after` to resume from (the `after` given when no page ran). Rows added or removed between pages or calls, by `fn` too, are neither repeated nor skipped. An error of `fn` rejects through the repository; it needs `findMany` and a provider with `capabilities.keyset`. In a use case, the repository `fn` calls has the overrides of `execute`. New types `RepositoryForEachPage`, `RepositoryWalkOptions`, `RepositoryWalkPage` and `RepositoryWalkResult`. See `docs/repositories.md`.
- `@afora/codegen` and `@afora/mcp` accept `forEachPage` in the `actions` of a repository; a `find` step that names it is rejected with a clear reason, in `afora.json` and in core steps, as it takes a function.

### Records that expire (#35)

- `entityOf(blueprint, { expires })`: `{ after: { days?, hours?, minutes?, seconds? } }` keeps `createdAt` plus the duration in a read-only `expiresAt` identity key (the new std property `ExpiresAt`), and `{ at: key }` expires on the date held by a key of the blueprint (typed as one of its keys); a record without a date never expires. An invalid option throws the new `InvalidEntityExpiry` when the entity is declared. `entityBuilderOf` takes an `expiresAt` field for it. New types `ExpiresAtField` and `ExpiringIdentity`; `EntityExpires`, `EntityStorageOptions` and `EntityOptions` take the key of `at` as a parameter. See `docs/entities.md#records-that-expire`.
- Repositories leave expired records out of every read (`findOne`, `findMany`, `count`, `exists`, `findPage`, `findCursor`, `findBy<Key>`, `findManyBy<Key>`) unless the query has `withExpired: true`, a new option of `RepositoryQuery` and `RepositoryCursorQuery`. Unique keys still count expired records, relations still load them (`loadByIds` reads with `withExpired: true`), and `update` / `delete` of an expired entity you hold are unchanged. See `docs/repositories.md#records-that-expire`.
- Providers: `RepositoryContext.expiry` (`{ key }`) for an entity that expires, `ProviderQuery.now` (ISO 8601, from the clock of the entity) and `withExpired`, given only for such an entity; `findOne` and `count` of `IRepositoryProvider` take a `ProviderQuery`. A provider leaves expired rows out when it sets `capabilities.expiry`, which an entity that expires needs (otherwise its reads throw `InvalidRepositoryQuery`). `inMemoryProvider()` and `@afora/drizzle` have it, and `providerContract` checks it in its `expiry` cases (the table needs an `expiresAt` column).
- `describe()` gives `entities.<Name>.expires` as declared (an `expiresAt` of `after` is left out of `fields`, as the identity is), and `afora.json` takes `"expires"` on an entity: validated (`invalid_expires`, `identity_key` for a field named `expiresAt` with `after`), generated as the option of `entityOf` and extracted back. `@afora/mcp` teaches it in its guide.

### Optimistic concurrency and atomic increment (#44, #34)

- Versioned entities: `entityOf(blueprint, { versioned: true })` adds a `version` identity key (`EntityVersion`, a positive integer, 1 when built), read-only and present on the instance type only for a versioned entity (`VersionedIdentity`, `IEntityVersion`). The repository's `update` writes only when the stored version is still the one the entity was read with, and bumps it (also the entity's); otherwise it throws the new `RepositoryConcurrencyConflict` (Repository layer, `details: { id, expected, actual? }`), which `statusOf` maps to 409. A soft `delete` and `restore` check and bump it too. A provider without `capabilities.versioning` makes the first write of a versioned entity throw `InvalidRepositoryDeclaration`. The standard use cases leave `version` out of their inputs, `app.describe()` marks the entity `versioned: true`, and OpenAPI schemas give `version` as read-only. See `docs/entities.md#versioned-entities` and `docs/repositories.md`.
- `IRepositoryProvider.update(context, data, options?: { expectedVersion? })` (`ProviderUpdateOptions`): with `expectedVersion`, a provider with `capabilities.versioning` compares the stored `version` in the same atomic step as the write. `inMemoryProvider()` advertises `versioning: true`.
- The `increment` repository action: `increment(idOrEntity, deltas, { create? })` adds numbers to keys of the entity in one atomic write and gives the entity as stored; only number keys of its `change` list, checked by type (`EntityIncrementKeyOf`, `RepositoryIncrementDeltas`) and at runtime (the new `InvalidRepositoryIncrement`, with issues, a 400). It stamps `updatedAt`, bumps the version of a versioned entity and queues `onUpdate`; without `create` a missing id throws `RepositoryEntityNotFound`, with it the entity is built from `create` and the id (deltas added, validated, `onCreate`) and inserted, and a concurrent create loses nothing. Also exported: `RepositoryIncrement`, `RepositoryIncrementOptions`.
- `IRepositoryProvider.increment?(context, id, deltas, { set?, create? })` (`ProviderIncrementOptions`), advertised with `capabilities.atomic`, and needed by the action. `inMemoryProvider()` implements it (`atomic: true`), as does a provider of `providersOf` or `providerFrom` that forwards to one.
- `providerContract` runs the cases of `versioning` (a stale version, two updates with the same one, no expected version) and `atomic` (concurrent increments, a missing id with and without `create`, concurrent creates, soft-deleted rows, an increment then a stale update), gated by the capabilities or the options of the same names. Their rows use the `version` and `visits` columns.
- Steps: a `find` step naming `increment` is `write_in_find`.
- `increment` with `create` on an entity that expires treats an expired record as absent: it replaces it with a fresh one (new `createdAt` and `expiresAt`, `version: 1`, the deltas applied), the window of a rate limiter; without `create` it is `RepositoryEntityNotFound`. The provider gets `now` in `ProviderIncrementOptions`.

## 0.0.7 — 2026-11-10

### Changed

- `@afora/codegen` requires `@afora/core` 0.0.7 or later: a spec with standard use cases generates code that uses `StdUseCases`.
- `commandOf` is now the standard one, `commandBuilderOf(StdUseCases)`: its declared type is `CommandBuilder<StdUseCaseContext>` and `useCases` also accepts a function of the standard use cases. Calls with an object are unchanged; `commandBuilderOf()` gives the one without them.
- `statusOf` gives 404 for `UseCaseEntityNotFound`, 409 for `UseCaseEntityConflict` and 401 for `UseCaseInvalidCredentials`.

### Added

- `afora.json` declares standard use cases, `{ "generic": "create", "repository": "Posts", "options": {...} }`, generated as `StdUseCases.context.create(Posts, {...})` and extracted back as written (`@afora/codegen`, see `docs/afora-json.md#standard-use-cases`); `examples/blog` now uses them for all its use cases, so its inputs take `id` and `password`, and its password hashing function is gone.

- Standard use cases: `commandOf({ useCases: (ctx) => ({ create: ctx.create(Posts), publish: ctx.publish(Posts) }) })` picks ready-made use cases, each made for a repository. `create`, `get`, `list`, `update`, `delete` and `restore` exist for the actions the repository declares; `publish`, `unpublish`, `archive`, `unarchive`, `tag` and `untag` for entities with those record plugins; `register` and `login` for authenticatable ones. Inputs follow the entity: no identity keys, an entity it holds by `<key>Id`, a plain password for a `Password` key (stored as its hash), only the change keys in `update`. Options: `name`, `as`, `errors`, `owner` (the caller owns the entity: filled on create, checked on the others, filtered in `list`), `omit`, `values`, `set`, `orderBy`. A use case the repository or the entity cannot support is a type error and throws `UseCaseUnavailable`. Exported: `StdUseCases`, `StdUseCaseContext`, `StdUseCasePlugins`, the option types `StdUseCaseOptions`, `StdEntityOptions`, `StdCreateOptions`, `StdLifecycleOptions`, `StdListOptions`, `StdOwnerOption`, `StdUseCaseErrors`, and the maker types (`CreateMaker`...). See `docs/std-use-cases.md`.
- Properties: a property class declares the input it accepts under the `PropertyInput` symbol (`{ accepts, convert }`), read by `propertyInputOf(field)`; `Password` accepts the new `PlainPassword` (the password rules as a property) and converts it to its hash. Also exported: `IPropertyInput`. The field plans of `useCaseTargetOf` carry it as `input` and `convert`.

- Use case plugins: `useCasePluginOf(name, { requires, compile })` declares a use case that is made for a repository, its blueprints, dependencies and steps following the entity, the actions and the record plugins; `plugin.make(repository, options)` gives the class (a steps use case), one per repository and options, and throws the new `UseCaseUnavailable` when the repository lacks an action or the entity a record plugin. `UseCaseTarget` states that precondition in the type of the repository argument, with errors that name what is missing (`MissingRepositoryAction`, `MissingRecordPlugin`). `useCaseTargetOf(repository)` is what `compile` reads (a plan of each key, relations), `useCaseOriginOf(UseCase)` says which plugin made a class, and `useCaseCatalogOf(...plugins)` groups plugins by name. Also exported: `isUseCasePlugin`, `isUseCaseCatalog`, `InvalidUseCasePlugin`, `UnknownUseCasePlugin`, `IncompatibleUseCasePlugin`, the default errors `UseCaseEntityNotFound`, `UseCaseEntityConflict` and `UseCaseInvalidCredentials`, and the types `IUseCasePlugin`, `IUseCaseCatalog`, `UseCasePluginSettings`, `UseCaseCompilation`, `UseCaseTargetInfo`, `UseCaseFieldPlan`, `UseCaseOriginInfo` and `EntityOfRepository`. See `docs/use-cases.md#plugins`.
- `commandBuilderOf(...catalogs)` gives a `commandOf` whose `useCases` may be a function of the use case plugins of the catalogs: `useCases: (ctx) => ({ create: ctx.create(Posts), custom: MyUseCase })`. Also exported: `CommandBuilder`, `CommandBuilderSettings` and `CommandUseCasesOption`.
- Applications register the use cases a plugin made by the commands that hold them, under their `useCaseName`, and `describe()` gives them `generic: { name, version, repository, options }`.
- Repositories: the `restore` action brings a soft-deleted entity back, by entity or id, clearing `deletedAt` and stamping `updatedAt`; it needs `deletion: "soft"` (`InvalidRepositoryDeclaration` otherwise) and a provider whose `update` clears a value that is left out, which `providerContract` now checks. Steps have `{ restore: "<repo>", value, as? }`, and `afora.json` takes the action (`restore_needs_soft` without soft deletion) and the step. Also exported: `RepositoryRestore`.
- Steps: a `change` step takes `ifPresent: true`, which skips it when its value resolves to `undefined` (a partial update), and the `args` of `find`, `invoke` and `run` may be one reference to a list, which is spread (`args: "$input.tags"`). Both are in `afora.json` too. Also exported: `StepArgs`.

## 0.0.6 — 2026-11-10

### Changed

- Breaking (types only): `toJSON()` of a record or entity returns the exact value, `RecordJson<Properties, Sensitive>`, instead of `Readonly<Partial<BlueprintData<Properties>>>`. No key is optional unless the blueprint makes it so, which removes the `string | undefined` typed clients saw on every key (issue #16), and a sensitive value is typed as it is returned, `Masked`: each leaf a `string`, lists and objects keeping their shape. What needs changing: code that read a sensitive non-string key of `toJSON()` as its original type (it was already the mask at runtime), and a subclass that overrides `toJSON` with another return type. To carry the keys, `recordOf` and `entityOf` capture `options.sensitive` as a literal, `propertyOf` captures `sensitive` (`SensitiveMark`, as `UniqueMark`), and `AbstractRecord`, `AbstractEntity`, `IRecord`, `RecordOptions`, `EntityOptions`, `RecordConstructor`, `EntityConstructor`, `DeclaredRecordInstance` and `DeclaredEntityInstance` take the sensitive keys as a last, defaulted type parameter. Runtime behavior is unchanged. Also exported: `RecordJson`, `Masked` and `SensitiveMark`.
- `@afora/codegen` generates each record and entity with its declared `name`, so `@afora/codegen` requires `@afora/core` 0.0.6 or later (generated `findCursor` actions need it too).
- `docs/applications.md` and `docs/use-cases.md` say how a use case runs through an application (`new app.useCases.Register(input).execute()`), and that use cases, commands and outputs are bound with a `provider`, `providers` or `log`, not only a `provider`.
- `inMemoryProvider()` is a plain object since 0.0.3 (it was frozen in 0.0.2, which made a `Proxy` over it throw); only its `capabilities` are frozen.

### Added

- Pagination by cursor: the repository action `findCursor({ where?, orderBy?, limit?, withDeleted?, after? })` gives `{ items, limit, next }`, and the `next` of a page is the `after` of the following one (`undefined` on the last). It reads each page with one provider call and no count, and rows added or removed between pages never repeat or skip another. The `id` is added as the last order to break ties; `offset` is rejected, `limit` is 20 by default and at least 1, and a sensitive key cannot order a cursor, since the cursor (opaque base64url, not encrypted or signed) carries the values of its order keys. An `after` that is not a cursor of `findCursor`, or one made for another `orderBy`, throws the new `InvalidRepositoryCursor` (a 400 in an output). Use case steps take it as a read action (`{ find: "users.findCursor" }`). See `docs/repositories.md`.
- Providers: `capabilities.keyset` says that `findMany` honors `after` (`ProviderQuery`, one value for each order, giving the rows strictly after that position). `inMemoryProvider` has it; a provider without it is unchanged and never given `after`, and `findCursor` over it throws `InvalidRepositoryQuery`. `providerContract` runs the keyset cases for a provider that sets the capability (`options.keyset` overrides it). Also exported: `RepositoryCursorQuery`, `RepositoryCursorPage`, `RepositoryFindCursor` and `ProviderQuery`.
- `@afora/drizzle` reads by cursor on SQLite and Postgres, and `@afora/codegen` and `@afora/mcp` accept `findCursor` in the `actions` of a repository and in `find` steps.
- A declared name for records and entities: `recordOf(blueprint, { name: "User" })` and `entityOf(blueprint, { name: "User" })`. Until now the name was the one of the class, which a bundler that minifies changes, so a provider keyed by `context.entity.name` or `context.name` lost its tables. The declared name is kept by the class and its subclasses, and `recordNameOf(Class)` (or the static `Class.recordName`) reads it, falling back to the name of the class; a subclass overrides it with `static override readonly recordName`. The library now uses it wherever it used the class name: the `source` of record and entity exceptions, `context.name` of a repository (`<name>Repository`), relation messages, and OpenAPI component names. A name that is not an identifier throws the new `InvalidRecordDeclaration`. `applicationOf` requires a record or entity that declares a name to be registered under it (`entities: { User }`), as use cases already are, and throws `InvalidApplicationDeclaration` for another key. Nothing changes for a record without the option, whose key stays free. See `docs/records.md`.
- `app.run(UseCase, input, options?)` runs a use case registered in the application over its bound repositories, in one call: it is `new (app.useCase(UseCase))(input, { context }).execute(dependencies)`, with `options.context` required when the use case declares a context and the input optional when none of its keys is required. It rejects (never throws) with `InvalidApplicationDeclaration` for a use case that is not registered. Also exported: `ApplicationRunArgs` and `ApplicationRunOptions`. See `docs/applications.md`.

### Fixed

- An exception of a class declared with `exceptionOf` stays an instance of that class when it crosses a layer: `error instanceof RepositoryUniqueViolation` is now true for what a repository, use case or command rejects with, as `error.is(RepositoryUniqueViolation)` already was, and the `details` are kept and typed. `propagate` (which `guard` calls) keeps the class and the `details` when it is given neither another `name` nor new `details`; with either, the result is a plain `Exception` as before (so an invalid record value, which carries the record's own `details`, is matched with `is(InvalidPropertyValue)`). Two things follow: `exception.find(Class)` gives the outermost exception of the class, in the layer it reached (`exception.origin` is still the first one raised), and each frame of `trace` repeats the `details`. A hand-written `class X extends Exception` is unchanged.

## 0.0.5 — 2026-11-10

### Changed

- Breaking: `ApplicationDescription.provider` and the `provider` of each repository description are `ProviderDescription | ProviderReference`; code that switches over `kind` needs the `"ref"` case.
- `@afora/codegen` requires `@afora/core` 0.0.5 or later, since a spec with `providers` generates code that uses `providersOf`.

### Added

- Named providers: `providersOf({ main, audit })` declares providers (objects or `providerFrom` factories) by key in a module of their own, and a repository names one before any application exists, `repositoryOf({ provider: Providers.audit })`, completed by the editor. `applicationOf({ providers: Providers, provider: Providers.main })` registers the storage: each application makes its own instance of each factory on `start()` and closes them on `stop()`, an application that extends it shares them, and `app.get(Providers.audit)` gives the instance. A provider of a storage that is not registered throws `UnregisteredApplicationReference`, one key from two storages `ApplicationConflict`, and a factory used outside an application the new `ProviderNotBound`. `describe().providers` gives each key, and a repository on one has `provider: { kind: "ref", key }` (`ProviderReference`). Also exported: `ProviderSlot`, `ProviderStorage`, `isProviderSlot` and `isProviderStorage`. See `docs/applications.md#named-providers`.
- `@afora/codegen`: the top-level `"providers": { "<key>": <provider> }` of an `afora.json`, generated as `providers.ts` (`Providers`), and `"provider": "<key>"` on a repository or at the top level, generated as `Providers.<key>`; keys of a spec extended directly can be named. New issues: `invalid_provider_key`, `provider_conflict`, and `unknown_provider` lists the keys. Extraction gives them back, with the import key `providers.<key>`. `Providers` is a reserved declaration name. The MCP server writes `providers` and `log` after `provider`.

## 0.0.4 — 2026-11-10

### Changed

- Breaking: `UseCaseDependency` and `UseCaseDependencyDescription.kind` gain the logger (`"logger"`, with `ref: "Logger"`); code that switches over every kind needs the new case.
- Breaking: `CommandEventInfo` gains `logger`, and `ProviderFactory` gains `withContext`; code that builds either by hand must give them.
- `eventOf` handlers get a second argument, `{ logger }`, and `EntityEvent.handle` takes an optional one; existing handlers and calls are unaffected.
- `@afora/codegen` requires `@afora/core` 0.0.4 or later, since a spec with `log` or `"Logger"` generates code that uses them.

### Added

- Logging, as data access is: `applicationOf({ log: { level?, providers } })` builds an `ILogger` (`debug`, `info`, `warn`, `error`, each `(event, fields?)`) from log providers (`ILogProvider`: `write(entry)`, optional `flush()`; `LogEntry` with `at`, `level`, `event`, `fields`, `application`). Built in: `jsonLogProvider()`, `consoleLogProvider()` and `memoryLogProvider()` (for tests); `logProviderOf({ name?, write, flush? })` checks your own (`InvalidLogDeclaration`). The application logs `use-case`, `repository` and `command` at `debug` with their time, and a failure once however many layers it crosses (`use-case-failed`, `command-failed`: `warn` for a declared exception, `error` for an unexpected one, with `exception.toJSON()`), never inputs, arguments or responses. `app.logger` writes your own lines; `stop()` flushes the providers; `extends` inherits the `log`; `describe().log` gives the level and the named providers. A provider that throws never breaks the call. A use case gets the logger by declaring `Logger` as a dependency (an `ILogger`, replaceable in `execute`; `UseCaseDependencyDescription.kind` gains `"logger"`); an `eventOf` handler gets `{ logger }` next to the entity (`EventHandlerContext`, and `event.handle({ logger })`), and `CommandEventInfo` gains `logger`. Outside a bound use case or command, the started application's logger is used. See `docs/logging.md`.
- The context of an application: `app.context` (`ApplicationContext`: `name`, `env(Environment)` with typed variables, `logger`), also through `useApplication().context`. `providerFrom((ctx) => provider)` makes the provider from it on start, and `logFrom((ctx) => log)` (with `isLogFactory` and `LogFactory`) the log, before the provider.
- `@afora/codegen`: `"log": { "level"?, "providers": ["json" | "console" | { "import" }] }` (or `{ "import" }` for a whole log) at the top of an `afora.json`, and `"Logger"` as a use case dependency, generated, validated and extracted (imports `log` and `log.providers.<index>`).

## 0.0.3 — 2026-11-09

### Changed

- Releases are automatic: merging a new version to `main` runs CI, publishes every `@afora/*` package to npm and creates the tag and the GitHub release (see `VERSIONING.md`). The packages now share one version.
- Docs: the README is now the entry point (intro, install, a quick start that runs the full flow from an entity to an HTTP API with `Bun.serve`, then the same app as an `afora.json` generated with `afora-codegen`), and the concept reference moved to `docs/`, one page per concept (`docs/README.md` is the index), plus `docs/afora-json.md`, a guide to generating, extracting and round-tripping a spec, with its catalogs and limitations. The quick start is tested by `bun run test:interop` (TypeScript and JSON), and `bun run docs:links` checks the relative links of the README, the docs and the package READMEs.
- `commandOf({ transaction: true })` checks at declaration only the providers the repositories declared; the rest are checked when an application binds the command (with its provider) or on the first call, so a transactional command over repositories that an application provider binds can be declared at module level.
- A relation to a soft-deleted entity loads it (deleted, read-only) instead of failing the read with `InvalidRepositoryData`: a reference is data, so an order keeps its deleted product.
- Breaking: TypeBox is now a required peer dependency (`typebox: ^1`) instead of a runtime dependency. Install it alongside `@afora/core`; companion packages and generated applications share the application's TypeBox installation.
- Breaking: record and entity instance metadata moved from `.blueprint` and `.options` to `[Meta].blueprint` and `[Meta].options`. Class statics keep their names. `blueprint` and `options` are now legal domain fields, including plugin fields, and metadata no longer appears in spread or `Object.keys`. Reserved record and entity names are covered by fixed contract tests.
- Breaking: `CallableProperties`, `StoredField`, `StoredFields`, `BlueprintPropertySchema`, `JoinedProperties`, `ListProperties`, `OptionalProperties`, `PluginMembers`, `WithPluginProperties`, `RecordPluginsByName`, `RecordPluginContext`, `BlueprintFactoryContext`, `MergedCollections`, `ApplicationCollectionKey`, `MergedEnvironment` and `RepositoryMethods` were removed from the exports (internal helpers, now marked `@internal`). They still appear inside the declarations of the exported types.
- Breaking: `sliceOf`, `sliceValue` and the `SliceMask`, `ValueMask`, `SlicedBlueprint` and `SlicedValue` types moved to the new subpath `@afora/core/experimental`, which is not covered by the compatibility policy.
- Releases now publish `@afora/codegen`, `@afora/mcp`, `@afora/hono` and `@afora/drizzle` after `@afora/core`, skipping versions already on npm. The package manifests point to `afora-framework/core`, which npm provenance requires. Dependabot ignores `monaco-editor`.
- Breaking: the `change<Key>` methods are now a `change` namespace, `user.change.name(value)` instead of `user.changeName(value)`, with the same validation, `updatedAt` and effects. `change.<key>` is bound to its record, so `const { change } = user` works, and it returns the record. `change` only exists when `options.change` (or a plugin) lists keys, and then a blueprint key named `change` throws `ReservedRecordKey` (a plugin member named `change` throws `RecordPluginConflict`). The standard `authenticatable` plugin now has `change.password(hash)`.
- `recordOf` is now the `std` one, `recordBuilderOf(StdRecordPlugins)`, so that `options.plugins` can pick standard plugins; its classes have a static `plugins`. `change` keys are resolved in the order of the blueprint, as `sensitive` and `unique` are.

- Editor and type-check performance: an edit in a file using afora costs about 30–55k type instantiations (~0.1 s) instead of ~1.33M (~1.2 s), in source and package mode. TypeScript no longer has to measure TypeBox's `Static` on a generic schema (about a second on every check): the property layer carries the value of its schema as a type parameter, computed where the schema is known, and blueprint values (`BlueprintValue`, `BlueprintInput`, `BlueprintData`, list values) are built from the values of their fields, with the same keys, modifiers and order as before. Value types and error messages are unchanged. `PropertyClass`, `IPropertyType`, `ISchema`, `ISchemaType`, `PropertyOptions`, `PropertyValue`, `AbstractProperty`, `DeclaredProperty`, `AbstractDefineProperty`, `IDefineProperty`, `IProperty` and `AbstractPropertyConstructor` gain a second type parameter, `Value`, defaulting to `Static<SchemaType>`, so existing spellings keep working; hovers now show it, e.g. `PropertyClass<TString, string>`. `propertyOf` infers the schema from `schema` alone (`default`, `preHandle` and `afterHandle` are `NoInfer`), as it effectively did.
- `repositoryOf`: `findManyBy<Key>` is only an action for keys that are not unique; a unique key (`id`, `options.unique`, a `unique` property) has `findBy<Key>` instead. `findManyBy<UniqueKey>` is rejected by type and throws `InvalidRepositoryDeclaration` at declaration, pointing to `findBy<Key>`.

- Breaking: provider v2. `IRepositoryProvider.findOne`, `findMany` and `count` take a `RepositoryQuery` (`where`, `orderBy`, `limit`, `offset`, `withDeleted`) instead of `(key, value)`; `findIn` was removed (relations call `findMany` with `where: { id: { in: ids } }`); a provider excludes `deletedAt` rows unless `withDeleted` is true, and soft `count` now calls the provider's `count`. `app.describe()` repositories no longer have the `provider: boolean` field: `provider` is a `ProviderDescription` present only for an explicit provider.

### Added

- One started application per process. `app.start()` registers the application (on `globalThis`, under `Symbol.for("afora.application")`, shared by copies of the package), `useApplication()` gives it from anywhere and throws `ApplicationNotStarted` when none is, typed by augmenting the new `Register` interface (`RegisteredApplication`). Starting another one throws the new `ApplicationAlreadyStarted`, unless `start({ replace: true })`, which stops it; `start({ register: false })` does not register, `stop()` unregisters and `resetApplication()` forgets it (`ApplicationStartOptions` type). `app.get(declaration)` gives the bound repository, use case, command or output, or the variables of a registered environment.
- `app.start()`, `app.stop()` and `app.started`. `start()` validates every environment of the application at once (the new `InvalidApplicationEnvironment`, `details.environments` by name), makes the provider of `providerFrom` and checks the transactions of the commands against it; it is idempotent and can be retried after a failure. `providerFrom(environmentDependencies, create)` (with `isProviderFactory` and the type `ProviderFactory`) is a `provider` for `applicationOf` made on start from the typed variables of registered environments; calls before that throw the new `ApplicationNotStarted`. `stop()` calls the new optional `IRepositoryProvider.close()` and, with `providerFrom`, forgets the provider until the next start.
- `commandOf({ environmentDependencies })`: one environment or a list, merged in order. `command.env` gives their variables (typed, read on first use) and `command.environments` the list; the event handler policy gets `env` in its info, and `onEventError` a third argument, `info`, with `command`, `operation`, `context` and `env`. `run` and `execute` take `env`, typed, some variables in place of the loaded ones for that call: the use cases (and their children) that declare the same environment get them, in `this.dependencies` and in `$env` steps. An invalid `env` throws the new `InvalidCommandEnvironment` (`Command` layer, `details: { keys, issues }`), a 500 for `statusOf`. In an application the environments of a command must be registered (`UnregisteredApplicationReference`), and `app.describe().commands` gives `environments` by name when there are any. `@afora/codegen`: `commands.<Name>.environments` in the `afora.json` (generated as `environmentDependencies`, extracted back). New types `CommandEnvOption`; `CommandOf`, `CommandSettings` and `CommandOptions` gain a third type parameter, `Environment`, defaulting to `undefined`.
- `examples/blog`: a blog generated entirely from an `afora.json` (steps use cases, commands with transactions, a Hono API with OpenAPI on Drizzle and SQLite), tested for drift, end to end and by extracting the spec back; `bun run test:blog`, also run by CI.
- `operationRoutes(operations, { basePath?, route? })`, `routeOptionsIssue` and the types `OperationRoute` and `RouteOptions`: the routing of the `openapi` sink (`POST {basePath}/{command}/{operation}`, `route` overrides), shared with the sinks that serve HTTP such as `@afora/hono`. The `openapi` sink behaves as before.
- `app.describe()` use cases gain `refs?: { input?, response?, context? }` and commands `refs?: { context? }`: the names of the registered blueprints that are the `input`, `response` or `context` (the fields stay described), so codegen can extract `"input": "RegisterInput"` instead of inline fields. They are absent for blueprints that are not registered.
- `stageKindOf(factory)`: whether a factory made by `transformOf` or `sinkOf` builds a transform or a sink, without calling it.
- `@afora/drizzle` (`packages/drizzle`, 0.0.1): a repository provider v2 on Drizzle ORM for SQLite and Postgres, `drizzleProvider({ db, tables })`, that passes `providerContract` on `bun:sqlite` and PGlite. Core is unchanged.
- `openapi`, a sink for `outputOf` (in `StdStages`) that builds an OpenAPI 3.1 document from the operations: `openapi({ info, servers?, basePath?, route? })` with `OpenAPISinkOptions` and `OpenAPIDocument`. Routes are `POST {basePath}/{command}/{operation}` in kebab case, `operationId` is the id with `_` for the dot, responses are `200`, `400`, `500` and the status of each declared error, problems are `application/problem+json` and records and entities become `components.schemas`.
- `applicationOf({ outputs })`: outputs are registered by `outputName` (`InvalidApplicationDeclaration` otherwise, unnamed outputs from `.pipe` included), every command of each must be in `commands` (`UnregisteredApplicationReference`, `details: { output, command }`), and `extends` merges and conflicts them like other collections. With a provider, `app.outputs.Api` and `app.output(Api)` give the output rebuilt over the app-bound commands (same name, statuses and stages, memoized). `app.describe().outputs` lists `commands`, `statuses` and `pipe` (`{ kind: "opaque" }` for hand-written stages). `outputOf({ commands })` also takes an application (all its commands) or a mixed list; the same command twice counts once. New types `OutputDescription`, `OutputApplication` and `OutputSource`.
- `outputOf({ name, commands, statuses?, pipe? })`, `isOutput`, `operationOf` and the `OperationDescriptor` v1: an output turns commands into frozen operation descriptors (`id`, `input`, `response`, `context`, `errors`, `tags`, `meta`, `invoke`) and runs them through a pipe of stages, transforms first and a sink last; `build()` runs the sink lazily (memoized) and `pipe(...)` adds stages ad hoc. Stages are made by `transformOf` and `sinkOf` factories from JSON options, described by `stageDescriptionOf` and resolved by `stageCatalogOf`; `select` (`tags`, `operations`, `exclude`) is built in, in `StdStages`. `statusOf(error, operation?, statuses?)` maps errors to HTTP-style statuses, `problemOf(error, { status, debug? })` builds RFC 9457 problems (`PROBLEM_MEDIA_TYPE`), and `outputValueOf` gives the masked JSON a sink sends. New exceptions in the `Output` layer: `InvalidOutputStage` and `DuplicateOperation`. Outputs from an application come with `applicationOf` support.
- `applicationOf({ commands })`: commands are registered by `commandName` (`InvalidApplicationDeclaration` otherwise), every use case of every command must be in `useCases` (`UnregisteredApplicationReference`, `details: { command, useCase }`), and `extends` merges and conflicts them like other collections. With a provider, `app.commands.X` and `app.command(X)` give the command rebuilt over the app-bound use cases (memoized, same settings; the transaction check re-runs and throws `InvalidCommandDeclaration`). `app.describe().commands` lists operations, `transaction`, `events` and `onEventError`. New type `CommandDescription`.
- `commandOf({ name, context?, useCases, transaction?, events?, onEventError? })`, `isCommand` and the types `CommandOf`, `CommandSettings`, `CommandOperation`, `CommandInput`, `CommandResponse`, `CommandOptions`, `CommandEvents` and `AnyCommand`: a command groups use cases under operation names and is the execution boundary of a call. `run(op, input, { context })` validates the context once (narrowed per use case), runs the use case inside a transaction of the repositories' provider when `transaction: true` (checked at declaration), then applies the event policy after the commit (`"after-commit"`, `"manual"` or a handler, with `onEventError`); `execute` returns `{ value, events }` without the policy. New exceptions in the `Command` layer: `InvalidCommandDeclaration`, `UnknownCommandOperation`, `InvalidCommandContext` and `CommandEventFailed`.
- `useCaseOf({ steps })`: a use case declared as data instead of a hand-written `execute`. The returned class is concrete and its `execute` interprets the steps (`find`, `ensure`, `build`, `change`, `invoke`, `create`/`update`/`delete`, `call`, `run`, `return`) over values that are references (`$input.email`, `$context.userId`, `$env.mail.FROM`, `$saved.tags.0`), literals (`{ literal: "$5" }`) or mappings, through the same wrapper and dependency functions as a hand-written `execute` (validation, events, execution scope, guard frames, `UseCaseAlreadyExecuted`). Steps are validated at declaration (`InvalidUseCaseStep`, `UseCase` layer, `details: { index, reason, code }`), and TypeScript checks dependency and action names. New exports: `InvalidUseCaseStep`, `UseCaseStep`, `UseCaseStepDescription`, `StepValue`, `StepReference`, `StepEnsureKind`, `StepErrorDescription`, `StepFindTarget`, `StepReadAction`, `StepRepositoryWith`, `StepsUseCaseConstructor`, `UseCaseStepsSettings`. `app.describe()` use cases report `implementation: { kind: "steps", steps }` (classes by registered name, core exceptions as `{ core }`, `run.fn` as `{ kind: "opaque" }`) when `execute` is the interpreter, and `{ kind: "opaque" }` otherwise; `build` classes and `ensure.error` of steps must be registered in the application (`UnregisteredApplicationReference`).
- `useCaseOf` takes `context` (a blueprint), `description`, `tags`, `deprecated` and `errors` (classes made by `exceptionOf`), exposed as frozen statics and validated (`InvalidUseCaseDeclaration`). With a context, `new UseCase(input, { context })` requires and validates it (`InvalidUseCaseContext`) and `this.context` is parsed and frozen; children called through dependencies inherit it narrowed to their own context keys. New types `UseCaseContext` and `UseCaseOptions`; `UseCaseConstructor` and `AbstractUseCase` gain a `Context` parameter that defaults to no context, and `AnyExceptionClass` is exported.
- `applicationOf({ useCases, exceptions })`, keyed by `useCaseName` and exception `name`, with `UnregisteredUseCaseDependency` (Application layer) and checks for the records held by use cases and for `errors`; with a `provider`, `app.useCases` are subclasses bound to it (recursive, memoized) and `app.useCase(UseCase)` returns them. `app.describe()` gains `useCases` and `exceptions` (`UseCaseDescription`, `ExceptionDescription`).
- Internally, use cases carry an execution scope that swaps repository providers for a call (repository methods, `RepositoryOf` subclass methods, relation loading and child use cases), the base for transactions in commands. It is not exported.
- `@afora/core/testing`: `providerContract({ describe, it, expect }, makeProvider, { transactions? })`, a runner-agnostic contract test kit any provider v2 implementation must pass (reads, writes, unique violations, `where`/`in`, `orderBy`, `limit`/`offset`, `withDeleted`, copies and transactions). Works with `bun:test`, vitest and jest. Part of the contract, unlike `experimental`.
- `findMany(query)`, `exists(query)` and `findPage(query)` repository actions (`findPage` gives `{ items, total, limit, offset }`, defaults 20 and 0), typed queries on `count`, `findBy<Key>` and `findManyBy<Key>`, validated before the provider is called: `InvalidRepositoryQuery` (Repository layer). Records become plain data and entities ids in query values, also inside `in`.
- `providerOf` and `providerDescriptionOf`; `app.describe().provider`; optional `transaction(run)` and `capabilities` on providers. `inMemoryProvider()` supports where, `in`, `orderBy`, `limit`/`offset`, `withDeleted` and transactions (isolated snapshots, serialized, savepoints) and clones data on write and read.
- Provider v2 design types: `RepositoryQuery`, `RepositoryWhere`, `RepositoryOrder`, `RepositoryPage`, `RepositoryFindMany`, `RepositoryExists`, `RepositoryFindPage`, and JSON provider descriptor/settings types. Runtime integration and JSON codegen follow in T10–T12; the design and typed sandbox are checked in.
- `afora.json` accepts `exceptions` and `useCases` (metadata, context, dependencies, errors, steps DSL or a hand-written class extending a generated `<Name>Base`); generated, extracted and validated by `@afora/codegen`, authored through `@afora/mcp`.
- `afora.json` repositories support `deletion: "hard" | "soft"`, including generation and extraction; explicit hard deletion normalizes to the default. MCP authoring tools accept and validate the setting.
- `repositoryOf({ deletion: "hard" | "soft" })`, defaulting to hard deletion. Soft deletion persists `deletedAt`, hides deleted rows from finds, counts and relations, and appears in `app.describe()`. Unique values of retained rows remain occupied.
- `VERSIONING.md`: the semver policy, what is and is not the contract, what counts as additive or breaking, the deprecation process, supported ranges and how they are enforced.
- `bun run test:api` (`tests/api-surface`): a snapshot of every export of the built package with its declaration, and of `packages/codegen/afora.schema.json`, so a change to the public surface (or to the `afora.json` spec) is a reviewed, intended one (`-u`). Run in CI.
- `applicationOf({ name, extends, properties, blueprints, records, entities, environments, repositories, provider })`: a named, immutable manifest of an app's declarations, with the names typed (`app.repositories.Users`). It validates the set as a whole at declaration (`DuplicateApplicationDeclaration`, `UnregisteredApplicationReference`, `UnregisteredRepositoryDependency`, `InvalidApplicationDeclaration`, in the new `Application` exception layer). `extends` and `app.extend(...others)` compose applications (same object and name deduplicated, `ApplicationConflict` otherwise, extended ones untouched). `app.describe()` gives a JSON-serializable graph of every declaration with its origin (`from`). With a `provider`, `app.repositories` are bound to it (the originals are not mutated; a repository with its own provider keeps it), so two applications do not share data. `isApplication` and the `IApplication`, `ApplicationDescription` and related types.
- `propertyLineageOf(Property)`: how a property was made, `{ kind: "refined", base, options }` for `Property.with`, `{ kind: "optional", base }` for `optionalOf` and `{ kind: "factory", factory: "enumOf", args }` for `enumOf`; `undefined` for a property declared with `propertyOf`. `PropertyLineage` type.
- `sliceOf(blueprint, selector)`: a new blueprint with only the fields the selector names, recursively into nested blueprints, records and lists (optionality kept). The selector is a key mask (`{ name: true, address: { city: true } }`) or a blueprint or record class; keys the blueprint lacks are a type error and throw `UndeclaredBlueprintProperty`. A nested record named whole keeps its class; one sliced to some keys becomes a plain record that keeps its `sensitive`, `unique` and `change` keys among them (identity keys of an entity only if named) and accepts instances of the original. `sliceValue(value, selector)` strips an object, record instance (by `toJSON`, sensitive stays masked) or list to the same keys without validating; on records, the keys the blueprint requires stay required. `SliceMask`, `ValueMask`, `SlicedBlueprint` and `SlicedValue` types. Experimental: exported from `@afora/core/experimental`.
- Record plugins. `recordPluginOf(name, RecordClass, { version, description })` turns a record class into a plugin: its keys, its `sensitive`/`unique`/`change` keys, its methods and getters, and its `onSet`/`onSetAll` effects. Records and entities take plugins in `options.plugins`, a list or `(ctx) => [...]`, with types for the added keys and methods and for the unique keys a repository's `findBy<Key>` accepts. A plugin's own plugins are applied with it (`requires`). `hasPlugin`, `plugin.is` and `pluginsOf` track them. `RecordPluginConflict` is thrown for clashing keys or members, and `InvalidRecordPlugin` for classes that cannot be plugins (entities included).
- `recordPluginCatalogOf(...plugins)`: plugins by name, as the `ctx` of `options.plugins` (`recordBuilderOf(...catalogs)`, `entityBuilderOf({ plugins })`), resolving descriptors (`plugin.toJSON()`, `JSON.stringify(Post.plugins)`), names and `name@version` back to plugins. `UnknownRecordPlugin` and `IncompatibleRecordPlugin` exceptions.
- Standard plugins in `StdRecordPlugins`: `Publishable`, `Archivable`, `Taggable`, `Ownable` and `Authenticatable`.

- `toOpenAPI(field)`: the OpenAPI 3.1 schema (JSON Schema) of a property, blueprint, list, record or entity, keeping the metadata and constraints of `Property.with`; sensitive keys are `writeOnly`, an entity's identity `readOnly`, optional keys out of `required`, objects closed with `additionalProperties: false`. `toOpenAPI({ User, Post }, { refPrefix })` gives `components.schemas`, a record named among the models being a `$ref` where another holds it. `InvalidOpenAPIModel` exception, in the `Output` layer; `OpenAPISchema`, `OpenAPIComponents` and `OpenAPIOptions` types.
- `Property.with(options)`: a subclass of any property narrowed and documented by `options`, e.g. `Integer.with({ min: 1, description: "Age in years" })`. `title`, `description`, `examples`, `deprecated`, `readOnly` and `writeOnly` go to its JSON Schema (for OpenAPI); `default` (or the first of `examples`) is its demo value. Strings take `min`, `max` and `pattern`; numbers and integers `min`, `max`, `exclusiveMin`, `exclusiveMax` and `multipleOf`. Constraints only narrow the property (a looser bound is ignored, a second pattern goes under `allOf`), and its handlers, flags and statics are kept. `PropertyOptions`, `PropertyMetadata`, `StringConstraints` and `NumberConstraints` types.
- The properties of a blueprint context, `ctx.optional.*` included, can be called with those options, as `ctx.number({ min: 1 })` or `ctx.optional.string({ max: 20 })`; used as they are, they are the property classes. A blueprint, `listOf` and `optionalOf` store the class itself. `CallableProperty` type.

- `EntityNonUniqueKeyOf` type: the keys of an entity that are not unique.

## 0.0.2 — 2026-10-28

### Changed

- Released from CI through npm trusted publishing, with provenance, instead of by hand.

## 0.0.1 — 2026-10-28

The first release, published as `@afora/core`.

### Added

- `entityOf(blueprint, options)`: a record with identity. It gets `id` (a UUID v7, generated when missing, always in `options.unique`), `createdAt` (now, when missing), `updatedAt` (set by each change) and `deletedAt` (set by `destroy()`, after which the entity no longer changes). An entity is a field of records and of other entities, with `optionalOf` and `listOf`; a plain object given for one becomes an entity with its own id.
- `AbstractEntity` with `destroy`, `isDeleted`, `equals` and the `onDestroy` hook; `entityBuilderOf` for your own identity and clock; `isEntityClass` and `isEntity`.
- `DeletedEntity`, `ImmutableEntityKey` and `ReservedEntityKey` exceptions, in the `Entity` layer.
- `EntityConstructor`, `EntityInput`, `EntityOptions`, `EntityProperties`, `DeclaredEntityInstance`, `EntityBuilder`, `EntityBuilderSettings`, `EntityIdentityKey` and `IEntityIdentity` types.
- `enumOf(values, { name, default, optional })` in `std`: a property holding one of the listed strings or numbers, e.g. `enumOf(["draft", "published"])`, and `ctx.enumOf` in blueprints. It goes in `listOf` and `optionalOf` as any property.
- Plugin factories: `blueprintPluginOf(name, properties, factories)` puts functions that make fields in the blueprint context, as `ctx.enumOf`; a factory replaces a field with the same name and cannot take a reserved key. `BlueprintFactory` and `IBlueprintFactories` types.
- `ctx.listOf`, `ctx.optionalOf` and `ctx.propertyOf` in every blueprint context, e.g. `ctx.listOf(ctx.enumOf(["news", "tech"]))`; `BlueprintHelpers` type.
- `repositoryOf({ entity, actions, provider, environmentDependencies })`: a repository of an entity with the chosen async methods, `findBy<Key>` (unique keys only, checked by type and at declaration), `findManyBy<Key>`, `create`, `update`, `delete` and `count`. `inMemoryProvider()` is the default provider and enforces every unique key; `IRepositoryProvider` is the contract of your own.
- `relations` in `repositoryOf`: the repositories that load the entities an entity holds, which are stored by their ids and read back current, in batches (`findIn`, optional in `IRepositoryProvider` and implemented by `inMemoryProvider`). `findBy<Key>` and `findManyBy<Key>` take the entity or its id (`QueryValueOf` type). A missing, extra or duplicated relation throws `InvalidRepositoryDeclaration`; an id with no entity throws `InvalidRepositoryData`.
- `RepositoryOf(repository)`: the class of a repository, to extend with methods and overrides; `RepositoryOf<Entity, Actions>` is the type of a repository. `AbstractRepository` and `isRepository`.
- `InvalidRepositoryDeclaration`, `InvalidRepositoryEntity`, `InvalidRepositoryData`, `RepositoryUniqueViolation` and `RepositoryEntityNotFound` exceptions, in the `Repository` layer.
- `environmentOf(blueprint, { source })`: the variables of the environment, converted to a number or a boolean when their property takes one, and validated on first `load()`; `InvalidEnvironment` and the `Environment` layer.
- Use cases take repositories and environments as dependencies; `execute` replaces some methods of a repository, or the variables of an environment. The methods of a class extending a repository call each other through the use case, so their events go up to it and the replaced methods apply inside them; only the events of entities of the repository's own class go up. `DependencyOf`, `DependencyOverrides` and `UseCaseDependency` types.
- `EntityUniqueKeys` on every entity class, and the unique keys at type level: `entityOf` keeps the literal `options.unique`, and `propertyOf({ unique: true })` marks its keys (`EntityUniqueKey`, `MarkedUniqueKey`, `UniqueMark`).
- **Standard Schema V1** on every field: property classes (the handled value), blueprints (the handled object), lists, and record classes (an instance of the class). Works with Hono, tRPC, TanStack Form and any other Standard Schema consumer; see `examples/interop`.
- `safeParse` on property classes, blueprints and record classes: never throws for an invalid value and returns `{ value }` or `{ issues }`, with every issue collected, each with `code`, `path` and `source`.
- Records and optional records as blueprint fields; a plain object given for a record field becomes an instance of that record.
- `BlueprintInput`, `Issue`, `IssueCode`, `ParseResult`, `DeclaredRecordInstance` and `StandardSchemaV1` types.
- `configure({ hasher, idGenerator })` and `resetRuntime()`, with the `PasswordHasher` and `IdGenerator` interfaces.
- `PasswordHasherRequired`, `SyncVerifyUnsupported` and `UnsupportedPasswordHash` exceptions.
- `bun run bench`, `bun run test:types`, `bun run test:interop` and `bun run smoke`.

### Changed

- The protected `hydrate(data)` of a repository is async, and `hydrateMany(list)` loads a list in one batch.
- The input of a record field (`BlueprintInput`) is what the record's constructor takes, so that a nested entity can come without its identity.
- `listOf`, `optionalOf` and `propertyOf` are reserved context keys: a plugin declaring one of them, as a property or a factory, throws `ReservedBlueprintKey`.
- Runs on Node >= 22 as well as Bun. Password hashing uses `Bun.password` on Bun, native argon2 from `node:crypto` where the runtime has it, and otherwise throws `PasswordHasherRequired` until a hasher is configured. `node:crypto` is loaded on first use, not at import.
- `Id.generate()` uses a portable, monotonic UUID v7.
- The `typescript` peer dependency is now `>=5.5` and optional; declarations work with `bundler` and `nodenext` resolution.
- Exceptions raised by a record carry every issue in `details.issues` (not enumerable).
- `safeParse` on a record class goes through its constructor, so subclass constructors are honored and their errors become issues.
- Parsing invalid input is 2x to 5x faster: no exceptions as control flow, TypeBox errors computed once per failing value, and the `cause` of an issue is built when it is read (a non-enumerable getter). An issue's `cause` has the same content as before.
- README rewritten around the domain layer, Standard Schema, performance and a comparison with other libraries.

### Known limitations

- `StandardSchemaV1.InferOutput` of a record subclass is the instance type of the base record; at runtime it is the subclass.
- Invalid input is still slower to validate than with Zod or Valibot (about 2x to 5x, on Bun and Node), mostly because TypeBox collects the errors of each failing property; see `bench/RESULTS.md`.
