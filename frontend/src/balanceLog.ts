import { tr } from "./i18n";
// 遊戲紀錄的餘額變化：例如「付給 B 過路費 600（松果 1000 → 400；B 2000 → 2600）」。
//
// 事件裡沒有餘額，所以前端讀「這個區塊前一個區塊」的松果當起點，照事件順序把每一筆金額加減上去，
// 最後和「這個區塊」實際的松果比對。對得上才在每一行標出變化；對不上（例如閃電貸的技能
// 偷偷改了別人的松果，事件裡沒有金額），就改成在這個區塊最後一行列出整體的前後餘額，不亂猜。
//
// 每一種會動到松果的事件，算法要和合約一致（MonopolyCore.sol 的 rollDice、_resolveTile、
// upgradeTile、buyTile、takeoverTile、_buy、_sell、_settleTurnEnd、daoPay、daoSeize）。

export const ZERO = "0x0000000000000000000000000000000000000000";

export interface ChainEvent {
  eventName: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: any;
}

/// 一個區塊前後各玩家的松果（key 用小寫地址）
export type Balances = Map<string, bigint>;

/// 這個事件會不會讓松果變動；會的話這個區塊就需要讀前後餘額
export function touchesChips(e: ChainEvent): boolean {
  switch (e.eventName) {
    case "CommerceIncome":
    case "PassedStart":
    case "RentPaid":
    case "TileBought":
    case "TileUpgraded":
    case "TileTakenOver":
    case "LevyPaid":
    case "CarbonTraded":
    case "FlashCombo":
    case "CarbonFlash":
    case "BillPaid":
    case "TileSeized":
      return true;
    case "ChanceDrawn":
      return Number(e.args.card) <= 1; // 補助金、罰款；工廠外洩只加黑煙
    default:
      return false;
  }
}

const key = (a: string) => a.toLowerCase();

/// 單一事件讓誰的松果變多少；回傳 undefined 表示事件裡算不出來（閃電貸）
function deltas(e: ChainEvent, running: Balances, players: readonly string[]): [string, bigint][] | undefined {
  const a = e.args;
  switch (e.eventName) {
    case "CommerceIncome":
      return [[key(a.player), a.amount]];
    case "PassedStart":
      return [[key(a.player), a.salary]];
    case "RentPaid":
      return a.to === ZERO
        ? [[key(a.from), -(a.amount as bigint)]]
        : [
            [key(a.from), -(a.amount as bigint)],
            [key(a.to), a.amount],
          ];
    case "TileBought":
      return [[key(a.player), -(a.price as bigint)]];
    case "TileUpgraded":
      // 升級花費直接用事件裡的 cost（地價會隨易手上漲，前端推算不準）
      return [[key(a.player), -(a.cost as bigint)]];
    case "TileTakenOver":
      // 高價收購：收購者付 price，原地主收 price
      return [
        [key(a.buyer), -(a.price as bigint)],
        [key(a.seller), a.price],
      ];
    case "LevyPaid":
      return [[key(a.player), -(a.amount as bigint)]];
    case "CarbonTraded":
      return [[key(a.player), a.isBuy ? -(a.chips as bigint) : a.chips]];
    case "ChanceDrawn": {
      const card = Number(a.card);
      if (card === 0) return [[key(a.player), 800n]];
      if (card === 1) {
        const have = running.get(key(a.player)) ?? 0n;
        return [[key(a.player), have > 500n ? -500n : -have]];
      }
      return [];
    }
    case "BillPaid": {
      // 議會法案：from 付給 to 裡的每個人各 each；from 是 0 表示國庫撥款
      const to = a.to as string[];
      const each = a.each as bigint;
      const paid: [string, bigint][] = a.from === ZERO ? [] : [[key(a.from), -each * BigInt(to.length)]];
      return [...paid, ...to.map((p): [string, bigint] => [key(p), each])];
    }
    case "TileSeized":
      return [[key(a.owner), a.value]];
    case "FlashCombo":
    case "CarbonFlash":
      return undefined;
    default:
      return [];
  }
}

/// 一個人的松果變化
export interface ChipMove {
  who: string; // 小寫地址
  from: bigint;
  to: bigint;
}

/// 一個事件的松果變化。summary 表示逐筆算不準，這是整個區塊的總變化（掛在區塊最後一個動到松果的事件上）
export interface ChipNote {
  moves: ChipMove[];
  summary: boolean;
}

/// 回傳和 events 等長的陣列：每個事件的松果變化（沒有就是 null）。
/// events 必須是同一個區塊、照 logIndex 排好的事件；before / after 是區塊前後的松果。
export function balanceMoves(
  events: readonly ChainEvent[],
  before: Balances,
  after: Balances,
  players: readonly string[],
): (ChipNote | null)[] {
  const notes: (ChipNote | null)[] = events.map(() => null);
  if (!events.some(touchesChips)) return notes;

  const running: Balances = new Map(before);
  let exact = true;
  events.forEach((e, i) => {
    if (!exact || !touchesChips(e)) return;
    const d = deltas(e, running, players);
    if (!d) {
      exact = false;
      return;
    }
    const moves = d.map(([who, amount]) => {
      const from = running.get(who) ?? 0n;
      const to = from + amount;
      running.set(who, to);
      return { who, from, to };
    });
    if (moves.length) notes[i] = { moves, summary: false };
  });

  // 和實際餘額對不上（或中途有算不出來的事件）：改成在最後一個有說明的事件後面列出整體變化
  const consistent = exact && players.every((p) => (running.get(key(p)) ?? 0n) === (after.get(key(p)) ?? 0n));
  if (consistent) return notes;

  const moves = players
    .map(key)
    .filter((p) => (before.get(p) ?? 0n) !== (after.get(p) ?? 0n))
    .map((p) => ({ who: p, from: before.get(p) ?? 0n, to: after.get(p) ?? 0n }));
  const fallback: (ChipNote | null)[] = events.map(() => null);
  let last = -1;
  events.forEach((e, i) => {
    if (touchesChips(e)) last = i;
  });
  if (moves.length && last >= 0) fallback[last] = { moves, summary: true };
  return fallback;
}

/// balanceMoves 的文字版：每個事件要接在描述後面的餘額說明（沒有就是空字串）
export function balanceNotes(
  events: readonly ChainEvent[],
  before: Balances,
  after: Balances,
  players: readonly string[],
  name: (address: string) => string,
): string[] {
  return balanceMoves(events, before, after, players).map((n) =>
    !n ? "" : n.summary ? tr("（松果：{0}）", " (pinecones: {0})", n.moves.map((m) => `${name(m.who)} ${m.from} → ${m.to}`).join(tr("、", ", "))) : format(n.moves, name),
  );
}

/// 第一個人（付錢、收錢的本人）不寫名字：（松果 1000 → 400）；
/// 其他受影響的人接在後面：（松果 1000 → 400；B 2000 → 2600）
function format(moves: ChipMove[], name: (a: string) => string): string {
  if (!moves.length) return "";
  const [first, ...rest] = moves;
  const others = rest.filter((m) => m.from !== m.to).map((m) => `${name(m.who)} ${m.from} → ${m.to}`);
  if (moves.length > 1 && first.from === first.to) return tr("（松果：{0}）", " (pinecones: {0})", others.join(tr("、", ", ")));
  return tr("（松果 {0} → {1}{2}）", " (pinecones {0} → {1}{2})", first.from, first.to, others.length ? `${tr("；", ", ")}${others.join(tr("、", ", "))}` : "");
}
