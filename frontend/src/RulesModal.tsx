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
        <Icon name="info" size={17} /> 規則
      </button>
      {open && (
        <div className="rules-overlay" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="rules-modal" role="dialog" aria-label="遊戲規則">
            <RulesContent onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}

const SECTIONS: { id: string; title: string; icon: IconName }[] = [
  { id: "win", title: "怎麼贏", icon: "trophy" },
  { id: "turn", title: "回合流程", icon: "dice" },
  { id: "spec", title: "買地", icon: "eco" },
  { id: "market", title: "碳權", icon: "swap" },
  { id: "takeover", title: "高價收購", icon: "takeover" },
  { id: "flash", title: "閃電貸", icon: "bolt" },
  { id: "council", title: "森林議會", icon: "council" },
  { id: "away", title: "離線與房主", icon: "away" },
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
        <h2>遊戲規則</h2>
        <button className="icon-btn" onClick={onClose} aria-label="關閉規則">
          <Icon name="close" size={18} />
        </button>
        <nav className="rules-nav" aria-label="規則章節">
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
          <p>大富翁，但每次擲骰都會排黑煙。一邊賺松果，一邊用碳權清黑煙。</p>
          <div className="win-cards">
            <div className="win-card chips">
              <Icon name="chips" size={26} />
              <b>資本家</b>
              <span>松果達到 {fmt(WIN_CHIPS)}，馬上贏。</span>
            </div>
            <div className="win-card retired">
              <Icon name="retired" size={26} />
              <b>淨零霸主</b>
              <span>
                回合結束時：淨零進度 ≥ {n(WIN_RETIRED)}、這回合黑煙 0、最近 {NET_ZERO_WINDOW} 回合有 {NET_ZERO_CLEAN} 回合黑煙 0。
              </span>
            </div>
            <div className="win-card time">
              <Icon name="timer" size={26} />
              <b>時間到</b>
              <span>{MAX_ROUNDS} 回合後，松果最多的人贏。</span>
            </div>
          </div>
          <p className="muted small">看完前四段就能玩，後面玩到再查。</p>
        </Section>

        <Section id="turn">
          <ol className="flow">
            <li>保護區產出</li>
            <li>擲骰（黑煙 +{n(FUEL_SMOKE)}）</li>
            <li>格子生效</li>
            <li>交易、升級、技能</li>
            <li>結束回合</li>
          </ol>
          <div className="rule-chips">
            <Chip icon="start">起點 +{fmt(GO_SALARY)}</Chip>
            <Chip icon="factory">工廠 黑煙 +{n(SMOKE_FACTORY)}</Chip>
            <Chip icon="levy">碳稅局 繳黑煙 × {n(CARBON_TAX_PER_SMOKE)}</Chip>
            <Chip icon="chance">
              機會 +{fmt(CHANCE.grant)}／−{fmt(CHANCE.fine)}／黑煙 +{n(CHANCE.leak)}
            </Chip>
            <Chip icon="council">議會 休息</Chip>
          </div>
          <ul>
            <li>黑煙超過 {n(SMOKE_LOCK)} 會被鎖住：不能擲骰、不能放技能，先銷毀碳權。</li>
            <li className="muted">
              開局 {fmt(START_CHIPS)} 松果、黑煙 {n(START_SMOKE)}，2～{MAX_PLAYERS} 人；第 2 位起每晚一位多 {n(LATE_SEAT_CARBON)} 片碳權。
            </li>
          </ul>
        </Section>

        <Section id="spec">
          <ul>
            <li>
              空地用基礎價（{fmt(Math.min(...prices))}～{fmt(Math.max(...prices))}）買下，選一種特化（地的用途），不能改：
              <br />
              <Icon name="eco" size={14} /> 生態：每次產 等級 × {ECO_YIELD} 片碳權
              <br />
              <Icon name="commerce" size={14} /> 商業：每次產 基礎價 {COMMERCE_YIELD_PCT}% × 等級 松果
            </li>
            <li>過路費 = 地價 ÷ 5 × 等級；升級花目前價值一半，最高 {MAX_LEVEL} 級；買地算蓋到 1 級，當回合不能再升。</li>
            <li>同色 3 塊、同特化 → 產出 × {GROUP_BONUS}。</li>
          </ul>
        </Section>

        <Section id="market">
          <ul>
            <li>
              只能在所在半邊的交易所買賣：{POOLS[0].name} 0～11 格、{POOLS[1].name} 12～23 格（較小，價格變動大）。
            </li>
            <li>
              買越多越貴，手續費 {pct(AMM_FEE_BPS)}；報價變動超過 {pct(SLIPPAGE_BPS)} 會自動取消。
            </li>
            <li>銷毀 1 片黑煙 −{n(SMOKE_CUT)}；先清黑煙，多的才算淨零進度（也是議會票數）。</li>
            <li className="muted">
              例：黑煙 {n(START_SMOKE)} 燒 {n(EX_OFFSET + 1n)} 片 → {n(EX_OFFSET)} 片清煙、1 片算進度。
            </li>
          </ul>
        </Section>

        <Section id="takeover">
          <ul>
            <li>付完過路費，可用目前價值 {n(TAKEOVER_PCT)}% 買下別人的地；地主不能拒絕，不排黑煙。</li>
            <li>只能在自己的回合、停在那塊地上時；收購到的地這回合不能升級。</li>
            <li>每換一次主人，地價漲 {n(TAKEOVER_PCT - 100n)}%。</li>
            <li>搶地戰：地被收購時，地主要表態（買回或放棄），表態前對方不能結束回合；買回最多 {MAX_BUYBACKS} 次，之後鎖定到回合結束。</li>
            <li>回合結束時拿著地的人就是地主。</li>
          </ul>
        </Section>

        <Section id="flash">
          <ul>
            <li>借錢、用錢、還錢一次完成；還不出來就整筆取消（回滾），像沒發生過。</li>
            <li>
              技能閃電貸：自己的回合，最多借 {fmt(FLASH_MAX_BORROW)}，利息 {n(FLASH_RATE)}%，放 {SKILL_SLOTS} 個技能，黑煙 +{n(SMOKE_PER_FLASH)}。
              <br />
              <span className="muted">
                同色系：利息 {n(FLASH_RATE_GROUP)}%、可放 {SKILL_SLOTS + 1} 個；有保護區的人技能黑煙減半。
              </span>
            </li>
            {SKILLS.map((s) => (
              <li key={s.id}>
                {s.name}：{s.desc}
              </li>
            ))}
            <li>碳權閃電貸：便宜那邊買、貴那邊賣，片數相同；手續費 {n(CARBON_FLASH_FEE)}%，不排黑煙，隨時可用。</li>
            <li className="muted">
              前 {INJECT_ROUNDS} 回合擲骰時，偶爾有 {n(INJECT_MIN)}～{n(INJECT_MIN + INJECT_SPAN - 1n)} 片碳權湧入某個交易所，製造價差。
            </li>
          </ul>
        </Section>

        <Section id="council">
          <ul>
            <li>每輪結束，議會隨機提一個法案，下一輪投票；票數 = 1 + 淨零進度。</li>
            <li>贊成過半立即生效，反對達一半立即否決；否則輪末結算。</li>
            {BILLS.map((b) => (
              <li key={b.name}>
                {b.name}：{b.desc}
              </li>
            ))}
          </ul>
        </Section>

        <Section id="away">
          <ul>
            <li>每回合最多 {TURN_TIMEOUT} 秒；{IDLE_TIMEOUT} 秒沒操作算離線。</li>
            <li>離線的人 {AWAY_TIMEOUT} 秒後由 BOT 代打，BOT 贏了算你贏。</li>
            <li className="muted">BOT 會把黑煙清到 {n(BOT_SMOKE_TARGET)} 以下、買商業地、升級；議會沒投的票算贊成。</li>
            <li>回來按「我回來了」，座位和資產都在。</li>
            <li>房主可以暫停，或提前結束（不判勝負）。</li>
          </ul>
        </Section>
      </div>
    </>
  );
}
