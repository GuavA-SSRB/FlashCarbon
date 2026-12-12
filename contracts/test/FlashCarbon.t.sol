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

    function h_setPosition(uint256 roomId, address who, uint8 tile) external {
        states[roomId][who].position = tile;
    }

    /// @dev 和 buyTile 一樣：有地主時地價是基礎價、原地主是 owner
    function h_setTile(uint256 roomId, uint8 tile, address owner, uint8 level) external {
        Room storage r = rooms[roomId];
        (,, uint256 base) = tileInfo(tile);
        r.owners[tile] = owner;
        r.levels[tile] = level;
        r.prices[tile] = owner == address(0) ? 0 : base;
        r.firstOwners[tile] = owner;
        r.buybacks[tile] = 0;
    }

    function h_setPrice(uint256 roomId, uint8 tile, uint256 price) external {
        rooms[roomId].prices[tile] = price;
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

    /// 直接把碳權數量設成 amount（例如清掉開局的後手補償）
    function h_setCarbon(address who, uint256 amount) external {
        uint256 had = carbon.balanceOf(who);
        if (had > amount) carbon.retire(who, had - amount);
        else carbon.mint(who, amount - had);
    }

    function h_setSpec(uint256 roomId, uint8 tile, Spec spec) external {
        rooms[roomId].specs[tile] = spec;
    }

    function h_setPool(uint256 roomId, uint8 pool, uint256 c, uint256 y) external {
        pools[roomId][pool] = Pool(c, y);
    }

    function h_maybeInject(uint256 roomId, uint256 rnd) external {
        _maybeInject(roomId, rooms[roomId], rnd);
    }

    // 下面是把 internal 的常數和函式包成 external，給測試讀
    function h_MAX_PLAYERS() external pure returns (uint256) {
        return MAX_PLAYERS;
    }

    function h_WIN_RETIRED() external pure returns (uint256) {
        return WIN_RETIRED;
    }

    function h_poolOfTile(uint8 tile) external pure returns (uint8) {
        return poolOfTile(tile);
    }

    function h_tileInfo(uint8 tile) external pure returns (TileKind kind, uint8 group, uint256 price) {
        return tileInfo(tile);
    }

    function h_quoteBuy(uint256 roomId, uint8 pool, uint256 amount) external view returns (uint256) {
        return quoteBuy(roomId, pool, amount);
    }

    function h_quoteSell(uint256 roomId, uint8 pool, uint256 amount) external view returns (uint256) {
        return quoteSell(roomId, pool, amount);
    }

    function h_landPrice(uint256 roomId, uint8 tile) external view returns (uint256) {
        return landPrice(roomId, tile);
    }

    function h_tileValue(uint256 roomId, uint8 tile) external view returns (uint256) {
        return tileValue(roomId, tile);
    }

    function h_rentOf(uint256 roomId, uint8 tile) external view returns (uint256) {
        return rentOf(roomId, tile);
    }
}

/// @dev 測試用：直接指定這一回合的法案，不用等一輪結束時隨機抽
contract TestDAO is GreenDAO {
    constructor(MonopolyCore core_) GreenDAO(core_) {}

    function h_open(uint256 roomId, Bill bill) external returns (uint256) {
        _open(roomId, core.currentRound(roomId), bill);
        return proposalCount;
    }
}

contract FlashCarbonTest is Test {
    CarbonToken carbon;
    TestCore core;
    TestDAO dao;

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
        dao = new TestDAO(core);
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

    /// @notice 後手補償：第 i 位（從 0 算）開局拿到 i × 3 片碳權，交易所的存量不受影響
    function test_LateSeatCarbon() public view {
        assertEq(carbon.balanceOf(alice), 0, "first seat");
        assertEq(carbon.balanceOf(bob), 3, "second seat");
        assertEq(carbon.balanceOf(carol), 6, "third seat");
        assertEq(carbon.balanceOf(address(core)), 45, "pools unchanged");
    }

    function test_StartState() public view {
        (address host, MonopolyCore.Status st,,, uint16 round,,,, address[] memory ps,) = core.getRoom(room);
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
        assertEq(core.h_MAX_PLAYERS(), 6);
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
        (,,,, uint16 round,,,, address[] memory players,) = core.getRoom(r);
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

    /// @notice 踩到空地直接用基礎價買下，不用投票；買地就是蓋到 1 級，算這回合的升級，不能馬上再升
    function test_BuyAndUpgradeTile() public {
        core.h_land(room, alice, T1);
        vm.startPrank(alice);
        core.buyTile(room, MonopolyCore.Spec.Commerce);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.AlreadyUpgraded.selector));
        core.upgradeTile(room);
        vm.stopPrank();
        (address[24] memory owners, uint8[24] memory levels, MonopolyCore.Spec[24] memory specs) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(levels[T1], 1);
        assertEq(uint8(specs[T1]), uint8(MonopolyCore.Spec.Commerce), "spec chosen when buying");
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 800);
        (uint256[24] memory prices, address[24] memory firstOwners,) = core.getLand(room);
        assertEq(prices[T1], 800, "land price starts at base price");
        assertEq(firstOwners[T1], alice);
    }

    function test_BuyTileRules() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.MustRollFirst.selector));
        core.buyTile(room, MonopolyCore.Spec.Eco);

        core.h_land(room, alice, 3); // 機會格
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotForSale.selector));
        core.buyTile(room, MonopolyCore.Spec.Eco);

        core.h_setTile(room, T1, bob, 1);
        core.h_land(room, alice, T1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotForSale.selector));
        core.buyTile(room, MonopolyCore.Spec.Eco);

        core.h_land(room, alice, T2);
        core.h_setChips(room, alice, 799);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.InsufficientChips.selector, 800, 799));
        core.buyTile(room, MonopolyCore.Spec.Eco);
    }

    /// @notice 六種基礎價都依目前價值計費，連續升級時同步累計價值。
    function test_UpgradeCostUsesCurrentValue() public {
        uint256[6] memory bases = [uint256(800), 1000, 1200, 1400, 1600, 1800];
        for (uint8 tile; tile < 24; tile++) {
            (MonopolyCore.TileKind kind, uint8 group, uint256 base) = core.h_tileInfo(tile);
            if (kind != MonopolyCore.TileKind.Property) continue;
            assertEq(base, bases[group]);
            core.h_setTile(room, tile, alice, 1);
            core.h_land(room, alice, tile);
            core.h_setChips(room, alice, 10_000);
            vm.startPrank(alice);
            core.upgradeTile(room);
            uint256 first = base / 2;
            assertEq(core.getPlayer(room, alice).chips, 10_000 - first);
            assertEq(core.h_tileValue(room, tile), base + first);
            vm.stopPrank();
            core.h_land(room, alice, tile); // 每次停留最多升一級，模擬再次停在這格
            vm.startPrank(alice);
            core.upgradeTile(room);
            uint256 second = (base + first) / 2;
            assertEq(core.getPlayer(room, alice).chips, 10_000 - first - second);
            assertEq(core.h_tileValue(room, tile), base + first + second);
            assertEq(core.h_rentOf(room, tile), base / 5 * 3);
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
        (,,,,,,,,, bool upgraded) = core.getRoom(room);
        assertTrue(upgraded);
        core.endTurn(room);
        vm.stopPrank();
        (,,,,,,,,, upgraded) = core.getRoom(room);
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

    /// @notice 吸血鬼搶 3 級地：付「含升級價值 × 120%」，地主的升級投資拿得回來；地價漲 120%，
    ///         已經 3 級不再升級，所以之後的 tileValue 等於付出的金額
    function test_VampirePaysValueWithUpgrades() public {
        core.h_setTile(room, 23, bob, 3);
        assertEq(core.h_tileValue(room, 23), 4_050);
        vm.prank(alice);
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.Vampire, 23));
        assertEq(core.getPlayer(room, bob).chips, 5_000 + 4_860);
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 4_860);
        (address[24] memory owners, uint8[24] memory levels,) = core.getBoard(room);
        assertEq(owners[23], alice);
        assertEq(levels[23], 3);
        (uint256[24] memory prices, address[24] memory firstOwners, uint8[24] memory buybacks) = core.getLand(room);
        assertEq(prices[23], 2_160, "land price itself rises 120%");
        assertEq(core.h_tileValue(room, 23), 4_860, "value equals what was paid");
        assertEq(firstOwners[23], alice, "vampire makes the attacker the new owner (no land war)");
        assertEq(buybacks[23], 0, "vampire does not count as a buyback");
        assertEq(core.h_rentOf(room, 23), 2_160 / 5 * 3);
    }

    // ───────────── 高價收購與地價 ─────────────

    /// @notice 踩到別人的地：付過路費，然後可以用目前價值（含升級）× 120% 收購，地主不能拒絕、不排黑煙，等級與特化不變
    function test_TakeoverPaysPremiumKeepsLevelAndSpec() public {
        core.h_setTile(room, T5, bob, 2); // 價值 1000 + 500
        core.h_setSpec(room, T5, MonopolyCore.Spec.Commerce);
        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.takeoverTile(room);

        assertEq(core.getPlayer(room, alice).chips, 5_000 - 1_800);
        assertEq(core.getPlayer(room, bob).chips, 5_000 + 1_800);
        assertEq(core.getPlayer(room, alice).smoke, 30, "no smoke");
        (address[24] memory owners, uint8[24] memory levels, MonopolyCore.Spec[24] memory specs) = core.getBoard(room);
        assertEq(owners[T5], alice);
        assertEq(levels[T5], 2, "takeover does not upgrade");
        assertEq(uint8(specs[T5]), uint8(MonopolyCore.Spec.Commerce));
        (uint256[24] memory prices, address[24] memory firstOwners, uint8[24] memory buybacks) = core.getLand(room);
        assertEq(prices[T5], 1_200, "land price itself rises 120%");
        assertEq(core.h_tileValue(room, T5), 1_800, "value equals what was paid");
        assertEq(firstOwners[T5], bob);
        assertEq(buybacks[T5], 0);
    }

    /// @notice 收購 3 級地：地主拿到含升級價值 × 120%，之後的 tileValue 等於付出的金額
    function test_TakeoverLevelThreePaysUpgrades() public {
        core.h_setTile(room, 23, bob, 3); // 1800 → 2700 → 4050
        core.h_land(room, alice, 23);
        vm.expectEmit(true, true, true, true);
        emit MonopolyCore.TileTakenOver(room, alice, bob, 23, 4_860, false);
        vm.prank(alice);
        core.takeoverTile(room);
        assertEq(core.getPlayer(room, bob).chips, 5_000 + 4_860);
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 4_860);
        assertEq(core.h_landPrice(room, 23), 2_160);
        assertEq(core.h_tileValue(room, 23), 4_860);
    }

    /// @notice 地價漲了，過路費、升級費、下一次收購價都跟著漲
    function test_LandPriceDrivesRentUpgradeAndNextTakeover() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.takeoverTile(room); // 1000 → 1200
        assertEq(core.h_rentOf(room, T5), 240);
        assertEq(core.h_tileValue(room, T5), 1_200);

        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.upgradeTile(room); // 升級費 = 1200 / 2
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 1_200 - 600);
        assertEq(core.h_rentOf(room, T5), 480);
        assertEq(core.h_tileValue(room, T5), 1_800);

        // carol 收購：1200 × 120% = 1440（升級投入不算進地價），等級維持 2
        _takeover(carol, T5);
        assertEq(core.h_landPrice(room, T5), 1_440);
        assertEq(core.h_rentOf(room, T5), 576);
        assertEq(core.h_tileValue(room, T5), 2_160);
    }

    /// @notice 收購的價格：每次易手都是「目前地價 × 120%」，搶地戰連續易手會複利上漲
    function test_TakeoverPriceCompounds() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.takeoverTile(room); // bob → alice：1200
        vm.prank(bob);
        core.buybackTile(room, true); // alice → bob：1440（地主買回第 1 次）
        (uint256[24] memory prices,, uint8[24] memory buybacks) = core.getLand(room);
        assertEq(prices[T5], 1_440);
        assertEq(buybacks[T5], 1);
    }

    function test_TakeoverRules() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.MustRollFirst.selector));
        core.takeoverTile(room);

        core.h_land(room, alice, T1); // 空地
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotTakeoverable.selector));
        core.takeoverTile(room);

        core.h_setTile(room, T1, alice, 1); // 自己的地
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotTakeoverable.selector));
        core.takeoverTile(room);

        core.h_setTile(room, T5, bob, 1);
        core.h_land(room, alice, T5);
        core.h_setChips(room, alice, 1_199);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.InsufficientChips.selector, 1_200, 1_199));
        core.takeoverTile(room);

        core.h_setChips(room, alice, 5_000);
        core.h_setSmoke(room, alice, 101);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.SmokeLocked.selector, 101));
        core.takeoverTile(room);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotYourTurn.selector));
        core.takeoverTile(room);
    }

    /// @notice 收購讓地主的松果達到門檻 → 地主立刻資本家勝利
    function test_TakeoverCanMakeSellerWin() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_setChips(room, bob, 10_800);
        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.takeoverTile(room);
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(winner, bob);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Capitalist));
    }

    /// @dev 把回合交給 who（中間的人直接結束回合）
    function _passTo(address who) internal {
        for (uint256 i = 0; i < 3; i++) {
            (,, uint8 idx,,,,,, address[] memory ps,) = core.getRoom(room);
            if (ps[idx] == who) return;
            core.h_land(room, ps[idx], 0);
            vm.prank(ps[idx]);
            core.endTurn(room);
        }
    }

    /// @dev who 站在 tile 上高價收購（先把三人的松果都重設成 5,000，避免地主收錢後觸發資本家勝利）
    function _takeover(address who, uint8 tile) internal {
        _passTo(who);
        core.h_land(room, who, tile);
        core.h_setChips(room, alice, 5_000);
        core.h_setChips(room, bob, 5_000);
        core.h_setChips(room, carol, 5_000);
        vm.prank(who);
        core.takeoverTile(room);
    }

    /// @notice 搶地戰：alice 收購、bob 買回、alice 再收購、bob 再買回 → bob 買回滿 2 次，鎖定到回合結束；
    ///         回合結束後地主是 bob、次數歸零，下一個踩到的人又可以收購
    function test_LandWarBuybackLimit() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.takeoverTile(room);
        vm.prank(bob);
        core.buybackTile(room, true); // 第 1 次
        vm.prank(alice);
        core.takeoverTile(room);
        vm.prank(bob);
        core.buybackTile(room, true); // 第 2 次
        (uint256[24] memory prices,, uint8[24] memory buybacks) = core.getLand(room);
        assertEq(buybacks[T5], 2);
        assertEq(prices[T5], 2_073, "1000 x 1.2^4, rounded down each time");

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.BuybackLimit.selector));
        core.takeoverTile(room);

        vm.prank(alice);
        core.endTurn(room); // alice 停在 T5 結束回合 → 搶地戰結算
        address[24] memory firstOwners;
        (, firstOwners, buybacks) = core.getLand(room);
        assertEq(firstOwners[T5], bob);
        assertEq(buybacks[T5], 0, "lock only lasts until the turn ends");

        core.h_land(room, bob, 0);
        vm.prank(bob);
        core.endTurn(room);
        core.h_land(room, carol, T5);
        vm.prank(carol);
        core.takeoverTile(room);
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T5], carol);
    }

    /// @notice 搶地戰最後是收購者拿著地：回合結束後收購者變成地主，原地主不能再買回
    function test_LandWarTakerBecomesOwner() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.takeoverTile(room);
        vm.prank(bob);
        core.buybackTile(room, true);
        vm.prank(alice);
        core.takeoverTile(room);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.AwaitingBuyback.selector));
        core.endTurn(room); // bob 還沒表態

        vm.prank(bob);
        core.buybackTile(room, false); // bob 放棄：alice 馬上成為地主
        (, address[24] memory firstOwners, uint8[24] memory buybacks) = core.getLand(room);
        assertEq(firstOwners[T5], alice);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotTakeoverable.selector));
        core.buybackTile(room, true); // 放棄後不能反悔
        vm.prank(alice);
        core.endTurn(room);
        (, firstOwners, buybacks) = core.getLand(room);
        assertEq(firstOwners[T5], alice);
        assertEq(buybacks[T5], 0);

        // 換 bob 的回合：bob 站在別處，不能再買回 alice 的地
        core.h_land(room, bob, 0);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotTakeoverable.selector));
        core.buybackTile(room, true);
    }

    /// @notice 地主離線時不用等他表態：收購者可以直接結束回合，成為地主
    function test_LandWarAwayOwnerDoesNotBlock() public {
        core.h_setTile(room, T5, bob, 1);
        vm.prank(bob);
        core.leaveTable(room);
        core.h_land(room, alice, T5);
        vm.startPrank(alice);
        core.takeoverTile(room);
        core.endTurn(room);
        vm.stopPrank();
        (, address[24] memory firstOwners,) = core.getLand(room);
        assertEq(firstOwners[T5], alice);
    }

    /// @notice 搶地戰中收購者不能把剛收購的地 Rug Pull 掉（原地主就沒機會買回）；地主放棄後就可以
    function test_LandWarBlocksRugPull() public {
        core.h_setTile(room, T5, bob, 2);
        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.takeoverTile(room);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotOwner.selector));
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.RugPull, T5));
        vm.prank(bob);
        core.buybackTile(room, false);
        vm.prank(alice);
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.RugPull, T5));
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T5], address(0));
    }

    /// @notice 收購或買到地的那回合不能升級（否則地主要多付升級費才買得回來）
    function test_TakeoverThenCannotUpgrade() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_land(room, alice, T5);
        vm.startPrank(alice);
        core.takeoverTile(room);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.AlreadyUpgraded.selector));
        core.upgradeTile(room);
        vm.stopPrank();
    }

    /// @notice 只有被收購的地主能買回，而且只能在收購者這回合；暫停中、碳債鎖定時不能買回
    function test_BuybackRules() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_land(room, alice, T5);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotTakeoverable.selector));
        core.buybackTile(room, true); // 還沒被收購

        vm.prank(alice);
        core.takeoverTile(room);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotTakeoverable.selector));
        core.buybackTile(room, true); // 不是地主
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotTakeoverable.selector));
        core.buybackTile(room, true); // 收購者自己

        core.h_setSmoke(room, bob, 101);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.SmokeLocked.selector, 101));
        core.buybackTile(room, true);
        core.h_setSmoke(room, bob, 0);

        vm.prank(alice);
        core.pauseGame(room);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.GamePaused.selector));
        core.buybackTile(room, true);
        vm.prank(alice);
        core.resumeGame(room);

        core.h_setChips(room, bob, 1_439);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.InsufficientChips.selector, 1_440, 1_439));
        core.buybackTile(room, true);
    }

    /// @dev who 用吸血鬼遠端搶 tile（不借錢；先重設三人的松果與 who 的黑煙，避免觸發勝利或碳債鎖定）
    function _vampire(address who, uint8 tile) internal {
        _passTo(who);
        core.h_land(room, who, 0);
        core.h_setChips(room, alice, 5_000);
        core.h_setChips(room, bob, 5_000);
        core.h_setChips(room, carol, 5_000);
        core.h_setSmoke(room, who, 0);
        vm.prank(who);
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.Vampire, tile));
    }

    /// @notice 搶地戰中地主已經買回的地，收購者不能改用吸血鬼搶（會順便升級、繞過「收購後不能升級」）
    function test_VampireBlockedDuringLandWar() public {
        core.h_setTile(room, T5, bob, 1);
        core.h_land(room, alice, T5);
        vm.prank(alice);
        core.takeoverTile(room);
        vm.prank(bob);
        core.buybackTile(room, true);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.BuybackLimit.selector));
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.Vampire, T5));
    }

    /// @notice 吸血鬼不開搶地戰：搶到的人直接成為地主，原地主不能買回
    function test_VampireMakesNewOwner() public {
        core.h_setTile(room, T5, bob, 1);
        _vampire(carol, T5);
        (, address[24] memory firstOwners, uint8[24] memory buybacks) = core.getLand(room);
        assertEq(firstOwners[T5], carol);
        assertEq(buybacks[T5], 0);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotTakeoverable.selector));
        core.buybackTile(room, true);
    }

    /// @notice Rug Pull 清空後，地價、原地主、買回次數都重設；下一個買的人用基礎價買、成為原地主
    function test_RugPullResetsLand() public {
        core.h_setTile(room, T1, bob, 2);
        _takeover(carol, T1);
        _takeover(bob, T1); // bob 再收購，地價 1152
        _passTo(bob);
        vm.prank(bob);
        core.flashCombo(room, 0, _actions1(MonopolyCore.Skill.RugPull, T1));
        (uint256[24] memory prices, address[24] memory firstOwners, uint8[24] memory buybacks) = core.getLand(room);
        assertEq(prices[T1], 0);
        assertEq(firstOwners[T1], address(0));
        assertEq(buybacks[T1], 0);
        assertEq(core.h_landPrice(room, T1), 800, "empty land shows base price");

        _passTo(alice);
        core.h_land(room, alice, T1);
        vm.prank(alice);
        core.buyTile(room, MonopolyCore.Spec.Eco);
        (prices, firstOwners,) = core.getLand(room);
        assertEq(prices[T1], 800);
        assertEq(firstOwners[T1], alice);
    }

    /// @notice 過路費依目前地價計算
    function test_RentUsesLandPrice() public {
        core.h_setTile(room, T5, bob, 2);
        core.h_setPrice(room, T5, 1_440);
        assertEq(core.h_rentOf(room, T5), 288 * 2);
    }

    // ───────────── 回合超時與離線 ─────────────

    function _currentIdx() internal view returns (uint8 idx) {
        (,, idx,,,,,,,) = core.getRoom(room);
    }

    /// @notice 一直沒操作：60 秒後可以跳過，並標為離線；重複的過期請求不會多跳一位
    function test_IdlePlayerSkippedAndMarkedAway() public {
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 59);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TimeoutNotReached.selector));
        core.skipTurn(room);
        vm.prank(bob);
        core.advanceIfReady(room, 1, 0);
        assertEq(_currentIdx(), 0);

        vm.warp(start + 60);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TurnExpired.selector));
        core.rollDice(room);
        vm.expectEmit(address(core));
        emit MonopolyCore.PlayerAway(room, alice);
        vm.prank(bob);
        core.advanceIfReady(room, 1, 0);
        assertTrue(core.getPlayer(room, alice).away);

        vm.warp(start + 240);
        vm.prank(carol);
        core.advanceIfReady(room, 1, 0);
        assertEq(_currentIdx(), 1);
        assertFalse(core.getPlayer(room, bob).away);
    }

    /// @notice 操作過的回合上限是 120 秒；超時照樣跳過，但不算離線
    function test_ActedPlayerGetsFullTurn() public {
        uint256 start = vm.getBlockTimestamp();
        vm.prank(alice);
        core.rollDice(room);
        vm.warp(start + 119);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TimeoutNotReached.selector));
        core.skipTurn(room);

        vm.warp(start + 120);
        vm.prank(bob);
        core.skipTurn(room);
        assertEq(_currentIdx(), 1);
        assertFalse(core.getPlayer(room, alice).away);
        (uint256 deadline, bool acted) = core.getTurn(room);
        assertFalse(acted, "reset for the next player");
        assertEq(deadline, start + 120 + 60);
    }

    /// @notice 交易碳權、銷毀和 checkIn 也算操作；但只有目前玩家的操作會延長回合
    function test_TradingAndCheckInCountAsAction() public {
        uint256 start = vm.getBlockTimestamp();
        vm.prank(bob);
        core.buyCarbon(room, 1, type(uint256).max);
        (uint256 deadline, bool acted) = core.getTurn(room);
        assertFalse(acted, "bob is not the current player");
        assertEq(deadline, start + 60);

        uint256 snapshot = vm.snapshotState();
        core.h_setSmoke(room, alice, 120); // 碳債鎖定時買碳權自救，不能被當成離線
        vm.prank(alice);
        core.buyCarbon(room, 1, type(uint256).max);
        (deadline, acted) = core.getTurn(room);
        assertTrue(acted);
        assertEq(deadline, start + 120);

        vm.revertToState(snapshot);
        core.h_giveCarbon(alice, 1);
        vm.prank(alice);
        core.retireCarbon(room, 1);
        (, acted) = core.getTurn(room);
        assertTrue(acted);

        vm.revertToState(snapshot);
        vm.startPrank(alice);
        core.checkIn(room);
        vm.warp(start + 50);
        core.checkIn(room);
        vm.stopPrank();
        (deadline, acted) = core.getTurn(room);
        assertTrue(acted);
        assertEq(deadline, start + 120, "checking in again does not extend the turn");
    }

    /// @notice 主動離開立刻標離線，輪到時只等 15 秒；回來後恢復正常期限
    function test_LeaveTableAndComeBack() public {
        uint256 start = vm.getBlockTimestamp();
        vm.expectEmit(address(core));
        emit MonopolyCore.PlayerAway(room, bob);
        vm.prank(bob);
        core.leaveTable(room);
        assertTrue(core.getPlayer(room, bob).away);

        core.h_land(room, alice, 0);
        vm.prank(alice);
        core.endTurn(room);
        (uint256 deadline,) = core.getTurn(room);
        assertEq(deadline, start + 15);

        uint256 snapshot = vm.snapshotState();
        vm.warp(start + 15);
        vm.prank(carol);
        core.skipTurn(room);
        assertEq(_currentIdx(), 2);
        assertTrue(core.getPlayer(room, bob).away);

        vm.revertToState(snapshot);
        vm.expectEmit(address(core));
        emit MonopolyCore.PlayerBack(room, bob);
        vm.prank(bob);
        core.checkIn(room);
        assertFalse(core.getPlayer(room, bob).away);
        (deadline,) = core.getTurn(room);
        assertEq(deadline, start + 120);
    }

    /// @notice 自己的回合操作到一半離開，也改用離線的 15 秒期限，不讓大家等滿 120 秒
    function test_LeavingMidTurnShortensDeadline() public {
        uint256 start = vm.getBlockTimestamp();
        vm.startPrank(alice);
        core.rollDice(room);
        vm.warp(start + 20);
        core.leaveTable(room);
        vm.stopPrank();
        vm.prank(bob);
        core.skipTurn(room);
        assertEq(_currentIdx(), 1);
    }

    function test_PresenceOnlyForPlayersInGame() public {
        address stranger = makeAddr("stranger");
        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotJoined.selector));
        core.checkIn(room);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotJoined.selector));
        core.leaveTable(room);
        vm.stopPrank();

        uint256 lobby = _create(alice, "alice");
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.WrongStatus.selector));
        core.checkIn(lobby);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.WrongStatus.selector));
        core.leaveTable(lobby);
        vm.stopPrank();
    }

    // ───────────── BOT 代打 ─────────────

    /// alice 離開後期限到，由 bob 觸發 BOT 走完她的回合
    function _botPlaysAlice() internal {
        vm.prank(alice);
        core.leaveTable(room);
        vm.warp(vm.getBlockTimestamp() + 15);
        vm.prank(bob);
        core.skipTurn(room);
    }

    /// @notice 閒置 60 秒的那回合直接結束；下次輪到等 15 秒才由 BOT 擲骰
    function test_BotTakesOverOnNextTurn() public {
        vm.warp(vm.getBlockTimestamp() + 60);
        vm.prank(bob);
        core.skipTurn(room);
        assertEq(core.getPlayer(room, alice).lastDie1, 0, "idle turn just ends");

        address[2] memory others = [bob, carol];
        for (uint256 i; i < 2; i++) {
            core.h_land(room, others[i], 0);
            vm.prank(others[i]);
            core.endTurn(room);
        }
        vm.warp(vm.getBlockTimestamp() + 14);
        vm.prank(bob);
        core.advanceIfReady(room, 2, 0);
        assertEq(_currentIdx(), 0);

        vm.warp(vm.getBlockTimestamp() + 1);
        vm.expectEmit(address(core));
        emit MonopolyCore.BotTurn(room, alice);
        vm.prank(bob);
        core.advanceIfReady(room, 2, 0);
        assertGt(core.getPlayer(room, alice).lastDie1, 0, "bot rolled");
        assertTrue(core.getPlayer(room, alice).away, "still a bot until she returns");
        assertEq(_currentIdx(), 1);
    }

    /// @notice 操作過但滿 120 秒只跳過，BOT 不接手
    function test_BotDoesNotPlayForActedPlayer() public {
        core.h_land(room, alice, T1);
        vm.prank(alice);
        core.checkIn(room);
        vm.warp(vm.getBlockTimestamp() + 120);
        vm.prank(bob);
        core.skipTurn(room);
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T1], address(0));
        assertEq(_currentIdx(), 1);
    }

    function test_BotStopsWhenPlayerReturns() public {
        vm.startPrank(alice);
        core.leaveTable(room);
        core.checkIn(room);
        vm.stopPrank();
        vm.warp(vm.getBlockTimestamp() + 15);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TimeoutNotReached.selector));
        core.skipTurn(room);
    }

    /// @notice 先用自己的碳權把黑煙壓到 25 以下，剩下的賣掉
    function test_BotOffsetsWithOwnCarbonThenSellsRest() public {
        core.h_land(room, alice, 0);
        core.h_setSmoke(room, alice, 80);
        core.h_giveCarbon(alice, 5);
        uint256 gain = core.h_quoteSell(room, 0, 2);
        _botPlaysAlice();
        MonopolyCore.PlayerState memory p = core.getPlayer(room, alice);
        assertEq(p.smoke, 5, "80 - 3 * 25");
        assertEq(p.retired, 0, "offsetting is not net-zero progress");
        assertEq(p.chips, 5_000 + gain);
        assertEq(carbon.balanceOf(alice), 0);
    }

    function test_BotBuysMissingCarbon() public {
        core.h_land(room, alice, 0);
        core.h_setSmoke(room, alice, 60);
        core.h_giveCarbon(alice, 1);
        uint256 cost = core.h_quoteBuy(room, 0, 1);
        _botPlaysAlice();
        assertEq(core.getPlayer(room, alice).smoke, 10, "60 - 2 * 25");
        assertEq(core.getPlayer(room, alice).chips, 5_000 - cost);
    }

    /// @notice 門檻：24 不處理，25 就抵銷
    function test_BotSmokeThreshold() public {
        core.h_land(room, alice, 0);
        uint256 snapshot = vm.snapshotState();
        core.h_setSmoke(room, alice, 24);
        _botPlaysAlice();
        assertEq(core.getPlayer(room, alice).smoke, 24);
        assertEq(core.getPlayer(room, alice).chips, 5_000);

        vm.revertToState(snapshot);
        core.h_setSmoke(room, alice, 25);
        _botPlaysAlice();
        assertEq(core.getPlayer(room, alice).smoke, 0);
    }

    /// @notice 錢不夠就買得起多少算多少；仍被鎖定時不擲骰，直接結束回合
    function test_BotWithoutEnoughChips() public {
        core.h_setSmoke(room, alice, 200);
        core.h_setChips(room, alice, 250); // 只買得起 1 片（210）
        _botPlaysAlice();
        MonopolyCore.PlayerState memory p = core.getPlayer(room, alice);
        assertEq(p.smoke, 175);
        assertEq(p.chips, 40);
        assertEq(p.lastDie1, 0, "still locked, no roll");
        assertEq(_currentIdx(), 1);
    }

    function test_BotUpgradesOwnTile() public {
        core.h_setTile(room, T1, alice, 1);
        core.h_setSmoke(room, alice, 0);
        core.h_land(room, alice, T1);
        _botPlaysAlice();
        (, uint8[24] memory levels,) = core.getBoard(room);
        assertEq(levels[T1], 2);
        assertEq(core.getPlayer(room, alice).chips, 5_000 - 400);
    }

    /// @notice 無主地買成商業地；買不起就不買
    function test_BotBuysEmptyTileAsCommerce() public {
        core.h_setSmoke(room, alice, 0);
        core.h_land(room, alice, T1);
        uint256 snapshot = vm.snapshotState();
        core.h_setChips(room, alice, 800);
        _botPlaysAlice();
        (address[24] memory owners,, MonopolyCore.Spec[24] memory specs) = core.getBoard(room);
        assertEq(owners[T1], alice);
        assertEq(uint8(specs[T1]), uint8(MonopolyCore.Spec.Commerce));
        assertEq(core.getPlayer(room, alice).chips, 0);

        vm.revertToState(snapshot);
        core.h_setChips(room, alice, 799);
        _botPlaysAlice();
        (owners,,) = core.getBoard(room);
        assertEq(owners[T1], address(0));
        assertEq(_currentIdx(), 1);
    }

    function test_BotDoesNotTakeOverOthersLand() public {
        core.h_setTile(room, T1, bob, 1);
        core.h_setSmoke(room, alice, 0);
        core.h_land(room, alice, T1);
        _botPlaysAlice();
        (address[24] memory owners,,) = core.getBoard(room);
        assertEq(owners[T1], bob);
        assertEq(core.getPlayer(room, alice).chips, 5_000);
    }

    /// @notice BOT 可以獲勝，算原玩家獲勝，之後不再換人
    function test_BotCanWin() public {
        core.h_land(room, alice, 0);
        core.h_setSmoke(room, alice, 0);
        core.h_setChips(room, alice, 11_900);
        core.h_giveCarbon(alice, 1);
        _botPlaysAlice();
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(winner, alice);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Capitalist));
        assertEq(_currentIdx(), 0);
    }

    function _finishRound() internal {
        address[3] memory order = [alice, bob, carol];
        for (uint256 i = _currentIdx(); i < 3; i++) {
            core.h_land(room, order[i], 0);
            if (core.getPlayer(room, order[i]).away) {
                vm.warp(vm.getBlockTimestamp() + 15);
                vm.prank(alice);
                core.skipTurn(room);
            } else {
                vm.prank(order[i]);
                core.endTurn(room);
            }
        }
    }

    /// @notice 離線且還沒投票的人，結算時算贊成；在他的回合之後才提出的法案也算
    function test_BotVotesYes() public {
        core.h_setRound(room, 3);
        vm.prank(bob);
        core.leaveTable(room);
        vm.prank(carol);
        core.leaveTable(room);
        uint256 id = dao.h_open(room, GreenDAO.Bill.CarbonLevy);
        vm.prank(alice);
        dao.vote(id, false);
        _finishRound();
        (,,, uint256 yes, uint256 no, bool executed,) = dao.proposals(id);
        assertEq(yes, 2);
        assertEq(no, 1);
        assertTrue(executed);
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 3, "bill passed");
    }

    /// @notice 離開前已經投過票的人，維持自己的票
    function test_BotKeepsVoteCastBeforeLeaving() public {
        core.h_setRound(room, 3);
        uint256 id = dao.h_open(room, GreenDAO.Bill.CarbonLevy);
        vm.startPrank(bob);
        dao.vote(id, false);
        core.leaveTable(room);
        vm.stopPrank();
        _finishRound();
        (,,, uint256 yes, uint256 no,,) = dao.proposals(id);
        assertEq(yes, 0);
        assertEq(no, 1);
    }

    /// @notice 不論玩家處於什麼狀態，BOT 回合都不會 revert（否則遊戲會卡住），gas 也低於前端的 GAS_LIMIT
    function testFuzz_BotTurnAlwaysCompletes(
        uint256 smoke,
        uint256 chips,
        uint256 leaves,
        uint256 poolCarbon,
        uint8 position,
        bool rolled,
        uint256 seed
    ) public {
        position = uint8(bound(position, 0, 23));
        if (rolled) core.h_land(room, alice, position);
        else core.h_setPosition(room, alice, position);
        core.h_setSmoke(room, alice, bound(smoke, 0, 1_000));
        core.h_setChips(room, alice, bound(chips, 0, 11_999));
        core.h_giveCarbon(alice, bound(leaves, 0, 50));
        poolCarbon = bound(poolCarbon, 1, 30);
        core.h_setPool(room, 0, poolCarbon, 6_000);
        core.h_setPool(room, 1, bound(poolCarbon, 1, 15), 3_000);
        core.h_setTile(room, T1, alice, 1);
        core.h_setTile(room, T5, bob, 3);
        vm.prevrandao(bytes32(seed));
        vm.prank(alice);
        core.leaveTable(room);
        vm.warp(vm.getBlockTimestamp() + 15);
        vm.prank(bob);
        uint256 gasBefore = gasleft();
        core.skipTurn(room);
        assertLt(gasBefore - gasleft(), 3_000_000);
        assertTrue(_currentIdx() == 1 || core.roomStatus(room) == MonopolyCore.Status.Finished);
    }

    // ───────────── 房主暫停（Demo 用） ─────────────

    function _turnStartedAt() internal view returns (uint64 t) {
        (,,,,, t,,,,) = core.getRoom(room);
    }

    function test_PauseOnlyHost() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotHost.selector));
        core.pauseGame(room);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.WrongStatus.selector));
        core.resumeGame(room); // 沒有暫停就不能繼續

        vm.prank(alice);
        core.pauseGame(room);
        (bool paused, uint64 pausedAt) = core.pauseState(room);
        assertTrue(paused);
        assertEq(pausedAt, vm.getBlockTimestamp());

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.GamePaused.selector));
        core.pauseGame(room); // 不能重複暫停

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotHost.selector));
        core.resumeGame(room);

        vm.prank(alice);
        core.resumeGame(room);
        (paused,) = core.pauseState(room);
        assertFalse(paused);
    }

    function test_PauseNeedsPlaying() public {
        uint256 lobby = _create(alice, "alice");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.WrongStatus.selector));
        core.pauseGame(lobby);
    }

    function test_PausedActionsRevert() public {
        core.h_giveCarbon(bob, 10);
        vm.prank(alice);
        core.pauseGame(room);
        bytes memory err = abi.encodeWithSelector(MonopolyCore.GamePaused.selector);

        // 目前玩家的回合行動
        vm.startPrank(alice);
        vm.expectRevert(err);
        core.rollDice(room);
        core.h_land(room, alice, T1);
        vm.expectRevert(err);
        core.buyTile(room, MonopolyCore.Spec.Eco);
        vm.expectRevert(err);
        core.takeoverTile(room);
        vm.expectRevert(err);
        core.upgradeTile(room);
        vm.expectRevert(err);
        core.endTurn(room);
        vm.expectRevert(err);
        core.flashCombo(room, 1_000, _actions1(MonopolyCore.Skill.RobinHood, 0));
        vm.stopPrank();

        // 任何玩家都能做的行動
        vm.startPrank(bob);
        vm.expectRevert(err);
        core.skipTurn(room);
        vm.expectRevert(err);
        core.buyCarbon(room, 1, type(uint256).max);
        vm.expectRevert(err);
        core.sellCarbon(room, 1, 0);
        vm.expectRevert(err);
        core.retireCarbon(room, 1);
        vm.expectRevert(err);
        core.carbonFlash(room, 0, 1_000, _flash1(MonopolyCore.CarbonOp.Buy, 0, 1, type(uint256).max));
        vm.stopPrank();

        // 繼續後恢復正常
        vm.prank(alice);
        core.resumeGame(room);
        vm.prank(bob);
        core.retireCarbon(room, 1);
    }

    function test_PausedCouncilCannotVote() public {
        uint256 id = dao.h_open(room, GreenDAO.Bill.CarbonLevy);
        vm.prank(alice);
        core.pauseGame(room);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.VotingPaused.selector));
        dao.vote(id, true);
        assertFalse(dao.hasVoted(id, bob));

        vm.prank(alice);
        core.resumeGame(room);
        vm.prank(bob);
        dao.vote(id, true);
        assertTrue(dao.hasVoted(id, bob));
    }

    function test_PausedTurnIsNotSkipped() public {
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 10);
        vm.prank(alice);
        core.pauseGame(room);

        vm.warp(start + 500); // 暫停超過 120 秒
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.GamePaused.selector));
        core.skipTurn(room);
        vm.prank(bob);
        core.advanceIfReady(room, 1, 0); // 前端自動呼叫：暫停中直接返回，不 revert
        (,, uint8 idx,,,,,,,) = core.getRoom(room);
        assertEq(idx, 0);
    }

    /// @notice 暫停中離線玩家的回合不會被 BOT 走掉；繼續後照剩下的離線期限（15 秒）才由 BOT 接手
    function test_PausedAwayTurnNotPlayedByBot() public {
        vm.prank(bob);
        core.leaveTable(room);
        core.h_land(room, alice, 0);
        vm.prank(alice);
        core.endTurn(room);
        assertEq(_currentIdx(), 1);

        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 5); // 離線期限 15 秒：用掉 5 秒，剩 10 秒
        vm.prank(alice);
        core.pauseGame(room);

        vm.warp(start + 500); // 暫停遠超過離線期限
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.GamePaused.selector));
        core.skipTurn(room);
        vm.prank(carol);
        core.advanceIfReady(room, 1, 1);
        assertEq(_currentIdx(), 1, "paused: turn not advanced");
        assertEq(core.getPlayer(room, bob).lastDie1, 0, "paused: bot did not roll");

        vm.prank(alice);
        core.resumeGame(room);
        vm.warp(start + 500 + 9);
        vm.prank(carol);
        core.advanceIfReady(room, 1, 1);
        assertEq(_currentIdx(), 1, "remaining time kept after resume");
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TimeoutNotReached.selector));
        core.skipTurn(room);

        vm.warp(start + 500 + 10);
        vm.expectEmit(address(core));
        emit MonopolyCore.BotTurn(room, bob);
        vm.prank(carol);
        core.advanceIfReady(room, 1, 1);
        assertGt(core.getPlayer(room, bob).lastDie1, 0, "bot rolled after resume");
        assertEq(_currentIdx(), 2);
    }

    function test_ResumeKeepsRemainingTime() public {
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 50); // 沒操作過的期限是 60 秒：用掉 50 秒，剩 10 秒
        vm.prank(alice);
        core.pauseGame(room);
        vm.warp(start + 350); // 暫停 300 秒
        vm.prank(alice);
        core.resumeGame(room);
        assertEq(_turnStartedAt(), start + 300, "turn start shifted by paused seconds");

        vm.warp(start + 350 + 9);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.TimeoutNotReached.selector));
        core.skipTurn(room);

        vm.warp(start + 350 + 10);
        vm.prank(bob);
        core.skipTurn(room);
        (,, uint8 idx,,,,,,,) = core.getRoom(room);
        assertEq(idx, 1);
    }

    // ───────────── 提前結束（#25） ─────────────

    function test_EndGameOnlyHostNoWinner() public {
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotHost.selector));
        core.endGame(room);

        vm.expectEmit(address(core));
        emit MonopolyCore.GameFinished(room, address(0), MonopolyCore.WinType.Aborted);
        vm.prank(alice);
        core.endGame(room);
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Finished));
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Aborted));
        assertEq(winner, address(0), "no winner");

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.WrongStatus.selector));
        core.endGame(room); // 不能重複結束
    }

    /// @notice 同一回合卡超過 600 秒（沒有任何分頁開著），任何人（含 keeper、非玩家）都能結束
    function test_EndGameAnyoneWhenAbandoned() public {
        address keeper = makeAddr("keeper");
        uint256 start = vm.getBlockTimestamp();

        vm.warp(start + 599);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotHost.selector));
        core.endGame(room);

        vm.warp(start + 600);
        vm.expectEmit(address(core));
        emit MonopolyCore.GameFinished(room, address(0), MonopolyCore.WinType.Aborted);
        vm.prank(keeper);
        core.endGame(room);
        (MonopolyCore.WinType wt,) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Aborted));
    }

    /// @notice 換人後重新計時：有人在玩，回合一直有推進，就不能被別人結束
    function test_EndGameAbandonTimerResetsOnTurn() public {
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + 500);
        vm.prank(bob);
        core.skipTurn(room); // 有分頁開著：超時就換人，回合重新計時
        vm.warp(start + 1000); // 離回合開始只過了 500 秒
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotHost.selector));
        core.endGame(room);
    }

    /// @notice 暫停中不算閒置：房主可能正在講解，只有房主能結束
    function test_EndGamePausedNotAbandoned() public {
        vm.prank(alice);
        core.pauseGame(room);
        vm.warp(vm.getBlockTimestamp() + 10_000);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.NotHost.selector));
        core.endGame(room);
    }

    function test_EndGameNeedsPlaying() public {
        uint256 lobby = _create(alice, "alice");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MonopolyCore.WrongStatus.selector));
        core.endGame(lobby);
    }

    function test_EndGameWhilePaused() public {
        vm.startPrank(alice);
        core.pauseGame(room);
        core.endGame(room);
        vm.stopPrank();
        (bool paused,) = core.pauseState(room);
        assertFalse(paused, "pause cleared");
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Finished));
    }

    function test_EndedGameActionsRevert() public {
        core.h_giveCarbon(bob, 10);
        core.h_setRound(room, 3);
        uint256 billId = dao.h_open(room, GreenDAO.Bill.CarbonLevy);
        vm.prank(alice);
        core.endGame(room);
        bytes memory err = abi.encodeWithSelector(MonopolyCore.WrongStatus.selector);

        vm.startPrank(alice);
        vm.expectRevert(err);
        core.rollDice(room);
        core.h_land(room, alice, T1);
        vm.expectRevert(err);
        core.buyTile(room, MonopolyCore.Spec.Eco);
        vm.expectRevert(err);
        core.takeoverTile(room);
        vm.expectRevert(err);
        core.upgradeTile(room);
        vm.expectRevert(err);
        core.endTurn(room);
        vm.expectRevert(err);
        core.flashCombo(room, 1_000, _actions1(MonopolyCore.Skill.RobinHood, 0));
        vm.expectRevert(err);
        core.pauseGame(room);
        vm.stopPrank();

        vm.startPrank(bob);
        vm.expectRevert(err);
        core.skipTurn(room);
        vm.expectRevert(err);
        core.checkIn(room);
        vm.expectRevert(err);
        core.leaveTable(room);
        vm.expectRevert(err);
        core.buyCarbon(room, 1, type(uint256).max);
        vm.expectRevert(err);
        core.sellCarbon(room, 1, 0);
        vm.expectRevert(err);
        core.retireCarbon(room, 1);
        vm.expectRevert(err);
        core.carbonFlash(room, 0, 1_000, _flash1(MonopolyCore.CarbonOp.Buy, 0, 1, type(uint256).max));
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.VotingClosed.selector));
        dao.vote(billId, true);
        core.advanceIfReady(room, 3, 0); // 前端自動呼叫：已結束直接返回，不 revert
        vm.stopPrank();
    }

    /// @notice 全員離線：輪到離線玩家時不讓 BOT 對打，直接提前結束
    function test_AllAwayEndsGame() public {
        vm.prank(alice);
        core.leaveTable(room);
        vm.prank(bob);
        core.leaveTable(room);
        vm.prank(carol);
        core.leaveTable(room);

        vm.warp(vm.getBlockTimestamp() + 15);
        vm.expectEmit(address(core));
        emit MonopolyCore.GameFinished(room, address(0), MonopolyCore.WinType.Aborted);
        vm.prank(bob);
        core.advanceIfReady(room, 1, 0);
        (MonopolyCore.WinType wt,) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Aborted));
        assertEq(core.getPlayer(room, alice).lastDie1, 0, "bot did not roll");
    }

    /// @notice 只要還有一個人在線，離線玩家照常由 BOT 代打
    function test_NotAllAwayBotStillPlays() public {
        vm.prank(alice);
        core.leaveTable(room);
        vm.prank(bob);
        core.leaveTable(room);

        vm.warp(vm.getBlockTimestamp() + 15);
        vm.prank(carol);
        core.advanceIfReady(room, 1, 0);
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing));
        assertGt(core.getPlayer(room, alice).lastDie1, 0, "bot rolled");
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
        assertEq(core.h_landPrice(room, T5), 1_000, "land price rolled back too");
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
        assertEq(core.h_poolOfTile(0), FOREST);
        assertEq(core.h_poolOfTile(11), FOREST);
        assertEq(core.h_poolOfTile(12), CITY);
        assertEq(core.h_poolOfTile(23), CITY);
    }

    /// @notice 在森林買 2 片：ceil(6000×2/28) = 429，加 1% 手續費 ceil(4.29) = 5 → 434；再買一次更貴
    function test_BuyCarbonFollowsCurve() public {
        vm.prank(bob);
        core.buyCarbon(room, 2, ANY);
        assertEq(carbon.balanceOf(bob), 3 + 2, "late seat carbon + bought");
        assertEq(core.getPlayer(room, bob).chips, 5_000 - 434);
        (uint256 c, uint256 y) = _pool(FOREST);
        assertEq(c, 28);
        assertEq(y, 6_434);
        assertGt(core.h_quoteBuy(room, FOREST, 2), 434);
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
        core.h_quoteBuy(room, 2, 1);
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
        assertEq(p.smoke, 30); // 碳權閃電貸不排黑煙
        assertEq(carbon.balanceOf(alice), 0);
        (uint256 c, uint256 y) = _pool(FOREST);
        assertEq(c, 28);
        assertEq(y, 6_000 + 434 + 9); // 買入付的松果 + 閃電貸手續費
        (c, y) = _pool(CITY);
        assertEq(c, 17);
        assertEq(y, 4_500 - 523);
    }

    /// @notice 還不出錢 → 整筆回滾：池子、黑煙、松果、碳權全部還原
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

    /// @notice 沒有次數限制：同一回合可以連用兩次，黑煙都不會增加
    function test_CarbonFlashTwiceSameRound() public {
        core.h_setPool(room, CITY, 15, 4_500);
        vm.startPrank(alice);
        core.carbonFlash(room, FOREST, 434, _arb(FOREST, CITY, 2));
        core.carbonFlash(room, FOREST, 1_000, _arb(FOREST, CITY, 1));
        vm.stopPrank();
        assertEq(core.getPlayer(room, alice).smoke, 30);
        assertEq(carbon.balanceOf(alice), 0);
        (uint256 c,) = _pool(FOREST);
        assertEq(c, 27);
        (c,) = _pool(CITY);
        assertEq(c, 18);
    }

    // ───────────── 擲骰時隨機注入碳權 ─────────────

    /// @notice 3 人局：rnd 是 3 的倍數才注入；除以 3 後最低位元選池子，第 8 位元起選 2～4 片
    function test_InjectCarbonPicksPoolAndAmount() public {
        uint256 supply = carbon.balanceOf(address(core));

        core.h_maybeInject(room, 1); // 3 的餘數不是 0 → 不注入
        core.h_maybeInject(room, 5);
        assertEq(carbon.balanceOf(address(core)), supply);

        vm.expectEmit(true, false, false, true);
        emit MonopolyCore.CarbonInjected(room, FOREST, 2);
        core.h_maybeInject(room, 0);
        (uint256 c, uint256 y) = _pool(FOREST);
        assertEq(c, 32);
        assertEq(y, 6_000); // 只加碳權、不加松果

        core.h_maybeInject(room, 3 * (1 + (2 << 8))); // 城市池、2 + 2 = 4 片
        (c, y) = _pool(CITY);
        assertEq(c, 19);
        assertEq(y, 3_000);
        assertEq(carbon.balanceOf(address(core)), supply + 6); // 池子的 cTON 由合約實際持有

        core.h_setRound(room, 3); // 第 3 回合起不再注入
        core.h_maybeInject(room, 0);
        assertEq(carbon.balanceOf(address(core)), supply + 6);
    }

    /// @notice 擲很多次骰子：只在前 2 回合注入、每次 2～4 片，池子帳本和合約持有的 cTON 保持一致
    function test_RollSometimesInjectsCarbon() public {
        uint256 injected;
        for (uint256 i = 0; i < 40; i++) {
            (uint256 f,) = _pool(FOREST);
            (uint256 c,) = _pool(CITY);
            uint256 before = f + c;
            (,,,, uint16 round,,,,,) = core.getRoom(room);
            vm.prevrandao(bytes32(i));
            address who = [alice, bob, carol][_currentIdx()];
            core.h_setSmoke(room, who, 0);
            vm.prank(who);
            core.rollDice(room);
            (f,) = _pool(FOREST);
            (c,) = _pool(CITY);
            uint256 added = f + c - before;
            assertTrue(added == 0 || (added >= 2 && added <= 4 && round <= 2));
            if (added > 0) injected++;
            assertEq(carbon.balanceOf(address(core)), f + c);
            if (core.roomStatus(room) != MonopolyCore.Status.Playing) break;
            vm.prank(who);
            core.endTurn(room);
        }
        assertGt(injected, 0);
    }

    /// @notice 不是自己的回合、而且被碳債鎖定，也能用碳權閃電貸
    function test_CarbonFlashOffTurnWhileLocked() public {
        core.h_setSmoke(room, bob, 150);
        core.h_setPool(room, CITY, 15, 4_500);
        vm.prank(bob);
        core.carbonFlash(room, FOREST, 434, _arb(FOREST, CITY, 2));
        assertEq(core.getPlayer(room, bob).chips, 5_000 + 80);
        assertEq(core.getPlayer(room, bob).smoke, 150);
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
        (,,,,,, winner, wt,,) = core.getRoom(room);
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
        _giveRetired(alice, core.h_WIN_RETIRED());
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
        _giveRetired(alice, core.h_WIN_RETIRED());
        _round(0);
        _round(10);
        _round(0);
        _round(0);
        (MonopolyCore.WinType wt,) = _winType();
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.NetZero));
    }

    /// @notice ✕ ✕ ○ ○ 不達成；結算那一回合有黑煙（○ ○ ○ ✕）也不達成
    function test_NetZeroFailsWithTwoDirtyOrDirtyNow() public {
        _giveRetired(alice, core.h_WIN_RETIRED());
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
        _giveRetired(alice, core.h_WIN_RETIRED());
        _round(0);
        _round(0);
        _round(0);
        _round(5); // o o o x
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Playing));
    }

    /// @notice 0 黑煙回合可以先累積，最後一回合再銷毀到達標；銷毀不夠就不算
    function test_NetZeroCleanTurnsAccumulateBeforeRetiring() public {
        _giveRetired(alice, core.h_WIN_RETIRED() - 1);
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
        _giveRetired(alice, core.h_WIN_RETIRED());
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

    /// @dev 開一個法案，alice、bob、carol 依序投贊成，直到過半立即生效
    function _pass(GreenDAO.Bill bill) internal returns (uint256 id) {
        id = dao.h_open(room, bill);
        address[3] memory order = [alice, bob, carol];
        for (uint256 i; i < 3 && !_executed(id); i++) {
            vm.prank(order[i]);
            dao.vote(id, true);
        }
        assertTrue(_passed(id), "bill passed");
    }

    function _executed(uint256 id) internal view returns (bool executed) {
        (,,,,, executed,) = dao.proposals(id);
    }

    function _passed(uint256 id) internal view returns (bool passed) {
        (,,,,,, passed) = dao.proposals(id);
    }

    /// @notice 第 1 輪沒有法案；每一輪結束時隨機提出下一輪的法案
    function test_DaoDrawsBillEachRound() public {
        assertEq(dao.proposalOfRound(room, 1), 0);
        _round(0);
        uint256 id = dao.proposalOfRound(room, 2);
        assertGt(id, 0);
        (uint256 roomId,, uint16 round,,, bool executed,) = dao.proposals(id);
        assertEq(roomId, room);
        assertEq(round, 2);
        assertFalse(executed);

        _round(0); // 沒人投票 → 0 比 0 否決，再提出第 3 輪的法案
        assertTrue(_executed(id));
        assertFalse(_passed(id));
        assertGt(dao.proposalOfRound(room, 3), id);
    }

    /// @notice 最後一輪結束時只結算法案，不再提出第 21 輪的法案
    function test_DaoNoBillAfterLastRound() public {
        core.h_setRound(room, 20);
        _round(0);
        assertEq(uint8(core.roomStatus(room)), uint8(MonopolyCore.Status.Finished));
        assertEq(dao.proposalOfRound(room, 21), 0);
    }

    /// @notice 法案由擲骰同一套隨機數決定，七種都抽得到
    function test_DaoBillIsRandom() public {
        bool[7] memory seen;
        for (uint256 seed = 0; seed < 60; seed++) {
            vm.prevrandao(bytes32(seed));
            _round(0);
            (, GreenDAO.Bill bill,,,,,) = dao.proposals(dao.proposalOfRound(room, core.currentRound(room)));
            seen[uint8(bill)] = true;
            core.h_setRound(room, 1); // 不要撞到回合上限
        }
        for (uint256 b = 0; b < 7; b++) {
            assertTrue(seen[b], "every bill drawn");
        }
    }

    /// @notice 贊成過半立即生效，不用等這一輪結束；生效後不能再投
    function test_DaoPassesImmediatelyOnMajority() public {
        uint256 id = dao.h_open(room, GreenDAO.Bill.Dividend);
        vm.prank(alice);
        dao.vote(id, true); // 1 / 3，還沒過半
        assertFalse(_executed(id));
        assertEq(core.getPlayer(room, alice).chips, 5_000);

        vm.prank(bob);
        dao.vote(id, true); // 2 / 3 → 立即生效
        assertTrue(_passed(id));
        assertEq(core.getPlayer(room, alice).chips, 6_000);
        assertEq(core.getPlayer(room, bob).chips, 6_000);
        assertEq(core.getPlayer(room, carol).chips, 6_000);

        vm.prank(carol);
        vm.expectRevert(GreenDAO.VotingClosed.selector);
        dao.vote(id, true);
    }

    /// @notice 反對達到一半立即否決
    function test_DaoRejectsImmediately() public {
        _giveRetired(alice, 1); // alice 權重 2，全體 4
        uint256 id = dao.h_open(room, GreenDAO.Bill.Dividend);
        vm.prank(alice);
        dao.vote(id, false); // 2 / 4 → 立即否決
        assertTrue(_executed(id));
        assertFalse(_passed(id));
        assertEq(core.getPlayer(room, bob).chips, 5_000);
    }

    function _passHeavyTaxAtRoundEnd() internal {
        core.h_setSmoke(room, carol, 100);
        uint256 id = dao.h_open(room, GreenDAO.Bill.HeavyTax);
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

    /// @notice 沒有過半的法案在這一輪結束時結算，黑煙王依結算當下決定
    function test_DaoAutoExecutesAtRoundEnd() public {
        core.h_setSmoke(room, alice, 80);
        uint256 id = dao.h_open(room, GreenDAO.Bill.HeavyTax);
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

        assertEq(core.currentRound(room), 2);
        assertTrue(_passed(id));
        assertEq(core.getPlayer(room, bob).chips, 3_750);
        assertEq(core.getPlayer(room, alice).chips, 5_625);
    }

    function test_DaoAutoExecutesAfterTimeout() public {
        core.h_setRound(room, 3);
        uint256 id = dao.h_open(room, GreenDAO.Bill.CarbonLevy);
        vm.prank(alice);
        dao.vote(id, true);
        address[3] memory order = [alice, bob, carol];
        for (uint256 i; i < 3; i++) {
            vm.warp(vm.getBlockTimestamp() + 120);
            vm.prank(order[i]);
            core.advanceIfReady(room, 3, uint8(i));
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
        core.h_setSmoke(room, bob, 80);
        uint256 id = dao.h_open(room, GreenDAO.Bill.HeavyTax);
        vm.prank(alice);
        dao.vote(id, true);
        vm.prank(carol);
        dao.vote(id, false);
        _round(80);
        assertTrue(_executed(id));
        assertFalse(_passed(id));
        assertEq(core.getPlayer(room, alice).chips, 5_000);

        id = dao.h_open(room, GreenDAO.Bill.CarbonLevy);
        _round(80);
        assertFalse(_passed(id));
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 0);
    }

    function test_DaoSettlementOnlyCore() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(GreenDAO.NotCore.selector));
        dao.settleRound(room, 3, 0, true);
    }

    /// @notice 權重 = 1 + 淨零進度：carol 一人 3 票，加上 alice 就過半
    function test_DaoHeavyTaxPasses() public {
        core.h_setSmoke(room, bob, 80); // bob 是黑煙王
        _giveRetired(carol, 2); // carol 聲譽 2 → 權重 3，全體 5

        uint256 id = dao.h_open(room, GreenDAO.Bill.HeavyTax);
        vm.prank(alice);
        dao.vote(id, true); // 1
        vm.prank(bob);
        dao.vote(id, false); // 1
        assertFalse(_executed(id));
        vm.prank(carol);
        dao.vote(id, true); // 4 / 5 → 立即生效

        // bob 5000 × 25% = 1250，alice、carol 各分 625
        assertEq(core.getPlayer(room, bob).chips, 3_750);
        assertEq(core.getPlayer(room, alice).chips, 5_625);
        assertEq(core.getPlayer(room, carol).chips, 5_625);
    }

    /// @notice 全面碳稅：每人接下來 3 個自己的回合，回合結束時繳「黑煙 × 5」，黑煙 0 不用繳
    function test_DaoCarbonLevy() public {
        _pass(GreenDAO.Bill.CarbonLevy);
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
        _pass(GreenDAO.Bill.CarbonLevy);
        core.h_setChips(room, alice, 100);
        _round(60);
        assertEq(core.getPlayer(room, alice).chips, 0);

        _pass(GreenDAO.Bill.CarbonLevy);
        assertEq(core.getPlayer(room, alice).levyTurnsLeft, 3);
    }

    /// @notice 大家都還是開局的 30 黑煙 → 沒有唯一的黑煙王，重稅落空，不會隨便打到第一位玩家
    function test_HeavyTaxSkipsWhenTopSmokeTied() public {
        _pass(GreenDAO.Bill.HeavyTax);
        assertEq(core.getPlayer(room, alice).chips, 5_000);
        assertEq(core.getPlayer(room, bob).chips, 5_000);
        assertEq(core.getPlayer(room, carol).chips, 5_000);
    }

    /// @notice 強制徵收黑煙王價值最高的地：照目前價值補償，地變回空地，其他玩家各拿 2 片碳權
    function test_DaoExpropriate() public {
        core.h_setSmoke(room, bob, 80);
        core.h_setTile(room, T1, bob, 1); // 價值 800
        core.h_setTile(room, T5, bob, 2); // 價值 1000 + 500 = 1500
        core.h_setCarbon(bob, 0); // 清掉後手補償，只看法案發的碳權
        core.h_setCarbon(carol, 0);
        _pass(GreenDAO.Bill.Expropriate);

        assertEq(core.getPlayer(room, bob).chips, 6_500);
        (address[24] memory owners, uint8[24] memory levels,) = core.getBoard(room);
        assertEq(owners[T5], address(0));
        assertEq(levels[T5], 0);
        assertEq(core.h_landPrice(room, T5), 1_000, "price reset");
        assertEq(owners[T1], bob, "only the most valuable tile");
        assertEq(carbon.balanceOf(alice), 2);
        assertEq(carbon.balanceOf(carol), 2);
        assertEq(carbon.balanceOf(bob), 0);
    }

    /// @notice 黑煙王沒有地時不徵收，其他人也不發碳權
    function test_DaoExpropriateWithoutLand() public {
        core.h_setSmoke(room, bob, 80);
        _pass(GreenDAO.Bill.Expropriate);
        assertEq(core.getPlayer(room, bob).chips, 5_000);
        assertEq(carbon.balanceOf(alice), 0);
    }

    /// @notice 徵收補償讓地主達到資本家勝利
    function test_DaoExpropriateCanWin() public {
        core.h_setSmoke(room, bob, 80);
        core.h_setChips(room, bob, 11_000);
        core.h_setTile(room, T5, bob, 2);
        _pass(GreenDAO.Bill.Expropriate);
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(winner, bob);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Capitalist));
    }

    /// @notice 議會收購兩個池子各一半的碳權並銷毀，池子裡的松果不變
    function test_DaoCarbonBuyback() public {
        uint256 supply = carbon.totalSupply();
        _pass(GreenDAO.Bill.CarbonBuyback);
        (uint256 fc, uint256 fy) = core.getPool(room, 0);
        (uint256 cc, uint256 cy) = core.getPool(room, 1);
        assertEq(fc, 15);
        assertEq(fy, 6_000);
        assertEq(cc, 8); // 15 收購 7 片，無條件捨去
        assertEq(cy, 3_000);
        assertEq(carbon.totalSupply(), supply - 22);
    }

    /// @notice 池子只剩 1 片時收購 0 片，不會把池子抽乾
    function test_DaoCarbonBuybackKeepsOne() public {
        core.h_setPool(room, 0, 1, 6_000);
        _pass(GreenDAO.Bill.CarbonBuyback);
        (uint256 fc,) = core.getPool(room, 0);
        assertEq(fc, 1);
    }

    /// @notice 普發 1,000 松果；多人同時達標時松果最多者獲勝
    function test_DaoDividendWins() public {
        core.h_setChips(room, alice, 11_000);
        core.h_setChips(room, bob, 11_500);
        _pass(GreenDAO.Bill.Dividend);
        assertEq(core.getPlayer(room, carol).chips, 6_000);
        (MonopolyCore.WinType wt, address winner) = _winType();
        assertEq(winner, bob);
        assertEq(uint8(wt), uint8(MonopolyCore.WinType.Capitalist));
    }

    /// @notice 碳權最多的玩家分出一半，其他人平分（除不盡的留在原主手上）
    function test_DaoCarbonShare() public {
        core.h_setCarbon(alice, 9);
        core.h_setCarbon(bob, 2);
        core.h_setCarbon(carol, 0);
        _pass(GreenDAO.Bill.CarbonShare);
        assertEq(carbon.balanceOf(alice), 5); // 9 ÷ 2 = 4，每人 2 片
        assertEq(carbon.balanceOf(bob), 4);
        assertEq(carbon.balanceOf(carol), 2);
    }

    /// @notice 碳權最多的不只一人時法案落空
    function test_DaoCarbonShareSkipsTie() public {
        core.h_setCarbon(alice, 3);
        core.h_setCarbon(bob, 3);
        core.h_setCarbon(carol, 0);
        _pass(GreenDAO.Bill.CarbonShare);
        assertEq(carbon.balanceOf(alice), 3);
        assertEq(carbon.balanceOf(carol), 0);
    }

    /// @notice 黑煙最低的玩家領 2,000 松果，同分平分
    function test_DaoCleanBonus() public {
        core.h_setSmoke(room, alice, 0);
        _pass(GreenDAO.Bill.CleanBonus);
        assertEq(core.getPlayer(room, alice).chips, 7_000);
        assertEq(core.getPlayer(room, bob).chips, 5_000);

        core.h_setSmoke(room, bob, 0);
        _pass(GreenDAO.Bill.CleanBonus);
        assertEq(core.getPlayer(room, alice).chips, 8_000);
        assertEq(core.getPlayer(room, bob).chips, 6_000);
        assertEq(core.getPlayer(room, carol).chips, 5_000);
    }

    /// @notice 每一種法案在一輪結束時結算都不會 revert（否則 endTurn 會卡住遊戲）
    function test_EveryBillSettlesAtRoundEnd() public {
        core.h_setTile(room, T5, bob, 3);
        core.h_giveCarbon(carol, 4);
        for (uint256 b = 0; b < 7; b++) {
            core.h_setSmoke(room, bob, 90);
            uint256 id = dao.h_open(room, GreenDAO.Bill(b));
            vm.prank(alice);
            dao.vote(id, true);
            uint16 before = core.currentRound(room);
            _round(0);
            assertEq(core.currentRound(room), before + 1);
            assertTrue(_passed(id));
        }
    }

    function test_OnlyDaoCanApplyBills() public {
        address[] memory to = new address[](1);
        to[0] = alice;
        vm.startPrank(alice);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.daoPay(room, address(0), to, 1);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.daoGiveCarbon(room, address(0), to, 1);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.daoSeize(room, bob);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.daoBuyPools(room);
        vm.expectRevert(MonopolyCore.NotDao.selector);
        core.applyCarbonLevy(room);
        vm.stopPrank();
    }
}
