import { tr } from "./i18n";
// 棋盤定義：和 MonopolyCore.tileInfo() 保持一致
import {
  CLEAN_BONUS,
  DIVIDEND,
  HEAVY_TAX_PCT,
  LEVY_PER_SMOKE,
  LEVY_TURNS,
  ROBIN_HOOD,
  RUG_PULL,
  SEIZE_CARBON,
  TAKEOVER_PCT,
  VAMPIRE,
  fmt,
} from "./rules";

export type TileKind = "start" | "property" | "chance" | "factory" | "council" | "carbonTax";

export interface TileMeta {
  id: number;
  kind: TileKind;
  name: string;
  shortName?: string;
  group: number;
  price: number;
  row: number;
  col: number;
}

export const GROUPS = [
  { get name() { return tr("紅樹林", "Mangrove"); }, short: "Mangr.", color: "#e76f51" },
  { get name() { return tr("竹林", "Bamboo"); }, color: "#f4a261" },
  { get name() { return tr("濕地", "Wetland"); }, color: "#e9c46a" },
  { get name() { return tr("珊瑚礁", "Reef"); }, color: "#2a9d8f" },
  { get name() { return tr("高山草原", "Alpine"); }, color: "#4895ef" },
  { get name() { return tr("雨林", "Rainforest"); }, short: "Rainf.", color: "#9b5de5" },
];

export const PLAYER_COLORS = ["#ef476f", "#118ab2", "#06d6a0", "#ffb703", "#8338ec", "#fb5607"]; // 數量要和 MAX_PLAYERS 一致

const SPECIAL: Record<number, [TileKind, () => string]> = {
  0: ["start", () => tr("起點", "Start")],
  3: ["chance", () => tr("機會", "Chance")],
  6: ["factory", () => tr("黑煙工廠", "Factory")],
  12: ["council", () => tr("森林議會", "Forest Council")],
  15: ["chance", () => tr("機會", "Chance")],
  18: ["carbonTax", () => tr("碳稅局", "Tax Office")],
};

// 7×7 外圈剛好 24 格：起點在右下角，逆時針前進
function position(id: number): [number, number] {
  if (id <= 6) return [6, 6 - id];
  if (id <= 12) return [12 - id, 0];
  if (id <= 18) return [0, id - 12];
  return [id - 18, 6];
}

export const TILES: TileMeta[] = (() => {
  const tiles: TileMeta[] = [];
  let propIdx = 0;
  for (let id = 0; id < 24; id++) {
    const [row, col] = position(id);
    const sp = SPECIAL[id];
    if (sp) {
      tiles.push({ id, kind: sp[0], get name() { return sp[1](); }, group: -1, price: 0, row, col });
    } else {
      const group = Math.floor(propIdx / 3);
      const number = (propIdx % 3) + 1;
      tiles.push({
        id,
        kind: "property",
        get name() { return tr("{0}{1}", "{0} {1}", GROUPS[group].name, number); },
        get shortName() { return tr("{0}{1}", "{2} {1}", GROUPS[group].name, number, GROUPS[group].short ?? GROUPS[group].name); },
        group,
        price: 800 + group * 200,
        row,
        col,
      });
      propIdx++;
    }
  }
  return tiles;
})();

/// 交易所：和 MonopolyCore 的 FOREST / CITY、poolOfTile 一致（棋盤第 0～11 格森林、12～23 格城市）
export const POOLS = [
  { id: 0, get name() { return tr("森林交易所", "Forest Exchange"); } },
  { id: 1, get name() { return tr("城市交易所", "City Exchange"); } },
];
export const poolOfTile = (tile: number) => (tile < 12 ? 0 : 1);

/// 保護區特化：和 MonopolyCore.Spec、ECO_YIELD、COMMERCE_YIELD_PCT 一致
export const SPECS = [
  { id: 0, get name() { return tr("生態", "Eco"); }, get desc() { return tr("每次擲骰前產出「等級 × 2」片碳權", "Earn 2 credits per level before each roll"); } },
  { id: 1, get name() { return tr("商業", "Trade"); }, get desc() { return tr("每次擲骰前收入「基礎價 35% × 等級」松果", "Earn 35% of the base price in pinecones per level before each roll"); } },
];
export const ECO_YIELD = 2;
export const COMMERCE_YIELD_PCT = 35;

/// 目前地價：和 MonopolyCore.landPrice 一致。鏈上存的地價（getLand 的 prices）無主地是 0，這時用基礎價
export const landPrice = (t: TileMeta, stored: number) => stored || t.price;

/// 地塊目前價值：和 MonopolyCore.tileValue 一致，目前地價加上累計升級金額
export const tileValue = (price: number, level: number) => {
  let value = price;
  for (let i = 1; i < level; i++) {
    value += Math.floor(value / 2);
  }
  return value;
};
/// 易手價：和 MonopolyCore._changeHands 一致，高價收購與吸血鬼都付目前價值（地價加升級）× 120%（無條件捨去）
export const takeoverPrice = (price: number, level: number) =>
  Number((BigInt(tileValue(price, level)) * TAKEOVER_PCT) / 100n);
/// 易手後的新地價：和 MonopolyCore._changeHands 一致，只有地價本身漲 120%，升級部分照舊從地價推算
export const raisedLandPrice = (price: number) => Number((BigInt(price) * TAKEOVER_PCT) / 100n);

/// 過路費：和 MonopolyCore.rentOf 一致，目前地價 ÷ 5 × 等級
export const rentOf = (price: number, level: number) => Math.floor(price / 5) * level;

export const SKILLS = [
  {
    id: 0,
    get name() { return tr("吸血鬼攻擊", "Vampire Attack"); },
    get desc() { return tr("付目前價值 {0}% 強制搶地，並升 1 級（黑煙 +{1}）", "Take a reserve for {0}% of its current value and upgrade it one level (+{1} smoke)", VAMPIRE.payPct, VAMPIRE.smoke); },
    needsTarget: true,
  },
  {
    id: 1,
    get name() { return tr("地毯式抽池 Rug Pull", "Rug Pull"); },
    get desc() { return tr("拆掉自己 {0} 級以上的地，換 {1} 倍基礎價（黑煙 +{2}）", "Demolish your level {0}+ reserve for {1}× its base price (+{2} smoke)", RUG_PULL.minLevel, Number(RUG_PULL.payoutPct) / 100, RUG_PULL.smoke); },
    needsTarget: true,
  },
  {
    id: 2,
    get name() { return tr("劫富濟貧", "Robin Hood"); },
    get desc() { return tr("付 {0}，拿首富 {1}% 松果分給其他人（黑煙 +{2}）", "Pay {0} to split {1}% of the richest player's pinecones among the others (+{2} smoke)", ROBIN_HOOD.fee, ROBIN_HOOD.taxPct, ROBIN_HOOD.smoke); },
    needsTarget: false,
  },
];

/// 森林議會的法案，順序和 GreenDAO.Bill 一致
export const BILLS: { name: string; desc: string }[] = [
  {
    get name() { return tr("重稅", "Wealth Tax"); },
    get desc() { return tr("黑煙王（黑煙最高且只有一人）的 {0}% 松果分給其他人", "If one player has the most smoke, the others split {0}% of that player's pinecones.", HEAVY_TAX_PCT); },
  },
  {
    get name() { return tr("全面碳稅", "Carbon Levy"); },
    get desc() { return tr("接下來 {0} 個自己的回合，每人回合結束時繳「黑煙 × {1}」松果", "For their next {0} turns, each player pays smoke × {1} pinecones at the end of their turn.", LEVY_TURNS, LEVY_PER_SMOKE); },
  },
  {
    get name() { return tr("強制徵收", "Compulsory Purchase"); },
    get desc() { return tr("黑煙王最值錢的地變回空地（地主拿回目前價值），其他人各得 {0} 片碳權", "The sole top polluter loses their most valuable reserve for its current value. The land becomes vacant and everyone else gets {0} credits.", SEIZE_CARBON); },
  },
  {
    get name() { return tr("國家收購碳權", "Carbon Buyback"); },
    get desc() { return tr("買走兩個交易所各一半的碳權並銷毀，碳權變貴", "Buy and retire half the credits on each exchange, raising prices."); },
  },
  { get name() { return tr("普發松果", "Dividend"); }, get desc() { return tr("每人發 {0} 松果", "Everyone gets {0} pinecones.", fmt(DIVIDEND)); } },
  {
    get name() { return tr("碳權分享", "Credit Sharing"); },
    get desc() { return tr("碳權最多的人（只有一人時）分出一半，其他人平分", "If one player holds the most credits, the others split half of that player's credits."); },
  },
  {
    get name() { return tr("清潔獎勵", "Clean Air Bonus"); },
    get desc() { return tr("黑煙最低的人領 {0} 松果（同分平分）", "The player with the least smoke gets {0} pinecones. Tied players split the prize.", fmt(CLEAN_BONUS)); },
  },
];