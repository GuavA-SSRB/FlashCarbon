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
  if (!signer) throw new Error("你在觀戰中，請先用綽號和密碼加入或重新連線");
  await ensureGas(signer.address);
  const { request: req, result } = await publicClient.simulateContract({ ...request, account: signer } as never);
  const walletClient = createWalletClient({ account: signer, chain: foundry, transport });
  const hash = await walletClient.writeContract({ ...(req as object), gas: GAS_LIMIT } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("交易失敗");
  return result as unknown;
}

/// 把合約的 custom error 轉成看得懂的中文
export function explainError(e: unknown): { name: string; text: string } {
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
  NotCore: () => "只有遊戲合約可以自動結算議會",
  NotYourTurn: () => "還沒輪到你",
  AlreadyRolled: () => "這回合已經擲過骰子了",
  MustRollFirst: () => "要先擲骰子",
  SmokeLocked: (a) => `黑煙值 ${a[0]} 超過 100，行動被鎖定！請先買碳權並銷毀`,
  NotForSale: () => "這格不能買（不是空地）",
  NotOwner: () => "這不是你的地",
  MaxLevel: () => "已經是最高等級",
  AlreadyUpgraded: () => "這回合已經升級過，每回合最多升一級",
  InsufficientChips: (a) => `松果不足：需要 ${a[0]}，只有 ${a[1]}`,
  TimeoutNotReached: () => "回合還沒滿 2 分鐘",
  TurnPaused: () => "購地流程進行中，回合倒數已暫停",
  TurnExpired: () => "回合已滿 2 分鐘，正在等待結算",
  TooManyActions: (a) => `最多只能放 ${a[0]} 個技能（集齊同色系可解鎖第 3 格）`,
  BorrowTooLarge: () => "借款超過上限（技能組合技 30,000；碳權閃電貸不能超過池子的松果存量）",
  RepayFailed: (a) => `⚡ 閃電貸還款失敗！需還 ${a[0]}，只有 ${a[1]} → 整筆交易回滾，剛剛的操作全部作廢`,
  BadTarget: () => "目標不合法（吸血鬼要選別人的地；Rug Pull 要選自己 2 級以上的地；不能對自己劫富）",
  InsufficientCarbon: () => "你的碳權數量不足",
  PoolDepleted: () => "交易所至少要留 1 片碳權，買不了這麼多",
  Slippage: (a) => `價格變動超出滑點保護（上限 ${a[0]}，實際 ${a[1]}），請看最新報價再試`,
  CarbonFlashUsed: () => "這回合已經用過碳權閃電貸（每人每回合 1 次）",
  BadPool: () => "交易所只有森林（0）和城市（1）兩個",
  CarbonChanged: (a) => `碳權閃電貸結束時碳權數量要跟開始時一樣（開始 ${a[0]} 片，結束 ${a[1]} 片）：買進和賣出的片數要相同`,
  ZeroAmount: () => "數量或借款不能是 0",
  NotCouncilRound: (a) => `第 ${a[0]} 回合不是議會回合（每 3 回合開一次）`,
  AlreadyProposed: () => "這回合已經有提案了",
  VotingClosed: () => "投票已結束",
  AlreadyVoted: () => "你已經投過票了",
  VotingStillOpen: () => "投票還在進行中，等這回合結束",
  AlreadyExecuted: () => "法案已經執行過了",
  NoBuyVote: () => "目前沒有進行中的買地投票",
  AlreadyApplied: () => "這回合已經申請過買地了",
  BuyVoteEnded: () => "這個階段的時間已過",
  BuyVoteOpen: () => "還有人沒投票：等全員投完，或 30 秒時間到再結算",
  WrongBuyStage: () => "現在不是這個階段（賄賂要等投票結束、有人反對才能開始）",
  NotObjector: () => "只有投反對的人能被賄賂或拒絕賄賂（收過賄的人已經改成贊成）",
  ApplicantCannotVote: () => "申請人不能投自己的案",
  NoBribe: () => "沒有賄賂可以收或拒絕（可能剛被申請人改價或已經拒絕過，請看最新開價）",
  BribeTooLarge: (a) => `賄賂不能超過對方目前的黑煙（最多 ${a[0]}）`,
  GameAlreadySet: () => "碳權合約已經綁定遊戲合約，不能再更改",
  RoomFull: () => "房間已滿（最多 6 人）",
  AlreadyJoined: () => "你已經在房間裡了",
  NotHost: () => "只有房主可以開始遊戲",
  NotEnoughPlayers: () => "至少要 2 位玩家",
  WrongStatus: () => "遊戲狀態不對（可能還沒開始或已結束）",
  NotJoined: () => "你不在這個房間",
  BadRoom: () => "房號剛被別人用走了，請再按一次建立",
  BadNickname: () => "綽號要 1～24 個位元組（中文約 8 個字）",
  NicknameTaken: () => "這個房間已經有人用這個綽號了（如果是你自己，就是密碼打錯了）",
};
