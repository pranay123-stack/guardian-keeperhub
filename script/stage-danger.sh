#!/usr/bin/env bash
# Push the position into the danger zone so Guardian has something to rescue.
#
# increaseDebt() is owner-only and the owner is the deployer keystore, so this must
# be run by a human with the keystore password. Guardian's org wallet deliberately
# cannot do this — it can only call the permissionless addCollateral().
#
#   1500e18 collateral / 1400e18 debt => healthFactor 1.0714e18, below 1.2e18.
#
# Usage: ./script/stage-danger.sh [debtIncrease]     (default 400e18)
set -euo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi

: "${SEPOLIA_RPC_URL:?set SEPOLIA_RPC_URL in .env}"
: "${POSITION_ADDRESS:?set POSITION_ADDRESS in .env}"
: "${DEPLOYER_ACCOUNT:=guardian-deployer}"

AMOUNT="${1:-400000000000000000000}"   # 400e18

hf () { cast call "$POSITION_ADDRESS" 'healthFactor()(uint256)' --rpc-url "$SEPOLIA_RPC_URL"; }
danger () { cast call "$POSITION_ADDRESS" 'isInDanger()(bool)' --rpc-url "$SEPOLIA_RPC_URL"; }

echo "position    : $POSITION_ADDRESS"
echo "before      : healthFactor=$(hf) isInDanger=$(danger)"
echo "increaseDebt: $AMOUNT"
echo

cast send "$POSITION_ADDRESS" 'increaseDebt(uint256)' "$AMOUNT" \
  --account "$DEPLOYER_ACCOUNT" \
  --rpc-url "$SEPOLIA_RPC_URL" \
  >/dev/null

echo "after       : healthFactor=$(hf) isInDanger=$(danger)"
echo
echo "Position is now in danger. Guardian's condition (< 1.2e18) will evaluate true."
