// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script, console} from "forge-std/Script.sol";
import {MockLendingPosition} from "../src/MockLendingPosition.sol";

/// @notice Deploys MockLendingPosition with a healthy starting position
///         (collateral 1500e18, debt 1000e18 => healthFactor 1.5e18).
///
/// Usage:
///   forge script script/DeployMockLendingPosition.s.sol:DeployMockLendingPosition \
///     --rpc-url $SEPOLIA_RPC_URL --broadcast --verify -vvvv
///
/// Signing is supplied on the command line (--private-key, --ledger,
/// --account/--keystore, or --interactive). No key material is stored in this repo.
contract DeployMockLendingPosition is Script {
    uint256 constant INITIAL_COLLATERAL = 1500e18;
    uint256 constant INITIAL_DEBT = 1000e18;

    function run() external returns (MockLendingPosition position) {
        vm.startBroadcast();
        position = new MockLendingPosition(INITIAL_COLLATERAL, INITIAL_DEBT);
        vm.stopBroadcast();

        console.log("MockLendingPosition deployed at:", address(position));
        console.log("owner:                          ", position.owner());
        console.log("collateral:                     ", position.collateral());
        console.log("debt:                           ", position.debt());
        console.log("healthFactor (1e18):            ", position.healthFactor());
        console.log("DANGER_THRESHOLD (1e18):        ", position.DANGER_THRESHOLD());
    }
}
