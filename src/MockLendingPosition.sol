// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title MockLendingPosition
/// @notice A minimal, self-contained lending position for demoing an
///         autonomous liquidation-protection agent (Guardian) on Sepolia.
///         The owner can drive the position toward liquidation on demand,
///         and Guardian calls addCollateral() to rescue it.
contract MockLendingPosition {
    address public owner;

    // All values scaled by 1e18. healthFactor = collateral / debt.
    uint256 public collateral;   // e.g. 1500e18
    uint256 public debt;         // e.g. 1000e18

    // Below this, Guardian should act. Below 1e18 the position is liquidatable.
    uint256 public constant DANGER_THRESHOLD = 1.2e18;
    uint256 public constant LIQUIDATION_THRESHOLD = 1e18;

    event CollateralAdded(address indexed by, uint256 amount, uint256 newHealthFactor);
    event DebtIncreased(uint256 amount, uint256 newHealthFactor);      // demo helper
    event Liquidated(uint256 collateralSeized);
    event HealthCritical(uint256 healthFactor);                        // event trigger hook

    constructor(uint256 _collateral, uint256 _debt) {
        require(_debt > 0, "debt must be > 0");
        owner = msg.sender;
        collateral = _collateral;
        debt = _debt;
    }

    /// @notice Readable health metric. Guardian polls this (web3/read-contract).
    function healthFactor() public view returns (uint256) {
        if (debt == 0) return type(uint256).max;
        return (collateral * 1e18) / debt;
    }

    function isInDanger() external view returns (bool) {
        return healthFactor() < DANGER_THRESHOLD;
    }

    /// @notice THE PROTECTIVE ACTION. Guardian calls this (web3/write-contract)
    ///         when healthFactor drops below DANGER_THRESHOLD. This is the
    ///         transaction that must land onchain through KeeperHub.
    function addCollateral(uint256 amount) external {
        require(amount > 0, "amount must be > 0");
        collateral += amount;
        emit CollateralAdded(msg.sender, amount, healthFactor());
    }

    // ---- Demo control helpers (owner only) ----

    /// @notice Push the position toward liquidation on demand for the demo.
    function increaseDebt(uint256 amount) external {
        require(msg.sender == owner, "only owner");
        debt += amount;
        uint256 hf = healthFactor();
        emit DebtIncreased(amount, hf);
        if (hf < DANGER_THRESHOLD) emit HealthCritical(hf);
    }

    /// @notice Reset to a known-safe state between demo takes.
    function resetPosition(uint256 _collateral, uint256 _debt) external {
        require(msg.sender == owner, "only owner");
        require(_debt > 0, "debt must be > 0");
        collateral = _collateral;
        debt = _debt;
    }
}
