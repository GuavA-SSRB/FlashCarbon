# FlashCarbon 碳權博弈大富翁

> 🎲 **第一次玩？先看 [玩法說明](HOW_TO_PLAY.md)，3 分鐘看懂。**

區塊鏈與代幣經濟期末專案。所有遊戲帳本、閃電貸、碳權交易、議會投票都由智能合約執行，在本機鏈 (Anvil) 上用臨時錢包遊玩，不需要 MetaMask，也不需要真實資金。

## 技術組合

| 部分 | 工具 |
|---|---|
| 合約 | Solidity 0.8.28、Foundry（forge / anvil）、OpenZeppelin 5 |
| 前端 | Vite + React 19 + TypeScript、viem |
| 錢包 | Burner Wallet：每個瀏覽器分頁自動產生一把臨時私鑰，Anvil 自動補 ETH |

## 第一次使用

需要先安裝 [Node.js](https://nodejs.org/) 和 [Foundry](https://getfoundry.sh/)。下面的指令在 Windows（PowerShell）、macOS、Linux 都一樣。

組員從 Git 取得專案時，要連 submodule（forge-std、OpenZeppelin）一起抓：

```bash
git clone --recurse-submodules <repo 網址>
```

已經 clone 但 `contracts/lib/` 是空的話：

```bash
git submodule update --init --recursive
```

安裝前端套件：

```bash
npm run setup
```

## 每次開發／展示：一個指令

```bash
npm start
```

會依序做完這些事：

1. 檢查 8545 埠：已經有 Anvil 在跑（例如上次沒關）就停下來，告訴你怎麼關掉舊的
2. 啟動本機鏈 Anvil（參數和 `npm run chain` 相同），等它可以回應
3. 部署合約，並把地址和 ABI 寫進前端（和 `npm run deploy` 相同；第一次要編譯，約 40 秒）
4. 啟動前端

看到「開發環境已啟動」後，打開 <http://localhost:5173>。要結束時按 **Ctrl+C**，會一起關掉 Anvil 和前端。

Anvil 會把每一個 RPC 呼叫都印出來，所以 `npm start` 把它的紀錄寫到根目錄的 `anvil.log`（已加入 `.gitignore`），終端機只顯示部署和前端的訊息。

> **Anvil 每次啟動都是全新的鏈，舊房間會消失**：`npm start` 每次都會重開 Anvil 並重新部署；分開執行時重開 Anvil 或重新 `npm run deploy` 也一樣。新的合約裡沒有任何房間，要回大廳重新建立房間、重新加入。瀏覽器分頁不用重開，前端會自動讀到新的合約地址。

### 進階：分開執行

想讓 Anvil 一直開著、只重新部署或只重開前端時，可以開三個終端機分別執行：

```bash
npm run chain
```

```bash
npm run deploy
```

```bash
npm run dev
```

1. `npm run chain`：啟動本機鏈 Anvil（保持開著）。加了 `--block-time 1`，沒有交易時也每秒自動出一個區塊，讓鏈上的 `block.timestamp` 跟著現實時間走；否則投票 30 秒、回合 120 秒的超時判斷會卡住（見 issue #3）
2. `npm run deploy`：部署合約，並把地址和 ABI 寫進前端（**Anvil 每次重開都要重新部署**）
3. `npm run dev`：啟動前端，打開 <http://localhost:5173>

> **clone 之後一定要先 deploy**：`frontend/src/contracts/deployment.json`（合約地址）已經加入 `.gitignore`，由部署產生，不會跟著 Git 下載。用 `npm start` 會自動部署；分開執行時，沒部署過就跑 `npm run dev`，前端會因為找不到 `deployment.json` 而打不開。

在同一台電腦開 2～6 個瀏覽器分頁，每個分頁就是一位玩家。
同一個 Wi-Fi 的其他電腦可以打開 `http://<主機的 IP>:5173`，前端會自動連到主機的 Anvil（Windows 防火牆可能要允許 5173 和 8545 埠）。

> `npm start` 會讓 8545 和 5173 對整個區網開放。在學校、咖啡廳這類公共 Wi-Fi 上，同一個網路的陌生人也連得到，玩完記得關掉。

## 讓不在同一個網路的人一起玩：`npm run share`

由一台電腦當主機，透過 Cloudflare 的臨時 tunnel 產生一個公開網址，其他人用瀏覽器打開就能玩，什麼都不用裝。

主機要先安裝 [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)（不用註冊帳號）：

- macOS：`brew install cloudflared`
- Windows：`winget install --id Cloudflare.cloudflared`（裝完重開終端機）

然後執行：

```bash
npm run share
```

看到「FlashCarbon 已公開」後，把印出來的 `https://….trycloudflare.com` 網址傳給大家。按 **Ctrl+C** 會關掉所有東西，網址也會跟著失效；每次執行的網址都不一樣。

為了公開到網路上比較安全，`npm run share` 和 `npm start` 有這些不同：

- Anvil 只綁 `127.0.0.1`，對外只開一個網址：網頁和鏈都經過同一條 tunnel（鏈在 `/rpc`）
- `/rpc` 只放行前端需要的 RPC 方法，擋掉 `anvil_setStorageAt` 這類能直接改遊戲狀態的指令，也擋掉用 Anvil 內建帳號代簽的 `eth_sendTransaction`；水龍頭 `anvil_setBalance` 只准補到 100 ETH 以內
- 前端先用 `vite build` 打包，只提供 `frontend/dist` 的靜態檔案，不公開 Vite 開發伺服器

仍然要注意：拿到網址的人都能進來玩，也可能大量發請求拖慢主機。不用時就關掉，不要長時間開著。`npm start` 和 `npm run share` 都會用到 8545，不能同時開。Cloudflare 偶爾會回 429（臨時 tunnel 申請的人太多），腳本會自動重試幾次；一直失敗就過幾分鐘再試。

跑合約測試：

```bash
npm run test
```

> **Windows 注意**：如果電腦裝了 Laravel Herd，終端機裡打 `forge` 會跑到 Laravel 的 Forge CLI。
> 所以 npm 腳本都透過 `scripts/foundry.mjs` 直接呼叫 `~/.foundry/bin/forge.exe`。自己手動打指令時，請用完整路徑或調整 PATH 順序。

## 常見問題

- **從 GitHub 下載 ZIP，編譯時說找不到 forge-std 或 OpenZeppelin**
  ZIP 不會包含 submodule，`contracts/lib/` 會是空的。請改用 `git clone --recurse-submodules <repo 網址>` 取得專案；已經 clone 的話跑 `git submodule update --init --recursive`。
- **Windows 安裝 Foundry**
  官方安裝腳本是 bash 腳本，PowerShell 跑不了。請打開 Git Bash，執行 `curl -L https://foundry.paradigm.xyz | bash`，重開 Git Bash 後再執行 `foundryup`。執行檔會裝在 `~/.foundry/bin`，npm 腳本會自動找到。
- **PowerShell 打 npm 出現「因為這個系統上已停用指令碼執行」**
  這是 PowerShell 的執行原則擋住了 `npm.ps1`。執行一次 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` 即可；或改用 `npm.cmd run chain` 這種寫法，或在 cmd / Git Bash 裡跑。
- **`npm start` 或 `npm run chain` 說 8545 埠已被占用**
  通常是之前的 Anvil 還沒關（例如另一個終端機還開著 `npm run chain` 或 `npm start`），先到那個視窗按 Ctrl+C。找不到的話：
  - Windows：用 `netstat -ano | findstr :8545` 找到 PID（最後一欄），再用 `taskkill /PID <PID> /T /F` 關掉
  - macOS / Linux：用 `lsof -i :8545` 找到 PID，再用 `kill <PID>` 關掉

  部署腳本和前端都固定連 8545，不建議改埠號。
  `npm start` 也會檢查 5173 埠：被之前的前端占住時會停下來，用同樣的方法關掉（把 8545 換成 5173）。
- **第一次 `npm start` 或 `npm run deploy` 好像卡住**
  第一次要編譯所有合約（含 OpenZeppelin），大約要 40 秒，等它跑完就好。之後有快取，會快很多。
- **部署後切換分支，Git 說 `abis.ts` 或 `deployment.json` 會被覆蓋**
  `npm run deploy` 會重新產生 `frontend/src/contracts/abis.ts`（有版本控制）和 `deployment.json`（已被忽略，但舊分支可能還在追蹤它）。切分支前先 `git restore frontend/src/contracts/abis.ts`，並刪掉 `frontend/src/contracts/deployment.json`，切過去之後再重新 `npm run deploy`。
- **Chrome「複製分頁」開出來的玩家跟原本是同一個人**
  臨時錢包的私鑰存在分頁的 sessionStorage，複製分頁會連 sessionStorage 一起複製，所以兩個分頁共用同一個錢包。要新增玩家請開新分頁，再貼上網址。

## 專案結構

```
FlashCarbon/
├── contracts/                 Foundry 專案
│   ├── src/
│   │   ├── MonopolyCore.sol   大總管樹精：房間、回合、擲骰與燃料黑煙、保護區特化、買地投票與賄選、閃電貸、技能、森林／城市兩個碳權交易所（AMM）、跨池碳權閃電貸、勝利判定
│   │   ├── CarbonToken.sol    碳權葉片 cTON（ERC-20，decimals = 0）
│   │   └── GreenDAO.sol       森林議會：提案、聲譽加權投票、執行法案
│   ├── test/FlashCarbon.t.sol 83 個單元測試（含閃電貸回滾、兩個 AMM 的定價與滑點、跨池套利、特化產出、淨零判定、全面碳稅、買地投票與賄選、6 人局）
│   └── script/Deploy.s.sol    部署腳本
├── frontend/                  Vite + React 前端
│   └── src/
│       ├── App.tsx            大廳、棋盤、操作面板、議會、賽後報告卡
│       ├── useGame.ts         每秒輪詢鏈上狀態 + 事件轉成遊戲紀錄 + AMM 報價（與合約算法一致）
│       ├── chain.ts           viem 連線、Burner Wallet、錯誤訊息翻譯
│       ├── board.ts           棋盤 24 格、交易所分區、特化定義（與合約 tileInfo、poolOfTile 一致）
│       ├── rules.ts           前端用到的其他規則數值（與合約常數、技能數值一致）
│       ├── flashPreview.ts    技能閃電貸盈虧預覽（照合約 flashCombo / _useSkill 的順序模擬）
│       ├── flashPreview.test.ts  預覽的 Vitest 測試（對照合約同名測試），`npm --prefix frontend test`
│       ├── RulesModal.tsx     「📖 規則」按鈕與說明視窗
│       └── contracts/         部署後自動產生的地址與 ABI
├── scripts/                   一鍵啟動（start.mjs）、公開分享（share.mjs）、兩者共用的 devenv.mjs、ABI 同步、Foundry 指令包裝
└── AGENTS.md                  給 AI coding agent 的專案規則（CLAUDE.md 會引用它）
```

## 目前實作的規則（數值都在 `MonopolyCore.sol` 最上方的常數）

> 這是 v2 規則。改版原因、模擬結果與數值選擇，請看組內文件「碳權 AMM 與閃電貸改版方案」的「改版 v2」一節。

- **開局**：每人 5,000 松果、黑煙 30（讓賄選從第一回合就有籌碼），2～6 人，最多 20 回合；經過起點 +1,000。
- **棋盤**：24 格 = 起點、黑煙工廠（黑煙 +20）、森林議會（休息）、碳稅局（繳黑煙 × 10）、2 格機會、18 塊綠能保護區（6 色系 × 3 塊，基礎價 800～1,800）。第 0～11 格屬於森林交易所，第 12～23 格屬於城市交易所。
- **買地投票與黑煙賄選**：踩到空地不能直接買，要先「申請」（同時選好特化），由其他所有玩家投票（一人一票，30 秒）。
  - 沒投票視同不反對。沒人反對（包含沒人投票）→ 直接通過，不進入賄選。
  - 有人反對 → 暫停，進入賄選階段（30 秒）。申請人可以向反對者開價「吸收你 N 點黑煙」，對方收下就改投贊成。收賄和改票在同一筆交易完成，所以收了就一定是同意。
  - 反對者也可以按「❌ 拒絕，維持反對」：申請人給他的開價會被清掉，票維持反對、黑煙不動。申請人在賄選階段時間內可以重新開價。
  - 每位申請人每 2 回合只能賄選一次（開價才算用掉）；額度用完時有人反對，就直接多數決。
  - 有人反對時最後多數決：贊成 > 反對 才通過，平手不通過。通過後照樣付松果。
  - 賄款用黑煙而不是松果：收賄者甩掉碳債，申請人自己扛黑煙鎖定、碳稅、重稅法案的風險；完全沒有黑煙的人無法被收買。
- **保護區特化**：買地時選擇，之後不能更改，升級沿用。每次擲骰前結算產出：
  - 🌿 生態：產出「等級 × 2」片碳權。
  - 🏢 商業：收入「基礎價 35% × 等級」松果，不排黑煙。
  - 同色系 3 塊都是自己的、而且特化相同 → 這 3 塊產出 × 2。
  - 可以升級（最高 3 級，每回合最多升一級，每次花目前價值的一半，目前價值為基礎價加上累計升級金額）；過路費 = 基礎價 / 5 × 等級，不分特化。
- **擲骰燃料**：每次擲骰一定黑煙 +10，不能用碳權代替；只能事後銷毀碳權抵銷。
- **閃電貸 `flashCombo`**：借款（上限 30,000，利息 5%），同一筆交易內最多發動 2 個技能（集齊同色系 → 微電網共鳴：利息 3%、解鎖第 3 個技能槽），最後還不出本息就 `revert RepayFailed`，所有操作作廢。
  - 吸血鬼攻擊：付地塊目前價值（基礎價 + 升級投入）的 120% 給原地主，奪地並升 1 級（最高 3 級，保留原本的特化；黑煙 +40）
  - Rug Pull：拆掉自己 **2 級以上**的地，變現 1.5 倍基礎價（黑煙 +30）。限 2 級以上是為了避免「買地 → 抽池」無限套利
  - 劫富濟貧：付 300，向首富徵收 10% 平分給其他人（黑煙 +30）
  - 持有任何保護區時，技能產生的黑煙減半（排碳防禦護盾）；每次借款另外 +20 黑煙
- **碳債鎖定**：黑煙 > 100 不能擲骰、不能發動技能組合技，只能交易、銷毀碳權、用碳權閃電貸，或直接結束回合。
- **碳權交易所（兩個 x·y=k AMM）**：每個房間開局由合約注入兩個池子，起始價格都是 200：
  - 🌲 森林交易所 30 片 + 6,000 松果；🏙️ 城市交易所 15 片 + 3,000 松果（比較淺，價格容易被推動）。
  - 一般買賣只能在自己所在半邊棋盤的交易所進行，不用等自己的回合。
  - 價格 = 池中松果 ÷ 池中碳權，買越多越貴、賣越多越便宜；每筆收 1% 手續費留在池子裡。捨入一律對池子有利，池子至少留 1 片。買賣都帶滑點保護（`maxCost` / `minGain`），前端預設容許 2%。
- **碳權閃電貸 `carbonFlash`**：跨池套利工具。從指定的池子借松果（上限 = 那個池子的松果存量，手續費 2% 回到那個池子，借款時黑煙 +20），同一筆交易內在**兩個交易所**買賣碳權，最後要還清本息，而且**手上的碳權數量要跟開始時一樣**（否則 `CarbonChanged`），不能在裡面銷毀。不用等自己的回合、碳債鎖定時也能用，每人每回合 1 次。
- **Retire 永久銷毀**：每片抵銷 25 黑煙，**沒有補貼**。銷毀時先抵銷身上的黑煙，前 ⌈黑煙 ÷ 25⌉ 片不算進度，多出來的片數才累積淨零進度（同時是治理聲譽）。例如黑煙 30 時銷毀 3 片，只有 1 片算進度。
- **勝利條件**：
  - 資本家：松果 ≥ 12,000（隨時判定，含議會重稅分配）。重稅分配使多人同時達標時，松果最多者獲勝；松果相同時依加入房間順序決定。
  - 淨零霸主：自己的回合結束時，淨零進度 ≥ 40 片，而且最近 4 個自己的回合中至少 3 個回合結束時黑煙為 0（含這一回合）。被跳過的回合也算。
  - 20 回合結束時松果最多。
- **回合超時**：每位玩家有 120 秒，可在操作完成後按「結束回合」。超時時，只要有同房玩家的分頁保持連線，就會自動結算並換人。購地投票與賄選期間暫停回合倒數，各階段仍各有 30 秒，結算後繼續計算剩餘時間。森林議會可與一般操作並行，回合倒數照常進行。
- **森林議會 DAO**：第 3、6、9…回合可以提案（每回合限一案），投票權重 = 1 + 淨零進度，所有玩家完成該輪後自動結算並執行，贊成權重必須大於反對權重。黑煙王依結算當下排名決定。議會的定位是打擊污染、不抑制商業。
  - 法案 0：向黑煙最高的玩家徵收 25% 松果，平分給其他人（黑煙最高的不只一人時不徵收）
  - 法案 1：全面碳稅。每位玩家接下來 3 個自己的回合，回合結束時繳「黑煙 × 5」松果，稅金直接銷毀；再次通過會重新計算為 3 回合，不疊加

## 已知限制與下一步（對照企畫書）

- [ ] 擲骰用 `block.prevrandao` 等區塊資料，**驗證者可以影響結果**；企畫書的 Commit-Reveal 還沒做
- [x] 交易所改成 x·y=k 的 AMM，並新增從池子借款的碳權閃電貸
- [x] 交易所拆成森林、城市兩個池子，碳權閃電貸改成跨池套利工具
- [x] 取消憑空發放的銷毀補貼；松果改由商業保護區產出，碳權需求改由擲骰燃料支撐
- [x] 淨零勝利加上「近期維持 0 黑煙」的時間條件，堵住開局一口氣買碳權銷毀直接獲勝的漏洞
- [x] 取消「燒碳權當燃料」，擲骰一定排煙；抵銷黑煙的碳權不算淨零進度，堵住「狂排煙再狂買碳權銷毀」比生態玩家更早淨零的漏洞
- [ ] 碳權閃電貸目前只能借松果，還不能直接借 cTON；也還沒有讓玩家提供流動性（LP）
- [ ] 全面碳稅（法案 1）的數值沒有模擬過，模擬也沒有涵蓋賄選、技能和議會，需要真人試玩驗證
- [ ] 沒有破產機制：付不出過路費時只會付光手上的錢
- [ ] 「原子性回滾次數」只統計在玩家自己的瀏覽器（localStorage），因為 revert 的交易不會留下鏈上狀態
- [ ] 前端交易一律給固定 gas 上限 3,000,000（擲骰結果會影響 gas，自動估算會不準）；部署到公開測試網前要重新評估
- [ ] 合約目前集中在 MonopolyCore；企畫書的 FlashVault / ComboTemplates / CarbonAMM 可以之後再拆
- [ ] v3 數值（燃料黑煙 10、商業收入 35%、淨零 40 片、資本家 12,000）來自每組 4,000 局的電腦模擬：4 人局生態、生態商人、資本家三種策略勝率各約三成，約 10 回合結束；3 人局生態路線偏強（約六成），還需要真人多玩幾局再微調常數
- [ ] 上限已放寬到 6 人，但 5～6 人局的平衡（重稅平分、賄選、議會投票門檻、20 回合是否夠長）還沒模擬或試玩過
