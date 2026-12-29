#!/usr/bin/env bash
# Sets up a project for a manual session in Codex against the code of this
# checkout (#463), since a version that is not on npm yet cannot be tried with
# `bunx @afora/cli init`. It calls no model and no account.
#
#   bash scripts/codex-session.sh [--prepare-only] [dir]
#
# `dir` is an empty directory outside the repository; a temporary one without
# it. --prepare-only does the setup on a machine without codex.
set -euo pipefail

fail() {
	printf 'codex-session: %s\n' "$1" >&2
	exit 1
}

prepare_only=0
dir=""
for arg in "$@"; do
	case "$arg" in
	--prepare-only) prepare_only=1 ;;
	-*) fail "unknown option $arg" ;;
	*) dir="$arg" ;;
	esac
done

if [ "$prepare_only" = 0 ] && ! command -v codex >/dev/null 2>&1; then
	fail "codex is not installed: install it, or pass --prepare-only to set up the project only"
fi
command -v bun >/dev/null 2>&1 || fail "bun is not on the PATH"

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
if [ -z "$dir" ]; then
	dir="$(mktemp -d "${TMPDIR:-/tmp}/afora-codex.XXXXXX")"
fi
# Resolved before it is made: the nearest directory that exists, then the rest.
case "$dir" in
/*) there="$dir" ;;
*) there="$PWD/$dir" ;;
esac
rest=""
while [ ! -d "$there" ]; do
	rest="/$(basename "$there")$rest"
	there="$(dirname "$there")"
done
case "$(cd "$there" && pwd -P)$rest/" in
"$repo"/*) fail "$dir is inside the repository: give a directory outside it" ;;
esac
mkdir -p "$dir"
dir="$(cd "$dir" && pwd -P)"
[ -z "$(ls -A "$dir")" ] || fail "$dir is not empty"

(cd "$repo" && bun run build:packages)

(cd "$dir" && bun "$repo/packages/cli/dist/bin.js" init --agent codex --no-install)

# The packages of this checkout, packed as they would be published. The
# overrides keep bun from looking on npm for the versions they name. No script
# of the checkout runs: the build ran, and husky would write its git config.
packs="$dir/.packs"
mkdir "$packs"
for package in . packages/rag packages/codegen packages/mcp packages/hono packages/cli; do
	(cd "$repo/$package" && bun pm pack --destination "$packs" --ignore-scripts --quiet >/dev/null)
done

(cd "$dir" && PACKS="$packs" bun -e '
const fs = require("node:fs");
const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
const names = { core: "core", rag: "rag", codegen: "codegen", mcp: "mcp", hono: "hono", cli: "cli" };
const local = {};
for (const file of fs.readdirSync(process.env.PACKS)) {
	const name = Object.keys(names).find((n) => new RegExp(`^afora-${n}-\\d`).test(file));
	if (name) local[`@afora/${name}`] = `file:${process.env.PACKS}/${file}`;
}
if (Object.keys(local).length !== Object.keys(names).length) {
	throw new Error(`expected ${Object.keys(names).length} packages, packed ${Object.keys(local)}`);
}
manifest.type = "module";
manifest.dependencies = { ...manifest.dependencies, ...local, hono: "^4", typebox: "^1" };
manifest.devDependencies = { ...manifest.devDependencies, typescript: "^5", "@types/bun": "^1" };
manifest.overrides = local;
fs.writeFileSync("package.json", `${JSON.stringify(manifest, null, "\t")}\n`);
')
(cd "$dir" && bun install)

# The entry init wrote starts the published server: start the installed one.
server="$dir/node_modules/@afora/mcp/dist/bin.js"
[ -f "$server" ] || fail "$server was not installed"
(cd "$dir" && SERVER="$server" bun -e '
const fs = require("node:fs");
const path = ".codex/config.toml";
const text = fs.readFileSync(path, "utf8");
const next = text
	.replace(/^command = .*$/m, `command = "bun"`)
	.replace(/^args = .*$/m, `args = ${JSON.stringify([process.env.SERVER, "--project", "."])}`);
if (!next.includes(process.env.SERVER)) throw new Error(`no args line in ${path}`);
fs.writeFileSync(path, next);
')

commit="$(git -C "$repo" rev-parse --short HEAD)"
cat >"$dir/session.md" <<SESSION
## Codex session (#463)

- afora: $commit
- codex --version:
- \`/mcp\` lists \`afora\`:
- Tool calls, in order:
- \`bun run afora:check\` exit code:
- What differed from docs/building-with-an-agent.md ("With Codex"):
SESSION

cat <<STEPS

The project is in $dir

1. codex --version
2. cd $dir && codex, and trust the project when it asks (without that, Codex does not read .codex/config.toml).
3. Type /mcp: the server afora is listed, with its tools (also: codex mcp list).
4. Ask: with afora, notes with a title, created and listed over HTTP
5. Note the tool calls, in order. Record what happened, even when it differs from the docs.
6. bun run afora:check exits 0.
7. Fill $dir/session.md and paste it as a comment on #463.
STEPS
