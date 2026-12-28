# Changelog

## 27.2.0-beta.7 — 2026-12-28

- The tools of a chat: `chatToolsOf` makes the service `chatTools` for the caller of each call, the option `tools` of `message` lists the operations, with `maxTokens`, `maxTurns` and `limits`; a `ModelTool` made by `modelTools` has its `operation` (#676).
- Threads and messages as formulas, `conversation` and `message`, in `@afora/ai/chat`, with `messageSend` in parts over a bounded history (#676).
- `openRouterModel`, in `@afora/ai/openrouter`: OpenRouter over its chat completions API, with fallback models, `dataCollection: "deny"` by default, and its catalog entry `openRouterModel` for `afora.json`. Tested against simulated exchanges, not against the service (#491).
- `anthropicModel`, in `@afora/ai/anthropic`: the Messages API of Anthropic, with its catalog entry `anthropicModel` for `afora.json`. Tested against simulated exchanges, not against the service (#492).
- The first version, experimental: the contract of a language model (`ModelService`), the service `Model`, `modelOf` with models by alias, a text answer and its stream, and the errors; `fakeModel` and `modelContract` in `@afora/ai/testing`; `output` with a blueprint in `generate`, checked and retried (#370).
- Tools: `modelTools({ include })` turns the operations listed into the tools of one caller (`toolsOf`), with the validation, `access` and masking of a call; `generate` runs them in a loop (#370).
- Limits of a call: `limits.turns` bounds the requests of a tool loop, and `ModelTurnsReached`, `ModelAnswerCut` and `ModelOutputInvalid` carry the `usage` spent (#370).
- `stream` takes `tools`, with the loop and limits of `generate`; its parts also name each tool that starts. `ModelOutputInvalid` is a masked 500 over HTTP (#370).
- Limits per caller: `limits` of `modelOf` counts requests and tokens by the subject or a key of the context, in a `ModelBudget` (`memoryModelBudget` by default); past one, `ModelLimitReached`, a 429 with `Retry-After` (#370).
- A model given the `scope` of its service has one span per call, `ai.generate` or `ai.stream`, with counts and never a text (#370).
