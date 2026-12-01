// 一個指令啟動整個開發環境：Anvil → 部署合約 → 前端。
// 用法：npm start（按 Ctrl+C 會一起關掉 Anvil 和前端）
//
// - Anvil 和部署的指令直接讀根目錄 package.json 的 chain / deploy 腳本，參數永遠和 npm run chain / deploy 一致
// - Anvil 會把每個 RPC 呼叫都印出來（前端每秒輪詢，會洗掉前端的訊息），所以一般輸出寫到 anvil.log，錯誤訊息仍顯示在終端機
// - 結束時用 taskkill /T /F（Windows）或整個 process group（macOS / Linux）關掉子程式樹，不留孤兒程序占住 8545 / 5173
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, readFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const isWin = process.platform === "win32";

const RPC_PORT = 8545;
const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
const WEB_PORT = 5173;
const RPC_TIMEOUT_MS = 30_000;
const LOG_FILE = join(root, "anvil.log");

const children = new Set();
let shuttingDown = false;

const info = (msg) => console.log(`\n▶ ${msg}`);
const fail = (msg) => console.error(`\n✖ ${msg}`);

// ───────────── 指令解析：把 package.json 裡的 "node a b && node c" 拆成 [[a, b], [c]] ─────────────
function nodeCommands(name) {
  const script = pkg.scripts?.[name];
  if (!script) throw new Error(`package.json 沒有 ${name} 腳本`);
  return script.split("&&").map((part) => {
    const tokens = part.trim().split(/\s+/);
    if (tokens[0] !== "node" || tokens.some((t) => /["'`$%]/.test(t))) {
      throw new Error(`看不懂 package.json 的 ${name} 腳本（start.mjs 只支援「node 檔案 參數…」用 && 串接）：${script}`);
    }
    return tokens.slice(1);
  });
}

// ───────────── 子程式管理 ─────────────
function start(cmd, args, opts = {}) {
  const child = spawn(cmd, args, {
    cwd: root,
    windowsHide: true,
    detached: !isWin, // macOS / Linux：自成一個 process group，才能整組關掉
    ...opts,
  });
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
}

function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (isWin) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (children.size > 0) console.log("\n■ 正在關閉 Anvil 和前端…");
  for (const child of [...children]) killTree(child);
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGHUP", () => shutdown(0)); // Windows：直接關掉終端機視窗
process.on("uncaughtException", (err) => {
  fail(err.stack ?? String(err));
  shutdown(1);
});

/// 常駐的子程式結束時，關掉其他所有子程式。
/// Windows 上按 Ctrl+C 時，子程式也會同時收到中斷而結束，可能比我們的 SIGINT 處理還早，
/// 所以稍等一下，確認不是使用者按 Ctrl+C 才當成意外結束。
function onUnexpectedExit(child, name, otherName) {
  child.on("exit", (code) => {
    setTimeout(() => {
      if (shuttingDown) return;
      fail(`${name} 意外結束（結束代碼 ${code}）${name === "Anvil" ? "，請看 anvil.log" : ""}。一起關閉${otherName}。`);
      shutdown(1);
    }, 500);
  });
}

/// 執行一個會自己結束的指令（部署用），成功回傳 true
function run(args) {
  return new Promise((resolve) => {
    const child = start(process.execPath, args, { stdio: "inherit" });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
  });
}

// ───────────── 埠號與 RPC 檢查 ─────────────
function portInUse(port, host) {
  return new Promise((resolve) => {
    const socket = connect({ port, host });
    socket.setTimeout(1000);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
}

async function chainId() {
  try {
    const res = await fetch(RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(1000),
    });
    return (await res.json()).result ?? null;
  } catch {
    return null;
  }
}

function howToFreePort(port) {
  return isWin
    ? [
        `  - 如果是另一個終端機開著 npm start / npm run chain / npm run dev，到那個視窗按 Ctrl+C`,
        `  - 找不到那個視窗的話，用 PowerShell 找出占用的程式並關掉：`,
        `      netstat -ano | findstr :${port}`,
        `      taskkill /PID <最後一欄的 PID> /T /F`,
      ]
    : [
        `  - 如果是另一個終端機開著 npm start / npm run chain / npm run dev，到那個視窗按 Ctrl+C`,
        `  - 找不到那個視窗的話：lsof -i :${port} 找出 PID，再 kill <PID>`,
      ];
}

async function checkPorts() {
  if (await portInUse(RPC_PORT, "127.0.0.1")) {
    const id = await chainId();
    fail(
      [
        id === "0x7a69"
          ? `${RPC_PORT} 埠已經有一條 Anvil 本機鏈在跑（可能是之前的 npm start 或 npm run chain 沒關）。`
          : `${RPC_PORT} 埠已經被其他程式占用。`,
        "npm start 會自己開一條新的 Anvil，請先關掉舊的：",
        ...howToFreePort(RPC_PORT),
        "或者想繼續用舊的 Anvil，就改用分開執行：npm run deploy，再 npm run dev。",
      ].join("\n"),
    );
    process.exit(1);
  }
  // Vite 遇到 5173 被占用會自動改用 5174，網址就跟提示對不上，所以先擋下來
  if ((await portInUse(WEB_PORT, "127.0.0.1")) || (await portInUse(WEB_PORT, "::1"))) {
    fail([`${WEB_PORT} 埠已經被占用（可能是之前的前端沒關）。請先關掉：`, ...howToFreePort(WEB_PORT)].join("\n"));
    process.exit(1);
  }
}

async function waitForRpc(anvil) {
  const deadline = Date.now() + RPC_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (anvil.exitCode !== null) return false;
    if (await chainId()) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

// ───────────── 主流程 ─────────────
async function main() {
  await checkPorts();

  // b. 啟動 Anvil（參數來自 package.json 的 chain 腳本）
  const [chainArgs] = nodeCommands("chain");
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

  // c. 等 JSON-RPC 有回應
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
  onUnexpectedExit(anvil, "Anvil", "前端");

  // d. 部署（和 npm run deploy 相同：forge script + sync-abi）
  info("部署合約並同步 ABI 到前端（第一次要編譯，約 40 秒）…");
  for (const args of nodeCommands("deploy")) {
    if (!(await run(args))) {
      if (shuttingDown) return;
      fail("部署失敗，請看上面的錯誤訊息。已關閉 Anvil。");
      shutdown(1);
      return;
    }
  }

  // e. 啟動前端（npm --prefix frontend run dev）
  info("啟動前端…");
  const npmArgs = ["--prefix", "frontend", "run", "dev"];
  // stdout 改用 pipe 轉接後 Vite 會以為不是終端機而關掉顏色，用 FORCE_COLOR 打開（使用者設了 NO_COLOR 就尊重）
  const webEnv = process.env.NO_COLOR ? process.env : { ...process.env, FORCE_COLOR: "1" };
  const npmCli = process.env.npm_execpath; // 用 npm start 執行時，npm 會告訴我們它的 JS 進入點
  const web =
    npmCli && /\.c?js$/.test(npmCli)
      ? start(process.execPath, [npmCli, ...npmArgs], {
          stdio: ["inherit", "pipe", "inherit"],
          env: webEnv,
        })
      : start("npm", npmArgs, {
          stdio: ["inherit", "pipe", "inherit"],
          env: webEnv,
          shell: true,
        });

  // f. 等 Vite 印出網址後，再顯示提示
  let hinted = false;
  web.stdout.on("data", (d) => {
    process.stdout.write(d);
    if (!hinted && /Local/.test(String(d))) {
      hinted = true;
      console.log(
        [
          "",
          "════════════════════════════════════════════════════════",
          `  🌲 FlashCarbon 開發環境已啟動`,
          `  打開 http://localhost:${WEB_PORT}，每個分頁就是一位玩家`,
          "  按 Ctrl+C 會一起關掉 Anvil 和前端",
          "════════════════════════════════════════════════════════",
          "",
        ].join("\n"),
      );
    }
  });
  web.on("error", (err) => {
    fail(`無法啟動前端：${err.message}（跑過 npm run setup 了嗎？）`);
    shutdown(1);
  });
  onUnexpectedExit(web, "前端", " Anvil");
}

main().catch((err) => {
  fail(err.stack ?? String(err));
  shutdown(1);
});
