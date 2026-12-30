#!/usr/bin/env bash
# usage: mailpit-ca.sh <port> <starttls|tls> <VARIABLE>
#
# Mailpit makes a new certificate each time it starts: reads it from the server
# on localhost:<port> and puts VARIABLE=<file of the certificate> in
# $GITHUB_ENV, for a kit to trust. Fails when no certificate is read in 30 s.
set -euo pipefail

port="$1"
mode="$2"
variable="$3"
file="${RUNNER_TEMP:?}/mailpit-$port.pem"
upgrade=()
if [ "$mode" = starttls ]; then upgrade=(-starttls smtp); fi

for attempt in $(seq 1 30); do
	if openssl s_client ${upgrade[@]+"${upgrade[@]}"} -connect "localhost:$port" \
		-servername localhost </dev/null 2>/dev/null |
		openssl x509 >"$file" 2>/dev/null; then
		break
	fi
	sleep 1
done
openssl x509 -in "$file" -noout -subject
echo "$variable=$file" >>"${GITHUB_ENV:?}"
