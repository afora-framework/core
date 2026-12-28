# Changelog

## Unreleased

- The first version, experimental: the contract of a language model (`ModelService`), the service `Model`, `modelOf` with models by alias, a text answer and its stream, and the errors; `fakeModel` and `modelContract` in `@afora/ai/testing`; `output` with a blueprint in `generate`, checked and retried (#370).
- Tools: `modelTools({ include })` turns the operations listed into the tools of one caller (`toolsOf`), with the validation, `access` and masking of a call; `generate` runs them in a loop (#370).
- Limits of a call: `limits.turns` bounds the requests of a tool loop, and `ModelTurnsReached`, `ModelAnswerCut` and `ModelOutputInvalid` carry the `usage` spent (#370).
