# Governance

Who decides what in afora, and how that changes. afora has few maintainers, and this page is sized to that: it promises no response time. The one promise, a first answer on a pull request, is in [CONTRIBUTING.md](CONTRIBUTING.md#a-first-contribution).

## Roles

| Role | May | Is expected to |
| ---- | --- | -------------- |
| Contributor | Open issues, discussions and pull requests | Follow [CONTRIBUTING.md](CONTRIBUTING.md) |
| Owner of a front | Review and decide inside the front | Look after what is opened in it, and say so when they can no longer do it, so that the front is open again |
| Maintainer | Merge and release | Review as [CONTRIBUTING.md](CONTRIBUTING.md#reviewing-a-change) says, and keep the checks of [Continuity](#continuity) true |

Maintainers: `@Hoyasumii` (lead). Named as the second maintainer and not yet confirmed: `@jose15000`, who cannot yet publish on npm, publish a security advisory or approve the `npm` environment ([Continuity](#continuity)).

## Fronts

A front is a part of the work, marked on issues with a `front:` label.

| Front | Owner | Work |
| ----- | ----- | ---- |
| `agent-cost` | `@Hoyasumii`, open for a second owner | Lowering what it costs to build an application with an agent |
| `ai-rag` | `@Hoyasumii`, open for a second owner | `@afora/ai`, `@afora/rag` and retrieval |
| `steps` | `@Hoyasumii`, open for a second owner | Steps, the trace of a request, records and entities |
| `events` | `@Hoyasumii`, open for a second owner | Work outside the request: outbox, subscriptions, jobs and queues |
| `files-cache` | `@Hoyasumii`, open for a second owner | `@afora/storage` and `@afora/cache` |
| `tenants` | `@Hoyasumii`, open for a second owner | Tenants, and what products add on top of events |
| `security` | `@Hoyasumii`, open for a second owner | Access, encryption, sign-in and the OWASP API Security Top 10 |
| `spec` | `@Hoyasumii`, open for a second owner | A spec that can be read and checked without TypeScript |
| `adoption` | `@Hoyasumii`, open for a second owner | Ways into afora and places to run it |

A `front:` label with no row here has the lead as its owner. Nobody is given a front they did not take.

Each package also has an owner, named in [`packages/maturity.json`](packages/maturity.json), and every package is open for a second owner. [`.github/CODEOWNERS`](.github/CODEOWNERS) says who GitHub asks to review a path.

## Decisions

A larger change, such as one to the [stable contract](VERSIONING.md#what-is-the-contract), a new package or a new concept, starts with an issue that has its design. The maintainers decide; when they disagree, the lead decides and writes why in the issue. No waiting time is set: while the lead is the only active maintainer, the lead writes most designs and may decide and build one within days. An objection goes in the issue.

## Becoming an owner or a maintainer

- **Owner of a front.** Merged work and reviews in that front across two releases. Then the maintainers may ask, or you may offer in an issue.
- **Maintainer.** An owner who has followed one release from its preparation to its publication, next to the person making it.

Nothing is counted: the maintainers look at the work.

## Continuity

The aim is that a fix can be released without any one person. That takes a second maintainer who:

1. is an npm owner of every published package. [`scripts/publishers.ts`](scripts/publishers.ts) checks it in each release: it warns on a prerelease and refuses a stable version.
2. is a required reviewer of the `npm` environment on GitHub, which every publish waits for. Checked by hand at each release.
3. can publish a security advisory, which takes the admin role on the repository or the security manager role of the organization. Checked by hand at each release.
4. can reach the GitHub organization. Checked by hand at each release.

`@jose15000` is named for this and is not confirmed yet. Until this section says that the list is settled, a release and a security advisory need the lead. Changing the environment or the secrets takes the admin role on GitHub, and the trusted publishers are set by an npm owner. If the lead cannot go on before the list is settled, nobody else can publish; the code is under the [MIT License](LICENSE) and can be forked.

Once it is settled, the other maintainer can release fixes, publish advisories and look for a second person.

## Security

Report a vulnerability as [SECURITY.md](SECURITY.md) says, never in a public issue.
