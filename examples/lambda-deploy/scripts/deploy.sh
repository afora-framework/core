#!/usr/bin/env bash
# Builds the function and deploys the stack (examples/lambda-deploy/README.md).
#   RECORD_EVENTS=1            log each event (credentials redacted); default 0
#   ALB_MULTI_VALUE_HEADERS    true (default) or false
#   STACK                      the stack name; default afora-lambda-example
#   VPC_ID, SUBNET_IDS         the VPC and comma-separated public subnets of the
#                              ALB; default the default VPC and its default subnets
set -euo pipefail
cd "$(dirname "$0")/.."

STACK="${STACK:-afora-lambda-example}"
RECORD_EVENTS="${RECORD_EVENTS:-0}"
ALB_MULTI_VALUE_HEADERS="${ALB_MULTI_VALUE_HEADERS:-true}"

bun run build

VPC="${VPC_ID:-$(aws ec2 describe-vpcs --filters Name=is-default,Values=true \
  --query 'Vpcs[0].VpcId' --output text)}"
if [ -z "$VPC" ] || [ "$VPC" = "None" ]; then
  echo "No default VPC in this region: set VPC_ID and SUBNET_IDS." >&2
  exit 1
fi
SUBNETS="${SUBNET_IDS:-$(aws ec2 describe-subnets \
  --filters Name=vpc-id,Values="$VPC" Name=default-for-az,Values=true \
  --query 'Subnets[].SubnetId' --output text | tr '\t' ',')}"
if [ -z "$SUBNETS" ]; then
  echo "No default subnets in $VPC: set SUBNET_IDS." >&2
  exit 1
fi

sam deploy --template-file template.yaml --stack-name "$STACK" \
  --resolve-s3 --capabilities CAPABILITY_IAM --no-confirm-changeset \
  --parameter-overrides VpcId="$VPC" SubnetIds="$SUBNETS" \
  RecordEvents="$RECORD_EVENTS" AlbMultiValueHeaders="$ALB_MULTI_VALUE_HEADERS"
