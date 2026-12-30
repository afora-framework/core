# Run in a container

You want the application on a server, as an image, with a platform that knows when it is alive, when it can take requests and how to stop it. A project of [`create-afora`](../cli.md#start-a-project-create-afora) has each part; this page says what they are and how two platforms use them.

## The images

Each template has a `Dockerfile` and a `.dockerignore`. The image is built in two stages on a base pinned by version, and runs as a user that is not root.

```bash
docker build -t app .
docker run -p 127.0.0.1:3000:3000 app
```

`memory` and `dynamodb` also have a `Dockerfile.node`, which builds `src/server.node.ts` into one file and runs it on Node (`docker build -f Dockerfile.node -t app .`). `drizzle` runs on Bun only, since it opens its database with `bun:sqlite`; mount a volume at `/app/data`, where the file is, and run one instance for that volume: SQLite on a volume is not shared between instances.

Commit the lockfile of the project: with a `bun.lock` the image installs exactly what it says.

The [memberships example](../../examples/memberships/README.md#in-a-container) puts these together with a Postgres, a script that replaces the running version and a status page. It is tried on a local Docker only; nothing of it is deployed.

## Health and readiness

| Operation     | Answers                                                                                        | Use it for                           |
| ------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------ |
| `GET /health` | 200 `{ "status": "ok" }` while the process serves. It checks no provider.                      | liveness: restart when it fails      |
| `GET /ready`  | 200 `{ "status": "ready", "failed": [] }`, or 503 with the names of the providers that failed  | readiness: send traffic while it works |

`/ready` asks the providers of the data only: it does not check queues, publishers or remote services. Its result is kept for one second.

They are the standard use cases `healthCheckOf` and `readinessCheckOf`, `"generic": "health"` and `"ready"` in [afora.json](../afora-json.md#health-and-readiness). See [Health and readiness](../std-use-cases.md#health-and-readiness) for what readiness asks. Both are public: a platform has no token. `/ready` names a provider as the application does (`default`, or its key in `providersOf`) and never gives its error, address or credentials. If it should not be reachable from outside, block the path at the platform.

## Stopping

`src/shutdown.ts` handles SIGTERM and Ctrl-C, from before the application starts. The server stops taking requests and answers the open ones with `Connection: close` (Node) or closes their connections once answered (Bun). Then `app.stop()` lets the deliveries finish and closes the providers, and the process exits with code 0.

`SHUTDOWN_TIMEOUT_MS` (9000 by default, under the 10 seconds `docker stop` waits) is the whole time of this; keep it under the time the platform waits before it kills the process. The open requests get 6 tenths of it. After that their connections are closed, so a long request or a stream (server-sent events) is cut, and the application still stops in what is left. If it does not stop in time, the process exits with code 1.

Closing a connection does not stop its handler. One that outlives the cut goes on while the application stops, and can find its provider already closed; when it makes several writes outside a [transaction](../commands.md), some can be done and others not. Run writes that belong together in a transaction, and give the limit enough time for the longest request.

The `CMD` of the images is in its list form, so the server is the process the signal reaches. A shell script in front of it would have to pass the signal on.

## Migrations

Bring the database to the new shape before the new version takes traffic.

| Template   | Command                                          |
| ---------- | ------------------------------------------------ |
| `drizzle`  | `docker run … app bun src/migrate.ts`            |
| `dynamodb` | `docker run … app bun scripts/create-table.ts`   |

While both versions run, the old one reads what the new one changed. A new table, a new optional column or a new index is safe to apply first. A removed or renamed column, or a new required one, is not: release it in two steps, first a version that no longer needs the old shape, then the change of the database. [Schema evolution](../schema-evolution.md) has the cases, and `afora schema check` tells which a change is. The `drizzle` template also applies its migrations when it opens the database, which suits one instance over a SQLite file. If you move it to Postgres with several replicas, take `migrate(...)` out of `src/db.ts` and run it only as its own step, before the new version takes traffic: otherwise every replica migrates as it starts. When a version adds a key to the [`text`](../repositories.md#text) of a repository, run the migration once more after the last old instance stops: until then it writes values without their folded text.

## Variables

`afora env` lists the variables `afora.json` declares, without their values, to fill in the platform:

```bash
bunx afora env --format dotenv > .env.example
```

It reads the spec only: what hand-written code reads from `process.env`, as `DATABASE_PATH` of `drizzle` or `TABLE_NAME` of `dynamodb`, is not listed.

## On Google Cloud Run

Cloud Run builds the `Dockerfile` of the directory, and sets `PORT`, which both servers read:

```bash
gcloud run deploy app --source . --port 3000 --set-env-vars SHUTDOWN_TIMEOUT_MS=8000
```

It sends SIGTERM and waits 10 seconds, so the limit is kept under that. Point the probes of the service at the two paths (`gcloud run services replace service.yaml`, or the console):

```yaml
startupProbe:
  httpGet: { path: /ready, port: 3000 }
  periodSeconds: 5
  failureThreshold: 12
livenessProbe:
  httpGet: { path: /health, port: 3000 }
```

## On Fly.io

`fly launch` finds the `Dockerfile`. In `fly.toml`:

<!-- docs:code skip: configuration of a platform -->
```toml
kill_signal = "SIGTERM"
kill_timeout = 15

[http_service]
internal_port = 3000
force_https = true

[[http_service.checks]]
method = "GET"
path = "/ready"
interval = "15s"
timeout = "5s"
grace_period = "10s"
```

For a database reached over the network, `[deploy] release_command` runs the migration command before the new machines take traffic. A release command has no volume, so it does not apply to a SQLite file.
