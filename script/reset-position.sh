#!/usr/bin/env bash
# Reset the position to the known-safe demo baseline (1500e18 / 1000e18 => hf 1.5e18).
#
# Owner-only, so it needs the deployer keystore password. Run this between demo
# video takes; the Guardian workflow needs no changes.
#
# Usage: ./script/reset-position.sh
set -euo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi

: "${SEPOLIA_RPC_URL:?set SEPOLIA_RPC_URL in .env}"
: "${POSITION_ADDRESS:?set POSITION_ADDRESS in .env}"
: "${DEPLOYER_ACCOUNT:=guardian-deployer}"

COLLATERAL=1500000000000000000000   # 1500e18
DEBT=1000000000000000000000         # 1000e18

hf () { cast call "$POSITION_ADDRESS" 'healthFactor()(uint256)' --rpc-url "$SEPOLIA_RPC_URL"; }

echo "before: healthFactor=$(hf)"

cast send "$POSITION_ADDRESS" 'resetPosition(uint256,uint256)' "$COLLATERAL" "$DEBT" \
  --account "$DEPLOYER_ACCOUNT" \
  --rpc-url "$SEPOLIA_RPC_URL" \
  >/dev/null

echo "after : healthFactor=$(hf)   (1500000000000000000 = 1.5e18, safe)"
