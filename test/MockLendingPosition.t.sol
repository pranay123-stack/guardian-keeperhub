// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {MockLendingPosition} from "../src/MockLendingPosition.sol";

contract MockLendingPositionTest is Test {
    MockLendingPosition position;
    address guardian = address(0x60A12D); // stands in for the KeeperHub org wallet
    address stranger = address(0xBEEF);

    event CollateralAdded(address indexed by, uint256 amount, uint256 newHealthFactor);
    event DebtIncreased(uint256 amount, uint256 newHealthFactor);
    event HealthCritical(uint256 healthFactor);

    function setUp() public {
        position = new MockLendingPosition(1500e18, 1000e18);
    }

    function test_InitialStateIsHealthy() public view {
        assertEq(position.owner(), address(this));
        assertEq(position.collateral(), 1500e18);
        assertEq(position.debt(), 1000e18);
        assertEq(position.healthFactor(), 1.5e18);
        assertFalse(position.isInDanger());
    }

    function test_ConstructorRejectsZeroDebt() public {
        vm.expectRevert("debt must be > 0");
        new MockLendingPosition(1500e18, 0);
    }

    /// The exact demo path: increaseDebt(400e18) drops HF to 1500/1400 ~= 1.0714e18.
    function test_DemoPath_IncreaseDebtEntersDanger() public {
        vm.expectEmit(true, true, true, true);
        emit DebtIncreased(400e18, 1071428571428571428);
        vm.expectEmit(true, true, true, true);
        emit HealthCritical(1071428571428571428);
        position.increaseDebt(400e18);

        assertEq(position.debt(), 1400e18);
        assertEq(position.healthFactor(), 1071428571428571428);
        assertTrue(position.isInDanger());
        assertLt(position.healthFactor(), position.DANGER_THRESHOLD());
    }

    /// The exact rescue path: Guardian adds 700e18 => 2200/1400 ~= 1.571e18, back above 1.2.
    function test_DemoPath_GuardianRescueRestoresHealth() public {
        position.increaseDebt(400e18);

        vm.prank(guardian);
        position.addCollateral(700e18);

        assertEq(position.collateral(), 2200e18);
        assertEq(position.healthFactor(), 1571428571428571428);
        assertFalse(position.isInDanger());
        assertGt(position.healthFactor(), position.DANGER_THRESHOLD());
    }

    function test_AddCollateralIsPermissionless() public {
        // Guardian's org wallet is not the owner, so this must not be gated.
        vm.prank(stranger);
        position.addCollateral(1e18);
        assertEq(position.collateral(), 1501e18);
    }

    function test_AddCollateralRejectsZero() public {
        vm.expectRevert("amount must be > 0");
        position.addCollateral(0);
    }

    function test_IncreaseDebtDoesNotEmitCriticalWhileSafe() public {
        // 1500/1100 ~= 1.36e18, still above the 1.2 danger threshold.
        position.increaseDebt(100e18);
        assertFalse(position.isInDanger());
    }

    function test_OnlyOwnerCanIncreaseDebt() public {
        vm.prank(stranger);
        vm.expectRevert("only owner");
        position.increaseDebt(1e18);
    }

    function test_OnlyOwnerCanReset() public {
        vm.prank(stranger);
        vm.expectRevert("only owner");
        position.resetPosition(1500e18, 1000e18);
    }

    function test_ResetPositionRestoresDemoBaseline() public {
        position.increaseDebt(400e18);
        position.addCollateral(700e18);
        position.resetPosition(1500e18, 1000e18);
        assertEq(position.healthFactor(), 1.5e18);
        assertFalse(position.isInDanger());
    }

    function test_ResetRejectsZeroDebt() public {
        vm.expectRevert("debt must be > 0");
        position.resetPosition(1500e18, 0);
    }

    function test_LiquidatableBelowOne() public {
        position.increaseDebt(1000e18); // 1500/2000 = 0.75e18
        assertLt(position.healthFactor(), position.LIQUIDATION_THRESHOLD());
    }

    function testFuzz_AddCollateralNeverLowersHealth(uint96 amount) public {
        vm.assume(amount > 0);
        uint256 before = position.healthFactor();
        position.addCollateral(amount);
        assertGe(position.healthFactor(), before);
    }

    function testFuzz_HealthFactorMatchesFormula(uint96 collateral, uint96 debt) public {
        vm.assume(debt > 0);
        MockLendingPosition p = new MockLendingPosition(collateral, debt);
        assertEq(p.healthFactor(), (uint256(collateral) * 1e18) / uint256(debt));
    }
}
