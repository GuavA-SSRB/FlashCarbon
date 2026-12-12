// 遊戲內「📖 規則」按鈕與說明視窗。數字一律從常數讀，規則改了這裡會跟著變；
// 文字敘述（不是數字的部分）改規則時要對照 README「目前實作的規則」和 HOW_TO_PLAY.md。
import { useEffect, useState } from "react";
import { BILLS, COMMERCE_YIELD_PCT, ECO_YIELD, POOLS, SKILLS, TILES } from "./board";
import {
  AWAY_TIMEOUT,
  BOT_SMOKE_TARGET,
  CARBON_FLASH_FEE,
  INJECT_MIN,
  INJECT_ROUNDS,
  INJECT_SPAN,
  CARBON_TAX_PER_SMOKE,
  CHANCE,
  FLASH_MAX_BORROW,
  FLASH_RATE,
  FLASH_RATE_GROUP,
  GO_SALARY,
  GROUP_BONUS,
  IDLE_TIMEOUT,
  MAX_BUYBACKS,
  MAX_LEVEL,
  MAX_ROUNDS,
  POOL_START,
  SKILL_SLOTS,
  SMOKE_FACTORY,
  SMOKE_LOCK,
  SMOKE_PER_FLASH,
  START_CHIPS,
  START_SMOKE,
  TAKEOVER_PCT,
  fmt,
} from "./rules";
import {
  AMM_FEE_BPS,
  FUEL_SMOKE,
  MAX_PLAYERS,
  NET_ZERO_CLEAN,
  NET_ZERO_WINDOW,
  SLIPPAGE_BPS,
  SMOKE_CUT,
  TURN_TIMEOUT,
  WIN_CHIPS,
  WIN_RETIRED,
} from "./useGame";

const prices = TILES.filter((t) => t.kind === "property").map((t) => t.price);
const pct = (bps: bigint) => `${Number(bps) / 100}%`;

export function RulesButton() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button className="rules-fab" onClick={() => setOpen(!open)} aria-expanded={open}>
        📖 規則
      </button>
      {open && (
        <div className="rules-overlay" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="rules-modal" role="dialog" aria-label="遊戲規則">
            <div className="rules-head">
              <h2>📖 遊戲規則</h2>
              <button className="secondary" onClick={() => setOpen(false)}>
                ✕ 關閉
              </button>
            </div>
            <RulesContent />
          </div>
        </div>
      )}
    </>
  );
}

function RulesContent() {
  return (
    <div className="rules-body">
      <section>
        <h3>🏆 怎麼贏（三選一）</h3>
        <ul>
          <li>💰 資本家：松果達到 {fmt(WIN_CHIPS)}，隨時判定。</li>
          <li>
            🌱 淨零霸主：自己的回合結束時，淨零進度 ≥ {WIN_RETIRED.toString()} 片，而且最近 {NET_ZERO_WINDOW} 個自己的回合中至少{" "}
            {NET_ZERO_CLEAN} 個回合結束時黑煙為 0（含這一回合）。
          </li>
          <li>⏰ {MAX_ROUNDS} 回合結束時，松果最多的人獲勝。</li>
        </ul>
      </section>

      <section>
        <h3>🎲 回合流程</h3>
        <ul>
          <li>
            開局每人 {fmt(START_CHIPS)} 松果、黑煙 {START_SMOKE.toString()}；2～{MAX_PLAYERS} 人。
          </li>
          <li>
            擲骰前先結算保護區產出 → 擲骰（燃料黑煙 +{FUEL_SMOKE.toString()}，不能用碳權代替）→ 走到的格子生效 → 想做什麼就做 → 結束回合。
          </li>
          <li>經過起點 +{fmt(GO_SALARY)} 松果。</li>
          <li>
            每回合 {TURN_TIMEOUT} 秒，超時會自動換人。輪到你之後 {IDLE_TIMEOUT} 秒內沒有點任何按鈕或選單，會被標為離線並跳過。房主可以按「⏸ 暫停」（Demo 用）：暫停中計時停住，大家都不能行動，只有議會投票照常；按「▶ 繼續」後回合剩餘時間接著算。房主也可以按「⏹ 結束遊戲」提前結束，不判勝負；所有人都離線，或大家都關掉分頁超過 10 分鐘，也會自動提前結束。
          </li>
          <li>
            遊戲中按「登出」或「回大廳」立刻算離線。重新連線、按「我回來了」或做任何操作就恢復，座位和資產都會保留。
          </li>
          <li>
            🤖 離線的人輪到時，{AWAY_TIMEOUT} 秒後由 BOT 代打：黑煙 {BOT_SMOKE_TARGET.toString()} 以上先用碳權抵銷（不夠就買），擲骰後賣掉剩下的碳權、升級自己的地、把無主地買成商業地。議會結算時，BOT 還沒投的票算贊成。BOT 獲勝算原玩家獲勝。
          </li>
          <li>
            格子：🏭 黑煙工廠 黑煙 +{SMOKE_FACTORY.toString()}；🧾 碳稅局 繳「黑煙 × {CARBON_TAX_PER_SMOKE.toString()}」松果；❓ 機會 +
            {fmt(CHANCE.grant)} 補助／−{fmt(CHANCE.fine)} 罰款／黑煙 +{CHANCE.leak.toString()}；🏛️ 森林議會 休息。
          </li>
        </ul>
      </section>

      <section>
        <h3>🏗️ 買地與高價收購</h3>
        <ul>
          <li>踩到空地：選好特化，直接用基礎價買下，不用投票。</li>
          <li>
            踩到別人的地：照常付過路費，之後在這個回合可以用「目前價值（地價加升級投入）× {TAKEOVER_PCT.toString()}%」高價收購，地主的升級投資也拿得回來。地主不能拒絕，不排黑煙；等級和特化維持原本的。
          </li>
          <li>
            高價收購（包括原地主買回）只能在自己的回合、擲完骰停在那塊地上時進行；地被搶走後，原地主要等下次走到那格才能買回。吸血鬼可以遠端搶，但同樣受下面的次數限制。
          </li>
          <li>
            地價隨易手上漲：買地時是基礎價，之後每次易手（高價收購、吸血鬼奪地）地價漲 {TAKEOVER_PCT.toString()}%，所以易手後的目前價值剛好等於付出的金額。過路費、升級費、下一次收購價都跟著漲。
          </li>
          <li>
            限制炒地皮：原地主（第一個買下的人）不論用高價收購或吸血鬼搶回，每次都算 1 次（別人搶不算）；滿 {MAX_BUYBACKS} 次後這塊地對所有人鎖定，高價收購和吸血鬼都不能再搶。Rug Pull 清空後地價、原地主、次數都重設。
          </li>
        </ul>
      </section>

      <section>
        <h3>🌳 保護區特化</h3>
        <ul>
          <li>
            價格 {fmt(Math.min(...prices))}～{fmt(Math.max(...prices))}。買地時選一種特化，之後不能改：🌿 生態 每次擲骰前產出「等級 × {ECO_YIELD}」片碳權；🏢
            商業 收入「基礎價 {COMMERCE_YIELD_PCT}% × 等級」松果。
          </li>
          <li>
            同色系 3 塊都是自己的、而且特化相同 → 這 3 塊產出 × {GROUP_BONUS}。
          </li>
          <li>升級最高 {MAX_LEVEL} 級，每回合最多升一級，每次花目前價值（目前地價加上累計升級投入）的一半。過路費 = 目前地價 ÷ 5 × 等級，不分特化。</li>
        </ul>
      </section>

      <section>
        <h3>🍃 碳權交易所與銷毀</h3>
        <ul>
          <li>
            兩個交易所，開局價格相同：{POOLS[0].icon}
            {POOLS[0].name}（棋盤第 0～11 格）{POOL_START[0].carbon.toString()} 片 + {fmt(POOL_START[0].chips)} 松果；{POOLS[1].icon}
            {POOLS[1].name}（第 12～23 格）{POOL_START[1].carbon.toString()} 片 + {fmt(POOL_START[1].chips)} 松果，比較淺、價格容易被推動。
          </li>
          <li>
            只能在自己所在半邊的交易所買賣，不用等自己的回合。買越多越貴、賣越多越便宜；每筆手續費 {pct(AMM_FEE_BPS)}，送出時容許{" "}
            {pct(SLIPPAGE_BPS)} 滑點。
          </li>
          <li>
            銷毀 1 片抵銷 {SMOKE_CUT.toString()} 黑煙，沒有補貼。先抵掉身上的黑煙，多出來的片數才算淨零進度（同時是議會票數）。
          </li>
        </ul>
      </section>

      <section>
        <h3>⚡ 閃電貸與技能</h3>
        <ul>
          <li>
            技能閃電貸：自己的回合才能用，借款上限 {fmt(FLASH_MAX_BORROW)}，利息 {FLASH_RATE.toString()}%（集齊同色系{" "}
            {FLASH_RATE_GROUP.toString()}%），同一筆交易最多放 {SKILL_SLOTS} 個技能（集齊同色系 {SKILL_SLOTS + 1} 個），借款黑煙 +
            {SMOKE_PER_FLASH.toString()}。最後還不出本息 → 整筆交易回滾，像沒發生過。
          </li>
          {SKILLS.map((s) => (
            <li key={s.id}>
              {s.name}：{s.desc}
            </li>
          ))}
          <li>持有任何保護區時，技能產生的黑煙減半（排碳防禦護盾）。</li>
          <li>
            碳權閃電貸：隨時能用、被鎖定也能用，不限次數。從一個交易所借松果，在兩個交易所之間低買高賣，買進和賣出的片數要一樣；手續費{" "}
            {CARBON_FLASH_FEE.toString()}%，不排黑煙。前 {INJECT_ROUNDS} 回合，每次擲骰有「1 / 玩家人數」的機率（平均每回合 1 次）隨機挑一個交易所湧入{" "}
            {INJECT_MIN.toString()}～{(INJECT_MIN + INJECT_SPAN - 1n).toString()} 片碳權（那邊價格下跌），兩邊價差就是套利機會。
          </li>
        </ul>
      </section>

      <section>
        <h3>🔒 碳債鎖定</h3>
        <ul>
          <li>
            黑煙超過 {SMOKE_LOCK.toString()} 時不能擲骰、不能發動技能閃電貸，只能買賣碳權、銷毀碳權、用碳權閃電貸，或結束回合。
          </li>
        </ul>
      </section>

      <section>
        <h3>🏛️ 森林議會</h3>
        <ul>
          <li>
            每一輪結束時，議會從下面 {BILLS.length} 個法案隨機提出一個，下一輪大家投票。票數 = 1 + 淨零進度。
          </li>
          <li>
            贊成超過全體票數一半就立即生效，反對達到一半就立即否決；都沒有的話這一輪結束時結算，離線還沒投的票算贊成，贊成比反對多才生效。
          </li>
          {BILLS.map((b) => (
            <li key={b.name}>
              {b.name}：{b.desc}。
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
