#!/usr/bin/env bash
# usage: live-gate.sh report|pix
#
# The gate of .github/workflows/adapters-live.yml. It reads only booleans,
# HAS_<NAME>=true for each secret that is set, never a value.
#   report: writes stripe=<bool> and pix=<bool> to $GITHUB_OUTPUT and one line
#           per service to $GITHUB_STEP_SUMMARY. pix is true when any PIX_*
#           secret is set. It never fails.
#   pix:    fails when API Pix is half set up, naming the missing secrets.
set -euo pipefail

has() {
	local name="HAS_$1"
	[ "${!name:-}" = "true" ]
}

missing=""
found=0
for name in PIX_BASE_URL PIX_CLIENT_ID PIX_CLIENT_SECRET PIX_KEY PIX_CERT PIX_CERT_KEY; do
	if has "$name"; then found=1; else missing="$missing $name"; fi
done

case "${1:-}" in
report)
	if has STRIPE_SECRET_KEY; then
		stripe=true
		echo "Stripe: run" >>"$GITHUB_STEP_SUMMARY"
	else
		stripe=false
		echo "Stripe: not run, STRIPE_SECRET_KEY is not set" >>"$GITHUB_STEP_SUMMARY"
	fi
	pix=true
	if [ "$found" = 0 ]; then
		pix=false
		echo "API Pix: not run, no PIX_* secret is set" >>"$GITHUB_STEP_SUMMARY"
	elif [ -n "$missing" ]; then
		echo "API Pix: fails, not set:$missing" >>"$GITHUB_STEP_SUMMARY"
	else
		echo "API Pix: run" >>"$GITHUB_STEP_SUMMARY"
	fi
	printf 'stripe=%s\npix=%s\n' "$stripe" "$pix" >>"$GITHUB_OUTPUT"
	;;
pix)
	if [ -n "$missing" ]; then
		echo "::error::API Pix is half set up. Not set:$missing"
		exit 1
	fi
	;;
*)
	echo "usage: live-gate.sh report|pix" >&2
	exit 2
	;;
esac
