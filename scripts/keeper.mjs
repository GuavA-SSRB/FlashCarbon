// keeper：定時替「沒有任何分頁開著」的房間呼叫 endGame，讓遊戲提前結束。
// 用法：npm start / npm run share 會自動啟動；分開執行 chain、deploy 時可以自己跑 npm run keeper。
//
// keeper 沒有任何特權：能不能結束完全由合約判斷（沒有暫停、同一回合卡超過 ABANDON_TIMEOUT）。
// 它先用 eth_call 模擬，模擬成功才送出，所以這裡不重寫規則，合約改了條件也不用改這裡。
// 送交易用 Anvil 內建、已解鎖的測試帳號（eth_sendTransaction），不需要私鑰；直接連 127.0.0.1，不經過 share 的 RPC 過濾器。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RPC_URL, root } from "./devenv.mjs";

// Anvil 預設的第 10 個帳號：和部署用的第 1 個帳號分開，不會搶 nonce
const KEEPER = "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720";
const INTERVAL_MS = 30_000;
const GAS = "0x493e0"; // 300,000：endGame 很單純，固定上限就夠
const PLAYING = 2n; // MonopolyCore.Status.Playing

const DEPLOYMENT = join(root, "frontend", "src", "contracts", "deployment.json");
const ARTIFACT = join(root, "contracts", "out", "MonopolyCore.sol", "MonopolyCore.json");

async function rpc(method, params) {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(5000),
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

const word = (n) => n.toString(16).padStart(64, "0");

/// 每次都重新讀：重新部署後合約地址會變
function load() {
  if (!existsSync(DEPLOYMENT) || !existsSync(ARTIFACT)) return null;
  const core = JSON.parse(readFileSync(DEPLOYMENT, "utf8")).MonopolyCore;
  const ids = JSON.parse(readFileSync(ARTIFACT, "utf8")).methodIdentifiers;
  return {
    core,
    roomCount: "0x" + ids["roomCount()"],
    roomStatus: (id) => "0x" + ids["roomStatus(uint256)"] + word(id),
    endGame: (id) => "0x" + ids["endGame(uint256)"] + word(id),
  };
}

const done = new Set(); // 「合約地址:房號」：已經結束的房間不用再查
let warned = false;

export async function tick(log = console.log) {
  const c = load();
  if (!c) {
    if (!warned) log("⚠ keeper：找不到 deployment.json 或合約編譯結果，先跑 npm run deploy");
    warned = true;
    return;
  }
  warned = false;
  const count = BigInt(await rpc("eth_call", [{ to: c.core, data: c.roomCount }, "latest"]));
  for (let id = 1n; id <= count; id++) {
    const key = `${c.core}:${id}`;
    if (done.has(key)) continue;
    const status = BigInt(await rpc("eth_call", [{ to: c.core, data: c.roomStatus(id) }, "latest"]));
    if (status > PLAYING) done.add(key);
    if (status !== PLAYING) continue;

    const tx = { from: KEEPER, to: c.core, data: c.endGame(id), gas: GAS };
    try {
      await rpc("eth_call", [tx, "latest"]); // 合約說還不能結束就會 revert，跳過
    } catch {
      continue;
    }
    await rpc("eth_sendTransaction", [tx]);
    done.add(key);
    log(`🏁 keeper：房間 #${id} 超過 10 分鐘沒有任何分頁推進回合，提前結束`);
  }
}

/// 在 npm start / npm run share 裡啟動；回傳停止用的函式
export function startKeeper(log = console.log) {
  const run = () => tick(log).catch(() => { /* Anvil 暫時沒回應：下一輪再試 */ });
  run();
  const timer = setInterval(run, INTERVAL_MS);
  return () => clearInterval(timer);
}

// 直接執行：npm run keeper
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`▶ keeper 啟動：每 ${INTERVAL_MS / 1000} 秒檢查一次 ${RPC_URL}，按 Ctrl+C 結束`);
  startKeeper();
}
