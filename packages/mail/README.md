# @afora/mail

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

The contract of a mail service for [`@afora/core`](../../README.md), independent of the way a message is sent. A use case sends through one interface, `MailService`; the service behind it can be SMTP, a provider's API, or one in memory in tests, without touching the use case. Every service runs the same checks before it sends, so a line break in a header, an address that is not one or a reserved header is refused before any connection opens. The whole guide is in [Mail](../../docs/mail.md).

```bash
bun add @afora/core @afora/mail
# or: npm install @afora/core @afora/mail
```

`@afora/core` and `typebox` are peer dependencies. The package imports no runtime module at load, so it loads on Bun, Node >= 22, browsers and Workers; only `smtpMail` needs sockets, and it looks them up when it sends.

## Example

```ts
import { blueprintOf, useCaseOf } from "@afora/core";
import { Mail } from "@afora/mail";
import { memoryMail } from "@afora/mail/testing";

class SendReset extends useCaseOf({
	name: "SendReset",
	blueprint: blueprintOf((ctx) => ({ email: ctx.email, link: ctx.url })),
	response: blueprintOf((ctx) => ({ id: ctx.string })),
	dependencies: { mail: Mail },
}) {
	override async execute({ mail = this.dependencies.mail } = {}) {
		return mail.send({
			from: "no-reply@shop.example",
			to: this.input.email,
			subject: "Reset your password",
			text: `Open ${this.input.link} to choose a new password.`,
		});
	}
}

// A test runs the flow with no network.
const mail = memoryMail();
await new SendReset({
	email: "ana@example.com",
	link: "https://shop.example/reset/1",
}).execute({ mail });
mail.outbox.length; // 1
```

## What it has

- **`@afora/mail`**: the contract (`MailService`, `MailMessage`, `MailResult`), `Mail` (the service `"mail"`), the blueprints `MailMessageBlueprint` and `MailResultBlueprint`, `checkMail` (the checks before sending, a pure function), `mailServiceOf` (a service from the code that delivers, after the checks), `renderMail` (the message as MIME) and the exceptions of the layer `service`: `InvalidMail`, `MailRejected`, `MailTransportFailed`, `InvalidMailOptions`.
- **`@afora/mail/testing`**: `memoryMail()`, which keeps each message in an `outbox`, and `mailContract`, the contract test kit every service runs.
- **`@afora/mail/smtp`**: `smtpMail(...)`, a service over SMTP with TLS required (implicit or STARTTLS, `insecure: true` the only way around), the certificate always verified, and the credentials read from an environment. It is named in the `"afora".services` field of this package, so an `afora.json` uses it as `{ "use": "smtpMail" }`. The kit runs against a real SMTP server, Mailpit, in a required job of CI, and weekly in [Adapters (real services)](https://github.com/afora-framework/core/actions/workflows/adapters-live.yml), once that workflow is on `main`. It does not retry, and a send whose answer was lost may arrive twice if sent again: see [Limits](../../docs/mail.md#limits).

A service published as its own package is made with `mailServiceOf`, runs the kit, and names itself in the `"afora".services` field of its package.json: see [Writing a mail service](../../docs/mail.md#writing-a-mail-service).
