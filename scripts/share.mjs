// 讓不在同一個網路的人也能玩：Anvil → 部署 → 打包前端 → 分享伺服器 → 一條 Cloudflare 臨時 tunnel。
// 用法：npm run share（需要先安裝 cloudflared；按 Ctrl+C 會關掉所有東西，網址也會跟著失效）
//
// 和 npm start 不一樣的地方（都是為了公開到網路上時比較安全）：
// - Anvil 只綁 127.0.0.1，區網的其他電腦連不到，只能經過 tunnel
// - 分享伺服器（這個檔案裡的 node http server，只綁 127.0.0.1）同時提供兩樣東西，所以只要一條 tunnel：
//   - /rpc：RPC 過濾器，只放行前端需要的方法，擋掉 anvil_setStorageAt 這類作弊指令，
//     以及用 Anvil 內建帳號代簽的 eth_sendTransaction
//   - 其他路徑：vite build 打包好的靜態檔案（frontend/dist）；不把 Vite 開發伺服器公開出去
import { spawnSync } from "node:child_process";
import { createReadStream, createWriteStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import {
  RPC_TIMEOUT_MS,
  RPC_URL,
  ensureRpcPortFree,
  fail,
  info,
  isShuttingDown,
  isWin,
  nodeCommands,
  onShutdown,
  onUnexpectedExit,
  root,
  run,
  setStopMessage,
  shutdown,
  start,
  startNpm,
  waitForRpc,
} from "./devenv.mjs";
import { startKeeper } from "./keeper.mjs";

const TUNNEL_TIMEOUT_MS = 90_000;
const TUNNEL_RETRIES = 5; // Cloudflare 臨時 tunnel 偶爾回 429（太多人在申請），等一下再試
const RPC_PATH = "/rpc";
const DIST = join(root, "frontend", "dist");
const LOG_FILE = join(root, "anvil.log");

setStopMessage("正在關閉 Anvil 和 tunnel…");

// ───────────── RPC 過濾器 ─────────────
// 前端（viem）會用到的唯讀方法
const READ_METHODS = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_call",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getBalance",
  "eth_getCode",
  "eth_getLogs",
  "eth_getTransactionCount",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "net_version",
  "web3_clientVersion",
]);
// 會改變狀態、但只能用自己簽好的交易：Burner Wallet 送交易用的
const WRITE_METHODS = new Set(["eth_sendRawTransaction"]);
// 臨時錢包的水龍頭（chain.ts 的 ensureGas）：只准補到 100 ETH 以內，ETH 只拿來付手續費，跟遊戲輸贏無關
const MAX_FAUCET_WEI = 100n * 10n ** 18n;
const MAX_BODY_BYTES = 256 * 1024;

function rejectReason(call) {
  const method = call?.method;
  if (typeof method !== "string") return "格式錯誤";
  if (READ_METHODS.has(method) || WRITE_METHODS.has(method)) return null;
  if (method === "anvil_setBalance") {
    try {
      return BigInt(call.params?.[1]) <= MAX_FAUCET_WEI ? null : "anvil_setBalance 超過上限";
    } catch {
      return "anvil_setBalance 參數錯誤";
    }
  }
  return `不開放的方法 ${method}`;
}

function handleRpc(req, res) {
  if (req.method !== "POST") return res.writeHead(405).end();
  const chunks = [];
  let size = 0;
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BODY_BYTES) {
      res.writeHead(413).end();
      req.destroy();
    } else chunks.push(c);
  });
  req.on("end", async () => {
    if (res.writableEnded) return;
    const body = Buffer.concat(chunks).toString("utf8");
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return res.writeHead(400).end();
    }
    const calls = Array.isArray(parsed) ? parsed : [parsed];
    const blocked = calls.map(rejectReason).find((r) => r);
    if (blocked) {
      const errorOf = (c) => ({ jsonrpc: "2.0", id: c?.id ?? null, error: { code: -32601, message: blocked } });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(Array.isArray(parsed) ? calls.map(errorOf) : errorOf(parsed)));
    }
    try {
      const upstream = await fetch(RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(30_000),
      });
      res.writeHead(upstream.status, { "Content-Type": "application/json" });
      res.end(await upstream.text());
    } catch {
      res.writeHead(502).end();
    }
  });
}

// ───────────── 靜態檔案（frontend/dist） ─────────────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function handleStatic(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
  } catch {
    return res.writeHead(400).end();
  }
  // 只能讀 frontend/dist 底下的檔案：正規化後還要確認沒有跳出 dist（擋 ../）
  const file = normalize(join(DIST, pathname === "/" ? "index.html" : pathname));
  if (file !== DIST && !file.startsWith(DIST + sep)) return res.writeHead(403).end();
  let target = file;
  try {
    if (!statSync(target).isFile()) throw new Error();
  } catch {
    target = join(DIST, "index.html"); // 單頁應用：找不到的路徑都回首頁
  }
  res.writeHead(200, {
    "Content-Type": MIME[extname(target)] ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(target).pipe(res);
}

function startShareServer() {
  const server = createServer((req, res) => {
    if (req.url === RPC_PATH || req.url?.startsWith(`${RPC_PATH}?`)) handleRpc(req, res);
    else handleStatic(req, res);
  });
  return new Promise((resolve) => {
    // 埠號給 0，讓系統挑一個空的；只綁 127.0.0.1，只有本機和 cloudflared 連得到
    server.listen(0, "127.0.0.1", () => {
      onShutdown(() => server.close());
      resolve(server.address().port);
    });
  });
}

// ───────────── Cloudflare 臨時 tunnel ─────────────
function hasCloudflared() {
  const r = spawnSync("cloudflared", ["--version"], { stdio: "ignore", shell: isWin, windowsHide: true });
  return r.status === 0;
}

/// 開一條 Cloudflare quick tunnel（不用註冊帳號），回傳它的公開網址；被限流（429）時回傳 null
function openTunnelOnce(localUrl) {
  return new Promise((resolve, reject) => {
    const tunnel = start("cloudflared", ["tunnel", "--no-autoupdate", "--url", localUrl], {
      stdio: ["ignore", "pipe", "pipe"],
      shell: isWin,
    });
    const recent = [];
    let found = false;
    let rateLimited = false;
    const onData = (d) => {
      const text = String(d);
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) recent.push(line);
        if (recent.length > 20) recent.shift();
      }
      if (/status 429/.test(text)) rateLimited = true;
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && !found) {
        found = true;
        onUnexpectedExit(tunnel, "tunnel", " Anvil");
        resolve(m[0]);
      }
    };
    tunnel.stdout.on("data", onData);
    tunnel.stderr.on("data", onData);
    tunnel.on("error", (err) => reject(new Error(`無法啟動 cloudflared：${err.message}`)));
    tunnel.on("exit", (code) => {
      if (found) return;
      if (rateLimited) resolve(null);
      else reject(new Error(`cloudflared 結束了（結束代碼 ${code}），最後的訊息：\n${recent.join("\n")}`));
    });
    setTimeout(() => {
      if (!found) reject(new Error(`等了 ${TUNNEL_TIMEOUT_MS / 1000} 秒還拿不到 tunnel 的網址：\n${recent.join("\n")}`));
    }, TUNNEL_TIMEOUT_MS);
  });
}

async function openTunnel(localUrl) {
  for (let i = 1; i <= TUNNEL_RETRIES; i++) {
    const url = await openTunnelOnce(localUrl);
    if (url) return url;
    const wait = 5 * i;
    info(`Cloudflare 暫時拒絕建立 tunnel（429，申請的人太多），${wait} 秒後重試（${i}/${TUNNEL_RETRIES}）…`);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
  throw new Error(`Cloudflare 連續 ${TUNNEL_RETRIES} 次拒絕建立 tunnel（429），請過幾分鐘再試。`);
}

/// 新開的 tunnel 網址要等 DNS 生效，等到網頁和 RPC 都真的連得到再往下走
async function waitForTunnel(url) {
  const deadline = Date.now() + TUNNEL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok && (await waitForRpc(null, `${url}${RPC_PATH}`, 5000))) return true;
    } catch {
      // DNS 還沒生效，再等一下
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

// ───────────── 主流程 ─────────────
async function main() {
  if (!hasCloudflared()) {
    fail(
      [
        "找不到 cloudflared，npm run share 要用它開公開網址。請先安裝：",
        "  - macOS：brew install cloudflared",
        "  - Windows：winget install --id Cloudflare.cloudflared（裝完重開終端機）",
        "  - Linux：https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/",
        "不用註冊 Cloudflare 帳號。",
      ].join("\n"),
    );
    process.exit(1);
  }
  await ensureRpcPortFree("npm run share", ["npm start 和 npm run share 不能同時開，兩個都會用到 8545。"]);

  // 1. 啟動 Anvil：參數來自 package.json 的 chain 腳本，但只綁 127.0.0.1
  const [chainArgs] = nodeCommands("chain");
  const hostAt = chainArgs.indexOf("--host");
  if (hostAt >= 0) chainArgs[hostAt + 1] = "127.0.0.1";
  else chainArgs.push("--host", "127.0.0.1");
  info(`啟動 Anvil 本機鏈（${chainArgs.slice(1).join(" ")}），詳細紀錄寫在 anvil.log`);
  const log = createWriteStream(LOG_FILE);
  const anvil = start(process.execPath, chainArgs, { stdio: ["ignore", "pipe", "pipe"] });
  anvil.stdout.pipe(log);
  anvil.stderr.on("data", (d) => {
    log.write(d);
    process.stderr.write(d);
  });
  anvil.on("error", (err) => {
    fail(`無法啟動 Anvil：${err.message}`);
    shutdown(1);
  });
  if (!(await waitForRpc(anvil))) {
    fail(
      anvil.exitCode !== null
        ? `Anvil 啟動失敗（結束代碼 ${anvil.exitCode}），請看上面的錯誤或 anvil.log。有裝 Foundry 嗎？`
        : `等了 ${RPC_TIMEOUT_MS / 1000} 秒，${RPC_URL} 還是沒有回應，請看 anvil.log。`,
    );
    shutdown(1);
    return;
  }
  info(`Anvil 已就緒：${RPC_URL}`);
  onUnexpectedExit(anvil, "Anvil", " tunnel", "，請看 anvil.log");

  // 2. 部署（和 npm run deploy 相同）
  info("部署合約並同步 ABI 到前端（第一次要編譯，約 40 秒）…");
  for (const args of nodeCommands("deploy")) {
    if (!(await run(args))) {
      if (isShuttingDown()) return;
      fail("部署失敗，請看上面的錯誤訊息。");
      shutdown(1);
      return;
    }
  }

  // keeper：沒有任何分頁開著的房間，過一段時間自動提前結束
  startKeeper();

  // 3. 打包前端：RPC 走同一個網址的 /rpc
  info("打包前端…");
  const build = startNpm(["--prefix", "frontend", "run", "build"], {
    stdio: "inherit",
    env: { ...process.env, VITE_RPC_URL: RPC_PATH },
  });
  const built = await new Promise((resolve) => {
    build.on("error", () => resolve(false));
    build.on("exit", (code) => resolve(code === 0));
  });
  if (!built) {
    if (isShuttingDown()) return;
    fail("前端打包失敗，請看上面的錯誤訊息。（跑過 npm run setup 了嗎？）");
    shutdown(1);
    return;
  }

  // 4. 分享伺服器 + tunnel
  const port = await startShareServer();
  info("開啟公開網址（Cloudflare tunnel）…");
  const url = await openTunnel(`http://127.0.0.1:${port}`);
  if (!(await waitForTunnel(url))) {
    fail(`tunnel（${url}）一直連不上，可能是網路擋了 Cloudflare，請稍後再試。`);
    shutdown(1);
    return;
  }

  console.log(
    [
      "",
      "════════════════════════════════════════════════════════",
      "  🌍 FlashCarbon 已公開，把這個網址傳給大家：",
      "",
      `     ${url}`,
      "",
      `  你自己也可以打開 http://127.0.0.1:${port}`,
      "  每個瀏覽器分頁就是一位玩家",
      "  按 Ctrl+C 會關掉所有東西，網址也會跟著失效",
      "════════════════════════════════════════════════════════",
      "",
    ].join("\n"),
  );
}

main().catch((err) => {
  fail(err.stack ?? String(err));
  shutdown(1);
});
