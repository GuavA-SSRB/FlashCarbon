// 各畫面共用的小工具
import type { GameView, PoolView } from "./useGame";

/// 送交易的結果：失敗時帶合約 error 名稱（例如 RepayFailed），讓畫面決定要不要多做說明
export type ActResult = { ok: true } | { ok: false; error: string };

/// 所有按鈕共用的送交易函式（App 的 act）：排隊送出、顯示結果
export type Act = (label: () => string, fn: () => Promise<unknown>) => Promise<ActResult>;

/// 在棋盤上點格子當技能目標：只有 valid 裡的格子能點
export interface TilePick {
  id: string; // 哪個按鈕發起的，用來標示「正在選」
  valid: number[];
  prompt: string;
  onPick: (tile: number) => void;
}

/// 技能閃電貸回滾的重播：照預覽一步步演出「借錢 → 技能 → 還不出來 → 整筆倒帶」
export interface Replay {
  id: number;
  rows: () => { label: string; value: string }[];
  due: string; // 要還多少
  had: string; // 還款前手上有多少
  tiles: number[]; // 技能動到的格子，重播時在棋盤上閃一下
}

/// 碳權閃電貸在兩個行情板上的標記：每個池子要做的步驟（例如「借 500」「① 買 2 片」），點行情板 = 在這裡買、另一邊賣
export interface PoolPlan {
  labels: [string[], string[]]; // [森林, 城市]
  onPick: (buyPool: number) => void;
}

/// 牌桌上「操作區 ↔ 棋盤」共用的狀態，由 Table 持有
export interface Stage {
  setPoolPlan: (p: PoolPlan | null) => void;
  pick: TilePick | null;
  setPick: (p: TilePick | null) => void;
  setMarks: (m: number[]) => void; // 技能槽目前選的目標（第 i 個是第 i+1 個技能）
  showReplay: (r: Omit<Replay, "id">) => void;
}

export const IDLE_WARNING = 20; // 剩幾秒時提醒玩家快被標離線

// 暫停中 clock 停在暫停那一刻，剩餘秒數不會減少
export const secondsLeft = (game: GameView) => Math.max(0, game.turnDeadline - game.clock);

/// 碳權池現價：每片碳權約值多少松果
export const poolPrice = (pool: PoolView) => (pool.carbon > 0n ? (Number(pool.chips) / Number(pool.carbon)).toFixed(1) : "-");

export function rollbackKey(room: bigint) {
  return `fc-rollbacks-${room}`;
}
export function readRollbacks(room: bigint) {
  try {
    return Number(localStorage.getItem(rollbackKey(room)) ?? 0);
  } catch {
    return 0;
  }
}

/// 使用者有開「減少動態效果」時，動畫直接跳到結果
export const prefersReducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
