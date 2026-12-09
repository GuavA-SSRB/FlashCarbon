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
        rooms[roomId].upgraded = false; // 模擬新的一次停留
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

    function h_setSpec(uint256 roomId, uint8 tile, Spec spec) external {
        rooms[roomId].specs[tile] = spec;
    }

    function h_setPool(uint256 roomId, uint8 pool, uint256 c, uint256 y) external {
        pools[roomId][pool] = Pool(c, y);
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

        room = _create(alice, "alice");
        vm.prank(bob);
        core.joinRoom(room, "bob");
        vm.prank(carol);
        core.joinRoom(room, "carol");
        vm.prank(alice);
        core.startGame(room);
    }

    /// 用下一個房號建房（前端會先讀 roomCount 再推導房主錢包）
    function _create(address host, string memory nickname) internal returns (uint256 id) {
        id = core.roomCount() + 1;
        vm.prank(host);
        core.createRoom(id, nickname);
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
        (address host, MonopolyCore.Status st,,, uint16 round,,,, address[] memory ps,,) = core.getRoom(room);
        assertEq(host, alice);
        assertEq(uint8(st), uint8(MonopolyCore.Status.Playing));
        assertEq(round, 1);
        assertEq(ps.length, 3);
        assertEq(core.getPlayer(room, bob).chips, 5_000);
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

    function test_NicknamesStoredPerRoom() public {
        assertEq(core.nicknames(room, alice), "alice");
        assertEq(core.nicknames(room, bob), "bob");
        // 不同房間可以用一樣的綽號
        uint256 room2 = _create(bob, "alice");
        assertEq(core.nicknames(room2, bob), "alice");
    }

    function test_CreateRoomMustUseNextId() public {
        uint256 next = core.roomCount() + 1;
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.BadRoom.selector));
        core.createRoom(next + 1, "bob");
        // 編號被別人搶先用掉後，舊的編號也不能再建
        vm.prank(bob);
        core.createRoom(next, "bob");
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.BadRoom.selector));
        core.createRoom(next, "carol");
    }

    function test_NicknameTakenAndLength() public {
        uint256 r = _create(bob, unicode"同名");
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NicknameTaken.selector));
        core.joinRoom(r, unicode"同名");
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.BadNickname.selector));
        core.joinRoom(r, "");
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.BadNickname.selector));
        core.joinRoom(r, "1234567890123456789012345"); // 25 位元組
        vm.prank(carol);
        core.joinRoom(r, unicode"八個中文字的綽號"); // 24 位元組剛好可以
        // 失敗的嘗試不會佔用綽號
        vm.prank(alice);
        core.joinRoom(r, "carol");
    }

    function test_SixPlayersThenRoomFull() public {
        address[6] memory ps =
            [makeAddr("p1"), makeAddr("p2"), makeAddr("p3"), makeAddr("p4"), makeAddr("p5"), makeAddr("p6")];
        uint256 r = _create(ps[0], "p0");
        string[6] memory names = ["p0", "p1", "p2", "p3", "p4", "p5"];
        for (uint256 i = 1; i < 6; i++) {
            vm.prank(ps[i]);
            core.joinRoom(r, names[i]);
        }
        assertEq(core.MAX_PLAYERS(), 6);
        vm.prank(makeAddr("p7"));
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.RoomFull.selector));
        core.joinRoom(r, "p6");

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
        (,,,, uint16 round,,,, address[] memory players,,) = core.getRoom(r);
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
        core.applyBuy(room, MonopolyCore.Spec.Commerce);
        vm.prank(bob);
        core.voteBuy(room, true);
        vm.prank(carol);
        core.voteBuy(room, true);
        vm.startPrank(alice);
        core.resolveBuy(room);
        core.upgradeTile(room);
        vm.stopPrank();
        (address[24] memory owners, uint8[24] memory levels, MonopolyCore.Spec[24] memory specs) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(levels[T1], 2);
        assertEq(uint8(specs[T1]), uint8(MonopolyCore.Spec.Commerce), "spec chosen at apply time");
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 800 - 400);
    }

    /// @notice 六種基礎價都依目前價值計費，連續升級時同步累計價值。
    function test_UpgradeCostUsesCurrentValue() public {
        uint256[6] memory bases = [uint256(800), 1000, 1200, 1400, 1600, 1800];
        for (uint8 tile; tile < 24; tile++) {
            (MonopolyCore.TileKind kind, uint8 group, uint256 base) = core.tileInfo(tile);
            if (kind != MonopolyCore.TileKind.Property) continue;
            assertEq(base, bases[group]);
            core.h_setTile(room, tile, alice, 1);
            core.h_land(room, alice, tile);
            core.h_setChips(room, alice, 10_000);
            vm.startPrank(alice);
            core.upgradeTile(room);
            uint256 first = base / 2;
            assertEq(core.getPlayer(room, alice).chips, 10_000 - first);
            assertEq(core.tileValue(tile, 2), base + first);
            vm.stopPrank();
            core.h_land(room, alice, tile); // 每次停留最多升一級，模擬再次停在這格
            vm.startPrank(alice);
            core.upgradeTile(room);
            uint256 second = (base + first) / 2;
            assertEq(core.getPlayer(room, alice).chips, 10_000 - first - second);
            assertEq(core.tileValue(tile, 3), base + first + second);
            assertEq(core.rentOf(tile, 3), base / 5 * 3);
            vm.stopPrank();
            core.h_land(room, alice, tile);
            vm.startPrank(alice);
            vm.expectRevert(abi.encodeWithSelector(MonopolyCore.MaxLevel.selector));
            core.upgradeTile(room);
            vm.stopPrank();
        }
    }

    function test_SecondUpgradeRequiresHigherCost() public {
        core.h_setTile(room, 23, alice, 2); // 雨林，基礎價 1800
        core.h_land(room, alice, 23);
        core.h_setChips(room, alice, 1_349);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.InsufficientChips.selector, 1_350, 1_349));
        core.upgradeTile(room);
        (, uint8[24] memory levels,) = core.getBoard(room);
        assertEq(levels[23], 2);
        assertEq(core.getPlayer(room, alice).chips, 1_349);
    }

    /// @notice 每回合最多升一級：同回合第二次升級 revert，下一回合再停在這格可以再升。
    function test_UpgradeOncePerTurn() public {
        core.h_setTile(room, T1, alice, 1);
        core.h_land(room, alice, T1);
        vm.startPrank(alice);
        core.upgradeTile(room);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.AlreadyUpgraded.selector));
        core.upgradeTile(room);
        (,,,,,,,,,, bool upgraded) = core.getRoom(room);
        assertTrue(upgraded);
        core.endTurn(room);
        vm.stopPrank();
        (,,,,,,,,,, upgraded) = core.getRoom(room);
        assertFalse(upgraded, "reset when the turn ends");

        core.h_land(room, bob, 0);
        vm.prank(bob);
        core.endTurn(room);
        core.h_land(room, carol, 0);
        vm.prank(carol);
        core.endTurn(room);

        core.h_land(room, alice, T1);
        vm.prank(alice);
        core.upgradeTile(room);
        (, uint8[24] memory levels,) = core.getBoard(room);
        assertEq(levels[T1], 3);
    }

    function test_VampirePaysUpdatedLevelThreeValue() public {
        core.h_setTile(room, 23, bob, 3);
        assertEq(core.tileValue(23, 3), 4_050);
        vm.prank(alice);
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.Vampire, 23));
        assertEq(core.getPlayer(room, bob).chips, 5_000 + 4_860);
        assertEq(core.getPlayer(room, alice).chips, 140);
        (address[24] memory owners, uint8[24] memory levels,) = core.getBoard(room);
        assertEq(owners[23], alice);
        assertEq(levels[23], 3);
    }

    // ───────────── 買地投票與黑煙賄選 ─────────────

    function _apply(uint8 tile) internal {
        core.h_land(room, alice, tile);
        vm.prank(alice);
        core.applyBuy(room, MonopolyCore.Spec.Eco);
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
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T1], address(0));
        assertEq(core.getPlayer(room, alice).chips, 5_000, "rejected: no chips spent");
        assertEq(core.getPlayer(room, alice).lastBribeRound, 0, "no offer made, quota kept");

        vm.prank(alice);
        vm.expectRevert(MonopolyCore.AlreadyApplied.selector);
        core.applyBuy(room, MonopolyCore.Spec.Eco);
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
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 800, "still pays chips for the land");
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
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T1], alice);
    }

    /// @notice 時間到、沒有人投票 → 沒投票視同不反對，直接通過並付松果
    function test_NoVotesMeansPassed() public {
        _apply(T1);
        vm.warp(block.timestamp + 31);
        vm.prank(alice);
        core.resolveBuy(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Passed));
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 800, "pays chips for the land");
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

    function test_BuyVotePausesTurnThroughBribing() public {
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 110);
        _apply(T1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TurnPaused.selector));
        core.endTurn(room);

        vm.prank(bob);
        core.voteBuy(room, false);
        vm.prank(carol);
        core.voteBuy(room, true);
        uint256 id = core.getBuyVote(room).id;
        vm.warp(start + 121);
        vm.prank(carol);
        core.advanceIfReady(room, 1, 0, id, MonopolyCore.BuyStatus.Voting);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Bribing));

        vm.prank(bob);
        core.advanceIfReady(room, 1, 0, id, MonopolyCore.BuyStatus.Voting);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Bribing));

        vm.warp(start + 152);
        vm.prank(bob);
        core.advanceIfReady(room, 1, 0, id, MonopolyCore.BuyStatus.Bribing);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.Rejected));

        (,,,,, uint64 resumedStart,,,, uint64 pausedAt,) = core.getRoom(room);
        assertEq(resumedStart, start + 42);
        assertEq(pausedAt, 0);
        vm.warp(start + 161);
        vm.prank(alice);
        core.endTurn(room);
        assertEq(uint8(_buyStatus()), uint8(MonopolyCore.BuyStatus.None));
    }

    function test_AutoResolveBuyWhenVotersAreAbsent() public {
        _apply(T1);
        uint256 id = core.getBuyVote(room).id;
        vm.warp(block.timestamp + 31);
        vm.prank(bob);
        core.advanceIfReady(room, 1, 0, id, MonopolyCore.BuyStatus.Voting);
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(core.getPlayer(room, alice).chips, 4_200);
    }

    function test_SkipTurnAfterTimeout() public {
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 119);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TimeoutNotReached.selector));
        core.skipTurn(room);
        vm.prank(bob);
        core.advanceIfReady(room, 1, 0, 0, MonopolyCore.BuyStatus.None);
        (,, uint8 idx,,,,,,,,) = core.getRoom(room);
        assertEq(idx, 0);

        vm.warp(start + 120);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TurnExpired.selector));
        core.rollDice(room);
        vm.prank(bob);
        core.advanceIfReady(room, 1, 0, 0, MonopolyCore.BuyStatus.None);
        vm.warp(start + 240);
        vm.prank(carol);
        core.advanceIfReady(room, 1, 0, 0, MonopolyCore.BuyStatus.None);
        (,, idx,,,,,,,,) = core.getRoom(room);
        assertEq(idx, 1);
    }

    // ───────────── 閃電貸：原子性回滾 ─────────────

    function test_FlashVampire_Success() public {
        core.h_setTile(room, T5, bob, 1);
        uint256 bobBefore = core.getPlayer(room, bob).chips;

        vm.prank(alice);
        core.flashCombo(room, 5_000, _actions1(MonopolyCore.Skill.Vampire, T5));

        (address[24] memory owners, uint8[24] memory levels,) = core.getBoard(room);
        assertEq(owners[T5], alice);
        assertEq(levels[T5], 2);
        // 補償金 = 1000 × 120% = 1200；利息 = 5000 × 5% = 250
        assertEq(core.getPlayer(room, bob).chips, bobBefore + 1_200);
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 1_200 - 250);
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

        (address[24] memory owners,,) = core.getBoard(room);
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
        (address[24] memory owners,,) = core.getBoard(room);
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
        core.h_setChips(room, bob, 9_000); // bob 是首富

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
        assertEq(core.getPlayer(room, alice).chips, 5_000, "no retire subsidy any more");
        assertEq(core.getPlayer(room, alice).retired, 0, "offsetting smoke is not net-zero progress");
        core.rollDice(room); // 解鎖了
        vm.stopPrank();
    }

    /// @notice 碳債鎖定時也不能借閃電貸發動技能，銷毀碳權降到 100 以下才解鎖
    function test_SmokeLockBlocksFlashCombo() public {
        core.h_setSmoke(room, alice, 120);
        core.h_setChips(room, bob, 9_000); // bob 是首富，劫富濟貧有對象
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.SmokeLocked.selector, 120));
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.RobinHood, 0));

        core.h_giveCarbon(alice, 1);
        vm.startPrank(alice);
        core.retireCarbon(room, 1); // 120 - 25 = 95
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.RobinHood, 0)); // 解鎖了
        vm.stopPrank();
    }

    // ───────────── 保護區特化與擲骰燃料 ─────────────

    /// @notice 生態地每級產 2 片碳權；商業地每級產「基礎價 35%」松果
    function test_YieldBySpec() public {
        core.h_setTile(room, T1, alice, 2); // 生態（預設），800
        core.h_setTile(room, T5, alice, 1);
        core.h_setSpec(room, T5, MonopolyCore.Spec.Commerce); // 商業，1000
        (uint256 c, uint256 y) = core.yieldOf(room, alice);
        assertEq(c, 2 * 2);
        assertEq(y, 350);
    }

    /// @notice 同色系 3 塊都是自己的、而且特化相同 → 產出 × 2；特化不同就沒有加成
    function test_GroupBonusNeedsSameSpec() public {
        core.h_setTile(room, T1, alice, 1);
        core.h_setTile(room, T2, alice, 1);
        core.h_setTile(room, T4, alice, 1);
        (uint256 c,) = core.yieldOf(room, alice);
        assertEq(c, 3 * 2 * 2, "full eco group doubles");

        core.h_setSpec(room, T4, MonopolyCore.Spec.Commerce);
        (uint256 c2, uint256 y2) = core.yieldOf(room, alice);
        assertEq(c2, 2 * 2, "mixed specs: no bonus");
        assertEq(y2, 280);

        core.h_setSpec(room, T1, MonopolyCore.Spec.Commerce);
        core.h_setSpec(room, T2, MonopolyCore.Spec.Commerce);
        (, uint256 y3) = core.yieldOf(room, alice);
        assertEq(y3, 3 * 280 * 2, "full commerce group doubles");
    }

    /// @notice 擲骰一定排放燃料黑煙，手上的碳權（含剛產出的）不會被燒掉
    function test_FuelAlwaysSmoke() public {
        core.h_setTile(room, T1, alice, 1); // 生態 1 級 → 產 2 片
        core.h_giveCarbon(alice, 3);
        vm.expectEmit(true, true, false, true);
        emit MonopolyCore.SmokeAdded(room, alice, 10, 40);
        vm.prank(alice);
        core.rollDice(room);
        assertEq(carbon.balanceOf(alice), 5, "carbon kept, not burned as fuel");
    }

    // ───────────── 銷毀碳權：抵銷黑煙的不算淨零進度 ─────────────

    /// @notice 黑煙 30 銷毀 3 片：前 2 片（⌈30/25⌉）抵銷黑煙，只有 1 片算進度
    function test_RetireOffsetDoesNotCount() public {
        core.h_giveCarbon(alice, 3);
        vm.expectEmit(true, true, false, true);
        emit MonopolyCore.CarbonRetired(room, alice, 3, 1);
        vm.prank(alice);
        core.retireCarbon(room, 3);
        assertEq(core.getPlayer(room, alice).smoke, 0);
        assertEq(core.getPlayer(room, alice).retired, 1);
    }

    /// @notice 黑煙 10 銷毀 1 片：那 1 片拿去抵銷（多抵的 15 浪費掉），進度 +0
    function test_RetirePartialOffsetCountsNothing() public {
        core.h_setSmoke(room, alice, 10);
        core.h_giveCarbon(alice, 1);
        vm.prank(alice);
        core.retireCarbon(room, 1);
        assertEq(core.getPlayer(room, alice).smoke, 0);
        assertEq(core.getPlayer(room, alice).retired, 0);
    }

    /// @notice 黑煙 0 時銷毀，每片都算進度
    function test_RetireWhenCleanCountsAll() public {
        core.h_setSmoke(room, alice, 0);
        core.h_giveCarbon(alice, 4);
        vm.prank(alice);
        core.retireCarbon(room, 4);
        assertEq(core.getPlayer(room, alice).retired, 4);
    }

    // ───────────── 碳權交易所（森林、城市兩個 x·y=k AMM） ─────────────

    uint256 constant ANY = type(uint256).max;
    uint8 constant FOREST = 0;
    uint8 constant CITY = 1;
    uint8 constant CITY_TILE = 13;

    function _pool(uint8 pool) internal view returns (uint256 c, uint256 y) {
        return core.getPool(room, pool);
    }

    function _act(MonopolyCore.CarbonOp op, uint8 pool, uint256 amount, uint256 limit)
        internal
        pure
        returns (MonopolyCore.CarbonAction memory)
    {
        return MonopolyCore.CarbonAction(op, pool, amount, limit);
    }

    function _flash1(MonopolyCore.CarbonOp op, uint8 pool, uint256 amount, uint256 limit)
        internal
        pure
        returns (MonopolyCore.CarbonAction[] memory a)
    {
        a = new MonopolyCore.CarbonAction[](1);
        a[0] = _act(op, pool, amount, limit);
    }

    /// @dev 在 buyPool 買 n 片、在 sellPool 賣 n 片：碳權數量不變
    function _arb(uint8 buyPool, uint8 sellPool, uint256 n) internal pure returns (MonopolyCore.CarbonAction[] memory a) {
        a = new MonopolyCore.CarbonAction[](2);
        a[0] = _act(MonopolyCore.CarbonOp.Buy, buyPool, n, ANY);
        a[1] = _act(MonopolyCore.CarbonOp.Sell, sellPool, n, 0);
    }

    function test_PoolsSeededAtStart() public view {
        (uint256 c, uint256 y) = _pool(FOREST);
        assertEq(c, 30);
        assertEq(y, 6_000);
        (c, y) = _pool(CITY);
        assertEq(c, 15);
        assertEq(y, 3_000);
        assertEq(carbon.balanceOf(address(core)), 45);
    }

    function test_PoolOfTile() public view {
        assertEq(core.poolOfTile(0), FOREST);
        assertEq(core.poolOfTile(11), FOREST);
        assertEq(core.poolOfTile(12), CITY);
        assertEq(core.poolOfTile(23), CITY);
    }

    /// @notice 在森林買 2 片：ceil(6000×2/28) = 429，加 1% 手續費 ceil(4.29) = 5 → 434；再買一次更貴
    function test_BuyCarbonFollowsCurve() public {
        vm.prank(bob);
        core.buyCarbon(room, 2, ANY);
        assertEq(carbon.balanceOf(bob), 2);
        assertEq(core.getPlayer(room, bob).chips, 5_000 - 434);
        (uint256 c, uint256 y) = _pool(FOREST);
        assertEq(c, 28);
        assertEq(y, 6_434);
        assertGt(core.quoteBuy(room, FOREST, 2), 434);
    }

    /// @notice 在森林賣 5 片：floor(6000×5/35) = 857，扣手續費 ceil(8.57) = 9 → 848
    function test_SellCarbonFollowsCurve() public {
        core.h_giveCarbon(alice, 5);
        vm.prank(alice);
        core.sellCarbon(room, 5, 0);
        assertEq(core.getPlayer(room, alice).chips, 5_000 + 848);
        (uint256 c, uint256 y) = _pool(FOREST);
        assertEq(c, 35);
        assertEq(y, 5_152);
    }

    /// @notice 一般買賣只能在所在半邊棋盤的交易所：站在城市那半邊就是跟城市池交易
    function test_TradeUsesPoolOfCurrentHalf() public {
        core.h_land(room, bob, CITY_TILE);
        vm.prank(bob);
        core.buyCarbon(room, 2, ANY); // ceil(3000×2/13) = 462，手續費 5 → 467
        assertEq(core.getPlayer(room, bob).chips, 5_000 - 467);
        (uint256 c, uint256 y) = _pool(CITY);
        assertEq(c, 13);
        assertEq(y, 3_467);
        (c, y) = _pool(FOREST);
        assertEq(c, 30, "forest untouched");
        assertEq(y, 6_000);
    }

    /// @notice 買了馬上賣回去一定虧，池子的 k 只會變大
    function test_RoundTripNeverProfits() public {
        (uint256 c0, uint256 y0) = _pool(FOREST);
        vm.startPrank(bob);
        core.buyCarbon(room, 5, ANY);
        core.sellCarbon(room, 5, 0);
        vm.stopPrank();
        assertLt(core.getPlayer(room, bob).chips, 5_000);
        (uint256 c1, uint256 y1) = _pool(FOREST);
        assertGt(c1 * y1, c0 * y0);
    }

    function test_BuySlippageReverts() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.Slippage.selector, 433, 434));
        core.buyCarbon(room, 2, 433);
    }

    function test_SellSlippageReverts() public {
        core.h_giveCarbon(alice, 5);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.Slippage.selector, 849, 848));
        core.sellCarbon(room, 5, 849);
    }

    function test_CannotDrainPool() public {
        core.h_setChips(room, bob, 1_000_000);
        vm.prank(bob);
        vm.expectRevert(MonopolyCore.PoolDepleted.selector);
        core.buyCarbon(room, 30, ANY);
        vm.prank(bob);
        core.buyCarbon(room, 29, ANY); // 留 1 片可以
        (uint256 c,) = _pool(FOREST);
        assertEq(c, 1);
    }

    function test_SellNeedsCarbon() public {
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.InsufficientCarbon.selector);
        core.sellCarbon(room, 1, 0);
    }

    function test_BadPoolReverts() public {
        vm.expectRevert(MonopolyCore.BadPool.selector);
        core.quoteBuy(room, 2, 1);
    }

    function test_PoolsSeparatePerRoom() public {
        uint256 room2 = _create(bob, "bob");
        vm.prank(carol);
        core.joinRoom(room2, "carol");
        vm.prank(bob);
        core.startGame(room2);

        vm.prank(bob);
        core.buyCarbon(room2, 10, ANY);
        (uint256 c,) = _pool(FOREST);
        assertEq(c, 30); // 第一個房間不受影響
        (uint256 c2,) = core.getPool(room2, FOREST);
        assertEq(c2, 20);
    }

    // ───────────── 碳權閃電貸：跨池套利 ─────────────

    /// @notice 森林 200、城市 300：借 434 → 森林買 2 片（434）→ 城市賣 2 片（523）→ 還 434 + 9，淨賺 80
    function test_CarbonFlashArbitrage() public {
        core.h_setPool(room, CITY, 15, 4_500);
        vm.prank(alice); // alice 站在森林那半邊，閃電貸照樣可以用城市池
        core.carbonFlash(room, FOREST, 434, _arb(FOREST, CITY, 2));
        MonopolyCore.PlayerState memory p = core.getPlayer(room, alice);
        assertEq(p.chips, 5_000 + 80);
        assertEq(p.smoke, 30 + 20);
        assertEq(carbon.balanceOf(alice), 0);
        (uint256 c, uint256 y) = _pool(FOREST);
        assertEq(c, 28);
        assertEq(y, 6_000 + 434 + 9); // 買入付的松果 + 閃電貸手續費
        (c, y) = _pool(CITY);
        assertEq(c, 17);
        assertEq(y, 4_500 - 523);
    }

    /// @notice 還不出錢 → 整筆回滾：池子、黑煙、松果、碳權、使用次數全部還原
    function test_CarbonFlashRevertsWhenCannotRepay() public {
        core.h_setChips(room, alice, 0);
        // 同一個池子買 2 賣 2 一定虧：買 434、賣回 423，要還 434 + 9 = 443
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.RepayFailed.selector, 443, 423));
        core.carbonFlash(room, FOREST, 434, _arb(FOREST, FOREST, 2));

        (uint256 c, uint256 y) = _pool(FOREST);
        assertEq(c, 30);
        assertEq(y, 6_000);
        assertEq(core.getPlayer(room, alice).smoke, 30);
        assertEq(core.getPlayer(room, alice).chips, 0);
        assertEq(carbon.balanceOf(alice), 0);
        assertEq(core.carbonFlashRound(room, alice), 0);
    }

    /// @notice 結束時碳權數量要跟開始時一樣：不能用閃電貸到另一半邊的交易所囤貨或出貨
    function test_CarbonFlashMustKeepCarbonBalance() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.CarbonChanged.selector, 0, 1));
        core.carbonFlash(room, FOREST, 1_000, _flash1(MonopolyCore.CarbonOp.Buy, CITY, 1, ANY));

        core.h_giveCarbon(alice, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.CarbonChanged.selector, 2, 0));
        core.carbonFlash(room, FOREST, 1_000, _flash1(MonopolyCore.CarbonOp.Sell, CITY, 2, 0));
    }

    function test_CarbonFlashOncePerRound() public {
        vm.startPrank(alice);
        core.carbonFlash(room, FOREST, 434, _arb(FOREST, FOREST, 2));
        vm.expectRevert(MonopolyCore.CarbonFlashUsed.selector);
        core.carbonFlash(room, FOREST, 434, _arb(FOREST, FOREST, 2));
        vm.stopPrank();

        core.h_setRound(room, 2);
        vm.prank(alice);
        core.carbonFlash(room, FOREST, 500, _arb(FOREST, FOREST, 2));
    }

    /// @notice 不是自己的回合、而且被碳債鎖定，也能用碳權閃電貸
    function test_CarbonFlashOffTurnWhileLocked() public {
        core.h_setSmoke(room, bob, 150);
        core.h_setPool(room, CITY, 15, 4_500);
        vm.prank(bob);
        core.carbonFlash(room, FOREST, 434, _arb(FOREST, CITY, 2));
        assertEq(core.getPlayer(room, bob).chips, 5_000 + 80);
        assertEq(core.getPlayer(room, bob).smoke, 170);
    }

    function test_CarbonFlashBorrowRules() public {
        vm.startPrank(alice);
        vm.expectRevert(MonopolyCore.BorrowTooLarge.selector);
        core.carbonFlash(room, FOREST, 6_001, _arb(FOREST, CITY, 1));
        vm.expectRevert(MonopolyCore.ZeroAmount.selector);
        core.carbonFlash(room, FOREST, 0, _arb(FOREST, CITY, 1));
        vm.expectRevert(MonopolyCore.BadPool.selector);
        core.carbonFlash(room, 2, 100, _arb(FOREST, CITY, 1));
        vm.stopPrank();
    }

    function test_CarbonFlashSlippageReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.Slippage.selector, 433, 434));
        core.carbonFlash(room, FOREST, 1_000, _flash1(MonopolyCore.CarbonOp.Buy, FOREST, 2, 433));
    }

    // ───────────── 勝利條件 ─────────────

    /// @dev 依序結束 alice、bob、carol 的回合（alice 結束前把黑煙設成 aliceSmoke）
    function _round(uint256 aliceSmoke) internal {
        core.h_setSmoke(room, alice, aliceSmoke);
        address[3] memory order = [alice, bob, carol];
        for (uint256 i = 0; i < 3; i++) {
            if (core.roomStatus(room) != MonopolyCore.Status.Playing) return;
            core.h_land(room, order[i], 0);
            vm.prank(order[i]);
            core.endTurn(room);
        }
    }

    function _winType() internal view returns (MonopolyCore.WinType wt, address winner) {
        (,,,,,, winner, wt,,,) = core.getRoom(room);
    }

    /// @dev 先把黑煙清成 0，讓銷毀的每一片都算淨零進度
    function _giveRetired(address who, uint256 n) internal {
        core.h_setSmoke(room, who, 0);
        core.h_giveCarbon(who, n);
        vm.prank(who);
        core.retireCarbon(room, n);
    }

    /// @notice 進度達標當下不會直接獲勝，要連續幾個回合結束時都是 0 黑煙
    function test_NetZeroNeedsCleanTurns() public {
        _giveRetired(alice, core.WIN_RETIRED());
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing), "no instant win");

        _round(0);
        _round(0);
        _round(0);
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing), "only 3 turns so far");

        _round(0); // 第 4 個回合結束
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.NetZero));
        assertEq(winner, alice);
    }

    /// @notice 4 回合中容許 1 回合有黑煙：○ ✕ ○ ○ 達成
    function test_NetZeroToleratesOneDirtyTurn() public {
        _giveRetired(alice, core.WIN_RETIRED());
        _round(0);
        _round(10);
        _round(0);
        _round(0);
        (MonopolyCore.WinType wt,) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.NetZero));
    }

    /// @notice ✕ ✕ ○ ○ 不達成；結算那一回合有黑煙（○ ○ ○ ✕）也不達成
    function test_NetZeroFailsWithTwoDirtyOrDirtyNow() public {
        _giveRetired(alice, core.WIN_RETIRED());
        _round(10);
        _round(10);
        _round(0);
        _round(0);
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing), "x x o o");
        assertFalse(core.netZeroReady(room, alice));

        _round(0); // x o o o
        (MonopolyCore.WinType wt,) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.NetZero));
    }

    function test_NetZeroDirtyFinalTurn() public {
        _giveRetired(alice, core.WIN_RETIRED());
        _round(0);
        _round(0);
        _round(0);
        _round(5); // o o o x
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing));
    }

    /// @notice 0 黑煙回合可以先累積，最後一回合再銷毀到達標；銷毀不夠就不算
    function test_NetZeroCleanTurnsAccumulateBeforeRetiring() public {
        _giveRetired(alice, core.WIN_RETIRED() - 1);
        _round(0);
        _round(0);
        _round(0);
        _round(0);
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing), "one short is not enough");

        _giveRetired(alice, 1);
        _round(0);
        (MonopolyCore.WinType wt,) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.NetZero));
    }

    /// @notice 被跳過的回合也算一個回合
    function test_SkippedTurnCountsForNetZero() public {
        _giveRetired(alice, core.WIN_RETIRED());
        _round(0);
        _round(0);
        _round(0);
        core.h_setSmoke(room, alice, 0);
        vm.warp(block.timestamp + 120);
        vm.prank(bob);
        core.skipTurn(room); // 跳過 alice 的第 4 回合
        (MonopolyCore.WinType wt,) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.NetZero));
    }

    function test_CapitalistVictory() public {
        core.h_setChips(room, bob, 11_900);
        core.h_giveCarbon(bob, 1);
        vm.prank(bob);
        core.sellCarbon(room, 1, 0); // floor(6000/31) = 193，扣手續費 2 → 191
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(winner, bob);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Capitalist));
    }

    // ───────────── 森林議會 DAO ─────────────

    function test_DaoOnlyOnCouncilRounds() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.NotCouncilRound.selector, 1));
        dao.propose(room, GreenDAO.Bill.HeavyTax);
    }

    function _passHeavyTaxAtRoundEnd() internal {
        core.h_setRound(room, 3);
        core.h_setSmoke(room, carol, 100);
        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.HeavyTax);
        vm.prank(alice);
        dao.vote(id, true);
        _round(30);
    }

    function test_HeavyTaxDistributionWinsAtThreshold() public {
        core.h_setChips(room, alice, 11_500);
        core.h_setChips(room, carol, 4_000);
        _passHeavyTaxAtRoundEnd();
        assertEq(core.getPlayer(room, alice).chips, 12_000);
        assertEq(core.getPlayer(room, bob).chips, 5_500);
        assertEq(core.getPlayer(room, carol).chips, 3_000);
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(winner, alice);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Capitalist));
    }

    function test_HeavyTaxDistributionBelowThresholdDoesNotWin() public {
        core.h_setChips(room, alice, 11_499);
        core.h_setChips(room, carol, 4_000);
        _passHeavyTaxAtRoundEnd();
        assertEq(core.getPlayer(room, alice).chips, 11_999);
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing));
    }

    function test_HeavyTaxMultipleQualifiersChooseRichest() public {
        core.h_setChips(room, alice, 11_600);
        core.h_setChips(room, bob, 11_900);
        core.h_setChips(room, carol, 4_000);
        _passHeavyTaxAtRoundEnd();
        assertEq(core.getPlayer(room, alice).chips, 12_100);
        assertEq(core.getPlayer(room, bob).chips, 12_400);
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(winner, bob);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Capitalist));
    }

    function test_DaoAutoExecutesAtRoundEnd() public {
        core.h_setRound(room, 3);
        core.h_setSmoke(room, alice, 80);
        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.HeavyTax);
        vm.prank(alice);
        dao.vote(id, true);

        core.h_land(room, alice, 0);
        vm.prank(alice);
        core.endTurn(room);
        assertEq(core.getPlayer(room, alice).chips, 5_000);
        core.h_land(room, bob, 0);
        vm.prank(bob);
        core.endTurn(room);
        // 投票後換成 bob 是黑煙王，必須向結算當下的 bob 徵稅。
        core.h_setSmoke(room, bob, 100);
        core.h_land(room, carol, 0);
        vm.prank(carol);
        core.endTurn(room);

        assertEq(core.currentRound(room), 4);
        assertEq(core.getPlayer(room, bob).chips, 3_750);
        assertEq(core.getPlayer(room, alice).chips, 5_625);
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.AlreadyExecuted.selector));
        dao.execute(id);
    }

    function test_DaoAutoExecutesAfterTimeout() public {
        core.h_setRound(room, 3);
        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.CarbonLevy);
        vm.prank(alice);
        dao.vote(id, true);
        address[3] memory order = [alice, bob, carol];
        for (uint256 i; i < 3; i++) {
            vm.warp(vm.getBlockTimestamp() + 120);
            vm.prank(order[i]);
            core.advanceIfReady(room, 3, uint8(i), 0, MonopolyCore.BuyStatus.None);
        }
        assertEq(core.currentRound(room), 4);
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 3);
        assertEq(core.getPlayer(room, bob).levyTurnsLeft, 3);
        assertEq(core.getPlayer(room, carol).levyTurnsLeft, 3);
        // 全面碳稅從下一輪各玩家結束自己的回合才開始扣款。
        assertEq(core.getPlayer(room, carol).chips, 5_000);
        _round(60);
        assertEq(core.getPlayer(room, alice).chips, 4_700);
    }

    function test_DaoAutoRejectsTiedOrEmptyVote() public {
        core.h_setRound(room, 3);
        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.HeavyTax);
        vm.prank(alice);
        dao.vote(id, true);
        vm.prank(bob);
        dao.vote(id, false);
        _round(80);
        assertEq(core.getPlayer(room, alice).chips, 5_000);
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.AlreadyExecuted.selector));
        dao.execute(id);

        core.h_setRound(room, 6);
        vm.prank(alice);
        id = dao.propose(room, GreenDAO.Bill.CarbonLevy);
        _round(80);
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 0);
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.AlreadyExecuted.selector));
        dao.execute(id);
    }

    function test_DaoSettlementOnlyCore() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.NotCore.selector));
        dao.settleRound(room, 3);
    }

    function test_DaoHeavyTaxPasses() public {
        core.h_setRound(room, 3);
        core.h_setSmoke(room, bob, 80); // bob 是黑煙王
        _giveRetired(carol, 2); // carol 聲譽 2 → 權重 3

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
        // bob 5000 × 25% = 1250，alice、carol 各分 625
        assertEq(core.getPlayer(room, bob).chips, 3_750);
        assertEq(core.getPlayer(room, alice).chips, 5_625);
    }

    function _passLevy() internal {
        core.h_setRound(room, 3);
        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.CarbonLevy);
        vm.prank(alice);
        dao.vote(id, true);
        core.h_setRound(room, 4);
        dao.execute(id);
    }

    /// @notice 全面碳稅：每人接下來 3 個自己的回合，回合結束時繳「黑煙 × 5」，黑煙 0 不用繳
    function test_DaoCarbonLevy() public {
        _passLevy();
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 3);

        core.h_setSmoke(room, bob, 0);
        _round(60); // alice 繳 300；bob 黑煙 0 不用繳；carol 開局 30 繳 150
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 300);
        assertEq(core.getPlayer(room, bob).chips, 5_000);
        assertEq(core.getPlayer(room, carol).chips, 5_000 - 150);
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 2);

        _round(60);
        _round(60);
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 900);
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 0);

        _round(60); // 3 回合過了，不再繳
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 900);
    }

    /// @notice 松果不夠就繳光；再次通過會重新計算為 3 回合，不疊加
    function test_DaoCarbonLevyCapsAndResets() public {
        _passLevy();
        core.h_setChips(room, alice, 100);
        _round(60);
        assertEq(core.getPlayer(room, alice).chips, 0);

        core.h_setRound(room, 6);
        vm.prank(alice);
        uint256 id = dao.propose(room, GreenDAO.Bill.CarbonLevy);
        vm.prank(alice);
        dao.vote(id, true);
        core.h_setRound(room, 7);
        dao.execute(id);
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 3);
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
        assertEq(core.getPlayer(room, alice).chips, 5_000);
        assertEq(core.getPlayer(room, bob).chips, 5_000);
        assertEq(core.getPlayer(room, carol).chips, 5_000);
    }

    function test_OnlyDaoCanApplyBills() public {
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.applyHeavyTax(room);
        vm.prank(alice);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.applyCarbonLevy(room);
    }
}
