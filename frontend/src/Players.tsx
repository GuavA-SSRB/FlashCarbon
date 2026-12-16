import { tr } from "./i18n";
// 玩家列表：兩條勝利進度（資本家、淨零）擺在最前面，其他數值收成一排小標籤
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { PLAYER_COLORS } from "./board";
import { myAddress } from "./chain";
import { Icon } from "./icons";
import { SMOKE_LOCK } from "./rules";
import { NET_ZERO_CLEAN, NET_ZERO_WINDOW, WIN_CHIPS, WIN_RETIRED, playerName, type GameView } from "./useGame";

const pct = (a: bigint, b: bigint) => Math.min(100, (Number(a) / Number(b)) * 100);

const DELTA_MS = 2200;

/// 松果變化時，在數字旁邊浮出「+800」「−500」，幾秒後消失。剛進房時的第一次讀值不算變化
function useChipDeltas(game: GameView) {
  const prev = useRef(new Map<string, bigint>());
  const [deltas, setDeltas] = useState(new Map<string, { id: number; amount: bigint }>());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  useEffect(() => {
    const changed = new Map<string, { id: number; amount: bigint }>();
    for (const p of game.players) {
      const before = prev.current.get(p.address);
      if (before !== undefined && before !== p.chips) changed.set(p.address, { id: Date.now(), amount: p.chips - before });
      prev.current.set(p.address, p.chips);
    }
    if (changed.size === 0) return;
    setDeltas((cur) => new Map([...cur, ...changed]));
    timers.current.push(
      setTimeout(
        () =>
          setDeltas((cur) => {
            const next = new Map(cur);
            for (const [a, d] of changed) if (next.get(a) === d) next.delete(a);
            return next;
          }),
        DELTA_MS,
      ),
    );
  }, [game.players]);
  return deltas;
}

export function Players({ game }: { game: GameView }) {
  const me = myAddress();
  const deltas = useChipDeltas(game);
  return (
    <div className="card players">
      {game.players.map((p, i) => {
        const smoke = Number(p.smoke);
        const cleanMet = p.cleanTurns >= NET_ZERO_CLEAN;
        const locked = p.smoke > SMOKE_LOCK;
        return (
          <div
            key={p.address}
            className={`player${i === game.currentIdx ? " active" : ""}`}
            style={{ "--pc": PLAYER_COLORS[i] } as CSSProperties}
          >
            <div className="p-head">
              <span className="p-token">{i + 1}</span>
              <b className="p-name" title={playerName(game, p.address)}>
                {playerName(game, p.address)}
              </b>
              {p.address === game.host && <Icon name="crown" size={15} className="i-host" title={tr("房主", "Host")} />}
              {p.away && (
                <span className="pill bot">
                  <Icon name="bot" size={13} /> {tr("BOT 代打", "Bot playing")}
                </span>
              )}
              {p.address === me && i === game.currentIdx && <span className="pill now">{tr("你的回合", "Your turn")}</span>}
              <span className={`p-smoke${locked ? " locked" : ""}`} title={tr("黑煙 {0}，超過 {1} 會被鎖住", "Smoke: {0}. Locked above {1}.", smoke, SMOKE_LOCK)}>
                <Icon name="smoke" size={15} />
                {smoke}
              </span>
            </div>

            <div className="goals">
              <div className="goal" title={tr("松果達到門檻立刻獲勝（資本家勝利）", "Reach the pinecone target to win immediately as a Capitalist.")}>
                <span className="g-label">
                  <Icon name="chips" size={14} className="i-chips" />
                  {p.chips.toLocaleString("en-US")}
                  <span className="muted"> / {WIN_CHIPS.toLocaleString("en-US")}</span>
                  {deltas.has(p.address) && <ChipDelta key={deltas.get(p.address)!.id} amount={deltas.get(p.address)!.amount} />}
                </span>
                <span className="bar chips">
                  <span style={{ width: `${pct(p.chips, WIN_CHIPS)}%` }} />
                </span>
              </div>
              <div className="goal" title={tr("淨零進度（銷毀碳權中超過抵銷黑煙的片數）；淨零勝利還要乾淨回合達標", "Net-zero points come from credits retired beyond smoke offsets. You also need enough clean turns to win.")}>
                <span className="g-label">
                  <Icon name="retired" size={14} className="i-retired" />
                  {p.retired.toString()}
                  <span className="muted"> / {WIN_RETIRED.toString()}</span>
                </span>
                <span className="bar retired">
                  <span style={{ width: `${pct(p.retired, WIN_RETIRED)}%` }} />
                </span>
              </div>
            </div>

            <div className="p-stats">
              <span title={tr("手上的碳權", "Credits on hand")}>
                <Icon name="carbon" size={14} className="i-carbon" />
                {tr("{0} 片", "{0} cTON", p.carbon.toString())}
              </span>
              <span
                className={cleanMet ? "met" : undefined}
                title={tr("最近 {0} 個自己的回合中，回合結束時 0 黑煙的回合數。淨零勝利要其中 {1} 回合乾淨，而且結算當下 0 黑煙", "Turns ending with zero smoke in your last {0} turns. To win, finish clean at least {1} times and have zero smoke now.", NET_ZERO_WINDOW, NET_ZERO_CLEAN)}
              >
                <Icon name="clean" size={14} />
                {tr("乾淨回合 {0}/{1}", "Clean turns {0}/{1}", p.cleanTurns, NET_ZERO_CLEAN)}
              </span>
              {(p.yieldCarbon > 0n || p.yieldChips > 0n) && (
                <span title={tr("下次擲骰前的保護區產出", "Reserve output before your next roll")}>
                  <Icon name="yield" size={14} />
                  {tr("產出", "Yield")} {p.yieldCarbon > 0n && tr("{0} 片", "{0} cTON", p.yieldCarbon)}
                  {p.yieldCarbon > 0n && p.yieldChips > 0n && "＋"}
                  {p.yieldChips > 0n && tr("{0} 松果", "{0} pinecones", p.yieldChips)}
                </span>
              )}
              {p.levyTurnsLeft > 0 && (
                <span className="warn" title={tr("全面碳稅還要繳的回合數", "Remaining turns subject to the Carbon Levy")}>
                  <Icon name="levy" size={14} />
                  {tr("碳稅剩 {0} 回合", "Levy: {0} turns left", p.levyTurnsLeft)}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ChipDelta({ amount }: { amount: bigint }) {
  const up = amount > 0n;
  return (
    <span className={`delta ${up ? "up" : "down"}`} aria-live="polite">
      {up ? "+" : "−"}
      {(up ? amount : -amount).toLocaleString("en-US")}
    </span>
  );
}
