// 遊戲紀錄餘額變化的測試：事件金額照合約算法加減，對得上才逐行標示，對不上就在最後一行列總變化。
import { describe, expect, it } from "vitest";
import { balanceNotes, ZERO, type Balances, type ChainEvent } from "./balanceLog";

const alice = "0x00000000000000000000000000000000000000a1";
const bob = "0x00000000000000000000000000000000000000b0";
const carol = "0x00000000000000000000000000000000000000c0";
const players = [alice, bob, carol];
const names: Record<string, string> = { [alice]: "Alice", [bob]: "Bob", [carol]: "Carol" };
const name = (a: string) => names[a.toLowerCase()];

const bal = (a: bigint, b: bigint, c: bigint): Balances =>
  new Map([
    [alice, a],
    [bob, b],
    [carol, c],
  ]);
const ev = (eventName: string, args: object): ChainEvent => ({ eventName, args });

describe("balanceNotes", () => {
  it("付過路費：付的人和收的人都標前後餘額", () => {
    const events = [
      ev("DiceRolled", { player: alice, d1: 2, d2: 3, newPosition: 5 }),
      ev("RentPaid", { from: alice, to: bob, amount: 600n }),
    ];
    const notes = balanceNotes(events, bal(1000n, 2000n, 1500n), bal(400n, 2600n, 1500n), players, name);
    expect(notes).toEqual(["", "（松果 1000 → 400；Bob 2000 → 2600）"]);
  });

  it("同一個區塊連續多筆：每一行都是當下的餘額", () => {
    const events = [
      ev("CommerceIncome", { player: alice, amount: 280n }),
      ev("PassedStart", { player: alice, salary: 1000n }),
      ev("RentPaid", { from: alice, to: ZERO, amount: 300n }), // 碳稅局
    ];
    const notes = balanceNotes(events, bal(500n, 0n, 0n), bal(1480n, 0n, 0n), players, name);
    expect(notes).toEqual(["（松果 500 → 780）", "（松果 780 → 1780）", "（松果 1780 → 1480）"]);
  });

  it("環境罰款不夠扣就扣光", () => {
    const events = [ev("ChanceDrawn", { player: alice, card: 1 })];
    const notes = balanceNotes(events, bal(300n, 0n, 0n), bal(0n, 0n, 0n), players, name);
    expect(notes).toEqual(["（松果 300 → 0）"]);
  });

  it("升級花升級前價值的一半；買碳權扣松果", () => {
    // tile 1 基礎價 800：1 級升 2 級花 400
    const events = [
      ev("TileUpgraded", { player: alice, tile: 1, level: 2 }),
      ev("CarbonTraded", { player: alice, pool: 0, isBuy: true, amount: 5n, chips: 120n }),
    ];
    const notes = balanceNotes(events, bal(2000n, 0n, 0n), bal(1480n, 0n, 0n), players, name);
    expect(notes).toEqual(["（松果 2000 → 1600）", "（松果 1600 → 1480）"]);
  });

  it("黑煙王重稅：黑煙王寫在前面，其他人平分", () => {
    const events = [ev("BillApplied", { bill: 0, target: bob, amount: 1000n })];
    const notes = balanceNotes(events, bal(1000n, 4000n, 2000n), bal(1500n, 3000n, 2500n), players, name);
    expect(notes).toEqual(["（松果 4000 → 3000；Alice 1000 → 1500、Carol 2000 → 2500）"]);
  });

  it("閃電貸算不出每一步：改在最後一行列出所有變動的人", () => {
    const events = [
      ev("SkillUsed", { player: alice, skill: 0, target: 5 }),
      ev("FlashCombo", { player: alice, borrowed: 3000n, interest: 300n, actions: 1n }),
    ];
    const notes = balanceNotes(events, bal(2000n, 1000n, 1500n), bal(500n, 2200n, 1500n), players, name);
    expect(notes).toEqual(["", "（松果：Alice 2000 → 500、Bob 1000 → 2200）"]);
  });

  it("加總和實際餘額對不上時不逐行標示", () => {
    const events = [ev("RentPaid", { from: alice, to: bob, amount: 600n })];
    const notes = balanceNotes(events, bal(1000n, 2000n, 0n), bal(400n, 2700n, 0n), players, name);
    expect(notes).toEqual(["（松果：Alice 1000 → 400、Bob 2000 → 2700）"]);
  });

  it("沒有動到松果的區塊不標示", () => {
    const events = [ev("SmokeAdded", { player: alice, amount: 10n, total: 40n })];
    expect(balanceNotes(events, bal(1n, 2n, 3n), bal(1n, 2n, 3n), players, name)).toEqual([""]);
  });
});
