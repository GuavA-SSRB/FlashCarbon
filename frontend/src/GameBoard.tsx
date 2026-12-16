import { tr } from "./i18n";
// 棋盤：外圈 24 格，中央是骰盤和兩個交易所的行情。
// 也負責三種「讓事情看得見」的回饋：選技能目標時亮起可選的格子、新事件發生時格子閃一下並在骰盤下方出字幕、
// 技能閃電貸回滾時重播整個過程。
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import {
  COMMERCE_YIELD_PCT,
  ECO_YIELD,
  GROUPS,
  PLAYER_COLORS,
  POOLS,
  SPECS,
  TILES,
  landPrice,
  poolOfTile,
  rentOf,
  takeoverPrice,
  tileValue,
  type TileMeta,
} from "./board";
import { GROUP_ICONS, Icon, type IconName } from "./icons";
import { useRollingDice, useWalkingPositions } from "./motion";
import { MAX_BUYBACKS, SMOKE_LOCK } from "./rules";
import { poolPrice, secondsLeft, type PoolPlan, type Replay, type TilePick } from "./ui";
import { playerName, type GameView, type LogLine } from "./useGame";

const TOTAL_ROUNDS = 20;

interface BoardProps {
  game: GameView;
  logs: LogLine[];
  selected: number | null;
  onSelect: (t: number | null) => void;
  pick: TilePick | null;
  onCancelPick: () => void;
  marks: number[]; // 第 i 個技能的目標格（-1 表示不用目標）
  poolPlan: PoolPlan | null; // 在交易所分頁時，碳權閃電貸在兩個行情板上的標記
  replay: Replay | null;
  onCloseReplay: () => void;
}

export function Board({ game, logs, selected, onSelect, pick, onCancelPick, marks, poolPlan, replay, onCloseReplay }: BoardProps) {
  const positions = game.players.map((p) => p.position);
  const shown = useWalkingPositions(positions);
  // 骰子滾完、棋子走到定位之後，才播事件回饋（不然過路費會比棋子先到）
  const settled = shown.every((s, i) => s === positions[i]);
  const { pulses, captions } = useEventFeed(logs, settled);

  useEffect(() => {
    if (!pick) return;
    const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onCancelPick();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pick, onCancelPick]);

  const clickTile = (t: number) => {
    if (pick) {
      if (pick.valid.includes(t)) pick.onPick(t);
      return;
    }
    onSelect(selected === t ? null : t);
  };

  return (
    <div className={`board${pick ? " picking" : ""}`}>
      {TILES.map((t) => (
        <Tile
          key={t.id}
          t={t}
          game={game}
          selected={!pick && selected === t.id}
          pickable={pick ? pick.valid.includes(t.id) : undefined}
          marks={marks.flatMap((m, i) => (m === t.id ? [i + 1] : []))}
          pulse={pulses.get(t.id)}
          replaying={!!replay?.tiles.includes(t.id)}
          tokens={game.players.flatMap((_, i) => (shown[i] === t.id ? [i] : []))}
          onSelect={() => clickTile(t.id)}
        />
      ))}
      <div className={`center-panel${selected !== null && !pick ? " has-detail" : ""}`}>
        <PoolTicker game={game} pool={1} plan={poolPlan} />
        <PoolTicker game={game} pool={0} plan={poolPlan} />
        {replay ? (
          <ReplayCard key={replay.id} replay={replay} onClose={onCloseReplay} />
        ) : (
          <DiceTray game={game} captions={captions} lastRoll={logs.find((l) => l.dice)} ready={logs.length > 0} />
        )}
        {pick ? (
          <div className="pick-banner" role="status">
            <Icon name="target" size={18} />
            <span>
              {tr("點棋盤上亮起的格子，當作{0}", "Choose a highlighted tile for {0}", pick.prompt)}
              {pick.valid.length === 0 && tr("（目前沒有可以選的格子）", " (no eligible tiles)")}
            </span>
            <button className="secondary small-btn" onClick={onCancelPick}>
              {tr("取消", "Cancel")}
            </button>
          </div>
        ) : (
          selected !== null && <TileDetail game={game} tile={selected} onClose={() => onSelect(null)} />
        )}
      </div>
    </div>
  );
}

const PULSE_MS = 1800;
const CAPTION_MS = 4200;
// 會出字幕的事件：會改變局勢的大事，擲骰、黑煙之類的日常小事只閃格子
const CAPTION_ICONS = new Set<string>([
  "land", "takeover", "upgrade", "chips", "carbonTax", "levy", "council", "trophy",
  "bolt", "drop", "skill", "chance", "retired", "stop", "flag", "start",
]);

/// 新進來的遊戲紀錄 → 格子閃一下（pulses：格子 → 圖示）＋字幕（最多 3 行）。
/// 打開頁面時已經有的紀錄不播；棋子還在走時先存著，走到定位才播。
function useEventFeed(logs: LogLine[], settled: boolean) {
  const lastKey = useRef<string | null | undefined>(undefined);
  const pending = useRef<LogLine[]>([]);
  const [pulses, setPulses] = useState(new Map<number, { key: string; icon: IconName }>());
  const [captions, setCaptions] = useState<LogLine[]>([]);

  useEffect(() => {
    if (lastKey.current === undefined) {
      lastKey.current = logs[0]?.key ?? null;
      return;
    }
    const idx = logs.findIndex((l) => l.key === lastKey.current);
    const fresh = idx < 0 ? logs.slice(0, 20) : logs.slice(0, idx);
    if (fresh.length) {
      lastKey.current = logs[0].key;
      pending.current = [...fresh, ...pending.current];
    }
  }, [logs]);

  // 計時器放在 ref：每秒輪詢都會重新 render，不能讓 effect 的清除函式把還沒到期的計時器清掉
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  useEffect(() => {
    if (!settled || pending.current.length === 0) return;
    const batch = pending.current;
    pending.current = [];
    const next = new Map<number, { key: string; icon: IconName }>();
    for (const l of [...batch].reverse()) if (l.tile !== undefined) next.set(l.tile, { key: l.key, icon: l.icon });
    if (next.size) {
      setPulses(next);
      timers.current.push(setTimeout(() => setPulses((cur) => (cur === next ? new Map() : cur)), PULSE_MS));
    }
    const caps = batch.filter((l) => CAPTION_ICONS.has(l.icon)).slice(0, 3);
    if (caps.length) {
      setCaptions(caps);
      timers.current.push(setTimeout(() => setCaptions((cur) => (cur === caps ? [] : cur)), CAPTION_MS));
    }
    // logs 改變時 pending 也可能多了東西，要一起觸發
  }, [settled, logs]);

  return { pulses, captions };
}

/// 技能閃電貸回滾的重播：一行行演出借錢和技能，還款失敗後蓋上「整筆回滾」，每一行倒帶劃掉
function ReplayCard({ replay, onClose }: { replay: Replay; onClose: () => void }) {
  const rows = replay.rows();
  const n = rows.length;
  useEffect(() => {
    const t = setTimeout(onClose, 16000);
    return () => clearTimeout(t);
  }, [onClose]);
  return (
    <div className="replay" role="status" style={{ "--n": n } as CSSProperties}>
      <div className="replay-head">
        <Icon name="rewind" size={18} />
        {tr("閃電貸重播", "Flash loan replay")}
        <button className="icon-btn" onClick={onClose} aria-label={tr("關閉重播", "Close replay")}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <ol>
        {rows.map((r, i) => (
          <li key={i} style={{ "--i": i, "--r": n - 1 - i } as CSSProperties}>
            <span>{r.label}</span>
            <b>{r.value}</b>
          </li>
        ))}
        <li className="repay" style={{ "--i": n } as CSSProperties}>
          <span>{tr("還款：要還 {0}", "Due: {0}", replay.due)}</span>
          <b>{tr("手上只有 {0}", "Available: {0}", replay.had)}</b>
        </li>
      </ol>
      <div className="stamp" style={{ "--i": n + 1 } as CSSProperties}>
        <Icon name="rewind" size={20} /> {tr("整筆回滾", "Transaction reversed")}
      </div>
      <p className="replay-note" style={{ "--i": n + 2 } as CSSProperties}>
        {tr("同一筆交易裡只要有一步失敗，前面每一步都會倒帶。鏈上的松果、黑煙和地，都跟沒發生過一樣。", "If any step fails, every step is undone. Your pinecones, smoke and reserves stay unchanged on the blockchain.")}
      </p>
    </div>
  );
}

const SPECIAL_ICONS: Record<string, IconName> = {
  start: "start",
  chance: "chance",
  factory: "factory",
  council: "council",
  carbonTax: "carbonTax",
};

interface TileProps {
  t: TileMeta;
  game: GameView;
  selected: boolean;
  pickable?: boolean; // 選目標模式：true 能點、false 變暗；undefined 表示沒在選
  marks: number[]; // 有哪幾個技能槽選了這格
  pulse?: { key: string; icon: IconName };
  replaying: boolean;
  tokens: number[];
  onSelect: () => void;
}

function Tile({ t, game, selected, pickable, marks, pulse, replaying, tokens, onSelect }: TileProps) {
  const ownerIdx = game.players.findIndex((p) => p.address === game.owners[t.id]);
  const level = game.levels[t.id];
  const price = landPrice(t, game.prices[t.id]);
  const owned = t.kind === "property" && ownerIdx >= 0;
  const style = { gridRow: t.row + 1, gridColumn: t.col + 1 } as CSSProperties & Record<string, string | number>;
  if (owned) style["--own"] = PLAYER_COLORS[ownerIdx];
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect();
    }
  };
  const title =
    t.kind === "property"
      ? tr("{0}｜地價 {1}｜過路費 {2}｜{3}", "{0} | Land {1} | Rent {2} | {3}", t.name, price, rentOf(price, Math.max(level, 1)), POOLS[poolOfTile(t.id)].name)
      : tr("{0}｜{1}", "{0} | {1}", t.name, POOLS[poolOfTile(t.id)].name);

  return (
    <div
      className={[
        "tile",
        t.kind,
        poolOfTile(t.id) === 0 ? "forest" : "city",
        owned && "owned",
        selected && "selected",
        pickable === true && "pickable",
        pickable === false && "dim",
        replaying && "replaying",
      ]
        .filter(Boolean)
        .join(" ")}
      style={style}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      title={title}
      onClick={onSelect}
      onKeyDown={onKey}
    >
      <span className="tid">{t.id}</span>
      {marks.length > 0 && (
        <span className="marks" aria-label={tr("第 {0} 個技能的目標", "Target of skill {0}", marks.join(tr("、", ", ")))}>
          {marks.map((m) => (
            <i key={m}>{m}</i>
          ))}
        </span>
      )}
      {pulse && (
        <span key={pulse.key} className="pulse" aria-hidden>
          <Icon name={pulse.icon} size={20} />
        </span>
      )}
      {t.kind === "property" ? (
        <>
          <div className="band" style={{ "--grp": GROUPS[t.group].color } as CSSProperties}>
            <Icon name={GROUP_ICONS[t.group]} size={15} />
          </div>
          <div className="tname">
            <span className="full-name">{t.name}</span>
            <span className="short-name">{t.shortName ?? t.name}</span>
          </div>
          <div className="tfoot">
            {owned ? (
              <>
                <span className="levels" aria-label={tr("等級 {0}", "Level {0}", level)}>
                  {[1, 2, 3].map((n) => (
                    <i key={n} className={n <= level ? "on" : undefined} />
                  ))}
                </span>
                <Icon name={game.specs[t.id] === 0 ? "eco" : "commerce"} size={13} className="spec" title={SPECS[game.specs[t.id]].name} />
              </>
            ) : (
              <span className="price">${price.toLocaleString("en-US")}</span>
            )}
          </div>
        </>
      ) : (
        <div className="special">
          <Icon name={SPECIAL_ICONS[t.kind]} size={26} />
          <span>{t.name}</span>
        </div>
      )}
      {tokens.length > 0 && (
        <div className="tokens">
          {tokens.map((i) => (
            <span
              key={i}
              className={`token${i === game.currentIdx ? " current" : ""}`}
              style={{ background: PLAYER_COLORS[i] }}
              title={playerName(game, game.players[i].address)}
            >
              {i + 1}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/// 交易所行情：森林在左下半邊、城市在右上半邊，價格比較低的那邊標出來（跨池套利的線索）
function PoolTicker({ game, pool, plan }: { game: GameView; pool: 0 | 1; plan: PoolPlan | null }) {
  const p = game.pools[pool];
  const o = game.pools[1 - pool];
  // 比價格 chips/carbon，交叉相乘避免小數
  const cheaper = p.chips * o.carbon < o.chips * p.carbon;
  const labels = plan?.labels[pool] ?? [];
  const body = (
    <>
      <div className="tk-name">
        {POOLS[pool].name}
        {cheaper && <span className="tk-cheap">{tr("比較便宜", "Cheaper")}</span>}
      </div>
      <div className="tk-price">
        <Icon name="carbon" size={16} className="i-carbon" />{tr("1 片 ≈ {0}", "1 cTON ≈ {0}", poolPrice(p))}
        <Icon name="chips" size={16} className="i-chips" />
      </div>
      <div className="tk-depth">
        {tr("池子存量 {0} 片／{1} 松果", "Pool: {0} cTON / {1} pinecones", p.carbon.toString(), p.chips.toLocaleString("en-US"))}
      </div>
      {labels.length > 0 && (
        <div className="tk-plan">
          {labels.map((l) => (
            <span key={l}>{l}</span>
          ))}
        </div>
      )}
    </>
  );
  const cls = `ticker ${pool === 0 ? "forest" : "city"}`;
  if (!plan) return <div className={cls}>{body}</div>;
  return (
    <button className={`${cls} pickable`} title={tr("在這裡買、另一邊賣：自動填入碳權閃電貸的最佳數量", "Fill the best carbon flash loan to buy here and sell on the other exchange")} onClick={() => plan.onPick(pool)}>
      {body}
      <span className="tk-hint">{tr("點這裡：在這裡買、另一邊賣", "Buy here, sell there")}</span>
    </button>
  );
}

const PIPS: Record<number, number[]> = { 1: [4], 2: [2, 6], 3: [2, 4, 6], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

function Die({ value, rolling }: { value: number; rolling: boolean }) {
  return (
    <span className={`die${rolling ? " rolling" : ""}${value ? "" : " blank"}`}>
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} className={PIPS[value]?.includes(i) ? "on" : undefined} />
      ))}
    </span>
  );
}

/// 骰子盤：顯示全場最近一次擲骰，只有出現新的擲骰事件才播動畫。
/// 不能用目前玩家鏈上的 lastDie：換人時那是對方上一輪的舊點數，會被當成新結果播動畫；
/// 也不能只看「這回合擲了沒」：BOT 代打或擲完馬上結束回合時，輪詢還沒看到就換人了，那一擲永遠不會出現。
function DiceTray({
  game,
  captions,
  lastRoll,
  ready,
}: {
  game: GameView;
  captions: LogLine[];
  lastRoll?: LogLine;
  ready: boolean; // 遊戲紀錄已經載入（開局時至少有加入、開始遊戲的紀錄）
}) {
  const cur = game.players[game.currentIdx];
  const playing = game.status === "Playing" && cur;
  // 找不到擲骰紀錄（例如之後的事件超過紀錄上限被截掉）時，退回目前玩家鏈上的點數，不播動畫
  const fallback = !lastRoll && game.rolled && cur ? cur : undefined;
  const [d1, d2] = lastRoll?.dice ?? (fallback ? [fallback.die1, fallback.die2] : [0, 0]);
  const { faces, rolling } = useRollingDice(d1, d2, lastRoll?.key ?? "", ready);
  // 這一擲不是目前玩家的（換人後還沒擲）：淡化顯示並標出是誰擲的
  const prev = !!lastRoll && lastRoll.actor?.toLowerCase() !== cur?.address.toLowerCase();
  const left = secondsLeft(game);
  const council = !!game.current && !game.current.executed; // 這一輪的法案還在表決
  const totalSmoke = game.players.reduce((s, p) => s + Number(p.smoke), 0);
  const smokeCap = Number(SMOKE_LOCK) * Math.max(1, game.players.length);
  const color = playing ? PLAYER_COLORS[game.currentIdx] : undefined;

  return (
    <div className="tray" style={{ "--pc": color } as CSSProperties}>
      <div className="round">
        {tr("第 {0} / {1} 回合", "Round {0} / {1}", game.round, TOTAL_ROUNDS)}
        {council && (
          <span className="pill council">
            <Icon name="council" size={13} /> {tr("議會表決中", "Voting open")}
          </span>
        )}
      </div>
      {playing && (
        <>
          <div className="turn">
            <span className="turn-token">{game.currentIdx + 1}</span>
            <span className="turn-name" title={playerName(game, cur.address)}>
              {playerName(game, cur.address)}
            </span>
          </div>
          <div
            className={`dice${prev ? " prev" : ""}`}
            title={prev ? tr("上一擲：{0}", "Last roll: {0}", playerName(game, lastRoll!.actor!)) : undefined}
            aria-label={!d1 ? tr("還沒擲骰", "No roll yet") : tr("{0}骰子 {1} 和 {2}，共 {3}", "{0}Dice: {1} and {2}, total {3}", prev ? tr("上一擲是 {0} 的，", "Last roll by {0}. ", playerName(game, lastRoll!.actor!)) : "", d1, d2, d1 + d2)}
          >
            <Die value={faces[0]} rolling={rolling} />
            <Die value={faces[1]} rolling={rolling} />
          </div>
          <div className={`timer${left < 10 && !game.paused ? " warn" : ""}`}>
            <Icon name={game.paused ? "pause" : "timer"} size={15} />
            {game.paused ? tr("暫停中，剩 {0} 秒", "Paused · {0} s left", left) : left > 0 ? tr("{0} 秒", "{0} s", left) : tr("時間到，等待結算", "Time up · Settling")}
          </div>
        </>
      )}
      <div className="world-smoke" title={tr("全場黑煙 {0}（每人超過 {1} 會被鎖住）", "Total smoke {0} (players lock above {1})", totalSmoke, SMOKE_LOCK)}>
        <Icon name="smoke" size={15} />
        {tr("全場黑煙", "Total smoke")}
        <span className="meter">
          <span style={{ width: `${Math.min(100, (totalSmoke / smokeCap) * 100)}%` }} />
        </span>
        {totalSmoke}
      </div>
      {captions.length > 0 && (
        <ul className="captions" aria-live="polite">
          {captions.map((c) => {
            const i = c.actor ? game.players.findIndex((p) => p.address.toLowerCase() === c.actor!.toLowerCase()) : -1;
            return (
              <li key={c.key} style={{ "--pc": i >= 0 ? PLAYER_COLORS[i] : undefined } as CSSProperties}>
                <Icon name={c.icon} size={15} />
                {c.text}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function TileDetail({ game, tile, onClose }: { game: GameView; tile: number; onClose: () => void }) {
  const t = TILES[tile];
  const level = game.levels[tile];
  const owner = game.owners[tile];
  const has = level > 0;
  const price = landPrice(t, game.prices[tile]);
  const spec = SPECS[game.specs[tile]];
  const head = (
    <div className="detail-head" style={t.kind === "property" ? { borderTopColor: GROUPS[t.group].color } : undefined}>
      <b>{t.name}</b>
      <span className="muted">
        {tr("第 {0} 格｜{1}", "Tile {0} | {1}", t.id, POOLS[poolOfTile(tile)].name)}
      </span>
      <button className="icon-btn" onClick={onClose} aria-label={tr("關閉", "Close")}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
  if (t.kind !== "property") return <div className="detail">{head}</div>;

  const out =
    game.specs[tile] === 0 ? tr("{0} 片碳權", "{0} cTON", ECO_YIELD * level) : tr("{0} 松果", "{0} pinecones", ((t.price * COMMERCE_YIELD_PCT) / 100) * level);
  const rows: [string, string][] = [
    [tr("地主", "Owner"), has ? tr("{0}（等級 {1}，{2}）", "{0} (level {1}, {2})", playerName(game, owner), level, spec.name) : tr("還沒有人買", "Vacant")],
    [tr("地價", "Land price"), tr("{0}（基礎價 {1}）", "{0} (base {1})", price.toLocaleString("en-US"), t.price.toLocaleString("en-US"))],
    [tr("目前價值", "Current value"), tileValue(price, level).toLocaleString("en-US")],
    [tr("過路費", "Rent"), rentOf(price, Math.max(level, 1)).toLocaleString("en-US")],
  ];
  if (has) {
    rows.push(
      [tr("每次擲骰產出", "Per roll"), tr("{0}（同色系 3 塊同特化 ×2）", "{0} (×2 for a matching color and specialization set)", out)],
      [
        tr("高價收購", "Takeover"),
        game.buybacks[tile] >= MAX_BUYBACKS ? tr("地主這回合已買回 {0} 次，鎖定到回合結束", "Locked until turn end after {0} buybacks", MAX_BUYBACKS) : takeoverPrice(price, level).toLocaleString("en-US"),
      ],
    );
    // 搶地戰中：地主欄還是被收購前的人，可以在這回合內買回
    if (game.firstOwners[tile] !== owner || game.buybacks[tile] > 0)
      rows.push([tr("搶地戰", "Buybacks"), tr("{0} 這回合已買回 {1}/{2} 次", "{0} used {1}/{2} buybacks this turn", playerName(game, game.firstOwners[tile]), game.buybacks[tile], MAX_BUYBACKS)]);
  }
  return (
    <div className="detail">
      {head}
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
