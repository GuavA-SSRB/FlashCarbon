import { LanguageButton } from "./LanguageButton";
import { tr, useLanguage, LocalizedError } from "./i18n";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import type { Address } from "viem";
import { Actions } from "./Actions";
import { Board } from "./GameBoard";
import { PLAYER_COLORS } from "./board";
import {
  accountOf,
  checkChain,
  core,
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
import { Icon } from "./icons";
import { Players } from "./Players";
import { ReportCard } from "./Report";
import { RulesButton } from "./RulesModal";
import { Log } from "./Log";
import { readRollbacks, rollbackKey, type Act, type ActResult, type PoolPlan, type Replay, type Stage, type TilePick } from "./ui";
import { MAX_PLAYERS, playerName, short, STATUS, useGame, type GameView, type LogLine } from "./useGame";

function readHashRoom(): bigint | null {
  const m = location.hash.match(/room=(\d+)/);
  return m ? BigInt(m[1]) : null;
}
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
  const language = useLanguage();
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = tr("FlashCarbon 碳權博弈大富翁", "FlashCarbon");
  }, [language]);
  const [roomId, setRoomId] = useState<bigint | null>(readHashRoom());
  const [me, setMe] = useState<Address | undefined>(() => seatFor(readHashRoom()));
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: () => string } | null>(null);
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
    // 標題列的登出、回大廳和語言切換都不算遊戲操作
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
      .catch((e) => setToast({ ok: false, text: () => tr("連不到本機鏈 (Anvil)：{0}", "Cannot connect to the local chain (Anvil): {0}", e.message) }));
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
  async function act(label: () => string, fn: () => Promise<unknown>): Promise<ActResult> {
    if (sending.current) return { ok: false, error: "Busy" };
    sending.current = true;
    setBusy(true);
    setToast(null);
    try {
      await enqueue(fn);
      setToast({ ok: true, text: () => tr("{0} 成功", "{0} — success", label()) });
      return { ok: true };
    } catch (e) {
      const { name } = explainError(e);
      if (name === "RepayFailed" && roomId !== null) {
        // 回滾的交易不會留下任何鏈上狀態，所以只能在前端記錄
        try {
          localStorage.setItem(rollbackKey(roomId), String(readRollbacks(roomId) + 1));
        } catch {
          /* 無法存也沒關係 */
        }
      }
      setToast({ ok: false, text: () => explainError(e).text });
      return { ok: false, error: name };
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
    await act(() => tr("建立房間", "Create room"), async () => {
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
    await act(() => seated ? tr("重新連線", "Reconnect") : tr("加入房間", "Join room"), async () => {
      if (!seated) {
        if (game.status !== "Lobby") {
          const known = game.players.some((p) => p.nickname === nickname);
          throw new LocalizedError(() => known ? tr("密碼不對", "Incorrect password") : tr("遊戲已經開始，這個房間沒有這個綽號", "The game has started and this nickname has no seat here."));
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
        <h1>
          <Icon name="carbon" size={26} /> {tr("FlashCarbon 碳權博弈大富翁", "FlashCarbon")}
        </h1>
        {roomId !== null && (
          <div className="me">
            <span className="chip">{tr("房間 {0}", "Room {0}", roomId.toString())}</span>
            <span className="chip">
              {me ? (
                <>
                  {tr("你是", "Playing as")} <b>{myNickname ?? short(me)}</b>
                  <button
                    className="link"
                    onClick={() => {
                      announceAway(roomId);
                      signOut(roomId);
                    }}
                  >
                    {tr("登出", "Sign out")}
                  </button>
                </>
              ) : (
                tr("觀戰中", "Spectating")
              )}
            </span>
            <button className="link" onClick={() => goRoom(null)}>
              {tr("回大廳", "Lobby")}
            </button>
          </div>
        )}
        <LanguageButton />
      </header>

      {toast && <div className={`toast ${toast.ok ? "ok" : "bad"}`}>{toast.text()}</div>}
      {error && <div className="toast bad">{tr("讀取鏈上資料失敗：{0}", "Could not read game data: {0}", error)}</div>}

      {!ready ? (
        <p className="center">{tr("連線到本機鏈中…請確認已執行", "Connecting to the local chain… Make sure you have run")} <code>npm run chain</code> {tr("和", "and")} <code>npm run deploy</code></p>
      ) : roomId === null ? (
        <Lobby busy={busy} onCreate={createRoom} onEnter={goRoom} />
      ) : !game ? (
        <p className="center">{tr("讀取房間中…", "Loading room…")}</p>
      ) : game.status === "None" ? (
        <p className="center">{tr("房間不存在。", "Room not found.")}<button onClick={() => goRoom(null)}>{tr("回大廳", "Lobby")}</button></p>
      ) : (
        <>
          {!me && game.status !== "Finished" && (
            <div className="card">
              <SeatForm
                title={game.status === "Lobby" ? tr("加入這個房間", "Join this room") : tr("我是這局的玩家：重新連線", "Return to your seat")}
                submitLabel={game.status === "Lobby" ? tr("加入 / 重新連線", "Join / Reconnect") : tr("重新連線", "Reconnect")}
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

function Lobby(props: { busy: boolean; onCreate: (nickname: string, password: string) => void; onEnter: (id: bigint) => void }) {
  const [id, setId] = useState("");
  return (
    <div className="lobby">
      <div className="lobby-hero">
        <h2>{tr("開一桌碳權大富翁", "Play the carbon market")}</h2>
        <p>
          {tr("用「綽號＋密碼」當玩家：同一組綽號密碼在任何分頁、任何電腦都能回到原本的座位，每個房間各自一個帳號。開 2～ {0} 個分頁、用不同綽號，就能在同一台電腦測試多人。", "Use the same nickname and password to return to your seat from any tab or computer. Each room has separate accounts. To play on one computer, open 2–{0} tabs and choose a different nickname in each.", MAX_PLAYERS)}
        </p>
      </div>
      <div className="lobby-grid">
        <div className="card">
          <SeatForm title={tr("建立新房間", "Create a room")} note={tr("你會是房主，負責按開始。", "As host, you start the game.")} submitLabel={tr("建立房間", "Create room")} busy={props.busy} onSubmit={props.onCreate} />
        </div>
        <div className="card">
          <h3>{tr("進入房間", "Enter a room")}</h3>
          <p className="muted small">{tr("進入後可以直接觀戰，要加入或重新連線再輸入綽號密碼。", "Enter to watch. You can then sign in to join or reconnect.")}</p>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (id) props.onEnter(BigInt(id));
            }}
          >
            <input placeholder={tr("房間編號", "Room number")} inputMode="numeric" value={id} onChange={(e) => setId(e.target.value.replace(/\D/g, ""))} />
            <button type="submit" disabled={!id}>
              {tr("進入", "Enter")}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

function SeatForm(props: {
  title: string;
  note?: string;
  submitLabel: string;
  busy: boolean;
  onSubmit: (nickname: string, password: string) => void;
}) {
  const [nickname, setNickname] = useState("");
  const [password, setPassword] = useState("");
  const name = nickname.trim();
  const bytes = new TextEncoder().encode(name).length;
  const valid = bytes > 0 && bytes <= MAX_NICKNAME_BYTES && password.length >= MIN_PASSWORD;
  return (
    <form
      className="seat-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) props.onSubmit(name, password);
      }}
    >
      <h3>{props.title}</h3>
      {props.note && <p className="muted small">{props.note}</p>}
      <div className="row">
        <input placeholder={tr("綽號（所有人看得到）", "Public nickname")} value={nickname} onChange={(e) => setNickname(e.target.value)} />
        <input
          type="password"
          placeholder={tr("密碼（至少 {0} 碼）", "Password ({0}+ characters)", MIN_PASSWORD)}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button type="submit" disabled={props.busy || !valid}>
          {props.submitLabel}
        </button>
      </div>
      <p className={bytes > MAX_NICKNAME_BYTES ? "small warn-text" : "muted small"}>
        {bytes > MAX_NICKNAME_BYTES
          ? tr("綽號太長了（中文最多約 8 個字）", "Nickname too long (24 bytes maximum).")
          : tr("臨時密碼只用來回到這個座位，別人知道就能冒充你，不要用真正的密碼。忘了就只能觀戰。", "Choose a temporary password just for this seat. Anyone who knows it can play as you. Avoid reusing a real password. If you forget it, you can only watch.")}
      </p>
    </form>
  );
}

function WaitingRoom({ game, roomId, busy, act }: { game: GameView; roomId: bigint; busy: boolean; act: Act }) {
  const isHost = game.host === myAddress();
  return (
    <div className="card waiting">
      <h2>{tr("房間 {0}，等玩家入座", "Room {0} · Waiting for players", roomId.toString())}</h2>
      <p className="small">
        {tr("把網址分享給其他分頁或同區網的電腦：", "Share this link with other tabs or devices on your network:")}<code>{location.href}</code>
      </p>
      <ol className="seats">
        {Array.from({ length: MAX_PLAYERS }, (_, i) => {
          const p = game.players[i];
          return (
            <li key={i} className={p ? "taken" : undefined} style={{ "--pc": PLAYER_COLORS[i] } as CSSProperties}>
              <span className="p-token">{i + 1}</span>
              {p ? (
                <>
                  <span className="seat-name" title={playerName(game, p.address)}>
                    {playerName(game, p.address)}
                  </span>
                  {p.address === game.host && <Icon name="crown" size={15} className="i-host" title={tr("房主", "Host")} />}
                </>
              ) : (
                <span className="muted">{tr("空位", "Open")}</span>
              )}
            </li>
          );
        })}
      </ol>
      {isHost ? (
        <button
          className="primary"
          disabled={busy || game.players.length < 2}
          onClick={() => act(() => tr("開始遊戲", "Start game"), () => send({ ...core, functionName: "startGame", args: [roomId] }))}
        >
          {tr("開始遊戲（{0}/{1} 人）", "Start game ({0}/{1} players)", game.players.length, MAX_PLAYERS)}
        </button>
      ) : (
        <p className="muted">{tr("等房主按開始。", "Waiting for the host to start.")}</p>
      )}
    </div>
  );
}

function Table(props: { game: GameView; roomId: bigint; busy: boolean; act: Act; logs: LogLine[] }) {
  const { game, roomId, logs } = props;
  const [selected, setSelected] = useState<number | null>(null);
  const [pick, setPick] = useState<TilePick | null>(null);
  const [marks, setMarks] = useState<number[]>([]);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [poolPlan, setPoolPlan] = useState<PoolPlan | null>(null);
  const cancelPick = useCallback(() => setPick(null), []);
  const closeReplay = useCallback(() => setReplay(null), []);
  const stage: Stage = {
    setPoolPlan,
    pick,
    setPick,
    setMarks,
    showReplay: (r) => setReplay({ ...r, id: Date.now() }),
  };
  return (
    <div className="table">
      <Board
        game={game}
        logs={logs}
        selected={selected}
        onSelect={setSelected}
        pick={pick}
        onCancelPick={cancelPick}
        marks={marks}
        poolPlan={poolPlan}
        replay={replay}
        onCloseReplay={closeReplay}
      />
      <div className="side">
        <Players game={game} />
        {game.status === "Finished" ? <ReportCard game={game} roomId={roomId} logs={logs} /> : <Actions {...props} stage={stage} />}
        <Log game={game} logs={logs} />
      </div>
    </div>
  );
}
