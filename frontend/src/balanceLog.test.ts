// 遊戲紀錄餘額變化的測試：事件金額照合約算法加減，對得上才逐行標示，對不上就在最後一行列總變化。
import { describe, expect, it } from "vitest";
import { balanceMoves, balanceNotes, ZERO, type Balances, type ChainEvent } from "./balanceLog";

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

  it("升級用事件裡的 cost 扣松果；買碳權扣松果", () => {
    // tile 1 基礎價 800：1 級升 2 級花 400（合約 TileUpgraded 事件帶 cost）
    const events = [
      ev("TileUpgraded", { player: alice, tile: 1, level: 2, cost: 400n }),
      ev("CarbonTraded", { player: alice, pool: 0, isBuy: true, amount: 5n, chips: 120n }),
    ];
    const notes = balanceNotes(events, bal(2000n, 0n, 0n), bal(1480n, 0n, 0n), players, name);
    expect(notes).toEqual(["（松果 2000 → 1600）", "（松果 1600 → 1480）"]);
  });

  it("直接購買空地：扣基礎價", () => {
    const events = [ev("TileBought", { player: alice, tile: 5, price: 1000n, spec: 0 })];
    const notes = balanceNotes(events, bal(5000n, 0n, 0n), bal(4000n, 0n, 0n), players, name);
    expect(notes).toEqual(["（松果 5000 → 4000）"]);
  });

  it("付過路費後高價收購：收購者付錢、原地主收錢，每一行都是當下的餘額", () => {
    // 合約 test_TakeoverLevelThreePaysUpgrades：3 級雨林價值 4050 → 收購價 4860
    const events = [
      ev("RentPaid", { from: alice, to: bob, amount: 1080n }),
      ev("TileTakenOver", { buyer: alice, seller: bob, tile: 23, price: 4860n, buyback: false }),
    ];
    const notes = balanceNotes(events, bal(6000n, 5000n, 0n), bal(60n, 10940n, 0n), players, name);
    expect(notes).toEqual(["（松果 6000 → 4920；Bob 5000 → 6080）", "（松果 4920 → 60；Bob 6080 → 10940）"]);
  });

  it("易手過的地升級：照事件的 cost，不用基礎價推算", () => {
    // 合約 test_LandPriceDrivesRentUpgradeAndNextTakeover：地價 1200 的 1 級地升級花 600（用基礎價推算會是 500）
    const events = [ev("TileUpgraded", { player: alice, tile: 5, level: 2, cost: 600n })];
    const notes = balanceNotes(events, bal(3800n, 0n, 0n), bal(3200n, 0n, 0n), players, name);
    expect(notes).toEqual(["（松果 3800 → 3200）"]);
  });

  it("黑煙王重稅：黑煙王寫在前面，其他人平分", () => {
    const events = [ev("BillPaid", { from: bob, to: [alice, carol], each: 500n })];
    const notes = balanceNotes(events, bal(1000n, 4000n, 2000n), bal(1500n, 3000n, 2500n), players, name);
    expect(notes).toEqual(["（松果 4000 → 3000；Alice 1000 → 1500、Carol 2000 → 2500）"]);
  });

  it("國庫撥款：沒有付款人，每個領到的人各自標示", () => {
    const events = [ev("BillPaid", { from: ZERO, to: [alice, bob, carol], each: 1000n })];
    const notes = balanceNotes(events, bal(0n, 100n, 200n), bal(1000n, 1100n, 1200n), players, name);
    expect(notes).toEqual(["（松果 0 → 1000；Bob 100 → 1100、Carol 200 → 1200）"]);
  });

  it("強制徵收：地主拿回目前價值", () => {
    const events = [ev("TileSeized", { owner: bob, tile: 5, value: 1500n })];
    const notes = balanceNotes(events, bal(0n, 5000n, 0n), bal(0n, 6500n, 0n), players, name);
    expect(notes).toEqual(["（松果 5000 → 6500）"]);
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

// 遊戲紀錄的松果標籤用的結構化版本：每人一筆 { who, from, to }
describe("balanceMoves", () => {
  it("黑煙王重稅：黑煙王排第一個，逐筆對得上時 summary 是 false", () => {
    const events = [ev("BillPaid", { from: bob, to: [alice, carol], each: 500n })];
    const [note] = balanceMoves(events, bal(1000n, 4000n, 2000n), bal(1500n, 3000n, 2500n), players);
    expect(note).toEqual({
      summary: false,
      moves: [
        { who: bob, from: 4000n, to: 3000n },
        { who: alice, from: 1000n, to: 1500n },
        { who: carol, from: 2000n, to: 2500n },
      ],
    });
  });

  it("算不出每一步：只在最後一個動到松果的事件放整個區塊的總變化，summary 是 true", () => {
    const events = [
      ev("SkillUsed", { player: alice, skill: 0, target: 5 }),
      ev("FlashCombo", { player: alice, borrowed: 3000n, interest: 300n, actions: 1n }),
    ];
    const notes = balanceMoves(events, bal(2000n, 1000n, 1500n), bal(500n, 2200n, 1500n), players);
    expect(notes).toEqual([
      null,
      {
        summary: true,
        moves: [
          { who: alice, from: 2000n, to: 500n },
          { who: bob, from: 1000n, to: 2200n },
        ],
      },
    ]);
  });

  it("沒有動到松果的事件是 null", () => {
    const events = [ev("DiceRolled", { player: alice, d1: 1, d2: 2, newPosition: 3 })];
    expect(balanceMoves(events, bal(1n, 2n, 3n), bal(1n, 2n, 3n), players)).toEqual([null]);
  });
});
