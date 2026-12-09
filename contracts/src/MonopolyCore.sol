// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CarbonToken} from "./CarbonToken.sol";

interface IGreenDAO {
    function settleRound(uint256 roomId, uint16 round) external;
}

/// @title 大總管樹精 MonopolyCore
/// @notice FlashCarbon 碳權博弈大富翁的主合約：房間、回合、擲骰、買地、過路費、
///         閃電貸組合技、碳權交易所（每個房間一個 x·y=k 池）、碳權閃電貸、碳債鎖定與勝利判定。
/// @dev 松果資金 Chips 用合約內部帳本記錄（不是 ERC-20），省掉 approve 的麻煩；
///      碳權 cTON 是真正的 ERC-20（見 CarbonToken.sol）。
///      MVP 先把邏輯集中在一個合約，之後有時間再拆成 FlashVault / CarbonAMM 等模組。
contract MonopolyCore {
    // ───────────────────────── 遊戲參數（數值平衡都改這裡） ─────────────────────────
    uint256 public constant BOARD_SIZE = 24;
    uint256 public constant MAX_PLAYERS = 6;
    uint256 public constant MAX_NICKNAME_BYTES = 24; // 綽號上限（UTF-8 位元組，中文約 8 個字）
    uint256 public constant MAX_ROUNDS = 20;
    uint256 public constant TURN_TIMEOUT = 120; // 秒
    uint256 public constant START_CHIPS = 5_000;
    uint256 public constant START_SMOKE = 30; // 開局黑煙，讓賄選從第一回合就有籌碼
    uint256 public constant GO_SALARY = 1_000;
    uint256 public constant WIN_CHIPS = 12_000;
    uint256 public constant WIN_RETIRED = 40; // 只算超過抵銷黑煙的那一部分（見 retireCarbon）
    // 淨零勝利：最近 NET_ZERO_WINDOW 個自己的回合中，至少 NET_ZERO_CLEAN 個回合結束時黑煙為 0（含這一回合）
    uint256 public constant NET_ZERO_WINDOW = 4;
    uint256 public constant NET_ZERO_CLEAN = 3;

    // 保護區特化：生態地產碳權、商業地產松果；同色系 3 塊同特化 → 產出加倍
    uint256 public constant ECO_YIELD = 2; // 生態地每級每次擲骰產出的碳權片數
    uint256 public constant COMMERCE_YIELD_PCT = 35; // 商業地每級每次擲骰的收入（基礎價 %）
    uint256 public constant GROUP_BONUS = 2;
    uint256 public constant FUEL_SMOKE = 10; // 每次擲骰一定增加的黑煙（燃料），不能用碳權代替

    uint256 public constant SMOKE_LOCK = 100; // 黑煙值超過這個數字就不能擲骰
    uint256 public constant SMOKE_PER_FLASH = 20; // 每次閃電貸
    uint256 public constant SMOKE_FACTORY = 20; // 踩到黑煙工廠
    uint256 public constant SMOKE_CUT_PER_RETIRE = 25; // 每銷毀 1 片碳權抵銷的黑煙

    uint256 public constant FLASH_RATE = 5; // %
    uint256 public constant FLASH_RATE_GROUP = 3; // % 集齊同色系（微電網共鳴）
    uint256 public constant FLASH_MAX_BORROW = 30_000;

    // 碳權交易所：每個房間兩個 x·y=k 池，開局由合約注入流動性（起始價格都是 200）。
    // 森林交易所服務棋盤第 0～11 格，城市交易所服務第 12～23 格；城市池比較淺，價格容易被推動。
    uint8 public constant FOREST = 0;
    uint8 public constant CITY = 1;
    uint256 public constant FOREST_POOL_CARBON = 30;
    uint256 public constant FOREST_POOL_CHIPS = 6_000;
    uint256 public constant CITY_POOL_CARBON = 15;
    uint256 public constant CITY_POOL_CHIPS = 3_000;
    uint256 public constant AMM_FEE_BPS = 100; // 每筆交易 1% 手續費，留在池子裡
    uint256 public constant CARBON_FLASH_FEE = 2; // % 碳權閃電貸手續費，付回借款的池子

    // 森林議會法案 1：全面碳稅
    uint256 public constant LEVY_PER_SMOKE = 5; // 每點黑煙繳幾松果
    uint8 public constant LEVY_TURNS = 3; // 每位玩家接下來幾個自己的回合要繳

    uint256 public constant BUY_VOTE_WINDOW = 30; // 秒：買地投票、賄選階段各自的時限
    uint256 public constant BRIBE_COOLDOWN = 2; // 每位申請人每 2 回合只能賄選一次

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
        RoundLimit // 20 回合到了，資金最多者獲勝
    }

    enum BuyStatus {
        None, // 這回合還沒申請
        Voting, // 第一階段：所有人投票
        Bribing, // 第二階段：有人反對 → 暫停，申請人可以賄賂反對者
        Passed, // 通過，已買下
        Rejected // 沒通過
    }

    enum Ballot {
        None, // 沒投
        Yes,
        No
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

    /// @notice 買地申請：每回合最多一次，其他玩家一人一票，最後贊成 > 反對才能付松果買下
    struct BuyVote {
        uint256 id; // 全域遞增編號，用來區分每一次申請的投票與賄賂
        uint8 tile;
        Spec spec; // 申請時選定的特化
        BuyStatus status;
        uint64 startedAt; // 目前這個階段（投票或賄選）的開始時間
        uint8 yes;
        uint8 no;
    }

    struct PlayerState {
        bool joined;
        uint8 position;
        uint8 lastDie1;
        uint8 lastDie2;
        uint256 chips;
        uint256 smoke;
        uint256 retired; // 淨零進度：累計銷毀碳權中超過抵銷黑煙的片數 = 治理聲譽 veCarbon
        uint16 lastBribeRound; // 最近一次賄選的回合（0 = 從沒賄選過）
        uint8 cleanHistory; // 最近幾個自己的回合結束時黑煙是否為 0（最低位元 = 最近一回合）
        uint16 turnsEnded; // 已經結束的自己回合數
        uint8 levyTurnsLeft; // 全面碳稅還要繳幾個回合
    }

    struct Room {
        address host;
        Status status;
        uint8 currentIdx;
        bool rolled;
        bool upgraded; // 這回合已經升級過（每次停留最多升一級）
        uint16 round;
        uint64 turnStartedAt;
        uint64 turnPausedAt;
        address winner;
        WinType winType;
        bool heavyTaxActive; // 紀錄用：DAO 曾通過重稅法案
        address[] players;
        address[24] owners;
        uint8[24] levels;
        Spec[24] specs;
    }

    CarbonToken public immutable carbon;
    address public immutable deployer;
    address public dao;

    uint256 public roomCount;
    mapping(uint256 => Room) internal rooms;
    mapping(uint256 => mapping(address => PlayerState)) internal states;
    uint256 private nonce;

    uint256 public buyVoteCount;
    mapping(uint256 => BuyVote) internal buyVotes; // roomId => 這回合的買地申請
    mapping(uint256 => mapping(address => Ballot)) public ballots; // 申請編號 => 投票者 => 投了什麼
    mapping(uint256 => mapping(address => uint256)) public bribeOffer; // 申請編號 => 反對者 => 申請人願意吸收的黑煙

    mapping(uint256 => Pool[2]) internal pools; // roomId => 這個房間的兩個碳權池（森林、城市）
    mapping(uint256 => mapping(address => uint16)) public carbonFlashRound; // roomId => 玩家 => 最近一次碳權閃電貸的回合
    mapping(uint256 => mapping(address => string)) public nicknames; // roomId => 玩家 => 綽號（所有人可見）
    mapping(uint256 => mapping(bytes32 => bool)) internal nicknameTaken; // roomId => keccak256(綽號) => 已被使用

    // ───────────────────────── 事件（前端用來顯示遊戲紀錄） ─────────────────────────
    event RoomCreated(uint256 indexed roomId, address indexed host);
    event PlayerJoined(uint256 indexed roomId, address indexed player);
    event GameStarted(uint256 indexed roomId);
    event DiceRolled(uint256 indexed roomId, address indexed player, uint8 d1, uint8 d2, uint8 newPosition);
    event PassedStart(uint256 indexed roomId, address indexed player, uint256 salary);
    event TileBought(uint256 indexed roomId, address indexed player, uint8 tile, uint256 price, Spec spec);
    event TileUpgraded(uint256 indexed roomId, address indexed player, uint8 tile, uint8 level);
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
    event CarbonRetired(uint256 indexed roomId, address indexed player, uint256 amount, uint256 counted);
    event TurnEnded(uint256 indexed roomId, address indexed player, bool skipped);
    event BillApplied(uint256 indexed roomId, uint8 bill, address target, uint256 amount);
    event BuyApplied(
        uint256 indexed roomId, uint256 indexed voteId, address indexed applicant, uint8 tile, uint256 price, Spec spec
    );
    event BuyVoted(uint256 indexed roomId, uint256 indexed voteId, address indexed voter, bool support);
    event BribeStageOpened(uint256 indexed roomId, uint256 indexed voteId, uint8 yes, uint8 no);
    event BribeOffered(
        uint256 indexed roomId, uint256 indexed voteId, address indexed voter, address applicant, uint256 smoke
    );
    /// @param smoke 實際從收賄者轉到申請人身上的黑煙
    event BribeAccepted(
        uint256 indexed roomId, uint256 indexed voteId, address indexed voter, address applicant, uint256 smoke
    );
    event BribeRejected(uint256 indexed roomId, uint256 indexed voteId, address indexed voter, address applicant);
    event BuyResolved(uint256 indexed roomId, uint256 indexed voteId, bool passed, uint8 yes, uint8 no);
    event GameFinished(uint256 indexed roomId, address indexed winner, WinType winType);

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
    error CarbonFlashUsed(); // 這回合已經用過碳權閃電貸
    error BadPool(); // 交易所編號只能是 FOREST 或 CITY
    error CarbonChanged(uint256 before, uint256 afterwards); // 碳權閃電貸結束時碳權數量必須和開始時一樣
    error ZeroAmount();
    error NoBuyVote(); // 目前沒有進行中的買地申請
    error AlreadyApplied(); // 這回合已經申請過
    error BuyVoteEnded(); // 這個階段的時間已過
    error BuyVoteOpen(); // 還有人沒投，而且投票時間還沒到
    error WrongBuyStage(); // 不是這個動作該發生的階段（例如投票階段還不能賄賂）
    error NotObjector(); // 只能賄賂投反對的人
    error AlreadyVoted();
    error ApplicantCannotVote();
    error TurnPaused();
    error TurnExpired();
    error NoBribe(); // 沒有賄賂，或賄賂被申請人降價了
    error BribeTooLarge(uint256 max); // 賄賂不能超過對方目前的黑煙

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
    modifier playing(uint256 roomId) {
        if (rooms[roomId].status != Status.Playing) revert WrongStatus();
        _;
    }

    modifier onlyCurrent(uint256 roomId) {
        Room storage r = rooms[roomId];
        if (r.status != Status.Playing) revert WrongStatus();
        if (r.players[r.currentIdx] != msg.sender) revert NotYourTurn();
        _;
    }

    modifier activeTurn(uint256 roomId) {
        Room storage r = rooms[roomId];
        if (r.turnPausedAt != 0) revert TurnPaused();
        if (block.timestamp >= r.turnStartedAt + TURN_TIMEOUT) revert TurnExpired();
        _;
    }

    modifier onlyJoined(uint256 roomId) {
        if (!states[roomId][msg.sender].joined) revert NotJoined();
        _;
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
        emit GameStarted(roomId);
    }

    // ───────────────────────── 回合流程 ─────────────────────────
    /// @notice 擲骰：先領保護區產出，再排放燃料黑煙，然後移動並結算落點
    function rollDice(uint256 roomId) external onlyCurrent(roomId) activeTurn(roomId) {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        if (r.rolled) revert AlreadyRolled();
        if (p.smoke > SMOKE_LOCK) revert SmokeLocked(p.smoke);
        r.rolled = true;

        // 1) 保護區產出：生態地產碳權、商業地產松果
        (uint256 produced, uint256 income) = yieldOf(roomId, msg.sender);
        if (produced > 0) {
            carbon.mint(msg.sender, produced);
            emit CarbonProduced(roomId, msg.sender, produced);
        }
        if (income > 0) {
            p.chips += income;
            emit CommerceIncome(roomId, msg.sender, income);
        }

        // 2) 燃料：一定排放黑煙，只能事後銷毀碳權抵銷
        _addSmoke(roomId, p, msg.sender, FUEL_SMOKE);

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
            emit PassedStart(roomId, msg.sender, GO_SALARY);
        }
        p.position = uint8(next);
        emit DiceRolled(roomId, msg.sender, d1, d2, uint8(next));

        // 4) 結算落點
        _resolveTile(roomId, r, p, uint8(next), rnd >> 16);
        _checkWin(roomId, r, msg.sender);
    }

    // ───────────────────────── 買地投票與黑煙賄選 ─────────────────────────
    // 流程：
    //   1. 踩到空地 → applyBuy 申請，其他所有玩家 voteBuy 投票（30 秒）
    //   2. 申請人 resolveBuy：
    //      - 沒有人反對 → 直接結算，不進入賄選
    //      - 有人反對，而且申請人這 2 回合還沒賄選過 → 暫停，進入賄選階段（30 秒）
    //   3. 賄選階段：申請人 offerBribe 向反對者開價；反對者 acceptBribe 收下，反對票就改成贊成；
    //      或 rejectBribe 拒絕，開價清掉、維持反對，申請人可以在時間內重新開價
    //   4. 申請人再按一次 resolveBuy：多數決，贊成 > 反對 才付松果買下
    // 賄款是黑煙不是松果：申請人吸收收賄者的黑煙。收賄者甩掉碳債，申請人自己扛風險。

    /// @notice 申請買下目前所在的空地，開放其他玩家投票。每回合只能申請一次。
    /// @param spec 買下後的特化（生態或商業），之後不能更改
    function applyBuy(uint256 roomId, Spec spec) external onlyCurrent(roomId) activeTurn(roomId) returns (uint256 id) {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        if (!r.rolled) revert MustRollFirst();
        if (buyVotes[roomId].status != BuyStatus.None) revert AlreadyApplied();
        uint8 tile = p.position;
        (TileKind kind,, uint256 price) = tileInfo(tile);
        if (kind != TileKind.Property || r.owners[tile] != address(0)) revert NotForSale();
        if (p.chips < price) revert InsufficientChips(price, p.chips);

        id = ++buyVoteCount;
        buyVotes[roomId] = BuyVote(id, tile, spec, BuyStatus.Voting, uint64(block.timestamp), 0, 0);
        r.turnPausedAt = uint64(block.timestamp);
        emit BuyApplied(roomId, id, msg.sender, tile, price, spec);
    }

    /// @notice 投票階段：投贊成或反對，每人一次
    function voteBuy(uint256 roomId, bool support) external playing(roomId) onlyJoined(roomId) {
        BuyVote storage v = _buyStage(roomId, BuyStatus.Voting);
        Room storage r = rooms[roomId];
        if (r.players[r.currentIdx] == msg.sender) revert ApplicantCannotVote();
        if (ballots[v.id][msg.sender] != Ballot.None) revert AlreadyVoted();
        ballots[v.id][msg.sender] = support ? Ballot.Yes : Ballot.No;
        if (support) v.yes += 1;
        else v.no += 1;
        emit BuyVoted(roomId, v.id, msg.sender, support);
    }

    /// @notice 賄選階段：向投反對的人開價，對方收下就改投贊成，申請人吸收他 `smoke` 點黑煙。
    ///         同一階段可以重複呼叫來改價，也可以對好幾位反對者開價，都只算一次賄選。
    function offerBribe(uint256 roomId, address voter, uint256 smoke) external onlyCurrent(roomId) {
        BuyVote storage v = _buyStage(roomId, BuyStatus.Bribing);
        if (ballots[v.id][voter] != Ballot.No) revert NotObjector();
        if (smoke == 0) revert ZeroAmount();
        uint256 max = states[roomId][voter].smoke;
        if (smoke > max) revert BribeTooLarge(max);
        states[roomId][msg.sender].lastBribeRound = rooms[roomId].round; // 開價就用掉這 2 回合的賄選次數
        bribeOffer[v.id][voter] = smoke;
        emit BribeOffered(roomId, v.id, voter, msg.sender, smoke);
    }

    /// @notice 反對者收下賄賂：反對票改成贊成、黑煙轉給申請人，兩件事在同一筆交易完成，
    ///         所以收了就一定是同意，不可能收了還投反對。
    /// @param minSmoke 你看到的開價；申請人在你送出前偷偷降價的話，交易會失敗
    function acceptBribe(uint256 roomId, uint256 minSmoke) external playing(roomId) onlyJoined(roomId) {
        BuyVote storage v = _buyStage(roomId, BuyStatus.Bribing);
        if (ballots[v.id][msg.sender] != Ballot.No) revert NotObjector();
        uint256 offer = bribeOffer[v.id][msg.sender];
        if (offer == 0 || offer < minSmoke) revert NoBribe();

        ballots[v.id][msg.sender] = Ballot.Yes;
        v.no -= 1;
        v.yes += 1;

        PlayerState storage voter = states[roomId][msg.sender];
        uint256 moved = offer < voter.smoke ? offer : voter.smoke; // 開價後對方可能自己銷毀碳權減了黑煙
        voter.smoke -= moved;
        Room storage r = rooms[roomId];
        address applicant = r.players[r.currentIdx];
        _addSmoke(roomId, states[roomId][applicant], applicant, moved);
        emit BribeAccepted(roomId, v.id, msg.sender, applicant, moved);
    }

    /// @notice 反對者拒絕賄賂：清掉申請人給自己的開價，票維持反對、黑煙不動。
    ///         申請人在賄選階段時間內可以再用 offerBribe 重新開價。
    function rejectBribe(uint256 roomId) external playing(roomId) onlyJoined(roomId) {
        BuyVote storage v = _buyStage(roomId, BuyStatus.Bribing);
        if (ballots[v.id][msg.sender] != Ballot.No) revert NotObjector();
        if (bribeOffer[v.id][msg.sender] == 0) revert NoBribe();

        bribeOffer[v.id][msg.sender] = 0;
        Room storage r = rooms[roomId];
        emit BribeRejected(roomId, v.id, msg.sender, r.players[r.currentIdx]);
    }

    /// @notice 申請人結算目前的階段。
    ///         投票階段：全員投完或 30 秒到才能結算（沒投的不計）；有人反對又能賄選 → 進入賄選階段。
    ///         賄選階段：申請人隨時可以結算（例如反對者收賄之後，或放棄賄選）。
    function resolveBuy(uint256 roomId) external onlyCurrent(roomId) {
        Room storage r = rooms[roomId];
        _resolveBuy(roomId, r, buyVotes[roomId]);
    }

    function _resolveBuy(uint256 roomId, Room storage r, BuyVote storage v) internal {
        address applicant = r.players[r.currentIdx];
        if (v.status == BuyStatus.Voting) {
            bool allVoted = v.yes + v.no >= r.players.length - 1;
            if (!allVoted && block.timestamp <= v.startedAt + BUY_VOTE_WINDOW) revert BuyVoteOpen();
            if (v.no > 0 && canBribe(roomId, applicant)) {
                v.status = BuyStatus.Bribing; // 有人反對 → 暫停，進入賄選
                v.startedAt = uint64(block.timestamp);
                emit BribeStageOpened(roomId, v.id, v.yes, v.no);
                return;
            }
        } else if (v.status != BuyStatus.Bribing) {
            revert NoBuyVote();
        }

        // 沒投票視同不反對：沒人反對（包含沒人投票）→ 通過；
        // 有人反對 → 多數決，贊成 > 反對才通過，平手不通過
        (,, uint256 price) = tileInfo(v.tile);
        PlayerState storage buyer = states[roomId][applicant];
        // 等待期間仍可交易；若松果已不足，申請失敗並恢復倒數。
        bool passed = (v.no == 0 || v.yes > v.no) && r.owners[v.tile] == address(0) && buyer.chips >= price;
        v.status = passed ? BuyStatus.Passed : BuyStatus.Rejected;
        r.turnStartedAt += uint64(block.timestamp) - r.turnPausedAt;
        r.turnPausedAt = 0;
        if (passed) {
            _spend(buyer, price);
            r.owners[v.tile] = applicant;
            r.levels[v.tile] = 1;
            r.specs[v.tile] = v.spec;
            emit TileBought(roomId, applicant, v.tile, price, v.spec);
        }
        emit BuyResolved(roomId, v.id, passed, v.yes, v.no);
    }

    /// @notice 這位玩家現在能不能賄選（每 2 回合一次）
    function canBribe(uint256 roomId, address who) public view returns (bool) {
        uint16 last = states[roomId][who].lastBribeRound;
        return last == 0 || rooms[roomId].round >= last + BRIBE_COOLDOWN;
    }

    function _buyStage(uint256 roomId, BuyStatus stage) internal view returns (BuyVote storage v) {
        v = buyVotes[roomId];
        if (v.status == BuyStatus.None) revert NoBuyVote();
        if (v.status != stage) revert WrongBuyStage();
        if (block.timestamp > v.startedAt + BUY_VOTE_WINDOW) revert BuyVoteEnded();
    }

    /// @notice 升級目前所在、自己擁有的保護區（花費目前價值的一半）。每回合最多升一級。
    function upgradeTile(uint256 roomId) external onlyCurrent(roomId) activeTurn(roomId) {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        if (!r.rolled) revert MustRollFirst();
        if (r.upgraded) revert AlreadyUpgraded();
        uint8 tile = p.position;
        if (r.owners[tile] != msg.sender) revert NotOwner();
        if (r.levels[tile] >= 3) revert MaxLevel();
        uint256 cost = tileValue(tile, r.levels[tile]) / 2;
        _spend(p, cost);
        r.levels[tile] += 1;
        r.upgraded = true;
        emit TileUpgraded(roomId, msg.sender, tile, r.levels[tile]);
    }

    /// @notice 結束回合。被黑煙鎖定的玩家可以不擲骰直接結束。
    function endTurn(uint256 roomId) external onlyCurrent(roomId) activeTurn(roomId) {
        Room storage r = rooms[roomId];
        if (!r.rolled && states[roomId][msg.sender].smoke <= SMOKE_LOCK) revert MustRollFirst();
        emit TurnEnded(roomId, msg.sender, false);
        _advanceTurn(roomId, r);
    }

    /// @notice 回合滿 120 秒時，同房玩家可強制結束回合。
    function skipTurn(uint256 roomId) external playing(roomId) onlyJoined(roomId) {
        Room storage r = rooms[roomId];
        if (r.turnPausedAt != 0) revert TurnPaused();
        if (block.timestamp < r.turnStartedAt + TURN_TIMEOUT) revert TimeoutNotReached();
        _skipTurn(roomId, r);
    }

    /// @notice 自動處理到期回合或買地階段。多個分頁同時送出時，過期的請求不會改變狀態。
    function advanceIfReady(
        uint256 roomId,
        uint16 round,
        uint8 currentIdx,
        uint256 voteId,
        BuyStatus stage
    ) external onlyJoined(roomId) {
        Room storage r = rooms[roomId];
        if (r.status != Status.Playing || r.round != round || r.currentIdx != currentIdx) return;

        BuyVote storage v = buyVotes[roomId];
        if (v.id != voteId || v.status != stage) return;
        if (r.turnPausedAt == 0) {
            if (block.timestamp >= r.turnStartedAt + TURN_TIMEOUT) _skipTurn(roomId, r);
        } else {
            bool expired = block.timestamp > v.startedAt + BUY_VOTE_WINDOW;
            bool allVoted = stage == BuyStatus.Voting && v.yes + v.no >= r.players.length - 1;
            bool noObjectors = stage == BuyStatus.Bribing && v.no == 0;
            if (expired || allVoted || noObjectors) _resolveBuy(roomId, r, v);
        }
    }

    function _skipTurn(uint256 roomId, Room storage r) internal {
        emit TurnEnded(roomId, r.players[r.currentIdx], true);
        _advanceTurn(roomId, r);
    }

    // ───────────────────────── 閃電貸精靈 ─────────────────────────
    /// @notice 借一大筆資金，在「同一筆交易」內連續發動技能，最後必須連本帶利還清。
    ///         還不出來就 revert，剛剛搶來的地全部作廢 —— 這就是交易的原子性。
    function flashCombo(uint256 roomId, uint256 borrow, Action[] calldata actions)
        external
        onlyCurrent(roomId)
        activeTurn(roomId)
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
            uint256 cost = (tileValue(t, r.levels[t]) * 120) / 100; // 付 120% 價值給原屋主當補償
            _spend(p, cost);
            states[roomId][victim].chips += cost;
            r.owners[t] = msg.sender;
            if (r.levels[t] < 3) r.levels[t] += 1;
            smoke = 40;
        } else if (a.skill == Skill.RugPull) {
            uint8 t = a.target;
            if (t >= BOARD_SIZE || r.owners[t] != msg.sender) revert NotOwner();
            if (r.levels[t] < 2) revert BadTarget(); // 2 級以上才能抽，避免「買地→抽池」無限套利
            (,, uint256 base) = tileInfo(t);
            p.chips += (base * 3) / 2;
            r.owners[t] = address(0);
            r.levels[t] = 0;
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
    function poolOfTile(uint8 tile) public pure returns (uint8) {
        return tile < BOARD_SIZE / 2 ? FOREST : CITY;
    }

    /// @notice 向所在半邊的交易所買碳權。maxCost = 最多願意付的松果（滑點保護），超過就 revert。
    function buyCarbon(uint256 roomId, uint256 amount, uint256 maxCost) external playing(roomId) onlyJoined(roomId) {
        PlayerState storage p = states[roomId][msg.sender];
        _buy(roomId, poolOfTile(p.position), p, amount, maxCost);
    }

    /// @notice 賣碳權給所在半邊的交易所。minGain = 至少要拿到的松果（滑點保護），不到就 revert。
    function sellCarbon(uint256 roomId, uint256 amount, uint256 minGain) external playing(roomId) onlyJoined(roomId) {
        PlayerState storage p = states[roomId][msg.sender];
        _sell(roomId, poolOfTile(p.position), p, amount, minGain);
        _checkWin(roomId, rooms[roomId], msg.sender);
    }

    /// @notice 永久銷毀碳權：先抵銷黑煙，多出來的片數才累積治理聲譽與淨零勝利進度（沒有補貼）。
    ///         抵銷用掉的片數 = ⌈銷毀前黑煙 ÷ SMOKE_CUT_PER_RETIRE⌉（最多 amount 片），不算進度。
    ///         淨零勝利在自己的回合結束時判定。
    function retireCarbon(uint256 roomId, uint256 amount) external playing(roomId) onlyJoined(roomId) {
        if (amount == 0) revert ZeroAmount();
        if (carbon.balanceOf(msg.sender) < amount) revert InsufficientCarbon();
        carbon.retire(msg.sender, amount);

        PlayerState storage p = states[roomId][msg.sender];
        uint256 offset = _divUp(p.smoke, SMOKE_CUT_PER_RETIRE);
        uint256 counted = amount > offset ? amount - offset : 0;
        uint256 cut = amount * SMOKE_CUT_PER_RETIRE;
        p.smoke = p.smoke > cut ? p.smoke - cut : 0;
        p.retired += counted;
        emit CarbonRetired(roomId, msg.sender, amount, counted);
    }

    /// @notice 在 pool 買 amount 片碳權要付多少松果（含手續費）
    function quoteBuy(uint256 roomId, uint8 pool, uint256 amount) public view returns (uint256 cost) {
        if (amount == 0) revert ZeroAmount();
        Pool storage pl = _pool(roomId, pool);
        if (amount >= pl.carbon) revert PoolDepleted();
        uint256 base = _divUp(pl.chips * amount, pl.carbon - amount);
        cost = base + _divUp(base * AMM_FEE_BPS, 10_000);
    }

    /// @notice 在 pool 賣 amount 片碳權能拿到多少松果（已扣手續費）
    function quoteSell(uint256 roomId, uint8 pool, uint256 amount) public view returns (uint256 gain) {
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

    function _buy(uint256 roomId, uint8 pool, PlayerState storage p, uint256 amount, uint256 maxCost) internal {
        uint256 cost = quoteBuy(roomId, pool, amount);
        if (cost > maxCost) revert Slippage(maxCost, cost);
        _spend(p, cost);
        Pool storage pl = pools[roomId][pool];
        pl.carbon -= amount;
        pl.chips += cost;
        carbon.gameTransfer(address(this), msg.sender, amount);
        emit CarbonTraded(roomId, msg.sender, pool, true, amount, cost);
    }

    function _sell(uint256 roomId, uint8 pool, PlayerState storage p, uint256 amount, uint256 minGain) internal {
        uint256 gain = quoteSell(roomId, pool, amount);
        if (carbon.balanceOf(msg.sender) < amount) revert InsufficientCarbon();
        if (gain < minGain) revert Slippage(minGain, gain);
        carbon.gameTransfer(msg.sender, address(this), amount);
        Pool storage pl = pools[roomId][pool];
        pl.carbon += amount;
        pl.chips -= gain;
        p.chips += gain;
        emit CarbonTraded(roomId, msg.sender, pool, false, amount, gain);
    }

    // ───────────────────────── 碳權閃電貸 ─────────────────────────
    /// @notice 從 borrowPool 借松果，在同一筆交易內於兩個交易所之間買賣碳權，最後連本帶利還回 borrowPool。
    ///         用途是跨池價差套利：便宜的池子買、貴的池子賣。
    ///         結束時手上的碳權數量必須和開始時一樣（不能拿來囤貨或繞過「只能在所在半邊交易」），
    ///         不用等自己的回合，碳債鎖定時也能用；每人每回合限 1 次。
    /// @dev 借出的松果一定會在同一筆交易內還回來（否則整筆 revert），所以定價時不從池子扣掉；
    ///      借款上限 = borrowPool 目前的松果存量。
    function carbonFlash(uint256 roomId, uint8 borrowPool, uint256 borrow, CarbonAction[] calldata actions)
        external
        playing(roomId)
        onlyJoined(roomId)
    {
        Room storage r = rooms[roomId];
        PlayerState storage p = states[roomId][msg.sender];
        if (carbonFlashRound[roomId][msg.sender] == r.round) revert CarbonFlashUsed();
        carbonFlashRound[roomId][msg.sender] = r.round;
        if (borrow == 0) revert ZeroAmount();
        Pool storage pl = _pool(roomId, borrowPool);
        if (borrow > pl.chips) revert BorrowTooLarge();
        uint256 carbonBefore = carbon.balanceOf(msg.sender);

        // 借款
        p.chips += borrow;
        _addSmoke(roomId, p, msg.sender, SMOKE_PER_FLASH);

        for (uint256 i = 0; i < actions.length; i++) {
            CarbonAction calldata a = actions[i];
            if (a.op == CarbonOp.Buy) _buy(roomId, a.pool, p, a.amount, a.limit);
            else _sell(roomId, a.pool, p, a.amount, a.limit);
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
    /// @notice 法案 0：對黑煙值最高的「黑煙王」徵收 25% 資金，平分給其他玩家
    function applyHeavyTax(uint256 roomId) external playing(roomId) {
        if (msg.sender != dao) revert NotDao();
        Room storage r = rooms[roomId];
        address king;
        uint256 maxSmoke;
        bool tie; // 黑煙最高的不只一人
        for (uint256 i = 0; i < r.players.length; i++) {
            uint256 s = states[roomId][r.players[i]].smoke;
            if (s > maxSmoke) {
                maxSmoke = s;
                king = r.players[i];
                tie = false;
            } else if (s == maxSmoke && s > 0) {
                tie = true;
            }
        }
        r.heavyTaxActive = true;
        if (king == address(0) || tie) {
            emit BillApplied(roomId, 0, address(0), 0);
            return; // 沒有人排碳，或沒有唯一的黑煙王（例如大家都還是開局的 30），法案通過但沒有對象
        }
        PlayerState storage kp = states[roomId][king];
        uint256 tax = kp.chips / 4;
        kp.chips -= tax;
        uint256 share = tax / (r.players.length - 1);
        for (uint256 i = 0; i < r.players.length; i++) {
            if (r.players[i] != king) states[roomId][r.players[i]].chips += share;
        }
        emit BillApplied(roomId, 0, king, tax);
        // 先完成所有分配，再檢查最富有者，避免中途結束而漏發其他玩家。
        _checkWin(roomId, r, _richest(roomId, r));
    }

    /// @notice 法案 1：全面碳稅。每位玩家接下來 LEVY_TURNS 個自己的回合，回合結束時繳「黑煙 × LEVY_PER_SMOKE」，
    ///         稅金直接銷毀。生效期間再次通過會重新計算回合數，不疊加。
    function applyCarbonLevy(uint256 roomId) external playing(roomId) {
        if (msg.sender != dao) revert NotDao();
        Room storage r = rooms[roomId];
        for (uint256 i = 0; i < r.players.length; i++) {
            states[roomId][r.players[i]].levyTurnsLeft = LEVY_TURNS;
        }
        emit BillApplied(roomId, 1, address(0), LEVY_TURNS);
    }

    // ───────────────────────── 內部工具 ─────────────────────────
    function _resolveTile(uint256 roomId, Room storage r, PlayerState storage p, uint8 tile, uint256 rnd)
        internal
    {
        (TileKind kind,,) = tileInfo(tile);
        if (kind == TileKind.Property) {
            address owner = r.owners[tile];
            if (owner != address(0) && owner != msg.sender) {
                uint256 rent = rentOf(tile, r.levels[tile]);
                if (rent > p.chips) rent = p.chips; // MVP：付不出來就付光（尚未實作破產）
                p.chips -= rent;
                states[roomId][owner].chips += rent;
                emit RentPaid(roomId, msg.sender, owner, rent);
                _checkWin(roomId, r, owner);
            }
        } else if (kind == TileKind.Factory) {
            _addSmoke(roomId, p, msg.sender, SMOKE_FACTORY);
        } else if (kind == TileKind.CarbonTax) {
            uint256 tax = p.smoke * 10;
            if (tax > p.chips) tax = p.chips;
            p.chips -= tax;
            emit RentPaid(roomId, msg.sender, address(0), tax);
        } else if (kind == TileKind.Chance) {
            uint8 card = uint8(rnd % 3);
            if (card == 0) p.chips += 800; // 綠色補助金
            else if (card == 1) p.chips = p.chips > 500 ? p.chips - 500 : 0; // 環境罰款
            else _addSmoke(roomId, p, msg.sender, 15); // 工廠外洩
            emit ChanceDrawn(roomId, msg.sender, card);
        }
    }

    function _advanceTurn(uint256 roomId, Room storage r) internal {
        _settleTurnEnd(roomId, r, r.players[r.currentIdx]);
        if (r.status != Status.Playing) return; // 淨零勝利
        r.rolled = false;
        r.upgraded = false;
        delete buyVotes[roomId]; // 清除已結算的買地申請
        r.turnStartedAt = uint64(block.timestamp);
        uint8 next = r.currentIdx + 1;
        if (next >= r.players.length) {
            next = 0;
            r.round += 1;
            // 整輪最後一位玩家結算完畢後，立即執行該輪議會結果。
            if (dao != address(0)) IGreenDAO(dao).settleRound(roomId, r.round - 1);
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
    function tileInfo(uint8 tile) public pure returns (TileKind kind, uint8 group, uint256 price) {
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

    /// @notice 地塊目前價值：基礎價加上累計升級金額，每次升級投入升級前價值的一半
    function tileValue(uint8 tile, uint8 level) public pure returns (uint256) {
        (,, uint256 base) = tileInfo(tile);
        uint256 value = base;
        for (uint8 i = 1; i < level; i++) {
            value += value / 2;
        }
        return value;
    }

    function rentOf(uint8 tile, uint8 level) public pure returns (uint256) {
        (,, uint256 base) = tileInfo(tile);
        return (base / 5) * level;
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
            uint64 turnPausedAt,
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
            r.turnPausedAt,
            r.upgraded
        );
    }

    function getBoard(uint256 roomId)
        external
        view
        returns (address[24] memory owners, uint8[24] memory levels, Spec[24] memory specs)
    {
        Room storage r = rooms[roomId];
        return (r.owners, r.levels, r.specs);
    }

    function getPlayer(uint256 roomId, address who) external view returns (PlayerState memory) {
        return states[roomId][who];
    }

    function getBuyVote(uint256 roomId) external view returns (BuyVote memory) {
        return buyVotes[roomId];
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

    function playerCount(uint256 roomId) external view returns (uint256) {
        return rooms[roomId].players.length;
    }

    /// @notice 治理聲譽 veCarbon = 累計銷毀的碳權數量
    function reputation(uint256 roomId, address who) external view returns (uint256) {
        return states[roomId][who].retired;
    }
}
