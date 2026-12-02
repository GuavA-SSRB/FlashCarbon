// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {CarbonToken} from "../src/CarbonToken.sol";
import {MonopolyCore} from "../src/MonopolyCore.sol";
import {GreenDAO} from "../src/GreenDAO.sol";

/// @notice 部署三個合約並把地址寫到 ../frontend/src/contracts/deployment.json
contract Deploy is Script {
    function run() external {
        vm.startBroadcast();
        CarbonToken carbon = new CarbonToken();
        MonopolyCore core = new MonopolyCore(carbon);
        GreenDAO dao = new GreenDAO(core);
        carbon.setGame(address(core));
        carbon.renounceOwnership(); // 部署帳號是 Anvil 公開的預設帳號，設定完就放棄權限
        core.setDao(address(dao));
        vm.stopBroadcast();

        string memory obj = "deployment";
        vm.serializeUint(obj, "chainId", block.chainid);
        vm.serializeAddress(obj, "CarbonToken", address(carbon));
        vm.serializeAddress(obj, "GreenDAO", address(dao));
        string memory json = vm.serializeAddress(obj, "MonopolyCore", address(core));
        vm.writeJson(json, "../frontend/src/contracts/deployment.json");

        console.log("CarbonToken ", address(carbon));
        console.log("MonopolyCore", address(core));
        console.log("GreenDAO    ", address(dao));
    }
}
