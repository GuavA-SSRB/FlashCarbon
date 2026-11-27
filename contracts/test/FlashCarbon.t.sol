// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CarbonToken} from "../src/CarbonToken.sol";
import {MonopolyCore} from "../src/MonopolyCore.sol";
import {GreenDAO} from "../src/GreenDAO.sol";

/// @dev 測試用子合約：可以直接設定位置、地主、資金等，讓測試不受骰子亂數影響
contract TestCore is MonopolyCore {
    constructor(CarbonToken c) MonopolyCore(c) {}

    function h_land(uint256 roomId, address who, uint8 tile) external {
        states[roomId][who].position = tile;
        rooms[roomId].rolled = true;
    }

    function h_setTile(uint256 roomId, uint8 tile, address owner, uint8 level) external {
        rooms[roomId].owners[tile] = owner;
        rooms[roomId].levels[tile] = level;
    }

    function h_setChips(uint256 roomId, address who, uint256 v) external {
        states[roomId][who].chips = v;
    }

    function h_setSmoke(uint256 roomId, address who, uint256 v) external {
        states[roomId][who].smoke = v;
    }

    function h_setRound(uint256 roomId, uint16 v) external {
        rooms[roomId].round = v;
    }

    function h_giveCarbon(address who, uint256 amount) external {
        carbon.mint(who, amount);
    }
}

contract FlashCarbonTest is Test {
    CarbonToken carbon;
    TestCore core;
    GreenDAO dao;

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    uint256 room;

    // 棋盤：tile 1、2、4 是第 0 色系（基礎價 800）；tile 5 是第 1 色系（1000）
    uint8 constant T1 = 1;
    uint8 constant T2 = 2;
    uint8 constant T4 = 4;
    uint8 constant T5 = 5;

    function setUp() public {
        carbon = new CarbonToken();
        core = new TestCore(carbon);
        dao = new GreenDAO(core);
        carbon.setGame(address(core));
        core.setDao(address(dao));

        vm.prank(alice);
        room = core.createRoom();
        vm.prank(bob);
        core.joinRoom(room);
        vm.prank(carol);
        core.joinRoom(room);
        vm.prank(alice);
        core.startGame(room);
    }

    function _actions1(MonopolyCore.Skill s, uint8 t) internal pure returns (MonopolyCore.Action[] memory a) {
        a = new MonopolyCore.Action[](1);
        a[0] = MonopolyCore.Action(s, t);
    }

    // ───────────── 大廳與回合 ─────────────

    function test_StartState() public view {
        (address host, MonopolyCore.Status st,,, uint16 round,,,,, address[] memory ps) = core.getRoom(room);
        assertEq(host, alice);
        assertEq(uint8(st), uint8(MonopolyCore.Status.Playing));
        assertEq(round, 1);
        assertEq(ps.length, 3);
        assertEq(core.getPlayer(room, bob).chips, 10_000);
    }

    function test_OnlyCurrentPlayerCanRoll() public {
        vm.prank(bob);
        vm.expectRevert(MonopolyCore.NotYourTurn.selector);
        core.rollDice(room);

        vm.prank(alice);
        core.rollDice(room);
        MonopolyCore.PlayerState memory p = core.getPlayer(room, alice);
        assertEq(p.position, p.lastDie1 + p.lastDie2);

        vm.prank(alice);
        vm.expectRevert(MonopolyCore.AlreadyRolled.selector);
        core.rollDice(room);
    }

    function test_FullRoundAdvances() public {
        address[3] memory order = [alice, bob, carol];
        for (uint256 i = 0; i < 3; i++) {
            vm.startPrank(order[i]);
            core.rollDice(room);
            core.endTurn(room);
            vm.stopPrank();
        }
        assertEq(core.currentRound(room), 2);
    }

    function test_BuyAndUpgradeTile() public {
        core.h_land(room, alice, T1);
        vm.startPrank(alice);
        core.buyTile(room);
        core.upgradeTile(room);
        vm.stopPrank();
        (address[24] memory owners, uint8[24] memory levels) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(levels[T1], 2);
        assertEq(core.getPlayer(room, alice).chips, 10_000 - 800 - 400);
    }

    function test_SkipTurnAfterTimeout() public {
        vm.prank(bob);
        vm.expectRevert(MonopolyCore.TimeoutNotReached.selector);
        core.skipTurn(room);

        vm.warp(block.timestamp + 46);
        vm.prank(bob);
        core.skipTurn(room);
        (,, uint8 idx,,,,,,,) = core.getRoom(room);
        assertEq(idx, 1); // 輪到 bob
    }

    // ───────────── 閃電貸：原子性回滾 ─────────────

    function test_FlashVampire_Success() public {
        core.h_setTile(room, T5, bob, 1);
        uint256 bobBefore = core.getPlayer(room, bob).chips;

        vm.prank(alice);
        core.flashCombo(room, 5_000, _actions1(MonopolyCore.Skill.Vampire, T5));

        (address[24] memory owners, uint8[24] memory levels) = core.getBoard(room);
        assertEq(owners[T5], alice);
        assertEq(levels[T5], 2);
        // 補償金 = 1000 × 120% = 1200；利息 = 5000 × 5% = 250
        assertEq(core.getPlayer(room, bob).chips, bobBefore + 1_200);
        assertEq(core.getPlayer(room, alice).chips, 10_000 - 1_200 - 250);
        assertEq(core.getPlayer(room, alice).smoke, 20 + 40); // 借款 20 + 吸血鬼 40（沒有地，無護盾）
    }

    /// @notice 企畫書 MVP 驗收項目：還不出本息 → 整筆交易回滾，搶來的地作廢
    function test_FlashVampire_RevertsWhenCannotRepay() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_setChips(room, alice, 100);

        vm.prank(alice);
        // 100 + 2000 借款 - 1200 補償 = 900 < 2100 本息
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.RepayFailed.selector, 2_100, 900));
        core.flashCombo(room, 2_000, _actions1(MonopolyCore.Skill.Vampire, T5));

        (address[24] memory owners,) = core.getBoard(room);
        assertEq(owners[T5], bob, "land must stay with bob");
        assertEq(core.getPlayer(room, alice).chips, 100);
        assertEq(core.getPlayer(room, alice).smoke, 0, "smoke also rolled back");
    }

    /// @notice 吸血鬼搶地 + Rug Pull 自己的地湊錢還款
    function test_FlashCombo_RugPullToRepay() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_setTile(room, T1, alice, 2);
        core.h_setChips(room, alice, 100);

        MonopolyCore.Action[] memory a = new MonopolyCore.Action[](2);
        a[0] = MonopolyCore.Action(MonopolyCore.Skill.Vampire, T5);
        a[1] = MonopolyCore.Action(MonopolyCore.Skill.RugPull, T1);

        vm.prank(alice);
        core.flashCombo(room, 2_000, a);
        // 100 + 2000 - 1200 + 1200(800×1.5) - 2100 = 0
        assertEq(core.getPlayer(room, alice).chips, 0);
        (address[24] memory owners,) = core.getBoard(room);
        assertEq(owners[T5], alice);
        assertEq(owners[T1], address(0));
    }

    function test_RugPullRequiresLevel2() public {
        core.h_setTile(room, T1, alice, 1);
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.BadTarget.selector);
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.RugPull, T1));
    }

    function test_ThirdSlotNeedsFullColorGroup() public {
        MonopolyCore.Action[] memory a = new MonopolyCore.Action[](3);
        a[0] = MonopolyCore.Action(MonopolyCore.Skill.RobinHood, 0);
        a[1] = MonopolyCore.Action(MonopolyCore.Skill.RobinHood, 0);
        a[2] = MonopolyCore.Action(MonopolyCore.Skill.RobinHood, 0);
        core.h_setChips(room, bob, 20_000); // bob 是首富

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TooManyActions.selector, 2));
        core.flashCombo(room, 0, a);

        // 集齊第 0 色系 (1,2,4) → 微電網共鳴
        core.h_setTile(room, T1, alice, 1);
        core.h_setTile(room, T2, alice, 1);
        core.h_setTile(room, T4, alice, 1);
        vm.prank(alice);
        core.flashCombo(room, 0, a);
    }

    // ───────────── 碳權與碳債 ─────────────

    function test_SmokeLockAndRetireToUnlock() public {
        core.h_setSmoke(room, alice, 120);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.SmokeLocked.selector, 120));
        core.rollDice(room);

        core.h_giveCarbon(alice, 1);
        vm.startPrank(alice);
        core.retireCarbon(room, 1);
        assertEq(core.getPlayer(room, alice).smoke, 95);
        assertEq(carbon.balanceOf(alice), 0);
        assertEq(core.getPlayer(room, alice).chips, 10_000 + 300);
        core.rollDice(room); // 解鎖了
        vm.stopPrank();
    }

    function test_LandlordProducesCarbon() public {
        core.h_setTile(room, T1, alice, 2);
        core.h_setTile(room, T5, alice, 1);
        vm.prank(alice);
        core.rollDice(room);
        assertEq(carbon.balanceOf(alice), 3);
    }

    function test_CarbonExchange() public {
        core.h_giveCarbon(alice, 5);
        vm.prank(alice);
        core.sellCarbon(room, 5);
        assertEq(core.getPlayer(room, alice).chips, 10_000 + 750);
        assertEq(carbon.balanceOf(address(core)), 5);

        vm.prank(bob);
        core.buyCarbon(room, 2);
        assertEq(carbon.balanceOf(bob), 2);
        assertEq(core.getPlayer(room, bob).chips, 10_000 - 400);

        vm.prank(bob);
        vm.expectRevert(MonopolyCore.InsufficientCarbon.selector);
        core.buyCarbon(room, 10);
    }

    function test_NetZeroVictory() public {
        core.h_giveCarbon(carol, 20);
        vm.prank(carol);
        core.retireCarbon(room, 20);
        (, MonopolyCore.Status st,,,,, address winner, MonopolyCore.WinType wt,,) = core.getRoom(room);
        assertEq(uint8(st), uint8(MonopolyCore.Status.Finished));
        assertEq(winner, carol);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.NetZero));
    }

    function test_CapitalistVictory() public {
        core.h_setChips(room, bob, 49_900);
        core.h_giveCarbon(bob, 1);
        vm.prank(bob);
        core.sellCarbon(room, 1);
        (,,,,,, address winner, MonopolyCore.WinType wt,,) = core.getRoom(room);
        assertEq(winner, bob);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Capitalist));
    }

    // ───────────── 森林議會 DAO ─────────────

    function test_DaoOnlyOnCouncilRounds() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.NotCouncilRound.selector, 1));
        dao.propose(room, GreenDAO.Bill.HeavyTax);
    }

    function test_DaoHeavyTaxPasses() public {
        core.h_setRound(room, 3);
        core.h_setSmoke(room, bob, 80); // bob 是黑煙王
        core.h_giveCarbon(carol, 2);
        vm.prank(carol);
        core.retireCarbon(room, 2); // carol 聲譽 2 → 權重 3

        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.HeavyTax);
        vm.prank(alice);
        dao.vote(id, true); // 1
        vm.prank(bob);
        dao.vote(id, false); // 1
        vm.prank(carol);
        dao.vote(id, true); // 3

        vm.expectRevert(GreenDAO.VotingStillOpen.selector);
        dao.execute(id);

        core.h_setRound(room, 4);
        dao.execute(id);
        // bob 10000 × 25% = 2500，alice、carol 各分 1250
        assertEq(core.getPlayer(room, bob).chips, 7_500);
        assertEq(core.getPlayer(room, alice).chips, 11_250);
    }

    function test_DaoDoubleSubsidy() public {
        core.h_setRound(room, 3);
        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.DoubleSubsidy);
        vm.prank(alice);
        dao.vote(id, true);
        core.h_setRound(room, 4);
        dao.execute(id);

        core.h_giveCarbon(alice, 1);
        vm.prank(alice);
        core.retireCarbon(room, 1);
        assertEq(core.getPlayer(room, alice).chips, 10_600);
    }

    function test_OnlyDaoCanApplyBills() public {
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.applyHeavyTax(room);
    }
}
