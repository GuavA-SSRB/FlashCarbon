import { LanguageButton } from "./LanguageButton";
import { tr } from "./i18n";
// 遊戲內「規則」按鈕與說明視窗。數字一律從常數讀，規則改了這裡會跟著變；
// 文字敘述（不是數字的部分）改規則時要對照 README「目前實作的規則」和 HOW_TO_PLAY.md。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BILLS, COMMERCE_YIELD_PCT, ECO_YIELD, POOLS, SKILLS, TILES } from "./board";
import { Icon, type IconName } from "./icons";
import {
  AWAY_TIMEOUT,
  BOT_SMOKE_TARGET,
  CARBON_FLASH_FEE,
  CARBON_TAX_PER_SMOKE,
  CHANCE,
  FLASH_MAX_BORROW,
  LATE_SEAT_CARBON,
  FLASH_RATE,
  FLASH_RATE_GROUP,
  GO_SALARY,
  GROUP_BONUS,
  IDLE_TIMEOUT,
  INJECT_MIN,
  INJECT_ROUNDS,
  INJECT_SPAN,
  MAX_BUYBACKS,
  MAX_LEVEL,
  MAX_ROUNDS,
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
// 銷毀例子：清掉開局黑煙要幾片（無條件進位）
const EX_OFFSET = (START_SMOKE + SMOKE_CUT - 1n) / SMOKE_CUT;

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
        <Icon name="info" size={17} /> {tr("規則", "Rules")}
      </button>
      {open && (
        <div className="rules-overlay" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="rules-modal" role="dialog" aria-label={tr("遊戲規則", "Game rules")}>
            <RulesContent onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}

const SECTIONS: { id: string; title: string; icon: IconName }[] = [
  { id: "win", get title() { return tr("怎麼贏", "How to win"); }, icon: "trophy" },
  { id: "turn", get title() { return tr("回合流程", "Your turn"); }, icon: "dice" },
  { id: "spec", get title() { return tr("買地", "Buy land"); }, icon: "eco" },
  { id: "market", get title() { return tr("碳權", "Credits"); }, icon: "swap" },
  { id: "takeover", get title() { return tr("高價收購", "Takeover"); }, icon: "takeover" },
  { id: "flash", get title() { return tr("閃電貸", "Flash loans"); }, icon: "bolt" },
  { id: "council", get title() { return tr("森林議會", "Forest Council"); }, icon: "council" },
  { id: "away", get title() { return tr("離線與房主", "Away & host"); }, icon: "away" },
];

function Section({ id, children }: { id: string; children: ReactNode }) {
  const meta = SECTIONS.find((s) => s.id === id)!;
  return (
    <section id={`rules-${id}`}>
      <h3>
        <span className="sec-icon">
          <Icon name={meta.icon} size={17} />
        </span>
        {meta.title}
      </h3>
      {children}
    </section>
  );
}

function Chip({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <span className="rule-chip">
      <Icon name={icon} size={14} />
      {children}
    </span>
  );
}

function RulesContent({ onClose }: { onClose: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  const jump = (id: string) => body.current?.querySelector(`#rules-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const n = (x: bigint | number) => x.toString();
  return (
    <>
      <div className="rules-head">
        <h2>{tr("遊戲規則", "Game rules")}</h2>
        <LanguageButton />
        <button className="icon-btn" onClick={onClose} aria-label={tr("關閉規則", "Close rules")}>
          <Icon name="close" size={18} />
        </button>
        <nav className="rules-nav" aria-label={tr("規則章節", "Rule sections")}>
          {SECTIONS.map((s) => (
            <button key={s.id} onClick={() => jump(s.id)}>
              <Icon name={s.icon} size={14} />
              {s.title}
            </button>
          ))}
        </nav>
      </div>
      <div className="rules-body" ref={body}>
        <Section id="win">
          <p>{tr("大富翁，但每次擲骰都會排黑煙。一邊賺松果，一邊用碳權清黑煙。", "Buy reserves and earn pinecones. Each dice roll adds smoke, which you can clear with carbon credits (cTON).")}</p>
          <div className="win-cards">
            <div className="win-card chips">
              <Icon name="chips" size={26} />
              <b>{tr("資本家", "Capitalist")}</b>
              <span>{tr("松果達到 {0}，馬上贏。", "Reach {0} pinecones to win immediately.", fmt(WIN_CHIPS))}</span>
            </div>
            <div className="win-card retired">
              <Icon name="retired" size={26} />
              <b>{tr("淨零霸主", "Net-zero champion")}</b>
              <span>
                {tr("回合結束時：淨零進度 ≥ {0}、這回合黑煙 0、最近 {1} 回合有 {2} 回合黑煙 0。", "End your turn with at least {0} net-zero points and zero smoke. Finish smoke-free in at least {2} of your last {1} turns.", n(WIN_RETIRED), NET_ZERO_WINDOW, NET_ZERO_CLEAN)}
              </span>
            </div>
            <div className="win-card time">
              <Icon name="timer" size={26} />
              <b>{tr("時間到", "Time limit")}</b>
              <span>{tr("{0} 回合後，松果最多的人贏。", "After {0} rounds, the player with the most pinecones wins.", MAX_ROUNDS)}</span>
            </div>
          </div>
          <p className="muted small">{tr("看完前四段就能玩，後面玩到再查。", "Read the first four sections to get started. Come back for the rest as you play.")}</p>
        </Section>

        <Section id="turn">
          <ol className="flow">
            <li>{tr("保護區產出", "Collect income")}</li>
            <li>{tr("擲骰（黑煙 +{0}）", "Roll (+{0} smoke)", n(FUEL_SMOKE))}</li>
            <li>{tr("格子生效", "Resolve tile")}</li>
            <li>{tr("交易、升級、技能", "Trade, upgrade, use skills")}</li>
            <li>{tr("結束回合", "End turn")}</li>
          </ol>
          <div className="rule-chips">
            <Chip icon="start">{tr("起點 +{0}", "Start +{0}", fmt(GO_SALARY))}</Chip>
            <Chip icon="factory">{tr("工廠 黑煙 +{0}", "Factory +{0} smoke", n(SMOKE_FACTORY))}</Chip>
            <Chip icon="levy">{tr("碳稅局 繳黑煙 × {0}", "Tax Office: pay smoke × {0}", n(CARBON_TAX_PER_SMOKE))}</Chip>
            <Chip icon="chance">
              {tr("機會 +{0}／−{1}／黑煙 +{2}", "Chance +{0} / −{1} / +{2} smoke", fmt(CHANCE.grant), fmt(CHANCE.fine), n(CHANCE.leak))}
            </Chip>
            <Chip icon="council">{tr("議會 休息", "Council: rest")}</Chip>
          </div>
          <ul>
            <li>{tr("黑煙超過 {0} 會被鎖住：不能擲骰、不能放技能，先銷毀碳權。", "Above {0} smoke, you cannot roll or use skills. Retire credits to clear smoke first.", n(SMOKE_LOCK))}</li>
            <li className="muted">
              {tr("開局 {0} 松果、黑煙 {1}，2～{2} 人；第 2 位起每晚一位多 {3} 片碳權。", "Each of the 2–{2} players starts with {0} pinecones and {1} smoke. Each seat after the first gets {3} more credits than the previous seat.", fmt(START_CHIPS), n(START_SMOKE), MAX_PLAYERS, n(LATE_SEAT_CARBON))}
            </li>
          </ul>
        </Section>

        <Section id="spec">
          <ul>
            <li>
              {tr("空地用基礎價（{0}～{1}）買下，選一種特化（地的用途），不能改：", "Buy vacant land at its base price ({0}–{1}). Choose a permanent specialization:", fmt(Math.min(...prices)), fmt(Math.max(...prices)))}
              <br />
              <Icon name="eco" size={14} /> {tr("生態：每次產 等級 × {0} 片碳權", "Eco: earn level × {0} credits", ECO_YIELD)}
              <br />
              <Icon name="commerce" size={14} /> {tr("商業：每次產 基礎價 {0}% × 等級 松果", "Trade: earn {0}% of base price × level in pinecones", COMMERCE_YIELD_PCT)}
            </li>
            <li>{tr("過路費 = 地價 ÷ 5 × 等級；升級花目前價值一半，最高 {0} 級；買地算蓋到 1 級，當回合不能再升。", "Rent = land price ÷ 5 × level. Upgrades cost half the current value, up to level {0}. New reserves start at level 1 and cannot be upgraded that turn.", MAX_LEVEL)}</li>
            <li>{tr("同色 3 塊、同特化 → 產出 × {0}。", "Own all three reserves of a color with the same specialization to multiply output by {0}.", GROUP_BONUS)}</li>
          </ul>
        </Section>

        <Section id="market">
          <ul>
            <li>
              {tr("只能在所在半邊的交易所買賣：{0} 0～11 格、{1} 12～23 格（較小，價格變動大）。", "Trade on your half of the board only. Tiles 0–11 use {0}. Tiles 12–23 use {1}, a smaller pool with larger price swings.", POOLS[0].name, POOLS[1].name)}
            </li>
            <li>
              {tr("買越多越貴，手續費 {0}；報價變動超過 {1} 會自動取消。", "Larger purchases raise prices. The fee is {0}. Trades cancel automatically if the quote moves by more than {1}.", pct(AMM_FEE_BPS), pct(SLIPPAGE_BPS))}
            </li>
            <li>{tr("銷毀 1 片黑煙 −{0}；先清黑煙，多的才算淨零進度（也是議會票數）。", "Retiring one credit clears {0} smoke. Only surplus credits earn net-zero points and extra Council votes.", n(SMOKE_CUT))}</li>
            <li className="muted">
              {tr("例：黑煙 {0} 燒 {1} 片 → {2} 片清煙、1 片算進度。", "With {0} smoke, retire {1} credits. The first {2} clear the smoke and the last earns one point.", n(START_SMOKE), n(EX_OFFSET + 1n), n(EX_OFFSET))}
            </li>
          </ul>
        </Section>

        <Section id="takeover">
          <ul>
            <li>{tr("付完過路費，可用目前價值 {0}% 買下別人的地；地主不能拒絕，不排黑煙。", "After paying rent, you can take over the reserve for {0}% of its current value. The owner cannot refuse. No smoke is added.", n(TAKEOVER_PCT))}</li>
            <li>{tr("只能在自己的回合、停在那塊地上時；收購到的地這回合不能升級。", "You must be on the tile on your turn. You cannot upgrade it that turn.")}</li>
            <li>{tr("每換一次主人，地價漲 {0}%。", "Each change of ownership raises the land price by {0}%.", n(TAKEOVER_PCT - 100n))}</li>
            <li>{tr("搶地戰：地被收購時，地主要表態（買回或放棄），表態前對方不能結束回合；買回最多 {0} 次，之後鎖定到回合結束。", "The original owner must buy back or pass before the buyer can end their turn. After {0} buybacks, the reserve is locked for the rest of the turn.", MAX_BUYBACKS)}</li>
            <li>{tr("回合結束時拿著地的人就是地主。", "Whoever holds the reserve at turn end keeps it.")}</li>
          </ul>
        </Section>

        <Section id="flash">
          <ul>
            <li>{tr("借錢、用錢、還錢一次完成；還不出來就整筆取消（回滾），像沒發生過。", "Borrow, spend and repay in one transaction. If repayment fails, every step is reversed.")}</li>
            <li>
              {tr("技能閃電貸：自己的回合，最多借 {0}，利息 {1}%，放 {2} 個技能，黑煙 +{3}。", "Skill flash loan: borrow up to {0} on your turn at {1}% interest. Use up to {2} skills and add {3} smoke.", fmt(FLASH_MAX_BORROW), n(FLASH_RATE), SKILL_SLOTS, n(SMOKE_PER_FLASH))}
              <br />
              <span className="muted">
                {tr("同色系：利息 {0}%、可放 {1} 個；有保護區的人技能黑煙減半。", "A full color set gives {0}% interest and {1} skills. Owning any reserve halves smoke from skills.", n(FLASH_RATE_GROUP), SKILL_SLOTS + 1)}
              </span>
            </li>
            {SKILLS.map((s) => (
              <li key={s.id}>
                {tr("{0}：{1}", "{0}: {1}", s.name, s.desc)}
              </li>
            ))}
            <li>{tr("碳權閃電貸：便宜那邊買、貴那邊賣，片數相同；手續費 {0}%，不排黑煙，隨時可用。", "Carbon flash loan: buy low and sell high in equal quantities. Pay a {0}% fee. Available anytime, with no smoke.", n(CARBON_FLASH_FEE))}</li>
            <li className="muted">
              {tr("前 {0} 回合擲骰時，偶爾有 {1}～{2} 片碳權湧入某個交易所，製造價差。", "During the first {0} rounds, rolls can add {1}–{2} credits to one exchange, creating price differences.", INJECT_ROUNDS, n(INJECT_MIN), n(INJECT_MIN + INJECT_SPAN - 1n))}
            </li>
          </ul>
        </Section>

        <Section id="council">
          <ul>
            <li>{tr("每輪結束，議會隨機提一個法案，下一輪投票；票數 = 1 + 淨零進度。", "The Council proposes a random bill after each round for a vote in the next round. Votes = 1 + net-zero points.")}</li>
            <li>{tr("贊成過半立即生效，反對達一半立即否決；否則輪末結算。", "Over half in favor passes a bill immediately. At least half against defeats it immediately. Otherwise the vote closes at round end.")}</li>
            {BILLS.map((b) => (
              <li key={b.name}>
                {tr("{0}：{1}", "{0}: {1}", b.name, b.desc)}
              </li>
            ))}
          </ul>
        </Section>

        <Section id="away">
          <ul>
            <li>{tr("每回合最多 {0} 秒；{1} 秒沒操作算離線。", "Each turn lasts up to {0} seconds. After {1} seconds without acting, you are marked away.", TURN_TIMEOUT, IDLE_TIMEOUT)}</li>
            <li>{tr("離線的人 {0} 秒後由 BOT 代打，BOT 贏了算你贏。", "A bot takes over after {0} seconds if you are away. A bot victory counts as yours.", AWAY_TIMEOUT)}</li>
            <li className="muted">{tr("BOT 會把黑煙清到 {0} 以下、買商業地、升級；議會沒投的票算贊成。", "The bot aims for less than {0} smoke, buys trade reserves and upgrades them. Uncast bot votes count as yes.", n(BOT_SMOKE_TARGET))}</li>
            <li>{tr("回來按「我回來了」，座位和資產都在。", "Click “I'm back” to reclaim your seat and assets.")}</li>
            <li>{tr("房主可以暫停，或提前結束（不判勝負）。", "The host can pause or end the game early without a winner.")}</li>
          </ul>
        </Section>
      </div>
    </>
  );
}
