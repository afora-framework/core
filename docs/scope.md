# Scope

What afora holds, what it leaves out, and what decides. Read it before proposing something new, or to know what afora will still be later.

## What afora is

afora is a TypeScript library for domain-first backends. You declare what your values, records and entities are and what can be done with them, in code or in `afora.json`, and the runtime keeps what you declared, however the application is served. What depends on where rows are stored is [stated by provider](guarantees.md).

## The test for an addition

An addition to the core or to `afora.json` answers these five questions:

1. **Does it state a guarantee the runtime can keep?** Not a convention that holds only while whoever writes the code remembers it.
2. **Can it be declared as data in `afora.json`?** A function it needs is named by `import`, and the declaration stays data.
3. **Does it compose with access, tenants and sensitive keys with no special case?**
4. **Can it be tested with no outside service or account?** A fake or a local container is enough.
5. **Is it common to many applications, and not to one?**

A package at [the edge](#at-the-edge) answers 1, 3 and 4: it may be specific to one database, service or domain, and need not be declarable. A tool that reads the spec answers 3 and 4. A page, an example or a measurement adds no guarantee, and is judged on its use.

A proposal that fails a question is not closed by rule. The maintainer answers in the issue and names the question. What is already published and would not pass today stays, and is removed only as [VERSIONING.md](../VERSIONING.md#deprecation) allows.

## Inside

- **The concepts of the core:** properties, blueprints, records, entities, repositories, use cases, commands, outputs, environments, applications, and the exceptions that cross them.
- **The contracts of services:** what a repository provider, a sink, a mailer, a storage, a cache or a queue must do, with a kit that checks it.
- **Formulas** (experimental): declarations that give an entity its keys, use cases, routes, events and jobs.
- **The tools that read the spec:** check, generation, extraction, migration and the MCP server.

## Outside, on purpose

Not in this library or its packages:

- **A query language of its own.** A second language would have its own rules for access and sensitive keys. Instead: `where`, `orderBy` and [`aggregate`](repositories.md#aggregate) on a repository, and your database's own SQL in code of yours when they are not enough, knowing that such SQL goes around the owner, the tenant and the masking that the repository applies.
- **A programming language inside the spec.** A spec that is data can be checked, described and generated back; a program cannot. [Steps](use-cases.md#what-steps-have-and-when-to-write-code) stop at a sequence with conditions, a list of steps per item, what follows an error, and computed values with no arithmetic (most of these forms are experimental). There is no `while`. Instead: a `run` step with an imported function, or the whole use case in code.
- **Hosting.** Where an application runs is a choice the guarantees do not depend on. Instead: your own host, container or function platform, with an output that serves it.
- **A database of its own.** Storing and querying at scale is the work of a database. Instead: a repository provider over yours, or the in-memory one in tests.
- **An interface library in the core.** An interface changes with its platform and its design, and the server does not need one. Instead: the library you prefer, with [`@afora/core/client`](client-validators.md) for the same validation and the OpenAPI document for the contract. For screens over use cases, [`@afora/mvc`](views.md) holds the state of each call, typed from its contract, and names no view library.
- **Anything that needs a service of afora to run.** The library has to work on its own. Instead: services you choose, each behind a contract.
- **Charts, forecasts and the training of models.** They are judged by what the numbers mean to one business, not by a guarantee the runtime can keep. Instead: [`aggregate`](repositories.md#aggregate) for the numbers, and the tools made for the rest.
- **Other protocols, such as GraphQL or gRPC.** Each would be another surface where every guarantee has to be kept and tested. Instead: the routes, the OpenAPI document, the WebSocket and the MCP tools, or a sink [package](writing-a-package.md) of your own.

## At the edge

Allowed as a package, not inside the core:

- **Adapters** to a database, a transport, a runtime or a service.
- **Formulas of one domain**, such as a store.
- **Anything else built on a contract of the core**, such as an extension.

A package depends on the core, never the other way, and passes the kit of its contract where there is one. Anyone can publish one: see [Writing a package](writing-a-package.md).

Another implementation of `afora.json`, in another language, is not turned away. This repository is TypeScript. A tool or implementation of your own can read `afora.json` and check itself against the [conformance suite](conformance.md). Reading a spec without TypeScript ([#298](https://github.com/afora-framework/core/issues/298)) and a second implementation that passes the suite ([#375](https://github.com/afora-framework/core/issues/375)) are open issues. To use an application from another language today, call it over HTTP with a client generated from its OpenAPI document.

## How it changes

This page is part of the contract of the project. Changing it is a decision of the project, not a side effect of a feature: it is proposed in an issue of its own, with the reason.
