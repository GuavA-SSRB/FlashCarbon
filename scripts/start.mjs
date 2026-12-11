// 一個指令啟動整個開發環境：Anvil → 部署合約 → keeper → 前端。
// 用法：npm start（按 Ctrl+C 會一起關掉 Anvil 和前端）
//
// - Anvil 和部署的指令直接讀根目錄 package.json 的 chain / deploy 腳本，參數永遠和 npm run chain / deploy 一致
// - Anvil 會把每個 RPC 呼叫都印出來（前端每秒輪詢，會洗掉前端的訊息），所以一般輸出寫到 anvil.log，錯誤訊息仍顯示在終端機
// - 結束時用 taskkill /T /F（Windows）或整個 process group（macOS / Linux）關掉子程式樹，不留孤兒程序占住 8545 / 5173
// - 子程式管理和埠號檢查放在 devenv.mjs，和 share.mjs 共用
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import {
  RPC_TIMEOUT_MS,
  RPC_URL,
  ensurePortFree,
  ensureRpcPortFree,
  fail,
  info,
  isShuttingDown,
  nodeCommands,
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

const WEB_PORT = 5173;
const LOG_FILE = join(root, "anvil.log");

setStopMessage("正在關閉 Anvil 和前端…");

async function main() {
  await ensureRpcPortFree("npm start", ["或者想繼續用舊的 Anvil，就改用分開執行：npm run deploy，再 npm run dev。"]);
  // Vite 遇到 5173 被占用會自動改用 5174，網址就跟提示對不上，所以先擋下來
  await ensurePortFree(WEB_PORT);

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
  onUnexpectedExit(anvil, "Anvil", "前端", "，請看 anvil.log");

  // d. 部署（和 npm run deploy 相同：forge script + sync-abi）
  info("部署合約並同步 ABI 到前端（第一次要編譯，約 40 秒）…");
  for (const args of nodeCommands("deploy")) {
    if (!(await run(args))) {
      if (isShuttingDown()) return;
      fail("部署失敗，請看上面的錯誤訊息。已關閉 Anvil。");
      shutdown(1);
      return;
    }
  }

  // e. keeper：沒有任何分頁開著的房間，過一段時間自動提前結束
  startKeeper();

  // f. 啟動前端（npm --prefix frontend run dev）
  info("啟動前端…");
  // stdout 改用 pipe 轉接後 Vite 會以為不是終端機而關掉顏色，用 FORCE_COLOR 打開（使用者設了 NO_COLOR 就尊重）
  const webEnv = process.env.NO_COLOR ? process.env : { ...process.env, FORCE_COLOR: "1" };
  const web = startNpm(["--prefix", "frontend", "run", "dev"], {
    stdio: ["inherit", "pipe", "inherit"],
    env: webEnv,
  });

  // g. 等 Vite 印出網址後，再顯示提示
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
