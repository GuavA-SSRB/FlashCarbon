// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CarbonToken} from "../src/CarbonToken.sol";
import {MonopolyCore} from "../src/MonopolyCore.sol";
import {GreenDAO} from "../src/GreenDAO.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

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

    function h_setLastBribe(uint256 roomId, address who, uint16 v) external {
        states[roomId][who].lastBribeRound = v;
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

    // ───────────── 部署權限 ─────────────

    function test_SetGameOnlyOnce() public {
        vm.expectRevert(abi.encodeWithSelector(CarbonToken.GameAlreadySet.selector));
        carbon.setGame(address(0xBEEF));
        assertEq(carbon.game(), address(core));
    }

    function test_SetGameRevertsAfterRenounce() public {
        // 和 Deploy.s.sol 一樣：setGame 之後放棄 owner
        carbon.renounceOwnership();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        carbon.setGame(address(0xBEEF));
        assertEq(carbon.owner(), address(0));
        assertEq(carbon.game(), address(core));
    }

    // ───────────── 大廳與回合 ─────────────

    function test_StartState() public view {
        (address host, MonopolyCore.Status st,,, uint16 round,,,,, address[] memory ps) = core.getRoom(room);
        assertEq(host, alice);
        assertEq(uint8(st), uint8(MonopolyCore.Status.Playing));
        assertEq(round, 1);
        assertEq(ps.length, 3);
        assertEq(core.getPlayer(room, bob).chips, 10_000);
        assertEq(core.getPlayer(room, bob).smoke, 30, "start smoke");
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

    function test_SixPlayersThenRoomFull() public {
        address[6] memory ps =
            [makeAddr("p1"), makeAddr("p2"), makeAddr("p3"), makeAddr("p4"), makeAddr("p5"), makeAddr("p6")];
        vm.prank(ps[0]);
        uint256 r = core.createRoom();
        for (uint256 i = 1; i < 6; i++) {
            vm.prank(ps[i]);
            core.joinRoom(r);
        }
        assertEq(core.MAX_PLAYERS(), 6);
        vm.prank(makeAddr("p7"));
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.RoomFull.selector));
        core.joinRoom(r);

        vm.prank(ps[0]);
        core.startGame(r);
        // 六個人各走一回合：前端固定 gas 上限 3,000,000，每一步都要遠低於它
        for (uint256 i = 0; i < 6; i++) {
            vm.startPrank(ps[i]);
            uint256 g = gasleft();
            core.rollDice(r);
            core.endTurn(r);
            assertLt(g - gasleft(), 3_000_000, "gas under GAS_LIMIT");
            vm.stopPrank();
        }
        (,,,, uint16 round,,,,, address[] memory players) = core.getRoom(r);
        assertEq(players.length, 6);
        assertEq(round, 2);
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
        vm.prank(alice);
        core.applyBuy(room);
        vm.prank(bob);
        core.voteBuy(room, true);
        vm.prank(carol);
        core.voteBuy(room, true);
        vm.startPrank(alice);
        core.resolveBuy(room);
        core.upgradeTile(room);
        vm.stopPrank();
        (address[24] memory owners, uint8[24] memory levels) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(levels[T1], 2);
        assertEq(core.getPlayer(room, alice).chips, 10_000 - 800 - 400);
    }

    // ───────────── 買地投票與黑煙賄選 ─────────────

    function _apply(uint8 tile) internal {
        core.h_land(room, alice, tile);
        vm.prank(alice);
        core.applyBuy(room);
    }

    function _buyStatus() internal view returns (MonopolyCore.BuyStatus) {
        return core.getBuyVote(room).status;
    }

    /// @dev alice 申請 T1；bob 贊成、carol（黑煙 50）反對 → alice 結算後進入賄選階段
    function _toBribeStage() internal {
        core.h_setSmoke(room, carol, 50);
        _apply(T1);
        vm.prank(bob);
        core.voteBuy(room, true);
        vm.prank(carol);
        core.voteBuy(room, false);
        vm.prank(alice);
        core.resolveBuy(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Bribing));
    }

    function test_AllAgreeSkipsBribeStage() public {
        _apply(T1);
        vm.prank(bob);
        core.voteBuy(room, true);
        vm.prank(carol);
        core.voteBuy(room, true);
        vm.prank(alice);
        core.resolveBuy(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Passed));
        assertEq(core.getPlayer(room, alice).lastBribeRound, 0, "no bribe used");
    }

    /// @notice 有人反對 → 暫停進入賄選；申請人不賄賂直接結算 → 照多數決（平手不通過）
    function test_ObjectionPausesThenMajorityDecides() public {
        _toBribeStage();

        vm.prank(bob);
        vm.expectRevert(MonopolyCore.WrongBuyStage.selector);
        core.voteBuy(room, false); // 投票階段已經結束

        vm.prank(alice);
        core.resolveBuy(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Rejected));
        (address[24] memory owners,) = core.getBoard(room);
        assertEq(owners[T1], address(0));
        assertEq(core.getPlayer(room, alice).chips, 10_000, "rejected: no chips spent");
        assertEq(core.getPlayer(room, alice).lastBribeRound, 0, "no offer made, quota kept");

        vm.prank(alice);
        vm.expectRevert(MonopolyCore.AlreadyApplied.selector);
        core.applyBuy(room);
    }

    /// @notice 收賄 = 反對票改成贊成，黑煙從收賄者移到申請人身上
    function test_BribeFlipsObjectorAndMovesSmoke() public {
        _toBribeStage();
        vm.prank(alice);
        core.offerBribe(room, carol, 30);

        vm.prank(carol);
        core.acceptBribe(room, 30);
        assertEq(core.getPlayer(room, carol).smoke, 20);
        assertEq(core.getPlayer(room, alice).smoke, 30 + 30, "start 30 + absorbed 30");
        assertEq(core.getBuyVote(room).yes, 2);
        assertEq(core.getBuyVote(room).no, 0);

        // 收了就不能再收、也不能改回反對
        vm.prank(carol);
        vm.expectRevert(MonopolyCore.NotObjector.selector);
        core.acceptBribe(room, 0);

        vm.prank(alice);
        core.resolveBuy(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Passed));
        (address[24] memory owners,) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(core.getPlayer(room, alice).chips, 10_000 - 800, "still pays chips for the land");
        assertEq(core.getPlayer(room, alice).lastBribeRound, 1);
    }

    function test_CanOnlyBribeObjectors() public {
        _toBribeStage();
        core.h_setSmoke(room, bob, 50);
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.NotObjector.selector);
        core.offerBribe(room, bob, 10); // bob 投的是贊成
    }

    function test_NoBribeDuringVotingStage() public {
        core.h_setSmoke(room, carol, 50);
        _apply(T1);
        vm.prank(carol);
        core.voteBuy(room, false);
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.WrongBuyStage.selector);
        core.offerBribe(room, carol, 10);
    }

    /// @notice 每 2 回合只能賄選一次；額度用完時有人反對就直接多數決，不會暫停
    function test_BribeCooldownTwoRounds() public {
        core.h_setLastBribe(room, alice, 1);
        assertFalse(core.canBribe(room, alice));
        core.h_setRound(room, 2);
        assertFalse(core.canBribe(room, alice));
        core.h_setRound(room, 3);
        assertTrue(core.canBribe(room, alice));

        core.h_setRound(room, 2);
        _apply(T1);
        vm.prank(bob);
        core.voteBuy(room, true);
        vm.prank(carol);
        core.voteBuy(room, false);
        vm.prank(alice);
        core.resolveBuy(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Rejected), "no quota: straight to majority");
    }

    function test_ResolveWaitsForAllVotesOrWindow() public {
        _apply(T1);
        vm.prank(bob);
        core.voteBuy(room, true);

        vm.prank(alice);
        vm.expectRevert(MonopolyCore.BuyVoteOpen.selector);
        core.resolveBuy(room);

        // carol 沒投，時間到 → 只算已投的票：1 比 0，沒有人反對 → 直接通過
        vm.warp(block.timestamp + 31);
        vm.prank(carol);
        vm.expectRevert(MonopolyCore.BuyVoteEnded.selector);
        core.voteBuy(room, false);

        vm.prank(alice);
        core.resolveBuy(room);
        (address[24] memory owners,) = core.getBoard(room);
        assertEq(owners[T1], alice);
    }

    /// @notice 時間到、沒有人投票 → 沒投票視同不反對，直接通過並付松果
    function test_NoVotesMeansPassed() public {
        _apply(T1);
        vm.warp(block.timestamp + 31);
        vm.prank(alice);
        core.resolveBuy(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Passed));
        (address[24] memory owners,) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(core.getPlayer(room, alice).chips, 10_000 - 800, "pays chips for the land");
        assertEq(core.getPlayer(room, alice).lastBribeRound, 0, "no bribe used");
    }

    function test_ApplicantCannotVote() public {
        _apply(T1);
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.ApplicantCannotVote.selector);
        core.voteBuy(room, true);
    }

    function test_BribeCannotExceedObjectorSmoke() public {
        _toBribeStage(); // carol 黑煙 50
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.BribeTooLarge.selector, 50));
        core.offerBribe(room, carol, 51);
    }

    /// @notice 申請人在對方收賄前偷偷降價 → 對方的交易失敗，不會被騙
    function test_AcceptBribeRevertsIfOfferLowered() public {
        _toBribeStage();
        vm.prank(alice);
        core.offerBribe(room, carol, 30);
        vm.prank(alice);
        core.offerBribe(room, carol, 5);

        vm.prank(carol);
        vm.expectRevert(MonopolyCore.NoBribe.selector);
        core.acceptBribe(room, 30);
    }

    function _offerTo(address voter) internal view returns (uint256) {
        return core.bribeOffer(core.getBuyVote(room).id, voter);
    }

    /// @notice 拒絕賄賂：開價清掉、票維持反對、黑煙不動
    function test_RejectBribeKeepsObjection() public {
        _toBribeStage();
        vm.prank(alice);
        core.offerBribe(room, carol, 30);

        vm.prank(carol);
        core.rejectBribe(room);
        assertEq(_offerTo(carol), 0, "offer cleared");
        assertEq(core.getBuyVote(room).yes, 1);
        assertEq(core.getBuyVote(room).no, 1, "still objecting");
        assertEq(core.getPlayer(room, carol).smoke, 50, "smoke unchanged");
        assertEq(core.getPlayer(room, alice).smoke, 30, "smoke unchanged");

        // 開價已清掉，不能再收
        vm.prank(carol);
        vm.expectRevert(MonopolyCore.NoBribe.selector);
        core.acceptBribe(room, 0);

        vm.prank(alice);
        core.resolveBuy(room); // 1 比 1 不通過
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Rejected));
    }

    function test_CannotRejectWithoutOffer() public {
        _toBribeStage();
        vm.prank(carol);
        vm.expectRevert(MonopolyCore.NoBribe.selector);
        core.rejectBribe(room);
    }

    function test_OnlyObjectorCanRejectBribe() public {
        _toBribeStage();
        vm.prank(alice);
        core.offerBribe(room, carol, 30);
        vm.prank(bob); // bob 投的是贊成
        vm.expectRevert(MonopolyCore.NotObjector.selector);
        core.rejectBribe(room);
        vm.prank(alice); // 申請人也不能替對方拒絕
        vm.expectRevert(MonopolyCore.NotObjector.selector);
        core.rejectBribe(room);
        assertEq(_offerTo(carol), 30, "offer untouched");
    }

    /// @notice 被拒絕後，申請人在賄選階段內可以重新開價，對方收下就改投贊成
    function test_ReofferAfterReject() public {
        _toBribeStage();
        vm.prank(alice);
        core.offerBribe(room, carol, 10);
        vm.prank(carol);
        core.rejectBribe(room);

        vm.prank(alice);
        core.offerBribe(room, carol, 40);
        assertEq(_offerTo(carol), 40);

        vm.prank(carol);
        core.acceptBribe(room, 40);
        assertEq(core.getBuyVote(room).no, 0);
        vm.prank(alice);
        core.resolveBuy(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Passed));
    }

    function test_CannotRejectAfterBribeStageEnds() public {
        _toBribeStage();
        vm.prank(alice);
        core.offerBribe(room, carol, 30);
        vm.warp(block.timestamp + 31);
        vm.prank(carol);
        vm.expectRevert(MonopolyCore.BuyVoteEnded.selector);
        core.rejectBribe(room);
    }

    function test_BribeStageTimesOut() public {
        _toBribeStage();
        vm.prank(alice);
        core.offerBribe(room, carol, 30);
        vm.warp(block.timestamp + 31);

        vm.prank(carol);
        vm.expectRevert(MonopolyCore.BuyVoteEnded.selector);
        core.acceptBribe(room, 30);

        vm.prank(alice);
        core.resolveBuy(room); // 時間到了申請人還是可以結算：1 比 1 不通過
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Rejected));
    }

    function test_BuyVoteClearedWhenTurnEnds() public {
        _apply(T1);
        vm.prank(alice);
        core.endTurn(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.None));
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
        assertEq(core.getPlayer(room, alice).smoke, 30 + 20 + 40); // 開局 30 + 借款 20 + 吸血鬼 40（沒有地，無護盾）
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
        assertEq(core.getPlayer(room, alice).smoke, 30, "smoke also rolled back to start value");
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

    /// @notice 碳債鎖定時也不能借閃電貸發動技能，銷毀碳權降到 100 以下才解鎖
    function test_SmokeLockBlocksFlashCombo() public {
        core.h_setSmoke(room, alice, 120);
        core.h_setChips(room, bob, 20_000); // bob 是首富，劫富濟貧有對象
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.SmokeLocked.selector, 120));
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.RobinHood, 0));

        core.h_giveCarbon(alice, 1);
        vm.startPrank(alice);
        core.retireCarbon(room, 1); // 120 - 25 = 95
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.RobinHood, 0)); // 解鎖了
        vm.stopPrank();
    }

    function test_LandlordProducesCarbon() public {
        core.h_setTile(room, T1, alice, 2);
        core.h_setTile(room, T5, alice, 1);
        vm.prank(alice);
        core.rollDice(room);
        assertEq(carbon.balanceOf(alice), 3);
    }

    // ───────────── 碳權交易所（x·y=k AMM） ─────────────

    uint256 constant ANY = type(uint256).max;

    function _pool() internal view returns (uint256 c, uint256 y) {
        return core.getPool(room);
    }

    function _flash1(MonopolyCore.CarbonOp op, uint256 amount, uint256 limit)
        internal
        pure
        returns (MonopolyCore.CarbonAction[] memory a)
    {
        a = new MonopolyCore.CarbonAction[](1);
        a[0] = MonopolyCore.CarbonAction(op, amount, limit);
    }

    function _buyRetire(uint256 amount) internal pure returns (MonopolyCore.CarbonAction[] memory a) {
        a = new MonopolyCore.CarbonAction[](2);
        a[0] = MonopolyCore.CarbonAction(MonopolyCore.CarbonOp.Buy, amount, ANY);
        a[1] = MonopolyCore.CarbonAction(MonopolyCore.CarbonOp.Retire, amount, 0);
    }

    function test_PoolSeededAtStart() public view {
        (uint256 c, uint256 y) = _pool();
        assertEq(c, 40);
        assertEq(y, 8_000);
        assertEq(carbon.balanceOf(address(core)), 40);
    }

    /// @notice 買 2 片：ceil(8000×2/38) = 422，加 1% 手續費 ceil(4.22) = 5 → 427；再買一次更貴
    function test_BuyCarbonFollowsCurve() public {
        vm.prank(bob);
        core.buyCarbon(room, 2, ANY);
        assertEq(carbon.balanceOf(bob), 2);
        assertEq(core.getPlayer(room, bob).chips, 10_000 - 427);
        (uint256 c, uint256 y) = _pool();
        assertEq(c, 38);
        assertEq(y, 8_427);
        assertGt(core.quoteBuy(room, 2), 427);
    }

    /// @notice 賣 5 片：floor(8000×5/45) = 888，扣手續費 ceil(8.88) = 9 → 879
    function test_SellCarbonFollowsCurve() public {
        core.h_giveCarbon(alice, 5);
        vm.prank(alice);
        core.sellCarbon(room, 5, 0);
        assertEq(core.getPlayer(room, alice).chips, 10_000 + 879);
        (uint256 c, uint256 y) = _pool();
        assertEq(c, 45);
        assertEq(y, 7_121);
    }

    /// @notice 買了馬上賣回去一定虧，池子的 k 只會變大
    function test_RoundTripNeverProfits() public {
        (uint256 c0, uint256 y0) = _pool();
        vm.startPrank(bob);
        core.buyCarbon(room, 5, ANY);
        core.sellCarbon(room, 5, 0);
        vm.stopPrank();
        assertLt(core.getPlayer(room, bob).chips, 10_000);
        (uint256 c1, uint256 y1) = _pool();
        assertGt(c1 * y1, c0 * y0);
    }

    function test_BuySlippageReverts() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.Slippage.selector, 426, 427));
        core.buyCarbon(room, 2, 426);
    }

    function test_SellSlippageReverts() public {
        core.h_giveCarbon(alice, 5);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.Slippage.selector, 880, 879));
        core.sellCarbon(room, 5, 880);
    }

    function test_CannotDrainPool() public {
        core.h_setChips(room, bob, 1_000_000);
        vm.prank(bob);
        vm.expectRevert(MonopolyCore.PoolDepleted.selector);
        core.buyCarbon(room, 40, ANY);
        vm.prank(bob);
        core.buyCarbon(room, 39, ANY); // 留 1 片可以
        (uint256 c,) = _pool();
        assertEq(c, 1);
    }

    function test_SellNeedsCarbon() public {
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.InsufficientCarbon.selector);
        core.sellCarbon(room, 1, 0);
    }

    function test_PoolsSeparatePerRoom() public {
        vm.prank(bob);
        uint256 room2 = core.createRoom();
        vm.prank(carol);
        core.joinRoom(room2);
        vm.prank(bob);
        core.startGame(room2);

        vm.prank(bob);
        core.buyCarbon(room2, 10, ANY);
        (uint256 c,) = _pool();
        assertEq(c, 40); // 第一個房間不受影響
        (uint256 c2,) = core.getPool(room2);
        assertEq(c2, 30);
    }

    // ───────────── 碳權閃電貸 ─────────────

    /// @notice 價格 200 < 補貼 300：借 2,000 → 買 7 片（1,714）→ 銷毀領 2,100 → 還 2,100，淨賺 286
    function test_CarbonFlashArbitrage() public {
        vm.prank(alice);
        core.carbonFlash(room, 2_000, _buyRetire(7));
        MonopolyCore.PlayerState memory p = core.getPlayer(room, alice);
        assertEq(p.chips, 10_000 - 1_714 + 2_100 - 100);
        assertEq(p.smoke, 0); // 30 + 20 - 175
        assertEq(p.retired, 0); // 閃電貸裡的銷毀不計入淨零進度
        (uint256 c, uint256 y) = _pool();
        assertEq(c, 33);
        assertEq(y, 8_000 + 1_714 + 100); // 買入付的松果 + 閃電貸手續費
    }

    /// @notice 還不出錢 → 整筆回滾：池子、黑煙、松果、碳權、使用次數全部還原
    function test_CarbonFlashRevertsWhenCannotRepay() public {
        core.h_setChips(room, alice, 0);
        // 借 5,000、買 10 片花 2,694，手上剩 2,306，要還 5,250
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.RepayFailed.selector, 5_250, 2_306));
        core.carbonFlash(room, 5_000, _flash1(MonopolyCore.CarbonOp.Buy, 10, ANY));

        (uint256 c, uint256 y) = _pool();
        assertEq(c, 40);
        assertEq(y, 8_000);
        assertEq(core.getPlayer(room, alice).smoke, 30);
        assertEq(core.getPlayer(room, alice).chips, 0);
        assertEq(carbon.balanceOf(alice), 0);
        assertEq(core.carbonFlashRound(room, alice), 0);
    }

    function test_CarbonFlashOncePerRound() public {
        vm.startPrank(alice);
        core.carbonFlash(room, 1_000, _buyRetire(1));
        vm.expectRevert(MonopolyCore.CarbonFlashUsed.selector);
        core.carbonFlash(room, 1_000, _buyRetire(1));
        vm.stopPrank();

        core.h_setRound(room, 2);
        vm.prank(alice);
        core.carbonFlash(room, 1_000, _buyRetire(1));
    }

    /// @notice 不是自己的回合、而且被碳債鎖定，也能用碳權閃電貸自救
    function test_CarbonFlashOffTurnRescuesSmokeLock() public {
        core.h_setSmoke(room, bob, 150);
        vm.prank(bob);
        core.carbonFlash(room, 3_000, _buyRetire(3));
        assertEq(core.getPlayer(room, bob).smoke, 95); // 150 + 20 - 75
    }

    function test_CarbonFlashRetireDoesNotWinNetZero() public {
        core.h_giveCarbon(carol, 20);
        vm.prank(carol);
        core.carbonFlash(room, 0, _flash1(MonopolyCore.CarbonOp.Retire, 20, 0));
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing));
        assertEq(core.getPlayer(room, carol).retired, 0);
        assertEq(core.getPlayer(room, carol).chips, 10_000 + 6_000);
    }

    function test_CarbonFlashBorrowCappedByPool() public {
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.BorrowTooLarge.selector);
        core.carbonFlash(room, 8_001, _buyRetire(1));
    }

    function test_CarbonFlashSlippageReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.Slippage.selector, 426, 427));
        core.carbonFlash(room, 1_000, _flash1(MonopolyCore.CarbonOp.Buy, 2, 426));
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
        core.sellCarbon(room, 1, 0);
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

    /// @notice 大家都還是開局的 30 黑煙 → 沒有唯一的黑煙王，重稅落空，不會隨便打到第一位玩家
    function test_HeavyTaxSkipsWhenTopSmokeTied() public {
        core.h_setRound(room, 3);
        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.HeavyTax);
        vm.prank(alice);
        dao.vote(id, true);
        core.h_setRound(room, 4);
        dao.execute(id);
        assertEq(core.getPlayer(room, alice).chips, 10_000);
        assertEq(core.getPlayer(room, bob).chips, 10_000);
        assertEq(core.getPlayer(room, carol).chips, 10_000);
    }

    function test_OnlyDaoCanApplyBills() public {
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.applyHeavyTax(room);
    }
}
