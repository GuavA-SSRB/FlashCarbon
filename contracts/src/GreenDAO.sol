// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MonopolyCore} from "./MonopolyCore.sol";

/// @title 森林議會 GreenDAO
/// @notice 每 3 回合（第 3、6、9…回合）開放一次快速投票。
///         投票權重 = 1（每位玩家的基本票）+ 治理聲譽 veCarbon（淨零進度：累計銷毀碳權中超過抵銷黑煙的片數）。
///         投票在提案的那一回合內進行，整輪結束時由遊戲合約自動結算並執行通過的法案。
/// @dev 刻意不用 OpenZeppelin Governor：它以區塊數計時、需要 Timelock 與可轉讓的投票代幣，
///      不符合「回合制 + 不可轉讓聲譽」的遊戲節奏。這個合約約百行，方便在報告中逐行解釋。
contract GreenDAO {
    enum Bill {
        HeavyTax, // 對黑煙王徵收 25% 重稅
        CarbonLevy // 全面碳稅：3 回合內每人回合結束時繳「黑煙 × 5」
    }

    struct Proposal {
        uint256 roomId;
        Bill bill;
        uint16 round;
        address proposer;
        uint256 yes;
        uint256 no;
        bool executed;
    }

    uint256 public constant VOTE_EVERY = 3;

    MonopolyCore public immutable core;
    uint256 public proposalCount;
    mapping(uint256 => Proposal) public proposals;
    mapping(uint256 => mapping(address => bool)) public hasVoted;
    /// @notice 每個房間每一回合只能有一個提案
    mapping(uint256 => mapping(uint16 => uint256)) public proposalOfRound;

    event Proposed(uint256 indexed proposalId, uint256 indexed roomId, Bill bill, address proposer, uint16 round);
    event Voted(uint256 indexed proposalId, address indexed voter, bool support, uint256 weight);
    event Executed(uint256 indexed proposalId, bool passed);

    error NotCore();
    error NotPlayer();
    error NotCouncilRound(uint16 round);
    error AlreadyProposed();
    error VotingClosed();
    error AlreadyVoted();
    error VotingStillOpen();
    error AlreadyExecuted();
    error BadProposal();

    constructor(MonopolyCore core_) {
        core = core_;
    }

    function propose(uint256 roomId, Bill bill) external returns (uint256 id) {
        if (!core.isPlayer(roomId, msg.sender)) revert NotPlayer();
        if (core.roomStatus(roomId) != MonopolyCore.Status.Playing) revert VotingClosed();
        uint16 round = core.currentRound(roomId);
        if (round % VOTE_EVERY != 0) revert NotCouncilRound(round);
        if (proposalOfRound[roomId][round] != 0) revert AlreadyProposed();

        id = ++proposalCount;
        proposals[id] = Proposal(roomId, bill, round, msg.sender, 0, 0, false);
        proposalOfRound[roomId][round] = id;
        emit Proposed(id, roomId, bill, msg.sender, round);
    }

    function votingPower(uint256 roomId, address voter) public view returns (uint256) {
        if (!core.isPlayer(roomId, voter)) return 0;
        return 1 + core.reputation(roomId, voter);
    }

    function vote(uint256 id, bool support) external {
        Proposal storage p = proposals[id];
        if (p.round == 0) revert BadProposal();
        if (core.currentRound(p.roomId) != p.round) revert VotingClosed();
        if (core.roomStatus(p.roomId) != MonopolyCore.Status.Playing) revert VotingClosed();
        if (hasVoted[id][msg.sender]) revert AlreadyVoted();
        uint256 w = votingPower(p.roomId, msg.sender);
        if (w == 0) revert NotPlayer();

        hasVoted[id][msg.sender] = true;
        if (support) p.yes += w;
        else p.no += w;
        emit Voted(id, msg.sender, support, w);
    }

    /// @notice 遊戲進入下一輪時自動結算。沒有提案或已結算時直接返回。
    function settleRound(uint256 roomId, uint16 round) external {
        if (msg.sender != address(core)) revert NotCore();
        uint256 id = proposalOfRound[roomId][round];
        if (id == 0 || proposals[id].executed) return;
        _execute(id);
    }

    /// @notice 保留補執行入口，供尚未結算的舊提案使用。
    function execute(uint256 id) external {
        _execute(id);
    }

    function _execute(uint256 id) internal {
        Proposal storage p = proposals[id];
        if (p.round == 0) revert BadProposal();
        if (p.executed) revert AlreadyExecuted();
        if (core.currentRound(p.roomId) <= p.round) revert VotingStillOpen();
        p.executed = true;
        _countAwayVotes(id, p);

        bool passed = p.yes > p.no;
        if (passed) {
            if (p.bill == Bill.HeavyTax) core.applyHeavyTax(p.roomId);
            else core.applyCarbonLevy(p.roomId);
        }
        emit Executed(id, passed);
    }

    /// @dev 離線的玩家由 BOT 代打，還沒投票就一律算贊成。
    ///      結算時才計入，這樣在他的回合之後提出的法案也投得到，中途回來的人也還能自己投。
    function _countAwayVotes(uint256 id, Proposal storage p) internal {
        (,,,,,,,, address[] memory players,) = core.getRoom(p.roomId);
        for (uint256 i = 0; i < players.length; i++) {
            address voter = players[i];
            if (hasVoted[id][voter] || !core.getPlayer(p.roomId, voter).away) continue;
            hasVoted[id][voter] = true;
            uint256 w = votingPower(p.roomId, voter);
            p.yes += w;
            emit Voted(id, voter, true, w);
        }
    }
}
