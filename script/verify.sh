#!/usr/bin/env bash
# Verify an already-deployed MockLendingPosition on Sepolia Etherscan.
# Usage: ./script/verify.sh 0xYourContractAddress
set -euo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi

ADDR="${1:-${POSITION_ADDRESS:-}}"
: "${ADDR:?usage: ./script/verify.sh <address>  (or set POSITION_ADDRESS in .env)}"
: "${ETHERSCAN_API_KEY:?set ETHERSCAN_API_KEY in .env}"

# Constructor args must match the deploy exactly: collateral 1500e18, debt 1000e18.
ARGS=$(cast abi-encode "constructor(uint256,uint256)" 1500000000000000000000 1000000000000000000000)

forge verify-contract "$ADDR" \
  src/MockLendingPosition.sol:MockLendingPosition \
  --chain sepolia \
  --constructor-args "$ARGS" \
  --etherscan-api-key "$ETHERSCAN_API_KEY" \
  --watch

echo "Verified: https://sepolia.etherscan.io/address/$ADDR#code"
