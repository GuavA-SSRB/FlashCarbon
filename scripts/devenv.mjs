// start.mjs 和 share.mjs 共用的工具：子程式管理、package.json 腳本解析、埠號與 RPC 檢查。
// 匯入這個模組時會註冊 SIGINT / SIGTERM / SIGHUP 處理：Ctrl+C 會關掉所有用 start() 開的子程式。
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const isWin = process.platform === "win32";
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

export const RPC_PORT = 8545;
export const RPC_URL = `http://127.0.0.1:${RPC_PORT}`;
export const RPC_TIMEOUT_MS = 30_000;

const children = new Set();
let shuttingDown = false;
let stopMessage = "正在關閉所有子程式…";

export const info = (msg) => console.log(`\n▶ ${msg}`);
export const fail = (msg) => console.error(`\n✖ ${msg}`);
export const isShuttingDown = () => shuttingDown;

/// 設定 Ctrl+C 時印出的訊息，例如「正在關閉 Anvil 和前端…」
export function setStopMessage(msg) {
  stopMessage = msg;
}

// ───────────── 指令解析：把 package.json 裡的 "node a b && node c" 拆成 [[a, b], [c]] ─────────────
export function nodeCommands(name) {
  const script = pkg.scripts?.[name];
  if (!script) throw new Error(`package.json 沒有 ${name} 腳本`);
  return script.split("&&").map((part) => {
    const tokens = part.trim().split(/\s+/);
    if (tokens[0] !== "node" || tokens.some((t) => /["'`$%]/.test(t))) {
      throw new Error(`看不懂 package.json 的 ${name} 腳本（只支援「node 檔案 參數…」用 && 串接）：${script}`);
    }
    return tokens.slice(1);
  });
}

// ───────────── 子程式管理 ─────────────
export function start(cmd, args, opts = {}) {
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

const cleanups = [];
/// 結束時要額外做的事（例如關掉 RPC 過濾器）
export function onShutdown(fn) {
  cleanups.push(fn);
}

export function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (children.size > 0) console.log(`\n■ ${stopMessage}`);
  for (const child of [...children]) killTree(child);
  for (const fn of cleanups) {
    try {
      fn();
    } catch {
      // 結束中，忽略
    }
  }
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
export function onUnexpectedExit(child, name, otherName, hint = "") {
  child.on("exit", (code) => {
    setTimeout(() => {
      if (shuttingDown) return;
      fail(`${name} 意外結束（結束代碼 ${code}）${hint}。一起關閉${otherName}。`);
      shutdown(1);
    }, 500);
  });
}

/// 執行一個會自己結束的 node 指令（部署用），成功回傳 true
export function run(args, opts = {}) {
  return new Promise((resolve) => {
    const child = start(process.execPath, args, { stdio: "inherit", ...opts });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
  });
}

/// 執行 npm 指令。用 npm start / npm run share 執行時，直接用 npm 的 JS 進入點，避開 Windows 的 npm.cmd
export function startNpm(npmArgs, opts = {}) {
  const npmCli = process.env.npm_execpath;
  return npmCli && /\.c?js$/.test(npmCli)
    ? start(process.execPath, [npmCli, ...npmArgs], opts)
    : start("npm", npmArgs, { shell: true, ...opts });
}

// ───────────── 埠號與 RPC 檢查 ─────────────
export function portInUse(port, host) {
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

export async function chainId(url = RPC_URL, timeoutMs = 1000) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return (await res.json()).result ?? null;
  } catch {
    return null;
  }
}

export function howToFreePort(port) {
  return isWin
    ? [
        `  - 如果是另一個終端機開著 npm start / npm run share / npm run chain / npm run dev，到那個視窗按 Ctrl+C`,
        `  - 找不到那個視窗的話，用 PowerShell 找出占用的程式並關掉：`,
        `      netstat -ano | findstr :${port}`,
        `      taskkill /PID <最後一欄的 PID> /T /F`,
      ]
    : [
        `  - 如果是另一個終端機開著 npm start / npm run share / npm run chain / npm run dev，到那個視窗按 Ctrl+C`,
        `  - 找不到那個視窗的話：lsof -i :${port} 找出 PID，再 kill <PID>`,
      ];
}

/// 8545 已被占用時停下來，說明怎麼關掉舊的
export async function ensureRpcPortFree(scriptName, extra = []) {
  if (!(await portInUse(RPC_PORT, "127.0.0.1"))) return;
  const id = await chainId();
  fail(
    [
      id === "0x7a69"
        ? `${RPC_PORT} 埠已經有一條 Anvil 本機鏈在跑（可能是之前的 npm start、npm run share 或 npm run chain 沒關）。`
        : `${RPC_PORT} 埠已經被其他程式占用。`,
      `${scriptName} 會自己開一條新的 Anvil，請先關掉舊的：`,
      ...howToFreePort(RPC_PORT),
      ...extra,
    ].join("\n"),
  );
  process.exit(1);
}

export async function ensurePortFree(port) {
  if ((await portInUse(port, "127.0.0.1")) || (await portInUse(port, "::1"))) {
    fail([`${port} 埠已經被占用（可能是之前的前端沒關）。請先關掉：`, ...howToFreePort(port)].join("\n"));
    process.exit(1);
  }
}

export async function waitForRpc(proc, url = RPC_URL, timeoutMs = RPC_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc && proc.exitCode !== null) return false;
    if (await chainId(url, 3000)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}
