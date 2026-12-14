# afora on Lambda: a deploy for four sources

A minimal [SAM](https://docs.aws.amazon.com/serverless-application-model/) template that puts one afora function behind the four sources `@afora/lambda` serves: an API Gateway REST API (payload 1.0), an HTTP API (payload 2.0), a function URL and an Application Load Balancer. It is here to check the handler against real traffic and to record real events: the ones recorded from it on the four sources are in `packages/lambda/tests/fixtures/real`, beside the synthetic fixtures. The recipe that explains the pieces is [docs/recipes/lambda.md](../../docs/recipes/lambda.md).

The function is `src/handler.ts` over the small application of `src/app.ts` (a JSON route, two cookies, an upload, and a route that reads the invocation through a service). It is bundled from the sources of this repository (the paths of `tsconfig.json`), so it runs the code of the branch. In a project of your own, install `@afora/core`, `@afora/hono`, `@afora/lambda`, `hono` and `typebox` instead.

What it creates: the function (Node.js 24, arm64, 512 MB) with a function URL, a REST API (stage `Prod`), an HTTP API (stage `$default`), an internet-facing ALB on HTTP port 80 in the VPC you give (with its security group, target group and listener), and a log group kept one day. The ALB is billed by the hour while it exists: delete the stack once the events are recorded.

Everything it exposes is public and unauthenticated: the function URL has `AuthType: NONE` (anyone with the URL can call it, and each call is billed to the account), and the REST API, the HTTP API and the ALB have no authorizer either. That is what recording real events needs; keep the stack up only while you use it, and do not put this example in front of data that matters.

## Needs

- [Bun](https://bun.sh) 1.4.4, the [AWS CLI](https://aws.amazon.com/cli/) and the [SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html), signed in to the account and region to use (`aws sts get-caller-identity`).
- A VPC with two public subnets in different zones for the ALB. The default VPC of the region has them; the commands below look them up. Without a default VPC, pass the ids of your own.

## Deploy

From the root of the repository, once `bun install` has run:

```bash
RECORD_EVENTS=1 bun run --cwd examples/lambda-deploy deploy
```

`bun run deploy` (`scripts/deploy.sh`) builds the function, looks up the default VPC of the region and its default subnets, and runs `sam deploy` for the stack `afora-lambda-example`. Without a default VPC, set `VPC_ID` and `SUBNET_IDS` (comma-separated); `STACK` names another stack, and `ALB_MULTI_VALUE_HEADERS=false` turns off the multi-value headers of the ALB.

`RECORD_EVENTS=1` sets `RECORD_EVENTS=1` on the function, which then writes each event to CloudWatch as one line of JSON, with the values of `Authorization`, `Proxy-Authorization`, `Cookie`, `X-Api-Key` and `X-Amz-Security-Token` and the `cookies` of payload 2.0 replaced by `[redacted]` (the body is written as it is: send no secrets in it). Leave it out for a deploy that records nothing.

## One request per source

```bash
out() {
  aws cloudformation describe-stacks --stack-name afora-lambda-example \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
REST=$(out RestUrl); HTTP=$(out HttpUrl); FURL=$(out FunctionUrl); ALB=$(out AlbUrl)

# A file that starts like a PNG, for the upload.
printf '\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\1' > avatar.png

for base in "$REST" "$HTTP" "${FURL%/}" "$ALB"; do
  echo "== $base"
  curl -s -X POST "$base/notes" -H 'content-type: application/json' -d '{"title":"Hello"}'; echo
  curl -si -X POST "$base/session" -H 'content-type: application/json' -d '{"name":"ana"}' | grep -i '^set-cookie'
  curl -s -X PUT "$base/avatars/ana" -F 'avatar=@avatar.png;type=image/png'; echo
  curl -si "$base/where?tag=a%20b&tag=c%26d&plus=1%2B1+2" -H 'x-forwarded-host: evil.example' \
    -H 'cookie: sid=abc; theme=dark' | grep -i -e '^x-request-id' -e '^{'
done
```

Each source should answer: a `201` with the note, two separate `set-cookie` lines (from an ALB without multi-value headers, a `500` problem naming `lambda.multi_value_headers.enabled` instead), `{"name":"ana","bytes":...}`, and from `/where` a `400` problem naming the undeclared keys `tag` and `plus`, with the `awsRequestId` of the invocation in `x-request-id`: `/where` declares no input, and the loop sends it a query anyway, with encoded values, so that the recorded events carry one. Without the query (`curl -s "$base/where"`) it answers the `awsRequestId`, the source (`apigw-v1`, `apigw-v2`, `function-url`, `alb`) and `"stage":"example"`.

The ALB sends events in two forms, with and without multi-value headers. To record the second, deploy again with `ALB_MULTI_VALUE_HEADERS=false RECORD_EVENTS=1 bun run --cwd examples/lambda-deploy deploy` and repeat the loop for `"$ALB"` only.

## Collect the events

```bash
aws logs filter-log-events --log-group-name "$(out LogGroup)" \
  --filter-pattern '"requestContext"' --query 'events[].message' --output text > events.log
```

Each line is `time<TAB>request id<TAB>INFO<TAB>{event}`. Before an event becomes a fixture, replace the account id, source IPs, API ids, domain names, request ids, trace ids and cookie values with placeholders: with the events gathered in one JSON array, `bun packages/lambda/scripts/anonymize-events.ts events.json` does it and writes `packages/lambda/tests/fixtures/real/<source>/<case>.json`.

## Destroy

```bash
bun run --cwd examples/lambda-deploy destroy
```

`bun run destroy` (`scripts/destroy.sh`, `STACK` as for the deploy) runs `sam delete --no-prompts`, which removes every resource of the stack, the ALB and the log group included, then deletes the log group of the function if an invocation during the deletion made it again. `--resolve-s3` keeps its bucket (`aws-sam-cli-managed-default-*`) for later deploys; remove that stack too if you do not use SAM otherwise.
