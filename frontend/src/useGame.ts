import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { account, addresses, carbon, core, dao, publicClient } from "./chain";
import { BILLS, SKILLS, TILES } from "./board";

export const STATUS = ["None", "Lobby", "Playing", "Finished"] as const;
export const WIN_TYPES = ["", "資本家路線：資金突破 50,000", "淨零霸主路線：累計銷毀 20 片碳權", "20 回合結束：資金最多"];

export interface PlayerView {
  address: Address;
  position: number;
  die1: number;
  die2: number;
  chips: bigint;
  smoke: bigint;
  retired: bigint;
  carbon: bigint;
}

export interface ProposalView {
  id: bigint;
  bill: number;
  round: number;
  yes: bigint;
  no: bigint;
  executed: boolean;
  iVoted: boolean;
}

export interface GameView {
  host: Address;
  status: (typeof STATUS)[number];
  currentIdx: number;
  rolled: boolean;
  round: number;
  turnStartedAt: number;
  winner: Address;
  winType: number;
  subsidyMultiplier: number;
  players: PlayerView[];
  owners: Address[];
  levels: number[];
  inventory: bigint;
  current?: ProposalView; // 本回合的提案
  pending?: ProposalView; // 上一個議會回合、尚未執行的提案
}

export interface LogLine {
  key: string;
  text: string;
}

const ZERO = "0x0000000000000000000000000000000000000000";

async function readProposal(roomId: bigint, round: number): Promise<ProposalView | undefined> {
  if (round <= 0) return undefined;
  const id = await publicClient.readContract({ ...dao, functionName: "proposalOfRound", args: [roomId, round] });
  if (id === 0n) return undefined;
  const [p, iVoted] = await Promise.all([
    publicClient.readContract({ ...dao, functionName: "proposals", args: [id] }),
    publicClient.readContract({ ...dao, functionName: "hasVoted", args: [id, account.address] }),
  ]);
  const [, bill, pRound, , yes, no, executed] = p;
  return { id, bill: Number(bill), round: Number(pRound), yes, no, executed, iVoted };
}

async function loadGame(roomId: bigint): Promise<GameView> {
  const [room, board, inventory] = await Promise.all([
    publicClient.readContract({ ...core, functionName: "getRoom", args: [roomId] }),
    publicClient.readContract({ ...core, functionName: "getBoard", args: [roomId] }),
    publicClient.readContract({ ...carbon, functionName: "balanceOf", args: [addresses.core] }),
  ]);
  const [host, status, currentIdx, rolled, round, turnStartedAt, winner, winType, subsidyMultiplier, addrs] = room;

  const players = await Promise.all(
    addrs.map(async (a): Promise<PlayerView> => {
      const [s, c] = await Promise.all([
        publicClient.readContract({ ...core, functionName: "getPlayer", args: [roomId, a] }),
        publicClient.readContract({ ...carbon, functionName: "balanceOf", args: [a] }),
      ]);
      return {
        address: a,
        position: s.position,
        die1: s.lastDie1,
        die2: s.lastDie2,
        chips: s.chips,
        smoke: s.smoke,
        retired: s.retired,
        carbon: c,
      };
    }),
  );

  const r = Number(round);
  const lastCouncil = r % 3 === 0 ? r - 3 : r - (r % 3);
  const [current, pendingRaw] = await Promise.all([
    r % 3 === 0 ? readProposal(roomId, r) : Promise.resolve(undefined),
    readProposal(roomId, lastCouncil),
  ]);

  return {
    host,
    status: STATUS[status],
    currentIdx,
    rolled,
    round: r,
    turnStartedAt: Number(turnStartedAt),
    winner,
    winType,
    subsidyMultiplier,
    players,
    owners: [...board[0]],
    levels: [...board[1]].map(Number),
    inventory,
    current,
    pending: pendingRaw && !pendingRaw.executed ? pendingRaw : undefined,
  };
}

/// 每秒輪詢一次鏈上狀態，並把事件轉成遊戲紀錄
export function useGame(roomId: bigint | null) {
  const [game, setGame] = useState<GameView | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const lastBlock = useRef<bigint>(-1n);
  const busy = useRef(false);

  useEffect(() => {
    setGame(null);
    setLogs([]);
    lastBlock.current = -1n;
    if (roomId === null) return;
    let alive = true;

    const tick = async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const g = await loadGame(roomId);
        if (!alive) return;
        setGame(g);
        setError(null);

        const head = await publicClient.getBlockNumber();
        if (head > lastBlock.current) {
          const from = lastBlock.current + 1n;
          const [coreLogs, daoLogs] = await Promise.all([
            publicClient.getContractEvents({ ...core, fromBlock: from, toBlock: head }),
            publicClient.getContractEvents({ ...dao, eventName: "Proposed", fromBlock: from, toBlock: head }),
          ]);
          lastBlock.current = head;
          const all = [...coreLogs, ...daoLogs]
            .filter((l) => (l.args as { roomId?: bigint }).roomId === roomId)
            .sort((a, b) =>
              a.blockNumber === b.blockNumber
                ? (a.logIndex ?? 0) - (b.logIndex ?? 0)
                : Number(a.blockNumber! - b.blockNumber!),
            );
          const lines = all
            .map((l) => ({ key: `${l.blockNumber}-${l.logIndex}`, text: describe(l.eventName, l.args, g) }))
            .filter((l) => l.text);
          if (lines.length && alive) setLogs((prev) => [...lines.reverse(), ...prev].slice(0, 200));
        }
      } catch (e) {
        if (alive) setError(String((e as Error).message ?? e));
      } finally {
        busy.current = false;
      }
    };

    tick();
    const t = setInterval(tick, 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [roomId]);

  return { game, logs, error };
}

export function short(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export function playerName(g: GameView | null, a: string) {
  if (!g) return short(a);
  const i = g.players.findIndex((p) => p.address.toLowerCase() === a.toLowerCase());
  const me = a.toLowerCase() === account.address.toLowerCase() ? "（你）" : "";
  return i >= 0 ? `P${i + 1}${me}` : short(a);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function describe(name: string, args: any, g: GameView): string {
  const n = (a: string) => playerName(g, a);
  const tile = (t: number | bigint) => TILES[Number(t)]?.name ?? `#${t}`;
  switch (name) {
    case "PlayerJoined":
      return `${n(args.player)} 加入房間`;
    case "GameStarted":
      return "🎲 遊戲開始！";
    case "DiceRolled":
      return `${n(args.player)} 擲出 ${args.d1} + ${args.d2}，走到「${tile(args.newPosition)}」`;
    case "PassedStart":
      return `${n(args.player)} 經過起點，領 ${args.salary} 松果`;
    case "TileBought":
      return `${n(args.player)} 買下「${tile(args.tile)}」（${args.price}）`;
    case "TileUpgraded":
      return `${n(args.player)} 把「${tile(args.tile)}」升到 ${args.level} 級`;
    case "RentPaid":
      return args.to === ZERO
        ? `${n(args.from)} 在碳稅局繳了 ${args.amount} 松果`
        : `${n(args.from)} 付給 ${n(args.to)} 過路費 ${args.amount}`;
    case "CarbonProduced":
      return `🍃 ${n(args.player)} 的保護區產出 ${args.amount} 片碳權`;
    case "SmokeAdded":
      return `💨 ${n(args.player)} 黑煙 +${args.amount}（累計 ${args.total}）`;
    case "ChanceDrawn":
      return `${n(args.player)} 抽到機會卡：${["綠色補助金 +800", "環境罰款 -500", "工廠外洩 黑煙 +15"][Number(args.card)]}`;
    case "FlashCombo":
      return `⚡ ${n(args.player)} 閃電貸借 ${args.borrowed}、發動 ${args.actions} 個技能，還清本息（利息 ${args.interest}）`;
    case "SkillUsed":
      return `🪄 ${n(args.player)} 發動「${SKILLS[Number(args.skill)].name}」${Number(args.skill) === 2 ? "" : `→「${tile(args.target)}」`}`;
    case "CarbonTraded":
      return `${n(args.player)} ${args.isBuy ? "買入" : "賣出"} ${args.amount} 片碳權（${args.chips} 松果）`;
    case "CarbonRetired":
      return `🌱 ${n(args.player)} 永久銷毀 ${args.amount} 片碳權，獲補貼 ${args.subsidy}`;
    case "TurnEnded":
      return args.skipped ? `⏰ ${n(args.player)} 超時，被跳過` : `${n(args.player)} 結束回合`;
    case "BillApplied":
      return Number(args.bill) === 0
        ? `🏛️ 法案通過：${args.target === ZERO ? "沒有黑煙王，重稅落空" : `向黑煙王 ${n(args.target)} 徵收 ${args.amount}`}`
        : "🏛️ 法案通過：碳權銷毀補貼翻倍！";
    case "Proposed":
      return `🏛️ ${n(args.proposer)} 在第 ${args.round} 回合提案「${BILLS[Number(args.bill)]}」`;
    case "GameFinished":
      return `🏆 ${n(args.winner)} 獲勝！`;
    default:
      return "";
  }
}
