import { tr } from "./i18n";
// 技能閃電貸的盈虧預覽：照 MonopolyCore.flashCombo / _useSkill 的順序模擬一次。
// 改了合約的技能算法或順序，這裡要一起改，否則預覽會和上鏈結果不一致。
import { SKILLS, TILES, raisedLandPrice, takeoverPrice } from "./board";
import {
  FLASH_MAX_BORROW,
  FLASH_RATE,
  FLASH_RATE_GROUP,
  MAX_BUYBACKS,
  MAX_LEVEL,
  ROBIN_HOOD,
  RUG_PULL,
  SKILL_SLOTS,
  SMOKE_LOCK,
  SMOKE_PER_FLASH,
  VAMPIRE,
  fmt,
} from "./rules";
import type { GameView } from "./useGame";

export const ZERO = "0x0000000000000000000000000000000000000000";
export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export interface SkillSlot {
  skill: number;
  target: number;
}

export interface SkillStepPreview {
  label: string;
  rich?: string; // 劫富濟貧的對象（首富的地址），前端換成玩家名稱顯示
  chips: bigint; // 這個技能讓自己的松果變多少
  smoke: bigint; // 這個技能增加的黑煙（已套用護盾）
  shield: boolean;
}

export interface FlashPreview {
  steps: SkillStepPreview[];
  error?: string; // 合約會因為還款以外的原因 revert
  borrowSmoke: bigint;
  rate: bigint; // 利率 %
  interest: bigint;
  due: bigint; // 本金 + 利息
  beforeRepay: bigint; // 技能做完、還款前手上的松果
  after: bigint; // 還款後的松果（還不起時是 0）
  short: bigint; // 還差多少；夠還時是 0
  ok: boolean; // 預估會成功上鏈
  smokeBefore: bigint;
  smokeAfter: bigint;
  board: { owners: string[]; levels: number[]; prices: number[]; firstOwners: string[]; buybacks: number[] }; // 技能做完之後的棋盤（用來決定下一個技能能選哪些地）
}

/// 這次組合技最多能放幾個技能：集齊同色系（微電網共鳴）多 1 格
export const maxSkillSlots = (game: GameView, me: string) =>
  hasFullGroup([...game.owners] as string[], me) ? SKILL_SLOTS + 1 : SKILL_SLOTS; // 和下面 previewFlashCombo 開頭的檢查一致

/// 模擬 flashCombo(borrow, slots)。只讀 game，不會改到它。
export function previewFlashCombo(game: GameView, me: string, borrow: bigint, slots: SkillSlot[]): FlashPreview {
  const owners = [...game.owners] as string[];
  const levels = [...game.levels];
  const prices = [...game.prices];
  const firstOwners = [...game.firstOwners] as string[];
  const buybacks = [...game.buybacks];
  const chips = new Map(game.players.map((p) => [p.address.toLowerCase(), p.chips]));
  const meKey = me.toLowerCase();
  const myChips = () => chips.get(meKey) ?? 0n;
  const addChips = (who: string, x: bigint) => chips.set(who.toLowerCase(), (chips.get(who.toLowerCase()) ?? 0n) + x);
  const player = game.players.find((p) => same(p.address, me));
  const smokeBefore = player?.smoke ?? 0n;
  let smoke = smokeBefore;
  let error: string | undefined;

  // flashCombo 開頭的檢查
  if (smoke > SMOKE_LOCK) error = tr("黑煙 {0} 超過 {1}，被鎖住，不能發動", "Smoke {0} exceeds {1}. Skills locked.", smoke, SMOKE_LOCK);
  if (borrow > FLASH_MAX_BORROW) error ||= tr("借款上限 {0}", "Maximum loan: {0}", fmt(FLASH_MAX_BORROW));
  const resonance = hasFullGroup(owners, me);
  const maxActions = resonance ? SKILL_SLOTS + 1 : SKILL_SLOTS;
  if (slots.length > maxActions) error ||= tr("最多只能放 {0} 個技能（集齊同色系可解鎖第 {1} 格）", "Up to {0} skills. Complete a color set for slot {1}.", maxActions, SKILL_SLOTS + 1);

  // 借款
  addChips(me, borrow);
  const borrowSmoke = borrow > 0n ? SMOKE_PER_FLASH : 0n;
  smoke += borrowSmoke;

  const steps: SkillStepPreview[] = [];
  for (const [i, s] of slots.entries()) {
    if (error) break;
    const no = tr("第 {0} 個技能（{1}）", "Skill {0} ({1})", i + 1, SKILLS[s.skill].name);
    // 護盾在每個技能發動前重新判斷：前面的吸血鬼搶到地，後面的技能就有護盾
    const shield = owners.some((o, t) => same(o, me) && levels[t] > 0);
    const before = myChips();
    let skillSmoke: bigint;
    let label: string;
    let richTarget: string | undefined;
    const t = s.target;

    if (s.skill === 0) {
      const victim = owners[t];
      if (t >= TILES.length || same(victim, ZERO) || same(victim, me)) {
        error = tr("{0}：要選別人的地", "{0}: choose another player's reserve", no);
        break;
      }
      // 和合約一致：搶地戰中、地主已經買回的地，吸血鬼不能插手
      if (buybacks[t] > 0) {
        error = tr("{0}：#{1} 正在搶地戰，地主已經買回，吸血鬼不能搶", "{0}: the owner bought back #{1} this turn. Vampire Attack cannot take it.", no, t);
        break;
      }
      // 和合約 _changeHands 一致：付目前價值（地價加升級）的 120%，地價本身漲 120%
      const cost = BigInt(takeoverPrice(prices[t], levels[t]));
      if (myChips() < cost) {
        error = tr("{0}：松果不足，要付 {1}，當下只有 {2}", "{0}: need {1} pinecones, have {2}", no, fmt(cost), fmt(myChips()));
        break;
      }
      addChips(me, -cost);
      addChips(victim, cost);
      owners[t] = me;
      firstOwners[t] = me; // 吸血鬼不開搶地戰，搶到就是新地主
      prices[t] = raisedLandPrice(prices[t]);
      if (levels[t] < MAX_LEVEL) levels[t] += 1;
      skillSmoke = VAMPIRE.smoke;
      label = `→ #${t} ${TILES[t].name}`;
    } else if (s.skill === 1) {
      if (t >= TILES.length || !same(owners[t], me)) {
        error = tr("{0}：#{1} 不是你的地", "{0}: you do not own #{1}", no, t);
        break;
      }
      // 和合約一致：搶地戰中（地主還沒表態）不能拆，否則原地主就沒機會買回
      if (!same(firstOwners[t], me)) {
        error = tr("{0}：#{1} 正在搶地戰，等原地主表態後才能拆", "{0}: wait for the original owner's decision before demolishing #{1}", no, t);
        break;
      }
      if (levels[t] < RUG_PULL.minLevel) {
        error = tr("{0}：只能拆 {1} 級以上的地（#{2} 是 {3} 級）", "{0}: requires level {1} or higher (#{2} is level {3})", no, RUG_PULL.minLevel, t, levels[t]);
        break;
      }
      addChips(me, (BigInt(TILES[t].price) * RUG_PULL.payoutPct) / 100n);
      owners[t] = ZERO;
      levels[t] = 0;
      prices[t] = 0; // 清空後地價、原地主、買回次數都重設
      firstOwners[t] = ZERO;
      buybacks[t] = 0;
      skillSmoke = RUG_PULL.smoke;
      label = `→ #${t} ${TILES[t].name}`;
    } else {
      // 首富用「當下」的松果判斷，借來的錢也算在你身上；同分時取加入順序最前面的人
      let rich = "";
      let best = 0n;
      for (const p of game.players) {
        const c = chips.get(p.address.toLowerCase()) ?? 0n;
        if (rich === "" || c > best) {
          best = c;
          rich = p.address;
        }
      }
      if (same(rich, me)) {
        error = tr("{0}：你現在就是首富（借款也算在你身上），不能對自己劫富", "{0}: you are the richest player including the loan. You cannot target yourself.", no);
        break;
      }
      if (myChips() < ROBIN_HOOD.fee) {
        error = tr("{0}：松果不足，發動要 {1}", "{0}: you need {1} pinecones to use this skill", no, ROBIN_HOOD.fee);
        break;
      }
      addChips(me, -ROBIN_HOOD.fee);
      const tax = (chips.get(rich.toLowerCase()) ?? 0n) / ROBIN_HOOD.taxPct;
      addChips(rich, -tax);
      const share = tax / BigInt(game.players.length - 1);
      for (const p of game.players) if (!same(p.address, rich)) addChips(p.address, share);
      skillSmoke = ROBIN_HOOD.smoke;
      label = tr("→ 首富 {0}…", "→ Richest: {0}…", rich.slice(0, 6));
      richTarget = rich;
    }

    if (shield) skillSmoke /= 2n;
    smoke += skillSmoke;
    steps.push({ label, rich: richTarget, chips: myChips() - before, smoke: skillSmoke, shield });
  }

  const rate = resonance ? FLASH_RATE_GROUP : FLASH_RATE;
  const interest = (borrow * rate) / 100n;
  const due = borrow + interest;
  const beforeRepay = myChips();
  const short = beforeRepay < due ? due - beforeRepay : 0n;
  const ok = !error && short === 0n;
  return {
    steps,
    error,
    borrowSmoke,
    rate,
    interest,
    due,
    beforeRepay,
    after: ok ? beforeRepay - due : 0n,
    short,
    ok,
    smokeBefore,
    smokeAfter: smoke,
    board: { owners, levels, prices, firstOwners, buybacks },
  };
}

/// 第 slotIndex 個技能槽能合法選的地：照前面技能做完之後的棋盤判斷
/// （例如先吸血鬼搶到地升到 2 級，下一個技能就能對同一塊地 Rug Pull；吸血鬼不能選搶地戰中、地主已買回的地）
export function validTargets(game: GameView, me: string, borrow: bigint, slots: SkillSlot[], slotIndex: number, skill: number) {
  const { owners, levels, firstOwners, buybacks } = previewFlashCombo(game, me, borrow, slots.slice(0, slotIndex)).board;
  return TILES.filter((t) => t.kind === "property")
    .filter((t) =>
      skill === 0
        ? !same(owners[t.id], ZERO) && !same(owners[t.id], me) && buybacks[t.id] === 0
        : skill === 1
          ? same(owners[t.id], me) && same(firstOwners[t.id], me) && levels[t.id] >= RUG_PULL.minLevel
          : true,
    )
    .map((t) => t.id);
}

/// 和合約 _hasFullGroup 一致：某個色系 3 塊都是自己的
function hasFullGroup(owners: string[], me: string) {
  const count = new Map<number, number>();
  TILES.forEach((t) => {
    if (t.kind === "property" && same(owners[t.id], me)) count.set(t.group, (count.get(t.group) ?? 0) + 1);
  });
  return [...count.values()].some((c) => c === 3);
}
