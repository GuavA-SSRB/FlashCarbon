// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MonopolyCore} from "./MonopolyCore.sol";
import {CarbonToken} from "./CarbonToken.sol";

/// @title 森林議會 GreenDAO
/// @notice 每一輪結束時（所有玩家都走完一回合），議會隨機提出一個法案，下一輪大家投票。
///         投票權重 = 1（每位玩家的基本票）+ 治理聲譽 veCarbon（淨零進度：累計銷毀碳權中超過抵銷黑煙的片數）。
///         贊成過半（> 全體權重的一半）就立即生效；反對達到一半就立即否決；
///         都沒達到的話，等這一輪結束時結算：離線還沒投的人算贊成，贊成比反對多才生效。
/// @dev 法案的算法（選誰、給多少）都寫在這裡，MonopolyCore 只提供幾個只有議會能呼叫的通用入口
///      （daoPay、daoGiveCarbon、daoSeize、daoBuyPools、applyCarbonLevy），讓遊戲合約不會超過 EIP-170 上限。///      刻意不用 OpenZeppelin Governor：它以區塊數計時、需要 Timelock 與可轉讓的投票代幣，
///      不符合「回合制 + 不可轉讓聲譽」的遊戲節奏。
contract GreenDAO {
    enum Bill {
        HeavyTax, // 對黑煙王徵收 25% 重稅，平分給其他玩家
        CarbonLevy, // 全面碳稅：3 回合內每人回合結束時繳「黑煙 × 5」
        Expropriate, // 強制徵收黑煙王價值最高的地作環保用途：地主拿目前價值，其他玩家各拿 2 片碳權
        CarbonBuyback, // 議會替國家收購兩個交易所各一半的碳權並銷毀
        Dividend, // 普發每人 1,000 松果
        CarbonShare, // 碳權最多的玩家分出一半，其他玩家平分
        CleanBonus // 黑煙最低的玩家領 2,000 松果（同分平分）
    }

    struct Proposal {
        uint256 roomId;
        Bill bill;
        uint16 round;
        uint256 yes;
        uint256 no;
        bool executed;
        bool passed;
    }

    uint256 public constant BILL_COUNT = 7;
    uint256 public constant HEAVY_TAX_DIV = 4; // 重稅：黑煙王松果 ÷ 4
    uint256 public constant SEIZE_CARBON = 2; // 強制徵收：其他玩家每人拿到的碳權
    uint256 public constant DIVIDEND = 1_000; // 普發松果
    uint256 public constant CLEAN_BONUS = 2_000; // 黑煙最低者的獎金（同分平分）

    MonopolyCore public immutable core;
    CarbonToken public immutable carbon;
    uint256 public proposalCount;
    mapping(uint256 => Proposal) public proposals;
    mapping(uint256 => mapping(address => bool)) public hasVoted;
    /// @notice 每個房間每一回合（輪）只有一個法案
    mapping(uint256 => mapping(uint16 => uint256)) public proposalOfRound;

    event Proposed(uint256 indexed proposalId, uint256 indexed roomId, Bill bill, uint16 round);
    event Voted(uint256 indexed proposalId, address indexed voter, bool support, uint256 weight);
    event Executed(uint256 indexed proposalId, uint256 indexed roomId, Bill bill, bool passed);

    error NotCore();
    error NotPlayer();
    error VotingClosed();
    error AlreadyVoted();
    error BadProposal();
    error VotingPaused();

    constructor(MonopolyCore core_) {
        core = core_;
        carbon = core_.carbon();
    }

    function votingPower(uint256 roomId, address voter) public view returns (uint256) {
        if (!core.isPlayer(roomId, voter)) return 0;
        return 1 + core.reputation(roomId, voter);
    }

    /// @notice 全體玩家的權重總和：贊成超過一半立即生效、反對達到一半立即否決
    function totalPower(uint256 roomId) public view returns (uint256 total) {
        address[] memory players = _players(roomId);
        for (uint256 i = 0; i < players.length; i++) {
            total += votingPower(roomId, players[i]);
        }
    }

    function vote(uint256 id, bool support) external {
        Proposal storage p = proposals[id];
        if (p.round == 0) revert BadProposal();
        if (p.executed) revert VotingClosed();
        if (core.currentRound(p.roomId) != p.round) revert VotingClosed();
        if (core.roomStatus(p.roomId) != MonopolyCore.Status.Playing) revert VotingClosed();
        (bool paused,) = core.pauseState(p.roomId);
        if (paused) revert VotingPaused(); // 暫停中不能投票，否則過半會立即生效
        if (hasVoted[id][msg.sender]) revert AlreadyVoted();
        uint256 w = votingPower(p.roomId, msg.sender);
        if (w == 0) revert NotPlayer();

        hasVoted[id][msg.sender] = true;
        if (support) p.yes += w;
        else p.no += w;
        emit Voted(id, msg.sender, support, w);

        // 立即生效：已經過半就不用等這一輪結束
        uint256 total = totalPower(p.roomId);
        if (p.yes * 2 > total) _finalize(id, true);
        else if (p.no * 2 >= total) _finalize(id, false);
    }

    /// @notice 一輪結束時由遊戲合約呼叫：結算這一輪還沒表決完的法案，再隨機提出下一輪的法案。
    /// @param rnd 遊戲合約擲骰用的同一套隨機數
    /// @param openNext 還有下一輪（沒到回合上限）才提出新法案
    function settleRound(uint256 roomId, uint16 round, uint256 rnd, bool openNext) external {
        if (msg.sender != address(core)) revert NotCore();
        uint256 id = proposalOfRound[roomId][round];
        if (id != 0 && !proposals[id].executed) {
            Proposal storage p = proposals[id];
            _countAwayVotes(id, p);
            _finalize(id, p.yes > p.no);
        }
        if (!openNext || core.roomStatus(roomId) != MonopolyCore.Status.Playing) return; // 回合上限，或法案讓人達成資本家勝利

        _open(roomId, round + 1, Bill(rnd % BILL_COUNT));
    }

    function _open(uint256 roomId, uint16 round, Bill bill) internal {
        uint256 id = ++proposalCount;
        proposals[id] = Proposal(roomId, bill, round, 0, 0, false, false);
        proposalOfRound[roomId][round] = id;
        emit Proposed(id, roomId, bill, round);
    }

    function _finalize(uint256 id, bool passed) internal {
        Proposal storage p = proposals[id];
        p.executed = true;
        p.passed = passed;
        emit Executed(id, p.roomId, p.bill, passed);
        if (passed) _apply(p.roomId, p.bill);
    }

    /// @dev 離線的玩家由 BOT 代打，還沒投票就一律算贊成。
    ///      結算時才計入，這樣中途回來的人也還能自己投。
    function _countAwayVotes(uint256 id, Proposal storage p) internal {
        address[] memory players = _players(p.roomId);
        for (uint256 i = 0; i < players.length; i++) {
            address voter = players[i];
            if (hasVoted[id][voter] || !core.getPlayer(p.roomId, voter).away) continue;
            hasVoted[id][voter] = true;
            uint256 w = votingPower(p.roomId, voter);
            p.yes += w;
            emit Voted(id, voter, true, w);
        }
    }

    // ───────────────────────── 法案 ─────────────────────────
    /// @dev 這裡的每一步都不能 revert：一輪結束時的結算在玩家的 endTurn / skipTurn 裡面，revert 會卡住遊戲。
    function _apply(uint256 roomId, Bill bill) internal {
        address[] memory players = _players(roomId);
        if (bill == Bill.HeavyTax) {
            address king = _smokeKing(roomId, players);
            if (king == address(0)) return; // 沒有唯一的黑煙王（例如大家都還是開局的黑煙），法案落空
            uint256 share = core.getPlayer(roomId, king).chips / HEAVY_TAX_DIV / (players.length - 1);
            core.daoPay(roomId, king, _others(players, king), share);
        } else if (bill == Bill.CarbonLevy) {
            core.applyCarbonLevy(roomId);
        } else if (bill == Bill.Expropriate) {
            address king = _smokeKing(roomId, players);
            if (king == address(0)) return;
            // 黑煙王沒有地時不徵收，其他人也不發碳權
            if (core.daoSeize(roomId, king)) {
                core.daoGiveCarbon(roomId, address(0), _others(players, king), SEIZE_CARBON);
            }
        } else if (bill == Bill.CarbonBuyback) {
            core.daoBuyPools(roomId);
        } else if (bill == Bill.Dividend) {
            core.daoPay(roomId, address(0), players, DIVIDEND);
        } else if (bill == Bill.CarbonShare) {
            (address top, uint256 most) = _carbonKing(players);
            if (top == address(0)) return;
            uint256 each = most / 2 / (players.length - 1);
            if (each > 0) core.daoGiveCarbon(roomId, top, _others(players, top), each);
        } else {
            address[] memory cleanest = _cleanest(roomId, players);
            core.daoPay(roomId, address(0), cleanest, CLEAN_BONUS / cleanest.length);
        }
    }

    /// @dev 黑煙最高、而且只有一人的玩家；沒有人排碳或最高不只一人時回傳 0
    function _smokeKing(uint256 roomId, address[] memory players) internal view returns (address king) {
        uint256 maxSmoke;
        bool tie;
        for (uint256 i = 0; i < players.length; i++) {
            uint256 s = core.getPlayer(roomId, players[i]).smoke;
            if (s > maxSmoke) {
                maxSmoke = s;
                king = players[i];
                tie = false;
            } else if (s == maxSmoke && s > 0) {
                tie = true;
            }
        }
        if (tie) king = address(0);
    }

    /// @dev 碳權最多、而且只有一人的玩家；沒有人有碳權或最多的不只一人時回傳 0
    function _carbonKing(address[] memory players) internal view returns (address top, uint256 most) {
        bool tie;
        for (uint256 i = 0; i < players.length; i++) {
            uint256 c = carbon.balanceOf(players[i]);
            if (c > most) {
                most = c;
                top = players[i];
                tie = false;
            } else if (c == most && c > 0) {
                tie = true;
            }
        }
        if (tie) top = address(0);
    }

    /// @dev 黑煙最低的所有玩家（同分全部列入）
    function _cleanest(uint256 roomId, address[] memory players) internal view returns (address[] memory list) {
        uint256 minSmoke = type(uint256).max;
        uint256 count;
        uint256[] memory smoke = new uint256[](players.length);
        for (uint256 i = 0; i < players.length; i++) {
            smoke[i] = core.getPlayer(roomId, players[i]).smoke;
            if (smoke[i] < minSmoke) {
                minSmoke = smoke[i];
                count = 1;
            } else if (smoke[i] == minSmoke) {
                count++;
            }
        }
        list = new address[](count);
        uint256 j;
        for (uint256 i = 0; i < players.length; i++) {
            if (smoke[i] == minSmoke) list[j++] = players[i];
        }
    }

    function _others(address[] memory players, address skip) internal pure returns (address[] memory list) {
        list = new address[](players.length - 1);
        uint256 j;
        for (uint256 i = 0; i < players.length; i++) {
            if (players[i] != skip) list[j++] = players[i];
        }
    }

    function _players(uint256 roomId) internal view returns (address[] memory players) {
        (,,,,,,,, players,) = core.getRoom(roomId);
    }
}
