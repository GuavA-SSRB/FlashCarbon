import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { addresses, carbon, core, dao, myAddress, publicClient } from "./chain";
import { balanceNotes, touchesChips, ZERO, type Balances } from "./balanceLog";
import { BILLS, BUY_VOTE_WINDOW, POOLS, SKILLS, SPECS, TILES } from "./board";

export const MAX_PLAYERS = 6; // 和合約的 MAX_PLAYERS 一致
export const STATUS = ["None", "Lobby", "Playing", "Finished"] as const;
export const WIN_TYPES = [
  "",
  "資本家路線：松果達到 12,000",
  "淨零霸主路線：淨零進度達到 40 片（抵銷黑煙用掉的碳權不算），而且最近 4 回合有 3 回合 0 黑煙",
  "20 回合結束：資金最多",
];

/// 和合約 NET_ZERO_WINDOW / NET_ZERO_CLEAN / WIN_RETIRED / WIN_CHIPS / FUEL_SMOKE / SMOKE_CUT_PER_RETIRE 一致
export const NET_ZERO_WINDOW = 4;
export const NET_ZERO_CLEAN = 3;
export const WIN_RETIRED = 40n;
export const WIN_CHIPS = 12_000n;
export const FUEL_SMOKE = 10n;
export const SMOKE_CUT = 25n;

/// 銷毀 amount 片時有幾片算淨零進度：前 ⌈黑煙 ÷ 25⌉ 片拿去抵銷，不算（和合約 retireCarbon 一致）
export function retireCounted(smoke: bigint, amount: bigint): { offset: bigint; counted: bigint } {
  const need = smoke === 0n ? 0n : (smoke - 1n) / SMOKE_CUT + 1n;
  const offset = need < amount ? need : amount;
  return { offset, counted: amount - offset };
}

export interface PlayerView {
  address: Address;
  nickname: string;
  position: number;
  die1: number;
  die2: number;
  chips: bigint;
  smoke: bigint;
  retired: bigint;
  carbon: bigint;
  cleanTurns: number; // 最近 4 個自己的回合中，回合結束時 0 黑煙的回合數
  netZeroReady: boolean; // 這個回合條件已經達成（只差銷毀片數）
  levyTurnsLeft: number; // 全面碳稅還要繳幾個回合
  yieldCarbon: bigint; // 下次擲骰前產出的碳權
  yieldChips: bigint; // 下次擲骰前產出的松果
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

/// 對應合約的 BuyStatus：沒申請／投票中／賄選中（有人反對而暫停）／通過／沒通過
export const TURN_TIMEOUT = 120;
export const BUY_STATUS = ["None", "Voting", "Bribing", "Passed", "Rejected"] as const;
/// 對應合約的 Ballot
export const BALLOT = ["None", "Yes", "No"] as const;

export interface BuyVoterView {
  address: Address;
  ballot: (typeof BALLOT)[number];
  offer: bigint; // 申請人開給這位反對者的賄賂（願意吸收的黑煙）
}

export interface BuyVoteView {
  id: bigint;
  tile: number;
  spec: number; // 申請時選的特化
  status: (typeof BUY_STATUS)[number];
  startedAt: number;
  yes: number;
  no: number;
  voters: BuyVoterView[]; // 申請人以外的玩家
  applicantCanBribe: boolean; // 申請人這 2 回合內還沒賄選過
}

export interface GameView {
  host: Address;
  status: (typeof STATUS)[number];
  currentIdx: number;
  rolled: boolean;
  upgraded: boolean; // 這回合已經升級過
  round: number;
  turnStartedAt: number;
  turnPausedAt: number;
  chainTime: number;
  winner: Address;
  winType: number;
  players: PlayerView[];
  owners: Address[];
  levels: number[];
  specs: number[]; // 0 生態、1 商業
  pools: [PoolView, PoolView]; // 森林、城市兩個碳權池
  carbonFlashUsed: boolean; // 我這回合已經用過碳權閃電貸
  current?: ProposalView; // 本回合的提案
  pending?: ProposalView; // 上一個議會回合、尚未執行的提案
  buyVote?: BuyVoteView; // 這回合的買地申請
}

/// 碳權池存量：價格 = chips / carbon
export interface PoolView {
  carbon: bigint;
  chips: bigint;
}

// ───── x·y=k 報價：和合約 quoteBuy / quoteSell 的算法一致（捨入對池子有利） ─────
export const AMM_FEE_BPS = 100n; // 合約 AMM_FEE_BPS：1% 手續費
export const SLIPPAGE_BPS = 200n; // 前端送出交易時容許的滑點 2%

const divUp = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n);

/// 買 amount 片要付多少松果；池子不夠（至少要留 1 片）時回傳 undefined
export function quoteBuy(pool: PoolView, amount: bigint): bigint | undefined {
  if (amount <= 0n || amount >= pool.carbon) return undefined;
  const base = divUp(pool.chips * amount, pool.carbon - amount);
  return base + divUp(base * AMM_FEE_BPS, 10_000n);
}

/// 賣 amount 片能拿到多少松果
export function quoteSell(pool: PoolView, amount: bigint): bigint | undefined {
  if (amount <= 0n) return undefined;
  const gross = (pool.chips * amount) / (pool.carbon + amount);
  return gross - divUp(gross * AMM_FEE_BPS, 10_000n);
}

/// 送出交易時的滑點保護：買最多多付 2%、賣最少少拿 2%
export const maxIn = (cost: bigint) => cost + divUp(cost * SLIPPAGE_BPS, 10_000n);
export const minOut = (gain: bigint) => gain - divUp(gain * SLIPPAGE_BPS, 10_000n);

export interface LogLine {
  key: string;
  text: string;
}


async function readProposal(roomId: bigint, round: number): Promise<ProposalView | undefined> {
  if (round <= 0) return undefined;
  const id = await publicClient.readContract({ ...dao, functionName: "proposalOfRound", args: [roomId, round] });
  if (id === 0n) return undefined;
  const [p, iVoted] = await Promise.all([
    publicClient.readContract({ ...dao, functionName: "proposals", args: [id] }),
    publicClient.readContract({ ...dao, functionName: "hasVoted", args: [id, myAddress() ?? ZERO] }),
  ]);
  const [, bill, pRound, , yes, no, executed] = p;
  return { id, bill: Number(bill), round: Number(pRound), yes, no, executed, iVoted };
}

async function readBuyVote(roomId: bigint, applicant: Address | undefined, addrs: readonly Address[], blockNumber: bigint) {
  const v = await publicClient.readContract({ ...core, blockNumber, functionName: "getBuyVote", args: [roomId] });
  if (v.id === 0n) return undefined;
  const [voters, applicantCanBribe] = await Promise.all([
    Promise.all(
      addrs
        .filter((a) => a !== applicant)
        .map(async (a): Promise<BuyVoterView> => {
          const [ballot, offer] = await Promise.all([
            publicClient.readContract({ ...core, blockNumber, functionName: "ballots", args: [v.id, a] }),
            publicClient.readContract({ ...core, blockNumber, functionName: "bribeOffer", args: [v.id, a] }),
          ]);
          return { address: a, ballot: BALLOT[ballot], offer };
        }),
    ),
    applicant
      ? publicClient.readContract({ ...core, blockNumber, functionName: "canBribe", args: [roomId, applicant] })
      : Promise.resolve(false),
  ]);
  return {
    id: v.id,
    tile: v.tile,
    spec: v.spec,
    status: BUY_STATUS[v.status],
    startedAt: Number(v.startedAt),
    yes: v.yes,
    no: v.no,
    voters,
    applicantCanBribe,
  };
}

async function loadGame(roomId: bigint): Promise<GameView> {
  const block = await publicClient.getBlock();
  const [room, board, forest, city, flashRound] = await Promise.all([
    publicClient.readContract({ ...core, functionName: "getRoom", args: [roomId], blockNumber: block.number }),
    publicClient.readContract({ ...core, functionName: "getBoard", args: [roomId] }),
    publicClient.readContract({ ...core, functionName: "getPool", args: [roomId, 0] }),
    publicClient.readContract({ ...core, functionName: "getPool", args: [roomId, 1] }),
    publicClient.readContract({ ...core, functionName: "carbonFlashRound", args: [roomId, myAddress() ?? ZERO] }),
  ]);
  const [host, status, currentIdx, rolled, round, turnStartedAt, winner, winType, addrs, turnPausedAt, upgraded] = room;

  const players = await Promise.all(
    addrs.map(async (a): Promise<PlayerView> => {
      const [s, c, ready, y, nickname] = await Promise.all([
        publicClient.readContract({ ...core, functionName: "getPlayer", args: [roomId, a] }),
        publicClient.readContract({ ...carbon, functionName: "balanceOf", args: [a] }),
        publicClient.readContract({ ...core, functionName: "netZeroReady", args: [roomId, a] }),
        publicClient.readContract({ ...core, functionName: "yieldOf", args: [roomId, a] }),
        publicClient.readContract({ ...core, functionName: "nicknames", args: [roomId, a] }),
      ]);
      let cleanTurns = 0;
      for (let i = 0; i < NET_ZERO_WINDOW; i++) if ((s.cleanHistory >> i) & 1) cleanTurns++;
      return {
        address: a,
        nickname,
        position: s.position,
        die1: s.lastDie1,
        die2: s.lastDie2,
        chips: s.chips,
        smoke: s.smoke,
        retired: s.retired,
        carbon: c,
        cleanTurns,
        netZeroReady: ready,
        levyTurnsLeft: s.levyTurnsLeft,
        yieldCarbon: y[0],
        yieldChips: y[1],
      };
    }),
  );

  const r = Number(round);
  const lastCouncil = r % 3 === 0 ? r - 3 : r - (r % 3);
  const [current, pendingRaw, buyVote] = await Promise.all([
    r % 3 === 0 ? readProposal(roomId, r) : Promise.resolve(undefined),
    readProposal(roomId, lastCouncil),
    readBuyVote(roomId, addrs[currentIdx], addrs, block.number),
  ]);

  return {
    host,
    status: STATUS[status],
    currentIdx,
    rolled,
    upgraded,
    round: r,
    turnStartedAt: Number(turnStartedAt),
    turnPausedAt: Number(turnPausedAt),
    chainTime: Number(block.timestamp),
    winner,
    winType,
    players,
    owners: [...board[0]],
    levels: [...board[1]].map(Number),
    specs: [...board[2]].map(Number),
    pools: [
      { carbon: forest[0], chips: forest[1] },
      { carbon: city[0], chips: city[1] },
    ],
    carbonFlashUsed: Number(flashRound) === r,
    current,
    pending: pendingRaw && !pendingRaw.executed ? pendingRaw : undefined,
    buyVote,
  };
}

const LOG_LIMIT = 200; // 遊戲紀錄最多保留幾行

async function chipsAt(roomId: bigint, players: readonly Address[], blockNumber: bigint): Promise<Balances> {
  const rows = await Promise.all(
    players.map((a) => publicClient.readContract({ ...core, blockNumber, functionName: "getPlayer", args: [roomId, a] })),
  );
  return new Map(players.map((a, i) => [a.toLowerCase(), rows[i].chips]));
}

/// 遊戲紀錄的餘額變化：有動到松果的區塊，讀前一個區塊和這個區塊的松果，交給 balanceNotes 對帳。
/// 回傳 `${blockNumber}-${logIndex}` → 要接在描述後面的文字
async function balanceNotesOf(
  roomId: bigint,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  logs: readonly { blockNumber: bigint | null; logIndex: number | null; eventName: string; args: any }[],
  g: GameView,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const players = g.players.map((p) => p.address);
  const blocks = new Map<bigint, typeof logs[number][]>();
  for (const l of logs) {
    if (l.blockNumber === null) continue;
    const list = blocks.get(l.blockNumber) ?? [];
    list.push(l);
    blocks.set(l.blockNumber, list);
  }
  // 一個區塊一個區塊讀，避免剛進房時一次送出上千個查詢
  for (const [block, events] of blocks) {
    if (block === 0n || !events.some(touchesChips)) continue;
    const [before, after] = await Promise.all([chipsAt(roomId, players, block - 1n), chipsAt(roomId, players, block)]);
    const notes = balanceNotes(events, before, after, players, (a) => playerName(g, a));
    events.forEach((e, i) => {
      if (notes[i]) result.set(`${e.blockNumber}-${e.logIndex}`, notes[i]);
    });
  }
  return result;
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
          // 只替會留在畫面上的紀錄算餘額；以區塊為單位截斷，同一個區塊的事件要一起對帳
          const cutoff = all.length > LOG_LIMIT ? all[all.length - LOG_LIMIT].blockNumber! : 0n;
          const notes = await balanceNotesOf(
            roomId,
            all.filter((l) => l.blockNumber! >= cutoff),
            g,
          ).catch(() => new Map<string, string>()); // 讀不到歷史餘額時照樣顯示紀錄，只是不標餘額
          const lines = all
            .map((l) => {
              const k = `${l.blockNumber}-${l.logIndex}`;
              const text = describe(l.eventName, l.args, g);
              return { key: k, text: text && text + (notes.get(k) ?? "") };
            })
            .filter((l) => l.text);
          if (lines.length && alive) setLogs((prev) => [...lines.reverse(), ...prev].slice(0, LOG_LIMIT));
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
  const p = g.players.find((x) => x.address.toLowerCase() === a.toLowerCase());
  const me = a.toLowerCase() === myAddress()?.toLowerCase() ? "（你）" : "";
  return p ? `${p.nickname}${me}` : short(a);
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
      return `${n(args.player)} 買下「${tile(args.tile)}」（${args.price}），特化為${SPECS[Number(args.spec)].icon}${SPECS[Number(args.spec)].name}`;
    case "TileUpgraded":
      return `${n(args.player)} 把「${tile(args.tile)}」升到 ${args.level} 級`;
    case "RentPaid":
      return args.to === ZERO
        ? `${n(args.from)} 在碳稅局繳了 ${args.amount} 松果`
        : `${n(args.from)} 付給 ${n(args.to)} 過路費 ${args.amount}`;
    case "CarbonProduced":
      return `🍃 ${n(args.player)} 的生態保護區產出 ${args.amount} 片碳權`;
    case "CommerceIncome":
      return `🏢 ${n(args.player)} 的商業保護區收入 ${args.amount} 松果`;
    case "LevyPaid":
      return `🧾 ${n(args.player)} 繳了全面碳稅 ${args.amount} 松果`;
    case "SmokeAdded":
      return `💨 ${n(args.player)} 黑煙 +${args.amount}（累計 ${args.total}）`;
    case "ChanceDrawn":
      return `${n(args.player)} 抽到機會卡：${["綠色補助金 +800", "環境罰款 -500", "工廠外洩 黑煙 +15"][Number(args.card)]}`;
    case "FlashCombo":
      return `⚡ ${n(args.player)} 閃電貸借 ${args.borrowed}、發動 ${args.actions} 個技能，還清本息（利息 ${args.interest}）`;
    case "CarbonFlash":
      return `💧 ${n(args.player)} 碳權閃電貸借 ${args.borrow}、跨池買賣 ${args.actions} 步，還清本息（手續費 ${args.fee} 回到池子）`;
    case "SkillUsed":
      return `🪄 ${n(args.player)} 發動「${SKILLS[Number(args.skill)].name}」${Number(args.skill) === 2 ? "" : `→「${tile(args.target)}」`}`;
    case "CarbonTraded":
      return `${n(args.player)} 在${POOLS[Number(args.pool)].name}${args.isBuy ? "買入" : "賣出"} ${args.amount} 片碳權（${args.chips} 松果）`;
    case "CarbonRetired":
      return `🌱 ${n(args.player)} 永久銷毀 ${args.amount} 片碳權（淨零進度 +${args.counted}）`;
    case "TurnEnded":
      return args.skipped ? `⏰ ${n(args.player)} 超時，被跳過` : `${n(args.player)} 結束回合`;
    case "BillApplied":
      return Number(args.bill) === 0
        ? `🏛️ 法案通過：${args.target === ZERO ? "沒有唯一的黑煙王（最高黑煙不只一人），重稅落空" : `向黑煙王 ${n(args.target)} 徵收 ${args.amount}`}`
        : `🏛️ 法案通過：全面碳稅！接下來 ${args.amount} 回合，每人回合結束時繳「黑煙 × 5」`;
    case "Proposed":
      return `🏛️ ${n(args.proposer)} 在第 ${args.round} 回合提案「${BILLS[Number(args.bill)]}」`;
    case "BuyApplied":
      return `🏗️ ${n(args.applicant)} 申請買下「${tile(args.tile)}」（${args.price}，${SPECS[Number(args.spec)].name}），開放其他玩家投票 ${BUY_VOTE_WINDOW} 秒`;
    case "BuyVoted":
      return `🗳️ ${n(args.voter)} 投${args.support ? "贊成" : "反對"}`;
    case "BribeStageOpened":
      return `⏸️ 有人反對（贊成 ${args.yes} / 反對 ${args.no}），暫停進入賄選階段 ${BUY_VOTE_WINDOW} 秒`;
    case "BribeOffered":
      return `💰 ${n(args.applicant)} 向 ${n(args.voter)} 開價：吸收他 ${args.smoke} 點黑煙，換他改投贊成`;
    case "BribeAccepted":
      return `🤝 ${n(args.voter)} 收下賄賂，${args.smoke} 點黑煙轉給 ${n(args.applicant)}，反對改成贊成`;
    case "BribeRejected":
      return `❌ ${n(args.voter)} 拒絕了 ${n(args.applicant)} 的賄賂，維持反對`;
    case "BuyResolved":
      return `🏗️ 買地投票${args.passed ? "通過" : "沒通過"}（贊成 ${args.yes} / 反對 ${args.no}）`;
    case "GameFinished":
      return `🏆 ${n(args.winner)} 獲勝！`;
    default:
      return "";
  }
}
