import { tr } from "./i18n";
// 遊戲紀錄：時間軸排版。每行固定是「圖示｜說明＋松果變化」，圖示用玩家顏色；回合結束當成分隔線
import { useRef, type CSSProperties } from "react";
import type { ChipNote } from "./balanceLog";
import { PLAYER_COLORS } from "./board";
import { Icon } from "./icons";
import { playerName, type GameView, type LogLine } from "./useGame";

export function Log({ game, logs }: { game: GameView; logs: LogLine[] }) {
  // 打開頁面時已經有的紀錄不算新的，之後進來的才標亮一下
  const seen = useRef<Set<string> | null>(null);
  if (seen.current === null) seen.current = new Set(logs.map((l) => l.key));
  const colorOf = (actor?: string) => {
    const i = actor ? game.players.findIndex((p) => p.address.toLowerCase() === actor.toLowerCase()) : -1;
    return i >= 0 ? PLAYER_COLORS[i] : undefined;
  };

  return (
    <details className="card log" open>
      <summary>{tr("遊戲紀錄", "Game log")}</summary>
      <ol className="log-lines">
        {logs.map((l) => {
          const fresh = !seen.current!.has(l.key);
          if (l.turnEnd)
            return (
              <li key={l.key} className="turn-end">
                <span>{l.text}</span>
              </li>
            );
          return (
            <li key={l.key} className={fresh ? "fresh" : undefined} style={{ "--pc": colorOf(l.actor) } as CSSProperties}>
              <span className={`log-icon${l.actor ? "" : " system"}`}>
                <Icon name={l.icon} size={15} />
              </span>
              <span className="log-body">
                <span className="log-text">{l.text}</span>
                {l.chips && <ChipTags game={game} note={l.chips} actor={l.actor} colorOf={colorOf} />}
              </span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

/// 松果變化：每個人一個小標籤「● 名字 −600 → 4,400」，做事的人排第一個。
/// 只有做事的人自己變動時，這一行開頭已經是他的名字，標籤就不再重複
function ChipTags({
  game,
  note,
  actor,
  colorOf,
}: {
  game: GameView;
  note: ChipNote;
  actor?: string;
  colorOf: (a?: string) => string | undefined;
}) {
  const moves = note.moves.filter((m) => m.from !== m.to);
  if (!moves.length) return null;
  const solo = moves.length === 1 && moves[0].who === actor?.toLowerCase();
  return (
    <span className="chip-tags" title={note.summary ? tr("這個區塊的松果總變化（逐筆算不準時改列總數）", "Total pinecone change in this block when individual amounts are uncertain") : undefined}>
      {moves.map((m) => {
        const d = m.to - m.from;
        return (
          <span key={m.who} className="chip-tag" style={{ "--pc": colorOf(m.who) } as CSSProperties}>
            {!solo && <i />}
            {!solo && <span className="ct-name">{playerName(game, m.who)}</span>}
            <b className={d > 0n ? "up" : "down"}>
              {d > 0n ? "+" : "−"}
              {(d > 0n ? d : -d).toLocaleString("en-US")}
            </b>
            <span className="ct-to">→ {m.to.toLocaleString("en-US")}</span>
          </span>
        );
      })}
    </span>
  );
}
