// 數值平衡模擬器：照 MonopolyCore.sol 的整數算法跑大量對局，用來比較座位、路線與人數的平衡。
//
// 用法（在根目錄）：
//   npm run sim                                   用目前規則跑完整報告
//   npm run sim -- '{"WIN_CHIPS":13000}'          覆寫參數再跑（JSON，鍵名見下方 RULES 與 AI）
//
// 只模擬遊戲規則，不連鏈。合約的規則數值改了，RULES 要一起改（見 AGENTS.md「必須保持同步的地方」）。
// 有模擬：森林議會（每輪隨機提出七種法案之一、下一輪投票、過半立即生效）、前 2 回合隨機注入碳權、
//   碳權閃電貸跨池套利（每位玩家在自己回合把價差套到沒有利潤）。
// 簡化：每人在自己回合結束時投票（鏈上可以隨時投），所以法案通常在一輪中間生效；
//   注入碳權造成的價差由剛擲骰的人套走（鏈上誰先送交易誰拿）。
// 沒有模擬的部分：吸血鬼、Rug Pull、技能閃電貸借款、BOT 代打、離線與回合時間。
// 電腦策略很簡單，結果只能當方向參考，最後還是要真人試玩。

import { pathToFileURL } from "node:url";

/// 和 MonopolyCore 最上方的常數一致（括號是合約裡的名字）
const RULES = {
  MAX_ROUNDS: 20,
  START_CHIPS: 5_000,
  START_SMOKE: 30,
  LATE_SEAT_CARBON: 3,
  GO_SALARY: 1_000,
  WIN_CHIPS: 12_000,
  WIN_RETIRED: 40,
  NET_ZERO_WINDOW: 4,
  NET_ZERO_CLEAN: 3,
  ECO_YIELD: 2,
  COMMERCE_YIELD_PCT: 35,
  GROUP_BONUS: 2,
  FUEL_SMOKE: 10,
  SMOKE_LOCK: 100,
  SMOKE_FACTORY: 20,
  SMOKE_CUT_PER_RETIRE: 25,
  FOREST_POOL: [30, 6_000], // FOREST_POOL_CARBON / FOREST_POOL_CHIPS
  CITY_POOL: [15, 3_000], // CITY_POOL_CARBON / CITY_POOL_CHIPS
  AMM_FEE_BPS: 100,
  CARBON_FLASH_FEE: 2,
  INJECT_ROUNDS: 2,
  INJECT_MIN: 2,
  INJECT_SPAN: 3,
  LEVY_PER_SMOKE: 5,
  LEVY_TURNS: 3,
  TAKEOVER_PCT: 120,
  MAX_BUYBACKS: 2,
  // 以下是合約邏輯裡直接寫的數字（tileInfo、rentOf、_resolveTile、_useSkill、applyHeavyTax）
  BASE_PRICE: 800,
  PRICE_STEP: 200,
  RENT_DIV: 5,
  CARBON_TAX_PER_SMOKE: 10,
  CHANCE_GRANT: 800,
  CHANCE_FINE: 500,
  CHANCE_SMOKE: 15,
  ROBIN_FEE: 300,
  ROBIN_PCT: 10,
  ROBIN_SMOKE: 30,
  // GreenDAO 的常數
  HEAVY_TAX_DIV: 4,
  SEIZE_CARBON: 2,
  DIVIDEND: 1_000,
  CLEAN_BONUS: 2_000,
};

/// 電腦玩家的行為開關（不是遊戲規則）
const AI = {
  DAO: true, // 森林議會（每輪一個法案）
  ARB: true, // 碳權閃電貸跨池套利
  ROBIN: true, // 首富快達標時，其他人用劫富濟貧
  DODGE_HEAVY_TAX: true, // 議會提出重稅或強制徵收時，資本家先把黑煙清到 0 再投票
  SELL_FLOOR: 250, // 混合路線：碳權至少賣這個價才賣，否則銷毀
  RESERVE: 600, // 買地、升級後至少留下的松果
};

let P = { ...RULES, ...AI };
let TILES = [];

// ───────────────── 亂數（mulberry32，固定種子方便重現） ─────────────────
let seed = 1;
function rand() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const die = () => 1 + Math.floor(rand() * 6);

function setup(over, s0) {
  P = { ...RULES, ...AI, ...over };
  TILES = Array.from({ length: 24 }, (_, t) => tileInfo(t));
  seed = s0;
}

// ───────────────── 規則（對照合約的同名函式） ─────────────────
const divUp = (a, b) => (a === 0 ? 0 : Math.floor((a - 1) / b) + 1);

function tileInfo(t) {
  if (t === 0) return { kind: "start" };
  if (t === 6) return { kind: "factory" };
  if (t === 12) return { kind: "council" };
  if (t === 18) return { kind: "tax" };
  if (t === 3 || t === 15) return { kind: "chance" };
  const skipped = [3, 6, 12, 15, 18].filter((x) => t > x).length;
  const group = Math.floor((t - skipped - 1) / 3);
  return { kind: "prop", group, price: P.BASE_PRICE + group * P.PRICE_STEP };
}
const poolOfTile = (t) => (t < 12 ? 0 : 1);
const landPrice = (g, t) => g.prices[t] || TILES[t].price;
function tileValue(g, t) {
  let v = landPrice(g, t);
  for (let i = 1; i < g.levels[t]; i++) v += Math.floor(v / 2);
  return v;
}
const rentOf = (g, t) => Math.floor(landPrice(g, t) / P.RENT_DIV) * g.levels[t];

function quoteBuy(g, pool, amount) {
  const p = g.pools[pool];
  if (amount <= 0 || amount >= p.carbon) return Infinity;
  const base = divUp(p.chips * amount, p.carbon - amount);
  return base + divUp(base * P.AMM_FEE_BPS, 10_000);
}
function quoteSell(g, pool, amount) {
  const p = g.pools[pool];
  const gross = Math.floor((p.chips * amount) / (p.carbon + amount));
  return gross - divUp(gross * P.AMM_FEE_BPS, 10_000);
}
function buy(g, pl, amount) {
  const pool = g.pools[poolOfTile(pl.pos)];
  const cost = quoteBuy(g, poolOfTile(pl.pos), amount);
  if (cost > pl.chips) return;
  pl.chips -= cost;
  pool.carbon -= amount;
  pool.chips += cost;
  pl.carbon += amount;
}
function sell(g, pl, amount) {
  if (amount <= 0) return;
  const pool = g.pools[poolOfTile(pl.pos)];
  const gain = quoteSell(g, poolOfTile(pl.pos), amount);
  pl.carbon -= amount;
  pool.carbon += amount;
  pool.chips -= gain;
  pl.chips += gain;
}
function retire(pl, amount) {
  if (amount <= 0) return;
  pl.carbon -= amount;
  const offset = divUp(pl.smoke, P.SMOKE_CUT_PER_RETIRE);
  pl.retired += amount > offset ? amount - offset : 0;
  pl.smoke = Math.max(0, pl.smoke - amount * P.SMOKE_CUT_PER_RETIRE);
}

function groupSameSpec(g, who, group, spec) {
  let n = 0;
  for (let t = 0; t < 24; t++) {
    if (TILES[t].kind !== "prop" || TILES[t].group !== group) continue;
    if (g.owners[t] !== who || g.specs[t] !== spec) return false;
    n++;
  }
  return n === 3;
}
function yieldOf(g, who) {
  let carbon = 0;
  let chips = 0;
  for (let t = 0; t < 24; t++) {
    if (g.owners[t] !== who) continue;
    const mult = groupSameSpec(g, who, TILES[t].group, g.specs[t]) ? P.GROUP_BONUS : 1;
    if (g.specs[t] === ECO) carbon += P.ECO_YIELD * g.levels[t] * mult;
    else chips += Math.floor((TILES[t].price * P.COMMERCE_YIELD_PCT) / 100) * g.levels[t] * mult;
  }
  return [carbon, chips];
}

const richest = (g) => g.players.reduce((best, p) => (p.chips > best.chips ? p : best), g.players[0]).i;
const ownsLand = (g, who) => g.owners.some((o) => o === who);
function clearTile(g, t) {
  g.owners[t] = -1;
  g.levels[t] = 0;
  g.prices[t] = 0;
  g.firstOwners[t] = -1;
  g.buybacks[t] = 0;
}
function finish(g, who, type) {
  g.over = true;
  g.winner = who;
  g.winType = type;
}
function checkWin(g, who) {
  if (!g.over && g.players[who].chips >= P.WIN_CHIPS) finish(g, who, "capitalist");
}

function newGame(strats) {
  return {
    round: 1,
    over: false,
    proposal: null,
    winner: -1,
    winType: null,
    pools: [
      { carbon: P.FOREST_POOL[0], chips: P.FOREST_POOL[1] },
      { carbon: P.CITY_POOL[0], chips: P.CITY_POOL[1] },
    ],
    owners: Array(24).fill(-1),
    levels: Array(24).fill(0),
    specs: Array(24).fill(0),
    prices: Array(24).fill(0),
    firstOwners: Array(24).fill(-1),
    buybacks: Array(24).fill(0),
    players: strats.map((s, i) => ({
      i,
      s,
      pos: 0,
      chips: P.START_CHIPS,
      smoke: P.START_SMOKE,
      carbon: i * P.LATE_SEAT_CARBON, // 後手補償
      retired: 0,
      cleanHistory: 0,
      turnsEnded: 0,
      levyTurnsLeft: 0,
    })),
  };
}

/// 前 INJECT_ROUNDS 回合，每次擲骰有 1/人數 的機率隨機挑一個池子注入 2～4 片碳權（對照 _maybeInject）
function maybeInject(g) {
  if (g.round > P.INJECT_ROUNDS || Math.floor(rand() * g.players.length) !== 0) return;
  const pool = g.pools[Math.floor(rand() * 2)];
  pool.carbon += P.INJECT_MIN + Math.floor(rand() * P.INJECT_SPAN);
}

/// 碳權閃電貸：向便宜的池子借松果，便宜的池子買、貴的池子賣，選利潤最大的片數；沒利潤就不做
function arbitrage(g, pl) {
  const [a, b] = g.pools;
  const cheap = a.chips / a.carbon < b.chips / b.carbon ? 0 : 1;
  const dear = 1 - cheap;
  let best = 0;
  let bestK = 0;
  for (let k = 1; k < g.pools[cheap].carbon; k++) {
    const cost = quoteBuy(g, cheap, k);
    if (cost > g.pools[cheap].chips) break; // 借款上限 = 借款池的松果存量（BorrowTooLarge）
    const profit = quoteSell(g, dear, k) - cost - divUp(cost * P.CARBON_FLASH_FEE, 100);
    if (profit <= best) break;
    [best, bestK] = [profit, k];
  }
  if (bestK === 0) return;
  const cost = quoteBuy(g, cheap, bestK);
  const fee = divUp(cost * P.CARBON_FLASH_FEE, 100);
  const gain = quoteSell(g, dear, bestK);
  g.pools[cheap].carbon -= bestK;
  g.pools[cheap].chips += cost + fee;
  g.pools[dear].carbon += bestK;
  g.pools[dear].chips -= gain;
  pl.chips += gain - cost - fee;
}

function resolveTile(g, pl) {
  const t = pl.pos;
  const kind = TILES[t].kind;
  if (kind === "prop") {
    const owner = g.owners[t];
    if (owner !== -1 && owner !== pl.i) {
      const rent = Math.min(rentOf(g, t), pl.chips);
      pl.chips -= rent;
      g.players[owner].chips += rent;
      checkWin(g, owner);
    }
  } else if (kind === "factory") pl.smoke += P.SMOKE_FACTORY;
  else if (kind === "tax") pl.chips -= Math.min(pl.smoke * P.CARBON_TAX_PER_SMOKE, pl.chips);
  else if (kind === "chance") {
    const card = Math.floor(rand() * 3);
    if (card === 0) pl.chips += P.CHANCE_GRANT;
    else if (card === 1) pl.chips = Math.max(0, pl.chips - P.CHANCE_FINE);
    else pl.smoke += P.CHANCE_SMOKE;
  }
}

function settleTurnEnd(g, pl) {
  if (pl.levyTurnsLeft > 0) {
    pl.levyTurnsLeft--;
    pl.chips -= Math.min(pl.smoke * P.LEVY_PER_SMOKE, pl.chips);
  }
  const clean = pl.smoke === 0;
  pl.cleanHistory = ((pl.cleanHistory << 1) | (clean ? 1 : 0)) & ((1 << P.NET_ZERO_WINDOW) - 1);
  pl.turnsEnded++;
  if (!clean || pl.retired < P.WIN_RETIRED || pl.turnsEnded < P.NET_ZERO_WINDOW) return;
  let count = 0;
  for (let i = 0; i < P.NET_ZERO_WINDOW; i++) count += (pl.cleanHistory >> i) & 1;
  if (count >= P.NET_ZERO_CLEAN) finish(g, pl.i, "netzero");
}

// ───────────────── 森林議會（對照 GreenDAO） ─────────────────
const BILLS = ["heavyTax", "carbonLevy", "expropriate", "carbonBuyback", "dividend", "carbonShare", "cleanBonus"];

/// 最高（或最多）而且只有一人；沒有或同分時回傳 -1
function uniqueTop(ps, key) {
  let top = -1;
  let max = 0;
  let tie = false;
  for (const p of ps) {
    const v = key(p);
    if (v > max) [max, top, tie] = [v, p.i, false];
    else if (v === max && v > 0) tie = true;
  }
  return tie ? -1 : top;
}
function cleanest(ps) {
  const min = Math.min(...ps.map((p) => p.smoke));
  return ps.filter((p) => p.smoke === min);
}
const others = (ps, skip) => ps.filter((p) => p.i !== skip);

function applyBill(g, bill) {
  const ps = g.players;
  if (bill === "heavyTax") {
    const king = uniqueTop(ps, (p) => p.smoke);
    if (king === -1) return;
    const share = Math.floor(Math.floor(ps[king].chips / P.HEAVY_TAX_DIV) / (ps.length - 1));
    ps[king].chips -= share * (ps.length - 1);
    for (const p of others(ps, king)) p.chips += share;
    checkWin(g, richest(g));
  } else if (bill === "carbonLevy") {
    for (const p of ps) p.levyTurnsLeft = P.LEVY_TURNS;
  } else if (bill === "expropriate") {
    const king = uniqueTop(ps, (p) => p.smoke);
    if (king === -1) return;
    let best = 0;
    let tile = -1;
    for (let t = 0; t < 24; t++) {
      if (g.owners[t] !== king) continue;
      const v = tileValue(g, t);
      if (v > best) [best, tile] = [v, t];
    }
    if (tile === -1) return;
    clearTile(g, tile);
    ps[king].chips += best;
    checkWin(g, king);
    for (const p of others(ps, king)) p.carbon += P.SEIZE_CARBON;
  } else if (bill === "carbonBuyback") {
    for (const pool of g.pools) pool.carbon -= Math.floor(pool.carbon / 2);
  } else if (bill === "dividend") {
    for (const p of ps) p.chips += P.DIVIDEND;
    checkWin(g, richest(g));
  } else if (bill === "carbonShare") {
    const top = uniqueTop(ps, (p) => p.carbon);
    if (top === -1) return;
    const each = Math.floor(Math.floor(ps[top].carbon / 2) / (ps.length - 1));
    ps[top].carbon -= each * (ps.length - 1);
    for (const p of others(ps, top)) p.carbon += each;
  } else {
    const list = cleanest(ps);
    for (const p of list) p.chips += Math.floor(P.CLEAN_BONUS / list.length);
    checkWin(g, richest(g));
  }
}

/// 電腦玩家的投票：對自己有利贊成（1）、不利反對（-1）、無關棄權（0）。
/// 法案會讓別人直接達到資本家門檻時一律反對。
function voteOf(g, pl, bill) {
  const ps = g.players;
  const leader = ps[richest(g)];
  const makesWinner = (gain) => leader.i !== pl.i && leader.chips + gain >= P.WIN_CHIPS;
  switch (bill) {
    case "heavyTax":
    case "expropriate": {
      const king = uniqueTop(ps, (p) => p.smoke);
      return king === -1 ? 0 : king === pl.i ? -1 : 1;
    }
    case "carbonLevy": {
      const avg = ps.reduce((sum, p) => sum + p.smoke, 0) / ps.length;
      return pl.smoke <= avg ? 1 : -1;
    }
    case "carbonBuyback": // 碳權變貴：要賣碳權的人贊成，要買碳權抵銷的人反對
      return pl.s === "trader" ? 1 : -1;
    case "dividend":
      return makesWinner(P.DIVIDEND) ? -1 : 1;
    case "carbonShare": {
      const top = uniqueTop(ps, (p) => p.carbon);
      return top === -1 ? 0 : top === pl.i ? -1 : 1;
    }
    default: {
      const list = cleanest(ps);
      if (list.some((p) => p.i === pl.i)) return 1;
      return list.some((p) => p.i !== pl.i && p.chips + Math.floor(P.CLEAN_BONUS / list.length) >= P.WIN_CHIPS) ? -1 : 0;
    }
  }
}

/// 投票權重 = 1 + 治理聲譽（累計銷毀碳權中超過抵銷黑煙的片數）
const weight = (p) => 1 + p.retired;

/// 玩家在自己的回合投票；贊成過半立即生效、反對達到一半立即否決
function castVote(g, pl) {
  const pr = g.proposal;
  if (!pr || pr.done || pr.voted.has(pl.i)) return;
  pr.voted.add(pl.i);
  const v = voteOf(g, pl, pr.bill);
  if (v > 0) pr.yes += weight(pl);
  else if (v < 0) pr.no += weight(pl);
  const total = g.players.reduce((sum, p) => sum + weight(p), 0);
  if (pr.yes * 2 > total) {
    pr.done = true;
    applyBill(g, pr.bill);
  } else if (pr.no * 2 >= total) pr.done = true;
}

/// 一輪結束：結算還沒表決完的法案（贊成比反對多才生效），還有下一輪就隨機提出下一個法案
function settleRound(g) {
  const pr = g.proposal;
  if (pr && !pr.done && pr.yes > pr.no) applyBill(g, pr.bill);
  g.proposal = null;
  if (!g.over && g.round + 1 <= P.MAX_ROUNDS) {
    g.proposal = { bill: BILLS[Math.floor(rand() * BILLS.length)], yes: 0, no: 0, voted: new Set(), done: false };
  }
}

// ───────────────── 電腦策略 ─────────────────
// eco：生態地，碳權全部銷毀，碳權便宜時加買，衝淨零
// trader：生態地，維持 0 黑煙，碳權價格好就賣、不好就銷毀，哪條路線先到就贏哪條（混合路線）
// capital：商業地、升級、高價收購，黑煙超過 50 就買碳權抵銷，衝資本家
const ECO = 0;
const COMMERCE = 1;
const SPEC_OF = { eco: ECO, trader: ECO, capital: COMMERCE };

/// 把黑煙壓到低於 target：先用手上的碳權，不夠再向所在的交易所買
function offsetBelow(g, pl, target) {
  if (pl.smoke < target) return;
  const need = divUp(pl.smoke - target + 1, P.SMOKE_CUT_PER_RETIRE);
  let amount = need - pl.carbon;
  while (amount > 0 && quoteBuy(g, poolOfTile(pl.pos), amount) > pl.chips) amount--;
  if (amount > 0) buy(g, pl, amount);
  retire(pl, Math.min(need, pl.carbon));
}

function invest(g, pl) {
  const t = pl.pos;
  if (TILES[t].kind !== "prop") return;
  if (g.owners[t] === -1) {
    if (pl.chips < TILES[t].price + P.RESERVE) return;
    pl.chips -= TILES[t].price;
    g.owners[t] = pl.i;
    g.levels[t] = 1;
    g.specs[t] = SPEC_OF[pl.s];
    g.prices[t] = TILES[t].price;
    g.firstOwners[t] = pl.i;
    g.buybacks[t] = 0;
  } else if (g.owners[t] === pl.i) {
    const cost = Math.floor(tileValue(g, t) / 2);
    if (g.levels[t] < 3 && pl.chips >= cost + P.RESERVE) {
      pl.chips -= cost;
      g.levels[t]++;
    }
  } else if (pl.s === "capital") {
    // 高價收購後開搶地戰：付完還留 1,500、而且不會讓對方直接接近達標才出手。
    // 地主這回合最多買回 MAX_BUYBACKS 次，收購者每次被買回後可以再收購；最後拿著地的人是地主
    const seller = g.players[g.owners[t]];
    const priceNow = () => Math.floor((tileValue(g, t) * P.TAKEOVER_PCT) / 100);
    const afford = (buyer, from) => buyer.chips - priceNow() >= 1_500 && from.chips + priceNow() < P.WIN_CHIPS * 0.85;
    const swap = (buyer, from) => {
      const price = priceNow();
      buyer.chips -= price;
      from.chips += price;
      g.owners[t] = buyer.i;
      g.prices[t] = Math.floor((g.prices[t] * P.TAKEOVER_PCT) / 100);
    };
    if (!afford(pl, seller)) return;
    swap(pl, seller);
    for (let n = 1; n <= P.MAX_BUYBACKS && afford(seller, pl); n++) {
      swap(seller, pl);
      if (n === P.MAX_BUYBACKS || !afford(pl, seller)) break;
      swap(pl, seller);
    }
    g.firstOwners[t] = g.owners[t];
  }
}

/// 劫富濟貧（不借款的組合技）：首富達到門檻的 80% 時出手
function robinHood(g, pl) {
  const r = richest(g);
  if (r === pl.i || g.players[r].chips < P.WIN_CHIPS * 0.8) return;
  if (pl.chips < P.ROBIN_FEE + P.RESERVE || pl.smoke > 60) return;
  pl.chips -= P.ROBIN_FEE;
  const rp = g.players[r];
  const tax = Math.floor((rp.chips * P.ROBIN_PCT) / 100);
  rp.chips -= tax;
  const share = Math.floor(tax / (g.players.length - 1));
  for (const q of g.players) if (q.i !== r) q.chips += share;
  pl.smoke += ownsLand(g, pl.i) ? P.ROBIN_SMOKE / 2 : P.ROBIN_SMOKE; // 排碳防禦護盾
}

function handleCarbon(g, pl) {
  const pool = poolOfTile(pl.pos);
  if (pl.s === "eco") {
    while (pl.chips > 2_500 && quoteBuy(g, pool, 1) <= Math.min(260, pl.chips - 2_500)) buy(g, pl, 1);
    offsetBelow(g, pl, 1);
    retire(pl, pl.carbon);
  } else if (pl.s === "trader") {
    offsetBelow(g, pl, 1);
    while (pl.carbon > 0 && quoteSell(g, pool, 1) >= P.SELL_FLOOR) sell(g, pl, 1);
    retire(pl, pl.carbon);
  } else {
    const bill = g.proposal && !g.proposal.done ? g.proposal.bill : null;
    if (P.DODGE_HEAVY_TAX && (bill === "heavyTax" || bill === "expropriate")) offsetBelow(g, pl, 1);
    else if (pl.smoke >= 50) offsetBelow(g, pl, 25);
    sell(g, pl, pl.carbon);
  }
}

function playTurn(g, pl) {
  if (pl.smoke > P.SMOKE_LOCK) offsetBelow(g, pl, P.SMOKE_LOCK - 20); // 碳債鎖定：先試著解鎖
  if (pl.smoke <= P.SMOKE_LOCK) {
    const [carbon, chips] = yieldOf(g, pl.i);
    pl.carbon += carbon;
    pl.chips += chips;
    pl.smoke += P.FUEL_SMOKE;
    let next = pl.pos + die() + die();
    if (next >= 24) {
      next -= 24;
      pl.chips += P.GO_SALARY;
    }
    pl.pos = next;
    maybeInject(g);
    resolveTile(g, pl);
    checkWin(g, pl.i);
    if (g.over) return;
    if (P.ARB) arbitrage(g, pl);
    invest(g, pl);
    if (P.ROBIN) robinHood(g, pl);
    handleCarbon(g, pl);
    for (const q of g.players) checkWin(g, q.i);
    if (g.over) return;
  }
  if (P.DAO) castVote(g, pl);
  if (g.over) return;
  settleTurnEnd(g, pl);
}

function play(strats) {
  const g = newGame(strats);
  while (!g.over) {
    for (const pl of g.players) {
      playTurn(g, pl);
      if (g.over) return g;
    }
    if (P.DAO) settleRound(g);
    if (g.over) return g;
    g.round++;
    if (g.round > P.MAX_ROUNDS) finish(g, richest(g), "rounds");
  }
  return g;
}

// ───────────────── 實驗 ─────────────────

/// 路線平衡：每局隨機分配策略（每種至少一人），回傳每人數下各策略的相對勝率（勝率 ÷ 公平份額，1 = 公平）
export function routes(strategies, over = {}, games = 3_000, s0 = 7) {
  setup(over, s0);
  const out = {};
  for (const n of [2, 3, 4, 5, 6]) {
    const wins = Object.fromEntries(strategies.map((s) => [s, 0]));
    const seats = { ...wins };
    let rounds = 0;
    for (let k = 0; k < games; k++) {
      const strats = Array.from({ length: n }, (_, i) => strategies[(i + k) % strategies.length]);
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [strats[i], strats[j]] = [strats[j], strats[i]];
      }
      for (const s of strats) seats[s]++;
      const g = play(strats);
      rounds += Math.min(g.round, P.MAX_ROUNDS);
      if (g.winner >= 0) wins[strats[g.winner]]++;
    }
    const rel = Object.fromEntries(strategies.map((s) => [s, +((wins[s] / seats[s]) * n).toFixed(2)]));
    out[n] = { rel, rounds: +(rounds / games).toFixed(1) };
  }
  return out;
}

/// 固定陣容：rotate 為 true 時每局輪流換座位（抵銷先手），false 時座位固定（量座位本身的影響）
export function lineup(strats, over = {}, { games = 4_000, rotate = true, s0 = 11 } = {}) {
  setup(over, s0);
  const wins = Array(strats.length).fill(0);
  for (let k = 0; k < games; k++) {
    const rot = rotate ? k % strats.length : 0;
    const order = strats.map((_, i) => (i + rot) % strats.length);
    const g = play(order.map((i) => strats[i]));
    if (g.winner >= 0) wins[order[g.winner]]++;
  }
  return wins.map((w) => w / games);
}

function report(over) {
  const fmt = (o) => Object.entries(o).map(([k, v]) => `${k} ${v.toFixed(2)}`).join("、");
  console.log("參數覆寫：", JSON.stringify(over));

  console.log("\n【路線】各策略的相對勝率（1 = 公平）");
  const two = routes(["eco", "capital"], over);
  const three = routes(["eco", "trader", "capital"], over);
  for (const n of [2, 3, 4, 5, 6]) {
    console.log(`  ${n} 人｜生態＋資本家：${fmt(two[n].rel)}｜三種混合：${fmt(three[n].rel)}｜平均 ${three[n].rounds} 回合`);
  }

  console.log("\n【座位】同策略對打、座位固定，各座位的相對勝率（第 1 位 → 最後一位）");
  for (const s of ["eco", "capital", "trader"]) {
    for (const n of [2, 4, 6]) {
      const w = lineup(Array(n).fill(s), over, { games: 8_000, rotate: false, s0: 101 });
      console.log(`  ${s} ${n} 人：${w.map((x) => (x * n).toFixed(2)).join(" ")}`);
    }
  }

  console.log("\n【兩人對打】輪流換座位的勝率");
  for (const pair of [["eco", "capital"], ["trader", "capital"], ["eco", "trader"]]) {
    const w = lineup(pair, over, { games: 6_000 });
    console.log(`  ${pair[0]} 對 ${pair[1]}：${w.map((x) => Math.round(x * 100)).join(" : ")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  report(process.argv[2] ? JSON.parse(process.argv[2]) : {});
}
