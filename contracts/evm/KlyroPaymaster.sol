// SPDX-License-Identifier: GPL-3.0
pragma solidity ^0.8.12;

/* solhint-disable reason-string */

import "@account-abstraction/contracts/core/BasePaymaster.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/**
 * Klyro's gas sponsor for ERC-4337 v0.6 (EntryPoint 0x5FF1…2789): pays for user operations that
 * Klyro's server signed, so a Klyro smart wallet on Ethereum, Base or Monad can send with no ETH/MON.
 *
 * eth-infinitism's v0.6 VerifyingPaymaster, with one change: the signed hash is built from each
 * field of the operation (as their later releases do), not from a raw calldata copy, which a
 * non-standard ABI encoding could make cover a different operation.
 *
 * paymasterAndData = address(this) ‖ abi.encode(uint48 validUntil, uint48 validAfter) ‖ signature
 */
contract KlyroPaymaster is BasePaymaster {
    using ECDSA for bytes32;
    using UserOperationLib for UserOperation;

    address public immutable verifyingSigner;
    uint256 private constant VALID_TIMESTAMP_OFFSET = 20;
    uint256 private constant SIGNATURE_OFFSET = 84;

    mapping(address => uint256) public senderNonce;

    constructor(IEntryPoint _entryPoint, address _verifyingSigner, address _owner) BasePaymaster(_entryPoint) {
        verifyingSigner = _verifyingSigner;
        _transferOwnership(_owner);
    }

    /** The hash Klyro's server signs and this contract checks. Covers every field but paymasterAndData. */
    function getHash(UserOperation calldata userOp, uint48 validUntil, uint48 validAfter) public view returns (bytes32) {
        address sender = userOp.getSender();
        // Two steps (as eth-infinitism's later VerifyingPaymaster): one abi.encode of all of it is too deep for the stack.
        bytes32 op = keccak256(
            abi.encode(
                sender,
                userOp.nonce,
                keccak256(userOp.initCode),
                keccak256(userOp.callData),
                userOp.callGasLimit,
                userOp.verificationGasLimit,
                userOp.preVerificationGas,
                userOp.maxFeePerGas,
                userOp.maxPriorityFeePerGas
            )
        );
        return keccak256(abi.encode(op, block.chainid, address(this), senderNonce[sender], validUntil, validAfter));
    }

    function _validatePaymasterUserOp(UserOperation calldata userOp, bytes32, uint256)
        internal
        override
        returns (bytes memory context, uint256 validationData)
    {
        (uint48 validUntil, uint48 validAfter, bytes calldata signature) = parsePaymasterAndData(userOp.paymasterAndData);
        require(signature.length == 64 || signature.length == 65, "KlyroPaymaster: invalid signature length");
        bytes32 hash = ECDSA.toEthSignedMessageHash(getHash(userOp, validUntil, validAfter));
        senderNonce[userOp.getSender()]++;
        if (verifyingSigner != ECDSA.recover(hash, signature)) return ("", _packValidationData(true, validUntil, validAfter));
        return ("", _packValidationData(false, validUntil, validAfter));
    }

    function parsePaymasterAndData(bytes calldata paymasterAndData)
        public
        pure
        returns (uint48 validUntil, uint48 validAfter, bytes calldata signature)
    {
        (validUntil, validAfter) = abi.decode(paymasterAndData[VALID_TIMESTAMP_OFFSET:SIGNATURE_OFFSET], (uint48, uint48));
        signature = paymasterAndData[SIGNATURE_OFFSET:];
    }
}
