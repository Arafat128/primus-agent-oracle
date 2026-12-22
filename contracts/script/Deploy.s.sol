// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {AgentOracleRegistry} from "../src/AgentOracleRegistry.sol";

contract DeployAgentOracleRegistry is Script {
    function run() external returns (AgentOracleRegistry registry) {
        address verifier = vm.envAddress("PRIMUS_VERIFIER_ADDRESS");
        vm.startBroadcast();
        registry = new AgentOracleRegistry(verifier);
        vm.stopBroadcast();
        console2.log("AgentOracleRegistry deployed at:", address(registry));
        console2.log("Primus verifier:", verifier);
    }
}
