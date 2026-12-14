# Changelog

## Unreleased

### Added

- First release (#332), experimental: `lambdaHandler(app, { start?, requestId?, maxBodyBytes? })` runs any `fetch`-style app (the Hono app an `@afora/hono` output builds) on AWS Lambda behind API Gateway REST (payload 1.0), an HTTP API (payload 2.0), a function URL or an Application Load Balancer, detected from the event. `lambdaOf(scope.native)` gives a factory of services the event and the context of the invocation. See [Running on AWS Lambda](../../docs/recipes/lambda.md) and the [root CHANGELOG](../../CHANGELOG.md).
