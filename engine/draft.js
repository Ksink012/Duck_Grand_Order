/* 圣杯杀·时缝之战 轮抓引擎（浏览器 / Node 通用，纯数据，无DOM）
 * 状态全部是可JSON序列化的普通对象；所有动作都通过 act(state, seat, action) 进入。
 */
(function (root) {
  const Parser = (typeof module !== 'undefined' && module.exports) ? require('./parser.js') : root.SGParser;
  const RULES = (typeof module !== 'undefined' && module.exports) ? require('./rules.js') : root.SGRules;

  // ---------- 随机数（可复现） ----------
  function rngFrom(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // 把rng状态存在state里，保证同一个state可复现
  function rand(state) {
    const r = rngFrom(state.rngSeed);
    const v = r();
    state.rngSeed = (state.rngSeed * 1664525 + 1013904223 + Math.floor(v * 1e9)) >>> 0;
    return v;
  }
  function shuffle(state, arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand(state) * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  const uid = (() => { let n = 0; return (p = 'c') => p + Date.now().toString(36) + (n++).toString(36) + Math.random().toString(36).slice(2, 6); })();

  // ---------- 素材库 ----------
  // 卡包：一组可以整体切换的技能（地点大奖也属于某个卡包）；旧数据没写卡包的算「魔法少女」
  const DEFAULT_PACK = '魔法少女';
  function cardPack(c) { return (c && c.pack) || DEFAULT_PACK; }
  function cardKey(c) { return (c.name + '|' + (c.character || '') + '|' + cardPack(c)).replace(/\s+/g, ''); }

  /** 把解析出的条目合并进素材库（同名同角色视为同一张，保留已有的、补全缺失字段） */
  function mergeLibrary(lib, entries, separatePrizes = false) {
    const keyFor = c => separatePrizes ? JSON.stringify([cardKey(c), c.location || '']) : cardKey(c);
    lib = lib || { cards: {} };
    const byKey = {};
    for (const id in lib.cards) byKey[keyFor(lib.cards[id])] = id;
    let added = 0, merged = 0;
    for (const e of entries) {
      const k = keyFor(e);
      if (byKey[k]) {
        const c = lib.cards[byKey[k]];
        if (!c.code && e.code) c.code = e.code;
        if (!c.source && e.source) c.source = e.source;
        if (!c.location && e.location) c.location = e.location;
        c.hr = c.hr || e.hr;
        c.pools = Array.from(new Set([...(c.pools || [c.pool]), e.pool]));
        merged++;
      } else {
        const id = uid('c');
        lib.cards[id] = { id, name: e.name, hr: !!e.hr, character: e.character || '', source: e.source || '', type: e.type || 'skill', code: e.code || '', location: e.location || '', pool: e.pool || 'dark', pools: [e.pool || 'dark'], pack: cardPack(e), body: e.body || '', kind: e.kind || Parser.detectKind(e.body), file: e.file || '' };
        byKey[k] = id; added++;
      }
    }
    return { lib, added, merged };
  }

  // ---------- 配包 ----------
  /**
   * 生成卡包：HR尽量平均（同v3.5“平均分配稀有度”），同一角色的条目尽量分散到不同包
   * @param cards Array<card>   选中的轮抓池
   * @param seats 座位数  packSize 每包条数（默认 floor(总数/座位)）
   */
  function buildPacks(state, cards, seats, packSize, balance = true) {
    const size = packSize || Math.floor(cards.length / seats);
    const need = size * seats;
    let pool = shuffle(state, cards.slice());
    const overflow = pool.length > need ? pool.slice(need) : [];
    pool = pool.slice(0, need);
    const packs = Array.from({ length: seats }, () => []);
    if (balance) {
      const hr = pool.filter(c => c.hr), nm = pool.filter(c => !c.hr);
      // 角色分散：按角色排序后轮流发，HR和普通分别轮发
      const deal = (list, startAt) => {
        list.sort((a, b) => (a.character > b.character ? 1 : -1));
        // 角色内部保持随机，角色之间也随机
        const groups = {};
        for (const c of list) (groups[c.character] = groups[c.character] || []).push(c);
        const order = shuffle(state, Object.keys(groups));
        const flat = [];
        for (const k of order) flat.push(...shuffle(state, groups[k]));
        let p = startAt;
        for (const c of flat) {
          let tries = 0;
          while (packs[p % seats].length >= size && tries < seats) { p++; tries++; }
          packs[p % seats].push(c); p++;
        }
        return p;
      };
      const p = deal(hr, 0);
      deal(nm, p);
    } else {
      pool.forEach((c, i) => packs[i % seats].push(c));
    }
    packs.forEach(pk => shuffle(state, pk));
    return { packs: packs.map(pk => pk.map(c => c.id)), overflow: overflow.map(c => c.id), size };
  }

  // ---------- 轮抓状态 ----------
  const DEFAULTS = { seats: 7, picks: 10, keep: 7, packSize: 0, passMode: 'left', hrRule: true, timer: 0, balance: true, manualRounds: false, rateWindow: true, autoAI: true, meow: false };

  function newDraft(opts) {
    const cfg = Object.assign({}, DEFAULTS, opts.config || {});
    const state = {
      v: 1,
      id: opts.id || uid('d'),
      rngSeed: (opts.seed != null ? opts.seed : Math.floor(Math.random() * 2 ** 31)) >>> 0,
      config: cfg,
      phase: 'lobby', // lobby → drafting →（喵式：scramble）→ wishes → keeping → building → done
      cards: {},
      seats: [],
      packs: [],
      holder: [], // holder[seat] = pack index
      round: 0, pickNo: 0,
      witch: opts.witch || null, // 魔女杯 4包7人：明池/残缺包/暗池分配（按座位裁剪后才下发）
      packLog: [], // 每轮发到每个座位手上的包（开局记一次，之后每结算一轮记一次）
      awaitGM: false, // 手动结算模式：全员选好后等GM点「结算本轮」
      field: [], overflow: [],
      fx: { seats: {}, packs: {}, map: [], log: [], seq: 0 }, // 轮抓阶段技能效果（溟痕/高稀豁免/封锁/隐藏等）
      log: [], events: [],
      updatedAt: Date.now(),
    };
    for (const c of opts.cards) state.cards[c.id] = JSON.parse(JSON.stringify(c));
    for (let i = 0; i < cfg.seats; i++) {
      const s = (opts.seatsInit && opts.seatsInit[i]) || {};
      state.seats.push(emptySeat(i, s.name || ('座位' + (i + 1)), s.bot != null ? s.bot : true));
    }
    return state;
  }
  function emptySeat(i, name, bot) {
    return { idx: i, name, bot: !!bot, picks: [], selection: null, pending: null, lastHR: false, records: [], kept: null, build: null, style: 'trained', fxDiscard: false };
  }

  function log(state, msg, data) {
    state.log.push({ t: Date.now(), msg, ...(data || {}) });
    if (state.log.length > 500) state.log.shift();
  }

  function start(state) {
    if (state.phase !== 'lobby') throw new Error('轮抓已经开始');
    // 轮抓数据采集：每一局都采（训练轮抓模型用），只在服务器/本机保存，不下发给玩家
    state.draftCapture = state.draftCapture || { id: uid('cap'), startedAt: new Date().toISOString(), picks: [], sources: {} };
    // 地点大奖不进卡包：单独留作对局里的大奖奖池
    const all = Object.values(state.cards);
    const cards = all.filter(c => !c.location);
    state.prizes = all.filter(c => c.location).map(c => c.id);
    const cfg = state.config;
    if (cards.length < cfg.seats * cfg.picks) throw new Error(`轮抓池只有${cards.length}条，至少需要 ${cfg.seats}×${cfg.picks}=${cfg.seats * cfg.picks} 条`);
    const { packs, overflow, size } = buildPacks(state, cards, cfg.seats, cfg.packSize, cfg.balance);
    if (size < cfg.picks) throw new Error(`每包只有${size}条，少于抓取轮数${cfg.picks}`);
    state.config.packSize = size;
    state.packs = packs;
    state.overflow = [];
    state.discarded = [];
    // 凑不齐一包的余数卡：不进地图池。field=旧规则(进场内池) discard=丢掉 random=随机塞进包 assign=等GM逐张分配
    const mode = cfg.leftover || 'field';
    if (mode === 'assign' && overflow.length) {
      state.leftover = overflow;
      state.phase = 'leftover';
      log(state, `有 ${overflow.length} 张凑不齐一包，等 GM 决定塞进包还是丢掉`);
      return state;
    }
    if (mode === 'field') state.overflow = overflow;
    else if (mode === 'discard') state.discarded = overflow;
    else if (mode === 'random') {
      shuffle(state, overflow.slice()).forEach((id, i) => state.packs[i % state.seats.length].push(id));
    } else state.overflow = overflow;
    beginDrafting(state);
    return state;
  }
  function beginDrafting(state) {
    const cfg = state.config;
    state.leftover = [];
    state.holder = state.seats.map((_, i) => i);
    state.phase = 'drafting';
    state.pickNo = 1;
    state.pickStartedAt = Date.now();
    state.packLog = [];
    recordRound(state);
    log(state, `轮抓开始：${cfg.seats}人 × 每包${cfg.packSize}条，抓${cfg.picks}轮，保留${cfg.keep}项${cfg.manualRounds ? '；每轮由GM手动结算' : ''}${cfg.meow ? '；喵式轮抽法' : ''}${(state.discarded || []).length ? `；${state.discarded.length} 张余数卡丢掉` : ''}`);
    advance(state);
  }
  /** 余数卡分配：mapping = [{card, seat|null}]，seat 为 null 表示丢掉。没写到的默认丢掉 */
  function assignLeftover(state, mapping) {
    if (state.phase !== 'leftover') throw new Error('现在不需要分配余数卡');
    const left = state.leftover.slice();
    const seen = new Set();
    for (const m of mapping || []) {
      if (!m || !left.includes(m.card) || seen.has(m.card)) continue;
      seen.add(m.card);
      if (m.seat == null) { state.discarded.push(m.card); continue; }
      const seat = +m.seat;
      if (!(seat >= 0 && seat < state.seats.length)) throw new Error('没有这个座位');
      state.packs[seat].push(m.card);
    }
    for (const id of left) if (!seen.has(id)) state.discarded.push(id);
    beginDrafting(state);
    return state;
  }

  function packOf(state, seat) { return state.packs[state.holder[seat]] || []; }

  // 记下这一轮每个座位拿到的包（包在传阅中会被人抓走条目，所以要存快照）
  function recordRound(state) {
    state.packLog = state.packLog || [];
    const seats = state.seats.map((_, i) => packOf(state, i).slice());
    // 包记录要能显示“当时”的有效高稀有度，而不是渲染时按当前 fx 重算
    // （重算会被之后的抓取、词条、溟痕等改变，历史轮次就不准了）。
    const rareSeats = state.seats.map((_, i) => {
      const z = fxZone(state, i);
      return seats[i].map(id => !!fxRare(state, i, id, z));
    });
    state.packLog.push({ pickNo: state.pickNo, seats, rareSeats });
    if (state.packLog.length > 60) state.packLog.shift();
  }

  /** 当前这一抓中，该座位可以抓哪些（处理高稀有度限制） */
  function legalPicks(state, seat) {
    return fxLegal(state, seat);
  }

  // ================= 轮抓阶段技能效果（对齐本地 时缝杯轮抓模拟器-联机版 TSDraftFX） =================
  // 只处理“选包过程”：有效稀有度、封锁、隐藏、复制/交换/置入地图、溟痕生成、记录。
  const FX_MH_SOURCE = ['远古血亲', '同归殊途之吟', '"腐化之心"'];
  const FX_MH_BODY = '[被动]抓取本技能上下的技能/宝具后，在其原本的位置生成一个特殊技能【溟痕】。本技能不会从地图中被抽选。';
  function fxNorm(s) { return String(s || '').replace(/[“”]/g, '"').replace(/\s+/g, ''); }

  function fxEnsure(state) {
    if (!state.fx) state.fx = { seats: {}, packs: {}, map: [], log: [], seq: 0 };
    const fx = state.fx;
    if (!fx.seats) fx.seats = {};
    if (!fx.packs) fx.packs = {};
    if (!fx.map) fx.map = [];
    if (!fx.log) fx.log = [];
    if (typeof fx.seq !== 'number') fx.seq = 0;
    return fx;
  }
  function fxSeatFx(state, seat) {
    const fx = fxEnsure(state);
    const k = String(seat);
    if (!fx.seats[k]) fx.seats[k] = { rareFreeChars: [], rareFreeUntil: 0, flip: false, dump: false, records: [], notes: [], extra: [] };
    return fx.seats[k];
  }
  function fxPackFx(state, packIdx) {
    const fx = fxEnsure(state);
    const k = String(packIdx);
    if (!fx.packs[k]) fx.packs[k] = { prey: false, mourn: {}, history: [] };
    if (!fx.packs[k].mourn) fx.packs[k].mourn = {};
    if (!fx.packs[k].history) fx.packs[k].history = [];
    return fx.packs[k];
  }
  function fxLog(state, seat, text) {
    fxEnsure(state).log.push({ r: state.pickNo, s: seat, t: String(text) });
    if (state.fx.log.length > 200) state.fx.log.shift();
  }
  function fxIsNoble(c) { return !!c && (c.type === 'noble' || (Array.isArray(c.kind) && c.kind.includes('宝具'))); }

  /** 包级区域效果：封锁 / 隐藏 / 强制高稀 / 高稀豁免 */
  function fxZone(state, seat) {
    const pack = packOf(state, seat);
    const z = { locked: {}, hidden: {}, forced: {}, rareFree: {}, noHide: false, hideAllRare: false };
    if (!Array.isArray(pack) || !pack.length) return z;
    const cards = pack.map(id => state.cards[id]).filter(Boolean);
    const nbs = idx => [idx > 0 ? pack[idx - 1] : null, idx + 1 < pack.length ? pack[idx + 1] : null].filter(Boolean);
    const has = n => cards.some(c => fxNorm(c.name) === n);
    const hasWrong = has('错谬的心');
    pack.forEach((id, idx) => {
      const c = state.cards[id];
      if (!c) return;
      // 当前包内的卡都参与区域效果判定（选择未结算的卡仍在包内）
      const n = fxNorm(c.name);
      if (n === '懵懂时的爱恋') z.noHide = true;
      if (n.includes('Signorina')) z.hideAllRare = true;
      if (n === '独来独往的侦探') nbs(idx).forEach(id => { z.locked[id] = '相邻【独来独往的侦探】'; });
      if (n === '红色七月之名' && fxNorm(c.character).includes('红色七月')) {
        cards.forEach(x => {
          if (fxIsNoble(x) && fxNorm(x.character).includes('红色七月')) z.locked[x.id] = '【红色七月之名】封宝具';
        });
      }
      if (n === '劣根的心' && !hasWrong) nbs(idx).forEach(id => { z.locked[id] = '相邻【劣根的心】'; });
      if (n === '普通的少年') nbs(idx).forEach(id => { z.forced[id] = true; });
      if (n === '转学而来的美少女') nbs(idx).forEach(id => { z.rareFree[id] = true; });
      if (n === '涂鸦般的我') nbs(idx).forEach(id => { z.hidden[id] = true; });
      if (n === '骗子的房间' && fxNorm(c.character).includes('伊布')) {
        cards.forEach(x => { if (fxNorm(x.character).includes('伊布')) z.rareFree[x.id] = true; });
      }
    });
    if (hasWrong) z.locked = {}; // 【错谬的心】解【劣根的心】的封锁
    if (z.noHide) { z.hidden = {}; z.hideAllRare = false; }
    return z;
  }

  /** 有效稀有度：所有判定/显示都走这里。as：先假设这张有没有{高稀有度}词条（移除一项之后的样子） */
  function fxRare(state, seat, id, z, as) {
    const c = state.cards[id];
    if (!c) return false;
    z = z || fxZone(state, seat);
    let base = !!c.hr;
    if (c.fxRare === 'on') base = true;
    if (c.fxRare === 'off') base = false;
    if (as != null) base = as;
    if (z.forced[id]) base = true;
    if (z.rareFree[id]) base = false;
    const sf = fxSeatFx(state, seat);
    if (sf.flip) base = !base; // 【物品铸造（伪）】
    if (sf.rareFreeUntil && state.pickNo > 0 && state.pickNo <= sf.rareFreeUntil) base = false; // 【3秒极速断案】
    for (const key of sf.rareFreeChars) { // 【大怪兽】/【玫影觅迹】/【晚安布布】
      if (fxNorm(c.character).includes(key) || fxNorm(c.source).includes(key) || fxNorm(c.name).includes(key)) { base = false; break; }
    }
    return base;
  }

  /** 当前这一抓的合法项：封锁项永远不能抓；上一抓拿高稀后不能主动再拿高稀 */
  function fxLegal(state, seat) {
    const s = state.seats[seat];
    const pack = packOf(state, seat);
    if (!s || !Array.isArray(pack)) return [];
    const z = fxZone(state, seat);
    const open = pack.filter(id => !z.locked[id]);
    if (!fxTight(state, seat, z) && !mustRare(state, seat, z)) return open;
    return open.filter(id => pickWays(state, seat, id, z).some(w => w.ok));
  }
  /** 上一抓拿了高稀有度：这一抓不能主动再拿（包里全是高稀有度时除外） */
  function fxTight(state, seat, z) {
    if (!state.config.hrRule || !state.seats[seat].lastHR) return false;
    return packOf(state, seat).some(id => !z.locked[id] && !fxRare(state, seat, id, z));
  }

  // ---------- 喵式轮抽法（GM 可选的特殊规则） ----------
  // 1) 有高稀有度可拿的时候，整场只能跳过一次，用掉以后再遇到就必须拿
  // 2) 抓完以后停在 scramble，等 GM 点「开始扰动」：每人抓到的一整组随机换给另一个人，没有人拿回自己的
  const MEOW_SKIPS = 1;
  /** 这一抓有没有看得见、也拿得了的高稀有度。被隐藏的不算，免得逼着抓的时候说漏 */
  function rareOpen(state, seat, z) {
    z = z || fxZone(state, seat);
    return !fxTight(state, seat, z) && packOf(state, seat).some(id => !z.locked[id] && !fxVeiled(state, seat, id, z) && fxRare(state, seat, id, z));
  }
  const skipsLeft = (state, seat) => Math.max(0, MEOW_SKIPS - (state.seats[seat].hrSkips || 0));
  /** 跳过的机会用完了，这一抓又有高稀有度可拿：必须拿 */
  function mustRare(state, seat, z) { return !!state.config.meow && !skipsLeft(state, seat) && rareOpen(state, seat, z); }
  /** 谁拿谁的：from[i] = 第 i 席换到的是哪一席的。反复洗到没有人拿回自己的，这样每一种换法机会均等 */
  function scrambleOrder(state, n) {
    for (;;) { const from = shuffle(state, Array.from({ length: n }, (_, i) => i)); if (from.every((x, i) => x !== i)) return from; }
  }
  function scramble(state) {
    if (state.phase !== 'scramble') throw new Error(state.scramble ? '已经扰动过了' : '还没抓完，现在不能扰动');
    const from = scrambleOrder(state, state.seats.length), old = state.seats.map(({ picks, records }) => ({ picks, records }));
    // [记录]写在技能上，跟着那一组一起走
    state.seats.forEach((s, i) => { s.gave = old[i].picks.slice(); s.picks = old[from[i]].picks; s.records = old[from[i]].records; });
    state.scramble = { at: Date.now(), from };
    log(state, `扰动完成：${from.length} 组技能全部换了人`); // 日志大家都看得到，不写谁换给谁
    toWishes(state);
    advance(state);
    return state;
  }
  function toWishes(state) {
    state.phase = 'wishes';
    state.awaitGM = false;
    state.pickStartedAt = state.updatedAt = Date.now();
    log(state, '轮抓结束，进入职阶志愿阶段');
  }

  /**
   * 写着「仅轮抓内生效，你可以移除本技能中……一项……」的卡：有哪几项可以移除。
   * cut 被移除的那一项，rows 它在正文里占的行，body 移除后的正文，hr 移除后有没有{高稀有度}
   */
  function trimOpts(c) {
    if (!c || c.fxTrim != null) return []; // 已经移除过一次的不能再移除
    const lines = String(c.body || '').split('\n');
    const at = lines.findIndex(x => /仅轮抓内生效，你可以.*移除本(?:技能|宝具)中.*[被主]动效果/.test(x));
    if (at < 0) return [];
    // 一项 = 效果那一行加上后面的附注；「>>」开头的附带能力说明跟着引用它的那一项走
    const items = []; let def = false;
    lines.forEach((x, i) => {
      if (/^>>/.test(x)) def = true;
      if (!def && i !== at && /^[[<]/.test(x)) items.push([i]);
      else if (i > at && items.length) items[items.length - 1].push(i);
    });
    const passive = r => /^\[被动/.test(lines[r[0]]);
    const list = /主动效果/.test(lines[at]) ? items.filter(r => !passive(r)) : items.filter(passive);
    const hr = /添加\{高稀有度\}/.test(lines[at]);
    return (/最后一项/.test(lines[at]) ? list.slice(-1) : list)
      .map(rows => ({ cut: lines[rows[0]], rows, body: lines.filter((_, i) => !rows.includes(i)).join('\n'), hr }));
  }
  /** 一张牌这一抓的几种抓法：trim 移除第几项（null = 原样抓）、rare 这样抓算不算高稀有度、ok 能不能这样抓 */
  function pickWays(state, seat, id, z) {
    z = z || fxZone(state, seat);
    const tight = fxTight(state, seat, z), must = mustRare(state, seat, z), c = state.cards[id];
    const way = (trim, as, o) => { const rare = fxRare(state, seat, id, z, as); return { ...o, trim, rare, ok: !z.locked[id] && !(tight && rare) && !(must && (!rare || fxVeiled(state, seat, id, z))) }; };
    return [way(null), ...trimOpts(c).map((o, i) => way(i, o.hr, o))];
  }
  /** 代抓时怎么抓：能原样抓就原样抓，不行再移除一项；AI 会把林檎那组的副作用去掉 */
  function autoTrim(state, seat, id, bot) {
    const ok = pickWays(state, seat, id).filter(w => w.ok);
    const way = (bot && ok.find(w => w.hr)) || ok[0];
    return way ? way.trim : null;
  }
  function setPick(s, id, trim) { s.selection = id; if (trim == null) delete s.trim; else s.trim = trim; }

  function fxMasked(state, seat, id, z) {
    if (state.seats?.[seat]?.selection === id) return false; // 自己刚选的卡直接显示，避免确认后仍是？？？
    return fxVeiled(state, seat, id, z || fxZone(state, seat));
  }
  function fxVeiled(state, seat, id, z) { return !!z.hidden[id] || (z.hideAllRare && fxRare(state, seat, id, z)); }
  /** 是否计入“上一抓拿了高稀有”（按卡面/词条改造，不看轮抓内临时豁免；对齐本地 prevRare） */
  function fxLastHR(state, id) {
    const c = state.cards[id];
    return !!(c && (c.fxRare === 'on' || (c.fxRare !== 'off' && c.hr)));
  }

  /** 生成特殊技能【溟痕】 */
  function fxMakeMinghen(state) {
    const fx = fxEnsure(state);
    const id = `FX-${++fx.seq}-MH`;
    state.cards[id] = {
      id, name: '溟痕', hr: false, character: '浊心斯卡蒂（明日方舟）', source: '明日方舟',
      type: 'skill', kind: ['被动'], code: '', location: '', pool: 'dark', pools: ['dark'],
      pack: '', body: FX_MH_BODY, fxGen: true, fxMinghen: true,
    };
    return id;
  }
  function fxCloneCard(state, srcId, suffix) {
    const fx = fxEnsure(state);
    const base = state.cards[srcId];
    if (!base) return null;
    const id = `FX-${++fx.seq}-${suffix}`;
    state.cards[id] = Object.assign({}, JSON.parse(JSON.stringify(base)), { id, fxCopyOf: srcId, fxCopy: true });
    return id;
  }
  function fxToField(state, id) { state.field = state.field || []; state.field.push(id); }
  /** 按选好的抓法改卡面；原文留一份，别人翻自己看过的包时看到的还是原样 */
  function fxTrimCard(c, trim) {
    const o = trimOpts(c)[trim];
    if (!o) return null;
    c.fxWas = { body: c.body, hr: !!c.hr };
    Object.assign(c, { body: o.body, hr: o.hr, fxRare: o.hr ? 'on' : 'off', fxTrim: trim });
    return o;
  }
  function asPrinted(c) {
    if (!c.fxWas) return c;
    const { fxWas, fxRare: r, fxTrim: t, ...rest } = c;
    return { ...rest, ...fxWas };
  }
  function fxAddRareFree(sf, key, state, seat, text) {
    if (!sf.rareFreeChars.includes(key)) sf.rareFreeChars.push(key);
    fxLog(state, seat, text);
  }

  /** 抓取结算：在选择确认且本轮结算时调用（此时 picked 仍在包内） */
  function fxOnPick(state, seat, id) {
    const s = state.seats[seat];
    const packIdx = state.holder[seat];
    const pack = state.packs[packIdx];
    const c = state.cards[id];
    if (!s || !pack || !c) return;
    s.extra = s.extra || [];
    const pos = pack.indexOf(id);
    if (pos < 0) return;
    const sf = fxSeatFx(state, seat);
    const pf = fxPackFx(state, packIdx);
    const n = fxNorm(c.name);
    let mhDone = false;
    const addMH = text => {
      if (mhDone) return;
      const mh = fxMakeMinghen(state);
      pack.splice(pos + 1, 0, mh);
      mhDone = true;
      fxLog(state, seat, text);
    };

    // 【溟痕】 lingering：本技能上下的技能/宝具被抓走后，在原位生成新的【溟痕】
    if (!c.fxMinghen && ((pos > 0 && state.cards[pack[pos - 1]]?.fxMinghen) || (pos + 1 < pack.length && state.cards[pack[pos + 1]]?.fxMinghen))) {
      addMH('相邻【溟痕】：原位再生成【溟痕】');
    }
    // 【捕食习性】标记本包，其他项被拿走即生成
    if (pf.prey && !c.fxGen && n !== '捕食习性') addMH('【捕食习性】：空位生成【溟痕】');
    // 【同葬无光之愿】/【潮涌，潮枯】标记的上下相邻项
    if (pf.mourn[id]) { delete pf.mourn[id]; addMH('【同葬无光之愿】/【潮涌，潮枯】：邻居空位生成【溟痕】'); }

    // A 类：高稀规则改写
    if (n === '3秒极速断案') { sf.rareFreeUntil = Math.max(sf.rareFreeUntil, state.pickNo + 3); fxLog(state, seat, `【3秒极速断案】下三次轮抓无视高稀有度（到第${state.pickNo + 3}抓）`); }
    if (n === '物品铸造（伪）') { sf.flip = !sf.flip; fxLog(state, seat, `【物品铸造（伪）】高稀判定翻转：${sf.flip ? '有↔无' : '已还原'}`); }
    if (n === '大怪兽') fxAddRareFree(sf, '终末鸟', state, seat, '【大怪兽】“终末鸟”来源不再算高稀有度');
    if (n === '玫影觅迹') fxAddRareFree(sf, '隐德来希', state, seat, '【玫影觅迹】“隐德来希”来源不再算高稀有度');
    if (n === '"幸福"的巧克力派' || n === '草帽下的一吻') fxAddRareFree(sf, '晚安布布', state, seat, '之后抓“晚安布布”来源不再卡高稀有度');
    if (n === '骗子的房间') fxLog(state, seat, '【骗子的房间】本包“伊布”来源可连续抓（技能/连携技）');
    if (n === '管理局特权') {
      const prev = pf.history.filter(h => h.id !== id && !fxLastHR(state, h.id)).pop();
      if (prev) {
        const pc = state.cards[prev.id];
        c.fxCopyName = pc ? pc.name : prev.id;
        sf.notes.push('管理局特权复制：' + (pc ? pc.name : prev.id));
        fxLog(state, seat, `【管理局特权】复制同包已被抓的非高稀【${pc ? pc.name : prev.id}】`);
      } else fxLog(state, seat, '【管理局特权】同包没有可复制的已抓非高稀项');
    }

    // G 类：词条改造（移不移除、移除哪一项由抓的人自己选）
    const cut = s.trim == null ? null : fxTrimCard(c, s.trim);
    if (cut) fxLog(state, seat, `【${c.name}】${cut.hr ? '加上' : '去掉'}高稀有度，移除了「${cut.cut.length > 40 ? cut.cut.slice(0, 40) + '…' : cut.cut}」`);

    // D 类：包结构改写
    if (n === '这里没有技能' || n === '这里没有宝具') {
      const cp = fxCloneCard(state, id, 'CPY');
      if (cp) pack.splice(pos + 1, 0, cp);
      const cands = pack.filter(x => x !== id && x !== cp && !state.cards[x]?.fxGen);
      if (cands.length) {
        const drop = cands[Math.floor(rand(state) * cands.length)];
        fxToField(state, drop);
        const dropAt = pack.indexOf(drop);
        if (dropAt >= 0) pack.splice(dropAt, 1); // 原地改数组，保持 resolvePick 持有的 pk 引用
        fxLog(state, seat, `【${c.name}】复制放回本包，另一项【${state.cards[drop].name}】置入地图`);
      } else fxLog(state, seat, `【${c.name}】复制放回本包（本包没有可置入地图的项）`);
    }
    if (n === '荒唐的内购游戏') {
      const cp = fxCloneCard(state, id, 'CPY');
      if (cp) { fxToField(state, cp); fxLog(state, seat, '【荒唐的内购游戏】复制直接置入地图'); }
    }
    if (n === '错误维度的冒险') {
      const cands = pack.filter(x => x !== id && !state.cards[x]?.fxGen);
      const back = s.picks.length ? s.picks[s.picks.length - 1] : null;
      if (cands.length && back) {
        const sw = cands[Math.floor(rand(state) * cands.length)];
        const swAt = pack.indexOf(sw);
        if (swAt >= 0) pack.splice(swAt, 1); // 原地改数组，保持 resolvePick 持有的 pk 引用
        s.picks = s.picks.filter(x => x !== back);
        pack.push(back);
        s.extra.push(sw);
        fxLog(state, seat, `【错误维度的冒险】换走【${state.cards[sw].name}】，把【${state.cards[back].name}】退回本包`);
      } else fxLog(state, seat, '【错误维度的冒险】没有可交换的项');
    }
    if (n.indexOf('最终，让我们注入') === 0) {
      const cands = pack.filter(x => x !== id && !state.cards[x]?.fxGen);
      const srcId = cands.length ? cands[Math.floor(rand(state) * cands.length)] : id;
      const cp = fxCloneCard(state, srcId, 'INJ');
      if (cp) { s.extra.push(cp); fxLog(state, seat, `【最终，让我们注入……】按【${state.cards[srcId].name}】的复制抓取（无视高稀）`); }
    }
    if (n === '"完美的想象"') {
      const dumped = s.picks.slice();
      s.picks = [];
      dumped.forEach(x => fxToField(state, x));
      sf.dump = true;
      fxLog(state, seat, `【“完美的想象”】已抓的 ${dumped.length} 项全部置入地图；之后每包只能选一项置入地图`);
    }

    // E 类：溟痕生成技能
    if (FX_MH_SOURCE.includes(n)) addMH(`【${c.name}】原位生成【溟痕】`);
    if (n === '捕食习性') {
      pf.prey = true;
      fxLog(state, seat, '【捕食习性】本包其他项被拿走会在空位生成【溟痕】');
    }
    if (n === '"潮涌，潮枯"' || n === '同葬无光之愿') {
      if (pos > 0) pf.mourn[pack[pos - 1]] = true;
      if (pos + 1 < pack.length) pf.mourn[pack[pos + 1]] = true;
      fxLog(state, seat, '【同葬无光之愿】/【潮涌，潮枯】上下相邻项被拿走时会生成【溟痕】');
    }

    // C 类：Signorina 获知上家最近一次抓取
    if (n.includes('Signorina')) {
      const prev = pf.history.slice().reverse().find(h => h.seat !== seat || h.r < state.pickNo);
      const pc = prev ? state.cards[prev.id] : null;
      fxLog(state, seat, prev ? `上家（${prev.seat + 1}号）最近一次抓取：【${pc ? pc.name : prev.id}】` : '本包还没有上家记录');
    }

    // F 类：记录
    if (n === '青梅竹马的记忆') {
      const got = s.picks.slice(0, 2);
      got.forEach(pid => {
        const pc = state.cards[pid];
        if (pc) s.records.push({ via: 'fxMem', snapshot: JSON.parse(JSON.stringify(pc)), card: pid, active: false, pickNo: state.pickNo });
      });
      if (got.length) fxLog(state, seat, `【青梅竹马的记忆】备案 ${got.length} 项已抓未配置的技能`);
    }
    // 长臂继续沿用已有的 s.pending 记录机制（见 computePending）

    // 完美的想象：之后抓到的一律进地图
    if (sf.dump && n !== '"完美的想象"') {
      s.fxDiscard = true;
      fxLog(state, seat, '【“完美的想象”】生效中：本项已置入地图（不计入手牌）');
    }

    pf.history.push({ r: state.pickNo, seat, id });
    if (pf.history.length > 30) pf.history.shift();
  }

  function fxEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function fxLogHtml(state) {
    const fx = fxEnsure(state);
    if (!fx.log.length) return '';
    const rows = fx.log.slice(-14).map(x => `<div class="li"><span class="pill">${x.s + 1}号 R${x.r}</span><span class="t">${fxEsc(x.t)}</span></div>`).join('');
    return `<div class="notice" style="margin-top:12px"><b>轮抓效果记录</b> <span class="muted small">（自动结算）</span><div class="list" style="margin-top:8px">${rows}</div></div>`;
  }

  function holdsHook(state, seat, hook) {
    const s = state.seats[seat];
    const ids = s.picks.concat(s.selection ? [s.selection] : []);
    return ids.some(id => Parser.hookOf(state.cards[id]) === hook);
  }

  // 抓取后需要处理的[记录]
  function computePending(state, seat) {
    const s = state.seats[seat];
    const rest = packOf(state, seat).filter(id => id !== s.selection);
    const queue = [];
    const picked = state.cards[s.selection];
    if (Parser.hookOf(picked) === 'longArm' && rest.length) queue.push({ via: 'longArm', options: rest.slice() });
    if (holdsHook(state, seat, 'yeTian')) {
      const skills = rest.filter(id => state.cards[id].type !== 'noble');
      if (skills.length) queue.push({ via: 'yeTian', options: skills, optional: true });
    }
    s.pending = queue.length ? queue : null;
  }

  function act(state, seat, action) {
    const s = state.seats[seat];
    if (!s) throw new Error('没有这个座位');
    switch (action.type) {
      case 'pick':
      case 'repick': {
        if (state.phase !== 'drafting' || (action.pickNo != null && action.pickNo !== state.pickNo)) throw new Error('这轮抓取已结束');
        const replacing = action.type === 'repick';
        if (replacing && (!s.selection || action.pickNo !== state.pickNo || action.previous !== s.selection)) throw new Error('本轮选牌已变化，请重新确认');
        if (!replacing && s.selection) throw new Error('这一抓你已经选过了');
        const trim = action.trim == null ? null : +action.trim, same = action.card === s.selection;
        if (replacing && same && trim === (s.trim == null ? null : s.trim)) break;
        const legal = legalPicks(state, seat);
        if (!legal.includes(action.card)) {
          const zone = fxZone(state, seat);
          if (zone.locked[action.card]) throw new Error(zone.locked[action.card]);
          if (packOf(state, seat).includes(action.card)) throw new Error(mustRare(state, seat, zone) ? '跳过高稀有度的机会用完了，这一抓必须拿高稀有度' : '上一抓拿了高稀有度，这一抓不能主动抓取高稀有度');
          throw new Error('这张不在你当前的包里');
        }
        const way = pickWays(state, seat, action.card).find(w => w.trim === trim);
        if (!way) throw new Error('这张没有这一项可以移除');
        if (!way.ok) throw new Error(mustRare(state, seat) ? '跳过高稀有度的机会用完了，这一抓必须拿高稀有度，这样抓就不算了' : '上一抓拿了高稀有度，' + (trim == null ? '这张要先移除一项才能抓' : way.hr ? '这一抓不能给它加上高稀有度' : '这样抓它仍算高稀有度'));
        if (replacing) s.records = s.records.filter(r => r.pickNo !== state.pickNo);
        setPick(s, action.card, trim);
        if (state.draftCapture) {
          const cap = state.draftCapture;
          cap.sources[seat] = action.by === 'gm' ? 'gm' : 'human';
          (cap.times = cap.times || {})[seat] = Date.now();
          if (replacing && !same) (cap.swaps = cap.swaps || {})[seat] = ((cap.swaps || {})[seat] || 0) + 1;
        }
        if (action.by === 'gm') log(state, `GM替${s.name}${replacing ? '改' : '指定'}抓【${state.cards[action.card].name}】`);
        computePending(state, seat);
        const h = state.holds && state.holds[seat];
        if (h && h.pickNo === state.pickNo && h.stage === 'change' && replacing) delete state.holds[seat]; // 被评价后改了抓：这一手定了
        break;
      }
      case 'record': {
        if (action.pickNo != null && action.pickNo !== state.pickNo) throw new Error('这轮抓取已结束');
        if (!s.pending || !s.pending.length) throw new Error('没有需要[记录]的项');
        const p = s.pending[0];
        if (action.previous != null && action.previous !== s.selection) throw new Error('本轮选牌已变化，请重新确认记录');
        if (action.card == null) {
          if (!p.optional) throw new Error('长臂的记录必须选择一项');
        } else {
          if (!p.options.includes(action.card)) throw new Error('只能记录仍留在包内的项');
          s.records.push({ card: action.card, via: p.via, pickNo: state.pickNo, snapshot: snap(state.cards[action.card]) });
        }
        s.pending.shift();
        if (!s.pending.length) s.pending = null;
        break;
      }
      case 'unpick': {
        if (state.phase !== 'drafting' || !s.selection) break;
        // 撤回本抓的选择（记录也撤回）
        s.records = s.records.filter(r => r.pickNo !== state.pickNo);
        setPick(s, null); s.pending = null;
        if (state.holds) delete state.holds[seat];
        if (state.draftCapture) delete state.draftCapture.sources[seat];
        if (action.by === 'gm') log(state, `GM撤销了${s.name}这一抓`);
        break;
      }
      case 'wishes': {
        if (state.phase !== 'wishes') throw new Error('职阶志愿阶段已结束');
        if (!validWishes(action.wishes)) throw new Error(`请选择 ${wishCount()} 个不重复的职阶志愿`);
        s.build = Object.assign({}, s.build, { wishes: action.wishes.slice() });
        break;
      }
      case 'keep': {
        if (state.phase !== 'keeping') throw new Error('现在不是保留阶段');
        const ids = Array.from(new Set(action.cards || []));
        if (ids.length !== Math.min(state.config.keep, s.picks.length)) throw new Error(`需要恰好保留${state.config.keep}项`);
        if (!ids.every(id => s.picks.includes(id))) throw new Error('只能保留自己抓到的项');
        s.kept = ids;
        break;
      }
      case 'build': {
        if (state.config.draftOnly) throw new Error('这间房只进行轮抓');
        if (state.phase !== 'building' && state.phase !== 'done') throw new Error('现在不是建卡阶段');
        if (state.phase === 'done' && !action.submit) state.phase = 'building';
        const prev = s.build || {};
        s.build = Object.assign({}, prev, action.build || {});
        // 已经分配好的职介不能再改
        if (prev.clsFixed) Object.assign(s.build, { cls: prev.cls, clsFixed: true, clsWish: prev.clsWish, wishes: prev.wishes });
        else { s.build.cls = ''; delete s.build.clsFixed; delete s.build.clsWish; }
        s.build.submitted = !!action.submit;
        if (action.submit) {
          const err = validateBuild(state, seat, s.build);
          if (err.length) { s.build.submitted = false; throw new Error(err.join('；')); }
        }
        break;
      }
      case 'noop': break;
      case 'profile': {
        // 人设资料（性别、背景等）随时可改，不影响提交状态
        if (state.phase !== 'building' && state.phase !== 'done') throw new Error('现在不是建卡阶段');
        const pf = {};
        for (const k of PROFILE_KEYS) if (action.profile && action.profile[k] != null) pf[k] = String(action.profile[k]).slice(0, 4000);
        s.build = Object.assign({}, s.build || {}, pf);
        state.updatedAt = Date.now();
        return state;
      }
      default: throw new Error('未知动作 ' + action.type);
    }
    state.updatedAt = Date.now();
    advance(state);
    return state;
  }

  const PROFILE_KEYS = ['gender', 'hw', 'origin', 'relic', 'align', 'persona', 'story', 'wish', 'notes'];
  function snap(c) { return { name: c.name, character: c.character, type: c.type, hr: c.hr }; }

  function seatReady(state, i) {
    const s = state.seats[i];
    if (state.phase === 'drafting') return !!s.selection && !s.pending && !holdActive(state, i);
    if (state.phase === 'wishes') return validWishes(s.build?.wishes);
    if (state.phase === 'keeping') return !!s.kept;
    if (state.phase === 'building') return !!(s.build && s.build.submitted);
    return true;
  }

  // 观战评价（可有可无）：选定后、这一抓结算前，观战的人可以评一次；
  // 被评价的玩家可以改抓（不限时），改完或点「不改了」才算这一手选好
  const RATE_TIERS = ['夯', '顶级', '人上人', 'NPC', '拉完了'];
  function holdActive(state, i, now = Date.now()) {
    const h = state.holds && state.holds[i];
    return !!h && h.pickNo === state.pickNo && (h.until == null || h.until > now);
  }
  // 观战的人能评的是哪一抓：这一抓已选定就评这一抓；还没选就评刚结算的上一抓
  function rateTarget(state, seat) {
    const s = state.seats[seat]; if (!s || state.phase !== 'drafting') return null;
    if (s.selection) return { pick: state.pickNo, card: s.selection, open: true };
    if (s.picks.length && state.pickNo > 1) return { pick: state.pickNo - 1, card: s.picks[s.picks.length - 1], open: false };
    return null;
  }
  const ratedPick = (state, seat, pick) => (state.ratings || []).some(r => r.seat === seat && r.pick === pick);
  // 普通评价（夯～拉完了）：每抓一次，只弹大字，不影响流程
  // 「区」：每位玩家整场轮抓只能被评一次，只能用在还没结算的这一抓上，被评后 TA 可以改这一抓
  function rateSeat(state, seat, tier, by) {
    if (state.phase !== 'drafting') throw new Error('现在不是轮抓阶段');
    const qu = tier === '区';
    if (!qu && !RATE_TIERS.includes(tier)) throw new Error('没有这个评价');
    const s = state.seats[seat]; const t = rateTarget(state, seat);
    if (!t) throw new Error('TA 还没有确定的一抓可以评价');
    if (ratedPick(state, seat, t.pick)) throw new Error('这一抓已经评价过了');
    if (qu) {
      if (!t.open) throw new Error('「区」只能用在还没结算的这一抓上');
      if (state.quUsed && state.quUsed[seat] != null) throw new Error('TA 在这场轮抓里已经被评过「区」了');
      (state.quUsed = state.quUsed || {})[seat] = state.pickNo;
    }
    const r = { seat, pick: t.pick, tier, by: String(by || '').slice(0, 24), card: t.card, at: Date.now() };
    (state.ratings = state.ratings || []).push(r);
    if (state.ratings.length > 300) state.ratings.shift();
    if (qu) (state.holds = state.holds || {})[seat] = { stage: 'change', pickNo: state.pickNo, until: null, rating: { tier, by: r.by, card: t.card } };
    if (state.draftCapture) {
      (state.draftCapture.ratingLog = state.draftCapture.ratingLog || []).push({ seat: seat + 1, pick: t.pick, tier, card: t.card });
      if (qu) (state.draftCapture.ratings = state.draftCapture.ratings || {})[seat] = { tier, pickNo: state.pickNo, before: t.card };
    }
    log(state, `${s.name}第${t.pick}抓被评价为「${tier}」`);
    state.updatedAt = Date.now();
  }
  // 玩家点「不改了」：提前结束窗口
  function endHold(state, seat) {
    if (state.holds && state.holds[seat]) delete state.holds[seat];
    state.updatedAt = Date.now();
    advance(state);
  }
  // 服务器每秒调用：到点的窗口收掉，能结算就结算；返回是否有变化
  function releaseHolds(state, now = Date.now()) {
    if (!state.holds) return false;
    let changed = false;
    for (const k of Object.keys(state.holds)) {
      const h = state.holds[k];
      if (h.pickNo !== state.pickNo || (h.until != null && h.until <= now)) { delete state.holds[k]; changed = true; }
    }
    if (changed && state.phase === 'drafting') { state.updatedAt = Date.now(); advance(state); }
    return changed;
  }
  function advance(state) {
    let guard = 0;
    while (guard++ < 200) {
      botsAct(state);
      if (!state.seats.every((_, i) => seatReady(state, i))) { state.awaitGM = false; return; }
      // 手动结算：全员选好也不自动结这一轮，等GM点「结算本轮」
      if (state.phase === 'drafting' && state.config.manualRounds && !state.forceResolve) {
        if (!state.awaitGM) log(state, `第${state.pickNo}抓全员已选好，等GM结算`);
        state.awaitGM = true;
        return;
      }
      if (state.phase === 'drafting') { delete state.forceResolve; resolvePick(state); }
      else if (state.phase === 'wishes') {
        resolveClasses(state);
        state.phase = 'keeping';
        state.pickStartedAt = Date.now();
        log(state, `职阶分配完成，进入保留阶段（${state.config.picks}选${state.config.keep}）`);
      }
      else if (state.phase === 'keeping') finishKeeping(state);
      else if (state.phase === 'building') {
        resolveClasses(state);
        botsAct(state);
        resolveClasses(state);
        if (state.seats.every((_, i) => seatReady(state, i))) { state.phase = 'done'; log(state, '所有人建卡完成'); }
        return;
      }
      else return;
    }
  }

  function resolvePick(state) {
    const n = state.seats.length;
    const picked = [];
    state.seats.forEach((s, i) => {
      const pk = packOf(state, i);
      if (state.draftCapture) {
        state.draftCapture.picks.push({
          pick: state.pickNo, seat: i + 1, pack: state.holder[i] + 1,
          offered: pk.slice(), legal: legalPicks(state, i), priorPicks: s.picks.slice(),
          selected: s.selection, ...(s.trim == null ? {} : { trim: s.trim }), source: state.draftCapture.sources[i] || 'unknown',
          rare: pk.map(id => !!fxRare(state, i, id)), lastHR: !!s.lastHR,
          roundStartedAt: state.pickStartedAt || null, selectedAt: (state.draftCapture.times || {})[i] || null,
          swaps: (state.draftCapture.swaps || {})[i] || 0,
          rating: (state.draftCapture.ratings || {})[i] && state.draftCapture.ratings[i].pickNo === state.pickNo ? { tier: state.draftCapture.ratings[i].tier, before: state.draftCapture.ratings[i].before, changed: state.draftCapture.ratings[i].before !== s.selection } : null,
          recorded: s.records.filter(r => r.pickNo === state.pickNo).map(r => r.card),
          gmRec: (state.draftCapture.recs || {})[i] && state.draftCapture.recs[i].pickNo === state.pickNo ? state.draftCapture.recs[i].card : null,
        });
      }
      // 喵式：有高稀有度可拿却没拿，算用掉一次跳过
      if (state.config.meow && rareOpen(state, i) && !pickWays(state, i, s.selection).find(w => w.trim === (s.trim == null ? null : s.trim)).rare) s.hrSkips = (s.hrSkips || 0) + 1;
      // 先结算轮抓技能效果（此时卡仍在原位，溟痕/复制要按原位插入）
      fxOnPick(state, i, s.selection);
      const effHR = fxLastHR(state, s.selection);
      pk.splice(pk.indexOf(s.selection), 1);
      if (s.fxDiscard) {
        fxToField(state, s.selection);
        fxLog(state, i, `【“完美的想象”】本项置入地图：${state.cards[s.selection].name}`);
      } else {
        s.picks.push(s.selection);
      }
      (s.extra || []).forEach(x => {
        if (s.fxDiscard) fxToField(state, x); else s.picks.push(x);
        fxLog(state, i, `额外抓取【${state.cards[x].name}】`);
      });
      s.extra = [];
      s.fxDiscard = false;
      s.lastHR = !!effHR;
      picked.push({ seat: i, card: s.selection, pickNo: state.pickNo });
      setPick(s, null); s.pending = null;
    });
    if (state.draftCapture) { state.draftCapture.sources = {}; state.draftCapture.times = {}; state.draftCapture.swaps = {}; state.draftCapture.ratings = {}; }
    state.holds = {}; state.rated = {};
    state.events.push({ type: 'pickResolved', pickNo: state.pickNo, picked });
    log(state, `第${state.pickNo}抓完成`);
    if (state.pickNo >= state.config.picks) {
      if (!state.config.meow || n < 2) { toWishes(state); return; }
      state.phase = 'scramble';
      state.awaitGM = false;
      state.pickStartedAt = Date.now();
      log(state, '抓完了，等GM开始扰动');
      return;
    }
    // 传包
    const dir = state.config.passMode === 'alternate' ? (state.pickNo % 2 === 1 ? 1 : -1) : (state.config.passMode === 'right' ? -1 : 1);
    const next = new Array(n);
    for (let i = 0; i < n; i++) next[(i + dir + n) % n] = state.holder[i];
    state.holder = next;
    state.pickNo++;
    state.pickStartedAt = Date.now();
    state.awaitGM = false;
    recordRound(state);
  }

  function finishKeeping(state) {
    const field = (state.field || []).slice(); // 轮抓效果已经置入地图的项（这里/荒唐/完美想象）不能被覆盖
    for (const s of state.seats) for (const id of s.picks) if (!s.kept.includes(id)) field.push(id);
    for (const pk of state.packs) field.push(...pk.filter(id => !state.cards[id].fxGen));
    field.push(...state.overflow);
    state.field = field;
    // 无主的魔导书：被丢入场内时，夜天之书的持有者获得效果
    const grimoire = field.find(id => Parser.hookOf(state.cards[id]) === 'grimoire');
    if (grimoire) {
      state.seats.forEach(s => {
        if (s.kept.some(id => Parser.hookOf(state.cards[id]) === 'yeTian')) {
          s.grimoireBonus = true;
          log(state, `【无主的魔导书】被丢入场内，${s.name}（夜天之书持有者）获得其效果`);
        }
      });
    }
    // [记录]只有最终保留夜天之书时生效（长臂的记录按保留长臂判断）
    state.seats.forEach(s => {
      const keepY = s.kept.some(id => Parser.hookOf(state.cards[id]) === 'yeTian');
      const keepL = s.kept.some(id => Parser.hookOf(state.cards[id]) === 'longArm');
      s.records.forEach(r => { r.active = r.via === 'fxMem' ? true : r.via === 'yeTian' ? keepY : keepL; });
    });
    state.phase = state.config.draftOnly ? 'done' : 'building';
    log(state, `保留完成，${field.length}项丢入场内${state.config.draftOnly ? '' : '；进入建卡阶段'}`);
  }

  // ---------- 建卡 ----------
  function attrCost(levelIdx) { return levelIdx; } // E=0 → 每升一级1点
  function servantPoints(build) { return RULES.servantAttrs.points + (build && build.cls === 'Saber' ? 2 : 0); }
  function validateBuild(state, seat, b) {
    const err = [];
    const wishes = Array.isArray(b.wishes) ? b.wishes : [];
    if (!b.clsFixed) {
      const n = wishCount();
      if (wishes.length !== n) err.push(`要填满 ${n} 个职介志愿（现在 ${wishes.length} 个）`);
      else if (new Set(wishes).size !== n || !wishes.every(c => RULES.classes.some(x => x.id === c))) err.push('职介志愿不能重复');
    }
    const may = c => (b.clsFixed ? b.cls === c : wishes.includes(c));
    const a = b.attrs || {};
    const used = RULES.servantAttrs.attrs.reduce((t, x) => t + attrCost(a[x.k] || 0), 0);
    const pts = servantPoints(b);
    if (used !== pts) err.push(`属性点需要恰好用完（${used}/${pts}）`);
    const t = b.tactic || {};
    const tot = (t.r || 0) + (t.g || 0) + (t.b || 0);
    if (tot !== RULES.tactic.total) err.push(`战术分布需要正好${RULES.tactic.total}张（当前${tot}）`);
    if ((t.r || 0) < 6 || (t.g || 0) < 6 || (t.b || 0) < 6) err.push('每种色卡至少6张');
    if (may('Berserker') && !b.berserkColor) err.push('志愿里有Berserker：先选好【狂化】的颜色');
    if (may('Caster') && !b.casterOpt) err.push('志愿里有Caster：先选好【阵地作成】的选项');
    const kept = (state.seats[seat].kept || []).map(id => state.cards[id]);
    if (!b.trueName) err.push('未选择真名');
    else if (!kept.some(c => c.character === b.trueName)) err.push('真名必须来自你保留能力的出处');
    return err;
  }
  // 职介志愿：每人填 7 个志愿；全员提交后按志愿顺序逐轮分配——
  // 第k轮每个还没分到职介的人报自己的第k志愿，已被拿走的跳过；同一职介多人报 → 各roll 1d100，大的拿走，其余顺延到下一志愿
  const WISHES = 7;
  function wishCount() { return Math.min(WISHES, RULES.classes.length); }
  function validWishes(wishes) {
    return Array.isArray(wishes) && wishes.length === wishCount() && new Set(wishes).size === wishes.length && wishes.every(id => RULES.classes.some(c => c.id === id));
  }
  function d100(state) { return 1 + Math.floor(rand(state) * 100); }
  function resolveClasses(state) {
    const open = state.seats.map((_, i) => i).filter(i => { const b = state.seats[i].build; return b && !b.clsFixed && (state.phase === 'wishes' ? validWishes(b.wishes) : b.submitted); });
    if (!open.length) return;
    const taken = new Set(state.seats.filter(s => s.build && s.build.clsFixed).map(s => s.build.cls));
    const left = new Set(open); const rounds = [];
    const assign = (i, cls, k) => {
      const b = state.seats[i].build;
      b.cls = cls; b.clsFixed = true; b.clsWish = k; taken.add(cls); left.delete(i);
      if (cls === 'Saber') {
        // 【七骑之首】+2 属性点：AI 直接加上，玩家回到建卡页分配后再提交
        if (state.phase === 'wishes') b.saberBonus = true;
        else if (state.seats[i].bot) { const ks = Object.keys(b.attrs); for (let n = 2, g = 0; n > 0 && g < 50; g++) { const x = ks[Math.floor(rand(state) * ks.length)]; if (b.attrs[x] < 6) { b.attrs[x]++; n--; } } }
        else { b.submitted = false; b.saberBonus = true; }
      }
    };
    for (let k = 0; k < wishCount() && left.size; k++) {
      const by = {};
      for (const i of left) { const c = (state.seats[i].build.wishes || [])[k]; if (c && !taken.has(c)) (by[c] = by[c] || []).push(i); }
      for (const cls of Object.keys(by)) {
        const who = by[cls];
        let rolls = who.map(i => ({ i, r: who.length > 1 ? d100(state) : 0 }));
        const tries = [];
        if (who.length > 1) {
          rolls.sort((a, b) => b.r - a.r);
          while (rolls[0].r === rolls[1].r) { tries.push(rolls.map(x => Object.assign({}, x))); rolls.forEach(x => { x.r = d100(state); }); rolls.sort((a, b) => b.r - a.r); }
        }
        const win = rolls[0].i;
        assign(win, cls, k + 1);
        rounds.push({ k: k + 1, cls, win, rolls: who.length > 1 ? rolls.map(x => ({ seat: x.i, name: state.seats[x.i].name, r: x.r })) : [], ties: tries.length });
        log(state, who.length > 1
          ? `第${k + 1}志愿 ${cls}：${rolls.map(x => `${state.seats[x.i].name} ${x.r}`).join('，')}${tries.length ? `（平点重roll ${tries.length} 次）` : ''} → ${state.seats[win].name} 获得`
          : `第${k + 1}志愿 ${cls} → ${state.seats[win].name}`);
      }
    }
    // 7个志愿都没中：从剩下的职介里随机分配
    for (const i of [...left]) {
      const rest = RULES.classes.map(c => c.id).filter(c => !taken.has(c));
      const cls = rest[Math.floor(rand(state) * rest.length)];
      assign(i, cls, 0);
      rounds.push({ k: 0, cls, win: i, rolls: [] });
      log(state, `${state.seats[i].name} 的志愿都没中，随机分到 ${cls}`);
    }
    state.evSeq = (state.evSeq || 0) + 1;
    state.events.push({ type: 'classDraft', n: state.evSeq, rounds, result: open.map(i => ({ seat: i, name: state.seats[i].name, cls: state.seats[i].build.cls, wish: state.seats[i].build.clsWish })) });
  }
  // ---------- AI ----------
  const BOT_STYLES = { trained: '对打训练', balanced: '均衡', hr: '高稀有优先', combo: '同角色联动', random: '随机' };
  /* 对打训练出来的强度表（server/tools/drafttrain.js 生成）：w[能力指纹]=强度×100，same=同角色每一对的加分，hr=抓★的代价（下一抓不能再抓★）。
   * 指纹按名字和正文算，正文改过就当不认识，按平均算 */
  // 自动对打训练出来的抓牌打分（13479局）：能力指纹:分数×100，0分的不写。重新训练见 server/tools/drafttrain.js
  const BRAIN_W = '116172:-2,zbtzf1:103,y2pz3n:97,1cjgkhd:96,9i1dg3:87,1ynrsbn:85,1v0p0y3:72,1gvkwbl:72,11mvuen:66,16ii5ri:60,18ksqaj:59,8zz26k:58,1xmwjjk:57,u268w5:55,7yz1na:54,jwsw16:53,ze6yfq:51,17zd16z:50,1jf4nst:50,k6j821:45,16kf024:44,1e8d85c:44,g44c92:43,726vi6:42,1tixh13:42,1d7fi8m:41,17gk5ib:40,1l14pd3:39,hv8i1u:39,pkco97:38,1qh76d3:38,2zp0nm:37,eeel7v:37,gaje5n:36,1xtrak2:36,1mi6ffg:35,ebezy8:34,11ldl4k:34,19r95n3:34,1uraahl:34,gd9zs4:34,hmyitl:33,id3d1j:33,if76vy:32,4n488q:31,17b8awe:31,movw4q:31,1gtf19z:30,olvwf2:29,1pin02a:29,gog1t:28,2gi3mv:27,19vurik:27,5zgnxc:27,1p186s9:26,2onjan:26,13ry381:26,e3n6lf:26,hh9q7s:26,88j025:25,k2z5a:25,18eiyn7:25,1axvl7l:25,3e0yjw:25,1xo2gbu:25,14hl33p:24,1ck9deb:24,17g7z67:24,12abhbi:24,1qynolq:24,1120bti:24,10w0axb:24,11iy04v:23,9xc3y:23,3nv2dq:22,1rz9ypb:22,a1diyh:22,1chgs57:22,9y1u3m:22,4f5987:22,dur7wh:22,14urolf:22,cwyyol:22,14fsiro:21,emtago:21,wwjnaw:21,15j2ujz:21,14m76c7:21,15e0b73:21,2asffi:21,1sxqzbt:21,g5lo82:21,3aaykj:20,2xymqh:20,p4xa3d:20,1nf756q:20,1vc5ayh:20,4xw63q:20,p0pdeo:20,1bttc2i:19,1f6t20y:19,1aldhg3:19,1smo1wp:19,g0emdd:19,1mo3abu:19,n04p4x:19,11bi4s:19,3g7atp:19,mr4569:18,1fdwckm:18,5qp4ig:18,dguiov:18,myrd58:18,iqn1u2:18,pe5kal:18,10y8nhr:18,1iyawsh:18,lbjvi6:18,82i8fx:18,27jejp:18,pbbp38:17,sysa8x:17,1ejfx09:17,1vxbw6h:17,qujfj3:17,j5a8ka:17,4uhd0y:17,1ccypwu:17,17ohdit:17,158d7ko:17,fw1c5x:17,52fng0:17,1d6nzbe:17,1ww71ah:17,1grfe9n:17,1ejgmyv:17,1udw0w7:17,225rtk:16,56amdi:16,frn8s0:16,17and2c:16,18lui5y:16,yty2kr:16,hwkx0o:16,1dw3f8e:16,1d7usx8:16,boq8id:16,1ch6h1e:16,16lyfby:16,1qjywr1:16,11i5qmd:16,hh51vt:16,1bi5d5q:16,e41o5x:16,1f6ozs3:16,18lwj0p:16,12fefcr:16,17o1u0e:16,1cmdd2q:16,3yyl9y:15,6ctbqn:15,1lntyu0:15,1ky1uvi:15,1posjv7:15,frbgsm:15,1x7t4nq:15,p4ndgu:15,1vsh997:15,plnjc1:15,pltqdt:15,tinh1u:15,1p0ulap:15,oyf251:15,3i55fl:15,1wwukpt:15,1w77zwl:14,9e4ehr:14,1t256c1:14,agmhd0:14,4jqqdv:14,3tjq85:14,364mwi:14,86ch8g:14,1vv8alz:14,1f1voar:14,6ycn2n:14,2zhho2:14,11tbqqk:14,siqojk:14,m7tfm8:14,1tmoo0c:14,fvh606:14,dxzrxi:14,1y1f3cc:14,izrbwg:14,1yrg4di:14,15pxtcv:14,2cgchs:14,15q8mgf:14,7802z9:13,xi2yof:13,1myd4ck:13,19e6yk5:13,16n8wif:13,9p37cd:13,1lowvq0:13,18g1hhp:13,1mbhpjl:13,1v9r2j3:13,a1pwcr:13,qw0tf2:13,adys1k:13,h1ymvo:13,si69pj:13,ngo0sn:13,700ck9:13,2bnxrt:12,1rwebz2:12,gbmi5m:12,q2lua4:12,enwgmo:12,c4rs9k:12,1bcw3dx:12,17b14cg:12,scp4xw:12,10c5185:12,1wwwkq2:12,8sodg7:12,1tim5ut:12,1vt28rx:12,1ks3izm:12,sspwzk:12,dxuah7:12,68xnx1:12,5mx122:12,yvis1o:12,l35acs:12,z2o62e:12,gsavm3:12,1v7cwcu:12,vwcsmy:12,lm33pk:12,fjx81h:12,14t6gsd:12,1df1wbm:12,1l3alx:12,1ksgu0o:12,9hjk45:12,3gdxw3:12,1eu2tt4:12,1emqdw5:12,1qxttlk:11,fta6px:11,1qp4lqw:11,7mhfm6:11,1v137k2:11,1bgoabi:11,wy4xcj:11,1ra17r7:11,1j7kvhc:11,4lyuye:11,1y1xvyu:11,1j5imhl:11,1gnaut6:11,1tra29v:11,ea7hjb:11,cnptr8:11,1p7pclo:11,19vclqp:11,7pa07g:11,1o31pev:11,1whspt7:11,n8x0ob:11,1caepkv:11,14jd6vd:11,1t9am1m:11,1a9y8et:11,1mb1tt5:11,1uubg96:10,a4y8kp:10,hfblvn:10,7cvwsi:10,1iybqtk:10,222pig:10,el8cjx:10,ubj5ud:10,1u7ht6l:10,18jvr9m:10,ycb1ca:10,1n8zj1y:10,1v0yw2:10,1hxwsh:10,1m553q4:10,hhc2ts:10,1ym4jud:10,1hbfbdx:10,ygr3ye:10,bdhzzq:10,1gf2xy5:10,hj5lue:10,mdyx4j:10,1ke1835:10,2ah59m:10,1lw2b24:10,1y7isu4:9,17x67zt:9,h6rzpq:9,dp87p1:9,xu0tiw:9,piyo46:9,3auiis:9,n1gtft:9,5920rg:9,695fgn:9,9umfma:9,1f923u1:9,1532zpg:9,1s1oi6r:9,1nv42ok:9,jlf2lo:9,ka75cz:9,1mo1pu:9,1a67xst:9,hat1rw:9,beka9p:9,1yzur6e:9,1lhb0k2:9,12riw75:9,jl6i3f:9,19xlgly:9,g2auxf:9,9pcgjr:9,4lwzos:9,1l935hm:9,1ywggjj:9,kpvjlo:9,9z2tzb:9,yqq39z:9,e2di57:9,i48ban:9,1lhcn16:9,acc32k:9,bmzj29:9,1vhfu0m:9,15cmpgy:9,cvm3pz:9,1a2zs0f:9,1hg6p8e:9,172562z:9,t8r01c:9,1w0ts9s:9,1agky6g:9,13plxuw:8,1v0yiuy:8,17pral8:8,1antjba:8,1w14jya:8,1yhmx4r:8,13ei43r:8,wqgfd2:8,bygv7l:8,8eoi6n:8,6rz15u:8,1v6a73g:8,1a5ih3g:8,1qhj1q4:8,dx4gxx:8,14mzfrw:8,nh5kl8:8,102dzc2:8,1bssswg:8,1d856sj:8,1kh9xi6:8,ft6y3i:8,10f14iz:8,jvuji7:8,1mmeuaz:8,17k9jhb:8,1yetepi:8,pkzq4x:8,apldl8:8,1vgwdq7:8,1hgt093:8,jkh31d:8,1jkhjva:8,yqm13o:8,vo8de9:8,hthgxo:8,1mi37ia:8,1mbkj7w:8,6g5txe:8,1hvlqo9:8,t0bmjs:8,1894q78:8,co4l30:8,17x6py7:8,130ekko:8,1y0fq0:8,lhq5j5:8,f0d4ax:8,5nyf3r:8,2rx575:8,xv1ib9:8,14gf05v:7,eydmeg:7,1omvsit:7,f9mrhi:7,vbqm1w:7,1h9kg4i:7,1xhjd1q:7,1yx3hrm:7,1qua5uw:7,1ectbi1:7,1t57d9z:7,1oskr72:7,1rrzjlf:7,zjnjh0:7,1iz7fr1:7,1wcul24:7,1jgh5mj:7,35qpdm:7,xkgg70:7,1rdmczl:7,1ieylss:7,17fflgm:7,1xiiwat:7,1wbrxlr:7,txbst2:7,r1ctvb:7,msx38:7,1ucxy3y:7,1wgp7e3:7,1t9ygcn:7,ht5fsn:7,4ujxnn:7,15dadu9:7,1lu82ip:7,y7elx6:7,sbedi:7,ulitob:7,j26mc0:7,byk5gp:7,dbozzu:7,323h42:7,1lvf3hm:7,1flbi2x:7,1i3c1bj:7,pe8uzu:7,1tlku3w:7,14a5yet:7,1ppsxyj:7,udad4a:7,1boqc3k:7,8aigng:7,1vgrjc7:7,1g6wn76:7,17uqrn0:7,b4zghj:7,1gtynns:7,b61qnm:7,1kp61kc:7,1v8fjsc:6,u3rxpe:6,1kd77l6:6,gkqzq2:6,sl3odn:6,29a9nf:6,1ee7bl2:6,onwr72:6,19xhadd:6,188jmpx:6,5ak4rs:6,1hvh1jc:6,sojgvh:6,d95127:6,1b4brp6:6,1d81dv7:6,lrzazk:6,1ixiokf:6,h6rxfl:6,l93bts:6,3o3wxk:6,ip5lfj:6,n6xllc:6,1j9gxy9:6,15esoc8:6,ebd6j9:6,1qri7op:6,imbvqg:6,1qrj6rn:6,1yfpo2s:6,1q8yuxd:6,1cipzam:6,dc5g71:6,1u8km8e:6,7419hl:6,1q6srgs:6,3o8s7m:6,1r7b0gi:6,3ttk8r:6,b2cy17:6,12pcv6t:6,r96xii:6,1n3qnsi:6,9db547:6,8yb2qr:6,j8dxjs:6,1epvs2:6,dcevog:6,1dj29vt:6,1az5cs8:6,1l39smj:6,8r3605:6,1ydcd1n:6,1l4ggof:6,f3jmx6:6,essuy1:6,14y6of1:6,10dikim:6,euxbi0:5,1o8jbll:5,1yob3vr:5,1h5wlfz:5,cwetwt:5,851owb:5,1yp1csp:5,1an8n9l:5,vdxdu8:5,18o6hs6:5,11e6hhm:5,1oy0wd4:5,ktz14w:5,dqgumq:5,1vsd6i7:5,1co2ajh:5,dg26xx:5,1osbf9y:5,66hkxv:5,1gt8usf:5,zh5aqu:5,18y2afg:5,16j4nfe:5,12cxfch:5,10k3cc4:5,1ujy1w9:5,o20knz:5,1tg1yo8:5,6wvj:5,1voqghu:5,100qyrv:5,1pr4c2r:5,mjwotg:5,1bs4nt7:5,dxrsnl:5,8tzr9d:5,14v6f9p:5,sj7dm4:5,azbknc:5,1dd9f7h:5,1i70rkg:5,1tob6ue:5,1nf2dvh:5,mprj3z:5,1qv6k5:5,1l8vhp1:5,mvhx1y:5,1vtqdtb:5,10vima4:5,1qhs3mk:5,1pq31kr:5,v3o9gb:5,xwtuai:5,1wsdde1:5,16kq3c0:5,1q025g1:5,1oxprv3:5,1dobar7:5,7ts9gi:5,1rbgh1n:5,13k42z7:5,tzy8ow:5,10my44n:5,178l2b0:5,1uaxwbz:5,1gun4ek:5,1sfeumx:5,mccyxf:5,q2kezi:4,d1fb5e:4,1h2llok:4,gnjc5x:4,4h0ru:4,1ug2x0k:4,w5xv65:4,1t8h4xz:4,fvo2jl:4,1o3e6fn:4,1vyds2x:4,16b49w:4,1r84kbg:4,8rikb8:4,1twh4yv:4,3wns1o:4,1ckrxs0:4,11vm2f0:4,fqhd8y:4,1ird18j:4,1dq09kw:4,1dz6bcd:4,ua2r2w:4,1uwzitm:4,dv37sx:4,12pmmoq:4,6m3w0a:4,11pns91:4,1suhypl:4,1odo4q1:4,1ipcalt:4,k8zdxc:4,109h36i:4,1xm117l:4,db5mvq:4,1l4ceru:4,tpr3ue:4,ga5lsd:4,p7n2ws:4,76r51g:4,1lauv4n:4,1fpnqdt:4,1c9drn:4,cs90a5:4,1c0lovh:4,1brwhrg:4,j69pyc:4,r13cxh:4,19ffr3p:4,407wrb:4,1qccz8z:4,1uc92gn:4,n5fb7z:4,1jjw3vo:4,1puscfl:4,1q4nllz:4,60atjc:4,1bsjj7l:4,1ti37hp:4,w56h5c:4,xg1yfn:4,2yloml:4,1rzra25:4,1juq5q0:4,1ujq8a9:4,1gu4mf5:4,wkbnq8:4,1mioqyd:4,af50ec:4,v3telc:4,z1attn:4,16zxx3u:4,1d5ju1b:4,1xrwak5:4,vklkqu:4,z8hhpa:3,nm3p2b:3,60e6by:3,1rme5xr:3,1wdzh07:3,1di3u1f:3,pw05sc:3,2mwp7c:3,z14oyf:3,5hqaee:3,qxc5dw:3,1iji8ch:3,er72ek:3,10dz7zs:3,1ym2i68:3,vh4mzs:3,1fwyyhd:3,10nhl07:3,dncggm:3,x4rnkr:3,akyetx:3,fqqktj:3,1d5nhnw:3,10bk9z5:3,olnf9m:3,z3ysoy:3,egf1f8:3,17ms465:3,tyfvgw:3,1ebpdjn:3,1655tcj:3,18kt64r:3,c73mu1:3,yujc27:3,1dh74v:3,3esfjl:3,i9vs06:3,1xmvivb:3,j1e4su:3,1cz7xwh:3,eyr9c5:3,d9dpel:3,vn65if:3,1mv8sjw:3,fbbfu6:3,xd2eat:3,1bchjsw:3,1dhhhwn:3,dcw9b9:3,bhcwru:3,74d22m:3,eugtlg:3,a3q7f7:3,1jkzg9i:3,push8i:3,1b8abc5:3,fohnle:3,w4vc3s:3,6mjjxv:3,vf2skj:3,1nnae2v:3,1ou00nb:3,1yh83cp:3,ix5jrz:3,1clz26h:3,187ji2u:3,1i59p6s:3,9arue0:3,v9lo6:3,505eoy:3,4cdcc4:3,1uhqi6p:3,mv9zpz:3,10ej7ce:3,n7tvbm:3,t5hw4p:3,g0jawb:3,1byhihs:3,1e0cwn3:3,pw7y9m:2,11csmt1:2,9ml95o:2,1degxex:2,s6n4s1:2,tjum0o:2,1mi8lb5:2,15mpcdy:2,168e9yh:2,1fxipgw:2,1w0d6ts:2,770zig:2,1qcoe9i:2,yfvzkx:2,1wwvq7m:2,r3z5e4:2,18kry94:2,h5oqsk:2,c79398:2,1a0pn4:2,4pw3s3:2,1aubmf:2,l0yzj1:2,1jq17gy:2,1kqk40c:2,18krn8c:2,1cqkzoe:2,1smlevh:2,vszw7j:2,7rm0bo:2,1ggzh4:2,vk0d2f:2,8owd4h:2,mbkcg:2,fhl1n8:2,1angdiq:2,11zpe2j:2,10wk4jy:2,1ip03lh:2,1rxrkd7:2,4ahvb7:2,1cmiimv:2,mi05z8:2,1yz2ndl:2,10sv1ah:2,yvsk7a:2,18ki987:2,1t4qgsy:2,h2d6o2:2,1lxu9j:2,1pwep7w:2,1ydkgxv:2,lkwncb:2,yz227i:2,1cipuu6:2,1itl4px:2,yj96ax:2,mucg99:2,17opfpc:2,283i2x:2,zxw4cm:2,1gjmvvy:2,14hclbl:2,8mlf5u:2,a5bfkp:2,1ln68u3:2,gen41o:2,1n8bfnp:2,1kka4q1:2,pdzrew:2,rlsl5a:2,1asziid:2,16e7weh:2,13f2v9q:2,1f2gei3:2,1r1fstp:2,1ser4c9:2,12ijbzo:2,lfbpsn:2,17kczxk:2,1ehgcjj:2,7xz5i8:2,1r2cpu5:2,2ab737:2,1k600wp:2,8hol9f:2,bl8ouh:2,ojf90i:1,1br0w83:1,4mwwbg:1,364cuy:1,1avjv24:1,wb6qik:1,1xvc0r5:1,1cvq952:1,dpf8ct:1,2z7tn1:1,qaovbd:1,vkr539:1,g52v4z:1,7jeg6:1,drsbzg:1,1edu8bc:1,18tnsi2:1,1lhhcyc:1,1mt316r:1,l9wew0:1,i4ltn4:1,jg5j22:1,1lj85fx:1,1fnl1pn:1,12nitwx:1,n7tlki:1,b1eorl:1,bsukai:1,1o1g6a2:1,2xaco0:1,mr7xhj:1,19l0h6:1,1p18ot7:1,blnovh:1,d2u7bl:1,28zx7x:1,un0bml:1,4wdvl7:1,zwrpy3:1,1ttdfix:1,1exu2gv:1,moz6o1:1,1s0095e:1,gmdent:1,1uldcxb:1,f969s7:1,14rxi7j:1,azga2j:1,19r7z69:1,1sfaqln:1,1cgriw1:1,adjr56:1,1eu93h8:1,vtc1a8:1,1rlxon9:1,fkn1bg:1,12mya5p:1,alug7o:1,sw9ox7:1,3ops60:1,db6c5k:1,1fd1k3y:1,1w6iv1:1,17ncsm5:1,1mrio31:1,28r8jh:1,1wn39f9:1,169uiem:1,jitryi:1,f762lw:1,1ccgo7a:1,46a4mu:1,11r5xpg:1,tvg41k:1,1d5g2cw:1,jk6cke:1,1gtfif2:-1,19ckov5:-1,1c53lg1:-1,roboi1:-1,1uvlz0v:-1,semvwf:-1,z1ak7e:-1,198vr41:-1,17ry847:-1,1mpda8a:-1,13dpkk0:-1,f5wltp:-1,p2xi3p:-1,vs7thx:-1,yf3cd9:-1,huksy5:-1,1o65ovn:-1,168wt5r:-1,lucy7h:-1,1mrfhlp:-1,a4cmle:-1,122ol00:-1,1wua264:-1,uchr2z:-1,6jgzsw:-1,6rkymk:-1,4pmrz4:-1,1675jbt:-1,1takp8l:-1,spgc24:-1,1y4l3gu:-1,1hn70j3:-1,8iwzow:-1,1c3zpmj:-1,1h4zgwi:-1,17qetch:-1,1blxdpy:-1,w8uuvk:-1,1yhbzrx:-1,t6exuf:-1,imvnur:-1,idxol4:-1,aqf7jj:-1,kdponc:-1,cxfhpo:-1,hat39k:-1,4lwesv:-1,1p2a88y:-1,14rvbcf:-1,1tbd0w3:-1,azut9y:-1,1t6hiwn:-1,ymqojo:-1,1iv8811:-1,1gle7wp:-1,1mcfelf:-1,1dgnnul:-1,1qmr0yl:-1,18mj8r5:-1,130okpm:-1,nh30qm:-1,fpprj3:-1,iox2gf:-1,gdr73o:-1,12h65f5:-1,cghkfl:-1,nz08lu:-1,1gd0l27:-1,1t748ux:-1,110hwwm:-1,82zkgt:-1,vwtbgw:-1,132ci0d:-1,bffnb6:-1,gchqmr:-2,195gpzx:-2,7td3yd:-2,fxi1l9:-2,1wn0hg6:-2,lzvfk6:-2,l2k7ej:-2,104whiy:-2,1qldhei:-2,q6i84n:-2,1cd5618:-2,orhsqj:-2,1vt5g94:-2,kn864y:-2,88ng3:-2,1qs8pv6:-2,1tsvhve:-2,115fnfb:-2,12ogn5b:-2,1pu50wn:-2,1smm1wb:-2,18zcviq:-2,h8ltgb:-2,nzjnhp:-2,1ssfpyo:-2,ee8w93:-2,1tuas5q:-2,1b9ulys:-2,1b688ut:-2,1ppllc6:-2,nl2qqh:-2,vh5njl:-2,7yv9hd:-2,1m5m3iv:-2,p0c19m:-2,1yuw0ii:-2,tlmggn:-2,1e23ds:-2,m93mza:-2,1x4kh6q:-2,3j3pwj:-2,1iyw76k:-2,8eaknt:-2,p5xobb:-2,1cy1t4s:-2,6yzmfx:-2,1o9i19w:-2,1evjjdn:-2,1vdq2j2:-2,1otl88u:-2,1yfy67y:-2,1exjuid:-2,1vhs65k:-2,1xso1na:-2,1o4s448:-2,1b80xii:-2,18jgqjp:-2,1p0eqg4:-2,1blmlx6:-2,5chxfq:-2,fw8ufm:-2,1fsdoyc:-2,rj71r4:-2,grw1lj:-2,1u7m0m1:-2,17worc0:-2,vqx1ex:-2,gwwkkx:-2,m7y19g:-2,1pt78cn:-2,1t7mh1c:-2,8p18du:-2,4zy3bj:-2,3qnrqe:-2,tpaxk:-2,fq0vkr:-2,qqtgpw:-2,5nut5x:-2,xjgq73:-2,1td8l76:-2,uqk8ew:-2,13ok589:-2,9zzce8:-3,6yruwo:-3,nfeprm:-3,1aqc87o:-3,ra0xno:-3,1xtfbqp:-3,178igus:-3,6tgidr:-3,yuwval:-3,1h8wnzv:-3,dpfvj6:-3,1eki0tq:-3,1eif89u:-3,6gikhl:-3,auq8o1:-3,1rqydbi:-3,xwgeqb:-3,1xvtt8v:-3,rpxqft:-3,1ga8kdl:-3,1zf5pl:-3,1tytmif:-3,1pd9btt:-3,1shqiac:-3,1j2w96y:-3,1fo4u1t:-3,1sh9du2:-3,1qq487e:-3,1ev20cm:-3,1mcorq5:-3,ibxvxx:-3,kzr3p4:-3,kksa7e:-3,4mdh5:-3,1dfyrel:-3,2l7xk6:-3,s1lzu1:-3,br28sd:-3,1pswtga:-3,ksa2n0:-3,7pofl9:-3,1mblr3n:-3,1ezf6ps:-3,l3ssnh:-3,o45ixj:-3,1rywryl:-3,hzub9u:-3,vbtpr0:-3,5v93hm:-3,7fqxlr:-3,1mnr406:-3,1avrgqy:-3,1bkwdzj:-3,8j1uqh:-3,1maajbw:-3,9kkwa9:-3,1pti0qb:-3,83i0i0:-3,1gt5gnb:-3,17kgu5k:-3,1s5ddx1:-3,l79dq3:-3,gjwtq0:-3,g7dfyp:-3,13z1xmr:-3,qga6u7:-3,11dcunk:-3,kvjsef:-3,a6wdxs:-3,1rvhlu0:-3,1hyr7jd:-3,1uezyno:-3,dw47ap:-3,z18rtp:-3,7p5khy:-4,l7qlfi:-4,11hkgs7:-4,8o48zv:-4,5pd522:-4,1ljupt7:-4,yf0dvv:-4,14omru0:-4,17whx5p:-4,1k63nsv:-4,8qqpa7:-4,1y75q9m:-4,aux2j3:-4,y8ucay:-4,54lp58:-4,13w9rqu:-4,1easbba:-4,1a9jbnp:-4,1kxzr8m:-4,16bmgfk:-4,19fnx4x:-4,1kgzzy3:-4,1agqanu:-4,1pfcuuy:-4,32k0td:-4,v6ewql:-4,xwpyj:-4,yqblr5:-4,1v1ndxf:-4,1gc9qq5:-4,1yn9n9i:-4,1ajtuto:-4,52mk5x:-4,1oa8wlj:-4,yw5oj1:-4,sg7iag:-4,1l3ayjr:-4,1kxat2o:-4,1kv1gsi:-4,1k7wfq9:-4,gg66an:-4,1hjyzl8:-4,1esv5hz:-4,1qq5p6r:-4,1bgiclo:-4,gvig9a:-4,17k0r5c:-4,1ul2oqq:-4,7ngyeu:-4,1le1asr:-4,jm9vuz:-4,1x0spwb:-4,e5rq68:-4,16e2e8m:-4,1v864po:-4,1k2ejpw:-4,t1lrxg:-4,11syks7:-4,1khhqx3:-4,ujma5e:-4,bsk9cm:-4,568sou:-4,1ow5ezq:-5,12wlzad:-5,1q4no8y:-5,1ykoqjc:-5,1i0gg6c:-5,1kml5xt:-5,1urs31l:-5,ej4ji8:-5,1x5hup5:-5,1nnx5ap:-5,3eyauc:-5,fswmj5:-5,3mug8z:-5,1gzc4qi:-5,5w9fym:-5,1o7u2zg:-5,nutz4d:-5,1vazo0z:-5,16w865l:-5,1pxhz80:-5,11a5s91:-5,10fbimj:-5,z18gdx:-5,2uiyzm:-5,1q87pnx:-5,io4qjz:-5,oxwnp4:-5,m3jmqd:-5,zda0y3:-5,1g3peom:-5,271r0u:-5,1if45ph:-5,5o06f4:-5,tett4e:-5,b2tg1k:-5,o47mxg:-5,s9jgne:-5,wembkd:-5,tnc5bv:-5,x4mu96:-5,pytx62:-5,1gxq70v:-5,efxiu2:-5,w1vo5c:-5,flpob0:-5,ruxe6y:-5,kzfexg:-5,1j27ir2:-5,etv0x6:-5,10mt5kx:-5,2erhn4:-5,1xn85ef:-5,dnufcb:-5,eeywcs:-5,1nk2jgh:-5,x4mblm:-5,1qn2s71:-5,1i4a9eo:-5,12a201:-5,jv7mqc:-5,181lqel:-5,15szcgf:-5,4tfdvi:-6,14moc0z:-6,107rgt6:-6,1cmua75:-6,eyngrp:-6,1kpdl57:-6,wn3dmz:-6,1kw4jnp:-6,wnzwn0:-6,1c79f65:-6,11wsyz5:-6,1oau1vx:-6,wnsoxf:-6,1w07go9:-6,1syn3of:-6,15j1n3f:-6,1y5fba2:-6,ja5jwh:-6,1hl5bez:-6,wrf9kw:-6,1bqfjtq:-6,1hdwrzc:-6,1p95s3i:-6,1859l5f:-6,1vpsw0d:-6,16rnncz:-6,8lq8td:-6,htbcad:-6,tcv46l:-6,5w74st:-6,1elbcyj:-6,dff84w:-6,j1ug3t:-6,ww9xot:-6,1j0hmne:-6,ojpm8t:-6,15terzm:-6,ia78ys:-6,1vzgw6v:-6,1iu2od7:-6,1pzy4lq:-6,h9dmen:-6,1afqr0i:-6,1xsqad4:-6,mor2k3:-6,1w11x8j:-7,1kfedc4:-7,118991g:-7,ugi857:-7,113bxp5:-7,j2vjfd:-7,1aooa3j:-7,1h6vxyk:-7,aoja9p:-7,fh791p:-7,1rr294j:-7,3k7r9b:-7,k07xcg:-7,1nq4zg0:-7,1gdomhk:-7,1hlyc1x:-7,1l6y1im:-7,lgna5o:-7,1tv6rv9:-7,pwp3ag:-7,1qrxcfq:-7,1pl3sj4:-7,1ujsa3k:-7,1omhah7:-7,14v5gyu:-7,gylcvf:-7,16xnyy3:-7,1dp4adl:-7,vj62pc:-7,1d8hk5p:-7,d9dy96:-7,xx2tl0:-7,gopoj:-7,2hkqae:-7,k4a1qj:-7,1copb99:-7,1yxv132:-7,1gwamkv:-7,1h36v11:-7,3203ow:-7,hmr81m:-8,17te61w:-8,1iyi23x:-8,1fvvpu8:-8,1p73pk5:-8,1lmvsi9:-8,1njpttr:-8,1aygon8:-8,1r2auix:-8,1cl6gjk:-8,1oqd90b:-8,1ndcsik:-8,1kt5h0l:-8,savroo:-8,u22ioo:-8,ii0wkf:-8,1604lh9:-8,g30cg8:-8,1hkf4i3:-8,1jv3j58:-8,lhb144:-8,1jxw35g:-8,sxif0t:-8,14qcgzf:-8,1tq7u73:-8,1lepteh:-8,1no9zt0:-8,1ptbs1t:-8,8jfhgs:-8,1nu33bj:-8,vzlccj:-8,9wdh7:-8,7toaxu:-8,18a28ab:-8,1rzopb2:-8,548gvy:-8,1c5vbxo:-8,bzk2qk:-8,kjlgnu:-9,n8rgvb:-9,1d477fx:-9,vw67dg:-9,kagcp0:-9,1hn52xa:-9,cvvtxw:-9,1jk4k0u:-9,k3z78:-9,1ew8dd6:-9,1hn1qnv:-9,7fo1et:-9,dz2tok:-9,j5vrac:-9,19bjd74:-9,qhw0jv:-9,1481fat:-9,1syg9dq:-9,qszi7e:-9,894tvp:-9,1qk8fe:-9,vsi37i:-9,wegmxl:-9,82cob:-9,qn4dom:-9,1o5kgkr:-9,1o51sd6:-9,15w76uj:-9,wyzdmt:-9,1ojrac5:-9,w8um91:-9,aec0ya:-9,12twtxe:-9,1tcxyp4:-10,x9a5m8:-10,573h9v:-10,goy8j7:-10,166g2p1:-10,cw8rb:-10,1fmhqnf:-10,zobfk3:-10,1a38x6x:-10,lsb5g2:-10,14vqosv:-10,18pbox7:-10,1s03cpz:-10,zc4bnl:-10,1hxd2ba:-10,edewzh:-10,1gx1a7f:-10,8pknv2:-10,v3iv59:-10,1rai77a:-10,ycaa4v:-10,1qob1li:-10,5qzab5:-10,1sxq6tz:-10,o1nq6d:-10,b1zn0r:-10,1kezsh4:-10,ypvvks:-11,1mbfsjw:-11,hgxr1u:-11,1igfu7v:-11,wrnw3a:-11,q9s4r4:-11,1dah3aj:-11,1l09hto:-11,1yjjrox:-11,pf6ums:-11,icxow:-11,ufsnkz:-11,tyjomr:-11,bjszxo:-11,giyslh:-11,3gkbvz:-11,lq52gl:-11,q9e9:-11,16em6o5:-11,csmshg:-11,10wolg9:-11,13r2ykj:-11,1vo3zkv:-11,v9p6wp:-12,wv2agl:-12,w6on5:-12,wykhm6:-12,13yv2d:-12,l6jtz5:-12,1ekhfj1:-12,f3n9vk:-12,5ez4tv:-12,1akrm52:-12,1ng4kuy:-12,1dy0hjc:-12,gewwye:-12,f8bqxf:-12,5fje4b:-12,1661vgw:-12,1s5hcfe:-12,xueceh:-12,mt3t3x:-12,kaes92:-12,opr8s9:-12,1g3gymb:-12,otnrd5:-12,10rcl0z:-12,ouqc63:-12,x8gs2d:-13,drftp8:-13,1w3dwxj:-13,ynaige:-13,je2bds:-13,c0zm32:-13,1duhnvm:-13,1bhhehy:-13,1y1ji8:-13,ppd2li:-13,qpgc6:-13,14lgx3w:-13,x60py0:-13,1s7yq2e:-13,19lhkxx:-13,14vpxvp:-13,1q3z0u9:-13,1mg01fa:-13,1swpvs9:-13,1jhypcr:-13,wndgvw:-13,c18oka:-13,k7zr82:-14,kfs5wh:-14,dwrzgz:-14,1qpefko:-14,17dghd3:-14,1dglh0d:-14,xoj4ir:-14,g7mul7:-14,jpqjl1:-14,4i0rmy:-14,1a4t9h3:-15,1g1i818:-15,dcyms4:-15,1bgwxty:-15,1kml6ok:-15,1rkjise:-15,qlluh0:-15,1el8ejf:-15,qvlfqq:-15,1im92vd:-15,6grbtj:-15,1igxipu:-15,dy906n:-15,1s5n980:-15,xujl93:-15,nqkbu4:-15,1iwpvzb:-15,1xjcpfp:-16,17pj0ww:-16,1slxe4u:-16,1ufxhvz:-16,1c6v7uj:-16,14qk942:-16,f4a0ba:-16,11719d3:-16,1t3ue26:-16,12pdglq:-16,l5utdy:-16,1blcmok:-17,1krdimn:-17,qbzf86:-17,14tpcqg:-17,sudzjt:-17,177ygzu:-17,1u3mslg:-18,jh559n:-18,10ss489:-18,m590r3:-18,1ubct8p:-18,1fummhw:-18,f4k1fx:-18,4q6cxu:-19,1jvdy5k:-19,9xt2uk:-19,16knldx:-19,qditfv:-19,r5ed5t:-19,178mt3r:-19,v9t7mw:-20,1sar6ql:-20,shb6rj:-20,qc540i:-20,17hwn8r:-21,1qdrsst:-21,eh3s70:-21,15zt8p3:-21,1v4pool:-21,1ar544n:-22,1wrckqt:-22,xpag32:-22,agbwd1:-22,6u05ly:-22,ydp4gg:-22,1tktduu:-22,1k2jtvz:-22,jluqgx:-22,101ett8:-22,1euf5o3:-23,xk3khw:-23,1s1ntsl:-23,18c9uv:-23,c74n9r:-23,vg18bc:-23,180dexa:-24,1q59orj:-24,te0zy0:-24,urx42r:-24,1flg2gn:-24,3yonhu:-24,ggz060:-24,de0cdx:-24,1cywvgf:-25,nrfenn:-25,1dm3pds:-25,1bktsis:-25,1srzdh2:-25,1l0rt26:-25,1msps5r:-25,3rla5z:-26,aetwem:-27,y2m5o0:-27,fr5ayb:-28,avwf94:-28,janxf7:-28,1t6xkfs:-28,xuw9bg:-29,9d0uz3:-29,1enidqq:-30,4br0gk:-30,xduu13:-30,aaaw8n:-30,1w9qqrp:-30,1oaayep:-31,xs1zf7:-31,yp2acj:-31,9z87u7:-33,8rs3ju:-33,1g86y0j:-33,6qs9kc:-34,gyeg3f:-34,1skrnjh:-34,1r7g197:-34,18vl42m:-35,1ymd764:-36,1qs59ro:-37,83id7k:-37,1qa94p9:-37,hxnp3f:-38,ox0xam:-40,10pwykz:-40,13mmhki:-41,8qfa8m:-41,1hftc61:-41,1uywnmy:-41,ivgctc:-44,9qowkn:-45,mfqlyg:-45,1wrdx7j:-47,11ozp9r:-47,1uulvnl:-48,dwcy49:-49,2ib8tv:-50,wogc2d:-51,xjdfk6:-54,ixs38x:-54,1ks76uj:-54,kogbqi:-57,leui3:-57,b49tj8:-59,130m3eo:-61,1j1gk6d:-61,ep8b6y:-62,19rhnm3:-66,x3ztsj:-67,hlpado:-71,1kdjrz4:-73,17pgfvh:-74,y5plq2:-76,1dzi2o6:-81,wr2usc:-86,85zyt3:-92,1dadmpi:-97,fq0ze1:-97,pce8pb:-103,1xnsljt:-106,x1cj9n:-111,8ktk9m:-112,1qu10oi:-120,st5hdo:-121,h9tkwy:-137';
  let BRAIN = { same: 0.015, hr: 0, w: Object.fromEntries(BRAIN_W.split(',').map(x => { const i = x.lastIndexOf(':'); return [x.slice(0, i), +x.slice(i + 1)]; })) };
  const setBrain = b => { BRAIN = b; };
  const cardPrint = c => { let h = 5381; const s = `${c.name}\n${c.body || ''}`; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
  const brainW = c => { const v = BRAIN && BRAIN.w[cardPrint(c)]; return v == null ? 0 : v / 100; };
  /** 一项能力放进已有的几项里值多少 */
  const brainAdd = (state, id, mine) => { const c = state.cards[id]; return brainW(c) + (BRAIN.same || 0) * mine.filter(x => x !== id && state.cards[x].character && state.cards[x].character === c.character).length; };
  function scoreCard(state, seat, id) {
    const s = state.seats[seat];
    const c = state.cards[id];
    if (s.style === 'trained' && BRAIN) return brainAdd(state, id, s.picks) - (c.hr ? BRAIN.hr || 0 : 0) + (Parser.hookOf(c) === 'yeTian' ? 0.1 : 0) + rand(state) * 0.02;
    const mine = s.picks.map(x => state.cards[x]);
    const sameChar = mine.filter(x => x.character && x.character === c.character).length;
    const nobles = mine.filter(x => x.type === 'noble').length;
    const left = state.config.picks - s.picks.length;
    let v = 1;
    const st = s.style || 'trained';
    if (st === 'random') return rand(state);
    v += c.hr ? (st === 'hr' ? 5 : 3) : 0;
    v += sameChar * (st === 'combo' ? 2.5 : 1.2);
    if (c.type === 'noble' && nobles < 2) v += 1.5 + (left <= 3 ? 2 : 0);
    if (c.type === 'noble' && nobles >= 4) v -= 2;
    // 关键词偏好：被动和卡牌比较稳定
    if (/\[被动\]/.test(c.body)) v += 0.4;
    // 轮抓钩子
    const hook = Parser.hookOf(c);
    if (hook === 'yeTian') v += 2;
    if (hook === 'grimoire') v -= 0.5;
    // 依赖特定职介/难用
    if (/仅轮抓中生效/.test(c.body)) v += 0.5;
    return v + rand(state) * 1.6;
  }
  function botPick(state, seat) {
    const legal = legalPicks(state, seat);
    let best = null, bv = -1e9;
    for (const id of legal) { const v = scoreCard(state, seat, id); if (v > bv) { bv = v; best = id; } }
    return best;
  }
  function botKeep(state, seat) {
    const s = state.seats[seat];
    if (s.style === 'trained' && BRAIN) { // 从抓到的里面逐项丢掉最不值的，直到剩要保留的数
      const keep = s.picks.slice(), need = Math.min(state.config.keep, keep.length);
      while (keep.length > need) { let k = 0, lo = Infinity; keep.forEach((id, i) => { const v = brainAdd(state, id, keep); if (v < lo) { lo = v; k = i; } }); keep.splice(k, 1); }
      return keep;
    }
    const scored = s.picks.map(id => {
      const c = state.cards[id];
      const same = s.picks.filter(x => state.cards[x].character === c.character).length;
      return { id, v: (c.hr ? 3 : 0) + same + (Parser.hookOf(c) === 'yeTian' ? 5 : 0) + rand(state) };
    }).sort((a, b) => b.v - a.v);
    let keep = scored.slice(0, state.config.keep).map(x => x.id);
    // 至少保留1个宝具
    if (!keep.some(id => state.cards[id].type === 'noble')) {
      const n = scored.find(x => state.cards[x.id].type === 'noble');
      if (n) keep[keep.length - 1] = n.id;
    }
    return keep;
  }
  function botWishes(state) {
    // AI 的7个志愿：随机挑（前四骑稍微更受欢迎，制造一点撞车）
    const pool = RULES.classes.map(c => c.id).map(c => ({ c, w: rand(state) + (['Saber', 'Lancer', 'Archer', 'Rider'].includes(c) ? 0.35 : 0) }));
    return pool.sort((a, b) => b.w - a.w).slice(0, wishCount()).map(x => x.c);
  }
  function botBuild(state, seat) {
    const s = state.seats[seat];
    const assigned = s.build?.clsFixed ? s.build : {};
    const wishes = assigned.wishes || botWishes(state);
    const attrs = { str: 0, end: 0, agi: 0, mag: 0, luk: 0 };
    let pts = servantPoints(assigned);
    const keys = Object.keys(attrs);
    while (pts > 0) { const k = keys[Math.floor(rand(state) * keys.length)]; if (attrs[k] < 6) { attrs[k]++; pts--; } }
    const r = 6 + Math.floor(rand(state) * 7), g = 6 + Math.floor(rand(state) * (13 - (r - 6)));
    const kept = s.kept.map(id => state.cards[id]);
    const chars = {}; kept.forEach(c => chars[c.character] = (chars[c.character] || 0) + 1);
    const trueName = Object.keys(chars).sort((a, b) => chars[b] - chars[a])[0];
    return { ...assigned, cls: assigned.cls || '', wishes, attrs, tactic: { r, g, b: 24 - r - g }, trueName, berserkColor: 'r', casterOpt: '2', submitted: true, bot: true };
  }

  function botsAct(state) {
    state.seats.forEach((s, i) => {
      if (!s.bot) return;
      if (state.phase === 'drafting') {
        if (!s.selection) {
          const id = botPick(state, i);
          setPick(s, id, autoTrim(state, i, id, true));
          if (state.draftCapture) state.draftCapture.sources[i] = 'bot';
          computePending(state, i);
        }
        autoRecord(state, i);
      } else if (state.phase === 'wishes') {
        if (!seatReady(state, i)) s.build = Object.assign({}, s.build, { wishes: botWishes(state) });
      } else if (state.phase === 'keeping') {
        if (!s.kept) s.kept = botKeep(state, i);
      } else if (state.phase === 'building') {
        if (!s.build || !s.build.submitted) s.build = botBuild(state, i);
      }
    });
  }

  /** 停在[记录]选择上时按AI口径记掉：优先记录高稀有 */
  function autoRecord(state, seat) {
    const s = state.seats[seat];
    while (s.pending && s.pending.length) {
      const p = s.pending[0];
      const opts = p.options.slice().sort((a, b) => (state.cards[b].hr ? 1 : 0) - (state.cards[a].hr ? 1 : 0));
      s.records.push({ card: opts[0], via: p.via, pickNo: state.pickNo, snapshot: snap(state.cards[opts[0]]) });
      s.pending.shift();
    }
    s.pending = null;
  }

  /** 超时：把没操作的真人座位交给AI代抓这一手 */
  function autoForSeat(state, seat, source = 'timeout') {
    const s = state.seats[seat];
    if (state.phase === 'drafting') {
      if (!s.selection) {
        const id = botPick(state, seat);
        setPick(s, id, autoTrim(state, seat, id));
        if (state.draftCapture) state.draftCapture.sources[seat] = source;
        computePending(state, seat);
      }
      while (s.pending && s.pending.length) { const p = s.pending.shift(); if (!p.optional) s.records.push({ card: p.options[0], via: p.via, pickNo: state.pickNo, snapshot: snap(state.cards[p.options[0]]) }); }
      s.pending = null;
      if (state.holds) delete state.holds[seat]; // 超时/GM 代抓：评价窗口一起收掉
      log(state, `${s.name} 超时，由AI代抓`);
    } else if (state.phase === 'wishes' && !seatReady(state, seat)) {
      s.build = Object.assign({}, s.build, { wishes: botWishes(state) });
      log(state, `${s.name} 由AI代填职阶志愿`);
    } else if (state.phase === 'keeping' && !s.kept) { s.kept = botKeep(state, seat); log(state, `${s.name} 超时，由AI代为保留`); }
    advance(state);
  }

  /** 手动结算模式：GM 点「结算本轮」才把这一抓结算掉 */
  function nextRound(state) {
    if (state.phase !== 'drafting') throw new Error('现在不是轮抓阶段');
    // 有人停在[记录]这一步：自动代抓开启时先按 AI 口径记掉，别把整轮卡住
    if (state.config.autoAI !== false) state.seats.forEach((s, i) => { if (s.selection && s.pending) autoRecord(state, i); });
    if (!state.seats.every((_, i) => seatReady(state, i))) throw new Error('还有座位没抓，先用「AI代这一手」或者等他选');
    state.awaitGM = false;
    state.forceResolve = true;
    try { advance(state); } finally { delete state.forceResolve; }
  }

  // ---------- 视图（联机时按身份裁剪信息） ----------
  function viewFor(state, seat, isGM) {
    if (isGM) return state;
    const { draftCapture, ...visible } = state;
    const v = JSON.parse(JSON.stringify(visible));
    const showAll = state.phase === 'done';
    v.seats = v.seats.map((s, i) => {
      if (i === seat) return s;
      if (showAll) { const { gave, ...rest } = s; return rest; }
      return { idx: s.idx, name: s.name, bot: s.bot, style: s.style, pickCount: s.picks.length, picked: !!s.selection, ready: seatReady(state, i), keptDone: !!s.kept, built: !!(s.build && s.build.submitted), cls: s.build && s.build.submitted ? s.build.cls : '' };
    });
    // 喵式扰动：只说换过了，谁换给谁只有 GM 知道
    if (state.scramble) v.scramble = { at: state.scramble.at };
    // 只能看到自己手里的包
    v.packs = v.packs.map((pk, i) => (seat != null && state.holder[seat] === i) ? pk : pk.length);
    // 包记录：只给本人的（GM 直接拿 state，能看到全部）；同时带上当轮有效高稀快照
    v.packLog = (state.packLog || []).map(r => ({
      pickNo: r.pickNo,
      pack: seat != null ? (r.seats[seat] || []).slice() : [],
      rareSeats: seat != null ? { [seat]: (Array.isArray(r.rareSeats?.[seat]) ? r.rareSeats[seat] : ((r.seats?.[seat] || []).map(id => !!(state.cards[id] && state.cards[id].hr)))).slice() } : {},
    }));
    // 魔女杯：明池+残缺包公开技能给所有人；暗池只给自己的那一个角色，绝不泄露别人的分配
    let openPoolIds = [];
    if (state.witch) {
      const w = state.witch;
      const mine = seat != null ? (w.assignments || []).find(a => a.seat === seat) : null;
      v.witch = {
        mode: w.mode,
        openPacks: w.openPacks || [],
        publicCardIds: (w.publicCardIds || []).slice(),
        partialPublic: w.partial ? w.partial.publicCardId : null,
        plusCardId: w.plusCardId || null,
        mine: mine ? { character: mine.character, cardIds: (mine.cardIds || []).slice() } : null,
      };
    } else {
      // 普通随机卡包/完整池子：明池（open 池）对所有人公开可查，暗池只随各自拿到的包出现
      openPoolIds = Object.values(state.cards || {}).filter(c => c && !c.location && (c.pools || [c.pool]).includes('open')).map(c => c.id);
      v.openPool = { cardIds: openPoolIds.slice() };
    }
    v.leftoverCount = (state.leftover || []).length; delete v.leftover;
    if (state.fx) {
      // 轮抓效果状态：只下发自己的座位效果；其他人只保留公开的记录
      const sfx = seat != null ? state.fx.seats?.[seat] : null;
      const pubPacks = {};
      for (const k of Object.keys(state.fx.packs || {})) {
        const p = state.fx.packs[k] || {};
        pubPacks[k] = { prey: !!p.prey, mourn: p.mourn || {} };
      }
      v.fx = {
        seats: sfx ? { [seat]: JSON.parse(JSON.stringify(sfx)) } : {},
        packs: pubPacks,
        log: (state.fx.log || []).filter(x => seat == null || x.s === seat),
        seq: state.fx.seq || 0,
      };
    }
    // 丢入场内的能力只给 GM 看：非 GM 视图不再下发场内卡列表和这些卡的正文
    v.field = state.field.length;
    // 卡牌正文：只给自己能看到的（当前包+自己的+场内），避免抓包看到别人的
    if (!showAll) {
      const vis = new Set(), own = new Set();
      if (seat != null) {
        const me = state.seats[seat];
        packOf(state, seat).forEach(x => { vis.add(x); own.add(x); });
        me.picks.forEach(x => { vis.add(x); own.add(x); });
        (me.gave || []).forEach(x => vis.add(x)); // 扰动时换出去的那一组，自己抓的，还能看
        me.records.forEach(r => vis.add(r.card));
        // 自己历年拿到过的包：要能翻回去看正文
        (state.packLog || []).forEach(r => (r.seats[seat] || []).forEach(x => vis.add(x)));
        // 魔女杯：明池/公开技能始终可查，自己的暗池角色也始终可查
        if (state.witch) {
          (state.witch.publicCardIds || []).forEach(x => vis.add(x));
          const mine = (state.witch.assignments || []).find(a => a.seat === seat);
          if (mine) (mine.cardIds || []).forEach(x => vis.add(x));
        } else {
          openPoolIds.forEach(x => vis.add(x));
        }
      }
      const cards = {};
      for (const id in v.cards) if (vis.has(id)) cards[id] = own.has(id) ? v.cards[id] : asPrinted(v.cards[id]); // 别人移除了哪一项不让看出来
      v.cards = cards;
      v.poolSize = Object.keys(state.cards).length;
    }
    v.events = state.events.slice(-3).map(e => e.type === 'pickResolved' ? { type: e.type, pickNo: e.pickNo } : e);
    const cd = state.events.filter(e => e.type === 'classDraft').pop(); // 职介分配结果一直带着，晚点打开页面也能看到动画
    if (cd && !v.events.includes(cd)) v.events.push(cd);
    v.overflow = state.overflow.length;
    v.rngSeed = 0;
    return v;
  }

  // ---------- 导出 ----------
  const COLOR = { r: '红', g: '绿', b: '蓝' };
  // 职阶技能的标签：【名】[职阶][被动] + 正文
  function splitTags(text) {
    const first = (text || '').split('\n')[0];
    const m = first.match(/^((?:\[[^\]\n]{1,12}\])+)\s*(.*)$/);
    const rest = (text || '').split('\n').slice(1);
    if (m) return { tags: m[1], body: [m[2], ...rest].filter((x, i) => i > 0 || x).join('\n') };
    return { tags: '', body: text || '' };
  }
  /** 幻身卡结构化数据（页面预览和txt导出共用） */
  function servantSheet(state, seat) {
    const s = state.seats[seat];
    const b = s.build || {};
    const L = RULES.servantAttrs.levels;
    const A = b.attrs || {};
    const cls = RULES.classes.find(c => c.id === b.cls);
    const t = b.tactic || {};
    const kept = (s.kept || []).map(id => state.cards[id]).filter(Boolean);
    const clsAbil = cls ? cls.abilities.map(a => {
      const st = splitTags(a.text);
      let body = st.body;
      if (b.cls === 'Berserker' && a.name === '狂化' && b.berserkColor) body += `\n（选择：${COLOR[b.berserkColor]}）`;
      if (b.cls === 'Caster' && a.name === '阵地作成' && b.casterOpt) body += `\n（选择：选项${b.casterOpt === '1' ? '①' : '②'}）`;
      return { name: a.name, tags: '[职阶]' + st.tags, body };
    }) : [];
    const extra = [];
    const act = (s.records || []).filter(r => r.active !== false);
    if (act.length) extra.push('[记录]：' + act.map(r => r.snapshot.name).join('、'));
    if (s.grimoireBonus) extra.push('【无主的魔导书】场内效果：[自由]每局游戏限一次，无需满足条件且无需支付消耗，使用一项曾记录过名称的技能/连携技能。');
    if (b.notes) extra.push('备注：' + b.notes);
    return {
      kind: 'servant', player: s.name,
      title: b.trueName || '',
      info: [['职阶', b.cls ? b.cls : ''], ['性别', b.gender], ['身高·体重', b.hw], ['地域·出处', b.origin], ['圣遗物', b.relic], ['阵营', b.align]],
      long: [['人设', b.persona], ['背景', b.story], ['愿望', b.wish]],
      attrs: RULES.servantAttrs.attrs.map(x => [x.n, L[A[x.k] || 0], { str: '伤害', end: 'HP', agi: '动作', mag: 'MP', luk: '手牌上限' }[x.k], x.v[A[x.k] || 0]]),
      tactic: { r: t.r || 0, b: t.b || 0, g: t.g || 0 },
      sections: [
        { title: '职阶技能', items: clsAbil },
        { title: '固有技能', items: kept.filter(c => c.type !== 'noble').map(c => ({ name: c.name, tags: '', body: c.body })) },
        { title: '宝具', items: kept.filter(c => c.type === 'noble').map(c => ({ name: c.name, tags: '', body: c.body })) },
      ],
      extra,
    };
  }
  const v = x => (x == null ? '' : String(x));
  /** 按「幻身卡模板」导出txt */
  function servantText(m) {
    const o = [];
    o.push('（卡图）');
    o.push(m.title ? m.title : '（真名）');
    for (const [k, x] of m.info) o.push(`${k}：${v(x)}`);
    for (const [k, x] of m.long) o.push(`${k}：${v(x)}`);
    o.push('属性：');
    for (const [n, lv, dn, val] of m.attrs) o.push(`${n}：${lv}\t\t${dn}：${val}`);
    o.push('');
    o.push(`战术分布：\t红${m.tactic.r}   蓝${m.tactic.b}\t 绿${m.tactic.g}`);
    o.push('');
    o.push('技能：');
    o.push('');
    const [clsSec, skillSec, nobleSec] = m.sections;
    o.push('职阶技能：');
    for (const it of clsSec.items) { o.push(`【${it.name}】${it.tags}`); o.push(it.body); o.push(''); }
    if (!clsSec.items.length) { o.push('【】[职阶][被动]'); o.push(''); o.push('【】[职阶][被动]'); o.push(''); }
    o.push('固有技能：');
    o.push('');
    for (const it of skillSec.items) { o.push(`【${it.name}】`); o.push(it.body); o.push(''); }
    o.push('宝具：');
    for (const it of nobleSec.items) { o.push(`【${it.name}】`); o.push(it.body); o.push(''); }
    if (m.extra.length) { o.push('其他：'); o.push(...m.extra); }
    return o.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }
  function exportServant(state, seat) { return servantText(servantSheet(state, seat)); }

  /** 篡者卡结构化数据 */
  const U_SLOT = { martial: '武术', spell: '魔术', item: '礼装', eye: '魔眼', obsess: '执念', nobleLv: '宝具级能力' };
  function usurperSheet(u, slots) {
    const L = RULES.servantAttrs.levels;
    const A = u.attrs || {};
    const arch = u.arch === '人造物' && (u.artPick || []).length ? `人造物（${u.artPick.map(n => RULES.artificial[n - 1].replace(/。$/, '')).join(' + ')}）` : u.arch;
    const sections = Object.keys(U_SLOT).filter(k => slots[k] > 0 || ['martial', 'spell', 'item'].includes(k)).map(k => ({
      title: U_SLOT[k],
      items: Array.from({ length: slots[k] || 0 }, (_, i) => parseAbil(u.abil && u.abil[k + i])),
    }));
    return {
      kind: 'usurper', title: u.title || '',
      info: [['姓名', u.name], ['性别', u.gender], ['身高·体重', u.hw], ['阵营', u.align]],
      long: [['人设', u.persona], ['背景', u.story], ['愿望', u.wish]],
      attrs: RULES.usurperAttrs.attrs.map(x => [x.n, L[A[x.k] || 0], { str: '伤害', end: 'HP', mag: 'MP', act: '手牌上限' }[x.k], x.v[A[x.k] || 0]]),
      arch, style: u.styleText || '',
      sections, extra: [],
    };
  }
  // 篡者能力输入框：首行若是【名】…则拆开
  function parseAbil(t) {
    t = (t || '').trim();
    if (!t) return { name: '', tags: '', body: '' };
    const m = t.match(/^【([^】]*)】([^\n]*)\n?([\s\S]*)$/);
    if (m) return { name: m[1], tags: m[2], body: m[3] };
    return { name: '', tags: '', body: t };
  }
  function usurperText(m) {
    const o = ['（卡图）', m.title ? m.title : '（称谓）'];
    for (const [k, x] of m.info) o.push(`${k}：${v(x)}`);
    for (const [k, x] of m.long) o.push(`${k}：${v(x)}`);
    o.push('属性：');
    for (const [n, lv, dn, val] of m.attrs) o.push(`${n}：${lv}\t\t${dn}：${val}`);
    o.push(`御主范型：${v(m.arch)}`);
    o.push(`战术风格：${v(m.style)}`);
    o.push('技能：');
    for (const sec of m.sections) {
      o.push(`${sec.title}：`);
      if (!sec.items.length) { o.push('【】'); o.push(''); }
      for (const it of sec.items) { o.push(`【${it.name}】${it.tags}`); o.push(it.body); o.push(''); }
    }
    return o.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }
  function exportField(state) {
    return state.field.map(id => { const c = state.cards[id]; return `【${c.name}】${c.hr ? '{高稀有度}' : ''}——${c.character}${c.source ? '（' + c.source + '）' : ''}\n${c.body}`; }).join('\n\n');
  }

  const api = { rngFrom, mergeLibrary, buildPacks, newDraft, emptySeat, start, act, nextRound, recordRound, assignLeftover, legalPicks, trimOpts, pickWays, rareOpen, skipsLeft, mustRare, scramble, packOf, autoForSeat, viewFor, seatReady, exportServant, PROFILE_KEYS, servantSheet, servantText, usurperSheet, usurperText, exportField, validateBuild, servantPoints, wishCount, resolveClasses, BOT_STYLES, DEFAULTS, cardKey, cardPack, DEFAULT_PACK, uid, RULES, Parser, fxEnsure, fxSeatFx, fxZone, fxRare, fxLegal, fxMasked, fxOnPick, fxLogHtml, fxMakeMinghen, fxCloneCard, fxLastHR, RATE_TIERS, rateSeat, rateTarget, endHold, releaseHolds, holdActive, setBrain, cardPrint };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SGEngine = api;
})(typeof self !== 'undefined' ? self : this);
