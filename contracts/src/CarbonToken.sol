// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title 碳權葉片 cTON
/// @notice 標準 ERC-20。只有遊戲合約 (MonopolyCore) 能鑄造、移轉進交易所、永久銷毀 (Retire)。
/// 玩家之間也可以用一般的 ERC-20 transfer 私下交易碳權。
contract CarbonToken is ERC20, Ownable {
    address public game;

    error OnlyGame();
    error GameAlreadySet();

    constructor() ERC20("Carbon Leaf", "cTON") Ownable(msg.sender) {}

    /// @dev 碳權是「一片一片」的，不需要小數
    function decimals() public pure override returns (uint8) {
        return 0;
    }

    /// @notice 部署時設定一次遊戲合約地址，之後不能再改（避免部署帳號私鑰外流時被接管）
    function setGame(address game_) external onlyOwner {
        if (game != address(0)) revert GameAlreadySet();
        game = game_;
    }

    modifier onlyGame() {
        if (msg.sender != game) revert OnlyGame();
        _;
    }

    /// @notice 綠能保護區每回合產出碳權
    function mint(address to, uint256 amount) external onlyGame {
        _mint(to, amount);
    }

    /// @notice 交易所買賣：由遊戲合約直接搬移，不需要玩家先 approve（省一次簽名）
    function gameTransfer(address from, address to, uint256 amount) external onlyGame {
        _transfer(from, to, amount);
    }

    /// @notice 永久銷毀碳權（Retire），用來抵銷碳債
    function retire(address from, uint256 amount) external onlyGame {
        _burn(from, amount);
    }
}
