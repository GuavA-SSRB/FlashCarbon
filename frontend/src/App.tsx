import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { Address } from "viem";
import {
  accountOf,
  checkChain,
  core,
  dao,
  deriveKey,
  explainError,
  leaveSeat,
  MAX_NICKNAME_BYTES,
  MIN_PASSWORD,
  myAddress,
  mySigner,
  publicClient,
  restoreSeat,
  send,
  takeSeat,
} from "./chain";
import {
  BILLS,
  COMMERCE_YIELD_PCT,
  ECO_YIELD,
  GROUPS,
  PLAYER_COLORS,
  POOLS,
  SKILLS,
  SPECS,
  TILES,
  landPrice,
  poolOfTile,
  rentOf,
  takeoverPrice,
  tileValue,
} from "./board";
import { previewFlashCombo, validTargets, type SkillSlot } from "./flashPreview";
import { RulesButton } from "./RulesModal";
import {
  AWAY_TIMEOUT,
  CARBON_FLASH_FEE,
  FLASH_MAX_BORROW,
  FLASH_RATE,
  FLASH_RATE_GROUP,
  MAX_BUYBACKS,
  RUG_PULL,
  SMOKE_LOCK,
  SMOKE_PER_FLASH,
  fmt,
} from "./rules";
import {
  MAX_PLAYERS,
  maxIn,
  minOut,
  NET_ZERO_CLEAN,
  NET_ZERO_WINDOW,
  FUEL_SMOKE,
  playerName,
  retireCounted,
  SMOKE_CUT,
  quoteBuy,
  quoteSell,
  short,
  STATUS,
  useGame,
  WIN_CHIPS,
  WIN_RETIRED,
  WIN_TYPES,
  ENDED_EARLY,
  ALL_AWAY,
  type GameView,
  type PlayerView,
  type PoolView,
} from "./useGame";

function readHashRoom(): bigint | null {
  const m = location.hash.match(/room=(\d+)/);
  return m ? BigInt(m[1]) : null;
}

function rollbackKey(room: bigint) {
  return `fc-rollbacks-${room}`;
}
function readRollbacks(room: bigint) {
  try {
    return Number(localStorage.getItem(rollbackKey(room)) ?? 0);
  } catch {
    return 0;
  }
}

const IDLE_WARNING = 20; // 剩幾秒時提醒玩家快被標離線

// 暫停中 clock 停在暫停那一刻，剩餘秒數不會減少
const secondsLeft = (game: GameView) => Math.max(0, game.turnDeadline - game.clock);

/// 需要回報「我還在」：被標離線，或輪到自己但這回合還沒操作
async function needsCheckIn(roomId: bigint, who: Address): Promise<boolean> {
  const [, status, currentIdx, , , , , , players] = await publicClient.readContract({
    ...core,
    functionName: "getRoom",
    args: [roomId],
  });
  if (STATUS[status] !== "Playing" || !players.includes(who)) return false;
  const [player, [, acted]] = await Promise.all([
    publicClient.readContract({ ...core, functionName: "getPlayer", args: [roomId, who] }),
    publicClient.readContract({ ...core, functionName: "getTurn", args: [roomId] }),
  ]);
  return player.away || (players[currentIdx] === who && !acted);
}

/// 切換房間時讀回這個分頁在該房間的身分（沒有就是觀戰）
function seatFor(roomId: bigint | null): Address | undefined {
  restoreSeat(roomId);
  return myAddress();
}

export default function App() {
  const [roomId, setRoomId] = useState<bigint | null>(readHashRoom());
  const [me, setMe] = useState<Address | undefined>(() => seatFor(readHashRoom()));
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const { game, logs, error } = useGame(roomId);
  const sending = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const lastAutoAttempt = useRef<{ key: string; at: number } | null>(null);

  /// 這個分頁的交易一筆一筆送，避免背景的離線回報和玩家操作搶同一個 nonce
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.current.then(task);
    queue.current = result.catch(() => {});
    return result;
  }

  /// 在背景回報「我還在」。排到時重讀鏈上狀態，前面的操作已經算數就不多送一筆
  function checkIn(id: bigint) {
    const signer = mySigner();
    if (!signer) return;
    enqueue(async () => {
      if (await needsCheckIn(id, signer.address)) {
        await send({ ...core, functionName: "checkIn", args: [id] }, signer);
      }
    }).catch(() => { /* 沒送成功就維持離線，玩家可以再點一次 */ });
  }

  /// 登出或回大廳時在背景標為離線，不擋住離開；送失敗的話由回合逾時判斷補上
  function announceAway(id: bigint) {
    const signer = mySigner();
    if (!signer) return;
    enqueue(() => send({ ...core, functionName: "leaveTable", args: [id] }, signer)).catch(() => {
      /* 遊戲還沒開始或已經結束時合約會拒絕，不用處理 */
    });
  }

  /// 輪到自己還沒操作，或已經被標離線時，點任何按鈕或選單都算「我還在」
  function onAnyClick(e: MouseEvent) {
    const target = e.target as Element;
    // 標題列只有「登出」「回大廳」，那是離開，不是回來
    if (target.closest("header") || !target.closest("button, select, input, summary, .tile")) return;
    if (roomId === null || !me || game?.status !== "Playing") return;
    const myTurn = game.players[game.currentIdx]?.address === me;
    const away = game.players.some((p) => p.address === me && p.away);
    if (away || (myTurn && !game.acted)) checkIn(roomId);
  }

  // 入座、重新連線、從大廳回房或重新整理時，自動取消離線
  useEffect(() => {
    if (ready && me && roomId !== null) checkIn(roomId);
  }, [ready, me, roomId]);

  useEffect(() => {
    if (!ready || busy || sending.current || roomId === null || game?.status !== "Playing") return;
    if (!me || !game.players.some((p) => p.address === me)) return;

    if (game.paused || game.chainTime < game.turnDeadline) return; // 暫停中不自動跳過

    const key = [roomId, game.round, game.currentIdx].join(":");
    if (lastAutoAttempt.current?.key === key && Date.now() - lastAutoAttempt.current.at < 3000) return;
    lastAutoAttempt.current = { key, at: Date.now() };
    sending.current = true;
    setBusy(true);
    enqueue(() => send({ ...core, functionName: "advanceIfReady", args: [roomId, game.round, game.currentIdx] }))
      .catch(() => { /* 暫時連線失敗時，後續輪詢會重試。 */ })
      .finally(() => {
        sending.current = false;
        setBusy(false);
      });
  }, [ready, busy, roomId, game, me]);

  // 遊戲結束後刪掉這個分頁保存的私鑰（鏈上帳號與戰績不受影響），之後只能觀戰
  useEffect(() => {
    if (roomId !== null && me && game?.status === "Finished") signOut(roomId);
  }, [roomId, me, game?.status]);

  useEffect(() => {
    checkChain()
      .then(() => setReady(true))
      .catch((e) => setToast({ ok: false, text: `連不到本機鏈 (Anvil)：${e.message}` }));
  }, []);

  useEffect(() => {
    const onHash = () => {
      const id = readHashRoom();
      if (roomId !== null && id !== roomId) announceAway(roomId);
      setRoomId(id);
      setMe(seatFor(id));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [roomId]);

  /// 所有按鈕共用：送交易、顯示結果、統計閃電貸回滾次數
  async function act(label: string, fn: () => Promise<unknown>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setToast(null);
    try {
      await enqueue(fn);
      setToast({ ok: true, text: `${label} 成功` });
    } catch (e) {
      const { name, text } = explainError(e);
      if (name === "RepayFailed" && roomId !== null) {
        // 回滾的交易不會留下任何鏈上狀態，所以只能在前端記錄
        try {
          localStorage.setItem(rollbackKey(roomId), String(readRollbacks(roomId) + 1));
        } catch {
          /* 無法存也沒關係 */
        }
      }
      setToast({ ok: false, text });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function goRoom(id: bigint | null) {
    location.hash = id === null ? "" : `room=${id}`;
  }

  function sitAt(id: bigint, key: `0x${string}`) {
    takeSeat(id, key);
    setMe(myAddress());
  }

  function signOut(id: bigint) {
    leaveSeat(id);
    setMe(undefined);
  }

  /// 房主的錢包要用房號推導，所以先讀出下一個房號；被別人搶先建房（BadRoom）就換下一號重試
  async function createRoom(nickname: string, password: string) {
    await act("建立房間", async () => {
      for (let attempt = 0; ; attempt++) {
        const id = (await publicClient.readContract({ ...core, functionName: "roomCount" })) + 1n;
        const key = deriveKey(id, nickname, password);
        try {
          await send({ ...core, functionName: "createRoom", args: [id, nickname] }, accountOf(key));
        } catch (e) {
          if (explainError(e).name === "BadRoom" && attempt < 3) continue;
          throw e;
        }
        sitAt(id, key);
        goRoom(id);
        return;
      }
    });
  }

  /// 同一組綽號密碼算出的錢包已經在房裡就是重新連線，否則在等待中的房間加入
  async function sitDown(id: bigint, game: GameView, nickname: string, password: string) {
    const key = deriveKey(id, nickname, password);
    const seated = game.players.some((p) => p.address === accountOf(key).address);
    await act(seated ? "重新連線" : "加入房間", async () => {
      if (!seated) {
        if (game.status !== "Lobby") {
          const known = game.players.some((p) => p.nickname === nickname);
          throw new Error(known ? "密碼不對" : "遊戲已經開始，這個房間沒有這個綽號");
        }
        await send({ ...core, functionName: "joinRoom", args: [id, nickname] }, accountOf(key));
      }
      sitAt(id, key);
    });
  }

  const myNickname = game?.players.find((p) => p.address === me)?.nickname;

  return (
    <div className="app" onClick={onAnyClick}>
      <header>
        <h1>🌲 FlashCarbon 碳權博弈大富翁</h1>
        <div className="me">
          {roomId !== null && (
            <>
              房間 #{roomId.toString()} ·{" "}
              {me ? (
                <>
                  你是 <b>{myNickname ?? short(me)}</b>{" "}
                  <button
                    className="link"
                    onClick={() => {
                      announceAway(roomId);
                      signOut(roomId);
                    }}
                  >
                    登出
                  </button>
                </>
              ) : (
                "觀戰中"
              )}{" "}
              ·{" "}
              <button className="link" onClick={() => goRoom(null)}>
                回大廳
              </button>
            </>
          )}
        </div>
      </header>

      {toast && <div className={`toast ${toast.ok ? "ok" : "bad"}`}>{toast.text}</div>}
      {error && <div className="toast bad">讀取鏈上資料失敗：{error}</div>}

      {!ready ? (
        <p className="center">連線到本機鏈中…請確認已執行 <code>npm run chain</code> 和 <code>npm run deploy</code></p>
      ) : roomId === null ? (
        <Lobby busy={busy} onCreate={createRoom} onEnter={goRoom} />
      ) : !game ? (
        <p className="center">讀取房間中…</p>
      ) : game.status === "None" ? (
        <p className="center">房間不存在。<button onClick={() => goRoom(null)}>回大廳</button></p>
      ) : (
        <>
          {!me && game.status !== "Finished" && (
            <div className="card">
              <SeatForm
                title={game.status === "Lobby" ? "加入這個房間" : "我是這局的玩家：重新連線"}
                submitLabel={game.status === "Lobby" ? "加入 / 重新連線" : "重新連線"}
                busy={busy}
                onSubmit={(n, p) => sitDown(roomId, game, n, p)}
              />
            </div>
          )}
          {game.status === "Lobby" ? (
            <WaitingRoom game={game} roomId={roomId} busy={busy} act={act} />
          ) : (
            <Table game={game} roomId={roomId} busy={busy} act={act} logs={logs} />
          )}
        </>
      )}
      <RulesButton />
    </div>
  );
}

type Act = (label: string, fn: () => Promise<unknown>) => Promise<void>;

function Lobby(props: { busy: boolean; onCreate: (nickname: string, password: string) => void; onEnter: (id: bigint) => void }) {
  const [id, setId] = useState("");
  return (
    <div className="card lobby">
      <h2>大廳</h2>
      <p>
        用「綽號＋密碼」當玩家：同一組綽號密碼在任何分頁、任何電腦都能回到原本的座位，每個房間各自一個帳號。開 2～
        {MAX_PLAYERS} 個分頁、用不同綽號，就能在同一台電腦測試多人。
      </p>
      <SeatForm title="建立新房間（你是房主）" submitLabel="＋ 建立新房間" busy={props.busy} onSubmit={props.onCreate} />
      <h3>進入房間</h3>
      <div className="row">
        <input placeholder="房間編號" value={id} onChange={(e) => setId(e.target.value.replace(/\D/g, ""))} />
        <button disabled={!id} onClick={() => props.onEnter(BigInt(id))}>
          進入
        </button>
        <span className="muted small">進入後可以直接觀戰，要加入或重新連線再輸入綽號密碼</span>
      </div>
    </div>
  );
}

function SeatForm(props: { title: string; submitLabel: string; busy: boolean; onSubmit: (nickname: string, password: string) => void }) {
  const [nickname, setNickname] = useState("");
  const [password, setPassword] = useState("");
  const name = nickname.trim();
  const bytes = new TextEncoder().encode(name).length;
  const valid = bytes > 0 && bytes <= MAX_NICKNAME_BYTES && password.length >= MIN_PASSWORD;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) props.onSubmit(name, password);
      }}
    >
      <h3>{props.title}</h3>
      <div className="row">
        <input placeholder="綽號（所有人看得到）" value={nickname} onChange={(e) => setNickname(e.target.value)} />
        <input
          type="password"
          placeholder={`密碼（至少 ${MIN_PASSWORD} 碼）`}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button type="submit" disabled={props.busy || !valid}>
          {props.submitLabel}
        </button>
      </div>
      <p className="muted small">
        {bytes > MAX_NICKNAME_BYTES
          ? "綽號太長了（中文最多約 8 個字）"
          : "臨時密碼只用來回到這個座位，別人知道就能冒充你，不要用真正的密碼。忘了就只能觀戰。"}
      </p>
    </form>
  );
}

function WaitingRoom({ game, roomId, busy, act }: { game: GameView; roomId: bigint; busy: boolean; act: Act }) {
  const isHost = game.host === myAddress();
  return (
    <div className="card lobby">
      <h2>房間 #{roomId.toString()} · 等待玩家</h2>
      <p>
        把網址分享給其他分頁或同區網的電腦（<code>{location.href}</code>）
      </p>
      <ul>
        {game.players.map((p, i) => (
          <li key={p.address}>
            <span className="dot" style={{ background: PLAYER_COLORS[i] }} /> {playerName(game, p.address)}{" "}
            {p.address === game.host && "👑 房主"}
          </li>
        ))}
      </ul>
      {isHost && (
        <button
          disabled={busy || game.players.length < 2}
          onClick={() => act("開始遊戲", () => send({ ...core, functionName: "startGame", args: [roomId] }))}
        >
          開始遊戲（{game.players.length}/{MAX_PLAYERS} 人）
        </button>
      )}
    </div>
  );
}

function Table(props: { game: GameView; roomId: bigint; busy: boolean; act: Act; logs: { key: string; text: string }[] }) {
  const { game, roomId } = props;
  const [selected, setSelected] = useState<number | null>(null);
  return (
    <div className="table">
      <Board game={game} selected={selected} onSelect={setSelected} />
      <div className="side">
        {game.status === "Finished" ? <ReportCard game={game} roomId={roomId} /> : <Actions {...props} />}
        <Players game={game} />
        <div className="card log">
          <h3>遊戲紀錄</h3>
          {props.logs.map((l) => (
            <div key={l.key}>{l.text}</div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Board({ game, selected, onSelect }: { game: GameView; selected: number | null; onSelect: (t: number) => void }) {
  const cur = game.players[game.currentIdx];
  const left = secondsLeft(game);

  return (
    <div className="board">
      {TILES.map((t) => {
        const owner = game.owners[t.id];
        const ownerIdx = game.players.findIndex((p) => p.address === owner);
        const level = game.levels[t.id];
        const price = landPrice(t, game.prices[t.id]);
        return (
          <div
            key={t.id}
            className={`tile ${t.kind} ${selected === t.id ? "selected" : ""}`}
            style={{ gridRow: t.row + 1, gridColumn: t.col + 1 }}
            onClick={() => onSelect(t.id)}
            title={
              t.kind === "property"
                ? `基礎價 ${t.price}｜地價 ${price}｜目前價值 ${tileValue(price, level)}｜過路費 ${rentOf(price, level)}｜${POOLS[poolOfTile(t.id)].name}`
                : `${t.name}｜${POOLS[poolOfTile(t.id)].name}`
            }
          >
            {t.kind === "property" && <div className="band" style={{ background: GROUPS[t.group].color }} />}
            <div className="tname">
              <small>#{t.id}</small> {t.name}
            </div>
            {t.kind === "property" && (
              <div className="tinfo">
                {ownerIdx >= 0 ? (
                  <span style={{ color: PLAYER_COLORS[ownerIdx] }}>
                    P{ownerIdx + 1} {SPECS[game.specs[t.id]].icon.repeat(level)}
                  </span>
                ) : (
                  <span className="muted">${t.price}</span>
                )}
              </div>
            )}
            <div className="tokens">
              {game.players.map((p, i) =>
                p.position === t.id ? <span key={p.address} className="token" style={{ background: PLAYER_COLORS[i] }}>{i + 1}</span> : null,
              )}
            </div>
          </div>
        );
      })}
      <div className="center-panel">
        <div className="round">
          第 {game.round} / 20 回合 {game.round % 3 === 0 && <span className="pill">🏛️ 議會回合</span>}
        </div>
        {game.status === "Playing" && cur && (
          <>
            <div className="turn" style={{ color: PLAYER_COLORS[game.currentIdx] }}>
              輪到 {playerName(game, cur.address)}
            </div>
            <div className="dice">
              🎲 {cur.die1 || "-"} + {cur.die2 || "-"}
            </div>
            <div className={left < 10 && !game.paused ? "timer warn" : "timer"}>
              {game.paused ? `⏸ 遊戲暫停中（剩 ${left} 秒）` : left > 0 ? `⏱ ${left} 秒` : "⏱ 時間到，等待結算"}
            </div>
          </>
        )}
        {selected !== null && <TileDetail game={game} tile={selected} />}
      </div>
    </div>
  );
}

function TileDetail({ game, tile }: { game: GameView; tile: number }) {
  const t = TILES[tile];
  if (t.kind !== "property") return <div className="detail">#{t.id} {t.name}</div>;
  const level = game.levels[tile];
  const owner = game.owners[tile];
  const has = level > 0;
  const price = landPrice(t, game.prices[tile]);
  const spec = SPECS[game.specs[tile]];
  const out =
    game.specs[tile] === 0 ? `${ECO_YIELD * level} 片碳權` : `${((t.price * COMMERCE_YIELD_PCT) / 100) * level} 松果`;
  return (
    <div className="detail">
      <b>#{t.id} {t.name}</b>（{GROUPS[t.group].name}色系｜{POOLS[poolOfTile(tile)].name}）
      <br />
      地主：{has ? playerName(game, owner) : "無"}｜等級 {level}
      {has && `｜${spec.icon}${spec.name}`}
      {has && `｜原地主 ${playerName(game, game.firstOwners[tile])}（買回 ${game.buybacks[tile]}/${MAX_BUYBACKS}）`}
      <br />
      地價 {price}（基礎價 {t.price}）｜價值 {tileValue(price, level)}｜過路費 {rentOf(price, Math.max(level, 1))}
      {has &&
        (game.buybacks[tile] >= MAX_BUYBACKS
          ? "｜原地主已買回 2 次，這塊地鎖定，高價收購和吸血鬼都不能搶"
          : `｜高價收購價 ${takeoverPrice(price, level)}`)}
      {has && `｜每次擲骰產出 ${out}（同色系 3 塊同特化 ×2）`}
    </div>
  );
}

function Players({ game }: { game: GameView }) {
  return (
    <div className="card players">
      {game.players.map((p, i) => {
        const smoke = Number(p.smoke);
        const cleanMet = p.cleanTurns >= NET_ZERO_CLEAN;
        return (
          <div key={p.address} className={`player ${i === game.currentIdx ? "active" : ""}`}>
            <div>
              <span className="dot" style={{ background: PLAYER_COLORS[i] }} /> <b>{playerName(game, p.address)}</b>
              {p.away && <span className="pill">🤖 BOT</span>}
            </div>
            <div title="松果／資本家勝利門檻（松果達到門檻立刻獲勝）">
              🌰 {p.chips.toLocaleString("en-US")}/{WIN_CHIPS.toLocaleString("en-US")}
            </div>
            <div>🍃 {p.carbon.toString()}</div>
            <div title="淨零進度（銷毀碳權中超過抵銷黑煙的片數 = 治理聲譽 veCarbon）／淨零勝利門檻">
              🌱 {p.retired.toString()}/{WIN_RETIRED.toString()}
            </div>
            <div
              className={cleanMet ? "met" : undefined}
              title={`最近 ${NET_ZERO_WINDOW} 個自己的回合中，回合結束時 0 黑煙的回合數（目前 ${p.cleanTurns}/${NET_ZERO_WINDOW}）。淨零勝利要其中 ${NET_ZERO_CLEAN} 回合乾淨，而且結算當下 0 黑煙`}
            >
              🧼 {cleanMet ? `乾淨回合 ${p.cleanTurns} ✅` : `乾淨回合 ${p.cleanTurns}，還差 ${NET_ZERO_CLEAN - p.cleanTurns}`}
            </div>
            <div title="下次擲骰前的保護區產出">
              ⛏️ {p.yieldCarbon > 0n ? `🍃${p.yieldCarbon}` : ""}
              {p.yieldChips > 0n ? `🌰${p.yieldChips}` : ""}
              {p.yieldCarbon === 0n && p.yieldChips === 0n ? "-" : ""}
            </div>
            {p.levyTurnsLeft > 0 && <div title="全面碳稅還要繳的回合數">🧾 碳稅 {p.levyTurnsLeft}</div>}
            <div className="smoke" title="黑煙值，超過 100 會被鎖定">
              <div className="bar" style={{ width: `${Math.min(100, smoke)}%`, background: smoke > 100 ? "#d00" : "#666" }} />
              <span>💨 {smoke}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Actions({ game, roomId, busy, act }: { game: GameView; roomId: bigint; busy: boolean; act: Act }) {
  const me = game.players.find((p) => p.address === myAddress());
  const myTurn = game.players[game.currentIdx]?.address === myAddress();
  const [amount, setAmount] = useState("1");
  const [borrow, setBorrow] = useState("5000");
  const [slots, setSlots] = useState<{ skill: number; target: number }[]>([{ skill: 0, target: 1 }]);
  const [spec, setSpec] = useState(0);
  // 升級送出後到下次輪詢更新前，鏈上的 upgraded 還是舊的，先在前端記住這回合已升級
  const [upgradeSentTurn, setUpgradeSentTurn] = useState<string | null>(null);
  const left = secondsLeft(game);
  const canAct = myTurn && !game.paused && left > 0;

  if (!me) return <div className="card">你在觀戰中（不是這個房間的玩家）。</div>;

  const here = TILES[me.position];
  const hereOwner = game.owners[me.position];
  const herePrice = landPrice(here, game.prices[me.position]);
  const locked = me.smoke > SMOKE_LOCK;
  // 空地直接用基礎價買下
  const canBuy = canAct && game.rolled && here.kind === "property" && game.levels[me.position] === 0;
  // 別人的地：付完過路費後可以用目前價值（含升級）× 120% 收購；原地主買回滿 2 次就不能再收購
  const othersLand = here.kind === "property" && game.levels[me.position] > 0 && hereOwner !== myAddress();
  const buybackFull = game.buybacks[me.position] >= MAX_BUYBACKS;
  const canTakeover = canAct && game.rolled && othersLand && !buybackFull && !locked;
  const turnKey = `${game.round}:${game.currentIdx}`;
  const upgradedThisTurn = game.upgraded || upgradeSentTurn === turnKey;
  const canUpgrade =
    canAct && game.rolled && !upgradedThisTurn && hereOwner === myAddress() && game.levels[me.position] < 3;
  const c = (fn: string, args: unknown[]) => () => send({ ...core, functionName: fn as never, args: args as never });
  const n = BigInt(amount || "0");
  const myPool = poolOfTile(me.position);
  const buyQ = quoteBuy(game.pools[myPool], n);
  const sellQ = quoteSell(game.pools[myPool], n);
  const retirePreview = retireCounted(me.smoke, n);
  const borrowN = BigInt(borrow || "0");

  return (
    <div className="card actions">
      <h3>{myTurn ? "👉 輪到你了" : "等待其他玩家…（仍可交易碳權、投票）"}</h3>
      {me.away && (
        <div className="toast bad">
          你被標為離線，輪到你時 {AWAY_TIMEOUT} 秒後會由 BOT 代打。{" "}
          <button disabled={busy} onClick={() => act("回到遊戲", c("checkIn", [roomId]))}>
            👋 我回來了
          </button>
        </div>
      )}
      {canAct && !me.away && !game.acted && left <= IDLE_WARNING && (
        <div className="toast bad">再 {left} 秒沒有操作，就會被標為離線並跳過！</div>
      )}
      {game.host === myAddress() && (
        <div className="row">
          {game.paused ? (
            <button onClick={() => act("繼續遊戲", c("resumeGame", [roomId]))} disabled={busy}>
              ▶ 繼續
            </button>
          ) : (
            <button className="secondary" onClick={() => act("暫停遊戲", c("pauseGame", [roomId]))} disabled={busy}>
              ⏸ 暫停
            </button>
          )}
          <button
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (confirm("確定要提前結束遊戲嗎？\n不判勝負，只列出目前的資產總覽，結束後不能再繼續。"))
                act("提前結束", c("endGame", [roomId]));
            }}
          >
            🏁 提前結束
          </button>
          <span className="muted small">房主專用：暫停時回合計時停住，大家都不能行動（議會投票除外）；提前結束不判勝負</span>
        </div>
      )}
      {game.paused && <div className="toast bad">⏸ 遊戲暫停中，等房主按「▶ 繼續」。議會仍可投票。</div>}
      {/* 暫停中整區按鈕 disable；議會投票不受影響，放在外面 */}
      <fieldset className="plain" disabled={game.paused}>
        {locked && (
          <div className="toast bad">黑煙超過 {SMOKE_LOCK.toString()}，擲骰和技能組合技被鎖定！買入碳權並銷毀、用碳權閃電貸自救，或直接結束回合。</div>
        )}

        <div className="row">
          <button disabled={busy || !canAct || game.rolled || locked} onClick={() => act("擲骰", c("rollDice", [roomId]))}>
            🎲 擲骰
          </button>
          <span className="muted small">每次擲骰排放燃料黑煙 +{FUEL_SMOKE.toString()}</span>
        </div>
        <div className="row">
          <select value={spec} onChange={(e) => setSpec(+e.target.value)} title={SPECS[spec].desc}>
            {SPECS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.icon} {x.name}
              </option>
            ))}
          </select>
          {othersLand ? (
            <button
              disabled={busy || !canTakeover}
              title="付目前價值（地價加升級）120% 給地主，地主不能拒絕，不排黑煙；等級與特化維持原本的，地價漲 120%"
              onClick={() => act("高價收購", c("takeoverTile", [roomId]))}
            >
              {buybackFull
                ? "原地主已買回 2 次，不能再收購"
                : `🤝 高價收購「${here.name}」$${takeoverPrice(herePrice, game.levels[me.position])}${game.firstOwners[me.position] === myAddress() ? "（買回）" : ""}`}
            </button>
          ) : (
            <button disabled={busy || !canBuy} onClick={() => act("買地", c("buyTile", [roomId, spec]))}>
              🏗️ 買下「{here.name}」{here.kind === "property" ? ` $${here.price}` : ""}
            </button>
          )}
          {here.kind === "property" && (
            <button
              disabled={busy || !canUpgrade}
              onClick={() =>
                act("升級", async () => {
                  await c("upgradeTile", [roomId])();
                  setUpgradeSentTurn(turnKey);
                })
              }
            >
              {game.levels[me.position] >= 3
                ? "已達最高等級"
                : upgradedThisTurn
                  ? "本回合已升級"
                  : `升級 $${Math.floor(tileValue(herePrice, game.levels[me.position]) / 2)}`}
            </button>
          )}
          <button disabled={busy || !canAct || (!game.rolled && !locked)} onClick={() => act("結束回合", c("endTurn", [roomId]))}>
            結束回合
          </button>
        </div>

        <details open={myTurn}>
          <summary>⚡ 閃電貸精靈：借錢 + 技能組合（同一筆交易，還不出來就全部回滾）</summary>
          <div className="row">
            借款
            <input value={borrow} onChange={(e) => setBorrow(e.target.value.replace(/\D/g, ""))} />
            <span className="muted">
              利息 {FLASH_RATE.toString()}%（集齊同色系 {FLASH_RATE_GROUP.toString()}%），上限 {fmt(FLASH_MAX_BORROW)}
            </span>
          </div>
          {slots.map((s, i) => {
            // 這個技能槽能合法選的地（照前面技能做完之後的棋盤），排在選單最前面
            const valid = SKILLS[s.skill].needsTarget ? validTargets(game, me.address, borrowN, slots, i, s.skill) : [];
            const others = TILES.filter((t) => t.kind === "property" && !valid.includes(t.id));
            const label = (id: number) =>
              `#${id} ${TILES[id].name}${game.levels[id] ? `（${playerName(game, game.owners[id])} Lv${game.levels[id]}）` : "（空地）"}` +
              (s.skill === 0 && game.buybacks[id] >= MAX_BUYBACKS ? "🔒買回已滿" : "");
            const pickSkill = (skill: number) => {
              const v = validTargets(game, me.address, borrowN, slots, i, skill);
              setSlots(slots.map((x, j) => (j === i ? { skill, target: v[0] ?? x.target } : x)));
            };
            return (
              <div className="row" key={i}>
                <select value={s.skill} onChange={(e) => pickSkill(+e.target.value)}>
                  {SKILLS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name}
                    </option>
                  ))}
                </select>
                {SKILLS[s.skill].needsTarget && (
                  <select value={s.target} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, target: +e.target.value } : x)))}>
                    {valid.length > 0 && (
                      <optgroup label="✅ 可以選">
                        {valid.map((id) => (
                          <option key={id} value={id}>
                            {label(id)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="目前不合法">
                      {others.map((t) => (
                        <option key={t.id} value={t.id}>
                          {label(t.id)}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                )}
                {SKILLS[s.skill].needsTarget && valid.length === 0 && (
                  <span className="muted small">
                    {s.skill === 0 ? "場上沒有別人的地可以搶（買回滿 2 次的地已鎖定）" : `你沒有 ${RUG_PULL.minLevel} 級以上的地可以拆`}
                  </span>
                )}
                <button className="link" onClick={() => setSlots(slots.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </div>
            );
          })}
          <div className="muted small">{slots.map((s) => SKILLS[s.skill].desc).join("；")}</div>
          <FlashComboPreview game={game} me={me} borrow={BigInt(borrow || "0")} slots={slots} />
          <div className="row">
            {slots.length < 3 && (
              <button
                className="secondary"
                onClick={() =>
                  setSlots([...slots, { skill: 0, target: validTargets(game, me.address, borrowN, slots, slots.length, 0)[0] ?? 1 }])
                }
              >
                ＋ 技能槽
              </button>
            )}
            <button
              disabled={busy || !canAct || locked}
              onClick={() =>
                act(
                  "閃電貸組合技",
                  c("flashCombo", [roomId, BigInt(borrow || "0"), slots.map((s) => ({ skill: s.skill, target: s.target }))]),
                )
              }
            >
              ⚡ 發動
            </button>
          </div>
        </details>

        <details open>
          <summary>
            {POOLS[myPool].icon} 碳權交易所：你在{POOLS[myPool].name}這半邊（現價約 {poolPrice(game.pools[myPool])}）
          </summary>
          <div className="muted small">
            {POOLS.map((x) => `${x.icon}${x.name} ${poolPrice(game.pools[x.id])}（${game.pools[x.id].carbon} 片 / ${game.pools[x.id].chips} 松果）`).join("｜")}
          </div>
          <div className="row">
            數量
            <input value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
            <button disabled={busy || buyQ === undefined} onClick={() => act("買入碳權", c("buyCarbon", [roomId, n, maxIn(buyQ!)]))}>
              買入{buyQ !== undefined ? `（約 ${buyQ}）` : ""}
            </button>
            <button disabled={busy || sellQ === undefined} onClick={() => act("賣出碳權", c("sellCarbon", [roomId, n, minOut(sellQ!)]))}>
              賣出{sellQ !== undefined ? `（約 ${sellQ}）` : ""}
            </button>
            <button
              disabled={busy || n === 0n}
              title={`前 ${retirePreview.offset} 片抵銷黑煙，${retirePreview.counted} 片算淨零進度`}
              onClick={() => act("銷毀碳權", c("retireCarbon", [roomId, n]))}
            >
              🌱 永久銷毀 Retire（進度 +{retirePreview.counted.toString()}）
            </button>
          </div>
          <div className="muted small">
            只能在你所在半邊棋盤的交易所買賣（第 0～11 格森林、12～23 格城市）。買越多越貴、賣越多越便宜；手續費 1% 留在池子裡。送出時容許 2% 滑點。銷毀每片抵 {SMOKE_CUT.toString()} 黑煙，沒有補貼；要先抵掉身上的黑煙，多出來的片數才算淨零進度。
          </div>
        </details>

        <CarbonFlashPanel game={game} me={me} roomId={roomId} busy={busy} act={act} />
      </fieldset>

      <Council game={game} roomId={roomId} busy={busy} act={act} />
    </div>
  );
}

/// 技能閃電貸的盈虧預覽：照合約的順序模擬每個技能，算出還款後的松果和黑煙
function FlashComboPreview({ game, me, borrow, slots }: { game: GameView; me: PlayerView; borrow: bigint; slots: SkillSlot[] }) {
  const pv = previewFlashCombo(game, me.address, borrow, slots);
  const pool = poolOfTile(me.position);
  const sellAll = quoteSell(game.pools[pool], me.carbon);
  const signed = (x: bigint) => (x >= 0n ? `+${fmt(x)}` : `−${fmt(-x)}`);

  return (
    <div className={`preview ${pv.ok ? "ok" : "bad"}`}>
      <div>
        <b>預估結果</b>（照合約順序模擬，送出前狀態變了會不同）
      </div>
      <div>
        借款 {fmt(borrow)}
        {pv.borrowSmoke > 0n && `，黑煙 +${pv.borrowSmoke}`}
      </div>
      {pv.steps.map((s, i) => (
        <div key={i}>
          {["①", "②", "③"][i]} {SKILLS[slots[i].skill].name} {s.rich ? `→ 首富 ${playerName(game, s.rich)}` : s.label}：松果 {signed(s.chips)}，黑煙 +{s.smoke.toString()}
          {s.shield && "（護盾減半）"}
        </div>
      ))}
      <div>
        利息 {fmt(pv.interest)}（{pv.rate.toString()}%）→ 要還 {fmt(pv.due)}
        {!pv.error && `；技能做完後手上 ${fmt(pv.beforeRepay)}（含借來的 ${fmt(borrow)}）`}
      </div>
      {pv.error ? (
        <div className="verdict">❌ 會失敗：{pv.error}</div>
      ) : pv.ok ? (
        <div className="verdict">
          ✅ 夠還：還款後松果 {fmt(me.chips)} → {fmt(pv.after)}（{signed(pv.after - me.chips)}）
        </div>
      ) : (
        <div className="verdict">❌ 還差 {fmt(pv.short)} 松果，送出會整筆回滾（RepayFailed）</div>
      )}
      <div>
        黑煙 {pv.smokeBefore.toString()} → {pv.smokeAfter.toString()}
        {pv.smokeAfter > SMOKE_LOCK && `（超過 ${SMOKE_LOCK}，之後會被碳債鎖定）`}
      </div>
      {sellAll !== undefined && (
        <div className="muted">
          參考：手上 {me.carbon.toString()} 片碳權在{POOLS[pool].name}全部賣掉約 {fmt(sellAll)} 松果（要先另外賣，閃電貸裡不能賣）
        </div>
      )}
    </div>
  );
}

const poolPrice = (pool: PoolView) => (pool.carbon > 0n ? (Number(pool.chips) / Number(pool.carbon)).toFixed(1) : "-");

const CARBON_OPS = ["買入", "賣出"];

/// 碳權閃電貸：從某個池子借松果，同一筆交易內在兩個交易所之間買賣碳權再還清。
/// 用途是跨池價差套利；結束時碳權數量要跟開始時一樣（買進和賣出的片數相同）。
/// 不用等自己的回合、碳債鎖定時也能用；每人每回合 1 次；手續費 2%、借款時黑煙 +20。
function CarbonFlashPanel({ game, me, roomId, busy, act }: { game: GameView; me: PlayerView; roomId: bigint; busy: boolean; act: Act }) {
  const cheap = Number(game.pools[0].chips * game.pools[1].carbon > game.pools[1].chips * game.pools[0].carbon);
  const [borrowPool, setBorrowPool] = useState(0);
  const [borrow, setBorrow] = useState("500");
  const [steps, setSteps] = useState<{ op: number; pool: number; amount: string }[]>([
    { op: 0, pool: 0, amount: "2" },
    { op: 1, pool: 1, amount: "2" },
  ]);

  /// 一鍵填入：便宜的池子買 n 片、貴的池子賣 n 片，n 取利潤最高的（沒有賺頭就填 1 片讓你看預估）。
  /// 借款 = 買入成本 − 自己手上的松果，只借不夠的部分，手續費比較少；
  /// 自己的松果就付得起時填 1（合約不接受借 0）
  function autofill() {
    const dear = 1 - cheap;
    const borrowFor = (cost: bigint) => (cost > me.chips ? cost - me.chips : 1n);
    const feeOf = (x: bigint) => (x * 2n - 1n) / 100n + 1n;
    let best = { n: 1n, profit: -1n << 62n, borrow: 1n };
    for (let n = 1n; n < game.pools[cheap].carbon && n <= 20n; n++) {
      const cost = quoteBuy(game.pools[cheap], n);
      const gain = quoteSell(game.pools[dear], n);
      if (cost === undefined || gain === undefined) break;
      const borrow = borrowFor(cost);
      const profit = gain - cost - feeOf(borrow);
      if (profit > best.profit) best = { n, profit, borrow };
    }
    setBorrowPool(cheap);
    setBorrow(String(best.borrow));
    setSteps([
      { op: 0, pool: cheap, amount: String(best.n) },
      { op: 1, pool: dear, amount: String(best.n) },
    ]);
  }
  const samePrice = game.pools[0].chips * game.pools[1].carbon === game.pools[1].chips * game.pools[0].carbon;

  // 依序模擬每一步（和合約同樣的算法），算出滑點上限與預估結果
  const b = BigInt(borrow || "0");
  const pools: PoolView[] = game.pools.map((p) => ({ ...p }));
  let delta = 0n;
  let net = 0n;
  let problem = "";
  const actions = steps.map((s) => {
    const n = BigInt(s.amount || "0");
    if (n === 0n) problem ||= "數量不能是 0";
    const pl = pools[s.pool];
    if (s.op === 0) {
      const q = quoteBuy(pl, n);
      if (q === undefined) {
        problem ||= `${POOLS[s.pool].name}的碳權不夠買`;
        return { op: 0, pool: s.pool, amount: n, limit: 0n };
      }
      pl.carbon -= n;
      pl.chips += q;
      delta -= q;
      net += n;
      return { op: 0, pool: s.pool, amount: n, limit: maxIn(q) };
    }
    const q = quoteSell(pl, n) ?? 0n;
    pl.carbon += n;
    pl.chips -= q;
    delta += q;
    net -= n;
    return { op: 1, pool: s.pool, amount: n, limit: minOut(q) };
  });
  const fee = b === 0n ? 0n : (b * 2n - 1n) / 100n + 1n;
  if (b === 0n) problem ||= "借款不能是 0";
  if (b > game.pools[borrowPool].chips) problem ||= `借款不能超過${POOLS[borrowPool].name}的松果存量 ${game.pools[borrowPool].chips}`;
  if (net !== 0n) problem ||= "買進和賣出的片數要一樣（結束時碳權數量不能變）";
  const profit = delta - fee;

  return (
    <details open>
      <summary>💧 碳權閃電貸：跨池套利（任何時候都能用，每回合 1 次）</summary>
      <div className="muted small">
        {samePrice
          ? "兩個交易所價格一樣，現在沒有套利空間。"
          : `${POOLS[cheap].icon}${POOLS[cheap].name}比較便宜（${poolPrice(game.pools[cheap])} 對 ${poolPrice(game.pools[1 - cheap])}）。便宜的池子買、貴的池子賣；價差要蓋過手續費（約 4%）和買賣本身推動的價格（城市池很淺，買 1 片就動約 7%）才有賺頭。`}
      </div>
      <div className="row">
        向
        <select value={borrowPool} onChange={(e) => setBorrowPool(+e.target.value)}>
          {POOLS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.icon} {x.name}
            </option>
          ))}
        </select>
        借
        <input value={borrow} onChange={(e) => setBorrow(e.target.value.replace(/\D/g, ""))} />
        <span className="muted">
          手續費 {CARBON_FLASH_FEE.toString()}% 回到借款的池子；借款時黑煙 +{SMOKE_PER_FLASH.toString()}
        </span>
        <button className="secondary" onClick={autofill}>
          一鍵填入：最佳低買高賣
        </button>
      </div>
      {steps.map((s, i) => (
        <div className="row" key={i}>
          <select value={s.op} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, op: +e.target.value } : x)))}>
            {CARBON_OPS.map((name, k) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
          <select value={s.pool} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, pool: +e.target.value } : x)))}>
            {POOLS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.icon} {x.name}
              </option>
            ))}
          </select>
          <input
            value={s.amount}
            onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, amount: e.target.value.replace(/\D/g, "") } : x)))}
          />
          片
          <button className="link" onClick={() => setSteps(steps.filter((_, j) => j !== i))}>
            ✕
          </button>
        </div>
      ))}
      <div className="muted small">
        {problem
          ? `⚠️ ${problem}`
          : `預估：松果 ${profit >= 0n ? "+" : ""}${profit}（含手續費 ${fee}），黑煙 ${me.smoke} → ${me.smoke + 20n}。${profit < 0n ? "這樣做會虧錢。" : ""}`}
      </div>
      <div className="row">
        {steps.length < 4 && (
          <button className="secondary" onClick={() => setSteps([...steps, { op: 0, pool: 0, amount: "1" }])}>
            ＋ 步驟
          </button>
        )}
        <button
          disabled={busy || game.carbonFlashUsed || problem !== "" || steps.length === 0}
          onClick={() =>
            act("碳權閃電貸", () => send({ ...core, functionName: "carbonFlash", args: [roomId, borrowPool, b, actions] }))
          }
        >
          {game.carbonFlashUsed ? "這回合已用過" : "💧 發動"}
        </button>
      </div>
    </details>
  );
}

function Council({ game, roomId, busy, act }: { game: GameView; roomId: bigint; busy: boolean; act: Act }) {
  const me = game.players.find((p) => p.address === myAddress())!;
  const power = 1n + me.retired;
  const d = (fn: string, args: unknown[]) => () => send({ ...dao, functionName: fn as never, args: args as never });
  const isCouncil = game.round % 3 === 0;
  const bots = game.players.filter((p) => p.away).length;
  const nextCouncil = Math.ceil(game.round / 3) * 3 || 3;

  return (
    <details open={isCouncil || !!game.pending}>
      <summary>🏛️ 森林議會 DAO（你的投票權重：{power.toString()} = 1 + 淨零進度）</summary>
      {game.pending && (
        <div className="row">
          第 {game.pending.round} 回合的提案「{BILLS[game.pending.bill]}」投票結束：贊成 {game.pending.yes.toString()} / 反對{" "}
          {game.pending.no.toString()}
          <button disabled={busy} onClick={() => act("執行法案", d("execute", [game.pending!.id]))}>
            執行結果
          </button>
        </div>
      )}
      {!isCouncil ? (
        <div className="muted">下一次議會在第 {nextCouncil} 回合開放。</div>
      ) : !game.current ? (
        <div className="row">
          提出法案：
          {BILLS.map((b, i) => (
            <button key={i} disabled={busy} onClick={() => act("提案", d("propose", [roomId, i]))}>
              {b}
            </button>
          ))}
        </div>
      ) : (
        <div className="row">
          表決中「{BILLS[game.current.bill]}」：贊成 {game.current.yes.toString()} / 反對 {game.current.no.toString()}
          {game.current.iVoted ? (
            <span className="muted">（你已投票）</span>
          ) : (
            <>
              <button disabled={busy} onClick={() => act("投贊成", d("vote", [game.current!.id, true]))}>
                👍 贊成
              </button>
              <button disabled={busy} onClick={() => act("投反對", d("vote", [game.current!.id, false]))}>
                👎 反對
              </button>
            </>
          )}
          <span className="muted small">所有玩家完成這一輪後，議會結果會自動執行</span>
          {bots > 0 && <span className="muted small">（{bots} 位 BOT 還沒投的票，結算時算贊成）</span>}
        </div>
      )}
    </details>
  );
}

/// 結束時每個人的資產（照入座順序，不排名）
function AssetTable({ game }: { game: GameView }) {
  return (
    <table className="assets">
      <thead>
        <tr>
          <th>玩家</th>
          <th>松果</th>
          <th>保護區</th>
          <th>碳權</th>
          <th>黑煙</th>
          <th>淨零進度</th>
        </tr>
      </thead>
      <tbody>
        {game.players.map((p, i) => {
          const tiles = TILES.filter((t) => game.owners[t.id] === p.address);
          const value = tiles.reduce((s, t) => s + tileValue(landPrice(t, game.prices[t.id]), game.levels[t.id]), 0);
          return (
            <tr key={p.address}>
              <td>
                <span className="dot" style={{ background: PLAYER_COLORS[i] }} /> {playerName(game, p.address)}
              </td>
              <td>{p.chips.toString()}</td>
              <td title="地價加上升級的目前價值">{tiles.length} 塊（價值 {value}）</td>
              <td>{p.carbon.toString()} 片</td>
              <td>{p.smoke.toString()}</td>
              <td>{p.retired.toString()} 片</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ReportCard({ game, roomId }: { game: GameView; roomId: bigint }) {
  const totalRetired = game.players.reduce((s, p) => s + p.retired, 0n);
  const totalSmoke = game.players.reduce((s, p) => s + p.smoke, 0n);
  return (
    <div className="card report">
      {game.winType === ENDED_EARLY || game.winType === ALL_AWAY ? (
        <>
          <h2>🏁 提前結束</h2>
          <p>{game.winType === ENDED_EARLY ? "房主提前結束了遊戲" : "所有玩家都離線，遊戲自動結束"}，這局不判勝負。</p>
        </>
      ) : (
        <>
          <h2>🏆 {playerName(game, game.winner)} 獲勝！</h2>
          <p>{WIN_TYPES[game.winType]}</p>
        </>
      )}
      <h3>資產總覽</h3>
      <AssetTable game={game} />
      <h3>賽後學習報告卡</h3>
      <ul>
        <li>你在這台裝置上觸發的閃電貸「原子性回滾」：{readRollbacks(roomId)} 次 —— 回滾的交易不會留下任何鏈上狀態，就像從沒發生過。</li>
        <li>全場淨零進度（不含抵銷黑煙的碳權）：{totalRetired.toString()} 片；全場剩餘黑煙：{totalSmoke.toString()}</li>
        <li>
          反思：本局的碳權除了開局注入交易所的一批，只能由「生態地主」產出，而每次擲骰都會排煙，商業地主要買碳權來抵銷 —— 真實碳市場也有類似爭議：碳權的產生是否真的對應減排？還是只是讓排放者花錢買心安（漂綠）？
        </li>
      </ul>
    </div>
  );
}
