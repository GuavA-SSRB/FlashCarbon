import { currentLanguage, tr } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { addresses, carbon, core, dao, myAddress, publicClient } from "./chain";
import { balanceMoves, touchesChips, ZERO, type Balances, type ChipNote } from "./balanceLog";
import { BILLS, POOLS, SKILLS, SPECS, TILES } from "./board";
import type { IconName } from "./icons";
import { LATE_SEAT_CARBON } from "./rules";

export const MAX_PLAYERS = 6; // 和合約的 MAX_PLAYERS 一致
export const STATUS = ["None", "Lobby", "Playing", "Finished"] as const;
export const winTypes = () => [
  "",
  tr("資本家路線：松果達到 12,000", "Capitalist: reached 12,000 pinecones"),
  tr("淨零霸主路線：淨零進度達到 40 片（抵銷黑煙用掉的碳權不算），而且最近 4 回合有 3 回合 0 黑煙", "Net-zero champion: 40 points beyond smoke offsets and 3 clean turns in the last 4"),
  tr("20 回合結束：松果最多", "Most pinecones after 20 rounds"),
  tr("提前結束：房主結束遊戲、全員離線，或超過 10 分鐘沒人推進回合，不判勝負", "No winner. The host ended the game, everyone went offline, or play stalled for over 10 minutes."),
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
              const { eventName, args } = l;
              const entry = describe(eventName, args, g);
              if (!entry) return null;
              let language = currentLanguage();
              let text = entry.text;
              // 保留事件資料，切換語言時不必重新抓取紀錄或重播動畫。
              return {
                ...entry,
                key: k,
                chips: notes.get(k),
                get text() {
                  if (language !== currentLanguage()) {
                    text = describe(eventName, args, g)!.text;
                    language = currentLanguage();
                  }
                  return text;
                },
              };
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
  const me = a.toLowerCase() === myAddress()?.toLowerCase() ? tr("（你）", " (you)") : "";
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
      return by(args.player, "join", tr("{0} 加入房間", "{0} joined the room", n(args.player)));
    case "GameStarted":
      return sys("flag", tr("遊戲開始，後手補償：第 2 位起每晚一位多拿 {0} 片碳權", "Game started. Each seat after the first gets {0} more credits than the previous seat.", LATE_SEAT_CARBON));
    case "DiceRolled":
      return {
        ...by(args.player, "dice", tr("{0} 擲出 {1} + {2}，走到「{3}」", "{0} rolled {1} + {2} and landed on {3}", n(args.player), args.d1, args.d2, tile(args.newPosition)), args.newPosition),
        dice: [Number(args.d1), Number(args.d2)],
      };
    case "PassedStart":
      return by(args.player, "start", tr("{0} 經過起點，領 {1} 松果", "{0} passed Start and collected {1} pinecones", n(args.player), args.salary), 0);
    case "TileBought":
      return by(
        args.player,
        "land",
        tr("{0} 買下「{1}」（{2}），特化為{3}", "{0} bought {1} for {2} and chose {3}", n(args.player), tile(args.tile), args.price, SPECS[Number(args.spec)].name),
        args.tile,
      );
    case "TileTakenOver":
      return by(
        args.buyer,
        "takeover",
        tr("{0} 用 {1} 高價收購 {2} 的「{3}」{4}", "{0} paid {1} to {2} for {3}{4}", n(args.buyer), args.price, n(args.seller), tile(args.tile), args.buyback ? tr("（搶地戰買回）", " (buyback)") : ""),
        args.tile,
      );
    case "TileUpgraded":
      return by(args.player, "upgrade", tr("{0} 把「{1}」升到 {2} 級", "{0} upgraded {1} to level {2}", n(args.player), tile(args.tile), args.level), args.tile);
    case "RentPaid":
      return args.to === ZERO
        ? by(args.from, "carbonTax", tr("{0} 在碳稅局繳了 {1} 松果", "{0} paid {1} pinecones at the Tax Office", n(args.from), args.amount))
        : by(args.from, "chips", tr("{0} 付給 {1} 過路費 {2}", "{0} paid {1} rent of {2} pinecones", n(args.from), n(args.to), args.amount));
    case "CarbonProduced":
      return by(args.player, "carbon", tr("{0} 的生態保護區產出 {1} 片碳權", "{0} earned {1} cTON from eco reserves", n(args.player), args.amount));
    case "CommerceIncome":
      return by(args.player, "commerce", tr("{0} 的商業保護區收入 {1} 松果", "{0} earned {1} pinecones from trade reserves", n(args.player), args.amount));
    case "LevyPaid":
      return by(args.player, "levy", tr("{0} 繳了全面碳稅 {1} 松果", "{0} paid a carbon levy of {1} pinecones", n(args.player), args.amount));
    case "SmokeAdded":
      return by(args.player, "smoke", tr("{0} 黑煙 +{1}（累計 {2}）", "{0} gained {1} smoke (total {2})", n(args.player), args.amount, args.total));
    case "ChanceDrawn":
      return by(
        args.player,
        "chance",
        tr("{0} 抽到機會卡：{1}", "{0} drew Chance: {1}", n(args.player), [tr("綠色補助金 +800", "Green grant +800"), tr("環境罰款 -500", "Environmental fine −500"), tr("工廠外洩 黑煙 +15", "Factory leak +15 smoke")][Number(args.card)]),
      );
    case "FlashCombo":
      return by(args.player, "bolt", tr("{0} 閃電貸借 {1}、發動 {2} 個技能，還清本息（利息 {3}）", "{0} borrowed {1}, used {2} skills and repaid the loan plus {3} interest", n(args.player), args.borrowed, args.actions, args.interest));
    case "CarbonFlash":
      return by(
        args.player,
        "drop",
        tr("{0} 碳權閃電貸借 {1}、跨池買賣 {2} 步，還清本息（手續費 {3} 回到池子）", "{0} borrowed {1}, made {2} cross-market trades and repaid the loan plus {3} in pool fees", n(args.player), args.borrow, args.actions, args.fee),
      );
    case "CarbonInjected":
      return sys("carbon", tr("{0}湧入 {1} 片碳權，價格下跌", "{0} received {1} cTON. Prices fell.", POOLS[Number(args.pool)].name, args.amount));
    case "SkillUsed":
      return Number(args.skill) === 2
        ? by(args.player, "skill", tr("{0} 發動「{1}」", "{0} used {1}", n(args.player), SKILLS[2].name))
        : by(args.player, "skill", tr("{0} 發動「{1}」→「{2}」", "{0} used {1} on {2}", n(args.player), SKILLS[Number(args.skill)].name, tile(args.target)), args.target);
    case "CarbonTraded":
      return by(
        args.player,
        "swap",
        tr("{0} 在{1}{2} {3} 片碳權（{4} 松果）", "{0} · {1} · {2} {3} cTON for {4} pinecones", n(args.player), POOLS[Number(args.pool)].name, args.isBuy ? tr("買入", "Buy") : tr("賣出", "Sell"), args.amount, args.chips),
      );
    case "CarbonRetired":
      return by(args.player, "retired", tr("{0} 永久銷毀 {1} 片碳權（淨零進度 +{2}）", "{0} retired {1} cTON (net zero +{2})", n(args.player), args.amount, args.counted));
    case "PlayerAway":
      return by(args.player, "away", tr("{0} 離線，之後由 BOT 代打", "{0} went offline. A bot will take over.", n(args.player)));
    case "BotTurn":
      return by(args.player, "bot", tr("BOT 替 {0} 走這回合", "Bot played for {0}", n(args.player)));
    case "PlayerBack":
      return by(args.player, "back", tr("{0} 回來了", "{0} returned", n(args.player)));
    case "TurnEnded":
      // 超時被跳過是值得注意的事，當一般的一行；正常結束回合才當分隔線
      return args.skipped
        ? by(args.player, "timer", tr("{0} 超時，被跳過", "{0} timed out and was skipped", n(args.player)))
        : { ...by(args.player, "done", tr("{0} 結束回合", "{0} ended their turn", n(args.player))), turnEnd: true };
    case "Proposed":
      return sys("council", tr("議會提出第 {0} 回合的法案「{1}」，開放投票", "Round {0}: voting opened on {1}", args.round, BILLS[Number(args.bill)].name));
    case "Executed":
      return sys(
        "council",
        args.passed ? tr("法案「{0}」通過，立即生效", "{0} passed and took effect", BILLS[Number(args.bill)].name) : tr("法案「{0}」沒有通過", "{0} was rejected", BILLS[Number(args.bill)].name),
      );
    case "BillPaid": {
      const to = (args.to as string[]).map(n).join(tr("、", ", "));
      return sys(
        "council",
        args.from === ZERO
          ? tr("國庫發給 {0} 各 {1} 松果", "Treasury paid {0} each {1} pinecones", to, args.each)
          : tr("{0} 繳 {1} 松果，{2} 各分 {3}", "{0} paid {1} pinecones. Recipients: {2} ({3} each)", n(args.from), args.each * BigInt(args.to.length), to, args.each),
      );
    }
    case "BillCarbon": {
      const to = (args.to as string[]).map(n).join(tr("、", ", "));
      return sys(
        "council",
        args.from === ZERO ? tr("議會發給 {0} 各 {1} 片碳權", "Council gave {0} each {1} cTON", to, args.each) : tr("{0} 分給 {1} 各 {2} 片碳權", "{0} gave {1} each {2} cTON", n(args.from), to, args.each),
      );
    }
    case "TileSeized":
      return {
        ...sys("council", tr("議會強制徵收 {0} 的「{1}」作環保用途，補償 {2} 松果，地變回空地", "Council acquired {1} from {0} for {2} pinecones. The land is now vacant.", n(args.owner), tile(args.tile), args.value)),
        tile: Number(args.tile),
      };
    case "PoolsBought":
      return sys("council", tr("議會收購並銷毀森林交易所 {0} 片、城市交易所 {1} 片碳權", "Council bought and retired {0} cTON from Forest and {1} cTON from City", args.forest, args.city));
    case "Paused":
      return sys("pause", tr("房主暫停了遊戲", "Host paused the game"));
    case "Resumed":
      return sys("play", tr("房主繼續遊戲（暫停了 {0} 秒，回合剩餘時間接著算）", "Host resumed after {0} seconds. The turn timer continues.", args.pausedFor));
    case "GameFinished":
      return Number(args.winType) === WIN_ABORTED
        ? sys("stop", tr("遊戲提前結束，不判勝負", "Game ended early without a winner"))
        : by(args.winner, "trophy", tr("{0} 獲勝！", "{0} wins!", n(args.winner)));
    default:
      return null;
  }
}
