'use strict';
/* 圣杯杀·时缝之战 服务器
 * - 零依赖：只用 Node 自带模块，不需要 npm install（国内装依赖经常卡住）。
 * - 服务器说了算：洗牌、抽牌、结算、AI 全在这里跑；浏览器只发「我要做什么」，只收到自己能看到的那一份。
 * - 为不稳定网络设计：SSE 推送带心跳和序号，断线自动重连；每个操作带唯一编号，重发不会重复执行；
 *   推送断了前端会退回轮询；每次操作后存盘，重启不丢进度。
 *
 * 运行：node server/server.js --gm 你的GM密码 --port 8080
 * 环境变量也可以：GM_KEY、PORT、HOST、DATA_DIR
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

// node:sqlite 会打印“实验性功能”警告，吞掉这一条，其他警告照常输出
process.removeAllListeners('warning');
process.on('warning', w => { if (w && w.name === 'ExperimentalWarning' && /sqlite/i.test(w.message)) return; console.warn(w); });

const { openStore } = require('./store');
const { loadEngines } = require('./engines');

// ---------------- 配置 ----------------
const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] != null ? argv[i + 1] : def; };
const ROOT = path.resolve(__dirname, '..');
const CFG = {
  port: +arg('port', process.env.PORT || 8080),
  host: arg('host', process.env.HOST || '0.0.0.0'),
  dataDir: path.resolve(arg('data', process.env.DATA_DIR || path.join(ROOT, 'data'))),
  index: path.resolve(arg('index', process.env.INDEX_FILE || path.join(ROOT, 'index.html'))),
  store: arg('store', process.env.STORE || 'auto'),
  gmKey: arg('gm', process.env.GM_KEY || ''),
};
fs.mkdirSync(CFG.dataDir, { recursive: true });
if (!CFG.gmKey) {
  const f = path.join(CFG.dataDir, 'gm_key.txt');
  try { CFG.gmKey = fs.readFileSync(f, 'utf8').trim(); } catch (e) { /* */ }
  if (!CFG.gmKey) { CFG.gmKey = crypto.randomBytes(6).toString('hex'); fs.writeFileSync(f, CFG.gmKey + '\n'); }
  console.log(`没有指定GM密码，使用 ${f} 里的：${CFG.gmKey}`);
}

const LIMITS = { body: 8 * 1024 * 1024, rooms: 300, games: 300, privateIdleMs: 7 * 24 * 3600e3, cidTtl: 10 * 60e3 };

// ---------------- 引擎 / 存档 ----------------
const { E, Gm, seed, html } = loadEngines(CFG.index);
const store = openStore(CFG.dataDir, CFG.store === 'json' ? 'json' : 'auto');
const INDEX = { raw: Buffer.from(html, 'utf8') };
INDEX.gz = zlib.gzipSync(INDEX.raw, { level: 9 });
INDEX.etag = '"' + crypto.createHash('sha1').update(INDEX.raw).digest('hex').slice(0, 16) + '"';

const rooms = new Map(); // id → {id, name, private, owner, state, taken:{seat:{name, token}}, tokens:{token:seat}, createdAt, touched}
const games = new Map(); // id → {id, name, private, owner, state, tokens:{token:{group, roles, name}}, players:{gid:[{name, role}]}, ...}
// 内置素材换代（seed.version 变大）时，服务器上的旧素材库换成新的
let library = store.get('library', 'main');
const librarySeeded = !library || (library.version || 0) < (seed.version || 0);
if (librarySeeded) library = clone(seed);
for (const { id, data } of store.all('room')) rooms.set(id, data);
for (const { id, data } of store.all('game')) games.set(id, data);
// 账号：{id, name, salt, hash, createdAt, sessions:[{h, at}], rooms:{roomId:{token, seat}}, games:{gameId:{token, group, role}}}
// 密码只存 scrypt 哈希；登录凭证只存 sha256，数据库泄露也拿不到可用的凭证
const accounts = new Map();
const sessIdx = new Map(); // sha256(会话凭证) → 账号id
for (const { id, data } of store.all('account')) { accounts.set(id, data); for (const s of data.sessions || []) sessIdx.set(s.h, id); }

const dirty = new Set();
let flushTimer = null;
// 每次改动后 50ms 内存盘（同一批改动合并成一次写），断电/崩溃最多丢最后一瞬间
function markDirty(kind, id) { dirty.add(kind + '\u0000' + id); if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 50); }
function flush() {
  for (const k of dirty) {
    const [kind, id] = k.split('\u0000');
    try {
      if (kind === 'library') store.put('library', 'main', library);
      else { const m = kind === 'room' ? rooms : kind === 'account' ? accounts : games; const doc = m.get(id); if (doc) store.put(kind, id, doc); else store.del(kind, id); }
      dirty.delete(k);
    } catch (e) { console.error('存盘失败', kind, id, e.message); }
  }
}
setInterval(flush, 5000).unref(); // 兜底：万一某次存盘失败，过一会儿再试
if (librarySeeded) { markDirty('library', 'main'); console.log(`素材库已换成内置素材 v${seed.version || 0}（${Object.keys(library.cards).length} 条）`); }

// ---------------- 小工具 ----------------
function clone(o) { return JSON.parse(JSON.stringify(o)); }
const token = () => crypto.randomBytes(18).toString('base64url');
const shortId = (p) => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = p || ''; const b = crypto.randomBytes(6); for (const x of b) s += a[x % a.length]; return s; };
const str = (v, n) => String(v == null ? '' : v).slice(0, n || 40);
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
function isGM(key) { return !!key && crypto.timingSafeEqual(sha(key), sha(CFG.gmKey)); }
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const errMsg = e => (e && e.message) || String(e);

// 登录失败限速（防爆破GM密码）
const loginFails = new Map();
function checkLoginRate(ip) { const r = loginFails.get(ip); if (r && r.n >= 10 && Date.now() - r.t < 10 * 60e3) fail(429, '密码错误次数太多，10分钟后再试'); }
function noteLoginFail(ip) { const r = loginFails.get(ip) || { n: 0, t: Date.now() }; if (Date.now() - r.t > 10 * 60e3) { r.n = 0; r.t = Date.now(); } r.n++; loginFails.set(ip, r); }
// 创建房间/对局限速（防刷）
const createHits = new Map();
function checkCreateRate(ip) { const now = Date.now(); const a = (createHits.get(ip) || []).filter(t => now - t < 3600e3); if (a.length >= 60) fail(429, '创建太频繁了，稍后再试'); a.push(now); createHits.set(ip, a); }

// ---------------- 账号 ----------------
const accId = name => crypto.createHash('sha256').update('acct:' + String(name).trim().toLowerCase()).digest('hex').slice(0, 24);
const pwHash = (pw, salt) => crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
const hex = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function cleanAccName(n) {
  const s = String(n == null ? '' : n).trim();
  if (s.length < 2 || s.length > 16) fail(400, '账号名要 2～16 个字');
  if (/[\s<>"'&\\/]/.test(s)) fail(400, '账号名不能有空格和特殊符号');
  return s;
}
function newSession(acc) {
  const t = token();
  acc.sessions = (acc.sessions || []).concat({ h: hex(t), at: Date.now() });
  while (acc.sessions.length > 10) sessIdx.delete(acc.sessions.shift().h); // 最多10台设备同时登录
  sessIdx.set(hex(t), acc.id);
  markDirty('account', acc.id);
  return t;
}
function accountOf(session) {
  if (!session) return null;
  const id = sessIdx.get(hex(session));
  return id ? accounts.get(id) || null : null;
}
function needAccount(session) { const a = accountOf(session); if (!a) fail(401, '登录已失效，请重新登录'); return a; }
function accRemember(acc, kind, id, info) {
  if (!acc) return;
  acc[kind] = acc[kind] || {};
  acc[kind][id] = Object.assign({ at: Date.now() }, info);
  // 只留最近 30 个
  const ks = Object.keys(acc[kind]).sort((a, b) => acc[kind][b].at - acc[kind][a].at);
  for (const k of ks.slice(30)) delete acc[kind][k];
  markDirty('account', acc.id);
}
function accountView(acc) {
  const rs = Object.entries(acc.rooms || {}).filter(([id, x]) => { const r = rooms.get(id); return r && r.tokens[x.token] != null; })
    .map(([id, x]) => { const r = rooms.get(id); return { id, name: r.name, phase: r.state.phase, seat: x.seat, token: x.token, solo: !!r.private, game: r.game && games.has(r.game) ? r.game : null }; });
  const gs = Object.entries(acc.games || {}).filter(([id, x]) => { const g = games.get(id); return g && (g.private || g.state.phase !== 'lobby') && g.tokens[x.token]; })
    .map(([id, x]) => { const g = games.get(id); return { id, name: g.name, phase: g.state.phase, round: g.state.round, token: x.token, group: x.group, role: x.role, roles: g.tokens[x.token].roles, solo: !!g.private }; });
  return { name: acc.name, rooms: rs.sort((a, b) => acc.rooms[b.id].at - acc.rooms[a.id].at), games: gs.sort((a, b) => acc.games[b.id].at - acc.games[a.id].at) };
}

// 操作去重：同一个 cid 只执行一次，网络抖动重发时直接返回第一次的结果
const cidCache = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of cidCache) if (now - v.t > LIMITS.cidTtl) cidCache.delete(k); for (const [k, v] of loginFails) if (now - v.t > 10 * 60e3) loginFails.delete(k); }, 60e3).unref();

function libraryPacks() {
  return new Set([...(library.packs || []), ...Object.values(library.cards).map(E.cardPack)]);
}
function cleanPackFiles(files) {
  if (!Array.isArray(files)) return [];
  return files.filter(file => file && ['open', 'dark', 'prize'].includes(file.group) && typeof file.name === 'string' && typeof file.pack === 'string')
    .map(file => ({ pack: str(file.pack, 40), group: file.group, name: str(file.name, 255),
      ...(typeof file.id === 'string' && Array.isArray(file.cards) ? { id: str(file.id, 40), cards: file.cards.filter(id => typeof id === 'string').slice(0, 3000) } : {}) }));
}
function packFileGroup(card) {
  return card.location ? 'prize' : card.pool === 'open' ? 'open' : 'dark';
}
function removePackFiles(next, pack, requests) {
  if (!Array.isArray(requests) || !requests.length) return;
  const matches = file => requests.some(r => r && (file.id ? r.id === file.id : !r.id && r.group === file.group && r.name === file.name));
  const files = next.packFiles.filter(file => file.pack === pack);
  const removed = files.filter(matches);
  const remaining = files.filter(file => !matches(file));
  next.packFiles = next.packFiles.filter(file => file.pack !== pack || !matches(file));
  const poolOf = file => file.group === 'open' ? 'open' : 'dark';
  for (const card of Object.values(next.cards)) {
    if (E.cardPack(card) !== pack) continue;
    const source = { group: packFileGroup(card), name: card.file };
    const references = file => file.cards ? file.cards.includes(card.id) : file.group === source.group && file.name === source.name;
    const deleted = removed.filter(references);
    // Older imports only retained the filename on each card.
    const legacy = card.file && !files.some(file => file.group === source.group && file.name === source.name && references(file));
    if (legacy && matches(source)) deleted.push(source);
    if (!deleted.length) continue;
    const kept = remaining.filter(references);
    if (legacy && !matches(source)) kept.push(source);
    if (!card.file) continue;
    const removedPools = new Set(deleted.map(poolOf));
    const pools = new Set((card.pools || [card.pool]).filter(pool => !removedPools.has(pool)));
    kept.forEach(file => pools.add(poolOf(file)));
    if (!pools.size) { delete next.cards[card.id]; continue; }
    card.pools = [...pools];
    if (!pools.has(card.pool)) card.pool = card.pools[0];
    if (deleted.some(file => file.name === card.file && file.group === source.group)) {
      card.file = (kept.find(file => poolOf(file) === card.pool) || kept[0])?.name || '';
    }
  }
}
function persistLibrary(next) {
  store.put('library', 'main', next);
  library = next;
}
function saveCardPack(b) {
  const pack = typeof b.pack === 'string' ? b.pack.trim() : '';
  if (!pack || pack.length > 40) fail(400, '卡包名称须为 1～40 字');
  const original = b.original;
  const packs = libraryPacks();
  if (original != null && !packs.has(original)) fail(404, '卡包不存在');
  const normalize = name => name.replace(/\s+/g, '').toLowerCase();
  if ([...packs].some(name => name !== original && normalize(name) === normalize(pack))) fail(409, '已有同名卡包');
  if (original == null && packs.size >= 50) fail(400, '最多保存 50 个卡包');
  if (!Array.isArray(b.entries) || (original == null && !b.entries.length)) fail(400, '没有可导入的条目');
  if (b.entries.some(e => !e || !['open', 'dark'].includes(e.pool) || typeof e.name !== 'string' || !e.name.trim())) fail(400, '素材条目格式不对');
  const entries = cleanCards(b.entries.map(e => ({ ...e, id: 'import', pack })));
  const next = clone(library);
  next.packFiles ||= [];
  if (original != null) {
    removePackFiles(next, original, b.removeFiles);
    for (const card of Object.values(next.cards)) {
      if (E.cardPack(card) === original) card.pack = pack;
    }
    for (const file of next.packFiles) {
      if (file.pack === original) file.pack = pack;
    }
  }
  const { added, merged } = E.mergeLibrary(next, entries, true);
  if (Array.isArray(b.files)) {
    const keyFor = card => JSON.stringify([E.cardKey(card), card.location || '']);
    const cardsByKey = new Map(Object.values(next.cards).map(card => [keyFor(card), card.id]));
    const byUpload = new Map();
    for (const [index, entry] of entries.entries()) {
      const upload = b.entries[index].upload;
      if (!Number.isInteger(upload) || upload < 0 || upload >= b.files.length) continue;
      if (!byUpload.has(upload)) byUpload.set(upload, new Set());
      byUpload.get(upload).add(cardsByKey.get(keyFor(entry)));
    }
    b.files.forEach((file, index) => {
      const [record] = cleanPackFiles([{ ...file, pack }]);
      if (!record) return;
      const ids = byUpload.get(index);
      next.packFiles.push(ids ? { ...record, id: token(), cards: [...ids] } : record);
    });
  }
  if (Object.keys(next.cards).length > 3000) fail(400, '素材库最多保存 3000 条');
  next.packs = original == null ? [...packs, pack] : [...packs].map(name => name === original ? pack : name);
  persistLibrary(next);
  return { library, added, merged };
}

// ---------------- 推送（SSE） ----------------
const subs = new Map(); // 'room:id' / 'game:id' → Set<sub>
let pushSeq = 0;
function sseWrite(res, event, data) { try { res.write((event ? `event: ${event}\n` : '') + `id: ${++pushSeq}\ndata: ${data}\n\n`); } catch (e) { /* 连接已断 */ } }
function subscribe(key, req, res, viewFn) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no', // 让 nginx 不要缓冲推送
  });
  req.socket.setNoDelay(true);
  req.socket.setKeepAlive(true, 20e3);
  res.write('retry: 2000\n\n');
  const sub = { res, viewFn, last: '' };
  let set = subs.get(key); if (!set) subs.set(key, set = new Set());
  set.add(sub);
  pushTo(sub);
  req.on('close', () => { set.delete(sub); if (!set.size) subs.delete(key); });
}
function pushTo(sub) {
  let s;
  try { const v = sub.viewFn(); if (v == null) return; s = JSON.stringify(v); } catch (e) { console.error('生成视图失败', e); return; }
  if (s === sub.last) return; // 没变化就不发，省流量
  sub.last = s;
  sseWrite(sub.res, null, s);
}
function broadcast(key) { const set = subs.get(key); if (set) for (const sub of set) pushTo(sub); }
function closeAll(key, why) {
  const set = subs.get(key); if (!set) return;
  for (const sub of set) { sseWrite(sub.res, 'gone', JSON.stringify({ reason: why })); try { sub.res.end(); } catch (e) { /* */ } }
  subs.delete(key);
}
// 心跳：每15秒一次，防止运营商/代理把“安静”的连接掐掉，前端也靠它判断连接是否还活着
setInterval(() => { for (const set of subs.values()) for (const sub of set) sseWrite(sub.res, 'ping', String(Date.now())); }, 15e3).unref();

// ---------------- 轮抓房间 ----------------
function roomView(room, seat, gm) {
  const st = room.state;
  const v = gm ? Object.assign({}, E.viewFor(st, null, true)) : E.viewFor(st, seat, false);
  delete v.draftCapture;
  if (gm && st.draftCapture) v.draftCaptureInfo = { count: st.draftCapture.picks.length };
  v.serverNow = Date.now();
  v.seats = v.seats.map((s, i) => Object.assign({}, s, { taken: !!room.taken[i] }));
  v.room = { id: room.id, name: room.name };
  // 同一个房间：轮抓→建卡→对局。GM开局后，每个入座的人直接拿到自己那一组的对局凭证
  v.game = room.game && games.has(room.game) ? room.game : null;
  if (v.game) {
    v.gameStarted = games.get(v.game).state.phase !== 'lobby';
    if (v.gameStarted && seat != null && room.gameSeats?.[seat]) v.gameSeat = room.gameSeats[seat];
    // 谁已经交了篡者卡：GM看全部，玩家只看自己
    const sent = Object.keys(room.usurperSent || {}).map(Number);
    v.usurperSent = gm ? sent : sent.filter(i => i === seat);
  }
  return v;
}
function roomAuth(room, body) {
  if (isGM(body.key)) return { gm: true, seat: null };
  const seat = body.token != null ? room.tokens[body.token] : undefined;
  if (seat == null) fail(403, '你不在这个房间里（可能被GM清空了座位），请重新入座');
  return { gm: false, seat };
}
function touchRoom(room) { room.touched = Date.now(); syncTimer(room); markDirty('room', room.id); broadcast('room:' + room.id); }
function deleteRoom(room) {
  if (room.state.draftCapture) store.put('draftCapture', room.id, draftCaptureExport(room.state));
  rooms.delete(room.id);
  markDirty('room', room.id);
  closeAll('room:' + room.id, '房间已被删除');
}

// 倒计时：每到新的一抓/新阶段重新计时，由服务器负责超时代抓（不依赖任何人的浏览器开着）
function syncTimer(room) {
  const st = room.state; const t = +st.config.timer || 0;
  const key = st.phase + ':' + st.pickNo;
  if (!t || !['drafting', 'wishes', 'keeping'].includes(st.phase)) { room.timerKey = key; return; }
  if (room.timerKey !== key) { room.timerKey = key; st.pickStartedAt = Date.now(); }
}
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const st = room.state; const t = +st.config.timer || 0;
    if (!t || !['drafting', 'wishes', 'keeping'].includes(st.phase) || !st.pickStartedAt) continue;
    if (now < st.pickStartedAt + t * 1000) continue;
    try {
      const phase = st.phase, pickNo = st.pickNo;
      st.seats.forEach((s, i) => {
        if (st.phase === phase && st.pickNo === pickNo && !E.seatReady(st, i)) E.autoForSeat(st, i);
      });
    } catch (e) { console.error('超时代抓失败', room.id, errMsg(e)); st.pickStartedAt = now; }
    touchRoom(room);
  }
}, 1000).unref();

function draftCaptureExport(st) {
  const capture = st.draftCapture;
  const ids = new Set(capture.picks.flatMap(p => p.offered));
  const seats = st.seats.map((s, i) => ({
    seat: i + 1,
    kept: s.kept ? s.kept.slice() : null,
    class: s.build?.clsFixed ? s.build.cls : null
  }));
  for (const seat of seats) for (const id of seat.kept || []) ids.add(id);
  const cards = Object.fromEntries(Array.from(ids, id => {
    const { name, character, type, hr, body } = st.cards[id];
    return [id, { name, character, type, hr, body }];
  }));
  const { picks, keep, hrRule, passMode } = st.config;
  return {
    schemaVersion: 1, sampleId: capture.id, startedAt: capture.startedAt, phase: st.phase,
    rules: { picks, keep, hrRule, passMode }, cards, seats, picks: capture.picks
  };
}

function roomAct(room, who, action) {
  const st = room.state;
  if (!action || typeof action.type !== 'string') fail(400, '缺少操作');
  if (who.gm) {
    switch (action.type) {
      case 'startDraftCapture':
        if (!st.draftCapture && st.phase !== 'lobby') fail(409, '请在轮抓开始前开启样本采集');
        st.draftCapture ||= { id: token(), startedAt: new Date().toISOString(), picks: [], sources: {} };
        break;
      case 'delete': deleteRoom(room); return { deleted: true };
      case 'start': {
        // 开始时还空着的真人座位由AI补上
        if (st.phase === 'lobby') st.seats.forEach((s, i) => { if (!s.bot && !room.taken[i]) { s.bot = true; s.name = 'AI·' + '甲乙丙丁戊己庚辛壬癸子丑'[i]; } });
        E.start(st); break;
      }
      case 'seatCount': {
        // 等人阶段调整人数：加座位是空的真人座位；减座位从后往前删空座位
        if (st.phase !== 'lobby') fail(400, '轮抓已经开始，不能改人数');
        const n = Math.max(2, Math.min(12, Math.floor(+action.n || 0)));
        while (st.seats.length < n) st.seats.push(E.emptySeat(st.seats.length, '空位' + (st.seats.length + 1), false));
        while (st.seats.length > n) {
          const i = st.seats.length - 1;
          if (room.taken[i]) fail(400, `${i + 1}号座位有人（${room.taken[i].name}），先清空入座再减人数`);
          st.seats.pop();
        }
        st.config.seats = st.seats.length;
        break;
      }
      case 'setSeat': {
        const s = st.seats[+action.seat]; if (!s) fail(400, '没有这个座位');
        s.bot = !!action.bot;
        if (s.bot) { const t = room.taken[action.seat]; if (t) delete room.tokens[t.token]; delete room.taken[action.seat]; }
        if (st.phase === 'lobby') s.name = s.bot ? 'AI·' + '甲乙丙丁戊己庚辛壬癸子丑'[+action.seat] : '空位' + (+action.seat + 1);
        if (st.phase !== 'lobby') E.act(st, +action.seat, { type: 'noop' });
        break;
      }
      case 'kick': {
        const t = room.taken[action.seat]; if (t) delete room.tokens[t.token]; delete room.taken[action.seat];
        const s = st.seats[+action.seat]; if (s && st.phase === 'lobby' && !s.bot) s.name = '空位' + (+action.seat + 1);
        break;
      }
      case 'auto': E.autoForSeat(st, +action.seat, 'gm_auto'); break;
      default: fail(400, 'GM 不能做这个操作：' + action.type);
    }
  } else {
    if (action.type === 'delete') {
      if (!room.private) fail(403, '只有GM能删除房间');
      deleteRoom(room); return { deleted: true };
    }
    if (action.type === 'setUsurper') {
      const game = games.get(room.game);
      const group = room.gameSeats?.[who.seat]?.group;
      if (!game || !group || game.state.phase !== 'lobby') fail(409, '当前无法提交篡者卡');
      gameAct(game, { group, role: 'u' }, { type: 'setUsurper', usurper: cleanUsurper(action.usurper) });
      (room.usurperSent = room.usurperSent || {})[who.seat] = Date.now();
    } else E.act(st, who.seat, action);
  }
  touchRoom(room);
  return {};
}

// ---------------- 对局 ----------------
function gameView(game, who) {
  const g = game.state;
  const v = who.gm ? Gm.viewFor(g, null) : Gm.viewFor(g, who.group, who.role);
  v.players = game.players;
  v.serverNow = Date.now();
  if (game.solo) v.solo = game.solo;
  return v;
}
function gameAuth(game, body, roleWanted) {
  if (isGM(body.key)) {
    if (body.asGroup) return { gm: false, viaGM: true, group: str(body.asGroup), role: body.asRole === 'u' ? 'u' : 's' };
    return { gm: true };
  }
  const t = body.token != null ? game.tokens[body.token] : null;
  if (!t) fail(403, '你不在这个对局里，请重新加入');
  if (!game.private && game.state.phase === 'lobby') fail(403, '等待 GM 开始对局，请返回轮抓房间');
  const role = t.roles.includes(roleWanted) ? roleWanted : t.roles[0];
  return { gm: false, group: t.group, role, roles: t.roles };
}
function touchGame(game) { game.touched = Date.now(); markDirty('game', game.id); broadcast('game:' + game.id); pumpBots(game); }
function deleteGame(game) { games.delete(game.id); clearTimeout(botTimers.get(game.id)); botTimers.delete(game.id); markDirty('game', game.id); closeAll('game:' + game.id, '对局已结束或被删除'); }

function gameAct(game, who, action) {
  if (!action || typeof action.type !== 'string') fail(400, '缺少操作');
  if (action.type === 'delete') {
    if (!who.gm && !(game.private && !who.viaGM)) fail(403, '只有GM能删除对局');
    deleteGame(game); return { deleted: true };
  }
  const wasLobby = game.state.phase === 'lobby';
  if (who.gm) Gm.act(game.state, { gm: true }, action);
  else Gm.act(game.state, { group: who.group, role: who.role }, action);
  touchGame(game);
  if (wasLobby && game.state.phase !== 'lobby' && game.room) {
    const room = rooms.get(game.room);
    if (room?.game === game.id) broadcast('room:' + room.id);
  }
  return {};
}

// AI 在服务器上行动：和玩家同场的动作放慢（让动画播完），其他的直接连续结算
function humanGroups(g) { return g.groups.filter(x => !x.bot || !x.bot.s || !x.bot.u).map(x => x.id); }
const botTimers = new Map(); // 不放进 game 里，免得被存盘
function pumpBots(game, delay) {
  const g = game.state;
  if (botTimers.has(game.id) || !g.groups.some(x => x.bot)) return;
  const timer = setTimeout(() => {
    botTimers.delete(game.id);
    if (!games.has(game.id)) return;
    const humans = humanGroups(g);
    let steps = 0, changed = false, next = null;
    while (steps++ < 200) {
      let r = null;
      try { r = Gm.botAct(g); } catch (e) { console.error('AI出错', game.id, errMsg(e)); }
      if (r) {
        changed = true;
        game.botSteps = (game.botSteps || 0) + 1;
        if (game.botSteps > 5000) { console.warn('AI步数过多，暂停', game.id); break; } // 防死循环
        if (humans.some(h => Gm.botTouches(g, r, h))) { next = r.type === 'attack' ? 1300 : 900; break; }
        continue;
      }
      if (game.solo && g.phase === 'end') { try { Gm.act(g, { gm: true }, { type: 'advance' }); changed = true; continue; } catch (e) { /* */ } }
      break;
    }
    if (changed) { markDirty('game', game.id); broadcast('game:' + game.id); }
    if (next != null) pumpBots(game, next);
  }, delay != null ? delay : 350);
  botTimers.set(game.id, timer);
}

function listGames(includePrivate) {
  return [...games.values()].filter(x => includePrivate || !x.private).map(x => ({
    id: x.id, name: x.name, phase: x.state.phase, round: x.state.round,
    groups: x.state.groups.map(gr => ({ id: gr.id, name: gr.name, alive: gr.alive })), players: x.players,
  }));
}
function listRooms() {
  return [...rooms.values()].filter(r => !r.private).map(r => ({
    id: r.id, name: r.name, phase: r.state.phase,
    seats: r.state.seats.map((s, i) => ({ name: s.name, bot: s.bot, taken: !!r.taken[i] })),
  }));
}

function cleanUsurper(u) {
  if (!u || typeof u !== 'object') return null;
  const s = JSON.stringify(u); if (s.length > 200e3) fail(400, '篡者卡太大了');
  return JSON.parse(s);
}
function cleanCards(list) {
  if (!Array.isArray(list) || list.length > 3000) fail(400, '卡池格式不对');
  return list.map(c => ({
    id: str(c.id, 40), name: str(c.name, 80), hr: !!c.hr, character: str(c.character, 80), source: str(c.source, 120),
    type: c.type === 'noble' ? 'noble' : 'skill', code: str(c.code, 20), location: str(c.location, 40), pool: str(c.pool, 20),
    pools: Array.isArray(c.pools) ? c.pools.map(x => str(x, 20)).slice(0, 10) : [], body: str(c.body, 20000),
    kind: Array.isArray(c.kind) ? c.kind.map(x => str(x, 20)).slice(0, 30) : [], file: str(c.file, 255),
    pack: str(c.pack, 40) || '魔法少女', fx: str(c.fx, 4000),
  })).filter(c => c.id && c.name);
}
function capCheck(map, limit) {
  if (map.size < limit) return;
  // 先清理很久没人碰的私人房间/对局
  const now = Date.now();
  for (const [id, d] of map) if (d.private && now - (d.touched || 0) > 24 * 3600e3) { map.delete(id); markDirty(map === rooms ? 'room' : 'game', id); }
  if (map.size >= limit) fail(503, '服务器上的房间太多了，请GM清理一下');
}
// 定期清理：私人（单人）房间和对局 7 天没动就删掉
setInterval(() => {
  const now = Date.now();
  for (const r of rooms.values()) if (r.private && now - (r.touched || 0) > LIMITS.privateIdleMs) deleteRoom(r);
  for (const g of games.values()) if (g.private && now - (g.touched || 0) > LIMITS.privateIdleMs) deleteGame(g);
}, 3600e3).unref();

// ---------------- 路由 ----------------
const routes = {
  'GET /api/health': () => ({ ok: true, uptime: Math.round(process.uptime()), rooms: rooms.size, games: games.size, store: store.type, clients: [...subs.values()].reduce((a, s) => a + s.size, 0) }),
  'GET /api/info': () => ({ online: true, rooms: listRooms(), serverNow: Date.now() }),

  'POST /api/gm/login': (b, ctx) => { checkLoginRate(ctx.ip); if (!isGM(b.key)) { noteLoginFail(ctx.ip); fail(403, 'GM密码不对'); } return { ok: true }; },
  'GET /api/library': (q, ctx) => { if (!isGM(q.key)) { noteLoginFail(ctx.ip); fail(403, '需要GM密码'); } return library; },
  'POST /api/library': (b) => {
    if (!isGM(b.key)) fail(403, '需要GM密码');
    if (!b.library || typeof b.library.cards !== 'object') fail(400, '素材库格式不对');
    library = { version: Math.max(+b.library.version || 0, seed.version || 0), packFiles: cleanPackFiles(b.library.packFiles), packs: Array.isArray(b.library.packs) ? b.library.packs.map(x => str(x, 40)).filter(Boolean).slice(0, 50) : [], cards: {} };
    for (const c of cleanCards(Object.values(b.library.cards))) library.cards[c.id] = c;
    markDirty('library', 'main');
    return { ok: true, count: Object.keys(library.cards).length };
  },

  'POST /api/library/pack': (b) => {
    if (!isGM(b.key)) fail(403, '需要GM密码');
    return saveCardPack(b);
  },
  'POST /api/library/pack/delete': (b) => {
    if (!isGM(b.key)) fail(403, '需要GM密码');
    const packs = libraryPacks();
    if (!packs.has(b.pack)) fail(404, '卡包不存在');
    const next = clone(library);
    next.packs = [...packs].filter(name => name !== b.pack);
    next.packFiles = (next.packFiles || []).filter(file => file.pack !== b.pack);
    for (const [id, card] of Object.entries(next.cards)) {
      if (E.cardPack(card) === b.pack) delete next.cards[id];
    }
    persistLibrary(next);
    return { library };
  },

  // --- 账号 ---
  'POST /api/account/register': (b, ctx) => {
    checkCreateRate(ctx.ip);
    const name = cleanAccName(b.name);
    const pw = String(b.password == null ? '' : b.password);
    if (pw.length < 6 || pw.length > 72) fail(400, '密码要 6～72 位');
    const id = accId(name);
    if (accounts.has(id)) fail(409, '这个账号名已经被注册了');
    if (accounts.size >= 5000) fail(503, '账号数量已满，请联系GM');
    const salt = crypto.randomBytes(16).toString('hex');
    const acc = { id, name, salt, hash: pwHash(pw, salt).toString('hex'), createdAt: Date.now(), sessions: [], rooms: {}, games: {} };
    accounts.set(id, acc);
    return { session: newSession(acc), account: accountView(acc) };
  },
  'POST /api/account/login': (b, ctx) => {
    checkLoginRate(ctx.ip);
    const acc = accounts.get(accId(String(b.name || '')));
    const pw = String(b.password == null ? '' : b.password).slice(0, 72);
    // 账号不存在时也算一次哈希，响应时间不暴露账号是否存在
    const got = pwHash(pw, acc ? acc.salt : 'x'.repeat(32));
    if (!acc || !crypto.timingSafeEqual(got, Buffer.from(acc.hash, 'hex'))) { noteLoginFail(ctx.ip); fail(403, '账号或密码不对'); }
    return { session: newSession(acc), account: accountView(acc) };
  },
  'POST /api/account/logout': (b) => {
    const acc = accountOf(b.session);
    if (acc) { const h = hex(b.session); acc.sessions = (acc.sessions || []).filter(s => s.h !== h); sessIdx.delete(h); markDirty('account', acc.id); }
    return { ok: true };
  },
  'POST /api/account/me': (b) => accountView(needAccount(b.session)),
  'POST /api/account/password': (b, ctx) => {
    checkLoginRate(ctx.ip);
    const acc = needAccount(b.session);
    if (!crypto.timingSafeEqual(pwHash(String(b.old || '').slice(0, 72), acc.salt), Buffer.from(acc.hash, 'hex'))) { noteLoginFail(ctx.ip); fail(403, '原密码不对'); }
    const pw = String(b.password || '');
    if (pw.length < 6 || pw.length > 72) fail(400, '密码要 6～72 位');
    acc.salt = crypto.randomBytes(16).toString('hex'); acc.hash = pwHash(pw, acc.salt).toString('hex');
    for (const s of acc.sessions || []) sessIdx.delete(s.h);
    acc.sessions = [];
    return { session: newSession(acc) }; // 改密码后其他设备全部下线
  },

  // --- 轮抓房间 ---
  'POST /api/room/create': (b, ctx) => {
    if (!isGM(b.key)) fail(403, '需要GM密码');
    capCheck(rooms, LIMITS.rooms);
    const cards = (b.cardIds || []).map(id => library.cards[id]).filter(Boolean);
    if (!cards.length) fail(400, '服务器素材库里找不到这些卡，请GM先登录同步素材库');
    const seats = (b.seats || []).map(s => ({ name: str(s.name, 20), bot: !!s.bot }));
    const st = E.newDraft({ cards, config: b.config || {}, seatsInit: seats });
    (b.seats || []).forEach((s, i) => { if (st.seats[i] && s.style) st.seats[i].style = str(s.style, 20); });
    const id = shortId('R');
    const room = { id, name: str(b.name, 40) || ('房间 ' + id), private: false, owner: null, state: st, taken: {}, tokens: {}, createdAt: Date.now() };
    rooms.set(id, room); touchRoom(room);
    return { id };
  },
  'POST /api/room/join': (b) => {
    const room = rooms.get(b.room); if (!room) fail(404, '房间不存在');
    const st = room.state;
    const acc = accountOf(b.session);
    const name = acc ? acc.name : str(b.name, 20).trim(); if (!name) fail(400, '请填名字');
    // 不指定座位 = 「进入房间」：同一个账号已经坐过就回到原座位；否则坐第一个空的真人座位，没有就加一个座位
    let seat = b.seat;
    if (seat == null || seat === '') {
      const mine = acc && Object.keys(room.taken).find(i => room.taken[i].account === acc.id);
      if (mine != null) { seat = +mine; b.reclaim = true; }
      else {
        if (st.phase !== 'lobby') fail(400, '轮抓已经开始，只能用「重新入座」回到自己的座位');
        seat = st.seats.findIndex((x, i) => !x.bot && !room.taken[i]);
        if (seat < 0) {
          if (st.seats.length >= 12) fail(400, '房间已满');
          st.seats.push(E.emptySeat(st.seats.length, '', false)); st.config.seats = st.seats.length; seat = st.seats.length - 1;
        }
      }
    }
    seat = +seat; const s = st.seats[seat];
    if (!s) fail(400, '没有这个座位');
    if (s.bot) fail(400, '这是AI座位');
    const old = room.taken[seat];
    if (old && !b.reclaim) fail(409, '这个座位已经有人了');
    // 登录账号入座的座位，只有同一个账号能重新入座（防止别人抢座）
    if (old && old.account && (!acc || acc.id !== old.account) && !isGM(b.key)) fail(403, '这个座位属于账号「' + old.name + '」，请用该账号登录后再重新入座');
    if (old) delete room.tokens[old.token];
    const t = token();
    room.taken[seat] = { name, token: t, account: acc ? acc.id : null }; room.tokens[t] = seat;
    s.name = name;
    accRemember(acc, 'rooms', room.id, { token: t, seat });
    touchRoom(room);
    return { token: t, seat };
  },
  'POST /api/room/act': (b) => {
    const room = rooms.get(b.room); if (!room) fail(410, '房间不存在或已被删除');
    const who = roomAuth(room, b);
    const r = roomAct(room, who, b.action);
    if (r.deleted) return { ok: true, deleted: true };
    return { ok: true, view: roomView(room, who.seat, who.gm) };
  },
  'POST /api/room/draft-capture': (b) => {
    if (!isGM(b.key)) fail(403, '只有 GM 可以下载轮抓样本');
    if (typeof b.room !== 'string' || !/^[A-Z2-9]{6,7}$/.test(b.room)) fail(400, '房间号无效');
    const state = rooms.get(b.room)?.state;
    const data = state ? (state.draftCapture && draftCaptureExport(state)) : store.get('draftCapture', b.room);
    if (!data) fail(404, '该房间没有开启样本采集');
    return data;
  },
  'GET /api/room/state': (q) => {
    const room = rooms.get(q.room); if (!room) fail(410, '房间不存在或已被删除');
    const who = roomAuth(room, q);
    return roomView(room, who.seat, who.gm);
  },
  'SSE /api/room/events': (q, ctx) => {
    const room = rooms.get(q.room); if (!room) fail(410, '房间不存在或已被删除');
    const who = roomAuth(room, q);
    subscribe('room:' + room.id, ctx.req, ctx.res, () => rooms.has(room.id) ? roomView(room, who.seat, who.gm) : null);
  },

  // --- 单人：轮抓和对局都在服务器上跑，AI 也在服务器上 ---
  'POST /api/solo/draft': (b, ctx) => {
    checkCreateRate(ctx.ip); capCheck(rooms, LIMITS.rooms);
    const cards = cleanCards(b.cards);
    const seats = (b.seats || []).map((s, i) => ({ name: str(s.name, 20) || ('座位' + (i + 1)), bot: i !== 0 }));
    const st = E.newDraft({ cards, config: b.config || {}, seatsInit: seats });
    (b.seats || []).forEach((s, i) => { if (st.seats[i] && s.style) st.seats[i].style = str(s.style, 20); });
    E.start(st);
    const id = shortId('S'); const t = token();
    const room = { id, name: '单人轮抓', private: true, owner: t, state: st, taken: { 0: { name: st.seats[0].name, token: t } }, tokens: { [t]: 0 }, createdAt: Date.now() };
    rooms.set(id, room); touchRoom(room);
    accRemember(accountOf(b.session), 'rooms', id, { token: t, seat: 0 });
    return { id, token: t, seat: 0 };
  },
  'POST /api/solo/game': (b, ctx) => {
    checkCreateRate(ctx.ip); capCheck(games, LIMITS.games);
    const room = rooms.get(b.room); if (!room) fail(404, '轮抓房间不存在，请重新轮抓');
    const seat = room.tokens[b.token]; if (seat == null) fail(403, '你不在这个轮抓房间里');
    const d = room.state;
    if (!['building', 'done'].includes(d.phase)) fail(400, '先完成轮抓和建卡');
    const mode = ['su', 's', 'u'].includes(b.mode) ? b.mode : 'su';
    const kept = d.seats.map((x, i) => i).filter(i => d.seats[i].kept);
    const me = b.seat != null && kept.includes(+b.seat) ? +b.seat : seat;
    const { groups, pool, prizes } = Gm.groupsFromDraft(d, null, crypto.randomInt(1e6));
    const mine = kept.indexOf(me); if (mine < 0) fail(400, '这个座位没有幻身卡');
    const order = [groups[mine]].concat(groups.filter((_, i) => i !== mine));
    const n = Math.max(2, Math.min(order.length, +b.count || 4));
    const used = order.slice(0, n);
    const us = cleanUsurper(b.usurper); if (us) used[0].usurper = us;
    const mapId = Gm.MAPS[b.mapId] ? b.mapId : 'chains';
    const g = Gm.newGame({ id: shortId('G'), name: '单人对战', mapId, groups: used, prizes, pool: pool.concat(order.slice(n).flatMap(x => x.servant.abilities.filter(a => a.type !== 'class'))) });
    g.groups.forEach((x, i) => { x.bot = i === 0 ? { s: !mode.includes('s'), u: !mode.includes('u') } : { s: true, u: true }; });
    g.solo = { group: 'g0', roles: mode.split('') };
    Gm.act(g, { gm: true }, { type: 'start' });
    const t = token(); const name = d.seats[seat].name;
    const game = { id: g.id, name: g.name, private: true, owner: t, state: g, tokens: { [t]: { group: 'g0', roles: g.solo.roles, name } }, players: { g0: g.solo.roles.map(r => ({ name, role: r })) }, solo: g.solo, createdAt: Date.now() };
    games.set(game.id, game); touchGame(game);
    accRemember(accountOf(b.session), 'games', game.id, { token: t, group: 'g0', role: g.solo.roles[0] });
    return { id: game.id, token: t, group: 'g0', roles: g.solo.roles };
  },

  // --- 联机对局 ---
  'GET /api/game/list': () => ({ games: listGames(false) }),
  'POST /api/game/create': (b) => {
    if (!isGM(b.key)) fail(403, '需要GM密码');
    capCheck(games, LIMITS.games);
    const room = rooms.get(b.fromRoom); if (!room) fail(404, '轮抓房间不存在');
    const d = room.state;
    if (!['building', 'done'].includes(d.phase)) fail(400, '这个房间还没完成建卡');
    if (room.game && games.has(room.game) && !b.again) fail(409, '这个房间已经开了对局：' + room.game);
    const { groups, pool, prizes } = Gm.groupsFromDraft(d, null, crypto.randomInt(1e6));
    const botSeats = d.seats.filter(s => s.kept).map(s => s.bot);
    const g = Gm.newGame({ id: shortId('G'), name: str(b.name, 40) || '时缝之战', groups, pool, prizes });
    g.groups.forEach((x, i) => { if (botSeats[i]) x.bot = { s: true, u: true }; }); // 轮抓时的AI座位，对局里也由AI操作
    const game = { id: g.id, name: g.name, private: false, owner: null, room: room.id, state: g, tokens: {}, players: {}, solo: null, createdAt: Date.now() };
    // 房间里入座的人自动分到自己抓的那一组（幻身和篡者都能操作；队友可以之后用「加入对局」接手其中一个角色）
    const keptSeats = d.seats.map((s, i) => i).filter(i => d.seats[i].kept);
    room.gameSeats = {}; room.usurperSent = {};
    keptSeats.forEach((seat, gi) => {
      const tk = room.taken[seat]; const grp = g.groups[gi];
      if (!tk || !grp) return;
      const t = token();
      game.tokens[t] = { group: grp.id, roles: ['s', 'u'], name: tk.name };
      game.players[grp.id] = [{ name: tk.name, role: 's' }, { name: tk.name, role: 'u' }];
      room.gameSeats[seat] = { token: t, group: grp.id };
      if (tk.account) accRemember(accounts.get(tk.account), 'games', game.id, { token: t, group: grp.id, role: 's' });
    });
    room.game = game.id;
    games.set(game.id, game); touchGame(game); touchRoom(room);
    return { id: game.id };
  },
  'POST /api/game/join': (b) => {
    const game = games.get(b.game); if (!game || game.private) fail(404, '对局不存在');
    if (game.state.phase === 'lobby') fail(409, '等待 GM 开始对局');
    const grp = game.state.groups.find(x => x.id === b.group); if (!grp) fail(400, '没有这个组');
    const role = b.role === 'u' ? 'u' : 's';
    const acc = accountOf(b.session);
    const name = acc ? acc.name : str(b.name, 20).trim(); if (!name) fail(400, '请填名字');
    const t = token();
    game.tokens[t] = { group: grp.id, roles: [role, role === 's' ? 'u' : 's'], name }; // 自己的角色在前；也能操作同组队友
    accRemember(acc, 'games', game.id, { token: t, group: grp.id, role });
    const list = (game.players[grp.id] = (game.players[grp.id] || []).filter(p => !(p.role === role && p.name === name)));
    list.push({ name, role });
    if (grp.bot) grp.bot[role] = false; // 有人接手了，这个角色不再由AI操作
    touchGame(game);
    return { token: t, role, group: grp.id };
  },
  'POST /api/game/act': (b) => {
    const game = games.get(b.game); if (!game) fail(410, '对局不存在或已结束');
    const who = gameAuth(game, b, b.role);
    const r = gameAct(game, who, b.action);
    if (r.deleted) return { ok: true, deleted: true };
    return { ok: true, view: gameView(game, who.viaGM ? { gm: true } : who) };
  },
  'GET /api/game/state': (q) => {
    const game = games.get(q.game); if (!game) fail(410, '对局不存在或已结束');
    return gameView(game, gameAuth(game, q, q.role));
  },
  'SSE /api/game/events': (q, ctx) => {
    const game = games.get(q.game); if (!game) fail(410, '对局不存在或已结束');
    const who = gameAuth(game, q, q.role);
    subscribe('game:' + game.id, ctx.req, ctx.res, () => games.has(game.id) ? gameView(game, who) : null);
  },
};

// ---------------- HTTP ----------------
function send(res, status, obj, req) {
  const body = Buffer.from(JSON.stringify(obj));
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    headers['Content-Encoding'] = 'gzip'; headers['Vary'] = 'Accept-Encoding';
    res.writeHead(status, headers); res.end(zlib.gzipSync(body)); return;
  }
  res.writeHead(status, headers); res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > LIMITS.body) { reject(new HttpError(413, '提交的数据太大了')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!size) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(new HttpError(400, '数据格式不对')); } });
    req.on('error', reject);
  });
}
function clientIp(req) {
  const xf = req.headers['x-real-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.socket.remoteAddress || '';
}
function serveIndex(req, res) {
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'ETag': INDEX.etag, 'X-Content-Type-Options': 'nosniff', 'Vary': 'Accept-Encoding' };
  if (req.headers['if-none-match'] === INDEX.etag) { res.writeHead(304, headers); return res.end(); }
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) { headers['Content-Encoding'] = 'gzip'; res.writeHead(200, headers); return res.end(req.method === 'HEAD' ? undefined : INDEX.gz); }
  res.writeHead(200, headers); res.end(req.method === 'HEAD' ? undefined : INDEX.raw);
}

// 静态素材（地图底图、职阶图标）：启动时读进内存，只认白名单扩展名，不能跳出 assets 目录
const ASSET_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const ASSETS = new Map();
(function loadAssets(dir, rel) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const d of list) {
    const full = path.join(dir, d.name), r = rel + '/' + d.name;
    if (d.isDirectory()) loadAssets(full, r);
    else if (ASSET_TYPES[path.extname(d.name).toLowerCase()]) { const raw = fs.readFileSync(full); ASSETS.set(r, { raw, type: ASSET_TYPES[path.extname(d.name).toLowerCase()], etag: '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) + '"' }); }
  }
})(path.join(path.dirname(CFG.index), 'assets'), '/assets');
function serveAsset(req, res, p) {
  let key; try { key = decodeURIComponent(p); } catch (e) { key = p; }
  const a = ASSETS.get(key);
  if (!a) { res.writeHead(404); return res.end(); }
  const headers = { 'Content-Type': a.type, 'Cache-Control': 'public, max-age=86400', 'ETag': a.etag, 'X-Content-Type-Options': 'nosniff' };
  if (req.headers['if-none-match'] === a.etag) { res.writeHead(304, headers); return res.end(); }
  res.writeHead(200, headers); res.end(req.method === 'HEAD' ? undefined : a.raw);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if ((req.method === 'GET' || req.method === 'HEAD') && (p === '/' || p === '/index.html')) return serveIndex(req, res);
    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/assets/')) return serveAsset(req, res, p);
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    const ctx = { req, res, ip: clientIp(req) };
    if (req.method === 'GET') {
      const q = Object.fromEntries(url.searchParams);
      if (routes['SSE ' + p]) return routes['SSE ' + p](q, ctx);
      if (routes['GET ' + p]) return send(res, 200, routes['GET ' + p](q, ctx), req);
    }
    if (req.method === 'POST' && routes['POST ' + p]) {
      const b = await readBody(req);
      const cid = typeof b.cid === 'string' && b.cid.length <= 64 ? p + '|' + b.cid : null;
      if (cid && cidCache.has(cid)) { const c = cidCache.get(cid); return send(res, c.status, c.body, req); }
      let status = 200, out;
      try { out = routes['POST ' + p](b, ctx); }
      catch (e) { status = e instanceof HttpError ? e.status : 400; out = { error: errMsg(e) }; if (!(e instanceof HttpError) && !/^[一-龥]/.test(out.error)) console.error(p, e); }
      if (cid && status !== 429) cidCache.set(cid, { t: Date.now(), status, body: out });
      return send(res, status, out, req);
    }
    send(res, 404, { error: '没有这个地址' }, req);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 400;
    if (!res.headersSent) send(res, status, { error: errMsg(e) }, req);
  }
});
server.keepAliveTimeout = 65e3; // 比 nginx 的 keepalive 长，避免偶发的 502
server.headersTimeout = 70e3;
server.requestTimeout = 0;      // SSE 是长连接

server.listen(CFG.port, CFG.host, () => {
  console.log(`时缝之战服务器已启动：http://${CFG.host === '0.0.0.0' ? 'localhost' : CFG.host}:${CFG.port}`);
  console.log(`存档：${CFG.dataDir}（${store.type}），房间 ${rooms.size} 个，对局 ${games.size} 个`);
  for (const g of games.values()) pumpBots(g); // 重启后继续跑 AI
});

function shutdown(sig) {
  console.log(`收到 ${sig}，存盘后退出`);
  flush(); store.close();
  for (const key of subs.keys()) for (const sub of subs.get(key)) { try { sub.res.end(); } catch (e) { /* */ } }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', e => { console.error('未捕获的错误', e); flush(); });
process.on('unhandledRejection', e => { console.error('未处理的 Promise 错误', e); });
