import { tr } from "./i18n";
// 遊戲結束：勝負、資產總覽與賽後學習報告卡
import { useState, type PointerEvent } from "react";
import type { Address } from "viem";
import { PLAYER_COLORS, TILES, landPrice, tileValue } from "./board";
import { readRollbacks } from "./ui";
import { playerName, WIN_ABORTED, winTypes, type GameView, type LogLine } from "./useGame";

/// 提前結束時列出每個人的資產（照座位順序，不排名）
function AssetSummary({ game }: { game: GameView }) {
  const landValue = (who: Address) =>
    TILES.reduce(
      (s, t) => (game.owners[t.id] === who ? s + tileValue(landPrice(t, game.prices[t.id]), game.levels[t.id]) : s),
      0,
    );
  return (
    <table className="assets">
      <thead>
        <tr>
          <th>{tr("玩家", "Player")}</th>
          <th>{tr("松果", "Pinecones")}</th>
          <th>{tr("地產價值", "Land value")}</th>
          <th>{tr("碳權", "Credits")}</th>
          <th>{tr("淨零進度", "Net zero")}</th>
          <th>{tr("黑煙", "Smoke")}</th>
        </tr>
      </thead>
      <tbody>
        {game.players.map((p, i) => (
          <tr key={p.address}>
            <td>
              <span className="dot" style={{ background: PLAYER_COLORS[i] }} /> {playerName(game, p.address)}
            </td>
            <td>{p.chips.toLocaleString("en-US")}</td>
            <td>{landValue(p.address).toLocaleString("en-US")}</td>
            <td>{p.carbon.toString()}</td>
            <td>{p.retired.toString()}</td>
            <td>{p.smoke.toString()}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/// 從遊戲紀錄的松果變化，算出每個人在每一個「動到松果的事件」之後的松果。
/// 第 0 點是開局（每個人第一次變化前的餘額；從沒變過的人就是現在的松果）。
/// 遊戲紀錄只留最近 LOG_LIMIT 行，長局看不到開局時 fromStart 是 false，第 0 點只是紀錄裡最早的一筆
function chipHistory(game: GameView, logs: LogLine[]) {
  // 遊戲紀錄是新的在上面，這裡要照時間順序
  const events = logs.filter((l) => l.chips?.moves.some((m) => m.from !== m.to)).reverse();
  const players = game.players.map((p) => p.address.toLowerCase());
  const start = players.map((who, i) => {
    for (const l of events) {
      const m = l.chips!.moves.find((x) => x.who === who && x.from !== x.to);
      if (m) return Number(m.from);
    }
    return Number(game.players[i].chips);
  });
  const rows: number[][] = [start];
  for (const l of events) {
    const prev = rows[rows.length - 1];
    rows.push(players.map((who, i) => Number(l.chips!.moves.find((m) => m.who === who)?.to ?? prev[i])));
  }
  const fromStart = logs.some((l) => l.icon === "flag"); // GameStarted 還在紀錄裡
  return { rows, events, start: fromStart ? tr("開局", "Start") : tr("紀錄最早一筆", "First record") };
}

const W = 640;
const H = 240;
const PAD = { l: 52, r: 16, t: 12, b: 26 };

/// 刻度取整齊的數字（1、2、5 × 10 的次方）
function niceStep(range: number, count: number) {
  const raw = range / count;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 5, 10].map((k) => k * mag).find((x) => x >= raw) ?? raw;
}

/// 松果走勢：每人一條階梯線（松果是一筆一筆跳的），滑鼠移上去看那一刻每個人的松果和發生什麼事
function ChipChart({ game, logs }: { game: GameView; logs: LogLine[] }) {
  const { rows, events, start } = chipHistory(game, logs);
  const [hover, setHover] = useState<number | null>(null);
  if (events.length < 2) return null;

  const all = rows.flat();
  const step = niceStep(Math.max(...all) - Math.min(0, ...all), 4);
  const lo = Math.min(0, Math.floor(Math.min(...all) / step) * step);
  const hi = Math.ceil(Math.max(...all) / step) * step || step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi; v += step) ticks.push(v);
  const n = rows.length - 1;
  const x = (i: number) => PAD.l + (i / n) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
  const path = (p: number) => rows.map((r, i) => (i === 0 ? `M${x(0)},${y(r[p])}` : `H${x(i)}V${y(r[p])}`)).join("") + `H${x(n)}`;

  function onMove(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    setHover(Math.max(0, Math.min(n, Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * n))));
  }

  const h = hover ?? n;
  const order = game.players.map((_, i) => i).sort((a, b) => rows[h][b] - rows[h][a]);
  return (
    <div className="chip-chart">
      <ul className="cc-legend">
        {game.players.map((p, i) => (
          <li key={p.address}>
            <span className="dot" style={{ background: PLAYER_COLORS[i] }} />
            <span className="cc-name">{playerName(game, p.address)}</span>
          </li>
        ))}
      </ul>
      <div className="cc-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={tr("每位玩家的松果走勢", "Pinecone balances by player")}
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((v) => (
            <g key={v}>
              <line className={v === 0 ? "cc-zero" : "cc-grid"} x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} />
              <text className="cc-tick" x={PAD.l - 8} y={y(v) + 4} textAnchor="end">
                {v.toLocaleString("en-US")}
              </text>
            </g>
          ))}
          <text className="cc-tick" x={PAD.l} y={H - 6}>
            {start}
          </text>
          <text className="cc-tick" x={W - PAD.r} y={H - 6} textAnchor="end">
            {tr("結束（共 {0} 筆松果變化）", "End ({0} balance changes)", events.length)}
          </text>
          {hover !== null && <line className="cc-cross" x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} />}
          {game.players.map((p, i) => (
            <path key={p.address} className="cc-line" d={path(i)} stroke={PLAYER_COLORS[i]} />
          ))}
          {game.players.map((p, i) => (
            <circle key={p.address} className="cc-dot" cx={x(h)} cy={y(rows[h][i])} r={4} fill={PLAYER_COLORS[i]} />
          ))}
        </svg>
        {hover !== null && (
          <div className="cc-tip" style={{ left: `${(x(h) / W) * 100}%` }} data-side={x(h) > W / 2 ? "left" : "right"}>
            <div className="cc-when">{h === 0 ? start : events[h - 1].text}</div>
            {order.map((i) => (
              <div key={i} className="cc-row">
                <span className="dot" style={{ background: PLAYER_COLORS[i] }} />
                <span className="cc-name">{playerName(game, game.players[i].address)}</span>
                <b>{rows[h][i].toLocaleString("en-US")}</b>
              </div>
            ))}
          </div>
        )}
      </div>
      <details className="cc-table">
        <summary>{tr("看數字", "View numbers")}</summary>
        <table className="assets">
          <thead>
            <tr>
              <th>{tr("玩家", "Player")}</th>
              <th>{start}</th>
              <th>{tr("最高", "High")}</th>
              <th>{tr("最低", "Low")}</th>
              <th>{tr("結束", "End")}</th>
            </tr>
          </thead>
          <tbody>
            {game.players.map((p, i) => {
              const col = rows.map((r) => r[i]);
              return (
                <tr key={p.address}>
                  <td>
                    <span className="dot" style={{ background: PLAYER_COLORS[i] }} /> {playerName(game, p.address)}
                  </td>
                  {[col[0], Math.max(...col), Math.min(...col), col[n]].map((v, k) => (
                    <td key={k}>{v.toLocaleString("en-US")}</td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </details>
    </div>
  );
}

export function ReportCard({ game, roomId, logs }: { game: GameView; roomId: bigint; logs: LogLine[] }) {
  const totalRetired = game.players.reduce((s, p) => s + p.retired, 0n);
  const totalSmoke = game.players.reduce((s, p) => s + p.smoke, 0n);
  const aborted = game.winType === WIN_ABORTED;
  return (
    <div className="card report">
      <h2>{aborted ? tr("遊戲提前結束", "Game ended early") : tr("{0} 獲勝", "{0} wins", playerName(game, game.winner))}</h2>
      <p>{winTypes()[game.winType]}</p>
      {aborted && <AssetSummary game={game} />}
      <h3>{tr("松果走勢", "Pinecone history")}</h3>
      <ChipChart game={game} logs={logs} />
      <h3>{tr("賽後學習報告卡", "Post-game review")}</h3>
      <ul>
        <li>
          {tr("閃電貸還不出錢、整筆取消（原子性回滾）：{0} 次 —— 取消的交易在鏈上不留痕跡。", "Flash loans reversed after failed repayment: {0}. These transactions leave no game events on the blockchain.", readRollbacks(roomId))}
        </li>
        <li>
          {tr("全場淨零進度（不含抵銷黑煙的碳權）：{0} 片；全場剩餘黑煙：{1}", "Total net-zero points (excluding smoke offsets): {0}. Remaining smoke: {1}.", totalRetired.toString(), totalSmoke.toString())}
        </li>
        <li>
          {tr("反思：本局的碳權除了開局注入交易所的一批和發給後手玩家的補償，只能由「生態地主」產出，而每次擲骰都會排煙，商業地主要買碳權來抵銷 —— 真實碳市場也有類似爭議：碳權的產生是否真的對應減排？還是只是讓排放者花錢買心安（漂綠）？", "Think about the market. Eco reserves generate credits, but every roll adds smoke. Players with trade reserves need to buy credits to offset it. Do real carbon credits always represent actual emission cuts, or can buying them become greenwashing?")}
        </li>
      </ul>
    </div>
  );
}
