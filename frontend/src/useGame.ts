import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { addresses, carbon, core, dao, myAddress, publicClient } from "./chain";
import { balanceMoves, touchesChips, ZERO, type Balances, type ChipNote } from "./balanceLog";
import { BILLS, POOLS, SKILLS, SPECS, TILES } from "./board";
import type { IconName } from "./icons";
import { LATE_SEAT_CARBON } from "./rules";

export const MAX_PLAYERS = 6; // 和合約的 MAX_PLAYERS 一致
export const STATUS = ["None", "Lobby", "Playing", "Finished"] as const;
export const WIN_TYPES = [
  "",
  "資本家路線：松果達到 12,000",
  "淨零霸主路線：淨零進度達到 40 片（抵銷黑煙用掉的碳權不算），而且最近 4 回合有 3 回合 0 黑煙",
  "20 回合結束：松果最多",
  "提前結束：房主結束遊戲、全員離線，或超過 10 分鐘沒人推進回合，不判勝負",
];

/// 和合約 WinType.Aborted 一致
export const WIN_ABORTED = 4;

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
  away: boolean; // 離線：閒置被跳過或主動離開，由 BOT 代打
}

export interface ProposalView {
  id: bigint;
  bill: number;
  round: number;
  yes: bigint;
  no: bigint;
  executed: boolean; // 已經表決完（過半立即表決，或這一輪結束時結算）
  passed: boolean;
  iVoted: boolean;
}

export const TURN_TIMEOUT = 120; // 操作過的回合上限；實際期限看鏈上的 turnDeadline

export interface GameView {
  host: Address;
  status: (typeof STATUS)[number];
  currentIdx: number;
  rolled: boolean;
  upgraded: boolean; // 這回合已經升級過
  round: number;
  turnDeadline: number; // 這回合的期限（鏈上時間），依目前玩家離線、沒操作、操作過而不同
  acted: boolean; // 目前玩家這回合操作過
  chainTime: number;
  paused: boolean; // 房主暫停中：行動按鈕全部 disable
  clock: number; // 算回合剩餘時間用的時間：平常是鏈上時間，暫停中停在暫停那一刻
  winner: Address;
  winType: number;
  players: PlayerView[];
  owners: Address[];
  levels: number[];
  specs: number[]; // 0 生態、1 商業
  prices: number[]; // 鏈上存的目前地價，無主地是 0（顯示時用 board.ts 的 landPrice 換成基礎價）
  firstOwners: Address[]; // 地主；搶地戰中是被收購前、可以買回的人
  buybacks: number[]; // 搶地戰中地主這回合買回的次數，回合結束歸零
  pools: [PoolView, PoolView]; // 森林、城市兩個碳權池
  current?: ProposalView; // 這一輪的法案（第 1 輪沒有）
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

/// 遊戲紀錄用到的圖示名稱（對應 icons.tsx）
export type LogIcon = IconName;

/// 一行遊戲紀錄。actor 是做這件事的玩家（系統訊息沒有），tile 是牽涉到的格子（棋盤會閃一下）
export interface LogLine {
  key: string;
  icon: LogIcon;
  text: string;
  chips?: ChipNote; // 這個事件讓誰的松果從多少變多少
  actor?: string;
  tile?: number;
  turnEnd?: boolean; // 回合結束：紀錄裡當成分隔線
  dice?: [number, number]; // 擲骰事件的點數，骰子盤用它播動畫
}


async function readProposal(roomId: bigint, round: number): Promise<ProposalView | undefined> {
  if (round <= 0) return undefined;
  const id = await publicClient.readContract({ ...dao, functionName: "proposalOfRound", args: [roomId, round] });
  if (id === 0n) return undefined;
  const [p, iVoted] = await Promise.all([
    publicClient.readContract({ ...dao, functionName: "proposals", args: [id] }),
    publicClient.readContract({ ...dao, functionName: "hasVoted", args: [id, myAddress() ?? ZERO] }),
  ]);
  const [, bill, pRound, yes, no, executed, passed] = p;
  return { id, bill: Number(bill), round: Number(pRound), yes, no, executed, passed, iVoted };
}

async function loadGame(roomId: bigint): Promise<GameView> {
  const block = await publicClient.getBlock();
  const [room, board, land, forest, city, pause] = await Promise.all([
    publicClient.readContract({ ...core, functionName: "getRoom", args: [roomId], blockNumber: block.number }),
    publicClient.readContract({ ...core, functionName: "getBoard", args: [roomId] }),
    publicClient.readContract({ ...core, functionName: "getLand", args: [roomId] }),
    publicClient.readContract({ ...core, functionName: "getPool", args: [roomId, 0] }),
    publicClient.readContract({ ...core, functionName: "getPool", args: [roomId, 1] }),
    publicClient.readContract({ ...core, functionName: "pauseState", args: [roomId], blockNumber: block.number }),
  ]);
  const [paused, pausedAt] = pause;
  const [host, status, currentIdx, rolled, round, , winner, winType, addrs, upgraded] = room;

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
        away: s.away,
      };
    }),
  );

  const r = Number(round);
  const [[deadline, acted], current] = await Promise.all([
    // 不存在的房間沒有玩家，合約算不出期限
    addrs.length > 0
      ? publicClient.readContract({ ...core, functionName: "getTurn", args: [roomId], blockNumber: block.number })
      : Promise.resolve([0n, false] as const),
    readProposal(roomId, r),
  ]);

  return {
    host,
    status: STATUS[status],
    currentIdx,
    rolled,
    upgraded,
    round: r,
    turnDeadline: Number(deadline),
    acted,
    chainTime: Number(block.timestamp),
    paused,
    clock: paused ? Number(pausedAt) : Number(block.timestamp),
    winner,
    winType,
    players,
    owners: [...board[0]],
    levels: [...board[1]].map(Number),
    specs: [...board[2]].map(Number),
    prices: [...land[0]].map(Number),
    firstOwners: [...land[1]],
    buybacks: [...land[2]].map(Number),
    pools: [
      { carbon: forest[0], chips: forest[1] },
      { carbon: city[0], chips: city[1] },
    ],
    current,
  };
}

const LOG_LIMIT = 200; // 遊戲紀錄最多保留幾行

async function chipsAt(roomId: bigint, players: readonly Address[], blockNumber: bigint): Promise<Balances> {
  const rows = await Promise.all(
    players.map((a) => publicClient.readContract({ ...core, blockNumber, functionName: "getPlayer", args: [roomId, a] })),
  );
  return new Map(players.map((a, i) => [a.toLowerCase(), rows[i].chips]));
}

/// 遊戲紀錄的餘額變化：有動到松果的區塊，讀前一個區塊和這個區塊的松果，交給 balanceMoves 對帳。
/// 回傳 `${blockNumber}-${logIndex}` → 這個事件的松果變化
async function balanceNotesOf(
  roomId: bigint,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  logs: readonly { blockNumber: bigint | null; logIndex: number | null; eventName: string; args: any }[],
  g: GameView,
): Promise<Map<string, ChipNote>> {
  const result = new Map<string, ChipNote>();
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
    const notes = balanceMoves(events, before, after, players);
    events.forEach((e, i) => {
      const n = notes[i];
      if (n) result.set(`${e.blockNumber}-${e.logIndex}`, n);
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
            // Proposed、Executed 帶 roomId；Voted 沒有，會被下面的房號篩掉
            publicClient.getContractEvents({ ...dao, fromBlock: from, toBlock: head }),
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
          ).catch(() => new Map<string, ChipNote>()); // 讀不到歷史餘額時照樣顯示紀錄，只是不標餘額
          const lines = all
            .map((l): LogLine | null => {
              const k = `${l.blockNumber}-${l.logIndex}`;
              const entry = describe(l.eventName, l.args, g);
              return entry && { ...entry, key: k, chips: notes.get(k) };
            })
            .filter((l): l is LogLine => l !== null)
            .reverse(); // 新的在上面。不能放進 setLogs 裡：StrictMode 會執行兩次，又反轉回來
          if (lines.length && alive) setLogs((prev) => [...lines, ...prev].slice(0, LOG_LIMIT));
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

/// 一行遊戲紀錄的內容：文字裡不放 emoji，圖示另外用 icon 欄位畫，排版才會整齊
type Entry = Omit<LogLine, "key" | "chips">;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function describe(name: string, args: any, g: GameView): Entry | null {
  const n = (a: string) => playerName(g, a);
  const tile = (t: number | bigint) => TILES[Number(t)]?.name ?? `#${t}`;
  const by = (actor: string, icon: LogIcon, text: string, t?: number | bigint): Entry => ({
    icon,
    actor,
    text,
    tile: t === undefined ? undefined : Number(t),
  });
  const sys = (icon: LogIcon, text: string): Entry => ({ icon, text });
  switch (name) {
    case "PlayerJoined":
      return by(args.player, "join", `${n(args.player)} 加入房間`);
    case "GameStarted":
      return sys("flag", `遊戲開始，後手補償：第 2 位起每晚一位多拿 ${LATE_SEAT_CARBON} 片碳權`);
    case "DiceRolled":
      return {
        ...by(args.player, "dice", `${n(args.player)} 擲出 ${args.d1} + ${args.d2}，走到「${tile(args.newPosition)}」`, args.newPosition),
        dice: [Number(args.d1), Number(args.d2)],
      };
    case "PassedStart":
      return by(args.player, "start", `${n(args.player)} 經過起點，領 ${args.salary} 松果`, 0);
    case "TileBought":
      return by(
        args.player,
        "land",
        `${n(args.player)} 買下「${tile(args.tile)}」（${args.price}），特化為${SPECS[Number(args.spec)].name}`,
        args.tile,
      );
    case "TileTakenOver":
      return by(
        args.buyer,
        "takeover",
        `${n(args.buyer)} 用 ${args.price} 高價收購 ${n(args.seller)} 的「${tile(args.tile)}」${args.buyback ? "（搶地戰買回）" : ""}`,
        args.tile,
      );
    case "TileUpgraded":
      return by(args.player, "upgrade", `${n(args.player)} 把「${tile(args.tile)}」升到 ${args.level} 級`, args.tile);
    case "RentPaid":
      return args.to === ZERO
        ? by(args.from, "carbonTax", `${n(args.from)} 在碳稅局繳了 ${args.amount} 松果`)
        : by(args.from, "chips", `${n(args.from)} 付給 ${n(args.to)} 過路費 ${args.amount}`);
    case "CarbonProduced":
      return by(args.player, "carbon", `${n(args.player)} 的生態保護區產出 ${args.amount} 片碳權`);
    case "CommerceIncome":
      return by(args.player, "commerce", `${n(args.player)} 的商業保護區收入 ${args.amount} 松果`);
    case "LevyPaid":
      return by(args.player, "levy", `${n(args.player)} 繳了全面碳稅 ${args.amount} 松果`);
    case "SmokeAdded":
      return by(args.player, "smoke", `${n(args.player)} 黑煙 +${args.amount}（累計 ${args.total}）`);
    case "ChanceDrawn":
      return by(
        args.player,
        "chance",
        `${n(args.player)} 抽到機會卡：${["綠色補助金 +800", "環境罰款 -500", "工廠外洩 黑煙 +15"][Number(args.card)]}`,
      );
    case "FlashCombo":
      return by(args.player, "bolt", `${n(args.player)} 閃電貸借 ${args.borrowed}、發動 ${args.actions} 個技能，還清本息（利息 ${args.interest}）`);
    case "CarbonFlash":
      return by(
        args.player,
        "drop",
        `${n(args.player)} 碳權閃電貸借 ${args.borrow}、跨池買賣 ${args.actions} 步，還清本息（手續費 ${args.fee} 回到池子）`,
      );
    case "CarbonInjected":
      return sys("carbon", `${POOLS[Number(args.pool)].name}湧入 ${args.amount} 片碳權，價格下跌`);
    case "SkillUsed":
      return Number(args.skill) === 2
        ? by(args.player, "skill", `${n(args.player)} 發動「${SKILLS[2].name}」`)
        : by(args.player, "skill", `${n(args.player)} 發動「${SKILLS[Number(args.skill)].name}」→「${tile(args.target)}」`, args.target);
    case "CarbonTraded":
      return by(
        args.player,
        "swap",
        `${n(args.player)} 在${POOLS[Number(args.pool)].name}${args.isBuy ? "買入" : "賣出"} ${args.amount} 片碳權（${args.chips} 松果）`,
      );
    case "CarbonRetired":
      return by(args.player, "retired", `${n(args.player)} 永久銷毀 ${args.amount} 片碳權（淨零進度 +${args.counted}）`);
    case "PlayerAway":
      return by(args.player, "away", `${n(args.player)} 離線，之後由 BOT 代打`);
    case "BotTurn":
      return by(args.player, "bot", `BOT 替 ${n(args.player)} 走這回合`);
    case "PlayerBack":
      return by(args.player, "back", `${n(args.player)} 回來了`);
    case "TurnEnded":
      // 超時被跳過是值得注意的事，當一般的一行；正常結束回合才當分隔線
      return args.skipped
        ? by(args.player, "timer", `${n(args.player)} 超時，被跳過`)
        : { ...by(args.player, "done", `${n(args.player)} 結束回合`), turnEnd: true };
    case "Proposed":
      return sys("council", `議會提出第 ${args.round} 回合的法案「${BILLS[Number(args.bill)].name}」，開放投票`);
    case "Executed":
      return sys(
        "council",
        args.passed ? `法案「${BILLS[Number(args.bill)].name}」通過，立即生效` : `法案「${BILLS[Number(args.bill)].name}」沒有通過`,
      );
    case "BillPaid": {
      const to = (args.to as string[]).map(n).join("、");
      return sys(
        "council",
        args.from === ZERO
          ? `國庫發給 ${to} 各 ${args.each} 松果`
          : `${n(args.from)} 繳 ${args.each * BigInt(args.to.length)} 松果，${to} 各分 ${args.each}`,
      );
    }
    case "BillCarbon": {
      const to = (args.to as string[]).map(n).join("、");
      return sys(
        "council",
        args.from === ZERO ? `議會發給 ${to} 各 ${args.each} 片碳權` : `${n(args.from)} 分給 ${to} 各 ${args.each} 片碳權`,
      );
    }
    case "TileSeized":
      return {
        ...sys("council", `議會強制徵收 ${n(args.owner)} 的「${tile(args.tile)}」作環保用途，補償 ${args.value} 松果，地變回空地`),
        tile: Number(args.tile),
      };
    case "PoolsBought":
      return sys("council", `議會收購並銷毀森林交易所 ${args.forest} 片、城市交易所 ${args.city} 片碳權`);
    case "Paused":
      return sys("pause", "房主暫停了遊戲");
    case "Resumed":
      return sys("play", `房主繼續遊戲（暫停了 ${args.pausedFor} 秒，回合剩餘時間接著算）`);
    case "GameFinished":
      return Number(args.winType) === WIN_ABORTED
        ? sys("stop", "遊戲提前結束，不判勝負")
        : by(args.winner, "trophy", `${n(args.winner)} 獲勝！`);
    default:
      return null;
  }
}
