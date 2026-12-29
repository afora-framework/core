# Changelog

## Unreleased

- `workerOf` makes a Cloudflare module worker from any fetch-style app, and starts the application before the first request (#337). Experimental.
- A failed start is a 500 problem that names, at most, the variables that are missing or rejected, and the next request tries again; a request waits at most `startTimeoutMs` (#337).
- `workerBindingsOf` gives a service the `{ request, env, ctx }` of its request, from `scope.native` (#337).
- A recipe, [Running on Cloudflare Workers](../../docs/recipes/cloudflare-workers.md); it has no password hasher yet (#337).
