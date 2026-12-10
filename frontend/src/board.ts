// 棋盤定義：和 MonopolyCore.tileInfo() 保持一致
import { ROBIN_HOOD, RUG_PULL, TAKEOVER_PCT, VAMPIRE } from "./rules";

export type TileKind = "start" | "property" | "chance" | "factory" | "council" | "carbonTax";

export interface TileMeta {
  id: number;
  kind: TileKind;
  name: string;
  group: number;
  price: number;
  row: number;
  col: number;
}

export const GROUPS = [
  { name: "紅樹林", color: "#e76f51" },
  { name: "竹林", color: "#f4a261" },
  { name: "濕地", color: "#e9c46a" },
  { name: "珊瑚礁", color: "#2a9d8f" },
  { name: "高山草原", color: "#4895ef" },
  { name: "雨林", color: "#9b5de5" },
];

export const PLAYER_COLORS = ["#ef476f", "#118ab2", "#06d6a0", "#ffb703", "#8338ec", "#fb5607"]; // 數量要和 MAX_PLAYERS 一致

const SPECIAL: Record<number, [TileKind, string]> = {
  0: ["start", "起點"],
  3: ["chance", "機會"],
  6: ["factory", "黑煙工廠"],
  12: ["council", "森林議會"],
  15: ["chance", "機會"],
  18: ["carbonTax", "碳稅局"],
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
      tiles.push({ id, kind: sp[0], name: sp[1], group: -1, price: 0, row, col });
    } else {
      const group = Math.floor(propIdx / 3);
      tiles.push({
        id,
        kind: "property",
        name: `${GROUPS[group].name}${(propIdx % 3) + 1}`,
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
  { id: 0, name: "森林交易所", icon: "🌲" },
  { id: 1, name: "城市交易所", icon: "🏙️" },
];
export const poolOfTile = (tile: number) => (tile < 12 ? 0 : 1);

/// 保護區特化：和 MonopolyCore.Spec、ECO_YIELD、COMMERCE_YIELD_PCT 一致
export const SPECS = [
  { id: 0, name: "生態", icon: "🌿", desc: "每次擲骰前產出「等級 × 2」片碳權" },
  { id: 1, name: "商業", icon: "🏢", desc: "每次擲骰前收入「基礎價 35% × 等級」松果" },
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
    name: "吸血鬼攻擊",
    desc: `付目前價值（含升級）${VAMPIRE.payPct}% 給屋主，強制奪地並升 1 級（黑煙 +${VAMPIRE.smoke}；買回滿 2 次的地不能搶）`,
    needsTarget: true,
  },
  {
    id: 1,
    name: "地毯式抽池 Rug Pull",
    desc: `拆掉自己 ${RUG_PULL.minLevel} 級以上的地，變現 ${Number(RUG_PULL.payoutPct) / 100} 倍基礎價（黑煙 +${RUG_PULL.smoke}）`,
    needsTarget: true,
  },
  {
    id: 2,
    name: "劫富濟貧",
    desc: `付 ${ROBIN_HOOD.fee}，向首富徵收 ${ROBIN_HOOD.taxPct}% 平分給其他人（黑煙 +${ROBIN_HOOD.smoke}）`,
    needsTarget: false,
  },
];

export const BILLS = ["對黑煙王徵收 25% 重稅", "全面碳稅：3 回合內每人回合結束時繳「黑煙 × 5」"];