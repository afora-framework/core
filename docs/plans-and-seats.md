# Plans, seats and meters

`@afora/payments/plans` sells an application by the team: which plan a tenant has, how many people it takes, how much it may use in a month, and the subscription that pays for it. They are four [formulas](formulas.md), and each works without the others that it does not name.

| Formula    | On                          | Gives                                                                |
| ---------- | --------------------------- | -------------------------------------------------------------------- |
| `planned`  | the tenant                  | Its plan, with seats, limits and flags declared as data.             |
| `seated`   | the tenant, with `planned`  | A [team](teams.md) that takes as many people as its plan has seats.  |
| `billable` | the tenant, with `planned`  | The subscription, kept as the gateway of [payments](payments.md) says it. |
| `metered`  | an entity of its own        | A count of each use in a period, refused past the limit of the plan. |

It is experimental, and so are formulas: it may change in any release. `bun add @afora/payments` is all it needs besides `@afora/core`.

<!-- docs:code skip: a part of a spec, shown alone; packages/codegen/tests/roundtrip/plans.test.ts generates a whole one -->
```json
{
	"entities": {
		"Workspace": {
			"fields": { "name": "text" },
			"change": ["name"],
			"formulas": [
				{
					"use": "planned",
					"plans": {
						"free": { "seats": 2, "limits": { "exports": 5 } },
						"pro": {
							"price": "price_1Pro",
							"seats": 20,
							"limits": { "exports": "unlimited" },
							"flags": ["reports"]
						}
					}
				},
				"seated",
				{ "use": "billable", "returnUrl": "https://app.example/billing" }
			]
		},
		"Usage": {
			"fields": { "workspaceId": "string", "tenant": "Workspace?" },
			"formulas": [{ "use": "metered", "meters": { "exports": "month" } }]
		}
	}
}
```

## `planned`

| Option  | What it is                                                                      | Default  |
| ------- | ------------------------------------------------------------------------------- | -------- |
| `plans` | Each plan by its name: `price`, `seats`, `limits` and `flags`, all optional.    |          |
| `free`  | The name of the plan of a tenant that has no other. It has no `price`.          | `"free"` |

`price` is the id of the price at the gateway, and a plan without one is not sold. `seats` is a number from 1 or `"unlimited"`. A limit is a number from 0 or `"unlimited"`.

It adds the key `plan`, which no input takes: `create` and `teamCreate` leave it out, and it is not in `change`. **A tenant without a plan, or with one that is not declared any more, has the free one. What a plan does not declare is not allowed:** no `seats` takes nobody more, and a limit that is missing is refused.

**In a step,** read the tenant and use its getters: `$tenant.currentPlan`, `$tenant.planSeats`, `$tenant.planFlags` and `$tenant.planLimits`. In code there is `tenant.planLimit("exports")` too.

**In an access,** each flag is a scope `plan:<flag>` that every member of the team holds while the plan has it:

<!-- docs:code skip: a part of a use case, shown alone -->
```json
"access": { "scopes": ["plan:reports"], "tenant": { "context": "workspaceId" } }
```

The sink needs [`auth.team`](teams.md#the-role-in-the-rest-of-the-api), which reads the row of the tenant on each request. A role cannot have a scope that starts with `plan:`, and one in a token is left out, so an old token gives nothing the plan does not. An access that also asks for a scope of a role needs both.

## `seated`

Has nothing to declare. `teamInvite` and `teamJoin` count while they hold the row of the team, so calls at once never take more than the seats. Past them the answer is `TeamSeatsTaken`, a 409 whose details say `seats`, `members` and `invited`.

- **An invitation holds a seat** while it is open. The one who accepts it takes that seat. When it expires or is replaced, or the member leaves, the seat is free again: seats are counted, never written, so none is given back twice.
- **A smaller plan removes nobody.** A team with more members than seats keeps them and takes nobody more, not even by an invitation that was open.
- **`teamCreate` asks for no seat:** a team always has its owner.

It is a rule of the use cases of a [team](teams.md). A member written by hand is not counted against the seats.

## `billable`

Requires `planned`. The entity gets `customerId`, `subscriptionId`, `subscriptionStatus`, `currentPeriodEnd`, `cancelAtPeriodEnd` and `billingIssue`. No input takes them, and the ids and the issue are masked in every answer.

| Use case        | Route                     | Does                                                                              |
| --------------- | ------------------------- | --------------------------------------------------------------------------------- |
| `subscribe`     | `POST /billing/subscribe` | Opens the page of the gateway for a `plan`, and gives its `redirectUrl`. A 409 with a subscription in force. |
| `changePlan`    | `POST /billing/plan`      | Moves the subscription to another `plan` that has a price.                        |
| `manageBilling` | `POST /billing/portal`    | Opens the page with the bills, the card and the cancellation.                     |
| `billingEvent`  | `POST /billing/webhook`   | The webhook of the gateway.                                                       |

| Option      | What it is                                                                 | Default                                    |
| ----------- | -------------------------------------------------------------------------- | ------------------------------------------ |
| `returnUrl` | Where the pages of the gateway lead back to.                               |                                            |
| `cancelUrl` | Where the page of `subscribe` leads who gives up.                          |                                            |
| `webhook`   | The paths of the subscription id in the body of the webhook.               | Those of the gateways of `@afora/payments` |

**Who may.** The access of the first three must ask for a scope in the tenant, and they are refused when they are declared without it:

<!-- docs:code skip: a part of a resource, shown alone -->
```json
"access": {
	"subscribe": { "scopes": ["billing:manage"], "tenant": { "context": "workspaceId" } },
	"changePlan": { "scopes": ["billing:manage"], "tenant": { "context": "workspaceId" } },
	"manageBilling": { "scopes": ["billing:manage"], "tenant": { "context": "workspaceId" } },
	"billingEvent": { "public": true }
}
```

A member whose role lacks it gets a 403. Whose billing it is comes from that access and where the pages lead from the declaration, never from the input. The repository needs `findById`, `findBySubscriptionId` and `update`, the command `transaction: true`, and the application a service named `payments`.

### What the gateway says

The return from the page proves nothing: the plan starts with the webhook. `billingEvent` takes from the body only which subscription it is about, holds the row of its tenant, and asks the gateway for that subscription. So an event that comes twice, late or out of order leaves what the gateway says now, and the second one changes nothing.

| The subscription is                     | The plan is                                                    |
| --------------------------------------- | -------------------------------------------------------------- |
| `active`, or `past_due`                 | The one with its price. A renewal that is late keeps it until the gateway gives up. |
| `incomplete`, or `cancelled`            | The free one.                                                  |
| in force with a price no plan has       | The free one, and `billingIssue` says so.                      |

**One subscription counts.** Two pages opened at once can both be paid. The first in force stays, and `billingIssue` names the other for you to cancel at the gateway. That stays written until one of the two ends. When the first does, the other takes its place, with its plan.

`billingIssue` is for who runs the application: read it in code, since answers mask it. Have the output verify the signature of the webhook, as in [the webhooks of a store](store.md#the-webhook).

## `metered`

Goes on an entity of its own, with a row for each tenant, meter and period. It requires `tenant`, the entity with `planned`, declared optional and never filled, and a repository with a [`scope`](repositories.md#tenants) whose context key is that of the tenant. The repository needs `findBySlot`, `create` and `incrementMany`, and the tenants in `relations`.

`meters` gives each meter how long it counts: `"hour"`, `"day"` or `"month"`, in UTC. The limit is the one of the same name in the plan.

| Use case   | Route       | Does                                                                          |
| ---------- | ----------- | ----------------------------------------------------------------------------- |
| `usageGet` | `GET /`     | What the tenant used of each meter in this period, the limits, and `resetsAt`. |
| `meterUse` | `POST /use` | Counts a use, `by` 1 unless it says more.                                     |

Both need an access that asks for a scope in the tenant.

**Count before the use.** Let the use case that does the work depend on `meterUse` and call it first:

<!-- docs:code skip: a part of a spec, shown alone; packages/codegen/tests/roundtrip/plans.test.ts generates it -->
```json
"useCases": {
	"CountUse": { "generic": "meterUse", "repository": "Usages" },
	"ExportAll": {
		"dependencies": { "count": "CountUse" },
		"implementation": {
			"steps": [
				{ "call": "count", "input": { "meter": "exports" } },
				{ "return": { "ok": true } }
			]
		}
	}
}
```

Then leave the route out, so that nobody spends the count without the work: `{ "use": "metered", "meters": { ... }, "without": ["meterUse"] }`.

- **Past the limit it is a 429,** `UseCaseLimitReached`, with `retryAfter` at the start of the next period. One write counts and checks, so uses at once never go past it, and a refused use takes nothing.
- **A limit of 0, or one the plan does not declare, is a 403:** no wait changes it.
- **A use that fails after it was counted** is not counted in a command with `transaction: true`, since the count is undone with the rest. Without a transaction it stays counted. Work outside the database, such as a call to a service, is not undone in either: count it in a transaction of its own if it must count whatever happens.
- **A plan that changes keeps the count.** A larger limit gives what is left of it, and a smaller one refuses until the next period.

## What cannot be left out

| Formula    | Part           | Why                                                  |
| ---------- | -------------- | ---------------------------------------------------- |
| `planned`  | `create`       | An input could choose the plan.                      |
| `billable` | `create`       | An input could name the customer of someone else.    |
| `billable` | `billingEvent` | A plan nobody pays any more would stay.              |
| `metered`  | `create`       | An input could write a count.                        |

See also [the limits](limits.md#plans-and-seats).
