// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

import {CoinbaseSmartWallet} from "smart-wallet/CoinbaseSmartWallet.sol";

/// Klyro's rules on top of Coinbase Smart Wallet v1.1: emergency lock, spending limits, an address
/// allowlist and guardian recovery. An existing wallet moves to it with `upgradeToAndCall`, so its
/// address, owners and money stay where they are.
///
/// NOT AUDITED, NOT DEPLOYED, and the 2026-12-15 changes (recovery proposals, guardians cleared on recovery,
/// announced upgrades) were written without compiling: build and run wallet-test.cjs before anything else.
/// See README.md.
///
/// Trust: an owner passkey can change the rules and upgrade the wallet, as on Stellar. The rules stop
/// mistakes, a locked (stolen) wallet and off-wallet signatures; they do not bind a passkey's holder
/// who is free to change them.
contract KlyroSmartWallet is CoinbaseSmartWallet {
    struct Limit {
        uint128 perTransfer; // 0 = none
        uint128 daily; // 0 = none
        uint128 spent;
        uint64 day;
    }

    /// @custom:storage-location erc7201:klyro.storage.Rules
    struct Rules {
        bool locked;
        bool allowlistOn;
        uint32 limits; // tokens with a limit
        uint32 epoch; // bumped to void every approval of the current recovery
        uint32 threshold;
        uint32 delay;
        uint32 approvals;
        uint64 readyAt;
        bytes32 x; // proposed new passkey
        bytes32 y;
        address[] guardians;
        mapping(address => Limit) limit;
        mapping(address => bool) allowed;
        mapping(uint32 => mapping(address => bool)) approved;
        // Added after the first layout: appended, so nothing above moves.
        uint64 proposedAt; // when the pending recovery key was first proposed
        address pendingImpl; // an announced upgrade
        uint64 upgradeAt; // when it may run
    }

    // keccak256(abi.encode(uint256(keccak256("klyro.storage.Rules")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private immutable SLOT = keccak256(abi.encode(uint256(keccak256("klyro.storage.Rules")) - 1)) & ~bytes32(uint256(0xff));

    /// The native coin in limits.
    address private constant NATIVE = address(0);
    uint256 private constant MAX_GUARDIANS = 7;
    uint256 private constant MIN_DELAY = 10 minutes;
    uint256 private constant MAX_DELAY = 30 days;
    /// A proposed recovery key that has not reached its threshold can be replaced after this long.
    uint256 private constant PROPOSAL_TTL = 7 days;
    /// How long an announced upgrade waits: time for an owner, a guardian or an alert to stop a phished signature.
    uint256 private constant UPGRADE_DELAY = 1 days;

    error Locked();
    error OverLimit(address token);
    error NotAllowed(address to);
    error UnsupportedCall(address token);
    error BadConfig();
    error NotGuardian();
    error NotReady();
    error UpgradeNotAnnounced();

    event LockChanged(bool locked, address by);
    event RecoveryProposed(bytes32 x, bytes32 y, uint64 readyAt);
    event RecoveryCancelled();
    event Recovered(bytes32 x, bytes32 y);
    event UpgradeAnnounced(address implementation, uint64 readyAt);
    event UpgradeCancelled(address by);

    modifier onlySelf() {
        if (msg.sender != address(this)) revert Unauthorized();
        _;
    }

    function _rules() private view returns (Rules storage $) {
        bytes32 slot = SLOT;
        assembly ("memory-safe") {
            $.slot := slot
        }
    }

    /* ---------------------------------------------------------- spending */

    function execute(address target, uint256 value, bytes calldata data) external payable override onlyEntryPointOrOwner {
        _check(target, value, data);
        _call(target, value, data);
    }

    function executeBatch(Call[] calldata calls) external payable override onlyEntryPointOrOwner {
        // Checked one at a time, so a rule changed earlier in the batch applies to what follows.
        for (uint256 i; i < calls.length; i++) {
            _check(calls[i].target, calls[i].value, calls[i].data);
            _call(calls[i].target, calls[i].value, calls[i].data);
        }
    }

    /// Owner changes and upgrades replayed across chains stop while locked.
    function executeWithoutChainIdValidation(bytes[] calldata calls) external payable override onlyEntryPoint {
        if (_rules().locked) revert Locked();
        for (uint256 i; i < calls.length; i++) {
            bytes4 selector = bytes4(calls[i]);
            if (!canSkipChainIdValidation(selector)) revert SelectorNotAllowed(selector);
            _call(address(this), 0, calls[i]);
        }
    }

    /// Signatures used off the wallet (USDC permit, Permit2) would move money past every rule, so
    /// they are refused while any rule is on.
    function isValidSignature(bytes32 hash, bytes calldata signature) public view override returns (bytes4) {
        Rules storage $ = _rules();
        if ($.locked || $.allowlistOn || $.limits != 0) return 0xffffffff;
        return super.isValidSignature(hash, signature);
    }

    function _check(address target, uint256 value, bytes calldata data) private {
        Rules storage $ = _rules();
        if (target == address(this)) {
            // While locked the only thing the wallet does to itself is unlock.
            if ($.locked && (value != 0 || bytes4(data) != this.unlock.selector)) revert Locked();
            return;
        }
        if ($.locked) revert Locked();
        if (value != 0) _spend($, NATIVE, value);

        // Who receives, and how much of `target`'s token, for the calls that move or release a token.
        address to = target;
        uint256 amount;
        bool token;
        bytes4 s = data.length >= 4 ? bytes4(data) : bytes4(0);
        if (data.length == 68 && (s == 0xa9059cbb || s == 0x095ea7b3 || s == 0x39509351)) {
            // transfer, approve, increaseAllowance
            (to, amount) = abi.decode(data[4:], (address, uint256));
            token = true;
        } else if (data.length == 100 && s == 0x23b872dd) {
            // transferFrom
            (, to, amount) = abi.decode(data[4:], (address, address, uint256));
            token = true;
        }
        if (token) _spend($, target, amount);
        else if ($.limit[target].perTransfer != 0 || $.limit[target].daily != 0) revert UnsupportedCall(target);

        if ($.allowlistOn) {
            if (!$.allowed[to]) revert NotAllowed(to);
            // Plain coin sent along with a token call goes to the token contract.
            if (value != 0 && !$.allowed[target]) revert NotAllowed(target);
        }
    }

    function _spend(Rules storage $, address asset, uint256 amount) private {
        Limit storage l = $.limit[asset];
        if (l.perTransfer != 0 && amount > l.perTransfer) revert OverLimit(asset);
        if (l.daily == 0) return;
        uint64 today = uint64(block.timestamp / 1 days);
        uint256 spent = (l.day == today ? l.spent : 0) + amount;
        if (spent > l.daily) revert OverLimit(asset);
        l.spent = uint128(spent);
        l.day = today;
    }

    /* ------------------------------------------------------------- rules */

    function lock() external onlySelf {
        _rules().locked = true;
        emit LockChanged(true, msg.sender);
    }

    /// A guardian can lock; only an owner unlocks.
    function guardianLock() external {
        _requireGuardian();
        _rules().locked = true;
        emit LockChanged(true, msg.sender);
    }

    function unlock() external onlySelf {
        _rules().locked = false;
        emit LockChanged(false, msg.sender);
    }

    /// `asset` is a token, or 0 for the native coin. Both zero removes the limit.
    function setLimit(address asset, uint128 perTransfer, uint128 daily) external onlySelf {
        if (asset == address(this)) revert BadConfig();
        Rules storage $ = _rules();
        Limit storage l = $.limit[asset];
        bool had = l.perTransfer != 0 || l.daily != 0;
        bool has = perTransfer != 0 || daily != 0;
        if (has && !had) $.limits++;
        if (!has && had) $.limits--;
        // What was spent today still counts against a new daily limit.
        l.perTransfer = perTransfer;
        l.daily = daily;
    }

    function setAllowlist(bool on) external onlySelf {
        _rules().allowlistOn = on;
    }

    function setAllowed(address to, bool ok) external onlySelf {
        _rules().allowed[to] = ok;
    }

    /* ---------------------------------------------------------- recovery */

    /// `guardians` in ascending order (so none repeats). An empty list turns recovery off.
    function setRecovery(address[] calldata guardians, uint32 threshold, uint32 delay) external onlySelf {
        if (guardians.length == 0) {
            if (threshold != 0) revert BadConfig();
        } else if (guardians.length > MAX_GUARDIANS || threshold == 0 || threshold > guardians.length || delay < MIN_DELAY || delay > MAX_DELAY) {
            revert BadConfig();
        }
        address last;
        for (uint256 i; i < guardians.length; i++) {
            if (guardians[i] <= last || guardians[i] == address(this)) revert BadConfig();
            last = guardians[i];
        }
        Rules storage $ = _rules();
        $.guardians = guardians;
        $.threshold = threshold;
        $.delay = delay;
        _clearRecovery($);
    }

    /// Approving a different key from the pending one starts over.
    function approveRecovery(bytes32 x, bytes32 y) external {
        _requireGuardian();
        Rules storage $ = _rules();
        if (x != $.x || y != $.y) {
            // Once enough guardians agreed, one of them alone cannot restart the wait.
            if ($.readyAt != 0) revert NotReady();
            // Before that, a different key cannot wipe the approvals already given: the others approve the
            // pending key, or an owner cancels it, or it goes stale after PROPOSAL_TTL.
            if ($.approvals != 0 && block.timestamp < uint256($.proposedAt) + PROPOSAL_TTL) revert NotReady();
            _clearRecovery($);
            $.x = x;
            $.y = y;
            $.proposedAt = uint64(block.timestamp);
        }
        if ($.approved[$.epoch][msg.sender]) return;
        $.approved[$.epoch][msg.sender] = true;
        if (++$.approvals == $.threshold) {
            $.readyAt = uint64(block.timestamp) + $.delay;
            emit RecoveryProposed(x, y, $.readyAt);
        }
    }

    function cancelRecovery() external onlySelf {
        _clearRecovery(_rules());
        emit RecoveryCancelled();
    }

    /// Anyone may finish it after the wait. The new passkey replaces every owner and unlocks the wallet.
    function executeRecovery() external {
        Rules storage $ = _rules();
        if ($.readyAt == 0 || block.timestamp < $.readyAt) revert NotReady();
        (bytes32 x, bytes32 y) = ($.x, $.y);
        _clearRecovery($);
        $.locked = false;
        // The guardians that were trusted before the recovery are not trusted after it: the recovered owner
        // sets recovery up again. Limits and the allowlist stay, so a recovered wallet is not less protected.
        delete $.guardians;
        $.threshold = 0;
        $.delay = 0;

        bytes memory key = abi.encode(x, y);
        uint256 next = nextOwnerIndex();
        if (!isOwnerBytes(key)) this.addOwnerPublicKey(x, y);
        for (uint256 i; i < next; i++) {
            bytes memory owner = ownerAtIndex(i);
            if (owner.length != 0 && keccak256(owner) != keccak256(key)) this.removeOwnerAtIndex(i, owner);
        }
        emit Recovered(x, y);
    }

    function _clearRecovery(Rules storage $) private {
        $.epoch++;
        $.approvals = 0;
        $.readyAt = 0;
        $.x = 0;
        $.y = 0;
        $.proposedAt = 0;
    }

    function _requireGuardian() private view {
        address[] storage g = _rules().guardians;
        for (uint256 i; i < g.length; i++) {
            if (g[i] == msg.sender) return;
        }
        revert NotGuardian();
    }

    /* ----------------------------------------------------------- upgrades */

    /// Announces an upgrade. It can run after UPGRADE_DELAY, and until then an owner or a guardian can cancel it.
    /// (Moving a Coinbase wallet to this contract the first time is still one step: this code is not there yet.)
    function proposeUpgrade(address implementation) external onlySelf {
        Rules storage $ = _rules();
        $.pendingImpl = implementation;
        $.upgradeAt = uint64(block.timestamp + UPGRADE_DELAY);
        emit UpgradeAnnounced(implementation, $.upgradeAt);
    }

    function cancelUpgrade() external onlySelf {
        _cancelUpgrade();
    }

    /// A guardian stops an announced upgrade the owner did not mean.
    function guardianCancelUpgrade() external {
        _requireGuardian();
        _cancelUpgrade();
    }

    function _cancelUpgrade() private {
        Rules storage $ = _rules();
        $.pendingImpl = address(0);
        $.upgradeAt = 0;
        emit UpgradeCancelled(msg.sender);
    }

    /// Only the announced implementation, and only once its wait is over.
    function upgradeToAndCall(address newImplementation, bytes calldata data) public payable override {
        Rules storage $ = _rules();
        if ($.pendingImpl != newImplementation || newImplementation == address(0) || block.timestamp < $.upgradeAt) revert UpgradeNotAnnounced();
        $.pendingImpl = address(0);
        $.upgradeAt = 0;
        super.upgradeToAndCall(newImplementation, data);
    }

    function pendingUpgrade() external view returns (address implementation, uint64 readyAt) {
        Rules storage $ = _rules();
        return ($.pendingImpl, $.upgradeAt);
    }

    /* ------------------------------------------------------------- reads */

    function locked() external view returns (bool) {
        return _rules().locked;
    }

    function limitOf(address asset) external view returns (Limit memory) {
        return _rules().limit[asset];
    }

    function allowlist(address to) external view returns (bool on, bool ok) {
        return (_rules().allowlistOn, _rules().allowed[to]);
    }

    function recovery() external view returns (address[] memory guardians, uint32 threshold, uint32 delay, uint32 approvals, uint64 readyAt, bytes32 x, bytes32 y) {
        Rules storage $ = _rules();
        return ($.guardians, $.threshold, $.delay, $.approvals, $.readyAt, $.x, $.y);
    }
}
