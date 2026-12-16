import { tr } from "./i18n";
// 操作區：分成「回合／交易所／閃電貸／議會」四個分頁，一次只看一件事。
// 切換分頁只是隱藏，不會清掉各分頁裡填到一半的數字。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { GROUPS, POOLS, SKILLS, SPECS, TILES, BILLS, landPrice, poolOfTile, takeoverPrice, tileValue, rentOf } from "./board";
import { core, dao, myAddress, send } from "./chain";
import { maxSkillSlots, previewFlashCombo, validTargets, type SkillSlot } from "./flashPreview";
import { Icon, type IconName } from "./icons";
import {
  AWAY_TIMEOUT,
  SKILL_SLOTS,
  CARBON_FLASH_FEE,
  FLASH_MAX_BORROW,
  FLASH_RATE,
  FLASH_RATE_GROUP,
  MAX_BUYBACKS,
  RUG_PULL,
  SMOKE_LOCK,
  fmt,
} from "./rules";
import { IDLE_WARNING, poolPrice, secondsLeft, type Act, type Stage } from "./ui";
import {
  FUEL_SMOKE,
  SMOKE_CUT,
  maxIn,
  minOut,
  playerName,
  quoteBuy,
  quoteSell,
  retireCounted,
  type GameView,
  type PlayerView,
  type PoolView,
} from "./useGame";

type Props = { game: GameView; roomId: bigint; busy: boolean; act: Act; stage: Stage };
type PanelProps = Props & { me: PlayerView; canAct: boolean; locked: boolean };
type Tab = "turn" | "market" | "flash" | "council";

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "turn", get label() { return tr("回合", "Turn"); }, icon: "dice" },
  { id: "market", get label() { return tr("交易所", "Market"); }, icon: "swap" },
  { id: "flash", get label() { return tr("閃電貸", "Flash loans"); }, icon: "bolt" },
  { id: "council", get label() { return tr("議會", "Council"); }, icon: "council" },
];

const call = (fn: string, args: unknown[]) => () => send({ ...core, functionName: fn as never, args: args as never });
const digits = (s: string) => s.replace(/\D/g, "");

/// 折起來的規則說明，需要時再點開
function Hint({ children }: { children: ReactNode }) {
  return (
    <details className="hint">
      <summary>
        <Icon name="info" size={14} /> {tr("規則說明", "View rules")}
      </summary>
      <div>{children}</div>
    </details>
  );
}

export function Actions(props: Props) {
  const { game, roomId, busy, act } = props;
  const me = game.players.find((p) => p.address === myAddress());
  const myTurn = game.players[game.currentIdx]?.address === myAddress();
  const [tab, setTab] = useState<Tab>("turn");
  const left = secondsLeft(game);
  const canAct = myTurn && !game.paused && left > 0;

  if (!me) return <div className="card spectate">{tr("你在觀戰中，不是這個房間的玩家。", "You are watching this room as a spectator.")}</div>;

  const locked = me.smoke > SMOKE_LOCK;
  const badges: Partial<Record<Tab, boolean>> = {
    turn: canAct && !game.rolled,
    council: !!game.current && !game.current.executed && !game.current.iVoted && !game.paused, // 暫停中不能投票，不提示
  };
  const panel = { ...props, me, canAct, locked };
  // 搶地戰：目前玩家剛收購了我的地（他所在那格、地主欄還是我），這回合內可以買回
  const holder = game.players[game.currentIdx];
  const warTile = holder?.position ?? 0;
  const war = !myTurn && !!holder && game.owners[warTile] === holder.address && game.firstOwners[warTile] === me.address;
  const buybacksLeft = MAX_BUYBACKS - game.buybacks[warTile];
  const buybackPrice = takeoverPrice(landPrice(TILES[warTile], game.prices[warTile]), game.levels[warTile]);
  const cantAfford = me.chips < BigInt(buybackPrice);

  return (
    <div className="card actions">
      <div className="act-head">
        <h3>{myTurn ? tr("輪到你了", "Your turn") : tr("等其他玩家行動", "Waiting for other players")}</h3>
        {game.host === myAddress() && (
          <div className="host-tools" title={tr("房主專用：暫停時回合計時停住，大家都不能行動（包括議會投票）；結束遊戲不判勝負", "Host only. Pausing freezes the timer and all actions, including voting. Ending early leaves no winner.")}>
            {game.paused ? (
              <button className="secondary small-btn" onClick={() => act(() => tr("繼續遊戲", "Resume game"), call("resumeGame", [roomId]))} disabled={busy}>
                <Icon name="play" size={14} /> {tr("繼續", "Resume")}
              </button>
            ) : (
              <button className="secondary small-btn" onClick={() => act(() => tr("暫停遊戲", "Pause game"), call("pauseGame", [roomId]))} disabled={busy}>
                <Icon name="pause" size={14} /> {tr("暫停", "Pause")}
              </button>
            )}
            <button
              className="secondary small-btn"
              disabled={busy}
              onClick={() => {
                if (confirm(tr("確定要提前結束這局嗎？不判勝負，結束後所有人都不能再行動。", "End this game early? There will be no winner and no one will be able to take further actions."))) act(() => tr("結束遊戲", "End game"), call("endGame", [roomId]));
              }}
            >
              <Icon name="stop" size={14} /> {tr("結束遊戲", "End game")}
            </button>
          </div>
        )}
      </div>
      {!myTurn && <p className="muted small sub">{tr("輪到別人時，你還是可以交易碳權、用碳權閃電貸和投票。", "You can trade credits, use carbon flash loans and vote during other players’ turns.")}</p>}

      {me.away && (
        <div className="toast bad">
          {tr("你被標為離線，輪到你時 {0} 秒後會由 BOT 代打。", "You are away. A bot will take over {0} seconds into your turn.", AWAY_TIMEOUT)}
          <button disabled={busy} onClick={() => act(() => tr("回到遊戲", "Return to game"), call("checkIn", [roomId]))}>
            {tr("我回來了", "I'm back")}
          </button>
        </div>
      )}
      {canAct && !me.away && !game.acted && left <= IDLE_WARNING && (
        <div className="toast bad">{tr("再 {0} 秒沒有操作，就會被標為離線並跳過。", "Act within {0} seconds or you will be marked away and skipped.", left)}</div>
      )}
      {game.paused && <div className="toast bad">{tr("遊戲暫停中，等房主按「繼續」。", "Game paused. Waiting for the host to resume.")}</div>}
      {/* 買回滿 MAX_BUYBACKS 次時地已經在自己手上，war 會是 false，所以這裡一定還有買回次數 */}
      {war && (
        <div className="toast bad">
          {tr("{0} 收購了你的「{1}」！要用 ${2}", "{0} took over {1}! Buy it back for ${2}?", playerName(game, holder.address), TILES[warTile].name, buybackPrice.toLocaleString("en-US"))}{" "}
          {tr("買回嗎？（這回合還能買回 {0} 次，剩 {1} 秒；你表態前對方不能結束回合）", "({0} buybacks left this turn, {1} s remaining. The buyer must wait for your decision.)", buybacksLeft, left)}
          {cantAfford && <span>{tr("你的松果不夠，只能放棄。", "You lack the pinecones to buy back. You can only pass.")}</span>}
          {locked && <span>{tr("你被碳債鎖住，只能放棄。", "Carbon lock active. You can only pass.")}</span>}
          <button
            disabled={busy || game.paused || left <= 0 || locked || cantAfford}
            onClick={() => act(() => tr("買回", "Buy back"), call("buybackTile", [roomId, true]))}
          >
            {tr("買回", "Buy back")}
          </button>
          <button
            className="secondary"
            disabled={busy || game.paused || left <= 0}
            onClick={() => act(() => tr("放棄買回", "Decline buyback"), call("buybackTile", [roomId, false]))}
          >
            {tr("放棄", "Pass")}
          </button>
        </div>
      )}
      {locked && (
        <div className="toast bad">
          {tr("黑煙超過 {0}，被鎖住了：先到「交易所」買碳權銷毀，或結束回合。", "Smoke above {0}. Buy and retire credits in the Market to unlock, or end your turn.", SMOKE_LOCK.toString())}
        </div>
      )}

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`tab${tab === t.id ? " on" : ""}`}
            onClick={() => setTab(t.id)}
          >
            <Icon name={t.icon} size={16} />
            {t.label}
            {badges[t.id] && <span className="badge" aria-label={tr("需要處理", "Action needed")} />}
          </button>
        ))}
      </div>

      {/* 暫停中整區按鈕 disable（議會投票也是，否則過半會在暫停中立即生效） */}
      <fieldset className="plain" disabled={game.paused}>
        <div hidden={tab !== "turn"}>
          <TurnPanel {...panel} />
        </div>
        <div hidden={tab !== "market"}>
          <MarketPanel {...panel} />
          <CarbonFlashPanel {...panel} active={tab === "market"} />
        </div>
        <div hidden={tab !== "flash"}>
          <FlashComboPanel {...panel} active={tab === "flash"} />
        </div>
        <div hidden={tab !== "council"}>
          <Council {...props} me={me} />
        </div>
      </fieldset>
    </div>
  );
}

/// 回合：所在的格子，加上照順序的三個步驟（擲骰 → 買地或升級 → 結束回合）
function TurnPanel({ game, roomId, busy, act, me, canAct, locked }: PanelProps) {
  const [spec, setSpec] = useState(0);
  // 升級送出後到下次輪詢更新前，鏈上的 upgraded 還是舊的，先在前端記住這回合已升級
  const [upgradeSentTurn, setUpgradeSentTurn] = useState<string | null>(null);
  const pos = me.position;
  const here = TILES[pos];
  const hereOwner = game.owners[pos];
  const herePrice = landPrice(here, game.prices[pos]);
  const level = game.levels[pos];
  // 空地直接用基礎價買下
  const canBuy = canAct && game.rolled && here.kind === "property" && level === 0;
  // 別人的地：付完過路費後可以用目前價值（含升級）× 120% 收購；搶地戰中地主買回滿 2 次就鎖定到回合結束
  const othersLand = here.kind === "property" && level > 0 && hereOwner !== myAddress();
  const buybackFull = game.buybacks[pos] >= MAX_BUYBACKS;
  const canTakeover = canAct && game.rolled && othersLand && !buybackFull && !locked;
  const turnKey = `${game.round}:${game.currentIdx}`;
  const upgradedThisTurn = game.upgraded || upgradeSentTurn === turnKey;
  const mine = here.kind === "property" && hereOwner === myAddress() && level > 0;
  const canUpgrade = canAct && game.rolled && !upgradedThisTurn && mine && level < 3;
  const rolledNow = canAct && game.rolled;
  // 搶地戰：剛收購的地，地主還沒表態（買回或放棄）就不能結束回合；地主離線不用等（和合約 endTurn 一致）
  const waitOwner = game.firstOwners[pos];
  const awaiting =
    hereOwner === myAddress() &&
    waitOwner !== myAddress() &&
    !game.players.find((p) => p.address === waitOwner)?.away;

  const status =
    here.kind !== "property"
      ? tr("特殊格", "Special tile")
      : level === 0
        ? tr("空地，售價 ${0}", "Vacant · ${0}", here.price.toLocaleString("en-US"))
        : mine
          ? tr("你的地，等級 {0}", "Your reserve · Level {0}", level)
          : tr("{0} 的地，過路費 {1}", "Owned by {0} · Rent {1}", playerName(game, hereOwner), rentOf(herePrice, level).toLocaleString("en-US"));

  return (
    <div className="panel">
      <div className="here" style={here.kind === "property" ? { borderLeftColor: GROUPS[here.group].color } : undefined}>
        <span className="muted small">{tr("你在第 {0} 格｜{1}", "Tile {0} · {1}", pos, POOLS[poolOfTile(pos)].name)}</span>
        <b>{here.name}</b>
        <span className="small">{status}</span>
      </div>

      <ol className="steps">
        <li className={rolledNow ? "done" : undefined}>
          <button
            className="primary"
            disabled={busy || !canAct || game.rolled || locked}
            onClick={() => act(() => tr("擲骰", "Roll dice"), call("rollDice", [roomId]))}
          >
            <Icon name="dice" size={18} /> {tr("擲骰", "Roll dice")}
          </button>
          <span className="muted small">{tr("每次擲骰排放燃料黑煙 +{0}", "Each roll adds {0} smoke", FUEL_SMOKE.toString())}</span>
        </li>

        <li>
          {othersLand ? (
            <button
              disabled={busy || !canTakeover}
              title={tr("付目前價值（地價加升級）120% 給地主，地主不能拒絕，不排黑煙；等級與特化維持原本的，地價漲 120%", "Pay the owner 120% of current value including upgrades. The owner cannot refuse. Level and specialization stay the same. Land price rises to 120%. No smoke.")}
              onClick={() => {
                setUpgradeSentTurn(turnKey); // 收購到的地這回合不能升級（和合約一致）
                act(() => tr("高價收購", "Takeover"), call("takeoverTile", [roomId]));
              }}
            >
              {buybackFull
                ? tr("地主這回合已買回 {0} 次，鎖定到回合結束", "Locked until turn end after {0} buybacks", MAX_BUYBACKS)
                : tr("高價收購 ${0}", "Take over for ${0}", takeoverPrice(herePrice, level).toLocaleString("en-US"))}
            </button>
          ) : (
            <>
              {here.kind === "property" && level === 0 && (
                <div className="seg" role="group" aria-label={tr("保護區特化", "Specialization")}>
                  {SPECS.map((x) => (
                    <button
                      key={x.id}
                      type="button"
                      className={spec === x.id ? "on" : undefined}
                      aria-pressed={spec === x.id}
                      title={x.desc}
                      onClick={() => setSpec(x.id)}
                    >
                      <Icon name={x.id === 0 ? "eco" : "commerce"} size={14} />
                      {x.name}
                    </button>
                  ))}
                </div>
              )}
              <button
                disabled={busy || !canBuy}
                onClick={() => {
                  setUpgradeSentTurn(turnKey); // 買地就是蓋到 1 級，算這回合的升級（和合約一致）
                  act(() => tr("買地", "Buy land"), call("buyTile", [roomId, spec]));
                }}
              >
                {tr("買下", "Buy")}{here.kind === "property" ? `${tr("「{0}」", " {0} ", here.name)}$${here.price.toLocaleString("en-US")}` : tr("（這格不能買）", " (unavailable)")}
              </button>
            </>
          )}
          {here.kind === "property" && (
            <button
              className="secondary"
              disabled={busy || !canUpgrade}
              onClick={() =>
                act(() => tr("升級", "Upgrade"), async () => {
                  await call("upgradeTile", [roomId])();
                  setUpgradeSentTurn(turnKey);
                })
              }
            >
              {level >= 3
                ? tr("已達最高等級", "Max level")
                : upgradedThisTurn
                  ? tr("本回合已升級", "Already upgraded")
                  : tr("升級 ${0}", "Upgrade for ${0}", Math.floor(tileValue(herePrice, level) / 2).toLocaleString("en-US"))}
            </button>
          )}
        </li>

        <li>
          <button
            disabled={busy || !canAct || (!game.rolled && !locked) || awaiting}
            onClick={() => act(() => tr("結束回合", "End turn"), call("endTurn", [roomId]))}
          >
            {tr("結束回合", "End turn")}
          </button>
          {awaiting && (
            <span className="muted small">
              {tr("等 {0} 決定要不要買回（他一直不決定的話，剩 {1} 秒後回合會自動結束，地歸你）", "Waiting for {0} to decide. If they do not buy back within {1} seconds, your turn ends and you keep the reserve.", playerName(game, waitOwner), secondsLeft(game))}
            </span>
          )}
        </li>
      </ol>
      {here.kind === "property" && level === 0 && <p className="muted small">{SPECS[spec].desc}</p>}
    </div>
  );
}

/// 交易所：只能在所在半邊的池子買賣
function MarketPanel({ game, roomId, busy, act, me }: PanelProps) {
  const [amount, setAmount] = useState("1");
  const n = BigInt(amount || "0");
  const myPool = poolOfTile(me.position);
  const buyQ = quoteBuy(game.pools[myPool], n);
  const sellQ = quoteSell(game.pools[myPool], n);
  const retirePreview = retireCounted(me.smoke, n);
  const step = (d: number) => setAmount(String(Math.max(1, Number(amount || "0") + d)));

  return (
    <section className="panel">
      <h4>
        {POOLS[myPool].name}
        <span className="muted small">{tr("你在這半邊，每片約 {0} 松果", "Your market · ~{0} pinecones per credit", poolPrice(game.pools[myPool]))}</span>
      </h4>
      <div className="row">
        <span className="stepper">
          <button type="button" className="secondary" aria-label={tr("少一片", "One less")} onClick={() => step(-1)}>
            −
          </button>
          <input aria-label={tr("數量", "Quantity")} value={amount} onChange={(e) => setAmount(digits(e.target.value))} />
          <button type="button" className="secondary" aria-label={tr("多一片", "One more")} onClick={() => step(1)}>
            ＋
          </button>
        </span>
        <span className="muted small">{tr("片碳權，你手上有 {0} 片", "credits · You have {0}", me.carbon.toString())}</span>
      </div>
      <div className="row trio">
        <button disabled={busy || buyQ === undefined} onClick={() => act(() => tr("買入碳權", "Buy credits"), call("buyCarbon", [roomId, n, maxIn(buyQ!)]))}>
          {tr("買入", "Buy")}{buyQ !== undefined ? tr("，約付 {0}", " · Pay ~{0}", buyQ) : ""}
        </button>
        <button disabled={busy || sellQ === undefined} onClick={() => act(() => tr("賣出碳權", "Sell credits"), call("sellCarbon", [roomId, n, minOut(sellQ!)]))}>
          {tr("賣出", "Sell")}{sellQ !== undefined ? tr("，約得 {0}", " · Receive ~{0}", sellQ) : ""}
        </button>
        <button
          className="retire"
          disabled={busy || n === 0n}
          title={tr("前 {0} 片抵銷黑煙，{1} 片算淨零進度", "{0} offset smoke, {1} count toward net zero", retirePreview.offset, retirePreview.counted)}
          onClick={() => act(() => tr("銷毀碳權", "Retire credits"), call("retireCarbon", [roomId, n]))}
        >
          <Icon name="retired" size={15} /> {tr("永久銷毀，淨零 +{0}", "Retire permanently · Net zero +{0}", retirePreview.counted.toString())}
        </button>
      </div>
      <Hint>
        {tr("只能在所在半邊的交易所買賣（森林 0～11 格、城市 12～23 格），手續費 1%，報價變動超過 2% 會自動取消。銷毀 1 片黑煙 − {0}，清完黑煙後多燒的才算淨零進度。", "Trade on your side only (Forest 0–11, City 12–23). Fee 1%. Trades cancel if the quote changes by over 2%. Each credit retired clears {0} smoke. Only surplus credits count toward net zero.", SMOKE_CUT.toString())}
      </Hint>
    </section>
  );
}

/// 技能閃電貸：借錢 + 技能組合，同一筆交易，還不出來就全部回滾
function FlashComboPanel({ game, roomId, busy, act, me, canAct, locked, stage, active }: PanelProps & { active: boolean }) {
  const [borrow, setBorrow] = useState("5000");
  const [slots, setSlots] = useState<SkillSlot[]>([{ skill: 0, target: 1 }]);
  const borrowN = BigInt(borrow || "0");
  const { setMarks, setPick } = stage;
  const maxSlots = maxSkillSlots(game, me.address);

  // 在這個分頁時，棋盤上標出每個技能的目標；離開分頁就收起來
  const markKey = slots.map((s) => (SKILLS[s.skill].needsTarget ? s.target : -1)).join(",");
  useEffect(() => {
    setMarks(active ? markKey.split(",").map(Number) : []);
    if (!active) setPick(null);
  }, [active, markKey, setMarks, setPick]);

  const setTarget = (i: number, target: number) => setSlots((cur) => cur.map((x, j) => (j === i ? { ...x, target } : x)));

  async function launch() {
    // 送出前先記下預覽，回滾時照它重播（回滾的交易不會留下任何紀錄）
    const pv = previewFlashCombo(game, me.address, borrowN, slots);
    const r = await act(() => tr("技能閃電貸", "Skill flash loan"), call("flashCombo", [roomId, borrowN, slots.map((s) => ({ skill: s.skill, target: s.target }))]));
    if (r.ok || r.error !== "RepayFailed") return;
    const signed = (x: bigint) => (x >= 0n ? `+${fmt(x)}` : `−${fmt(-x)}`);
    stage.showReplay({
      rows: () => [
        { label: tr("借款", "Borrow"), value: tr("+{0} 松果", "+{0} pinecones", fmt(borrowN)) },
        ...pv.steps.map((st, i) => ({
          label: `${SKILLS[slots[i].skill].name}${st.rich ? ` → ${playerName(game, st.rich)}` : st.label ? ` → #${slots[i].target} ${TILES[slots[i].target].name}` : ""}`,
          value: tr("{0} 松果", "{0} pinecones", signed(st.chips)),
        })),
      ],
      due: fmt(pv.due),
      had: fmt(pv.beforeRepay),
      tiles: slots.filter((s) => SKILLS[s.skill].needsTarget).map((s) => s.target),
    });
  }

  return (
    <section className="panel">
      <h4>
        {tr("技能閃電貸", "Skill flash loan")}
        <span className="muted small">{tr("借錢連發最多 3 個技能，還不出來就整筆取消", "Use up to 3 skills. Failed repayment reverses every step.")}</span>
      </h4>
      <div className="row">
        <label className="field">
          {tr("借款", "Borrow")}
          <input value={borrow} onChange={(e) => setBorrow(digits(e.target.value))} />
        </label>
        <span className="muted small">
          {tr("利息 {0}%（集齊同色系 {1}%），上限 {2}", "{0}% interest ({1}% with a full color set), max {2}", FLASH_RATE.toString(), FLASH_RATE_GROUP.toString(), fmt(FLASH_MAX_BORROW))}
        </span>
      </div>
      <ol className="slots">
        {slots.map((s, i) => {
          // 這個技能槽能合法選的地（照前面技能做完之後的棋盤），排在選單最前面
          const valid = SKILLS[s.skill].needsTarget ? validTargets(game, me.address, borrowN, slots, i, s.skill) : [];
          const others = TILES.filter((t) => t.kind === "property" && !valid.includes(t.id));
          const label = (id: number) =>
            `#${id} ${TILES[id].name}${game.levels[id] ? tr("（{0} Lv{1}）", " ({0} Lv{1})", playerName(game, game.owners[id]), game.levels[id]) : tr("（空地）", " (vacant)")}` +
            (s.skill === 0 && game.buybacks[id] > 0 ? tr("（搶地戰中）", " (contested)") : "");
          const pickSkill = (skill: number) => {
            const v = validTargets(game, me.address, borrowN, slots, i, skill);
            setSlots(slots.map((x, j) => (j === i ? { skill, target: v[0] ?? x.target } : x)));
          };
          return (
            <li key={i}>
              <div className="row">
                <select value={s.skill} onChange={(e) => pickSkill(+e.target.value)}>
                  {SKILLS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name}
                    </option>
                  ))}
                </select>
                {SKILLS[s.skill].needsTarget && (
                  <button
                    className={`secondary pick-btn${stage.pick?.id === `flash-${i}` ? " on" : ""}`}
                    disabled={valid.length === 0}
                    title={tr("在棋盤上點亮起的格子", "Click a highlighted tile")}
                    onClick={() =>
                      setPick({
                        id: `flash-${i}`,
                        valid,
                        get prompt() { return tr("第 {0} 個技能「{1}」的目標", "the target of skill {0} ({1})", i + 1, SKILLS[s.skill].name); },
                        onPick: (t) => {
                          setTarget(i, t);
                          setPick(null);
                        },
                      })
                    }
                  >
                    <Icon name="target" size={15} />
                    <span className="slot-no">{i + 1}</span>
                    {TILES[s.target].name}
                  </button>
                )}
                {SKILLS[s.skill].needsTarget && (
                  <select
                    className="target-select"
                    aria-label={tr("技能目標", "Skill target")}
                    value={s.target}
                    onChange={(e) => setTarget(i, +e.target.value)}
                  >
                    {valid.length > 0 && (
                      <optgroup label={tr("可以選", "Available")}>
                        {valid.map((id) => (
                          <option key={id} value={id}>
                            {label(id)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label={tr("目前不合法", "Unavailable")}>
                      {others.map((t) => (
                        <option key={t.id} value={t.id}>
                          {label(t.id)}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                )}
                <button className="icon-btn" aria-label={tr("移除這個技能", "Remove skill")} onClick={() => setSlots(slots.filter((_, j) => j !== i))}>
                  <Icon name="close" size={15} />
                </button>
              </div>
              <div className="muted small">
                {SKILLS[s.skill].needsTarget && valid.length === 0
                  ? s.skill === 0
                    ? tr("場上沒有別人的地可以搶（搶地戰中、地主已買回的地不能搶）", "No eligible rival reserves. Owners who bought back this turn are protected.")
                    : tr("你沒有 {0} 級以上的地可以拆", "You have no level {0}+ reserves to demolish", RUG_PULL.minLevel)
                  : SKILLS[s.skill].desc}
              </div>
            </li>
          );
        })}
      </ol>
      <FlashComboPreview game={game} me={me} borrow={borrowN} slots={slots} />
      <div className="row">
        {slots.length < maxSlots ? (
          <button
            className="secondary"
            onClick={() => setSlots([...slots, { skill: 0, target: validTargets(game, me.address, borrowN, slots, slots.length, 0)[0] ?? 1 }])}
          >
            {tr("＋ 技能", "+ Skill")}
          </button>
        ) : (
          maxSlots === SKILL_SLOTS && <span className="muted small">{tr("集齊同色系可解鎖第 {0} 個技能", "Complete a color set to unlock skill slot {0}", SKILL_SLOTS + 1)}</span>
        )}
        <button
          className="primary"
          disabled={busy || !canAct || locked}
          onClick={launch}
        >
          <Icon name="bolt" size={16} /> {tr("發動", "Launch")}
        </button>
      </div>
    </section>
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
      {pv.error ? (
        <div className="verdict">{tr("會失敗：{0}", "Will fail: {0}", pv.error)}</div>
      ) : pv.ok ? (
        <div className="verdict">
          {tr("夠還。還款後松果 {0} → {1}（{2}）", "Repayment covered. Pinecones {0} → {1} ({2})", fmt(me.chips), fmt(pv.after), signed(pv.after - me.chips))}
        </div>
      ) : (
        <div className="verdict">{tr("還差 {0} 松果，送出會因還不出錢而整筆取消", "Short by {0} pinecones. Submitting will reverse the entire transaction.", fmt(pv.short))}</div>
      )}
      <ol className="ledger">
        <li>
          <span>{tr("借款", "Borrow")}</span>
          <span>
            {fmt(borrow)}
            {pv.borrowSmoke > 0n && tr("，黑煙 +{0}", ", smoke +{0}", pv.borrowSmoke)}
          </span>
        </li>
        {pv.steps.map((s, i) => (
          <li key={i}>
            <span>
              {SKILLS[slots[i].skill].name}
              {s.rich ? tr(" → 首富 {0}", " → Richest: {0}", playerName(game, s.rich)) : s.label ? ` ${s.label}` : ""}
            </span>
            <span>
              {tr("松果 {0}，黑煙 +{1}", "Pinecones {0}, smoke +{1}", signed(s.chips), s.smoke.toString())}
              {s.shield && tr("（有保護區，減半）", " (halved by reserve)")}
            </span>
          </li>
        ))}
        <li>
          <span>{tr("利息 {0}%", "Interest {0}%", pv.rate.toString())}</span>
          <span>
            {tr("{0}，要還 {1}", "{0}, total due {1}", fmt(pv.interest), fmt(pv.due))}
          </span>
        </li>
        {!pv.error && (
          <li>
            <span>{tr("還款前手上", "Before repayment")}</span>
            <span>
              {tr("{0}（含借來的 {1}）", "{0} (includes {1} borrowed)", fmt(pv.beforeRepay), fmt(borrow))}
            </span>
          </li>
        )}
        <li>
          <span>{tr("黑煙", "Smoke")}</span>
          <span>
            {pv.smokeBefore.toString()} → {pv.smokeAfter.toString()}
            {pv.smokeAfter > SMOKE_LOCK && tr("（超過 {0}，之後會被鎖住）", " (above {0}, you will be locked)", SMOKE_LOCK)}
          </span>
        </li>
      </ol>
      <div className="muted small">
        {tr("照合約順序模擬，送出前狀態變了結果會不同。", "Simulated in contract order. Results may change before submission.")}
        {sellAll !== undefined &&
          tr("手上 {0} 片碳權在{1}全部賣掉約 {2} 松果（要先另外賣，閃電貸裡不能賣）。", "Selling your {0} credits on {1} would earn about {2} pinecones. Sell separately before the loan.", me.carbon, POOLS[pool].name, fmt(sellAll))}
      </div>
    </div>
  );
}

const carbonOps = () => [tr("買入", "Buy"), tr("賣出", "Sell")];

/// 碳權閃電貸：從某個池子借松果，同一筆交易內在兩個交易所之間買賣碳權再還清。
/// 用途是跨池價差套利；結束時碳權數量要跟開始時一樣（買進和賣出的片數相同）。
/// 不用等自己的回合、碳債鎖定時也能用；沒有次數限制、不排黑煙；手續費 2%。
function CarbonFlashPanel({ game, roomId, busy, act, me, stage, active }: PanelProps & { active: boolean }) {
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
  function autofill(buyPool = cheap) {
    const dear = 1 - buyPool;
    const borrowFor = (cost: bigint) => (cost > me.chips ? cost - me.chips : 1n);
    const feeOf = (x: bigint) => (x * 2n - 1n) / 100n + 1n;
    let best = { n: 1n, profit: -1n << 62n, borrow: 1n };
    for (let n = 1n; n < game.pools[buyPool].carbon && n <= 20n; n++) {
      const cost = quoteBuy(game.pools[buyPool], n);
      const gain = quoteSell(game.pools[dear], n);
      if (cost === undefined || gain === undefined) break;
      const borrow = borrowFor(cost);
      const profit = gain - cost - feeOf(borrow);
      if (profit > best.profit) best = { n, profit, borrow };
    }
    setBorrowPool(buyPool);
    setBorrow(String(best.borrow));
    setSteps([
      { op: 0, pool: buyPool, amount: String(best.n) },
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
    if (n === 0n) problem ||= tr("數量不能是 0", "Quantity must be positive");
    const pl = pools[s.pool];
    if (s.op === 0) {
      const q = quoteBuy(pl, n);
      if (q === undefined) {
        problem ||= tr("{0}的碳權不夠買", "Not enough credits on {0}", POOLS[s.pool].name);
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
  if (b === 0n) problem ||= tr("借款不能是 0", "Loan amount must be positive");
  if (b > game.pools[borrowPool].chips) problem ||= tr("借款不能超過{0}的松果存量 {1}", "Loan cannot exceed the {0} balance of {1} pinecones", POOLS[borrowPool].name, game.pools[borrowPool].chips);
  if (net !== 0n) problem ||= tr("買進和賣出的片數要一樣（結束時碳權數量不能變）", "Buy and sell equal quantities so your credit balance stays unchanged.");
  const profit = delta - fee;

  // 在交易所分頁時，把計畫畫在棋盤的兩個行情板上；點行情板 = 在那裡買、另一邊賣
  const autofillRef = useRef(autofill);
  autofillRef.current = autofill;
  const { setPoolPlan } = stage;
  const labels: [string[], string[]] = [[], []];
  labels[borrowPool].push(tr("借 {0}", "Borrow {0}", borrow || 0));
  steps.forEach((s, i) => labels[s.pool].push(tr("{0} {1} {2} 片", "{0} {1} {2} cTON", "①②③④⑤⑥⑦⑧"[i] ?? i + 1, carbonOps()[s.op], s.amount || 0)));
  const labelKey = JSON.stringify(labels);
  useEffect(() => {
    setPoolPlan(active ? { labels: JSON.parse(labelKey), onPick: (pool) => autofillRef.current(pool) } : null);
  }, [active, labelKey, setPoolPlan]);
  useEffect(() => () => setPoolPlan(null), [setPoolPlan]);

  return (
    <section className="panel">
      <h4>
        {tr("碳權閃電貸", "Carbon flash loan")}
        <span className="muted small">{tr("便宜那邊買、貴那邊賣，隨時可用、不排黑煙", "Buy low and sell high anytime, with no smoke")}</span>
      </h4>
      <p className="small">
        {samePrice
          ? tr("兩邊價格一樣，現在沒有價差。", "Prices are equal. No spread right now.")
          : tr("{0}比較便宜（{1} 對 {2}）。也可以點棋盤中央的行情板。", "{0} is cheaper ({1} vs. {2}). You can also click a market on the board.", POOLS[cheap].name, poolPrice(game.pools[cheap]), poolPrice(game.pools[1 - cheap]))}
        <button className="link" onClick={() => autofill()}>
          {tr("一鍵填入最佳低買高賣", "Fill best trade")}
        </button>
      </p>
      <div className="row">
        <label className="field">
          {tr("向", "From")}
          <select value={borrowPool} onChange={(e) => setBorrowPool(+e.target.value)}>
            {POOLS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
          {tr("借", "Borrow")}
          <input value={borrow} onChange={(e) => setBorrow(digits(e.target.value))} />
          {tr("松果", "Pinecones")}
        </label>
      </div>
      <ol className="slots">
        {steps.map((s, i) => (
          <li key={i}>
            <div className="row">
              <select value={s.op} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, op: +e.target.value } : x)))}>
                {carbonOps().map((name, k) => (
                  <option key={k} value={k}>
                    {name}
                  </option>
                ))}
              </select>
              <select value={s.pool} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, pool: +e.target.value } : x)))}>
                {POOLS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
              <input
                value={s.amount}
                onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, amount: digits(e.target.value) } : x)))}
              />
              {tr("片", "cTON")}
              <button className="icon-btn" aria-label={tr("移除這一步", "Remove step")} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>
                <Icon name="close" size={15} />
              </button>
            </div>
          </li>
        ))}
      </ol>
      <div className={`preview ${problem || profit < 0n ? "bad" : "ok"}`}>
        <div className="verdict">
          {problem
            ? problem
            : tr("預估松果 {0}{1}（含手續費 {2}）{3}", "Estimated pinecones {0}{1} (includes {2} fee){3}", profit >= 0n ? "+" : "", profit, fee, profit < 0n ? tr("，這樣做會虧錢", ". This trade loses money.") : "")}
        </div>
      </div>
      <div className="row">
        {steps.length < 4 && (
          <button className="secondary" onClick={() => setSteps([...steps, { op: 0, pool: 0, amount: "1" }])}>
            {tr("＋ 步驟", "+ Step")}
          </button>
        )}
        <button
          disabled={busy || problem !== "" || steps.length === 0}
          onClick={() => act(() => tr("碳權閃電貸", "Carbon flash loan"), () => send({ ...core, functionName: "carbonFlash", args: [roomId, borrowPool, b, actions] }))}
        >
          <Icon name="drop" size={15} /> {tr("發動碳權閃電貸", "Launch carbon flash loan")}
        </button>
      </div>
      <Hint>
        {tr("價差要蓋過手續費（約 4%）和買賣本身推動的價格（城市池很淺，買 1 片就動約 7%）才有賺頭。手續費 {0}% 回到借款的池子；不排黑煙。", "The spread must cover fees (~4%) and price impact. Buying one credit on the smaller City pool moves the price about 7%. The {0}% loan fee returns to the lending pool. No smoke.", CARBON_FLASH_FEE.toString())}
      </Hint>
    </section>
  );
}

/// 森林議會：每一輪結束時議會隨機提出一個法案，下一輪大家投票。
/// 贊成超過全體一半立即生效、反對達到一半立即否決；都沒有的話這一輪結束時結算（離線沒投的算贊成）
function Council({ game, busy, act, me }: Props & { me: PlayerView }) {
  const power = 1n + me.retired;
  const bill = game.current;
  const vote = (support: boolean) => () => send({ ...dao, functionName: "vote", args: [bill!.id, support] });

  return (
    <section className="panel">
      <h4>
        {tr("森林議會", "Forest Council")}
        <span className="muted small">{tr("你的投票權重 {0}（1 + 淨零進度）", "Your voting power: {0} (1 + net-zero points)", power.toString())}</span>
      </h4>
      {!bill ? (
        <p className="muted">{tr("每一輪結束時，議會會隨機提出一個法案，下一輪大家投票。", "The Council proposes a random bill at the end of each round. Vote in the next round.")}</p>
      ) : (
        <div className="bill">
          <span className="bill-title">
            {tr("第 {0} 回合法案「{1}」", "Round {0} · {1}", bill.round, BILLS[bill.bill].name)}
            <span className="bill-desc">{BILLS[bill.bill].desc}</span>
          </span>
          {bill.executed ? (
            <span className={`pill ${bill.passed ? "pass" : "fail"}`}>{bill.passed ? tr("已通過並生效", "Passed and in effect") : tr("沒有通過", "Rejected")}</span>
          ) : bill.iVoted ? (
            <span className="muted">{tr("你已投票", "Vote cast")}</span>
          ) : game.paused ? (
            <span className="muted">{tr("暫停中，等房主按繼續再投票", "Voting paused until the host resumes")}</span>
          ) : (
            <span className="row">
              <button disabled={busy} onClick={() => act(() => tr("投贊成", "Vote yes"), vote(true))}>
                {tr("贊成", "Yes")}
              </button>
              <button className="secondary" disabled={busy} onClick={() => act(() => tr("投反對", "Vote no"), vote(false))}>
                {tr("反對", "No")}
              </button>
            </span>
          )}
          <VoteBar game={game} yes={bill.yes} no={bill.no} done={bill.executed} />
        </div>
      )}
      {bill && !bill.executed && (
        <p className="muted small">{tr("贊成超過全體一半立即生效、反對達到一半立即否決；都沒有的話這一輪結束時結算，贊成比反對多才生效。", "Over half of all votes in favor passes the bill immediately. At least half against defeats it. Otherwise, at round end, yes votes must outnumber no votes.")}</p>
      )}
    </section>
  );
}

/// 票數條：全場票數（每人 1 + 淨零進度）當 100%，中間的線是一半（過半立即表決）。
/// 分成贊成、BOT（這一輪結束時，離線沒投的人算贊成）、反對、還沒投。
/// 票數在投票當下就決定了，之後淨零進度變動會讓「還沒投」只是估計，所以標「約」
function VoteBar({ game, yes, no, done }: { game: GameView; yes: bigint; no: bigint; done: boolean }) {
  const weight = (p: PlayerView) => 1n + p.retired;
  const total = game.players.reduce((s, p) => s + weight(p), 0n);
  // 離線的人假設還沒投（BOT 不會投票）；表決完的法案已經算進贊成了
  const bot = done ? 0n : game.players.filter((p) => p.away).reduce((s, p) => s + weight(p), 0n);
  const all = total > yes + no + bot ? total : yes + no + bot;
  const left = all - yes - no - bot;
  const pct = (x: bigint) => `${all > 0n ? (Number(x) / Number(all)) * 100 : 0}%`;
  const yesAtEnd = yes + bot;
  const verdict = yesAtEnd > no ? tr("照目前票數，這一輪結束時會通過", "On track to pass at round end") : tr("照目前票數，這一輪結束時不會通過", "On track to fail at round end");
  return (
    <div className="vote-bar">
      <div className="vb-track" role="img" aria-label={tr("贊成 {0}，BOT 算贊成 {1}，反對 {2}，還沒投約 {3}，全體 {4}", "Yes {0}, bot yes {1}, no {2}, pending ~{3}, total {4}", yes, bot, no, left, all)}>
        <span className="vb-yes" style={{ width: pct(yes) }} />
        <span className="vb-bot" style={{ width: pct(bot) }} />
        <span className="vb-no" style={{ width: pct(no) }} />
        <i className="vb-half" title={tr("過半就立即表決", "Majority decides immediately")} />
      </div>
      <div className="vb-legend">
        <span className="vb-y">{tr("贊成 {0}", "Yes {0}", yes.toString())}</span>
        {bot > 0n && <span className="vb-b">{tr("BOT {0} 票（結算算贊成）", "Bot {0} (yes at close)", bot.toString())}</span>}
        <span className="vb-n">{tr("反對 {0}", "No {0}", no.toString())}</span>
        {left > 0n && <span className="muted">{tr("還沒投約 {0} 票", "Pending ~{0}", left.toString())}</span>}
        <span className="muted">{tr("全體 {0} 票", "Total {0}", all.toString())}</span>
        {!done && <b className={yesAtEnd > no ? "pass" : "fail"}>{verdict}</b>}
      </div>
    </div>
  );
}
