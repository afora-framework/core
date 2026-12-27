# Changelog

## 27.2.0-beta.6 — 2026-12-27

- The first version: `sqsQueue`, the backend of a queue of jobs on Amazon SQS, experimental. It is found by codegen as `sqs`, through the `"afora"` field of the package (#488).
- A message that no attempt can run keeps its attributes in the dead-letter queue (#489).
