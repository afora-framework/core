# Mail

`@afora/mail` is the contract of a mail service, independent of the way a message is sent. A use case sends through one interface, `MailService`; the service behind it can be SMTP, a provider's HTTP API, or one in memory in tests, without touching the use case. Every service runs the same checks before it sends: a line break in a header, an address that is not one, a reserved header and too many recipients are refused before any connection opens.

```bash
bun add @afora/core @afora/mail
# or: npm install @afora/core @afora/mail
```

`@afora/core` and `typebox` are peer dependencies. It has three entries:

| Entry                 | What it has                                                                                       | Tier         |
| --------------------- | ------------------------------------------------------------------------------------------------- | ------------ |
| `@afora/mail`         | The contract, `Mail`, the blueprints, `checkMail`, `mailServiceOf`, `renderMail`, the exceptions. | stable       |
| `@afora/mail/testing` | `memoryMail()` and the contract test kit `mailContract`.                                          | stable       |
| `@afora/mail/smtp`    | `smtpMail`, a service over SMTP.                                                                  | stable       |

No module imports a runtime module at load (no `node:` import, no `Buffer`), so the package loads on Bun, Node >= 22, browsers and Workers. Only `smtpMail` needs sockets, and it looks them up when it sends.

## A use case that sends mail

`Mail` is the service `serviceOf<MailService>("mail")`. A use case declares it among its dependencies, the application gives a service in `services.mail`, and a test gives one in memory with `execute`:

```ts
import { blueprintOf, useCaseOf } from "@afora/core";
import { Mail } from "@afora/mail";
import { memoryMail } from "@afora/mail/testing";

class SendWelcome extends useCaseOf({
	name: "SendWelcome",
	blueprint: blueprintOf((ctx) => ({ email: ctx.email, name: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string })),
	dependencies: { mail: Mail },
}) {
	override async execute({ mail = this.dependencies.mail } = {}) {
		return mail.send({
			from: { name: "Shop", address: "no-reply@shop.example" },
			to: this.input.email,
			subject: `Welcome, ${this.input.name}`,
			text: "Your account is ready.",
		});
	}
}

// In a test, with no network:
const outbox = memoryMail();
await new SendWelcome({ email: "ana@example.com", name: "Ana" }).execute({
	mail: outbox,
});
outbox.outbox[0]?.mail.subject; // "Welcome, Ana"
```

## The contract

`send(message)` gives `{ id }`, the id of the message. A message is:

| Field         | What it is                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `from`        | The sender; the service's default sender when absent.                                                                           |
| `to`          | One address or a list; at least one.                                                                                            |
| `cc`, `bcc`   | One address or a list. `bcc` receives the message and is never written in it.                                                   |
| `replyTo`     | One address or a list.                                                                                                          |
| `subject`     | One line, at most 900 characters.                                                                                               |
| `text`        | The plain text body, always sent.                                                                                               |
| `html`        | An HTML body, sent as an alternative to `text`.                                                                                 |
| `attachments` | `{ filename, content, encoding?, contentType? }`: `content` as bytes, or a string (UTF-8, or base64 with `encoding: "base64"`). |
| `headers`     | Other headers, by name.                                                                                                         |

An address is `"ana@example.com"` or `{ name: "Ana", address: "ana@example.com" }`. It is checked and normalized by afora's `email` property: trimmed and lowercased, the local part included (`Ana@Example.com` is sent as `ana@example.com`).

`MailMessageBlueprint` and `MailResultBlueprint` are the blueprints of a message and of a result, for a use case that takes a message as input. In the blueprint, every address field is a list and an attachment's `content` is a string; `headers` is left out. `send` still runs every check on what the blueprint gives.

<!-- docs:code continue -->
```ts
import { MailMessageBlueprint, MailResultBlueprint } from "@afora/mail";

class Forward extends useCaseOf({
	name: "Forward",
	blueprint: MailMessageBlueprint,
	response: MailResultBlueprint,
	dependencies: { mail: Mail },
}) {
	override async execute({ mail = this.dependencies.mail } = {}) {
		return mail.send(this.input);
	}
}
```

## Checks before sending

`checkMail(message, { from?, limits? })` is a pure function: it reads the message, changes nothing and gives `{ value }`, the checked message, or `{ issues }`, every issue found at once, each with a `code`, a `path` and a `message`. Every service made with `mailServiceOf` runs it before its own code, so an invalid message throws `InvalidMail` and never reaches a server. It refuses:

- CR, LF or NUL in the subject, an address, a display name, a header name or value, or an attachment name (`line_break`). These would start another header (`Bcc: ...`). The check runs on the value as given, before the `email` property trims it;
- an address the `email` property rejects (`invalid_address`), and one it takes with a quoted local part (`"ana b"@example.com`) or a character outside printable ASCII, since an address is written as is in `MAIL FROM`, `RCPT TO` and the headers; no recipient in `to` (`missing_recipient`) or no sender (`missing_sender`);
- a header name that is not printable ASCII without a colon or space (`invalid_header_name`), a header given twice in any case (`duplicate_header`), and the reserved headers (`reserved_header`): `From`, `To`, `Cc`, `Bcc`, `Reply-To`, `Subject`, `Date`, `Message-ID`, `MIME-Version`, `Sender`, `Return-Path` and any `Content-*`. They have fields, or the service writes them. `RESERVED_HEADERS` lists them;
- more recipients in `to`, `cc` and `bcc` together than `maxRecipients` (50), more attachments than `maxAttachments` (10), more attachment bytes than `maxAttachmentBytes` (10 MiB) (`attachments_too_large`), or more bytes of `text` and `html` together, in UTF-8, than `maxBodyBytes` (10 MiB) (`body_too_large`). `DEFAULT_MAIL_LIMITS` has these, and the `limits` of a service lower or raise them;
- a `contentType` that is not `type/subtype`, and content that is not base64 when it says so.

`checkedMailOf(message, options)` gives the checked message or throws `InvalidMail` with `details.issues`.

## The message as sent

`renderMail(mail, { id })` writes a checked message as RFC 5322 text with MIME: CRLF line breaks and only ASCII. Headers that are not ASCII are RFC 2047 encoded words, the bodies are quoted-printable, `html` goes as `multipart/alternative` beside `text`, and attachments go in base64 inside `multipart/mixed`, with names that are not ASCII in the RFC 2231 form. `Bcc` is never written. The `Message-ID` is a random UUID at the domain of the sender, and it is the `id` that `send` gives, unless the service gives one of its own.

## Testing

`memoryMail({ from?, limits? })` is a mail service in memory. `send` runs the same checks as any service and keeps the message in `outbox`: its `id`, the checked `mail`, the `envelope` (who it went to, `bcc` included) and the `raw` text a server would receive. `clear()` empties it. Each call gives a new, empty service.

`mailContract({ describe, it, expect }, settings)` is the contract test kit, built on `serviceContract` of `@afora/core/testing`. It checks that a valid message gives an id, that two give two ids, and that each refusal above throws `InvalidMail`. With `received(service, result)`, which gives the message the server received for that result, it also checks what was delivered: no `Bcc` header and no `bcc` address, only ASCII with the subject encoded, and an attachment in base64. `settings` give `create` (the factory), and when needed `from` and `to` (the addresses the kit uses), `maxRecipients` (when the service changes the limit), `use` (the name of its catalog entry) and `scope`.

```ts
import { describe, expect, it } from "bun:test";
import { mailContract, memoryMail } from "@afora/mail/testing";

mailContract(
	{ describe, it, expect },
	{
		name: "memory",
		create: () => memoryMail(),
		received: (service, { id }) =>
			(service as ReturnType<typeof memoryMail>).outbox.find(
				(each) => each.id === id,
			)?.raw,
	},
);
```

## SMTP: `@afora/mail/smtp`

`smtpMail(options)` is a mail service over SMTP, as the factory of the service `"mail"`. It is **stable** since 27.2.0-beta.8: `mailContract` runs against a real SMTP server, Mailpit with STARTTLS and with implicit TLS, in a required job of CI (`mail-smtp` in `.github/workflows/ci.yml`). What it does not do is in [Limits](#limits). The same kit also runs weekly in [Adapters (real services)](https://github.com/afora-framework/core/actions/workflows/adapters-live.yml), which starts once that workflow is on `main`.

```ts
import { smtpMail } from "@afora/mail/smtp";

// The factory of the service "mail": applicationOf({ ..., services: { mail } }).
const mail = smtpMail({
	host: "smtp.example.com",
	from: "no-reply@shop.example",
	auth: { user: { env: "SMTP_USER" }, pass: { env: "SMTP_PASS" } },
});
```

| Option     | What it does                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------- |
| `host`     | The server.                                                                                                      |
| `port`     | 465 with `secure`, else 587.                                                                                     |
| `secure`   | `true`: TLS from the first byte. `false` (the default): STARTTLS, which the server must offer.                   |
| `auth`     | `{ user: { env }, pass: { env } }`: the process variables of the credentials, read through an environment.       |
| `from`     | The sender of a message that gives none.                                                                         |
| `insecure` | `true`: send in the clear, credentials included, when the server offers no STARTTLS.                             |
| `tls`      | `ca`, PEM certificates to trust besides the system's; `servername`, the name the certificate is checked against. |
| `name`     | The name given in `EHLO`; `localhost` by default.                                                                |
| `timeout`  | Milliseconds to wait for each reply, up to 2147483647; 30000 by default. See [Limits](#limits).                  |
| `limits`   | The limits of the checks.                                                                                        |

What it does, and what it will not do:

- **TLS is required.** With `secure: false`, a server that offers no STARTTLS is refused with `MailTransportFailed` before `AUTH` or `MAIL FROM`. A reply the server sends together with the `220` of STARTTLS, before TLS starts, is refused too, since it could be injected.
- **The certificate is always verified**, against the system's CAs and `tls.ca`, for `host` or `tls.servername`. There is no option to skip it.
- **`insecure: true`** is the only way to send without TLS, and the credentials go in the clear with it. It is for a server on the same machine or a test, never for a network you do not control. It does not turn off the check of the certificate when there is TLS.
- **Credentials come from an environment** of the process variables `auth` names, read when the service is made (`scope.environment`), never from the options. The options are public: they are in `describe()` and in an extracted `afora.json`. A variable that is not set fails when the service is made, with `InvalidEnvironment`.
- **The protocol:** `EHLO`, `STARTTLS` and `EHLO` again, `AUTH PLAIN` (or `AUTH LOGIN` when the server offers only that), `MAIL FROM`, `RCPT TO` for each recipient of `to`, `cc` and `bcc`, `DATA` with dot-stuffing, `QUIT`. Each message goes over a new connection; there is no pool.
- **Refusals:** a reply of the server out of what each step expects throws `MailRejected` with its `code` (`550` for a refused recipient, with `details.recipient`; `535` for bad credentials). A connection that fails, a timeout, a TLS error and a server out of the protocol throw `MailTransportFailed`, with the error underneath as `cause`.
- **Where it runs:** `node:net` and `node:tls` are looked up with `process.getBuiltinModule` when a message is sent. On a runtime without them (Workers, browsers), the module still loads and `send` throws `MailTransportFailed` that says so. A service over a provider's HTTP API is a separate package.

The options are checked when `smtpMail` is called, with `InvalidMailOptions` for a bad host, port, `name`, `timeout`, `tls`, `from`, variable name or limit, and for an option it does not take. Once the server has accepted a message, `send` waits at most a second for the answer to `QUIT`.

### In `afora.json`

`smtpMail` is a builder of the service catalog: the `"afora".services` field of the package names it (see [Services from a catalog](afora-json.md#services-from-a-catalog)). With the catalog given to codegen (`--services @afora/mail/smtp`), an `afora.json` names it as:

```json
{
	"services": {
		"mail": {
			"use": "smtpMail",
			"options": {
				"host": "smtp.example.com",
				"from": "no-reply@shop.example",
				"auth": {
					"user": { "env": "SMTP_USER" },
					"pass": { "env": "SMTP_PASS" }
				}
			}
		}
	}
}
```

## Limits

What `smtpMail` does not do:

- **One connection per message.** There is no pool and no PIPELINING.
- **No partial delivery.** One refused recipient, of `to`, `cc` or `bcc`, refuses the whole message: `send` throws `MailRejected` and nobody receives it.
- **TLS is required,** implicit (`secure: true`) or by STARTTLS; `insecure: true` is the only way to send without it.
- **`timeout` is per reply,** 30 seconds by default, and there is no deadline for the whole send. The wait for the reply that accepts the message covers its upload and what the server does with it (a scan, for one), a step RFC 5321 gives 10 minutes: raise `timeout` when you send attachments or the server is slow.
- **No retry.** The adapter sends once; a [job](jobs.md) retries what failed.
- **A message can arrive twice.** A connection lost, or a `timeout`, after the message was written leaves it unknown whether the server accepted it. `send` throws `MailTransportFailed`, and sending again may deliver a second copy, with another `Message-ID`.
- **It needs `node:net` and `node:tls`:** Bun and Node >= 22, not Workers or browsers.
- **`AUTH PLAIN` and `AUTH LOGIN` only,** with no OAuth.
- **No DKIM signing.** The server it sends to signs, if anything does.
- **Not run against any hosted provider.** The kit runs against Mailpit.

It stores nothing: a message is sent and not kept.

## Writing a mail service

A service over another transport (a provider's HTTP API) is made with `mailServiceOf({ name, from?, limits?, deliver })`. `deliver` gets a `MailDelivery` after the checks: the checked `mail`, its `id` (the Message-ID), the `envelope` (`from`, and `to` with every recipient once, `bcc` included) and `raw()`, the message as RFC 5322 text. It may give `{ id }`, the provider's id, which `send` then gives. An error it throws that is not an `Exception` becomes `MailTransportFailed`.

```ts
import { mailServiceOf } from "@afora/mail";

declare function postToProvider(
	raw: string,
	to: readonly string[],
): Promise<string>;

export const providerMail = () =>
	mailServiceOf({
		name: "provider",
		deliver: async ({ raw, envelope }) => ({
			id: await postToProvider(raw(), envelope.to),
		}),
	});
```

The package runs `mailContract` in its tests and names its builder in the `"afora".services` field of its package.json, as [Writing a package](writing-a-package.md) describes. A service that skips `mailServiceOf` must run `checkMail` itself: the kit fails one that does not.

## Exceptions

All are of the layer `service`.

| Exception             | When                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `InvalidMail`         | The message failed its checks; `details.issues` lists them. Nothing was sent.                    |
| `MailRejected`        | The server refused the message, a recipient or the credentials; `details.code` is the SMTP code. |
| `MailTransportFailed` | The connection, TLS, a timeout or the protocol failed, or the runtime has no sockets.            |
| `InvalidMailOptions`  | A service was given options it cannot use.                                                       |
