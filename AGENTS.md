# AGENTS.md

給 AI coding agent（Claude Code、Codex、Cursor 等）的專案規則。安裝與遊戲規則請看 [README.md](README.md)，這裡只寫改程式時容易出錯的地方。

## 專案概要

FlashCarbon 碳權博弈大富翁：區塊鏈與代幣經濟課程的期末專案。

- `contracts/`：Foundry 專案（Solidity 0.8.28、OpenZeppelin 5）。`contracts/lib/` 是 git submodule，**不要修改**。
- `frontend/`：Vite + React 19 + TypeScript + viem，用「房號＋綽號＋密碼」推導的臨時錢包連本機 Anvil（chainId 31337）。
- `scripts/`：`start.mjs`（一鍵啟動）、`share.mjs`（透過 Cloudflare tunnel 公開分享）、`devenv.mjs`（前兩者共用的子程式管理與埠號檢查）、`keeper.mjs`（定時替閒置房間呼叫 `endGame`，前兩者都會啟動）、`sync-abi.mjs`（ABI 同步）、`foundry.mjs`（Foundry 指令包裝）、`balance-sim.mjs`（數值平衡模擬器，不連鏈）。

## 常用指令（都在根目錄執行）

| 目的 | 指令 |
|---|---|
| 合約測試（先檢查合約大小） | `npm run test` |
| 前端型別檢查 | `npm --prefix frontend run typecheck` |
| 前端測試（Vitest） | `npm --prefix frontend test` |
| 部署並同步 ABI（需要 Anvil 在跑） | `npm run deploy` |
| 全部啟動 | `npm start` |
| 公開給不同網路的人玩（需要 cloudflared） | `npm run share` |
| 數值平衡模擬（座位、路線、人數） | `npm run sim`（可加 `-- '{"WIN_CHIPS":13000}'` 覆寫參數） |

- **一律透過 npm 腳本或 `node scripts/foundry.mjs forge …` 呼叫 Foundry**，不要直接打 `forge` / `anvil`：Windows 上裝了 Laravel Herd 時，PATH 裡的 `forge` 會是 Laravel Forge CLI。
- 提交前至少跑過 `npm run test`、typecheck 和 `npm --prefix frontend test`，都要通過。
- typecheck 需要 `frontend/src/contracts/deployment.json` 存在（`chain.ts` 會 import 它）。剛 clone、還沒部署過時，會出現 `Cannot find module './contracts/deployment.json'`，這不是程式錯誤：先 `npm run chain` 再 `npm run deploy` 產生它，或直接跑一次 `npm start`。

## 自動產生的檔案

- `frontend/src/contracts/abis.ts`：由 `scripts/sync-abi.mjs` 產生，**不要手動修改**。改了合約的函式、事件或 error 簽章後，要跑 `npm run deploy` 重新產生，並把新的 `abis.ts` 一起提交（固定 LF 換行，見 `.gitattributes`）。
- `frontend/src/contracts/deployment.json`：由 `contracts/script/Deploy.s.sol` 產生，已被 `.gitignore`，**不要加入版本控制**。
- `frontend/dist/`、`contracts/out/`、`contracts/cache/`、`anvil.log` 都是產物，不要提交。

## 必須保持同步的地方

改了以下任何一邊，另一邊也要一起改：

1. **規則數值**：寫在 `contracts/src/MonopolyCore.sol` 最上方的常數；議會法案的數值寫在 `contracts/src/GreenDAO.sol` 的常數（對應 `rules.ts` 的 `HEAVY_TAX_PCT`、`SEIZE_CARBON`、`DIVIDEND`、`CLEAN_BONUS`，法案順序和說明對應 `board.ts` 的 `BILLS`）。改了要同步 README「目前實作的規則」、`HOW_TO_PLAY.md`，以及前端寫死的數值與說明文字（例如 `Actions.tsx` 裡的利息、上限、手續費、碳權閃電貸的預估算法與一鍵填入；`useGame.ts` 的 `WIN_CHIPS`、`WIN_RETIRED`、`NET_ZERO_WINDOW`、`NET_ZERO_CLEAN`、`FUEL_SMOKE`、`SMOKE_CUT` 與 `retireCounted`、`MAX_PLAYERS`；`board.ts` 的 `ECO_YIELD`、`COMMERCE_YIELD_PCT`；`board.ts` 的 `PLAYER_COLORS` 數量要等於 `MAX_PLAYERS`；`rules.ts` 的其他常數與技能數值；`RulesModal.tsx` 的規則敘述；`scripts/balance-sim.mjs` 的 `RULES`）。調整平衡時先用 `npm run sim` 比較改前改後，把結果寫進 README「已知限制」。
2. **AMM 報價**：`frontend/src/useGame.ts` 的 `quoteBuy`、`quoteSell` 和手續費必須和合約的 `quoteBuy`、`quoteSell`、`AMM_FEE_BPS` 算法一致（包含捨入方向）。兩個交易所共用同一套算法；`board.ts` 的 `poolOfTile`（第 0～11 格森林、12～23 格城市）要和合約的 `poolOfTile` 一致。
3. **棋盤**：`frontend/src/board.ts` 的格子、價格、`landPrice`、`tileValue`、`rentOf`、`takeoverPrice`、`raisedLandPrice` 必須和合約的 `tileInfo`、`landPrice`、`tileValue`、`rentOf`、`_changeHands` 一致。地價存在鏈上（`getLand`），前端的這幾個函式都以「目前地價」為輸入，不要改回用基礎價計算。易手時付的是含升級的目前價值 × 120%，但只有地價本身漲 120%（升級部分照公式推算），不要把成交價直接寫成新地價，否則升級會重複計算。
4. **錯誤訊息**：合約新增 custom error 時，要在 `frontend/src/chain.ts` 的錯誤翻譯表（`ERROR_TEXT`）補上中文和英文訊息（用 `tr("中文", "English")`）。
5. **測試數量**：README 專案結構寫了測試數量，新增或刪除測試時一起更新。
6. **企畫書差距**：README「已知限制與下一步」是對照企畫書的待辦清單，完成或新增限制時要更新。
7. **技能閃電貸預覽**：`frontend/src/flashPreview.ts` 照 `flashCombo`、`_useSkill` 的順序模擬（每個技能前重新判斷護盾、首富用當下松果判斷）。改了技能算法、順序或檢查條件，要一起改，否則預覽會和上鏈結果不一致。`flashPreview.test.ts` 的情境對照合約的同名測試，合約測試的數字改了也要一起改。
8. **遊戲紀錄的松果變化**：`frontend/src/balanceLog.ts` 照事件金額推算每一行的前後餘額（例如升級直接用 `TileUpgraded` 事件的 `cost`、高價收購 `TileTakenOver` 是收購者付 `price` 給原地主、環境罰款不夠就扣光、議會法案的 `BillPaid` 是 `from` 付給 `to` 每人 `each`（`from` 是 0 表示國庫撥款））。金額會隨地價變動的事件，要在事件裡帶上實際金額，不要在前端推算。改了這些事件會動到松果的算法，或新增會動到松果的事件，要一起改 `deltas` 和 `touchesChips`；算不準時會退回「在區塊最後一行列總變化」，不會顯示錯的數字，但逐行的說明就不見了。

## 合約慣例

- 每個規則變更都要在 `contracts/test/FlashCarbon.t.sol` 補測試。測試合約用 `h_` 開頭的 helper（`h_setChips`、`h_setSmoke`、`h_setTile` 等）直接設定狀態，不要為了測試去改正式合約的權限。
- 驗證 revert 用 `vm.expectRevert(abi.encodeWithSelector(...))`，連參數一起檢查。
- 閃電貸 `flashCombo` 和碳權閃電貸 `carbonFlash` 都靠整筆交易 revert 來保證原子性，修改時要確認「還不出錢 → 所有狀態（含黑煙、池子）回滾」的測試仍然通過。
- `carbonFlash` 結束時玩家的碳權數量必須和開始時一樣（`CarbonChanged`），它只能用來跨池套利；不要讓它變成繞過「一般買賣只能在所在半邊交易所」的後門。
- 淨零勝利只在自己的回合結束時（`_settleTurnEnd`，含被跳過的回合）判定；資本家勝利在 `_checkWin` 隨時判定。新增會讓松果增加的行動時，記得呼叫 `_checkWin`。
- 碳債鎖定（黑煙 > `SMOKE_LOCK`）時只能交易、銷毀碳權、用碳權閃電貸或結束回合；新增「目前玩家的主動行動」時，要決定是否也受鎖定限制。
- 新增玩家的主動行動時，要加上 `countsAsAction`，否則正在操作的人會被當成離線。回合期限一律用 `turnDeadline`（離線 15 秒、沒操作 60 秒、操作過 120 秒），不要自己用 `turnStartedAt` 加秒數。
- BOT 代打（`_botTurn`）和玩家共用同一套內部函式（`_roll`、`_buyTile`、`_upgrade`、`_buy`、`_sell`、`_retire`），這些函式一律用參數 `who`，不要用 `msg.sender`（BOT 回合的 `msg.sender` 是觸發的人）。BOT 的每一步都要先確認做得到，revert 會讓遊戲卡住；改了要確認 `testFuzz_BotTurnAlwaysCompletes` 仍然通過。
- `MonopolyCore` 接近 EIP-170 上限（24,576 bytes），超過就不能部署。`npm run test` 會先跑 `forge build --sizes`，超過上限時直接失敗；新增功能前先看剩餘空間（Runtime Margin）。只有合約內部用到的常數和 view/pure 函式用 `internal`，測試要讀就在 `TestCore` 加 `h_` 包裝函式；修飾子只呼叫一個內部函式，不要把檢查寫在修飾子裡。
- keeper 不能有特權：能不能結束由合約的 `endGame` 判斷，keeper 只先用 `eth_call` 模擬、成功才送出，不要在 keeper 裡重寫條件，也不要為它加管理員權限。
- 合約之間的權限：`CarbonToken` 只聽 `MonopolyCore`（`setGame`），法案只能由 `GreenDAO` 呼叫（`NotDao`）。
- 議會法案的算法寫在 `GreenDAO._apply`，`MonopolyCore` 只放議會專用的通用入口（`daoPay`、`daoGiveCarbon`、`daoSeize`、`daoBuyPools`）。法案會在最後一位玩家的 `endTurn` / `skipTurn` 裡結算，所以法案和這些入口都不能 revert，否則遊戲會卡住；新增法案要加進 `test_EveryBillSettlesAtRoundEnd`。

## 前端慣例

- 交易一律帶固定的 `GAS_LIMIT`（見 `chain.ts` 註解：擲骰結果會影響 gas，自動估算不準），不要改成自動估算。
- 送交易一律經過 `App.tsx` 的 `enqueue`（按鈕用 `act` 就會排隊，各畫面元件都從 props 拿 `act`）：背景的離線回報（`checkIn`、`leaveTable`）和玩家操作共用同一個錢包，同時送會搶 nonce。
- 前端每秒輪詢鏈上狀態（`useGame.ts`），不要改成依賴 WebSocket 或事件訂閱。
- 玩家私鑰由 `chain.ts` 的 `deriveKey`（合約地址＋房號＋綽號＋密碼）推導，存在 sessionStorage、以房號區分；不要改成 localStorage，否則同一個瀏覽器的分頁會共用錢包。沒有入座的分頁是觀戰，`myAddress()` 會是 `undefined`，讀鏈上資料時不能假設一定有玩家地址。
- 綽號長度上限 `MAX_NICKNAME_BYTES` 前端（`chain.ts`）和合約要一致。
- 碳權買賣（含碳權閃電貸的每一步）一律帶滑點保護：用 `useGame.ts` 的 `maxIn` / `minOut` 算上下限，不要傳 0 或無上限。
- RPC 位址由 `location.hostname` 推出（區網其他電腦也能連），不要寫死 `localhost`。`npm run share` 用 `VITE_RPC_URL=/rpc` 打包，`chain.ts` 會把相對路徑換成完整網址。
- 介面支援繁體中文和英文（`i18n.ts`，每個分頁各自記住語言，存在 sessionStorage）。新增或修改玩家看得到的文字（按鈕、提示、錯誤訊息、遊戲紀錄、規則說明）一律用 `tr("中文", "English")` 兩種語言都寫，不要只寫中文；要帶數字或名字時用 `{0}`、`{1}` 佔位（`tr("松果不足：需要 {0}", "Not enough pinecones: need {0}", cost)`），不要用字串相加，兩種語言的語序不同。
- 模組層級的常數不會隨語言重新計算：放在常數裡的文字要寫成 getter（例如 `board.ts` 的 `get name() { return tr(…); }`）或函式，元件裡直接呼叫 `tr()` 就好（`App.tsx` 用 `useLanguage()` 在切換時重畫）。先 `throw`、之後才顯示的錯誤用 `LocalizedError`，切換語言時才會跟著換。
- 前端新增用到的 RPC 方法時，要加進 `scripts/share.mjs` 的 `READ_METHODS` 或 `WRITE_METHODS` 白名單，否則 `npm run share` 時會被擋。

## 寫作慣例

- 程式註解、commit 訊息、PR 說明都用**繁體中文**；UI 文字中英文都要寫（見前端慣例），中文是主要語言，用語跟現有程式一致（松果、黑煙、碳權葉片 cTON、保護區、森林議會）。
- commit 訊息一行說清楚做了什麼，例如「新增高價收購，踩到別人的地可以用目前地價 120% 買下」。
- 用 feature branch 開 PR，不要直接推到 main。
