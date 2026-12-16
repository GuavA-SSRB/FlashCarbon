import { tr, LocalizedError } from "./i18n";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseEther,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import deployment from "./contracts/deployment.json";
import { carbonAbi, daoAbi, monopolyAbi } from "./contracts/abis";

// 同一個區網的其他電腦打開 http://<主機IP>:5173 時，會自動連到 <主機IP>:8545 的 Anvil。
// VITE_RPC_URL 可以是相對路徑（npm run share 用 /rpc，和網頁同一個網址），這裡換成完整網址
const RPC_URL: string = import.meta.env.VITE_RPC_URL
  ? new URL(import.meta.env.VITE_RPC_URL, location.href).href
  : `http://${location.hostname}:8545`;
const transport = http(RPC_URL);

export const publicClient = createPublicClient({ chain: foundry, transport, pollingInterval: 500 });
const testClient = createTestClient({ chain: foundry, mode: "anvil", transport });

export const addresses = {
  core: deployment.MonopolyCore as Address,
  carbon: deployment.CarbonToken as Address,
  dao: deployment.GreenDAO as Address,
};

export const core = { address: addresses.core, abi: monopolyAbi } as const;
export const carbon = { address: addresses.carbon, abi: carbonAbi } as const;
export const dao = { address: addresses.dao, abi: daoAbi } as const;

// ───────── 玩家錢包：由「房號 + 綽號 + 密碼」推導，換分頁或換電腦都能重新連線 ─────────
export const MIN_PASSWORD = 3;
export const MAX_NICKNAME_BYTES = 24; // 和合約的 MAX_NICKNAME_BYTES 一致（UTF-8 位元組）

/// 同樣的房號、綽號、密碼永遠算出同一把私鑰；房號不同就是不同錢包，所以每個房間各自一個帳號。
/// 混入合約地址，重新部署後舊房號不會撞到舊錢包。
export function deriveKey(roomId: bigint, nickname: string, password: string): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }, { type: "string" }, { type: "string" }],
      [addresses.core, roomId, nickname, password],
    ),
  );
}

export const accountOf = (key: Hex) => privateKeyToAccount(key);

// 私鑰存在 sessionStorage（每個分頁各自一份，重新整理不會掉），以房號區分
const seatKey = (roomId: bigint) => `flashcarbon-seat-${addresses.core}-${roomId}`;

/// 這個分頁目前在哪個房間當玩家；沒有就是觀戰
let seat: PrivateKeyAccount | null = null;

export function myAddress(): Address | undefined {
  return seat?.address;
}

/// 這個分頁目前的玩家錢包。交易要排隊、送出時可能已經離開座位的話，先用這個取出來再傳給 send
export function mySigner(): PrivateKeyAccount | null {
  return seat;
}

/// 進入房間時呼叫：讀回這個分頁之前在這個房間的身分
export function restoreSeat(roomId: bigint | null) {
  seat = null;
  if (roomId === null) return;
  try {
    const key = sessionStorage.getItem(seatKey(roomId));
    if (key) seat = privateKeyToAccount(key as Hex);
  } catch {
    /* 無法使用 sessionStorage 時就只能觀戰 */
  }
}

export function takeSeat(roomId: bigint, key: Hex) {
  seat = privateKeyToAccount(key);
  try {
    sessionStorage.setItem(seatKey(roomId), key);
  } catch {
    /* 存不了的話重新整理後要再輸入一次 */
  }
}

/// 登出或遊戲結束時呼叫：只刪掉這個分頁保存的私鑰，鏈上的帳號與紀錄不受影響
export function leaveSeat(roomId: bigint) {
  seat = null;
  try {
    sessionStorage.removeItem(seatKey(roomId));
  } catch {
    /* 本來就沒存 */
  }
}

/// 檢查連得到本機鏈 (Anvil)
export async function checkChain() {
  await publicClient.getBlockNumber();
}

/// 本機 Anvil 的「水龍頭」：直接把錢包的 ETH 餘額設成 10 ETH 當手續費
export async function ensureGas(address: Address) {
  const bal = await publicClient.getBalance({ address });
  if (bal < parseEther("1")) {
    await testClient.setBalance({ address, value: parseEther("10") });
  }
}

/// 固定的 gas 上限。不用自動估算的原因：擲骰結果取決於區塊時間，
/// 估算時擲到的點數和真正上鏈時不同，走到的格子不同、耗的 gas 也不同，估太少就會 OutOfGas。
/// 本機 Anvil 的 gas 是免費的，所以直接給寬裕的上限。
export const GAS_LIMIT = 3_000_000n;

/// 先模擬（拿到清楚的錯誤訊息），再送出交易並等待上鏈
/// signer 預設是這個分頁目前的玩家；加入房間時還沒入座，要直接傳入推導出的錢包
export async function send(
  request: Parameters<typeof publicClient.simulateContract>[0],
  signer: PrivateKeyAccount | null = seat,
) {
  if (!signer) throw new LocalizedError(() => tr("你在觀戰中，請先用綽號和密碼加入或重新連線", "You are spectating. Join or reconnect with your nickname and password."));
  await ensureGas(signer.address);
  const { request: req, result } = await publicClient.simulateContract({ ...request, account: signer } as never);
  const walletClient = createWalletClient({ account: signer, chain: foundry, transport });
  const hash = await walletClient.writeContract({ ...(req as object), gas: GAS_LIMIT } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new LocalizedError(() => tr("交易失敗", "Transaction failed"));
  return result as unknown;
}

/// 把合約的 custom error 轉成目前語言的說明
export function explainError(e: unknown): { name: string; text: string } {
  if (e instanceof LocalizedError) return { name: "Error", text: e.translate() };
  if (e instanceof BaseError) {
    const reverted = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      const name = reverted.data?.errorName ?? "Revert";
      const args = (reverted.data?.args ?? []).map(String);
      return { name, text: ERROR_TEXT[name]?.(args) ?? `${name}(${args.join(", ")})` };
    }
    return { name: "Error", text: e.shortMessage };
  }
  return { name: "Error", text: e instanceof Error ? e.message : String(e) };
}

const ERROR_TEXT: Record<string, (a: string[]) => string> = {
  NotCore: () => tr("只有遊戲合約可以自動結算議會", "Only the game contract can settle Council votes automatically."),
  NotYourTurn: () => tr("還沒輪到你", "Wait for your turn."),
  AlreadyRolled: () => tr("這回合已經擲過骰子了", "You already rolled this turn."),
  MustRollFirst: () => tr("要先擲骰子", "Roll the dice first."),
  SmokeLocked: (a) => tr("黑煙 {0} 超過 100，被鎖住了！請先買碳權銷毀", "Smoke {0} exceeds 100. Buy and retire credits to unlock.", a[0]),
  NotForSale: () => tr("這格不能買（不是空地）", "This tile is not vacant land."),
  NotOwner: () => tr("這不是你的地", "You do not own this reserve."),
  MaxLevel: () => tr("已經是最高等級", "Already at maximum level."),
  AlreadyUpgraded: () => tr("這回合已經升級過，每回合最多升一級", "You can only upgrade once per turn."),
  InsufficientChips: (a) => tr("松果不足：需要 {0}，只有 {1}", "Insufficient pinecones. Need {0}, have {1}.", a[0], a[1]),
  TimeoutNotReached: () => tr("回合還沒滿 2 分鐘", "Two minutes have not elapsed yet."),
  TurnExpired: () => tr("回合已滿 2 分鐘，正在等待結算", "The two-minute turn is up. Waiting for settlement."),
  TooManyActions: (a) => tr("最多只能放 {0} 個技能（集齊同色系可解鎖第 3 格）", "Up to {0} skills. Complete a color set to unlock a third slot.", a[0]),
  BorrowTooLarge: () => tr("借款超過上限（技能閃電貸 30,000；碳權閃電貸不能超過那個交易所的松果）", "Loan too large. Skill loans are capped at 30,000 and carbon loans at the pool's pinecone balance."),
  RepayFailed: (a) => tr("閃電貸還款失敗！需還 {0}，只有 {1} → 整筆取消（回滾），剛剛的操作全部作廢", "Repayment failed. You owe {0} and have {1}. All steps were reversed.", a[0], a[1]),
  BadTarget: () => tr("目標不合法（吸血鬼要選別人的地；Rug Pull 要選自己 2 級以上的地；不能對自己劫富）", "Invalid target. Vampire Attack requires a rival reserve, Rug Pull requires your own level 2+ reserve and Robin Hood cannot target you."),
  InsufficientCarbon: () => tr("你的碳權數量不足", "You do not have enough credits."),
  PoolDepleted: () => tr("交易所至少要留 1 片碳權，買不了這麼多", "Leave at least one credit in the pool. Buy fewer credits."),
  Slippage: (a) => tr("價格變了，超過可接受範圍（上限 {0}，實際 {1}），已取消，請看最新報價再試", "Price moved beyond tolerance (limit {0}, actual {1}). Trade canceled. Check the quote and retry.", a[0], a[1]),
  BadPool: () => tr("交易所只有森林（0）和城市（1）兩個", "Choose Forest (0) or City (1)."),
  CarbonChanged: (a) => tr("碳權閃電貸結束時碳權數量要跟開始時一樣（開始 {0} 片，結束 {1} 片）：買進和賣出的片數要相同", "Buy and sell equal quantities. Credits before the loan: {0}. After: {1}.", a[0], a[1]),
  ZeroAmount: () => tr("數量或借款不能是 0", "Quantity and loan amount must be positive."),
  VotingClosed: () => tr("這個法案的投票已經結束", "Voting has closed on this bill."),
  NotPlayer: () => tr("只有這個房間的玩家可以投票", "Only seated players can vote."),
  BadProposal: () => tr("找不到這個法案", "Bill not found."),
  AlreadyVoted: () => tr("你已經投過票了", "You have already voted."),
  VotingPaused: () => tr("暫停中不能投票，等房主按「▶ 繼續」", "Voting is paused. Wait for the host to resume."),
  NotTakeoverable: () => tr("高價收購只能收購你所在格、別人的地；買回只能在你的地這回合剛被收購時", "Take over a rival reserve on your tile only. Buy back only a reserve taken from you this turn."),
  AwaitingBuyback: () => tr("搶地戰：原地主還沒決定要不要買回，等他表態後才能結束回合", "Wait for the original owner's buyback decision before ending your turn."),
  BuybackLimit: () => tr("搶地戰：地主這回合已經買回 2 次，鎖定到回合結束（搶地戰中的地也不能用吸血鬼搶）", "Locked after two buybacks this turn. Vampire Attack cannot take contested reserves."),
  GameAlreadySet: () => tr("碳權合約已經綁定遊戲合約，不能再更改", "The carbon token is already linked to a game contract."),
  RoomFull: () => tr("房間已滿（最多 6 人）", "Room full (6 players maximum)."),
  AlreadyJoined: () => tr("你已經在房間裡了", "You are already in this room."),
  NotHost: () => tr("只有房主可以開始、暫停、繼續或結束遊戲（回合卡超過 10 分鐘沒人推進時，任何人都能結束）", "Only the host can start, pause, resume or end the game. Anyone can end it after 10 minutes without turn progress."),
  GamePaused: () => tr("遊戲暫停中，等房主按「▶ 繼續」", "Game paused. Wait for the host to resume."),
  NotEnoughPlayers: () => tr("至少要 2 位玩家", "At least two players are required."),
  WrongStatus: () => tr("遊戲狀態不對（可能還沒開始或已結束）", "This action is unavailable at this stage of the game."),
  NotJoined: () => tr("你不在這個房間", "You are not in this room."),
  BadRoom: () => tr("房號剛被別人用走了，請再按一次建立", "Someone just took that room number. Try creating again."),
  BadNickname: () => tr("綽號要 1～24 個位元組（中文約 8 個字）", "Nickname must be 1–24 bytes (about 8 Chinese characters)."),
  NicknameTaken: () => tr("這個房間已經有人用這個綽號了（如果是你自己，就是密碼打錯了）", "Nickname already taken. If this is your seat, check your password."),
};
