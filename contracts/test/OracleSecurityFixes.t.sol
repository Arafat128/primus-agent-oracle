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
import {MockPrimusVerifier} from "./AgentOracleRegistry.t.sol";

contract OracleSecurityFixesTest is Test {
    MockPrimusVerifier internal verifier;
    AgentOracleRegistry internal registry;

    address internal alice = address(0xA11CE);

    function setUp() public {
        verifier = new MockPrimusVerifier();
        registry = new AgentOracleRegistry(address(verifier));
    }

    function _att(
        string memory url,
        string memory keyName,
        string memory data
    ) internal view returns (Attestation memory att) {
        AttNetworkResponseResolve[] memory resolves = new AttNetworkResponseResolve[](1);
        resolves[0] = AttNetworkResponseResolve({keyName: keyName, parseType: "json", parsePath: "$.data[0].last"});

        Attestor[] memory attestors = new Attestor[](1);
        attestors[0] = Attestor({attestorAddr: address(0x1234), url: "https://attestor.primuslabs.xyz"});

        bytes[] memory sigs = new bytes[](1);
        sigs[0] = hex"11223344";

        att = Attestation({
            recipient: alice,
            request: AttNetworkRequest({url: url, header: "", method: "GET", body: ""}),
            reponseResolve: resolves,
            data: data,
            attConditions: "",
            timestamp: 1734860000000,
            additionParams: "",
            attestors: attestors,
            signatures: sigs
        });
    }

    function testResolveFeedIdBindsKnownPresets() public view {
        assertEq(registry.resolveFeedId("https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT"), "okx-btc-spot");
        assertEq(registry.resolveFeedId("https://www.okx.com/api/v5/market/ticker?instId=ETH-USDT"), "okx-eth-spot");
        assertEq(registry.resolveFeedId("https://www.okx.com/api/v5/market/ticker?instId=SOL-USDT"), "okx-sol-spot");
        assertEq(registry.resolveFeedId("https://api.github.com/repos/primus-labs/zktls-core-sdk"), "github-repo-stars");
        assertEq(registry.resolveFeedId("https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT"), "custom-https-json");
    }

    function testO1MismatchedFeedIdReverts() public {
        Attestation memory att = _att(
            "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
            "btc_usdt_last",
            '{"btc_usdt_last":"97500.5"}'
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                AgentOracleRegistry.FeedIdUrlMismatch.selector,
                "okx-eth-spot",
                "okx-btc-spot"
            )
        );
        registry.anchorAttestation(att, "okx-eth-spot", "97500.5");

        vm.expectRevert(
            abi.encodeWithSelector(
                AgentOracleRegistry.FeedIdUrlMismatch.selector,
                "eth-usd",
                "okx-btc-spot"
            )
        );
        registry.anchorAttestation(att, "eth-usd", "97500.5");

        vm.expectRevert(
            abi.encodeWithSelector(
                AgentOracleRegistry.FeedIdUrlMismatch.selector,
                "custom-https-json",
                "okx-btc-spot"
            )
        );
        registry.anchorAttestation(att, "custom-https-json", "97500.5");

        assertEq(registry.totalRecords(), 0);
    }

    function testO1ValidBindingSucceedsAndHashIncludesFeed() public {
        Attestation memory btc = _att(
            "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
            "btc_usdt_last",
            '{"btc_usdt_last":"97500.5"}'
        );
        Attestation memory eth = _att(
            "https://www.okx.com/api/v5/market/ticker?instId=ETH-USDT",
            "eth_usdt_last",
            '{"eth_usdt_last":"3412.8"}'
        );

        bytes32 btcHash = registry.anchorAttestation(btc, "okx-btc-spot", "97500.5");
        bytes32 ethHash = registry.anchorAttestation(eth, "okx-eth-spot", "3412.8");

        assertEq(registry.getRecord(btcHash).feedId, "okx-btc-spot");
        assertEq(registry.getRecord(ethHash).feedId, "okx-eth-spot");
        assertTrue(btcHash != ethHash);
        assertEq(btcHash, registry.computeProofHash(btc));
    }

    function testO1GithubAndCustomBindings() public {
        Attestation memory gh = _att(
            "https://api.github.com/repos/primus-labs/zktls-core-sdk",
            "stargazers_count",
            '{"stargazers_count":128}'
        );
        bytes32 ghHash = registry.anchorAttestation(gh, "github-repo-stars", "128");
        assertEq(registry.getRecord(ghHash).feedId, "github-repo-stars");

        vm.expectRevert(
            abi.encodeWithSelector(
                AgentOracleRegistry.FeedIdUrlMismatch.selector,
                "okx-btc-spot",
                "github-repo-stars"
            )
        );
        registry.anchorAttestation(gh, "okx-btc-spot", "128");

        Attestation memory custom = _att(
            "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT",
            "value",
            '{"value":"96420.5"}'
        );
        bytes32 customHash = registry.anchorAttestation(custom, "custom-https-json", "96420.5");
        assertEq(registry.getRecord(customHash).feedId, "custom-https-json");
    }

    function testO3RejectsUnrelatedJsonField() public {
        Attestation memory att = _att(
            "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
            "btc_usdt_last",
            '{"btc_usdt_last":"97500.5","decoy":"1.00"}'
        );

        vm.expectRevert(AgentOracleRegistry.ExtractedValueNotAttested.selector);
        registry.anchorAttestation(att, "okx-btc-spot", "1.00");

        bytes32 hash = registry.anchorAttestation(att, "okx-btc-spot", "97500.5");
        assertEq(registry.getRecord(hash).extractedValue, "97500.5");
    }

    function testO3RejectsSubstringOfRequestedField() public {
        Attestation memory att = _att(
            "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
            "btc_usdt_last",
            '{"btc_usdt_last":"97500.5"}'
        );

        vm.expectRevert(AgentOracleRegistry.ExtractedValueNotAttested.selector);
        registry.anchorAttestation(att, "okx-btc-spot", "97500");
    }

    function testO3RejectsWholePayloadWhenFieldDiffers() public {
        Attestation memory att = _att(
            "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
            "btc_usdt_last",
            '{"btc_usdt_last":"97500.5"}'
        );

        vm.expectRevert(AgentOracleRegistry.ExtractedValueNotAttested.selector);
        registry.anchorAttestation(att, "okx-btc-spot", '{"btc_usdt_last":"97500.5"}');
    }

    function testO3NumericGithubFieldSucceeds() public {
        Attestation memory att = _att(
            "https://api.github.com/repos/primus-labs/zktls-core-sdk",
            "stargazers_count",
            '{"stargazers_count":42,"forks_count":7}'
        );
        bytes32 hash = registry.anchorAttestation(att, "github-repo-stars", "42");
        assertEq(registry.getRecord(hash).extractedValue, "42");

        vm.expectRevert(AgentOracleRegistry.ExtractedValueNotAttested.selector);
        registry.anchorAttestation(att, "github-repo-stars", "7");
    }
}
