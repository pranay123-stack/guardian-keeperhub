#!/usr/bin/env bash
# Phase 0 — deploy MockLendingPosition to Sepolia (collateral 1500e18, debt 1000e18).
#
# Signing uses an encrypted Foundry keystore account, so the private key is only
# ever decrypted in-memory by forge after you type the password interactively.
#
#   one-time:  cast wallet new ~/.foundry/keystores guardian-deployer
#   then:      ./script/deploy.sh
#
# You will be prompted for the keystore password twice: once to derive the
# deployer address for the balance precheck, once by forge to sign.
set -euo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then
  set -a; . ./.env; set +a
else
  echo "WARN: no .env found — relying on already-exported env vars." >&2
fi

: "${SEPOLIA_RPC_URL:?set SEPOLIA_RPC_URL in .env}"
: "${DEPLOYER_ACCOUNT:=guardian-deployer}"

DEPLOYER=$(cast wallet address --account "$DEPLOYER_ACCOUNT")
BALANCE=$(cast balance "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL")

echo "deployer : $DEPLOYER"
echo "balance  : $(cast from-wei "$BALANCE") ETH (Sepolia)"

if [ "$BALANCE" = "0" ]; then
  echo "ERROR: deployer has no Sepolia ETH. Fund it, e.g. https://sepoliafaucet.com" >&2
  exit 1
fi

VERIFY_ARGS=()
if [ -n "${ETHERSCAN_API_KEY:-}" ]; then
  VERIFY_ARGS=(--verify --etherscan-api-key "$ETHERSCAN_API_KEY")
else
  echo "WARN: ETHERSCAN_API_KEY unset — deploying without source verification."
  echo "      Verify later with: ./script/verify.sh <address>"
fi

forge script script/DeployMockLendingPosition.s.sol:DeployMockLendingPosition \
  --rpc-url "$SEPOLIA_RPC_URL" \
  --chain sepolia \
  --account "$DEPLOYER_ACCOUNT" \
  --sender "$DEPLOYER" \
  --broadcast \
  "${VERIFY_ARGS[@]}" \
  -vvvv

ADDR=$(jq -r '.transactions[0].contractAddress' \
  broadcast/DeployMockLendingPosition.s.sol/11155111/run-latest.json)

echo
echo "=============================================="
echo "MockLendingPosition: $ADDR"
echo "Etherscan:           https://sepolia.etherscan.io/address/$ADDR"
echo "=============================================="
echo "Add to .env:  POSITION_ADDRESS=$ADDR"
