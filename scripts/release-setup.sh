#!/usr/bin/env bash
# Prepares npm so that .github/workflows/release.yml publishes on its own when a
# pull request that bumps the version is merged to main (and the Next on every
# push to dev, and the patches of release/<YY>.<minor>):
#
#   1. logs in to npm (the trust commands need a login with 2FA, not a token);
#   2. publishes by hand, without provenance, the packages that do not exist on
#      npm yet, since npm cannot publish a new package through OIDC;
#   3. registers the Release workflow as the trusted publisher of every package;
#   4. runs the Release workflow on main, which publishes what is missing with
#      provenance and creates the tag and the GitHub release.
#
# Each step skips what is already done, so the script can be run again, for
# instance after adding a new package under packages/.
#
#   bash scripts/release-setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

REPO=afora-framework/core
WORKFLOW=release.yml
ENVIRONMENT=npm
# core first, then the packages that depend on it: rag before what takes it (mcp,
# embed-local, vector-sqlite), mcp and cli after codegen, create-afora after cli
DIRS=(. packages/rag packages/codegen packages/mcp packages/hono packages/fastify packages/express packages/elysia packages/ws packages/drizzle packages/dynamodb packages/otel packages/mvc packages/cli packages/payments packages/store packages/content packages/mail packages/notifications packages/storage packages/sqs packages/cache packages/ai packages/embed-local packages/vector-sqlite packages/lambda packages/workers packages/create-afora)

# npm trust needs npm >= 11.10; the npm of the local Node may be older. An exact
# version, not a range: this npm logs in and publishes, so a new release of it
# is not picked up without a change here.
NPM_VERSION=11.21.2
npm_() { npx -y "npm@$NPM_VERSION" "$@"; }
name_of() { node -p "require('./$1/package.json').name"; }
confirm() {
	local answer
	read -r -p "$1 [y/N] " answer
	[[ "$answer" == [yY]* ]]
}

VERSION="$(node -p 'require("./package.json").version')"
# the dist-tags of the channels (VERSIONING.md, scripts/release-channel.ts); a
# patch of a maintenance line behind latest is not published from here
case "$VERSION" in
*-alpha.*) DIST_TAG=next ;;
*-beta.*) DIST_TAG=beta ;;
*-rc.*) DIST_TAG=rc ;;
*) DIST_TAG=latest ;;
esac

echo "==> npm login"
if ! npm_ whoami >/dev/null 2>&1; then
	npm_ login
fi
echo "logged in as $(npm_ whoami)"

echo "==> first publish of the packages that are not on npm"
missing=()
for dir in "${DIRS[@]}"; do
	name="$(name_of "$dir")"
	if npm_ view "$name" name >/dev/null 2>&1; then
		echo "$name exists"
	else
		echo "$name is not on npm yet"
		missing+=("$dir")
	fi
done

if ((${#missing[@]})); then
	git fetch -q origin main
	if [[ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" || -n "$(git status --porcelain --untracked-files=no)" ]]; then
		echo "warning: the working tree is not a clean origin/main; these packages will be published from it"
		confirm "Publish anyway?" || exit 1
	fi

	bun install --frozen-lockfile
	bun run build:packages

	# npm does not rewrite the workspace: protocol, so pin the real version in
	# every package, as release.yml does, and put the manifests back afterwards
	backup="$(mktemp -d)"
	for dir in packages/*/; do
		mkdir -p "$backup/$dir" && cp "$dir/package.json" "$backup/$dir/package.json"
	done
	trap 'for dir in packages/*/; do cp "$backup/$dir/package.json" "$dir/package.json"; done; rm -rf "$backup"' EXIT
	bun scripts/release-channel.ts pin-workspace "$VERSION"

	# a new package is published from one login: the other owners are added by
	# hand, or the next stable version is refused (scripts/publishers.ts). Each
	# line is printed as soon as its package is out, so a later failure keeps it
	me="$(npm_ whoami)"
	others="$(bun scripts/publishers.ts --list | grep -vx "$me" || true)"
	if [[ -z "$others" ]]; then
		echo "scripts/publishers.ts names no second npm owner yet (GOVERNANCE.md, Continuity)"
	fi

	for dir in "${missing[@]}"; do
		echo "publishing $(name_of "$dir")@$VERSION"
		# provenance only works inside CI
		(cd "$dir" && npm_ publish --provenance=false --tag "$DIST_TAG")
		for user in $others; do
			echo "==> then run: npm owner add $user $(name_of "$dir")"
		done
	done
fi

echo "==> trusted publisher: $REPO, $WORKFLOW, environment $ENVIRONMENT"
# The trust commands ask for 2FA (a code or the browser), so they run attached to
# the terminal; --json would turn that prompt into an EOTP error.
trust() {
	npm_ trust github "$1" \
		--file "$WORKFLOW" \
		--repo "$REPO" \
		--env "$ENVIRONMENT" \
		--allow-publish \
		--yes
}
for dir in "${DIRS[@]}"; do
	name="$(name_of "$dir")"
	echo "--- $name"
	trust "$name" && continue

	# npm keeps a single configuration per package: the usual cause of a failure
	# here (E409) is one that already exists, often the very same one
	echo "could not register $name; its current trusted publisher:"
	current="$(npm_ trust list "$name" | tee /dev/stderr || true)"
	if grep -qx "file: $WORKFLOW" <<<"$current" &&
		grep -qx "repository: $REPO" <<<"$current" &&
		grep -qx "environment: $ENVIRONMENT" <<<"$current" &&
		grep -qE '^permissions: (.*, )?publish(,|$)' <<<"$current"; then
		echo "$name is already configured"
		continue
	fi
	if confirm "If it is not $REPO / $WORKFLOW / $ENVIRONMENT with publish allowed, revoke it and register again?"; then
		read -r -p "id to revoke: " id
		npm_ trust revoke "$name" --id="$id"
		trust "$name"
	fi
done

echo "==> Release workflow"
if git ls-remote --exit-code --tags origin "refs/tags/v$VERSION" >/dev/null; then
	echo "v$VERSION is already released; the next version bump merged to main publishes on its own"
	exit 0
fi

started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
gh workflow run "$WORKFLOW" --repo "$REPO" --ref main
run_id=""
for _ in $(seq 1 20); do
	run_id="$(gh run list --repo "$REPO" --workflow "$WORKFLOW" --event workflow_dispatch --limit 1 \
		--json databaseId,createdAt --jq ".[] | select(.createdAt >= \"$started\") | .databaseId")"
	[[ -n "$run_id" ]] && break
	sleep 3
done
if [[ -z "$run_id" ]]; then
	echo "the run did not show up; follow it with: gh run list --workflow $WORKFLOW"
	exit 1
fi
gh run watch "$run_id" --repo "$REPO" --exit-status
echo "v$VERSION released: https://github.com/$REPO/releases/tag/v$VERSION"
