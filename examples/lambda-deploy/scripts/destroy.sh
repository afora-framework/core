#!/usr/bin/env bash
# Deletes the stack, then the log group of the function if an invocation
# during the deletion made it again (examples/lambda-deploy/README.md).
#   STACK   the stack name; default afora-lambda-example
set -euo pipefail

STACK="${STACK:-afora-lambda-example}"

FUNCTION="$(aws cloudformation describe-stack-resource --stack-name "$STACK" \
  --logical-resource-id AppFunction \
  --query 'StackResourceDetail.PhysicalResourceId' --output text 2>/dev/null || true)"

sam delete --stack-name "$STACK" --no-prompts

if [ -n "$FUNCTION" ] && [ "$FUNCTION" != "None" ]; then
  GROUP="/aws/lambda/$FUNCTION"
  if [ "$(aws logs describe-log-groups --log-group-name-prefix "$GROUP" \
    --query "length(logGroups[?logGroupName=='$GROUP'])" --output text)" != "0" ]; then
    aws logs delete-log-group --log-group-name "$GROUP"
    echo "Deleted the log group $GROUP."
  fi
fi
