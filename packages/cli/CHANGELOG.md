# Changelog

## Unreleased

### Added

- First release (#319): `afora`, one command line for afora. `afora check`, `generate [--check]`, `extract`, `schema lock|check`, `validators`, `diagram`, `client` and `init` run `main(argv)` of `@afora/codegen/cli`, and `afora mcp` runs `main(argv)` of `@afora/mcp/cli`, with the same output and exit codes as `afora-codegen` and `afora-mcp`. The arguments are parsed once with `parseArgs` of `node:util`: an unknown command or flag exits `2` with the usage on standard error, `--help` exits `0`. `@afora/codegen` is a dependency at the same version and `@afora/mcp` an optional peer: without it, `afora mcp` exits `1` with the command that installs it. `afora --version` prints the versions of the three packages and of the `@afora/core` the project resolves, and warns when it is outside the peer range. The output is plain: the interface of a terminal comes later. See the [root CHANGELOG](../../CHANGELOG.md).
- `afora generate` takes `--max-bytes` and `--timeout` for the documents of `remotes` (#315), and `afora check` reads their pin, never the network.
