// 規則數值：前端還沒有的合約常數集中放在這裡，規則說明、閃電貸預覽和面板文字都從這裡讀。
// 已經在 useGame.ts / board.ts 的常數（WIN_CHIPS、FUEL_SMOKE、ECO_YIELD…）請直接 import，不要在這裡重複定義。
// 改了合約的規則數值，這裡要一起改（見 AGENTS.md「必須保持同步的地方」）。

/// MonopolyCore 最上方的常數
export const START_CHIPS = 5_000n;
export const START_SMOKE = 30n;
export const LATE_SEAT_CARBON = 3n; // 後手補償：開局時第 i 位（從 0 算）拿到 i × 3 片碳權
export const GO_SALARY = 1_000n;
export const MAX_ROUNDS = 20;
export const IDLE_TIMEOUT = 60; // 秒：輪到自己卻一直沒操作，就標為離線並跳過
export const AWAY_TIMEOUT = 15; // 秒：已經離線的玩家輪到時只等這麼久，之後由 BOT 接手
export const BOT_SMOKE_TARGET = 25n; // BOT 把黑煙壓到低於這個值
export const GROUP_BONUS = 2;
export const SMOKE_LOCK = 100n;
export const SMOKE_PER_FLASH = 20n; // 只有技能閃電貸用（碳權閃電貸不排黑煙）
export const SMOKE_FACTORY = 20n;
export const FLASH_RATE = 5n; // %
export const FLASH_RATE_GROUP = 3n; // % 集齊同色系（微電網共鳴）
export const FLASH_MAX_BORROW = 30_000n;
export const CARBON_FLASH_FEE = 2n; // %
// 前 INJECT_ROUNDS 回合，每次擲骰有 1/玩家人數 的機率隨機挑一個池子注入 INJECT_MIN～INJECT_MIN+INJECT_SPAN-1 片碳權
export const INJECT_ROUNDS = 2;
export const INJECT_MIN = 2n;
export const INJECT_SPAN = 3n;
export const LEVY_PER_SMOKE = 5n;
export const LEVY_TURNS = 3;
export const TAKEOVER_PCT = 120n; // 高價收購、吸血鬼奪地都付目前價值（含升級）的 120%，地價本身也漲 120%
export const MAX_BUYBACKS = 2; // 原地主買回（高價收購或吸血鬼搶回都算）滿 2 次後，這塊地鎖定，誰都不能再搶
export const POOL_START = [
  { carbon: 30n, chips: 6_000n }, // FOREST_POOL_CARBON / FOREST_POOL_CHIPS
  { carbon: 15n, chips: 3_000n }, // CITY_POOL_CARBON / CITY_POOL_CHIPS
];

/// MonopolyCore 裡直接寫在邏輯中的數值（不是常數，改合約時要一起對照）
export const MAX_LEVEL = 3; // upgradeTile、吸血鬼升級的上限
export const CARBON_TAX_PER_SMOKE = 10n; // 碳稅局：黑煙 × 10
export const CHANCE = { grant: 800n, fine: 500n, leak: 15n }; // _resolveTile 的機會卡
export const SKILL_SLOTS = 2; // 一般技能槽；微電網共鳴 +1

/// _useSkill 的數值
export const VAMPIRE = { payPct: TAKEOVER_PCT, smoke: 40n };
export const RUG_PULL = { payoutPct: 150n, minLevel: 2, smoke: 30n };
export const ROBIN_HOOD = { fee: 300n, taxPct: 10n, smoke: 30n };

/// GreenDAO 的法案數值
export const HEAVY_TAX_PCT = 25n; // HEAVY_TAX_DIV：黑煙王松果 ÷ 4
export const SEIZE_CARBON = 2n; // 強制徵收：其他玩家每人拿到的碳權
export const DIVIDEND = 1_000n; // 普發松果
export const CLEAN_BONUS = 2_000n; // 黑煙最低者的獎金（同分平分）

/// 前端顯示用：把 bigint / number 加上千分位
export const fmt = (x: bigint | number) => x.toLocaleString("en-US");
