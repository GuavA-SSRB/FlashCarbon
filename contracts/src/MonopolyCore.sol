// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CarbonToken} from "./CarbonToken.sol";

interface IGreenDAO {
    function settleRound(uint256 roomId, uint16 round, uint256 rnd, bool openNext) external;
}

/// @title 大總管樹精 MonopolyCore
/// @notice FlashCarbon 碳權博弈大富翁的主合約：房間、回合、擲骰、買地、過路費、
///         高價收購、閃電貸組合技、碳權交易所（每個房間一個 x·y=k 池）、碳權閃電貸、碳債鎖定與勝利判定。
/// @dev 松果資金 Chips 用合約內部帳本記錄（不是 ERC-20），省掉 approve 的麻煩；
///      碳權 cTON 是真正的 ERC-20（見 CarbonToken.sol）。
///      MVP 先把邏輯集中在一個合約，之後有時間再拆成 FlashVault / CarbonAMM 等模組。
contract MonopolyCore {
    // ───────────────────────── 遊戲參數（數值平衡都改這裡） ─────────────────────────
    uint256 internal constant BOARD_SIZE = 24;
    uint256 internal constant MAX_PLAYERS = 6;
    uint256 internal constant MAX_NICKNAME_BYTES = 24; // 綽號上限（UTF-8 位元組，中文約 8 個字）
    uint256 internal constant MAX_ROUNDS = 20;
    uint256 internal constant TURN_TIMEOUT = 120; // 秒：這回合操作過的玩家，整回合的上限
    uint256 internal constant IDLE_TIMEOUT = 60; // 秒：輪到自己卻一直沒操作，就標為離線並跳過
    uint256 internal constant AWAY_TIMEOUT = 15; // 秒：已經離線的玩家輪到時只等這麼久，之後由 BOT 接手
    // 秒：同一回合卡這麼久，代表沒有任何分頁開著（有分頁就會在 TURN_TIMEOUT 內換人），任何人都能結束遊戲
    uint256 internal constant ABANDON_TIMEOUT = 600;
    uint256 internal constant START_CHIPS = 5_000;
    uint256 internal constant START_SMOKE = 30; // 開局黑煙：一開始就有碳債，淨零路線要先銷毀碳權抵銷
    // 後手補償：開局時第 i 位（從 0 算）拿到 i × 3 片碳權，抵銷越晚行動越吃虧的先手優勢
    uint256 internal constant LATE_SEAT_CARBON = 3;
    uint256 internal constant GO_SALARY = 1_000;
    uint256 internal constant WIN_CHIPS = 12_000;
    uint256 internal constant WIN_RETIRED = 40; // 只算超過抵銷黑煙的那一部分（見 retireCarbon）
    // 淨零勝利：最近 NET_ZERO_WINDOW 個自己的回合中，至少 NET_ZERO_CLEAN 個回合結束時黑煙為 0（含這一回合）
    uint256 internal constant NET_ZERO_WINDOW = 4;
    uint256 internal constant NET_ZERO_CLEAN = 3;

    // 保護區特化：生態地產碳權、商業地產松果；同色系 3 塊同特化 → 產出加倍
    uint256 internal constant ECO_YIELD = 2; // 生態地每級每次擲骰產出的碳權片數
    uint256 internal constant COMMERCE_YIELD_PCT = 35; // 商業地每級每次擲骰的收入（基礎價 %）
    uint256 internal constant GROUP_BONUS = 2;
    uint256 internal constant FUEL_SMOKE = 10; // 每次擲骰一定增加的黑煙（燃料），不能用碳權代替

    uint256 internal constant SMOKE_LOCK = 100; // 黑煙值超過這個數字就不能擲骰
    uint256 internal constant SMOKE_PER_FLASH = 20; // 每次技能閃電貸（碳權閃電貸不排黑煙）
    uint256 internal constant SMOKE_FACTORY = 20; // 踩到黑煙工廠
    uint256 internal constant SMOKE_CUT_PER_RETIRE = 25; // 每銷毀 1 片碳權抵銷的黑煙
    uint256 internal constant BOT_SMOKE_TARGET = 25; // BOT 把黑煙壓到低於這個值

    uint256 internal constant FLASH_RATE = 5; // %
    uint256 internal constant FLASH_RATE_GROUP = 3; // % 集齊同色系（微電網共鳴）
    uint256 internal constant FLASH_MAX_BORROW = 30_000;

    // 碳權交易所：每個房間兩個 x·y=k 池，開局由合約注入流動性（起始價格都是 200）。
    // 森林交易所服務棋盤第 0～11 格，城市交易所服務第 12～23 格；城市池比較淺，價格容易被推動。
    uint8 internal constant FOREST = 0;
    uint8 internal constant CITY = 1;
    uint256 internal constant FOREST_POOL_CARBON = 30;
    uint256 internal constant FOREST_POOL_CHIPS = 6_000;
    uint256 internal constant CITY_POOL_CARBON = 15;
    uint256 internal constant CITY_POOL_CHIPS = 3_000;
    uint256 internal constant AMM_FEE_BPS = 100; // 每筆交易 1% 手續費，留在池子裡
    uint256 internal constant CARBON_FLASH_FEE = 2; // % 碳權閃電貸手續費，付回借款的池子
    // 前 INJECT_ROUNDS 回合，每次擲骰有 1/玩家人數 的機率隨機挑一個池子注入碳權（平均每回合 1 次），
    // 拉開兩池價差，讓碳權閃電貸有套利空間
    uint16 internal constant INJECT_ROUNDS = 2;
    uint256 internal constant INJECT_MIN = 2; // 最少注入片數
    uint256 internal constant INJECT_SPAN = 3; // 注入片數 = INJECT_MIN + 0～(INJECT_SPAN-1)，即 2～4 片

    // 森林議會法案 1：全面碳稅
    uint256 internal constant LEVY_PER_SMOKE = 5; // 每點黑煙繳幾松果
    uint8 internal constant LEVY_TURNS = 3; // 每位玩家接下來幾個自己的回合要繳

    // 易手（高價收購、吸血鬼奪地）：付目前價值（含升級）的 120% 給地主，地價本身也漲 120%
    uint256 internal constant TAKEOVER_PCT = 120;
    uint8 internal constant MAX_BUYBACKS = 2; // 搶地戰：地主在同一回合買回滿 2 次後，這塊地鎖定到回合結束

    // ───────────────────────── 資料結構 ─────────────────────────
    enum Status {
        None,
        Lobby,
        Playing,
        Finished
    }

    enum TileKind {
        Start, // 0 起點
        Property, // 綠能保護區
        Chance, // 機會
        Factory, // 黑煙工廠：黑煙 +20
        Council, // 森林議會廣場：休息
        CarbonTax // 碳稅局：依黑煙值繳稅
    }

    enum Skill {
        Vampire, // 吸血鬼攻擊：付補償金強制奪取對手保護區並升級
        RugPull, // 地毯式抽池：拆掉自己 2 級以上的保護區，變現 1.5 倍基礎價
        RobinHood // 劫富濟貧：向首富徵收 10% 平分給其他人
    }

    enum WinType {
        None,
        Capitalist, // 資金達到 12,000
        NetZero, // 淨零進度達到 40 片（抵銷黑煙用掉的不算），且近期維持 0 黑煙
        RoundLimit, // 20 回合到了，資金最多者獲勝
        Aborted // 提前結束（房主結束或全員離線）：不判勝負，winner 是 0
    }

    /// @notice 保護區特化：買地時選定，之後不能更改
    enum Spec {
        Eco, // 生態：產碳權
        Commerce // 商業：產松果
    }

    struct Action {
        Skill skill;
        uint8 target; // 目標地塊編號（劫富濟貧不需要）
    }

    /// @notice 碳權閃電貸裡的一步：在指定的交易所買或賣碳權
    enum CarbonOp {
        Buy,
        Sell
    }

    struct CarbonAction {
        CarbonOp op;
        uint8 pool; // FOREST 或 CITY
        uint256 amount; // 碳權片數
        uint256 limit; // 買：最多付多少松果；賣：至少拿到多少松果
    }

    /// @notice 碳權池：cTON 由本合約實際持有，松果是內部帳本的數字
    struct Pool {
        uint256 carbon;
        uint256 chips;
    }

    struct PlayerState {
        bool joined;
        uint8 position;
        uint8 lastDie1;
        uint8 lastDie2;
        uint256 chips;
        uint256 smoke;
        uint256 retired; // 淨零進度：累計銷毀碳權中超過抵銷黑煙的片數 = 治理聲譽 veCarbon
        uint8 cleanHistory; // 最近幾個自己的回合結束時黑煙是否為 0（最低位元 = 最近一回合）
        uint16 turnsEnded; // 已經結束的自己回合數
        uint8 levyTurnsLeft; // 全面碳稅還要繳幾個回合
        bool away; // 離線：閒置被跳過或主動離開，做任何操作就恢復
    }

    struct Room {
        address host;
        Status status;
        uint8 currentIdx;
        bool rolled;
        bool upgraded; // 這回合已經升級過（每次停留最多升一級）
        bool acted; // 目前玩家這回合操作過
        uint16 round;
        uint64 turnStartedAt;
        bool paused; // 房主暫停中（Demo 用）：回合計時停住，遊戲行動都會 revert GamePaused
        uint64 pausedAt; // 暫停的時間點，繼續時用來把 turnStartedAt 往後延
        address winner;
        WinType winType;
        address[] players;
        address[24] owners;
        uint8[24] levels;
        Spec[24] specs;
        uint256[24] prices; // 目前地價：買地時是基礎價，每次易手漲 TAKEOVER_PCT%；無主地是 0
        address[24] firstOwners; // 地主：回合結束時拿著地的人；搶地戰中是被收購前的地主（可以買回的人）
        uint8[24] buybacks; // 搶地戰中地主這回合買回的次數，回合結束歸零
    }

    CarbonToken public immutable carbon;
    address public immutable deployer;
    address public dao;

    uint256 public roomCount;
    mapping(uint256 => Room) internal rooms;
    mapping(uint256 => mapping(address => PlayerState)) internal states;
    uint256 private nonce;

    mapping(uint256 => Pool[2]) internal pools; // roomId => 這個房間的兩個碳權池（森林、城市）
    mapping(uint256 => mapping(address => string)) public nicknames; // roomId => 玩家 => 綽號（所有人可見）
    mapping(uint256 => mapping(bytes32 => bool)) internal nicknameTaken; // roomId => keccak256(綽號) => 已被使用

    // ───────────────────────── 事件（前端用來顯示遊戲紀錄） ─────────────────────────
    event RoomCreated(uint256 indexed roomId, address indexed host);
    event PlayerJoined(uint256 indexed roomId, address indexed player);
    event GameStarted(uint256 indexed roomId);
    event DiceRolled(uint256 indexed roomId, address indexed player, uint8 d1, uint8 d2, uint8 newPosition);
    event PassedStart(uint256 indexed roomId, address indexed player, uint256 salary);
    event TileBought(uint256 indexed roomId, address indexed player, uint8 tile, uint256 price, Spec spec);
    /// @param price 收購者付給原地主的松果（目前價值 × 120%）
    /// @param buyback 搶地戰中被收購的地主買回（buybackTile）
    event TileTakenOver(
        uint256 indexed roomId, address indexed buyer, address indexed seller, uint8 tile, uint256 price, bool buyback
    );
    /// @param cost 這次升級花的松果（升級前價值的一半）
    event TileUpgraded(uint256 indexed roomId, address indexed player, uint8 tile, uint8 level, uint256 cost);
    event RentPaid(uint256 indexed roomId, address indexed from, address indexed to, uint256 amount);
    event CarbonProduced(uint256 indexed roomId, address indexed player, uint256 amount);
    event CommerceIncome(uint256 indexed roomId, address indexed player, uint256 amount);
    event LevyPaid(uint256 indexed roomId, address indexed player, uint256 amount);
    event SmokeAdded(uint256 indexed roomId, address indexed player, uint256 amount, uint256 total);
    event ChanceDrawn(uint256 indexed roomId, address indexed player, uint8 card);
    event FlashCombo(
        uint256 indexed roomId, address indexed player, uint256 borrowed, uint256 interest, uint256 actions
    );
    event SkillUsed(uint256 indexed roomId, address indexed player, Skill skill, uint8 target);
    event CarbonTraded(
        uint256 indexed roomId, address indexed player, uint8 pool, bool isBuy, uint256 amount, uint256 chips
    );
    event CarbonFlash(uint256 indexed roomId, address indexed player, uint256 borrow, uint256 fee, uint256 actions);
    event CarbonInjected(uint256 indexed roomId, uint8 pool, uint256 amount);
    event CarbonRetired(uint256 indexed roomId, address indexed player, uint256 amount, uint256 counted);
    event PlayerAway(uint256 indexed roomId, address indexed player);
    event PlayerBack(uint256 indexed roomId, address indexed player);
    event BotTurn(uint256 indexed roomId, address indexed player);
    event TurnEnded(uint256 indexed roomId, address indexed player, bool skipped);
    /// @notice 議會法案的松果移轉：from 付給 to 裡的每個人各 each（from 是 0 表示國庫撥款）
    event BillPaid(uint256 indexed roomId, address from, address[] to, uint256 each);
    /// @notice 議會法案的碳權移轉：from 分給 to 裡的每個人各 each 片（from 是 0 表示新發行）
    event BillCarbon(uint256 indexed roomId, address from, address[] to, uint256 each);
    /// @notice 強制徵收：地主拿到這塊地的目前價值 value，地變回空地
    event TileSeized(uint256 indexed roomId, address indexed owner, uint8 tile, uint256 value);
    /// @notice 議會收購並銷毀兩個交易所的碳權（片數）
    event PoolsBought(uint256 indexed roomId, uint256 forest, uint256 city);
    event GameFinished(uint256 indexed roomId, address indexed winner, WinType winType);
    // 事件名稱不能和 error GamePaused 相同，所以叫 Paused / Resumed
    event Paused(uint256 indexed roomId);
    event Resumed(uint256 indexed roomId, uint256 pausedFor);

    // ───────────────────────── 錯誤 ─────────────────────────
    error NotDeployer();
    error NotDao();
    error BadRoom();
    error BadNickname(); // 綽號長度要 1～MAX_NICKNAME_BYTES 位元組
    error NicknameTaken(); // 同一個房間的綽號不能重複
    error WrongStatus();
    error RoomFull();
    error AlreadyJoined();
    error NotHost();
    error NotEnoughPlayers();
    error NotYourTurn();
    error NotJoined();
    error AlreadyRolled();
    error MustRollFirst();
    error SmokeLocked(uint256 smoke);
    error NotForSale();
    error NotOwner();
    error MaxLevel();
    error AlreadyUpgraded();
    error InsufficientChips(uint256 need, uint256 have);
    error TimeoutNotReached();
    error TooManyActions(uint256 max);
    error BorrowTooLarge();
    error RepayFailed(uint256 due, uint256 have); // 閃電貸還不出來 → 整筆交易回滾
    error BadTarget();
    error InsufficientCarbon();
    error PoolDepleted(); // 池子至少要留 1 片碳權
    error Slippage(uint256 limit, uint256 actual); // 成交價超出滑點保護
    error BadPool(); // 交易所編號只能是 FOREST 或 CITY
    error CarbonChanged(uint256 before, uint256 afterwards); // 碳權閃電貸結束時碳權數量必須和開始時一樣
    error ZeroAmount();
    error TurnExpired();
    error GamePaused(); // 房主暫停中，遊戲行動要等繼續
    error NotTakeoverable(); // 高價收購只能收購所在格、別人的地
    error AwaitingBuyback(); // 搶地戰：地主還沒表態（買回或放棄），收購者不能結束回合
    error BuybackLimit(); // 搶地戰：地主這回合已經買回 MAX_BUYBACKS 次（或吸血鬼想搶正在搶地戰的地）

    constructor(CarbonToken carbon_) {
        carbon = carbon_;
        deployer = msg.sender;
    }

    /// @notice 部署時設定一次森林議會 DAO 的地址
    function setDao(address dao_) external {
        if (msg.sender != deployer || dao != address(0)) revert NotDeployer();
        dao = dao_;
    }

    // ───────────────────────── 修飾子 ─────────────────────────
    // 修飾子只呼叫內部函式：修飾子的程式碼會複製到每個用到它的函式，搬進函式可以縮小合約
    modifier playing(uint256 roomId) {
        _playing(roomId);
        _;
    }

    modifier onlyCurrent(uint256 roomId) {
        _onlyCurrent(roomId);
        _;
    }

    modifier activeTurn(uint256 roomId) {
        _activeTurn(roomId);
        _;
    }

    /// @dev 玩家的主動行動都要加上：證明人還在，見 _markPresent
    modifier countsAsAction(uint256 roomId) {
        _markPresent(roomId);
        _;
    }

    modifier notPaused(uint256 roomId) {
        _notPaused(roomId);
        _;
    }

    modifier onlyJoined(uint256 roomId) {
        _onlyJoined(roomId);
        _;
    }

    function _playing(uint256 roomId) internal view {
        if (rooms[roomId].status != Status.Playing) revert WrongStatus();
    }

    function _onlyCurrent(uint256 roomId) internal view {
        Room storage r = rooms[roomId];
        if (r.status != Status.Playing) revert WrongStatus();
        if (r.players[r.currentIdx] != msg.sender) revert NotYourTurn();
    }

    function _activeTurn(uint256 roomId) internal view {
        if (block.timestamp >= turnDeadline(roomId)) revert TurnExpired();
    }

    function _onlyJoined(uint256 roomId) internal view {
        if (!states[roomId][msg.sender].joined) revert NotJoined();
    }

    function _notPaused(uint256 roomId) internal view {
        if (rooms[roomId].paused) revert GamePaused();
    }

    // ───────────────────────── 大廳 ─────────────────────────
    /// @param roomId 必須等於下一個房間編號：前端用「房號 + 綽號 + 密碼」推導房主的錢包，
    ///        所以要先知道房號；同時有人建房搶走這個編號時會 revert，前端換下一個編號重試
    function createRoom(uint256 roomId, string calldata nickname) external {
        if (roomId != roomCount + 1) revert BadRoom();
        roomCount = roomId;
        Room storage r = rooms[roomId];
        r.host = msg.sender;
        r.status = Status.Lobby;
        emit RoomCreated(roomId, msg.sender);
        _join(roomId, r, nickname);
    }

    function joinRoom(uint256 roomId, string calldata nickname) external {
        Room storage r = rooms[roomId];
        if (r.status != Status.Lobby) revert WrongStatus();
        _join(roomId, r, nickname);
    }

    function _join(uint256 roomId, Room storage r, string calldata nickname) internal {
        if (r.players.length >= MAX_PLAYERS) revert RoomFull();
        PlayerState storage p = states[roomId][msg.sender];
        if (p.joined) revert AlreadyJoined();
        uint256 len = bytes(nickname).length;
        if (len == 0 || len > MAX_NICKNAME_BYTES) revert BadNickname();
        bytes32 nameHash = keccak256(bytes(nickname));
        if (nicknameTaken[roomId][nameHash]) revert NicknameTaken();
        nicknameTaken[roomId][nameHash] = true;
        nicknames[roomId][msg.sender] = nickname;
        p.joined = true;
        p.chips = START_CHIPS;
        p.smoke = START_SMOKE;
        r.players.push(msg.sender);
        emit PlayerJoined(roomId, msg.sender);
    }

    function startGame(uint256 roomId) external {
        Room storage r = rooms[roomId];
        if (r.status != Status.Lobby) revert WrongStatus();
        if (msg.sender != r.host) revert NotHost();
        if (r.players.length < 2) revert NotEnoughPlayers();
        r.status = Status.Playing;
        r.round = 1;
        r.turnStartedAt = uint64(block.timestamp);
        // 開局注入流動性：鑄造碳權放進兩個交易所，搭配虛擬的松果存量
        pools[roomId][FOREST] = Pool(FOREST_POOL_CARBON, FOREST_POOL_CHIPS);
        pools[roomId][CITY] = Pool(CITY_POOL_CARBON, CITY_POOL_CHIPS);
        carbon.mint(address(this), FOREST_POOL_CARBON + CITY_POOL_CARBON);
        for (uint256 i = 1; i < r.players.length; i++) {
            carbon.mint(r.players[i], i * LATE_SEAT_CARBON);
        }
        emit GameStarted(roomId);
    }

    /// @notice 房主暫停遊戲（Demo 用）。暫停中回合計時停住，擲骰、買地、交易等行動都會 revert GamePaused；
    ///         議會投票不受影響（投票不會推進遊戲）。
    function pauseGame(uint256 roomId) external playing(roomId) notPaused(roomId) {
        Room storage r = rooms[roomId];
        if (msg.sender != r.host) revert NotHost();
        r.paused = true;
        r.pausedAt = uint64(block.timestamp);
        emit Paused(roomId);
    }

    /// @notice 房主繼續遊戲：回合開始時間往後延「暫停的秒數」，剩餘時間接著算
    function resumeGame(uint256 roomId) external playing(roomId) {
        Room storage r = rooms[roomId];
        if (msg.sender != r.host) revert NotHost();
        if (!r.paused) revert WrongStatus();
        uint64 pausedFor = uint64(block.timestamp) - r.pausedAt;
        r.turnStartedAt += pausedFor;
        r.paused = false;
        r.pausedAt = 0;
        emit Resumed(roomId, pausedFor);
    }

    /// @notice 提前結束遊戲：不判勝負，之後所有遊戲行動都會 revert WrongStatus。
    ///         房主隨時可以結束（暫停中也可以）；沒有暫停、同一回合卡超過 ABANDON_TIMEOUT 時，任何人都能結束
    ///         （規則寫在合約裡，keeper 只是負責準時呼叫，沒有特權）。
    function endGame(uint256 roomId) external playing(roomId) {
        Room storage r = rooms[roomId];
        if (msg.sender != r.host && (r.paused || block.timestamp < r.turnStartedAt + ABANDON_TIMEOUT)) revert NotHost();
        r.paused = false;
        _finish(roomId, r, address(0), WinType.Aborted);
    }

    // ───────────────────────── 回合流程 ─────────────────────────
    /// @notice 擲骰：先領保護區產出，再排放燃料黑煙，然後移動並結算落點
    function rollDice(uint256 roomId)
        external
        onlyCurrent(roomId)
        notPaused(roomId)
        activeTurn(roomId)
        countsAsAction(roomId)
    {
        uint256 smoke = states[roomId][msg.sender].smoke;
        if (rooms[roomId].rolled) revert AlreadyRolled();
        if (smoke > SMOKE_LOCK) revert SmokeLocked(smoke);
        _roll(roomId, msg.sender);
    }

    function _roll(uint256 roomId, address who) internal {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][who];
        r.rolled = true;

        // 1) 保護區產出：生態地產碳權、商業地產松果
        (uint256 produced, uint256 income) = yieldOf(roomId, who);
        if (produced > 0) {
            carbon.mint(who, produced);
            emit CarbonProduced(roomId, who, produced);
        }
        if (income > 0) {
            p.chips += income;
            emit CommerceIncome(roomId, who, income);
        }

        // 2) 燃料：一定排放黑煙，只能事後銷毀碳權抵銷
        _addSmoke(roomId, p, who, FUEL_SMOKE);

        // 3) 擲骰（MVP：區塊亂數。驗證者理論上可影響，正式版請換 commit-reveal 或 Chainlink VRF）
        uint256 rnd = _random(roomId);
        uint8 d1 = uint8(rnd % 6) + 1;
        uint8 d2 = uint8((rnd >> 8) % 6) + 1;
        p.lastDie1 = d1;
        p.lastDie2 = d2;

        uint256 next = uint256(p.position) + d1 + d2;
        if (next >= BOARD_SIZE) {
            next -= BOARD_SIZE;
            p.chips += GO_SALARY;
            emit PassedStart(roomId, who, GO_SALARY);
        }
        p.position = uint8(next);
        emit DiceRolled(roomId, who, d1, d2, uint8(next));
        _maybeInject(roomId, r, rnd >> 128); // 高位元，和骰子、落點用的低位元分開

        // 4) 結算落點
        _resolveTile(roomId, r, p, who, uint8(next), rnd >> 16);
        _checkWin(roomId, r, who);
    }

    // ───────────────────────── 買地與高價收購 ─────────────────────────
    /// @notice 直接用基礎價買下目前所在的空地，不用投票。
    /// @param spec 買下後的特化（生態或商業），之後不能更改
    function buyTile(uint256 roomId, Spec spec)
        external
        onlyCurrent(roomId)
        notPaused(roomId)
        activeTurn(roomId)
        countsAsAction(roomId)
    {
        Room storage r = rooms[roomId];
        if (!r.rolled) revert MustRollFirst();
        uint8 tile = states[roomId][msg.sender].position;
        (TileKind kind,, uint256 price) = tileInfo(tile);
        if (kind != TileKind.Property || r.owners[tile] != address(0)) revert NotForSale();
        _buyTile(roomId, msg.sender, tile, price, spec);
    }

    function _buyTile(uint256 roomId, address who, uint8 tile, uint256 price, Spec spec) internal {
        Room storage r = rooms[roomId];
        _spend(states[roomId][who], price);
        r.owners[tile] = who;
        r.levels[tile] = 1;
        r.specs[tile] = spec;
        r.prices[tile] = price;
        r.firstOwners[tile] = who;
        r.buybacks[tile] = 0;
        r.upgraded = true; // 買地就是蓋到 1 級，算這回合的升級，不能買完馬上再升
        emit TileBought(roomId, who, tile, price, spec);
    }

    /// @notice 高價收購目前所在、別人的地：付「目前價值（含升級）× 120%」給地主，地主不能拒絕，不排黑煙。
    ///         等級與特化維持原本的，地價漲 120%，所以易手後的目前價值等於這次付出的金額。
    ///         收購後開始搶地戰：地主（firstOwners）可以在這回合內用 buybackTile 買回，買回滿 MAX_BUYBACKS 次就鎖定到回合結束。
    ///         收購到的地這回合不能升級，否則地主要多付升級費才買得回來。
    function takeoverTile(uint256 roomId)
        external
        onlyCurrent(roomId)
        notPaused(roomId)
        activeTurn(roomId)
        countsAsAction(roomId)
    {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        if (!r.rolled) revert MustRollFirst();
        if (p.smoke > SMOKE_LOCK) revert SmokeLocked(p.smoke); // 碳債鎖定：只能交易、銷毀碳權（含碳權閃電貸）或結束回合
        uint8 tile = p.position;
        address seller = r.owners[tile];
        if (seller == address(0) || seller == msg.sender) revert NotTakeoverable();
        if (r.buybacks[tile] >= MAX_BUYBACKS) revert BuybackLimit();
        r.upgraded = true;
        uint256 price = _changeHands(roomId, r, p, tile, seller);
        emit TileTakenOver(roomId, msg.sender, seller, tile, price, false);
        _checkWin(roomId, r, seller);
    }

    /// @notice 搶地戰：目前玩家收購了你的地，你要表態。buy = true 馬上買回（一樣付目前價值 × 120%），
    ///         他也可以再收購回去，你這回合買回滿 MAX_BUYBACKS 次後鎖定；buy = false 放棄，他馬上成為地主。
    ///         你表態前他不能結束回合（你離線時不用等）。回合結束時拿著地的人就是地主。
    function buybackTile(uint256 roomId, bool buy)
        external
        playing(roomId)
        notPaused(roomId)
        activeTurn(roomId)
        countsAsAction(roomId)
    {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        address holder = r.players[r.currentIdx];
        uint8 tile = states[roomId][holder].position;
        if (holder == msg.sender || r.owners[tile] != holder || r.firstOwners[tile] != msg.sender) revert NotTakeoverable();
        if (!buy) {
            r.firstOwners[tile] = holder;
            return;
        }
        if (r.buybacks[tile] >= MAX_BUYBACKS) revert BuybackLimit();
        if (p.smoke > SMOKE_LOCK) revert SmokeLocked(p.smoke);
        r.buybacks[tile] += 1;
        uint256 price = _changeHands(roomId, r, p, tile, holder);
        emit TileTakenOver(roomId, msg.sender, holder, tile, price, true);
        _checkWin(roomId, r, holder);
    }

    /// @dev 易手（高價收購、吸血鬼奪地）：付目前價值（地價加升級投入）的 120% 給地主，地主的升級投資也拿得回來。
    ///      地價本身也漲 120%，升級部分照舊用 tileValue 的公式從地價推算，不會重複計算；
    ///      所以等級不變時，易手後的 tileValue 等於這次付出的金額（只差整數捨去）。
    function _changeHands(uint256 roomId, Room storage r, PlayerState storage p, uint8 tile, address seller)
        internal
        returns (uint256 price)
    {
        price = (tileValue(roomId, tile) * TAKEOVER_PCT) / 100;
        _spend(p, price);
        states[roomId][seller].chips += price;
        r.owners[tile] = msg.sender;
        r.prices[tile] = (r.prices[tile] * TAKEOVER_PCT) / 100;
    }

    /// @notice 升級目前所在、自己擁有的保護區（花費目前價值的一半）。每回合最多升一級。
    function upgradeTile(uint256 roomId)
        external
        onlyCurrent(roomId)
        notPaused(roomId)
        activeTurn(roomId)
        countsAsAction(roomId)
    {
        Room storage r = rooms[roomId];
        if (!r.rolled) revert MustRollFirst();
        if (r.upgraded) revert AlreadyUpgraded();
        uint8 tile = states[roomId][msg.sender].position;
        if (r.owners[tile] != msg.sender) revert NotOwner();
        if (r.levels[tile] >= 3) revert MaxLevel();
        _upgrade(roomId, msg.sender, tile);
    }

    function _upgrade(uint256 roomId, address who, uint8 tile) internal {
        Room storage r = rooms[roomId];
        uint256 cost = tileValue(roomId, tile) / 2;
        _spend(states[roomId][who], cost);
        r.levels[tile] += 1;
        r.upgraded = true;
        emit TileUpgraded(roomId, who, tile, r.levels[tile], cost);
    }

    /// @notice 結束回合。被黑煙鎖定的玩家可以不擲骰直接結束。
    function endTurn(uint256 roomId)
        external
        onlyCurrent(roomId)
        notPaused(roomId)
        activeTurn(roomId)
        countsAsAction(roomId)
    {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        if (!r.rolled && p.smoke <= SMOKE_LOCK) revert MustRollFirst();
        // 搶地戰：剛收購的地，地主還沒表態（買回或放棄）就不能結束；地主離線不用等
        address firstOwner = r.firstOwners[p.position];
        if (r.owners[p.position] == msg.sender && firstOwner != msg.sender && !states[roomId][firstOwner].away) {
            revert AwaitingBuyback();
        }
        emit TurnEnded(roomId, msg.sender, false);
        _advanceTurn(roomId, r);
    }

    /// @notice 超過這回合的期限（turnDeadline）時，同房玩家可強制結束回合。
    function skipTurn(uint256 roomId) external playing(roomId) notPaused(roomId) onlyJoined(roomId) {
        Room storage r = rooms[roomId];
        if (block.timestamp < turnDeadline(roomId)) revert TimeoutNotReached();
        _skipTurn(roomId, r);
    }

    /// @notice 自動處理到期回合。多個分頁同時送出時，過期的請求不會改變狀態。
    function advanceIfReady(uint256 roomId, uint16 round, uint8 currentIdx) external onlyJoined(roomId) {
        Room storage r = rooms[roomId];
        if (r.status != Status.Playing || r.paused || r.round != round || r.currentIdx != currentIdx) return; // 暫停中不跳過
        if (block.timestamp >= turnDeadline(roomId)) _skipTurn(roomId, r);
    }

    function _skipTurn(uint256 roomId, Room storage r) internal {
        address who = r.players[r.currentIdx];
        if (states[roomId][who].away) {
            // 全員離線：沒有人在玩，不讓 BOT 自己對打到分出勝負，直接提前結束
            if (_allAway(roomId, r)) return _finish(roomId, r, address(0), WinType.Aborted);
            _botTurn(roomId, r, who);
            return;
        }
        if (!r.acted) _markAway(roomId, who); // 這回合先直接結束，下次輪到才由 BOT 接手
        emit TurnEnded(roomId, who, true);
        _advanceTurn(roomId, r);
    }

    // ───────────────────────── BOT 代打 ─────────────────────────
    /// @dev 替離線的玩家走完回合。固定策略走資本家路線：壓低黑煙、賣掉多的碳權、升級、買商業地；
    ///      不用閃電貸、技能和高價收購。每一步都先確認做得到，不會讓整筆交易 revert 而卡住回合。
    function _botTurn(uint256 roomId, Room storage r, address who) internal {
        emit BotTurn(roomId, who);
        PlayerState storage p = states[roomId][who];
        _botOffsetSmoke(roomId, who);
        if (!r.rolled && p.smoke <= SMOKE_LOCK) {
            _roll(roomId, who);
            if (r.status != Status.Playing) return; // 擲骰就分出勝負
            _botOffsetSmoke(roomId, who);
        }

        uint256 spare = carbon.balanceOf(who);
        if (spare > 0) {
            _sell(roomId, poolOfTile(p.position), who, spare, 0);
            _checkWin(roomId, r, who);
            if (r.status != Status.Playing) return;
        }

        if (r.rolled) _botInvest(roomId, r, who);
        emit TurnEnded(roomId, who, false);
        _advanceTurn(roomId, r);
    }

    /// @dev 先用自己的碳權，不夠再向所在的交易所買；錢或池子不夠時，買得起多少算多少
    function _botOffsetSmoke(uint256 roomId, address who) internal {
        PlayerState storage p = states[roomId][who];
        if (p.smoke < BOT_SMOKE_TARGET) return;
        uint256 need = _divUp(p.smoke - BOT_SMOKE_TARGET + 1, SMOKE_CUT_PER_RETIRE);
        uint256 have = carbon.balanceOf(who);
        if (have < need) {
            uint8 pool = poolOfTile(p.position);
            uint256 available = pools[roomId][pool].carbon - 1; // 池子至少要留 1 片
            uint256 amount = need - have;
            if (amount > available) amount = available;
            while (amount > 0 && quoteBuy(roomId, pool, amount) > p.chips) amount--;
            if (amount > 0) _buy(roomId, pool, who, amount, p.chips);
            have += amount;
        }
        uint256 used = have < need ? have : need;
        if (used > 0) _retire(roomId, who, used);
    }

    /// @dev 停在自己的地就升級，停在無主地就買成商業地
    function _botInvest(uint256 roomId, Room storage r, address who) internal {
        PlayerState storage p = states[roomId][who];
        uint8 tile = p.position;
        (TileKind kind,, uint256 price) = tileInfo(tile);
        if (kind != TileKind.Property) return;
        if (r.owners[tile] == address(0)) {
            if (p.chips >= price) _buyTile(roomId, who, tile, price, Spec.Commerce);
        } else if (r.owners[tile] == who && r.levels[tile] < 3 && !r.upgraded) {
            if (p.chips >= tileValue(roomId, tile) / 2) _upgrade(roomId, who, tile);
        }
    }

    // ───────────────────────── 離線判斷 ─────────────────────────
    /// @notice 回報「我還在」：取消離線；輪到自己時也算這回合操作過。
    ///         前端在重新連線，或點了不會上鏈的按鈕（例如規則視窗）時呼叫。
    function checkIn(uint256 roomId) external playing(roomId) onlyJoined(roomId) countsAsAction(roomId) {}

    /// @notice 主動離開（登出、回大廳）：立刻標為離線，座位和資產都保留，隨時可以回來。
    function leaveTable(uint256 roomId) external playing(roomId) onlyJoined(roomId) {
        _markAway(roomId, msg.sender);
    }

    /// @notice 這回合的期限：離線的玩家 15 秒、還沒操作 60 秒、操作過 120 秒，都從回合開始算起
    function turnDeadline(uint256 roomId) internal view returns (uint256) {
        Room storage r = rooms[roomId];
        if (states[roomId][r.players[r.currentIdx]].away) return r.turnStartedAt + AWAY_TIMEOUT;
        return r.turnStartedAt + (r.acted ? TURN_TIMEOUT : IDLE_TIMEOUT);
    }

    function _allAway(uint256 roomId, Room storage r) internal view returns (bool) {
        for (uint256 i = 0; i < r.players.length; i++) {
            if (!states[roomId][r.players[i]].away) return false;
        }
        return true;
    }

    function _markPresent(uint256 roomId) internal {
        Room storage r = rooms[roomId];
        if (r.players[r.currentIdx] == msg.sender) r.acted = true;
        PlayerState storage p = states[roomId][msg.sender];
        if (!p.away) return;
        p.away = false;
        emit PlayerBack(roomId, msg.sender);
    }

    function _markAway(uint256 roomId, address who) internal {
        PlayerState storage p = states[roomId][who];
        if (p.away) return;
        p.away = true;
        emit PlayerAway(roomId, who);
    }

    // ───────────────────────── 閃電貸精靈 ─────────────────────────
    /// @notice 借一大筆資金，在「同一筆交易」內連續發動技能，最後必須連本帶利還清。
    ///         還不出來就 revert，剛剛搶來的地全部作廢 —— 這就是交易的原子性。
    function flashCombo(uint256 roomId, uint256 borrow, Action[] calldata actions)
        external
        onlyCurrent(roomId)
        notPaused(roomId)
        activeTurn(roomId)
        countsAsAction(roomId)
    {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        if (p.smoke > SMOKE_LOCK) revert SmokeLocked(p.smoke); // 碳債鎖定：只能交易、銷毀碳權（含碳權閃電貸）或結束回合
        if (borrow > FLASH_MAX_BORROW) revert BorrowTooLarge();

        bool resonance = _hasFullGroup(r, msg.sender);
        uint256 maxActions = resonance ? 3 : 2; // 微電網共鳴解鎖第 3 個策略插槽
        if (actions.length > maxActions) revert TooManyActions(maxActions);

        // 借款
        p.chips += borrow;
        if (borrow > 0) _addSmoke(roomId, p, msg.sender, SMOKE_PER_FLASH);

        for (uint256 i = 0; i < actions.length; i++) {
            _useSkill(roomId, r, p, actions[i]);
        }

        // 還款
        uint256 interest = (borrow * (resonance ? FLASH_RATE_GROUP : FLASH_RATE)) / 100;
        uint256 due = borrow + interest;
        if (p.chips < due) revert RepayFailed(due, p.chips);
        p.chips -= due;

        emit FlashCombo(roomId, msg.sender, borrow, interest, actions.length);
        _checkWin(roomId, r, msg.sender);
    }

    function _useSkill(uint256 roomId, Room storage r, PlayerState storage p, Action calldata a) internal {
        bool shield = _ownedLevels(r, msg.sender) > 0; // 排碳防禦護盾：有保護區黑煙減半
        uint256 smoke;

        if (a.skill == Skill.Vampire) {
            uint8 t = a.target;
            if (t >= BOARD_SIZE) revert BadTarget();
            address victim = r.owners[t];
            if (victim == address(0) || victim == msg.sender) revert BadTarget();
            if (r.buybacks[t] > 0) revert BuybackLimit(); // 正在搶地戰（地主已買回）的地不能用吸血鬼插手
            _changeHands(roomId, r, p, t, victim); // 付目前價值（含升級）的 120% 給原屋主當補償
            r.firstOwners[t] = msg.sender; // 吸血鬼不開搶地戰，搶到就是新地主
            if (r.levels[t] < 3) r.levels[t] += 1;
            smoke = 40;
        } else if (a.skill == Skill.RugPull) {
            uint8 t = a.target;
            // 搶地戰中（地主欄還不是自己）不能拆，否則原地主就沒機會買回
            if (t >= BOARD_SIZE || r.owners[t] != msg.sender || r.firstOwners[t] != msg.sender) revert NotOwner();
            if (r.levels[t] < 2) revert BadTarget(); // 2 級以上才能抽，避免「買地→抽池」無限套利
            (,, uint256 base) = tileInfo(t);
            p.chips += (base * 3) / 2;
            _clearTile(r, t);
            smoke = 30;
        } else {
            // RobinHood
            address rich = _richest(roomId, r);
            if (rich == msg.sender) revert BadTarget();
            _spend(p, 300); // 發動費用
            PlayerState storage rp = states[roomId][rich];
            uint256 tax = rp.chips / 10;
            rp.chips -= tax;
            uint256 share = tax / (r.players.length - 1);
            for (uint256 i = 0; i < r.players.length; i++) {
                if (r.players[i] != rich) states[roomId][r.players[i]].chips += share;
            }
            smoke = 30;
        }

        if (shield) smoke /= 2;
        _addSmoke(roomId, p, msg.sender, smoke);
        emit SkillUsed(roomId, msg.sender, a.skill, a.target);
    }

    // ───────────────────────── 碳權交易所（兩個 x·y=k AMM） ─────────────────────────
    // 每個房間兩個池子：森林（棋盤第 0～11 格）、城市（第 12～23 格）。
    // 價格 = 池中松果 / 池中碳權：買越多越貴、賣越多越便宜。
    // 捨入一律對池子有利（付出的量無條件進位、拿到的量無條件捨去），手續費留在池子裡，所以 k 只會變大。
    // 一般買賣只能在自己所在半邊棋盤的交易所進行；要跨池只能用碳權閃電貸。

    /// @notice 棋盤格子屬於哪個交易所
    function poolOfTile(uint8 tile) internal pure returns (uint8) {
        return tile < BOARD_SIZE / 2 ? FOREST : CITY;
    }

    /// @notice 向所在半邊的交易所買碳權。maxCost = 最多願意付的松果（滑點保護），超過就 revert。
    function buyCarbon(uint256 roomId, uint256 amount, uint256 maxCost)
        external
        playing(roomId)
        notPaused(roomId)
        onlyJoined(roomId)
        countsAsAction(roomId)
    {
        _buy(roomId, poolOfTile(states[roomId][msg.sender].position), msg.sender, amount, maxCost);
    }

    /// @notice 賣碳權給所在半邊的交易所。minGain = 至少要拿到的松果（滑點保護），不到就 revert。
    function sellCarbon(uint256 roomId, uint256 amount, uint256 minGain)
        external
        playing(roomId)
        notPaused(roomId)
        onlyJoined(roomId)
        countsAsAction(roomId)
    {
        _sell(roomId, poolOfTile(states[roomId][msg.sender].position), msg.sender, amount, minGain);
        _checkWin(roomId, rooms[roomId], msg.sender);
    }

    /// @notice 永久銷毀碳權：先抵銷黑煙，多出來的片數才累積治理聲譽與淨零勝利進度（沒有補貼）。
    ///         抵銷用掉的片數 = ⌈銷毀前黑煙 ÷ SMOKE_CUT_PER_RETIRE⌉（最多 amount 片），不算進度。
    ///         淨零勝利在自己的回合結束時判定。
    function retireCarbon(uint256 roomId, uint256 amount)
        external
        playing(roomId)
        notPaused(roomId)
        onlyJoined(roomId)
        countsAsAction(roomId)
    {
        if (amount == 0) revert ZeroAmount();
        if (carbon.balanceOf(msg.sender) < amount) revert InsufficientCarbon();
        _retire(roomId, msg.sender, amount);
    }

    function _retire(uint256 roomId, address who, uint256 amount) internal {
        carbon.retire(who, amount);

        PlayerState storage p = states[roomId][who];
        uint256 offset = _divUp(p.smoke, SMOKE_CUT_PER_RETIRE);
        uint256 counted = amount > offset ? amount - offset : 0;
        uint256 cut = amount * SMOKE_CUT_PER_RETIRE;
        p.smoke = p.smoke > cut ? p.smoke - cut : 0;
        p.retired += counted;
        emit CarbonRetired(roomId, who, amount, counted);
    }

    /// @notice 在 pool 買 amount 片碳權要付多少松果（含手續費）
    function quoteBuy(uint256 roomId, uint8 pool, uint256 amount) internal view returns (uint256 cost) {
        if (amount == 0) revert ZeroAmount();
        Pool storage pl = _pool(roomId, pool);
        if (amount >= pl.carbon) revert PoolDepleted();
        uint256 base = _divUp(pl.chips * amount, pl.carbon - amount);
        cost = base + _divUp(base * AMM_FEE_BPS, 10_000);
    }

    /// @notice 在 pool 賣 amount 片碳權能拿到多少松果（已扣手續費）
    function quoteSell(uint256 roomId, uint8 pool, uint256 amount) internal view returns (uint256 gain) {
        if (amount == 0) revert ZeroAmount();
        Pool storage pl = _pool(roomId, pool);
        uint256 gross = (pl.chips * amount) / (pl.carbon + amount);
        gain = gross - _divUp(gross * AMM_FEE_BPS, 10_000);
    }

    function getPool(uint256 roomId, uint8 pool)
        external
        view
        returns (uint256 carbonReserve, uint256 chipsReserve)
    {
        Pool storage pl = _pool(roomId, pool);
        return (pl.carbon, pl.chips);
    }

    function _pool(uint256 roomId, uint8 pool) internal view returns (Pool storage) {
        if (pool > CITY) revert BadPool();
        return pools[roomId][pool];
    }

    function _buy(uint256 roomId, uint8 pool, address who, uint256 amount, uint256 maxCost) internal {
        uint256 cost = quoteBuy(roomId, pool, amount);
        if (cost > maxCost) revert Slippage(maxCost, cost);
        _spend(states[roomId][who], cost);
        Pool storage pl = pools[roomId][pool];
        pl.carbon -= amount;
        pl.chips += cost;
        carbon.gameTransfer(address(this), who, amount);
        emit CarbonTraded(roomId, who, pool, true, amount, cost);
    }

    function _sell(uint256 roomId, uint8 pool, address who, uint256 amount, uint256 minGain) internal {
        uint256 gain = quoteSell(roomId, pool, amount);
        if (carbon.balanceOf(who) < amount) revert InsufficientCarbon();
        if (gain < minGain) revert Slippage(minGain, gain);
        carbon.gameTransfer(who, address(this), amount);
        Pool storage pl = pools[roomId][pool];
        pl.carbon += amount;
        pl.chips -= gain;
        states[roomId][who].chips += gain;
        emit CarbonTraded(roomId, who, pool, false, amount, gain);
    }

    // ───────────────────────── 碳權閃電貸 ─────────────────────────
    /// @notice 從 borrowPool 借松果，在同一筆交易內於兩個交易所之間買賣碳權，最後連本帶利還回 borrowPool。
    ///         用途是跨池價差套利：便宜的池子買、貴的池子賣。
    ///         結束時手上的碳權數量必須和開始時一樣（不能拿來囤貨或繞過「只能在所在半邊交易」），
    ///         不用等自己的回合，碳債鎖定時也能用；不排黑煙、沒有次數限制。
    /// @dev 借出的松果一定會在同一筆交易內還回來（否則整筆 revert），所以定價時不從池子扣掉；
    ///      借款上限 = borrowPool 目前的松果存量。
    function carbonFlash(uint256 roomId, uint8 borrowPool, uint256 borrow, CarbonAction[] calldata actions)
        external
        playing(roomId)
        notPaused(roomId)
        onlyJoined(roomId)
        countsAsAction(roomId)
    {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        if (borrow == 0) revert ZeroAmount();
        Pool storage pl = _pool(roomId, borrowPool);
        if (borrow > pl.chips) revert BorrowTooLarge();
        uint256 carbonBefore = carbon.balanceOf(msg.sender);

        // 借款（不排黑煙）
        p.chips += borrow;

        for (uint256 i = 0; i < actions.length; i++) {
            CarbonAction calldata a = actions[i];
            if (a.op == CarbonOp.Buy) _buy(roomId, a.pool, msg.sender, a.amount, a.limit);
            else _sell(roomId, a.pool, msg.sender, a.amount, a.limit);
        }

        uint256 carbonAfter = carbon.balanceOf(msg.sender);
        if (carbonAfter != carbonBefore) revert CarbonChanged(carbonBefore, carbonAfter);

        // 還款：手續費回到借款的池子
        uint256 fee = _divUp(borrow * CARBON_FLASH_FEE, 100);
        uint256 due = borrow + fee;
        if (p.chips < due) revert RepayFailed(due, p.chips);
        p.chips -= due;
        pl.chips += fee;

        emit CarbonFlash(roomId, msg.sender, borrow, fee, actions.length);
        _checkWin(roomId, r, msg.sender);
    }

    // ───────────────────────── 森林議會 DAO 執行的法案 ─────────────────────────
    // 法案的算法（選誰、給多少）寫在 GreenDAO，這裡只提供只有議會能呼叫的通用入口。
    // 這些入口不檢查遊戲狀態、也不 revert（除了 NotDao）：一輪結束時的結算在玩家的 endTurn 裡面，revert 會卡住遊戲。

    /// @notice from 付給 to 裡的每個人各 each 松果；from 是 0 表示國庫撥款。全部發完才判定資本家勝利。
    function daoPay(uint256 roomId, address from, address[] calldata to, uint256 each) external {
        _onlyDao();
        Room storage r = rooms[roomId];
        if (from != address(0)) _spend(states[roomId][from], each * to.length);
        for (uint256 i = 0; i < to.length; i++) {
            states[roomId][to[i]].chips += each;
        }
        emit BillPaid(roomId, from, to, each);
        // 先完成所有分配，再檢查最富有者，避免中途結束而漏發其他玩家。
        _checkWin(roomId, r, _richest(roomId, r));
    }

    /// @notice from 分給 to 裡的每個人各 each 片碳權；from 是 0 表示新發行
    function daoGiveCarbon(uint256 roomId, address from, address[] calldata to, uint256 each) external {
        _onlyDao();
        for (uint256 i = 0; i < to.length; i++) {
            if (from == address(0)) carbon.mint(to[i], each);
            else carbon.gameTransfer(from, to[i], each);
        }
        emit BillCarbon(roomId, from, to, each);
    }

    /// @notice 強制徵收 who 目前價值最高的地：照目前價值補償，地變回空地。who 沒有地時回傳 false。
    function daoSeize(uint256 roomId, address who) external returns (bool) {
        _onlyDao();
        Room storage r = rooms[roomId];
        uint256 best;
        uint8 tile;
        for (uint8 t = 0; t < BOARD_SIZE; t++) {
            if (r.owners[t] != who) continue;
            uint256 v = tileValue(roomId, t);
            if (v > best) {
                best = v;
                tile = t;
            }
        }
        if (best == 0) return false;
        _clearTile(r, tile);
        states[roomId][who].chips += best;
        emit TileSeized(roomId, who, tile, best);
        _checkWin(roomId, r, who);
        return true;
    }

    /// @notice 議會替國家收購兩個交易所各一半的碳權並銷毀（國家出資，池子裡的松果不變，碳權變貴）
    function daoBuyPools(uint256 roomId) external {
        _onlyDao();
        uint256[2] memory bought;
        for (uint8 i = 0; i < 2; i++) {
            Pool storage pl = pools[roomId][i];
            bought[i] = pl.carbon / 2; // 池子只剩 1 片時收購 0 片，一定還留至少 1 片
            pl.carbon -= bought[i];
            carbon.retire(address(this), bought[i]);
        }
        emit PoolsBought(roomId, bought[0], bought[1]);
    }

    /// @notice 全面碳稅。每位玩家接下來 LEVY_TURNS 個自己的回合，回合結束時繳「黑煙 × LEVY_PER_SMOKE」，
    ///         稅金直接銷毀。生效期間再次通過會重新計算回合數，不疊加。
    function applyCarbonLevy(uint256 roomId) external {
        _onlyDao();
        Room storage r = rooms[roomId];
        for (uint256 i = 0; i < r.players.length; i++) {
            states[roomId][r.players[i]].levyTurnsLeft = LEVY_TURNS;
        }
    }

    function _onlyDao() internal view {
        if (msg.sender != dao) revert NotDao();
    }

    // ───────────────────────── 內部工具 ─────────────────────────
    function _resolveTile(
        uint256 roomId,
        Room storage r,
        PlayerState storage p,
        address who,
        uint8 tile,
        uint256 rnd
    ) internal {
        (TileKind kind,,) = tileInfo(tile);
        if (kind == TileKind.Property) {
            address owner = r.owners[tile];
            if (owner != address(0) && owner != who) {
                uint256 rent = rentOf(roomId, tile);
                if (rent > p.chips) rent = p.chips; // MVP：付不出來就付光（尚未實作破產）
                p.chips -= rent;
                states[roomId][owner].chips += rent;
                emit RentPaid(roomId, who, owner, rent);
                _checkWin(roomId, r, owner);
            }
        } else if (kind == TileKind.Factory) {
            _addSmoke(roomId, p, who, SMOKE_FACTORY);
        } else if (kind == TileKind.CarbonTax) {
            uint256 tax = p.smoke * 10;
            if (tax > p.chips) tax = p.chips;
            p.chips -= tax;
            emit RentPaid(roomId, who, address(0), tax);
        } else if (kind == TileKind.Chance) {
            uint8 card = uint8(rnd % 3);
            if (card == 0) p.chips += 800; // 綠色補助金
            else if (card == 1) p.chips = p.chips > 500 ? p.chips - 500 : 0; // 環境罰款
            else _addSmoke(roomId, p, who, 15); // 工廠外洩
            emit ChanceDrawn(roomId, who, card);
        }
    }

    function _advanceTurn(uint256 roomId, Room storage r) internal {
        address who = r.players[r.currentIdx];
        // 搶地戰結算：回合結束時拿著地的人就是地主，買回次數歸零（鎖定只到回合結束）
        // 空地或特殊格的擁有者是 0，照寫也一樣，省掉判斷（合約接近大小上限）
        uint8 t = states[roomId][who].position;
        r.firstOwners[t] = r.owners[t];
        r.buybacks[t] = 0;
        _settleTurnEnd(roomId, r, who);
        if (r.status != Status.Playing) return; // 淨零勝利
        r.rolled = false;
        r.upgraded = false;
        r.acted = false;
        r.turnStartedAt = uint64(block.timestamp);
        uint8 next = r.currentIdx + 1;
        if (next >= r.players.length) {
            next = 0;
            r.round += 1;
            // 整輪最後一位玩家結算完畢後，結算這一輪的法案；還有下一輪的話隨機提出下一輪的法案
            if (dao != address(0)) IGreenDAO(dao).settleRound(roomId, r.round - 1, _random(roomId), r.round <= MAX_ROUNDS);
            if (r.status != Status.Playing) return; // 議會分配觸發資本家勝利
            if (r.round > MAX_ROUNDS) {
                _finish(roomId, r, _richest(roomId, r), WinType.RoundLimit);
                return;
            }
        }
        r.currentIdx = next;
    }

    /// @notice 自己的回合結束時（含被跳過）：繳全面碳稅、記錄這回合是否 0 黑煙、判定淨零勝利
    function _settleTurnEnd(uint256 roomId, Room storage r, address who) internal {
        PlayerState storage p = states[roomId][who];
        if (p.levyTurnsLeft > 0) {
            p.levyTurnsLeft -= 1;
            uint256 levy = p.smoke * LEVY_PER_SMOKE;
            if (levy > p.chips) levy = p.chips;
            if (levy > 0) {
                p.chips -= levy;
                emit LevyPaid(roomId, who, levy);
            }
        }

        bool clean = p.smoke == 0;
        p.cleanHistory = uint8(((uint256(p.cleanHistory) << 1) | (clean ? 1 : 0)) & ((1 << NET_ZERO_WINDOW) - 1));
        p.turnsEnded += 1;
        if (clean && p.retired >= WIN_RETIRED && netZeroReady(roomId, who)) _finish(roomId, r, who, WinType.NetZero);
    }

    /// @notice 最近 NET_ZERO_WINDOW 個自己的回合中，是否至少 NET_ZERO_CLEAN 個回合結束時黑煙為 0（含最近一回合）
    function netZeroReady(uint256 roomId, address who) public view returns (bool) {
        PlayerState storage p = states[roomId][who];
        if (p.turnsEnded < NET_ZERO_WINDOW || p.cleanHistory & 1 == 0) return false;
        uint256 count;
        for (uint256 i = 0; i < NET_ZERO_WINDOW; i++) {
            if ((p.cleanHistory >> i) & 1 == 1) count++;
        }
        return count >= NET_ZERO_CLEAN;
    }

    /// @dev 資本家勝利隨時判定；淨零勝利只在自己的回合結束時判定（見 _settleTurnEnd）
    function _checkWin(uint256 roomId, Room storage r, address who) internal {
        if (r.status != Status.Playing) return;
        if (states[roomId][who].chips >= WIN_CHIPS) _finish(roomId, r, who, WinType.Capitalist);
    }

    function _finish(uint256 roomId, Room storage r, address winner, WinType t) internal {
        r.status = Status.Finished;
        r.winner = winner;
        r.winType = t;
        emit GameFinished(roomId, winner, t);
    }

    function _addSmoke(uint256 roomId, PlayerState storage p, address who, uint256 amount) internal {
        if (amount == 0) return;
        p.smoke += amount;
        emit SmokeAdded(roomId, who, amount, p.smoke);
    }

    function _spend(PlayerState storage p, uint256 amount) internal {
        if (p.chips < amount) revert InsufficientChips(amount, p.chips);
        p.chips -= amount;
    }

    function _divUp(uint256 a, uint256 b) internal pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    /// @notice 前 INJECT_ROUNDS 回合擲骰時，有 1/玩家人數 的機率隨機挑一個池子注入 INJECT_MIN～INJECT_MIN+INJECT_SPAN-1 片碳權
    ///         （只加碳權、不加松果，那個池子的價格會下跌）
    function _maybeInject(uint256 roomId, Room storage r, uint256 rnd) internal {
        uint256 n = r.players.length;
        if (r.round > INJECT_ROUNDS || rnd % n != 0) return;
        rnd /= n;
        uint8 pool = uint8(rnd % 2);
        uint256 amount = INJECT_MIN + ((rnd >> 8) % INJECT_SPAN);
        pools[roomId][pool].carbon += amount;
        carbon.mint(address(this), amount);
        emit CarbonInjected(roomId, pool, amount);
    }

    function _random(uint256 roomId) internal returns (uint256) {
        return uint256(keccak256(abi.encode(block.prevrandao, block.timestamp, msg.sender, roomId, nonce++)));
    }

    function _richest(uint256 roomId, Room storage r) internal view returns (address rich) {
        uint256 best;
        for (uint256 i = 0; i < r.players.length; i++) {
            uint256 c = states[roomId][r.players[i]].chips;
            if (rich == address(0) || c > best) {
                best = c;
                rich = r.players[i];
            }
        }
    }

    /// @dev 地變回空地（抽池跑路、強制徵收）：擁有者、等級、地價、原地主、買回次數都重設，特化在下次買地時覆寫
    function _clearTile(Room storage r, uint8 t) internal {
        r.owners[t] = address(0);
        r.levels[t] = 0;
        r.prices[t] = 0;
        r.firstOwners[t] = address(0);
        r.buybacks[t] = 0;
    }

    function _ownedLevels(Room storage r, address who) internal view returns (uint256 total) {
        for (uint256 t = 0; t < BOARD_SIZE; t++) {
            if (r.owners[t] == who) total += r.levels[t];
        }
    }

    /// @notice 這位玩家下次擲骰前的產出：生態地產碳權、商業地產松果；同色系 3 塊同特化 → 產出 × GROUP_BONUS
    function yieldOf(uint256 roomId, address who) public view returns (uint256 carbonOut, uint256 chipsOut) {
        Room storage r = rooms[roomId];
        for (uint8 t = 0; t < BOARD_SIZE; t++) {
            if (r.owners[t] != who) continue;
            (, uint8 g, uint256 base) = tileInfo(t);
            uint256 mult = _groupSameSpec(r, who, g, r.specs[t]) ? GROUP_BONUS : 1;
            if (r.specs[t] == Spec.Eco) carbonOut += ECO_YIELD * r.levels[t] * mult;
            else chipsOut += (base * COMMERCE_YIELD_PCT / 100) * r.levels[t] * mult;
        }
    }

    /// @dev 這個色系 3 塊是否都屬於 who，而且都是同一種特化
    function _groupSameSpec(Room storage r, address who, uint8 group, Spec spec) internal view returns (bool) {
        uint256 count;
        for (uint8 t = 0; t < BOARD_SIZE; t++) {
            (TileKind kind, uint8 g,) = tileInfo(t);
            if (kind != TileKind.Property || g != group) continue;
            if (r.owners[t] != who || r.specs[t] != spec) return false;
            count++;
        }
        return count == 3;
    }

    function _hasFullGroup(Room storage r, address who) internal view returns (bool) {
        uint8[6] memory count;
        for (uint8 t = 0; t < BOARD_SIZE; t++) {
            if (r.owners[t] == who) {
                (, uint8 g,) = tileInfo(t);
                count[g] += 1;
            }
        }
        for (uint256 g = 0; g < 6; g++) {
            if (count[g] == 3) return true;
        }
        return false;
    }

    // ───────────────────────── 棋盤定義（純函式，前端也會呼叫） ─────────────────────────
    /// @notice 24 格：4 個角落 + 2 格機會 + 18 塊綠能保護區（6 色系 × 3 塊）
    function tileInfo(uint8 tile) internal pure returns (TileKind kind, uint8 group, uint256 price) {
        if (tile == 0) return (TileKind.Start, 0, 0);
        if (tile == 6) return (TileKind.Factory, 0, 0);
        if (tile == 12) return (TileKind.Council, 0, 0);
        if (tile == 18) return (TileKind.CarbonTax, 0, 0);
        if (tile == 3 || tile == 15) return (TileKind.Chance, 0, 0);
        // 把剩下 18 格依序編號 0..17，每 3 格一個色系
        uint8 idx = tile;
        if (tile > 3) idx -= 1;
        if (tile > 6) idx -= 1;
        if (tile > 12) idx -= 1;
        if (tile > 15) idx -= 1;
        if (tile > 18) idx -= 1;
        idx -= 1; // 扣掉起點
        group = idx / 3;
        price = 800 + uint256(group) * 200;
        return (TileKind.Property, group, price);
    }

    /// @notice 目前地價：買地時是基礎價，之後每次易手漲 TAKEOVER_PCT%；無主地回傳基礎價
    function landPrice(uint256 roomId, uint8 tile) internal view returns (uint256) {
        uint256 price = rooms[roomId].prices[tile];
        if (price > 0) return price;
        (,, uint256 base) = tileInfo(tile);
        return base;
    }

    /// @notice 地塊目前價值：目前地價加上累計升級金額，每次升級投入升級前價值的一半
    function tileValue(uint256 roomId, uint8 tile) internal view returns (uint256 value) {
        value = landPrice(roomId, tile);
        uint8 level = rooms[roomId].levels[tile];
        for (uint8 i = 1; i < level; i++) {
            value += value / 2;
        }
    }

    /// @notice 過路費 = 目前地價 ÷ 5 × 等級
    function rentOf(uint256 roomId, uint8 tile) internal view returns (uint256) {
        return (landPrice(roomId, tile) / 5) * rooms[roomId].levels[tile];
    }

    // ───────────────────────── 查詢（前端與 DAO 用） ─────────────────────────
    function getRoom(uint256 roomId)
        external
        view
        returns (
            address host,
            Status status,
            uint8 currentIdx,
            bool rolled,
            uint16 round,
            uint64 turnStartedAt,
            address winner,
            WinType winType,
            address[] memory players,
            bool upgraded
        )
    {
        Room storage r = rooms[roomId];
        return (
            r.host,
            r.status,
            r.currentIdx,
            r.rolled,
            r.round,
            r.turnStartedAt,
            r.winner,
            r.winType,
            r.players,
            r.upgraded
        );
    }

    /// @notice 這回合的期限，以及目前玩家是否操作過（只能在遊戲開始後呼叫）
    function getTurn(uint256 roomId) external view returns (uint256 deadline, bool acted) {
        return (turnDeadline(roomId), rooms[roomId].acted);
    }

    /// @notice 是否暫停中、暫停的時間點（前端用來停住計時器）
    function pauseState(uint256 roomId) external view returns (bool paused, uint64 pausedAt) {
        Room storage r = rooms[roomId];
        return (r.paused, r.pausedAt);
    }

    function getBoard(uint256 roomId)
        external
        view
        returns (address[24] memory owners, uint8[24] memory levels, Spec[24] memory specs)
    {
        Room storage r = rooms[roomId];
        return (r.owners, r.levels, r.specs);
    }

    /// @notice 每塊地的目前地價（無主地是 0）、地主（搶地戰中是可以買回的人）、這回合搶地戰的買回次數
    function getLand(uint256 roomId)
        external
        view
        returns (uint256[24] memory prices, address[24] memory firstOwners, uint8[24] memory buybacks)
    {
        Room storage r = rooms[roomId];
        return (r.prices, r.firstOwners, r.buybacks);
    }

    function getPlayer(uint256 roomId, address who) external view returns (PlayerState memory) {
        return states[roomId][who];
    }

    function currentRound(uint256 roomId) external view returns (uint16) {
        return rooms[roomId].round;
    }

    function roomStatus(uint256 roomId) external view returns (Status) {
        return rooms[roomId].status;
    }

    function isPlayer(uint256 roomId, address who) external view returns (bool) {
        return states[roomId][who].joined;
    }

    function playerCount(uint256 roomId) internal view returns (uint256) {
        return rooms[roomId].players.length;
    }

    /// @notice 治理聲譽 veCarbon = 累計銷毀的碳權數量
    function reputation(uint256 roomId, address who) external view returns (uint256) {
        return states[roomId][who].retired;
    }
}
