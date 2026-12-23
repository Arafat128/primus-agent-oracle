// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AgentOracleRegistry} from "../src/AgentOracleRegistry.sol";
import {
    IPrimusZKTLS,
    Attestation,
    AttNetworkRequest,
    AttNetworkResponseResolve,
    Attestor
} from "../src/interfaces/IPrimusZKTLS.sol";

contract MockPrimusVerifier is IPrimusZKTLS {
    bool public shouldPass = true;

    function setShouldPass(bool v) external {
        shouldPass = v;
    }

    function verifyAttestation(Attestation calldata att) external view override {
        require(shouldPass, "MockPrimusVerifier: invalid attestation");
        require(att.signatures.length > 0, "MockPrimusVerifier: missing signature");
    }
}

contract AgentOracleRegistryTest is Test {
    MockPrimusVerifier internal verifier;
    AgentOracleRegistry internal registry;

    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);

    function setUp() public {
        verifier = new MockPrimusVerifier();
        registry = new AgentOracleRegistry(address(verifier));
    }

    function _makeAttestation(
        address recipient,
        string memory url,
        string memory data,
        uint64 ts
    ) internal pure returns (Attestation memory att) {
        AttNetworkResponseResolve[] memory resolves = new AttNetworkResponseResolve[](1);
        resolves[0] = AttNetworkResponseResolve({
            keyName: "price",
            parseType: "json",
            parsePath: "$.data[0].last"
        });

        Attestor[] memory attestors = new Attestor[](1);
        attestors[0] = Attestor({
            attestorAddr: address(0x1234),
            url: "https://attestor.primuslabs.xyz"
        });

        bytes[] memory sigs = new bytes[](1);
        sigs[0] = hex"11223344";

        att = Attestation({
            recipient: recipient,
            request: AttNetworkRequest({
                url: url,
                header: "",
                method: "GET",
                body: ""
            }),
            reponseResolve: resolves,
            data: data,
            attConditions: "",
            timestamp: ts,
            additionParams: "",
            attestors: attestors,
            signatures: sigs
        });
    }

    function testConstructorRejectsZeroAddress() public {
        vm.expectRevert(AgentOracleRegistry.ZeroVerifierAddress.selector);
        new AgentOracleRegistry(address(0));
    }

    function testAnchorAttestationSucceeds() public {
        Attestation memory att = _makeAttestation(
            alice,
            "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
            '{"price":"97500.5"}',
            1734860000000
        );

        bytes32 expectedHash = registry.computeProofHash(att);

        vm.prank(bob);
        vm.expectEmit(true, true, true, true);
        emit AgentOracleRegistry.AttestationAnchored(
            expectedHash,
            bob,
            alice,
            "okx-btc-spot",
            att.request.url,
            "97500.5",
            att.timestamp,
            uint64(block.timestamp)
        );
        bytes32 hash = registry.anchorAttestation(att, "okx-btc-spot", "97500.5");

        assertEq(hash, expectedHash);
        assertTrue(registry.isAnchored(hash));
        assertEq(registry.totalRecords(), 1);

        AgentOracleRegistry.OracleRecord memory rec = registry.getRecord(hash);
        assertEq(rec.proofHash, expectedHash);
        assertEq(rec.submitter, bob);
        assertEq(rec.recipient, alice);
        assertEq(rec.feedId, "okx-btc-spot");
        assertEq(rec.sourceUrl, att.request.url);
        assertEq(rec.extractedValue, "97500.5");
        assertEq(rec.attestedAt, 1734860000000);
        assertEq(rec.anchoredAt, uint64(block.timestamp));
    }

    function testAnchorRevertsWhenVerifierFails() public {
        verifier.setShouldPass(false);
        Attestation memory att = _makeAttestation(
            alice,
            "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
            '{"price":"97500.5"}',
            1734860000000
        );

        vm.expectRevert("MockPrimusVerifier: invalid attestation");
        registry.anchorAttestation(att, "okx-btc-spot", "97500.5");
        assertEq(registry.totalRecords(), 0);
    }

    function testReplayProtectionReverts() public {
        Attestation memory att = _makeAttestation(
            alice,
            "https://www.okx.com/api/v5/market/ticker?instId=ETH-USDT",
            '{"price":"3400.1"}',
            1734860001000
        );

        bytes32 hash = registry.anchorAttestation(att, "okx-eth-spot", "3400.1");
        vm.expectRevert(abi.encodeWithSelector(AgentOracleRegistry.AlreadyAnchored.selector, hash));
        registry.anchorAttestation(att, "okx-eth-spot", "3400.1");
    }

    function testFeedIdAndValueBounds() public {
        Attestation memory att = _makeAttestation(alice, "https://example.com/api", '{"price":"1"}', 100);

        vm.expectRevert(AgentOracleRegistry.EmptyFeedId.selector);
        registry.anchorAttestation(att, "", "1");

        bytes memory longFeed = new bytes(129);
        for (uint256 i = 0; i < 129; i++) longFeed[i] = "a";
        vm.expectRevert(abi.encodeWithSelector(AgentOracleRegistry.FeedIdTooLong.selector, 129));
        registry.anchorAttestation(att, string(longFeed), "1");

        bytes memory longVal = new bytes(513);
        for (uint256 i = 0; i < 513; i++) longVal[i] = "9";
        vm.expectRevert(abi.encodeWithSelector(AgentOracleRegistry.ExtractedValueTooLong.selector, 513));
        registry.anchorAttestation(att, "custom-https-json", string(longVal));
    }

    function testRecentRecordsPaginationAndOrdering() public {
        assertEq(registry.getRecentRecords(10).length, 0);
        assertEq(registry.getRecentRecords(0).length, 0);

        for (uint64 i = 1; i <= 5; i++) {
            Attestation memory att = _makeAttestation(
                alice,
                "https://api.example.com/v1",
                string(abi.encodePacked('{"price":"', vm.toString(i), '"}')),
                1000 + i
            );
            registry.anchorAttestation(att, "custom-https-json", vm.toString(i));
        }

        AgentOracleRegistry.OracleRecord[] memory top3 = registry.getRecentRecords(3);
        assertEq(top3.length, 3);
        assertEq(top3[0].extractedValue, "5");
        assertEq(top3[1].extractedValue, "4");
        assertEq(top3[2].extractedValue, "3");

        AgentOracleRegistry.OracleRecord[] memory all = registry.getRecentRecords(500);
        assertEq(all.length, 5);
        assertEq(all[4].extractedValue, "1");
    }

    function testFuzzAnchorDistinctTimestamps(uint64 ts1, uint64 ts2, address recipient) public {
        vm.assume(ts1 != ts2);
        Attestation memory att1 = _makeAttestation(recipient, "https://api.github.com/repos/a/b", '{"price":"42"}', ts1);
        Attestation memory att2 = _makeAttestation(recipient, "https://api.github.com/repos/a/b", '{"price":"42"}', ts2);

        bytes32 h1 = registry.anchorAttestation(att1, "github-repo-stars", "42");
        bytes32 h2 = registry.anchorAttestation(att2, "github-repo-stars", "42");

        assertTrue(h1 != h2);
        assertEq(registry.totalRecords(), 2);
        assertTrue(registry.isAnchored(h1));
        assertTrue(registry.isAnchored(h2));
    }
}
