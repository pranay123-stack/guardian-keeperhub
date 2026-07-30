#!/usr/bin/env bash
# Move Sepolia ETH from the deployer keystore to the KeeperHub org wallet.
#
# The org wallet (Turnkey-backed, non-custodial) is what signs addCollateral, and it
# is a different account from the deployer — funding one does nothing for the other.
# Public faucets rate-limit to one drip per day, so topping up from the deployer is
# usually faster than waiting.
#
# Usage: ./script/fund-org-wallet.sh [amount]     (default 0.02ether)
set -euo pipefail

cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi

: "${SEPOLIA_RPC_URL:?set SEPOLIA_RPC_URL in .env}"
: "${DEPLOYER_ACCOUNT:=guardian-deployer}"

ORG_WALLET="${KEEPERHUB_ORG_WALLET:-0xB68385296fb45ae10Ff51138331C1e5339D27b18}"
AMOUNT="${1:-0.02ether}"

DEPLOYER=$(cast wallet address --account "$DEPLOYER_ACCOUNT")

echo "from   : $DEPLOYER (deployer)"
echo "to     : $ORG_WALLET (KeeperHub org wallet)"
echo "amount : $AMOUNT"
echo "before : $(cast balance "$ORG_WALLET" --rpc-url "$SEPOLIA_RPC_URL" --ether) ETH"
echo

cast send "$ORG_WALLET" \
  --value "$AMOUNT" \
  --account "$DEPLOYER_ACCOUNT" \
  --rpc-url "$SEPOLIA_RPC_URL" \
  >/dev/null

echo "after  : $(cast balance "$ORG_WALLET" --rpc-url "$SEPOLIA_RPC_URL" --ether) ETH"
echo "deployer remaining: $(cast balance "$DEPLOYER" --rpc-url "$SEPOLIA_RPC_URL" --ether) ETH"
