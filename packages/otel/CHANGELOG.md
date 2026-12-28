# Changelog

## 27.2.0-beta.7 — 2026-12-28

A candidate of 27.2.0, with no changes since 27.2.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.6 — 2026-12-27

A candidate of 27.2.0, with no changes since 27.2.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.5 — 2026-12-25

A candidate of 27.2.0, with no changes since 27.2.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.4 — 2026-12-22

A candidate of 27.2.0, with no changes since 27.2.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.3 — 2026-12-22

### Added

- A span gives its W3C `traceparent` as its `id`, and the span of a delivery stored with one links to it (#490).

## 27.2.0-beta.2 — 2026-12-21

A candidate of 27.2.0, with no changes since 27.2.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.2.0-beta.1 — 2026-12-19

A candidate of 27.2.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.4 — 2026-12-26

A candidate of 27.1.0, with no changes since 27.1.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.3 — 2026-12-23

A candidate of 27.1.0, with no changes since 27.1.0-rc.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.2 — 2026-12-22

A candidate of 27.1.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.1 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.6 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.5 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.4 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.3 — 2026-12-10

A candidate of 27.1.0, with no changes since 27.1.0-beta.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.2 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.1.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.1 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.0.0. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0 — 2026-12-01

The stable release of 27.0.0-rc.6, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

## 27.0.0-rc.6 — 2026-11-24

A candidate of 27.0.0, with no changes since 27.0.0-rc.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.5 — 2026-11-24

A candidate of 27.0.0, with no changes since 27.0.0-rc.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.4 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.3 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.2 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.1 — 2026-11-16

The first release candidate of 27.0, with the API of 0.0.13; it needs `@afora/core >=27.0.0-rc.1`. See the [root CHANGELOG](../../CHANGELOG.md).

## 0.0.13 — 2026-11-16

### Added

- First release: `otelTracer(tracer?)` gives an afora application (`applicationOf({ trace })`) a span per command, use case and repository call made through a use case, over an OpenTelemetry `Tracer`, nested as the calls are, with no input, response or sensitive value in any span. `AFORA_TRACER_NAME` is the instrumentation scope of the default tracer.
