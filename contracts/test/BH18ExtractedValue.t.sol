// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AgentOracleRegistry} from "../src/AgentOracleRegistry.sol";
import {
    Attestation,
    AttNetworkRequest,
    AttNetworkResponseResolve,
    Attestor
} from "../src/interfaces/IPrimusZKTLS.sol";

/// @dev Copy of the verify/encode logic of the deployed verifier PrimusZKTLSLite
///      (0x094CF04C4e59f30773FFeC1bb467f92B8D5904Ad), which mirrors Primus PrimusZKTLS.
contract BH18RealLogicVerifier {
    address public immutable attestor;
    constructor(address a) { attestor = a; }

    function verifyAttestation(Attestation calldata attestation) external view {
        require(attestation.signatures.length == 1, "Invalid signature length");
        bytes memory signature = attestation.signatures[0];
        require(signature.length == 65, "Invalid signature length");
        bytes32 r; bytes32 s; uint8 v;
        assembly {
            r := mload(add(signature, 0x20))
            s := mload(add(signature, 0x40))
            v := byte(0, mload(add(signature, 0x60)))
        }
        require(v == 27 || v == 28, "Invalid signature v value");
        address signer = ecrecover(encodeAttestation(attestation), v, r, s);
        require(signer == attestor, "Invalid signature");
    }

    function encodeAttestation(Attestation calldata attestation) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(
            attestation.recipient,
            keccak256(abi.encodePacked(attestation.request.url, attestation.request.header, attestation.request.method, attestation.request.body)),
            encodeResponse(attestation.reponseResolve),
            attestation.data,
            attestation.attConditions,
            attestation.timestamp,
            attestation.additionParams
        ));
    }

    function encodeResponse(AttNetworkResponseResolve[] calldata reponse) public pure returns (bytes32) {
        bytes memory e;
        for (uint256 i = 0; i < reponse.length; i++) {
            e = abi.encodePacked(e, reponse[i].keyName, reponse[i].parseType, reponse[i].parsePath);
        }
        return keccak256(e);
    }
}

contract BH18ExtractedValueTest is Test {
    uint256 constant ATTESTOR_PK = 0xA77E5707;
    BH18RealLogicVerifier verifier;
    AgentOracleRegistry registry;
    address attacker = address(0xBAD);
    address honest = address(0xB0B);

    function setUp() public {
        verifier = new BH18RealLogicVerifier(vm.addr(ATTESTOR_PK));
        registry = new AgentOracleRegistry(address(verifier));
        vm.warp(1_767_000_000);
    }

    function _btcAttestation() internal view returns (Attestation memory att) {
        AttNetworkResponseResolve[] memory rr = new AttNetworkResponseResolve[](1);
        rr[0] = AttNetworkResponseResolve("btc_usdt_last", "json", "$.data[0].last");
        Attestor[] memory at = new Attestor[](1);
        at[0] = Attestor(vm.addr(ATTESTOR_PK), "https://attestor.primuslabs.xyz");
        att.recipient = address(0);
        att.request = AttNetworkRequest(
            "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
            '{"user-agent":"Mozilla/5.0 (compatible; PrimusAgentOracle/1.0)"}',
            "GET",
            ""
        );
        att.reponseResolve = rr;
        att.data = '{"btc_usdt_last":"97500.5"}';
        att.timestamp = 1766999900000; // ms, as Primus SDK emits
        att.attestors = at;
        att.signatures = new bytes[](1);
        bytes32 digest = verifier.encodeAttestation(att);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ATTESTOR_PK, digest);
        att.signatures[0] = abi.encodePacked(r, s, v);
    }

    /// Sanity: a genuinely signed attestation with the true value anchors (must pass before and after fix).
    function testHonestAnchorStillWorks() public {
        Attestation memory att = _btcAttestation();
        vm.prank(honest);
        bytes32 h = registry.anchorAttestation(att, "okx-btc-spot", "97500.5");
        assertEq(registry.getRecord(h).extractedValue, "97500.5");
    }

    /// A forged signature must still be rejected (must pass before and after fix).
    function testForgedSignatureRejected() public {
        Attestation memory att = _btcAttestation();
        att.data = '{"btc_usdt_last":"1"}';
        vm.expectRevert(bytes("Invalid signature"));
        registry.anchorAttestation(att, "okx-btc-spot", "1");
    }

    /// BUG: anyone holding a valid attestation can anchor an arbitrary extractedValue.
    function testRejectsExtractedValueNotInAttestedData() public {
        Attestation memory att = _btcAttestation();
        vm.prank(attacker);
        vm.expectRevert();
        registry.anchorAttestation(att, "okx-btc-spot", "1.00");
    }

    /// BUG: front-runner pins a false value/feedId; the honest anchor is then locked out forever.
    function testFrontRunCannotPinFalseValue() public {
        Attestation memory att = _btcAttestation(); // public via GET /api/proofs
        vm.prank(attacker);
        try registry.anchorAttestation(att, "github-repo-stars", "0") {} catch {}

        bytes32 h = registry.computeProofHash(att);
        vm.prank(honest);
        try registry.anchorAttestation(att, "okx-btc-spot", "97500.5") {} catch {}

        AgentOracleRegistry.OracleRecord memory rec = registry.getRecord(h);
        // Whatever ends up anchored must not claim a value the attestor never signed.
        if (rec.anchoredAt != 0) {
            assertEq(rec.extractedValue, "97500.5", "anchored oracle value was forged");
            assertEq(rec.feedId, "okx-btc-spot", "anchored oracle feedId was forged");
        }
    }
}
