// 技能閃電貸預覽的測試：情境和數字對照 contracts/test/FlashCarbon.t.sol 的同名測試。
// 合約測試的結果改了（例如改了技能數值），這裡的預期也要一起改。
import { describe, expect, it } from "vitest";
import { TILES } from "./board";
import { previewFlashCombo, validTargets, ZERO, type SkillSlot } from "./flashPreview";
import { START_CHIPS, START_SMOKE } from "./rules";
import type { GameView } from "./useGame";

const alice = "0x00000000000000000000000000000000000000a1";
const bob = "0x00000000000000000000000000000000000000b0";
const carol = "0x00000000000000000000000000000000000000c0";

// 棋盤：tile 1、2、4 是第 0 色系（基礎價 800）；tile 5 是第 1 色系（1000）
const T1 = 1;
const T2 = 2;
const T4 = 4;
const T5 = 5;

const VAMPIRE = 0;
const RUG_PULL = 1;
const ROBIN_HOOD = 2;

/// 和合約測試的 setUp 一樣：alice、bob、carol 三人，開局松果與黑煙，可以再用 h_ 風格的參數覆寫
function game(
  opts: {
    chips?: Record<string, bigint>;
    smoke?: Record<string, bigint>;
    tiles?: [number, string, number][];
    prices?: Record<number, number>;
    firstOwners?: Record<number, string>;
    buybacks?: Record<number, number>;
  } = {},
) {
  const owners: string[] = Array(24).fill(ZERO);
  const levels: number[] = Array(24).fill(0);
  const prices: number[] = Array(24).fill(0);
  const firstOwners: string[] = Array(24).fill(ZERO);
  const buybacks: number[] = Array(24).fill(0);
  // 和合約測試的 h_setTile 一樣：有地主時地價是基礎價，可以再用 opts.prices 覆寫（模擬易手過的地）
  for (const [t, owner, level] of opts.tiles ?? []) {
    owners[t] = owner;
    levels[t] = level;
    prices[t] = TILES[t].price;
    firstOwners[t] = owner;
  }
  for (const [t, price] of Object.entries(opts.prices ?? {})) prices[Number(t)] = price;
  for (const [t, who] of Object.entries(opts.firstOwners ?? {})) firstOwners[Number(t)] = who;
  for (const [t, n] of Object.entries(opts.buybacks ?? {})) buybacks[Number(t)] = n;
  const players = [alice, bob, carol].map((address) => ({
    address,
    chips: opts.chips?.[address] ?? START_CHIPS,
    smoke: opts.smoke?.[address] ?? START_SMOKE,
  }));
  // 預覽只用到 players 的 address / chips / smoke，以及 owners、levels、prices、firstOwners、buybacks
  return { players, owners, levels, prices, firstOwners, buybacks } as unknown as GameView;
}

const act = (skill: number, target = 0): SkillSlot => ({ skill, target });

describe("previewFlashCombo：對照合約測試", () => {
  it("test_FlashVampire_Success：吸血鬼成功，付補償金與利息", () => {
    const pv = previewFlashCombo(game({ tiles: [[T5, bob, 1]] }), alice, 5_000n, [act(VAMPIRE, T5)]);
    expect(pv.ok).toBe(true);
    expect(pv.error).toBeUndefined();
    // 補償金 = 1000 × 120% = 1200；利息 = 5000 × 5% = 250
    expect(pv.interest).toBe(250n);
    expect(pv.after).toBe(5_000n - 1_200n - 250n);
    expect(pv.smokeAfter).toBe(30n + 20n + 40n); // 開局 30 + 借款 20 + 吸血鬼 40（沒有地，無護盾）
    expect(pv.board.owners[T5]).toBe(alice);
    expect(pv.board.levels[T5]).toBe(2);
  });

  it("test_FlashVampire_RevertsWhenCannotRepay：還不出來 → RepayFailed(2100, 900)", () => {
    const pv = previewFlashCombo(game({ chips: { [alice]: 100n }, tiles: [[T5, bob, 1]] }), alice, 2_000n, [act(VAMPIRE, T5)]);
    expect(pv.ok).toBe(false);
    expect(pv.error).toBeUndefined(); // 不是不合法，是錢不夠還
    expect(pv.due).toBe(2_100n);
    expect(pv.beforeRepay).toBe(900n); // 100 + 2000 借款 − 1200 補償
    expect(pv.short).toBe(1_200n);
  });

  it("test_FlashCombo_RugPullToRepay：吸血鬼搶地 + Rug Pull 湊錢剛好還清", () => {
    const pv = previewFlashCombo(
      game({ chips: { [alice]: 100n }, tiles: [[T5, bob, 1], [T1, alice, 2]] }),
      alice,
      2_000n,
      [act(VAMPIRE, T5), act(RUG_PULL, T1)],
    );
    // 100 + 2000 − 1200 + 1200(800×1.5) − 2100 = 0
    expect(pv.ok).toBe(true);
    expect(pv.after).toBe(0n);
    expect(pv.board.owners[T5]).toBe(alice);
    expect(pv.board.owners[T1]).toBe(ZERO);
  });

  it("test_VampirePaysValueWithUpgrades：付含升級的目前價值 × 120%，地價本身漲 120%", () => {
    const pv = previewFlashCombo(game({ tiles: [[23, bob, 3]] }), alice, 0n, [act(VAMPIRE, 23)]);
    expect(pv.ok).toBe(true);
    expect(pv.after).toBe(5_000n - 4_860n);
    expect(pv.board.levels[23]).toBe(3);
    expect(pv.board.prices[23]).toBe(2_160);
  });

  it("易手過的地：吸血鬼付漲過的地價 × 120%", () => {
    const pv = previewFlashCombo(game({ tiles: [[T5, bob, 1]], prices: { [T5]: 1_440 } }), alice, 0n, [act(VAMPIRE, T5)]);
    expect(pv.after).toBe(5_000n - 1_728n);
    expect(pv.board.prices[T5]).toBe(1_728);
  });

  it("test_RugPullRequiresLevel2：拆 1 級地不合法", () => {
    const pv = previewFlashCombo(game({ tiles: [[T1, alice, 1]] }), alice, 0n, [act(RUG_PULL, T1)]);
    expect(pv.ok).toBe(false);
    expect(pv.error).toMatch(/2 級以上/);
  });
});

describe("previewFlashCombo：和合約順序有關的細節", () => {
  it("護盾在每個技能前重新判斷：吸血鬼搶到地之後，下一個技能黑煙減半", () => {
    const pv = previewFlashCombo(game({ tiles: [[T5, bob, 1]], chips: { [bob]: 20_000n } }), alice, 0n, [
      act(VAMPIRE, T5),
      act(ROBIN_HOOD),
    ]);
    expect(pv.ok).toBe(true);
    expect(pv.steps.map((s) => [s.smoke, s.shield])).toEqual([
      [40n, false], // 發動前還沒有地
      [15n, true], // 搶到 T5 之後有護盾，30 減半
    ]);
  });

  it("首富用當下的松果判斷，借來的錢也算：借太多會讓劫富濟貧失敗", () => {
    const g = game({ chips: { [bob]: 6_000n } });
    expect(previewFlashCombo(g, alice, 0n, [act(ROBIN_HOOD)]).ok).toBe(true);
    const pv = previewFlashCombo(g, alice, 2_000n, [act(ROBIN_HOOD)]);
    expect(pv.ok).toBe(false);
    expect(pv.error).toMatch(/首富/);
  });

  it("劫富濟貧：付 300，首富的 10% 平分給其他人", () => {
    const pv = previewFlashCombo(game({ chips: { [bob]: 10_000n } }), alice, 0n, [act(ROBIN_HOOD)]);
    // 10000 × 10% = 1000，3 人局分給 2 人，各 500
    expect(pv.after).toBe(START_CHIPS - 300n + 500n);
  });

  it("test_ThirdSlotNeedsFullColorGroup：沒集齊同色系只能放 2 個技能；集齊後 3 個、利息降到 3%", () => {
    const slots = [act(ROBIN_HOOD), act(ROBIN_HOOD), act(ROBIN_HOOD)];
    const rich = { [bob]: 20_000n };
    const noGroup = previewFlashCombo(game({ chips: rich }), alice, 0n, slots);
    expect(noGroup.error).toMatch(/最多只能放 2 個/);

    const full = game({ chips: rich, tiles: [[T1, alice, 1], [T2, alice, 1], [T4, alice, 1]] });
    expect(previewFlashCombo(full, alice, 0n, slots).error).toBeUndefined();
    expect(previewFlashCombo(full, alice, 1_000n, [act(ROBIN_HOOD)]).interest).toBe(30n);
  });

  it("黑煙鎖住時不能發動", () => {
    const pv = previewFlashCombo(game({ smoke: { [alice]: 101n }, chips: { [bob]: 9_000n } }), alice, 0n, [act(ROBIN_HOOD)]);
    expect(pv.ok).toBe(false);
    expect(pv.error).toMatch(/鎖住/);
  });
});

describe("validTargets：技能槽能選哪些地", () => {
  it("吸血鬼只能選別人的地；Rug Pull 只能選自己 2 級以上的地", () => {
    const g = game({ tiles: [[T5, bob, 1], [T1, alice, 2], [T2, alice, 1]] });
    expect(validTargets(g, alice, 0n, [act(VAMPIRE)], 0, VAMPIRE)).toEqual([T5]);
    expect(validTargets(g, alice, 0n, [act(RUG_PULL)], 0, RUG_PULL)).toEqual([T1]);
  });

  it("test_VampireBlockedDuringLandWar：搶地戰中地主已買回的地不能選，硬選會被預覽擋下", () => {
    const g = game({ tiles: [[T5, bob, 1], [T4, carol, 1]], buybacks: { [T5]: 1 } });
    expect(validTargets(g, alice, 0n, [act(VAMPIRE)], 0, VAMPIRE)).toEqual([T4]);
    const pv = previewFlashCombo(g, alice, 0n, [act(VAMPIRE, T5)]);
    expect(pv.ok).toBe(false);
    expect(pv.error).toMatch(/搶地戰/);
  });

  it("test_VampireMakesNewOwner：吸血鬼搶到就是新地主，不算買回次數", () => {
    const pv = previewFlashCombo(game({ tiles: [[T5, bob, 1]] }), alice, 0n, [act(VAMPIRE, T5)]);
    expect(pv.ok).toBe(true);
    expect(pv.board.firstOwners[T5]).toBe(alice);
    expect(pv.board.buybacks[T5]).toBe(0);
  });

  it("test_LandWarBlocksRugPull：搶地戰中（原地主還沒表態）不能 Rug Pull 剛收購的地", () => {
    const g = game({ tiles: [[T5, alice, 2]], firstOwners: { [T5]: bob } });
    expect(validTargets(g, alice, 0n, [act(RUG_PULL)], 0, RUG_PULL)).toEqual([]);
    const pv = previewFlashCombo(g, alice, 0n, [act(RUG_PULL, T5)]);
    expect(pv.ok).toBe(false);
    expect(pv.error).toMatch(/搶地戰/);
  });

  it("Rug Pull 之後地主與買回次數重設", () => {
    const g = game({ tiles: [[T1, alice, 2]], firstOwners: { [T1]: alice } });
    const pv = previewFlashCombo(g, alice, 0n, [act(RUG_PULL, T1)]);
    expect(pv.board.firstOwners[T1]).toBe(ZERO);
    expect(pv.board.buybacks[T1]).toBe(0);
  });

  it("照前面技能做完的棋盤判斷：先吸血鬼搶到 T5（升到 2 級），下一格就能 Rug Pull T5", () => {
    const g = game({ tiles: [[T5, bob, 1]] });
    const slots = [act(VAMPIRE, T5), act(RUG_PULL, T5)];
    expect(validTargets(g, alice, 0n, slots, 1, RUG_PULL)).toEqual([T5]);
    expect(previewFlashCombo(g, alice, 0n, slots).ok).toBe(true);
  });
});
