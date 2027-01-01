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
const SEAT_GRACE_MS = +process.env.SEAT_GRACE_MS || 500_000; // 断线后保留座位的时间（测试可用环境变量缩短）
const seatActivity = new Map(); // room player token → last client activity

// ---------------- 引擎 / 存档 ----------------
const { E, Gm, Style, seed } = loadEngines(CFG.index);
const store = openStore(CFG.dataDir, CFG.store === 'json' ? 'json' : 'auto');
function loadPage(file) {
  const raw = fs.readFileSync(file);
  const page = { raw };
  page.gz = zlib.gzipSync(raw, { level: 9 });
  // brotli 比 gzip 再小约 30%，但最高压缩要几秒：后台慢慢压，压好之前先发 gzip
  page.br = null;
  zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }, (e, buf) => { if (!e) page.br = buf; });
  page.etag = '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) + '"';
  return page;
}
const INDEX = loadPage(CFG.index);
const DIST_DIR = path.join(ROOT, 'client', 'dist');
const DIST_INDEX_FILE = path.join(DIST_DIR, 'index.html');
const DIST_INDEX = fs.existsSync(DIST_INDEX_FILE) ? loadPage(DIST_INDEX_FILE) : null;
const REVIEW = loadPage(path.join(path.dirname(CFG.index), 'review.html'));
const DEDUCE = loadPage(path.join(path.dirname(CFG.index), 'deduce.html'));
const TUTORIAL = loadPage(path.join(path.dirname(CFG.index), 'tutorial.html'));

const rooms = new Map(); // id → {id, name, private, owner, state, taken:{seat:{name, token}}, tokens:{token:seat}, createdAt, touched}
const games = new Map(); // id → {id, name, private, owner, state, tokens:{token:{group, roles, name}}, players:{gid:[{name, role}]}, ...}
// 内置素材换代（seed.version 变大）时，以服务器现有素材库为底，替换/补入内置卡，保留 GM 额外导入的卡
let library = store.get('library', 'main');
const librarySeeded = !library || (library.version || 0) < (seed.version || 0);
if (librarySeeded) {
  const fresh = clone(seed);
  if (library && library.cards) {
    for (const id of Object.keys(fresh.cards || {})) library.cards[id] = fresh.cards[id];
    const retired = fresh.retiredPacks || [];
    if (retired.length) {
      for (const id of Object.keys(library.cards)) if (retired.includes(E.cardPack(library.cards[id]))) delete library.cards[id];
      if (Array.isArray(library.packFiles)) library.packFiles = library.packFiles.filter(f => !retired.includes(f.pack));
    }
    library.packs = fresh.packs; library.packFiles = (library.packFiles || []).concat((fresh.packFiles || []).filter(f => !retired.includes(f.pack))); library.version = fresh.version;
  } else library = fresh;
}
for (const { id, data } of store.all('room')) {
  rooms.set(id, data);
  if (!data.private) for (const t of Object.keys(data.tokens)) seatActivity.set(t, Date.now());
}
for (const { id, data } of store.all('game')) games.set(id, data);
// 账号：{id, name, salt, hash, createdAt, sessions:[{h, at}], rooms:{roomId:{token, seat}}, games:{gameId:{token, group, role}}}
// 密码只存 scrypt 哈希；登录凭证只存 sha256，数据库泄露也拿不到可用的凭证
const accounts = new Map();
const sessIdx = new Map(); // sha256(会话凭证) → 账号id
for (const { id, data } of store.all('account')) { accounts.set(id, data); for (const s of data.sessions || []) sessIdx.set(s.h, id); }
const styles = new Map(store.all('style').map(({ id, data }) => [id, data])); // 账号id → 个人风格的计数，见「个人风格」

const dirty = new Set();
let flushTimer = null;
// 每次改动后 50ms 内存盘（同一批改动合并成一次写），断电/崩溃最多丢最后一瞬间
function markDirty(kind, id) { dirty.add(kind + '\u0000' + id); if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; flush(); }, 50); }
function flush() {
  for (const k of dirty) {
    const [kind, id] = k.split('\u0000');
    try {
      if (kind === 'library') store.put('library', 'main', library);
      else { const doc = { room: rooms, account: accounts, game: games, style: styles }[kind].get(id); if (doc) store.put(kind, id, doc); else store.del(kind, id); }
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
const uploadHits = new Map();
function checkUploadRate(ip) { const now = Date.now(); const a = (uploadHits.get(ip) || []).filter(t => now - t < 3600e3); if (a.length >= 120) fail(429, '上传太频繁了'); a.push(now); uploadHits.set(ip, a); }
const feedbackHits = new Map();
function checkFeedbackRate(ip) { const now = Date.now(); const a = (feedbackHits.get(ip) || []).filter(t => now - t < 3600e3); if (a.length >= 10) fail(429, '一小时内反馈太多次了，过会儿再发'); a.push(now); feedbackHits.set(ip, a); }
function checkCreateRate(ip) { const now = Date.now(); const a = (createHits.get(ip) || []).filter(t => now - t < 3600e3); if (a.length >= 60) fail(429, '创建太频繁了，稍后再试'); a.push(now); createHits.set(ip, a); }

// ---------------- 问题反馈 ----------------
// 谁都能发，只有 GM 能看。截图和对局存档比较大，内存里只留目录，点开时再从库里读
const FEEDBACK = { keep: 200, total: 40e6, image: 600e3, save: 900e3 };
const feedbackMeta = ({ image, save, ...rest }) => ({ ...rest, hasImage: !!image, hasSave: !!save, size: (image || '').length + (save || '').length });
const feedback = new Map(store.all('feedback').map(({ id, data }) => [id, feedbackMeta(data)]));
function needFeedback(b) {
  if (gmIdentity(b.key)?.role !== 'admin') fail(403, '需要GM权限');
  if (b.id === undefined) return null;
  const item = feedback.get(b.id); if (!item) fail(404, '这条反馈已经不在了');
  return item;
}
function dropFeedback(id) { feedback.delete(id); store.del('feedback', id); }
// 联机的局面在服务器上，反馈时留一份当时的，之后局面变了也能复现
function feedbackSnapshot(where) {
  const doc = games.get(where.game) || rooms.get(where.room); if (!doc) return '';
  const packed = zlib.gzipSync(JSON.stringify({ kind: games.has(where.game) ? 'game' : 'draft', state: { ...doc.state, history: [] } })).toString('base64');
  return packed.length <= FEEDBACK.save ? packed : '';
}

// ---------------- 账号 ----------------
const accId = name => crypto.createHash('sha256').update('acct:' + String(name).trim().toLowerCase()).digest('hex').slice(0, 24);
const pwHash = (pw, salt) => crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
const hex = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const hostAccounts = new Map();
for (const account of JSON.parse(process.env.GM_HOSTS_JSON || '[]')) {
  const { name, salt, hash } = account;
  if (!/^[a-z0-9_-]{2,24}$/.test(name) || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{64}$/.test(hash) || hostAccounts.has(name)) {
    throw new Error('GM_HOSTS_JSON 中的主持账号配置无效');
  }
  hostAccounts.set(name, { salt, hash });
}
const sharedHostRooms = new Set((process.env.GM_HOST_SHARED_ROOMS || '').split(',').map(s => s.trim()).filter(Boolean));
const hostSignature = (payload, hash) => crypto.createHmac('sha256', CFG.gmKey).update('gm-host:' + payload + ':' + hash).digest('base64url');
function newHostKey(name, host) {
  const payload = `${name}.${Date.now() + 7 * 86400e3}.${token()}`;
  return `${payload}.${hostSignature(payload, host.hash)}`;
}
// GM 账号登录后用自己的登录凭证主持（acct.＋凭证）；普通账号的凭证在这里没有任何权限
function gmIdentity(key) {
  if (isGM(key)) return { role: 'admin' };
  if (typeof key === 'string' && key.startsWith('acct.')) { const acc = accountOf(key.slice(5)); return acc?.gm ? { role: 'admin', name: acc.name } : null; }
  const m = typeof key === 'string' && key.match(/^([a-z0-9_-]{2,24})\.(\d{13})\.([A-Za-z0-9_-]{24})\.([A-Za-z0-9_-]{43})$/);
  const host = m && hostAccounts.get(m[1]);
  if (!host || +m[2] <= Date.now()) return null;
  const signature = hostSignature(m.slice(1, 4).join('.'), host.hash);
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(m[4])) ? { role: 'host', name: m[1] } : null;
}
function canHost(gm, item, sharedRoom = item.id) {
  return gm?.role === 'admin' || (gm?.role === 'host' && !item.private && (item.host === gm.name || sharedHostRooms.has(sharedRoom)));
}
const canDeleteHosted = (gm, item) => gm.role === 'admin' || item.host === gm.name;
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
// 入座、观战都要登录账号：这样 GM 和玩家才知道是谁在看
function needLogin(session, what) { const a = accountOf(session); if (!a) fail(401, what + '需要先登录账号（右上角登录）'); return a; }
// GM 看得到所有人的牌，所以 GM 账号只主持、不入座
function needPlayer(session, what) { const a = needLogin(session, what); if (a.gm) fail(403, '这个账号只能主持，要参战请换普通账号'); return a; }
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
  // 只列出仍然占着座位的房间；已释放/离开的座位不再提供“恢复入座”
  const rs = Object.entries(acc.rooms || {}).filter(([id, x]) => { const r = rooms.get(id); return r && (r.tokens[x.token] != null || flow.byToken(r, x.token)); })
    .map(([id, x]) => { const r = rooms.get(id); return { id, name: r.name, phase: r.state.phase, seat: x.seat, token: x.token, solo: !!r.private, game: r.game && games.has(r.game) ? r.game : null }; });
  const gs = Object.entries(acc.games || {}).filter(([id, x]) => { const g = games.get(id); return g && (g.private || g.state.phase !== 'lobby') && g.tokens[x.token]; })
    .map(([id, x]) => { const g = games.get(id); return { id, name: g.name, phase: g.state.phase, round: g.state.round, token: x.token, group: x.group, role: x.role, roles: g.tokens[x.token].roles, solo: !!g.private }; });
  return { name: acc.name, gm: !!acc.gm, rooms: rs.sort((a, b) => acc.rooms[b.id].at - acc.rooms[a.id].at), games: gs.sort((a, b) => acc.games[b.id].at - acc.games[a.id].at) };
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
  if (original == null && packs.size >= 120) fail(400, '最多保存 120 个卡包');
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
// 推送流整条用 gzip 压缩：每条消息写完立刻 flush，前后两次的对局状态大部分相同，压缩后通常只剩几 KB
function sseWrite(res, event, data) {
  try {
    const text = (event ? `event: ${event}\n` : '') + `id: ${++pushSeq}\ndata: ${data}\n\n`;
    if (res.sgz) { res.sgz.write(text); res.sgz.flush(zlib.constants.Z_SYNC_FLUSH); } else res.write(text);
  } catch (e) { /* 连接已断 */ }
}
function sseEnd(res) { try { if (res.sgz) res.sgz.end(); else res.end(); } catch (e) { /* */ } }
function subscribe(key, req, res, viewFn, credential, meta = null) {
  const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no', // 让 nginx 不要缓冲推送
    ...(gzip ? { 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' } : {}),
  });
  req.socket.setNoDelay(true);
  req.socket.setKeepAlive(true, 20e3);
  if (gzip) {
    res.sgz = zlib.createGzip({ level: 6, memLevel: 7 });
    res.sgz.on('error', () => { /* 连接已断 */ });
    res.sgz.pipe(res);
    res.on('close', () => res.sgz.destroy());
  }
  const head = 'retry: 2000\n\n';
  if (res.sgz) { res.sgz.write(head); res.sgz.flush(zlib.constants.Z_SYNC_FLUSH); } else res.write(head);
  const sub = { res, viewFn, credential, meta, last: '' };
  let set = subs.get(key); if (!set) subs.set(key, set = new Set());
  set.add(sub);
  if (meta?.watch || credential) broadcast(key); else pushTo(sub); // 有人开始观战：GM 和被看的玩家要马上看到
  res.on('close', () => {
    const closed = set.delete(sub);
    if (!set.size && subs.get(key) === set) subs.delete(key);
    if (closed && (meta?.watch || credential)) broadcast(key);
    // 断开推送时从这一刻开始算保留时间（对局页的凭证要换成对应的房间座位凭证）
    const seatToken = !closed || !credential ? null : key.startsWith('room:') ? credential : key.startsWith('game:') ? games.get(key.slice(5))?.tokens[credential]?.roomToken : null;
    if (seatToken && seatActivity.has(seatToken) && ![...set].some(s => s.credential === credential)) seatActivity.set(seatToken, Date.now());
  });
}
function pushTo(sub) {
  let s;
  try { const v = sub.viewFn(); if (v == null) return; s = JSON.stringify(v); } catch (e) { console.error('生成视图失败', e); return; }
  if (s === sub.last) return; // 没变化就不发，省流量
  sub.last = s;
  sseWrite(sub.res, null, s);
}
// 正在观战的人（按账号去重）：{ name, as }，as 是看的座位（null = 全场）
function watchersOf(key) {
  const seen = new Map();
  for (const sub of subs.get(key) || []) if (sub.meta?.watch) seen.set(sub.meta.acc + ':' + sub.meta.as, { name: sub.meta.name, as: sub.meta.as ?? null });
  return [...seen.values()];
}
function broadcast(key) { const set = subs.get(key); if (set) for (const sub of set) pushTo(sub); }
function closeCredential(key, credential, why) {
  const set = subs.get(key);
  if (set) for (const sub of set) if (sub.credential === credential) {
    set.delete(sub);
    sseWrite(sub.res, 'gone', JSON.stringify({ reason: why }));
    sseEnd(sub.res);
  }
}
function closeAll(key, why) {
  const set = subs.get(key); if (!set) return;
  for (const sub of set) { sseWrite(sub.res, 'gone', JSON.stringify({ reason: why })); sseEnd(sub.res); }
  subs.delete(key);
}
// 心跳：每15秒一次，防止运营商/代理把“安静”的连接掐掉，前端也靠它判断连接是否还活着
setInterval(() => { for (const set of subs.values()) for (const sub of set) sseWrite(sub.res, 'ping', String(Date.now())); }, 15e3).unref();

// ---------------- 轮抓房间 ----------------
function roomView(room, who) {
  const { seat, gm, watch = false, partner = false, master = null } = who;
  const st = room.state;
  // 还没抓到信物的篡者和不选座位的观战一样，只看得到进度
  if (watch || (master && seat == null)) {
    // 观战：不选座位时只给瘦视图；指定了视角就照那个座位裁剪到一模一样，但不能操作
    const v = seat != null ? E.viewFor(st, seat, false) : {
      id: st.id, name: room.name, phase: st.phase, pickNo: st.pickNo, config: { picks: st.config.picks },
      seats: st.seats.map((s, i) => ({ name: s.name, bot: s.bot, taken: !!room.taken[i], ready: E.seatReady(st, i), pickCount: s.picks.length })),
      updatedAt: st.updatedAt,
    };
    delete v.draftCapture;
    if (watch) { v.watch = true; v.watchSeat = seat; }
    v.flow = flow.view(room, who);
    const r = seat != null && room.recs?.[seat];
    if (r && st.phase === 'drafting' && r.pickNo === st.pickNo) v.gmRec = r;
    v.serverNow = Date.now();
    v.seats = v.seats.map((s, i) => Object.assign({}, s, { taken: !!room.taken[i] }));
    v.room = { id: room.id, name: room.name, mode: roomMode(room) };
    v.game = room.game && games.has(room.game) ? room.game : null;
    v.gameStarted = !!v.game && games.get(v.game).state.phase !== 'lobby';
    return v;
  }
  const v = gm ? Object.assign({}, E.viewFor(st, null, true)) : E.viewFor(st, seat, false);
  const recs = Object.fromEntries(Object.entries(room.recs || {}).filter(([, r]) => st.phase === 'drafting' && r.pickNo === st.pickNo));
  if (gm) v.gmRecs = recs; else if (seat != null && recs[seat]) v.gmRec = recs[seat];
  if (gm) v.joinRequests = pendingJoinRequests(room);
  delete v.draftCapture;
  // 玩家只拿到别人对自己的评价（夯～拉完了、区），看不到别人被怎么评
  if (!gm) {
    v.ratings = (v.ratings || []).filter(r => r.seat === seat);
    v.holds = v.holds && v.holds[seat] ? { [seat]: v.holds[seat] } : {};
  }
  if (gm && st.draftCapture) v.draftCaptureInfo = { count: st.draftCapture.picks.length };
  v.serverNow = Date.now();
  v.flow = flow.view(room, who);
  v.seats = v.seats.map((s, i) => Object.assign({}, s, { taken: !!room.taken[i] }));
  v.room = { id: room.id, name: room.name, mode: roomMode(room) };
  // 同一个房间：轮抓→建卡→对局。GM开局后，每个入座的人直接拿到自己那一组的对局凭证
  v.game = room.game && games.has(room.game) ? room.game : null;
  if (v.game) {
    v.gameStarted = games.get(v.game).state.phase !== 'lobby';
    if (v.gameStarted && seat != null) {
      if (partner && room.gameGroups?.[seat]) v.gameSeat = { group: room.gameGroups[seat] };
      else if (!partner && room.gameSeats?.[seat]) v.gameSeat = room.gameSeats[seat];
    }
  }
  // 谁已经绑了篡者卡：GM看全部，玩家只看自己。开对局之前就能绑
  const sent = Object.keys(room.usurperSent || {}).map(Number);
  v.usurperSent = gm ? sent : sent.filter(i => i === seat);
  if (gm) v.partners = Object.fromEntries(Object.entries(room.partners || {}).map(([i, p]) => [i, p.name]));
  else if (seat != null) {
    const us = room.usurpers?.[seat];
    v.partner = partner;
    v.team = { partner: room.partners?.[seat]?.name || null,
      usurper: us ? { name: str(us.name || us.title, 40), arch: str(us.arch, 20) } : null };
  }
  // 谁在观战：GM 看全部（以及看的是谁）；玩家只看到正在看自己的人
  const watchers = watchersOf('room:' + room.id);
  v.watchers = gm ? watchers : watchers.filter(w => w.as === seat).map(({ name }) => ({ name }));
  // GM 面板：每个座位是谁（账号）、在不在线、最后一次操作时间
  if (gm) v.presence = st.seats.map((s, i) => {
    const t = room.taken[i]; if (!t) return null;
    return { account: accounts.get(t.account)?.name || null, online: seatOnline(room, t.token), lastActive: seatActivity.get(t.token) || null, joinedAt: t.at || null };
  });
  return v;
}
function roomAuth(room, body, readOnly = false) {
  const gm = gmIdentity(body.key);
  if (canHost(gm, room)) return { gm: true, canDelete: canDeleteHosted(gm, room), seat: null };
  if (readOnly && body.watch === '1' && !room.private) {
    const as = body.as == null || body.as === '' ? null : +body.as;
    const ok = Number.isInteger(as) && as >= 0 && as < room.state.seats.length;
    const acc = needLogin(body.session, '观战');
    // 一个账号在同一个房间里只能看一家：第一次选定（或从链接带进来）就记在房间上，
    // 之后换链接、换设备、清浏览器缓存都不作数，服务端仍按这条记录给座位。
    const locks = room.watchSeats || (room.watchSeats = {});
    if (!Object.hasOwn(locks, acc.id) && ok) locks[acc.id] = as;
    const seat = Object.hasOwn(locks, acc.id) ? locks[acc.id] : null;
    return { watch: true, seat, acc, watchLocked: seat != null };
  }
  expireSeats(room);
  const seat = Object.hasOwn(room.tokens, body.token) ? room.tokens[body.token] : null, master = flow.byToken(room, body.token);
  if (seat == null && !master) fail(403, '你不在这个房间里（可能被GM清空了座位），请重新入座');
  if (!room.private) seatActivity.set(body.token, Date.now());
  return { gm: false, seat, master, partner: seat != null && room.partners?.[seat]?.token === body.token };
}
function touchRoom(room) { room.touched = Date.now(); captureTouch(room); syncTimer(room); markDirty('room', room.id); broadcast('room:' + room.id); }
function deleteRoom(room) {
  if (room.state.draftCapture && !store.get('draftCapture', room.id)) store.put('draftCapture', room.id, draftCaptureExport(room.state));
  rooms.delete(room.id);
  for (const t of Object.keys(room.tokens).concat((room.flow?.masters || []).map(m => m.token))) seatActivity.delete(t);
  markDirty('room', room.id);
  closeAll('room:' + room.id, '房间已被删除');
}

const roomMode = room => room.state.config.draftOnly ? 'draft' : 'game';
function browserIdentity(ctx, create = false) {
  let id = (ctx.req.headers.cookie || '').match(/(?:^|;\s*)duck_player=([a-f0-9]{48})(?:;|$)/)?.[1];
  if (!id && create) {
    id = crypto.randomBytes(24).toString('hex');
    const secure = ctx.req.socket.encrypted || ctx.req.headers['x-forwarded-proto'] === 'https';
    ctx.res.setHeader('Set-Cookie', `duck_player=${id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  }
  return id ? hex(id) : null;
}

function activeSeatOfAccount(room, accountId) {
  if (!accountId) return null;
  for (const [seat, entry] of Object.entries(room.taken || {})) if (entry && entry.account === accountId) return +seat;
  return null;
}
function pendingJoinRequests(room) {
  return Object.values(room.requests || {}).filter(r => r && r.status === 'pending')
    .sort((a, b) => a.at - b.at)
    .map(r => ({ id: r.id, name: r.name, account: r.accountName || '', at: r.at }));
}
function closeJoinRequests(room, reason) {
  let changed = false;
  for (const r of Object.values(room.requests || {})) if (r.status === 'pending') {
    r.status = 'rejected'; r.reason = reason; r.decidedAt = Date.now(); changed = true;
  }
  return changed;
}
function syncGameSeat(room, seat, member) {
  const game = games.get(room.game);
  if (!game) return;
  const current = room.gameSeats?.[seat];
  const group = current?.group || room.gameGroups?.[seat];
  if (!group) return;
  (room.gameGroups ||= {})[seat] = group;
  const groupState = game.state.groups.find(g => g.id === group);
  if (current) {
    const old = game.tokens[current.token];
    delete game.tokens[current.token]; delete room.gameSeats[seat];
    game.players[group] = (game.players[group] || []).filter(p => !p.partner && p.token !== current.token && !(old && !p.token && p.name === old.name));
    closeCredential('game:' + game.id, current.token, '原座位已释放');
  }
  // 有队友时篡者归队友，先把名字占上，免得开局后被 AI 接走；从者是电脑也一样
  const partner = room.partners?.[seat];
  const joined = (game.players[group] || []).some(p => partner && p.role === 'u' && !p.partner && !p.token && p.name === partner.name);
  game.players[group] = (game.players[group] || []).filter(p => !p.partner).concat(partner && !joined ? { name: partner.name, role: 'u', partner: true } : []);
  if (member) {
    const t = token();
    game.tokens[t] = { group, roles: ['s', 'u'], name: member.name, roomToken: member.token };
    game.players[group] = (game.players[group] || []).concat((partner ? ['s'] : ['s', 'u']).map(role => ({ name: member.name, role, token: t })));
    room.gameSeats[seat] = { token: t, group };
    if (member.account) accRemember(accounts.get(member.account), 'games', game.id, { token: t, group, role: 's' });
  }
  if (groupState) {
    const players = game.players[group] || [];
    groupState.bot = { s: !players.some(p => p.role === 's'), u: !players.some(p => p.role === 'u') };
  }
  touchGame(game);
}

// ---- 组队：从者在轮抓里定，篡者抓到 TA 的信物后绑上来（流程见 masterflow.js）；没有篡者时自己带卡 ----
const defaultUsurper = i => ({ name: '篡者', attrs: { str: 1, end: 1, mag: 1, act: 2 }, style: ['r', 'g', 'b'][i % 3] });
const teamOpen = room => ['building', 'done'].includes(room.state.phase) && !room.state.config.draftOnly
  && !(games.has(room.game) && games.get(room.game).state.phase !== 'lobby');
function bindUsurper(room, seat, usurper) {
  room.usurpers ||= {}; room.usurperSent ||= {};
  if (usurper) { room.usurpers[seat] = usurper; room.usurperSent[seat] = Date.now(); }
  else { delete room.usurpers[seat]; delete room.usurperSent[seat]; }
  const game = games.get(room.game), group = room.gameGroups?.[seat];
  if (game && group && game.state.phase === 'lobby')
    gameAct(game, { group, role: 'u' }, { type: 'setUsurper', usurper: { player: room.partners?.[seat]?.name || room.state.seats[seat].name, ...(usurper || defaultUsurper(+seat)) } });
}
/** 换队友时篡者卡一起清掉：那是上一个人的卡 */
function setPartner(room, seat, partner, message) {
  room.partners ||= {};
  const old = room.partners[seat];
  if (old) { delete room.tokens[old.token]; seatActivity.delete(old.token); }
  if (partner) { room.partners[seat] = partner; room.tokens[partner.token] = +seat; } else delete room.partners[seat];
  bindUsurper(room, seat, null);
  syncGameSeat(room, seat, room.taken[seat]);
  if (old && message) closeCredential('room:' + room.id, old.token, message);
}

function releaseSeat(room, seat, resume, message) {
  const old = room.taken[seat];
  if (!old) return;
  room.members ||= {};
  const member = (room.members[old.token] ||= { ...old, seat: +seat, at: Date.now() });
  // 已关闭中途退出/重新入座：释放后的座位不再保留恢复资格
  member.resume = false;
  delete room.tokens[old.token]; delete room.taken[seat]; seatActivity.delete(old.token);
  const s = room.state.seats[seat];
  if (s && room.state.phase === 'lobby' && !s.bot) s.name = '空位' + (+seat + 1);
  if (s && !s.bot && ['drafting', 'scramble', 'wishes', 'keeping'].includes(room.state.phase)) {
    (room.autoSeats ||= {})[seat] = 'vacant';
    // 房间创建时的「自动 AI 代抓」开关：关闭后只释放座位，不自动把真人座位交给 AI
    if (room.state.config.autoAI !== false) {
      s.bot = true;
      if (Object.keys(room.taken).length) {
        // 空座位交给AI：轮抓代抓、志愿代填、保留代选都走 autoForSeat，别用 noop（noop 什么都不做会卡住）
        try { E.autoForSeat(room.state, +seat, 'vacant'); }
        catch (e) { console.error('空座代抓失败', room.id, errMsg(e)); }
      }
    }
  }
  closeCredential('room:' + room.id, old.token, message);
  // 抓过信物的组合不因从者掉线而拆开
  if (!room.flow && teamOpen(room) && (room.partners?.[seat] || room.usurpers?.[seat])) setPartner(room, seat, null, message);
  syncGameSeat(room, seat, null);
}

// 还连着推送（轮抓房间页，或开局后的对局页）就算在线，不管多久没操作
function seatOnline(room, roomToken) {
  for (const s of subs.get('room:' + room.id) || []) if (s.credential === roomToken) return true;
  const game = room.game && games.get(room.game);
  if (game) for (const s of subs.get('game:' + game.id) || []) if (s.credential && game.tokens[s.credential]?.roomToken === roomToken) return true;
  return false;
}
function expireSeats(room, now = Date.now()) {
  if (room.private) return;
  let changed = false;
  for (const [seat, entry] of Object.entries(room.taken)) if (now - (seatActivity.get(entry.token) ?? now) >= SEAT_GRACE_MS) {
    if (seatOnline(room, entry.token)) { seatActivity.set(entry.token, now); continue; }
    releaseSeat(room, seat, false, '离线超过 500 秒，座位已释放'); changed = true;
  }
  // 清理过旧的入房申请（已同意/拒绝保留 10 分钟供等待页领取结果，未处理保留 30 分钟）
  for (const [id, r] of Object.entries(room.requests || {})) {
    const age = now - (r.at || 0);
    if (r.status === 'pending' ? age > 30 * 60e3 : now - (r.decidedAt || r.at || 0) > 10 * 60e3) { delete room.requests[id]; changed = true; }
  }
  if (changed) touchRoom(room);
}

setInterval(() => { for (const room of rooms.values()) expireSeats(room); }, 1000).unref();
// 观战评价：过期/上一抓留下的改抓窗口由服务器收掉
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.state.phase !== 'drafting' || !room.state.holds || !Object.keys(room.state.holds).length) continue;
    try { if (E.releaseHolds(room.state)) touchRoom(room); } catch (e) { console.error('评价窗口结算失败', room.id, errMsg(e)); }
  }
}, 500).unref();

// 倒计时：每到新的一抓/新阶段重新计时，由服务器负责超时代抓（不依赖任何人的浏览器开着）
function syncTimer(room) {
  const st = room.state; const t = 0; // 轮抓不限时
  const key = st.phase + ':' + st.pickNo;
  if (!t || st.config.autoAI === false || !['drafting', 'wishes', 'keeping'].includes(st.phase)) { room.timerKey = key; return; }
  if (room.timerKey !== key) { room.timerKey = key; st.pickStartedAt = Date.now(); }
}
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const st = room.state; const t = 0; // 轮抓不限时
    if (!t || st.config.autoAI === false || !['drafting', 'wishes', 'keeping'].includes(st.phase) || !st.pickStartedAt) continue;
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

const playerTag = accId => accId ? hex('draft-player:' + accId).slice(0, 16) : null;
// 采集里记下每个座位是谁（入座/回座时更新），轮抓过半保存一份、结束再存一份
function captureTouch(room) {
  const cap = room.state.draftCapture; if (!cap) return;
  cap.players ||= {};
  // 只记轮抓进行中坐在座位上的人（建卡之后换人不影响这份数据）
  if (['lobby', 'leftover', 'drafting', 'scramble', 'wishes', 'keeping'].includes(room.state.phase)) for (const [i, t] of Object.entries(room.taken || {})) if (t?.account) cap.players[i] = playerTag(t.account);
  if (['building', 'done'].includes(room.state.phase) && !room.captureSaved) {
    room.captureSaved = true;
    if (store.get('draftCapture', room.id)) return; // 已经存过（比如服务器重启后）
    try { const sample = draftCaptureExport(room.state); store.put('draftCapture', room.id, sample); styleDraft(room.id, sample); } catch (e) { console.error('保存轮抓数据失败', room.id, errMsg(e)); }
  }
}
function draftCaptureExport(st) {
  const capture = st.draftCapture;
  const ids = new Set(capture.picks.flatMap(p => p.offered));
  const players = capture.players || {};
  const seats = st.seats.map((s, i) => ({
    seat: i + 1,
    player: players[i] || null, // 账号的匿名编号（同一个人跨房间相同）；AI 座位为 null
    bot: !!s.bot,
    style: s.bot ? s.style || null : null,
    wishes: s.build?.wishes ? s.build.wishes.slice() : null,
    kept: s.kept ? s.kept.slice() : null,
    class: s.build?.clsFixed ? s.build.cls : null,
    // 这个人从第 1 抓到最后一抓的完整序列：每一步都有当时的包、可选项、已抓、选了什么
    sequence: capture.picks.filter(p => p.seat === i + 1).sort((a, b) => a.pick - b.pick),
    ratings: (capture.ratingLog || []).filter(r => r.seat === i + 1), // 观战评价（夯～拉完了、区）：第几抓、评了什么
  }));
  for (const seat of seats) for (const id of seat.kept || []) ids.add(id);
  const cards = Object.fromEntries(Array.from(ids, id => {
    const { name, character, type, hr, body } = st.cards[id];
    return [id, { name, character, type, hr, body }];
  }));
  const { picks, keep, hrRule, passMode } = st.config;
  return {
    schemaVersion: 2, sampleId: capture.id, startedAt: capture.startedAt, phase: st.phase,
    rules: { picks, keep, hrRule, passMode, seats: st.seats.length, witch: !!st.witch, meow: !!st.config.meow },
    scramble: st.scramble ? st.scramble.from.map(i => i + 1) : undefined, // 喵式扰动：每一席保留的那组原本是第几席抓的
    cards, seats, picks: capture.picks
  };
}

// ---------------- 个人风格 ----------------
// 每个账号只留最近这么多局的计数，不留局面；图在要看的时候现算，算法在 engine/style.js
const STYLE_KEEP = 60;
/** kind：b 对局、d 轮抓。同一局再记一次就是更新 */
function styleAdd(acc, kind, id, row) {
  if (!row || !accounts.has(acc)) return;
  const doc = styles.get(acc) || { b: [], d: [] }, list = doc[kind], old = list.find(x => x[0] === id);
  if (!old) { list.push([id, row]); if (list.length > STYLE_KEEP) list.shift(); }
  else if (JSON.stringify(old[1]) !== JSON.stringify(row)) old[1] = row;
  else return;
  styles.set(acc, doc); markDirty('style', acc);
}
function styleGame(game) { for (const by of Object.keys(game.state.tally || {})) styleAdd(by, 'b', game.id, Style.battleRow(game.state, by)); }
/** 轮抓样本里每个座位是谁只有匿名编号，对得上账号的才记 */
function styleDraft(id, sample) {
  sample.seats.forEach((s, i) => {
    const acc = s.player && [...accounts.keys()].find(x => playerTag(x) === s.player);
    if (acc) styleAdd(acc, 'd', id, Style.cleanDraft(Style.draftRow(sample.cards, sample.picks, i + 1)));
  });
}
// 有这个功能之前抓过的牌补算一次
if (!styles.size) for (const { id, data } of store.all('draftCapture')) { try { styleDraft(id, data); } catch (e) { console.error('旧轮抓数据算不了风格', id, errMsg(e)); } }
const styleRows = doc => ({ b: doc.b.map(x => x[1]), d: doc.d.map(x => x[1]) });
const styleBase = () => Style.baseline([...styles.values()].map(styleRows));
function styleView(acc, base = styleBase()) {
  const rows = styleRows(styles.get(acc) || { b: [], d: [] });
  return { battle: Style.battle(rows.b, base), draft: Style.draft(rows.d, base) };
}

function roomAct(room, who, action) {
  const st = room.state;
  if (!action || typeof action.type !== 'string') fail(400, '缺少操作');
  if (who.gm && flow.gmAct(room, action)) { touchRoom(room); return {}; }
  if (who.gm) {
    switch (action.type) {
      case 'startDraftCapture':
        st.draftCapture ||= { id: token(), startedAt: new Date().toISOString(), picks: [], sources: {} };
        break;
      case 'delete':
        if (!who.canDelete) fail(403, '公共试玩房由管理员管理');
        deleteRoom(room); return { deleted: true };
      case 'start': {
        // 开始时还空着的真人座位由AI补上；关闭自动 AI 代抓时不允许自动补 AI
        if (st.phase === 'lobby') {
          const empty = st.seats.filter((s, i) => !s.bot && !room.taken[i]).length;
          if (empty && st.config.autoAI === false) fail(400, `自动 AI 代抓已关闭：还有 ${empty} 个空座位，请等玩家入座或先把空座位改为 AI`);
        }
        if (st.phase === 'lobby') st.seats.forEach((s, i) => {
          if (!s.bot && !room.taken[i]) {
            (room.autoSeats ||= {})[i] = 'fill';
            s.bot = true; s.name = 'AI·' + '甲乙丙丁戊己庚辛壬癸子丑'[i];
          }
        });
        E.start(st);
        closeJoinRequests(room, '房间已开始轮抓，本次入房申请已失效');
        break;
      }
      case 'approveJoin': {
        expireSeats(room);
        const req = room.requests?.[action.request];
        if (!req || req.status !== 'pending') fail(404, '入房申请不存在或已处理');
        if (st.phase !== 'lobby') fail(409, '房间已开始，不能再同意中途加入');
        let seat = activeSeatOfAccount(room, req.account);
        if (seat == null) {
          const available = i => st.seats[i] && !room.taken[i] && (!st.seats[i].bot || room.autoSeats?.[i] === 'vacant');
          seat = st.seats.findIndex((s, i) => available(i));
          if (seat < 0 && st.seats.length < 12) {
            seat = st.seats.length;
            st.seats.push(E.emptySeat(seat, '', false)); st.config.seats = st.seats.length;
          }
          if (seat < 0) fail(409, '没有可用座位');
          const t = token();
          const entry = { token: t, name: req.name, browser: req.browser, account: req.account, seat, resume: true, at: Date.now() };
          room.members ||= {};
          room.members[t] = entry;
          room.taken[seat] = entry; room.tokens[t] = seat;
          seatActivity.set(t, Date.now());
          st.seats[seat].name = req.name; st.seats[seat].bot = false;
          if (room.autoSeats) delete room.autoSeats[seat];
          const acc = accounts.get(req.account);
          if (acc) accRemember(acc, 'rooms', room.id, { token: t, seat });
          req.seat = seat; req.token = t;
        } else {
          const entry = room.taken[seat];
          req.seat = seat; req.token = entry.token;
        }
        req.status = 'approved'; req.decidedAt = Date.now();
        st.log.push({ t: Date.now(), msg: `GM 同意 ${req.name} 加入房间` });
        break;
      }
      case 'rejectJoin': {
        const req = room.requests?.[action.request];
        if (!req || req.status !== 'pending') fail(404, '入房申请不存在或已处理');
        req.status = 'rejected'; req.reason = 'GM 拒绝了入房申请'; req.decidedAt = Date.now();
        break;
      }
      case 'seatCount': {
        // 等人阶段调整人数：加座位是空的真人座位；减座位从后往前删空座位
        if (st.phase !== 'lobby') fail(400, '轮抓已经开始，不能改人数');
        const n = Math.max(2, Math.min(12, Math.floor(+action.n || 0)));
        if (st.witch && n !== 7) fail(400, '魔女杯 4包7人固定 7 个座位，不能改人数');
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
        if (room.autoSeats) delete room.autoSeats[action.seat];
        s.bot = !!action.bot;
        if (s.bot) releaseSeat(room, action.seat, false, '座位已改为 AI');
        if (st.phase === 'lobby') s.name = s.bot ? 'AI·' + '甲乙丙丁戊己庚辛壬癸子丑'[+action.seat] : '空位' + (+action.seat + 1);
        if (st.phase !== 'lobby') E.act(st, +action.seat, { type: 'noop' });
        break;
      }
      case 'kick': {
        releaseSeat(room, action.seat, false, 'GM 已释放你的座位');
        break;
      }
      case 'auto': E.autoForSeat(st, +action.seat, 'gm_auto'); break;
      case 'pickFor': {
        // GM 替某个座位指定抓 / 改抓 / 撤销（走引擎自己的合法性与高稀有度校验）
        const seat = +action.seat;
        const s = st.seats[seat]; if (!s) fail(400, '没有这个座位');
        if (st.phase !== 'drafting') fail(409, '现在不是轮抓阶段');
        if (action.card == null) { try { E.act(st, seat, { type: 'unpick', by: 'gm' }); } catch (e) { fail(400, errMsg(e)); } break; }
        const prev = s.selection;
        try {
          E.act(st, seat, { type: prev ? 'repick' : 'pick', card: action.card, trim: action.trim, pickNo: st.pickNo, previous: prev || undefined, by: 'gm' });
        } catch (e) { fail(400, errMsg(e)); }
        break;
      }
      case 'recommend': {
        const seat = +action.seat;
        if (!st.seats[seat]) fail(400, '没有这个座位');
        if (st.phase !== 'drafting') fail(409, '只有抓牌阶段可以推荐');
        room.recs ||= {};
        if (action.card == null) { delete room.recs[seat]; if (st.draftCapture?.recs) delete st.draftCapture.recs[seat]; break; }
        if (!E.packOf(st, seat).includes(action.card)) fail(400, '这张不在 TA 现在的包里');
        if (!E.legalPicks(st, seat).includes(action.card)) fail(400, '这张 TA 这一抓不能拿（高稀有度规则或技能封锁），换一张推荐');
        const rec = { card: action.card, pickNo: st.pickNo, note: str(action.note, 60) || '', at: Date.now() };
        room.recs[seat] = rec;
        (st.draftCapture ||= { id: token(), startedAt: new Date().toISOString(), picks: [], sources: {} }).recs ||= {};
        st.draftCapture.recs[seat] = { card: rec.card, pickNo: rec.pickNo };
        break;
      }
      case 'rateWindow': {
        st.config.rateWindow = !!action.on;
        if (!action.on && st.holds) { for (const k of Object.keys(st.holds)) st.holds[k].until = 0; E.releaseHolds(st); }
        st.log.push({ t: Date.now(), msg: `GM ${action.on ? "开启" : "关闭"}了观战评价` });
        break;
      }
      case 'meow': {
        if (st.phase !== 'lobby') fail(409, '轮抓已经开始，不能改规则');
        st.config.meow = !!action.on;
        st.log.push({ t: Date.now(), msg: `GM ${action.on ? '开启' : '关闭'}了喵式轮抽法` });
        break;
      }
      case 'scramble': {
        try { E.scramble(st); } catch (e) { fail(409, errMsg(e)); }
        break;
      }
      case 'nextRound': {
        try { E.nextRound(st); } catch (e) { fail(400, errMsg(e)); }
        break;
      }
      case 'assignLeftover': {
        try { E.assignLeftover(st, action.mapping || []); } catch (e) { fail(400, errMsg(e)); }
        break;
      }
      case 'watchSeat': {
        // GM 解除/指定某个观战账号的视角：as = null 解除锁定（回到全场总览），as = 座位号 直接指定
        const name = str(action.name, 24);
        const acc = accounts.get(accId(name));
        if (!acc) fail(404, '没有这个观战账号：' + name);
        const locks = room.watchSeats || (room.watchSeats = {});
        if (action.as == null) delete locks[acc.id];
        else {
          const i = +action.as;
          if (!Number.isInteger(i) || i < 0 || i >= st.seats.length) fail(400, '没有这个座位');
          locks[acc.id] = i;
        }
        break;
      }
      default: fail(400, 'GM 不能做这个操作：' + action.type);
    }
  } else {
    if (action.type === 'delete') {
      if (!room.private || who.partner) fail(403, '只有GM能删除房间');
      deleteRoom(room); return { deleted: true };
    }
    const handled = flow.act(room, who, action);
    if (handled) { touchRoom(room); return handled === 'left' ? { deleted: true } : {}; }
    if (action.type === 'setUsurper') {
      if (!teamOpen(room)) fail(409, '当前无法提交篡者卡');
      if (room.partners?.[who.seat] && !who.partner) fail(409, '篡者由队友来带');
      const usurper = cleanUsurper(action.usurper); if (!usurper) fail(400, '篡者卡格式不对');
      bindUsurper(room, who.seat, usurper);
    } else if (who.partner) {
      fail(403, '篡者不能替从者操作');
    } else if (action.type === 'holdDone') {
      E.endHold(st, who.seat);
    } else {
      action = Object.assign({}, action); delete action.hold;
      E.act(st, who.seat, action);
    }
  }
  touchRoom(room);
  return {};
}

// ---------------- 对局 ----------------
function publicPlayers(game) {
  return Object.fromEntries(Object.entries(game.players).map(([group, players]) => [group, players.map(({ name, role }) => ({ name, role }))]));
}

function gameView(game, who) {
  const g = game.state;
  if (who.watch) return {
    id: g.id, name: g.name, phase: g.phase, round: g.round, step: g.step, updatedAt: g.updatedAt,
    groups: g.groups.map(({ id, name, alive }) => ({ id, name, alive })), players: publicPlayers(game),
    log: g.log.filter(e => e.vis === 'all').slice(-24).map(({ text, pub }) => pub ?? text),
  };
  const v = who.gm ? Gm.viewFor(g, null) : Gm.viewFor(g, who.group, who.role);
  v.players = publicPlayers(game);
  v.serverNow = Date.now();
  // 对局观战看的是全场：GM 和玩家都能看到有谁在看
  v.watchers = watchersOf('game:' + game.id).map(({ name }) => ({ name }));
  if (game.solo) v.solo = game.solo;
  const mate = mateOf(game, who); if (mate) v.mate = mate;
  return v;
}
function gameAuth(game, body, roleWanted, readOnly = false) {
  const gm = gmIdentity(body.key);
  if (canHost(gm, game, game.room)) {
    if (body.asGroup) return { gm: false, viaGM: true, group: str(body.asGroup), role: body.asRole === 'u' ? 'u' : 's' };
    return { gm: true, canDelete: canDeleteHosted(gm, game) };
  }
  if (readOnly && body.watch === '1' && !game.private) return { watch: true, acc: needLogin(body.session, '观战') };
  const room = rooms.get(game.room);
  if (room) expireSeats(room);
  const t = body.token != null ? game.tokens[body.token] : null;
  if (!t) fail(403, '你不在这个对局里，请重新加入');
  if (!game.private && game.state.phase === 'lobby') fail(403, '等待 GM 开始对局，请返回轮抓房间');
  if (t.roomToken && room?.tokens[t.roomToken] != null) seatActivity.set(t.roomToken, Date.now());
  const role = t.roles.includes(roleWanted) ? roleWanted : t.roles[0];
  return { gm: false, group: t.group, role, roles: t.roles, token: body.token };
}
function touchGame(game) { game.touched = Date.now(); markDirty('game', game.id); broadcast('game:' + game.id); pumpBots(game); }
function deleteGame(game) { games.delete(game.id); clearTimeout(botTimers.get(game.id)); botTimers.delete(game.id); markDirty('game', game.id); closeAll('game:' + game.id, '对局已结束或被删除'); }

/** 模组不能跳过 */
function needModules(room) {
  const late = flow.missing(room);
  if (late.length) fail(409, `${late.join('、')} 还没定好模组，不能开战`);
}
/** 同组另一位在线的玩家和 TA 管的角色；自己一个人管两边、或队友掉线时是 null */
function mateOf(game, who) {
  if (!who.token) return null;
  for (const s of subs.get('game:' + game.id) || []) {
    const t = s.credential && s.credential !== who.token && game.tokens[s.credential];
    if (t && t.group === who.group && t.roles[0] !== who.roles[0] && t.name !== game.tokens[who.token]?.name) return { name: t.name, role: t.roles[0] };
  }
  return null;
}
/** 这一步动用的是谁：战术风格和秘钥是御主的；整组一起决定的事返回 null */
function actorOf(a) {
  if (a.type === 'useKey' || (a.type === 'respond' && (a.style || a.counter))) return 'u';
  if (a.type === 'attack' && a.source === 'style') return 'u';
  if (a.type === 'submit') return a.action?.kind === 'ability' ? (a.action.unit === 'u' ? 'u' : 's') : null;
  if (a.type === 'respond') return a.take ? null : a.unit || null;
  return ['attack', 'useAbility', 'trigger', 'discardDown', 'draw', 'discard', 'self'].includes(a.type) ? (a.unit === 'u' ? 'u' : 's') : null;
}

function gameAct(game, who, action) {
  if (!action || typeof action.type !== 'string') fail(400, '缺少操作');
  if (action.type === 'delete') {
    if (!who.canDelete && !(game.private && !who.viaGM)) fail(403, '只有对局创建者或管理员能删除对局');
    deleteGame(game); return { deleted: true };
  }
  const mate = mateOf(game, who);
  if (mate && actorOf(action) === mate.role) fail(403, `${mate.role === 'u' ? '御主' : '从者'}由 ${mate.name} 操作，TA 掉线时你才能代劳`);
  const wasLobby = game.state.phase === 'lobby';
  if (wasLobby && who.gm && action.type === 'start' && rooms.has(game.room)) needModules(rooms.get(game.room));
  if (who.gm) Gm.act(game.state, { gm: true }, action);
  else Gm.act(game.state, { group: who.group, role: who.role, by: who.token && accId(game.tokens[who.token].name) }, action);
  styleGame(game); touchGame(game);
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
        if (humans.some(h => Gm.botTouches(g, r, h))) { next = r.type === 'attack' ? 1200 : 950; break; }
        continue;
      }
      if (game.solo && g.phase === 'end') { try { Gm.act(g, { gm: true }, { type: 'advance' }); changed = true; continue; } catch (e) { /* */ } }
      break;
    }
    if (changed) { styleGame(game); markDirty('game', game.id); broadcast('game:' + game.id); }
    if (next != null) pumpBots(game, next);
  }, delay != null ? delay : 350);
  botTimers.set(game.id, timer);
}

function listGames(includePrivate) {
  return [...games.values()].filter(x => includePrivate || !x.private).map(x => ({
    id: x.id, name: x.name, phase: x.state.phase, round: x.state.round,
    host: x.host || null, sharedWithHosts: sharedHostRooms.has(x.room),
    groups: x.state.groups.map(gr => ({ id: gr.id, name: gr.name, alive: gr.alive })), players: publicPlayers(x),
  }));
}
function listRooms() {
  return [...rooms.values()].filter(r => !r.private).map(r => ({
    id: r.id, name: r.name, phase: r.state.phase, mode: roomMode(r), meow: !!r.state.config.meow,
    host: r.host || null, sharedWithHosts: sharedHostRooms.has(r.id),
    game: games.has(r.game) ? r.game : null,
    masters: r.flow ? { n: r.flow.masters.length, open: flow.isOpen(r) } : null,
    gamePhase: games.get(r.game)?.state.phase || null, gameRound: games.get(r.game)?.state.round || 0,
    pendingJoins: Object.values(r.requests || {}).filter(q => q.status === 'pending').length,
    seats: r.state.seats.map((s, i) => ({ name: s.name, bot: s.bot, taken: !!r.taken[i], vacant: r.autoSeats?.[i] === 'vacant' })),
  }));
}

// 入房申请：不再按浏览器历史/账号历史自动匹配座位（会串到别人的视角）。
// 只允许：① 已入座的人用原 token 重连；② 大厅里提交申请，GM 同意后分配一个全新座位。
function joinRoom(room, b, ctx) {
  if (room.private) fail(404, '房间不存在');
  expireSeats(room);
  const st = room.state;
  const browser = browserIdentity(ctx, true), acc = needPlayer(b.session, '入座');
  if (room.flow?.masters.some(m => m.account === acc.id)) fail(409, '你在这个房间里已经是篡者了');
  const tokenSeat = b.token && Object.hasOwn(room.tokens, b.token) ? room.tokens[b.token] : undefined;
  let seat = tokenSeat != null ? tokenSeat : activeSeatOfAccount(room, acc.id);
  if (seat != null) {
    const entry = room.taken[seat];
    if (!entry) fail(403, '座位状态异常，请GM处理');
    if (entry.account && entry.account !== acc.id) fail(403, '这个座位属于其他账号');
    seatActivity.set(entry.token, Date.now());
    return { room: room.id, token: entry.token, name: entry.name, seat, reconnected: true };
  }
  if (st.phase !== 'lobby') fail(409, '房间已开始，不能中途加入；可以观战');
  const name = str(acc.name || b.displayName || b.name, 20).trim();
  if (!name) fail(400, '请填名字');
  room.requests ||= {};
  const now = Date.now();
  for (const [id, r] of Object.entries(room.requests)) {
    if (r.status !== 'pending' && now - (r.decidedAt || r.at || 0) > 10 * 60e3) delete room.requests[id];
  }
  let req = Object.values(room.requests).find(r => r.status === 'pending' && r.account === acc.id);
  if (!req) {
    const pending = Object.values(room.requests).filter(r => r.status === 'pending').length;
    if (pending >= 50) fail(503, '等待 GM 同意的申请太多了，请稍后再试');
    const id = token();
    req = { id, account: acc.id, accountName: acc.name, name, browser, at: now, status: 'pending' };
    room.requests[id] = req;
  } else {
    req.name = name; req.at = now;
  }
  touchRoom(room);
  return { room: room.id, pending: true, request: req.id, name };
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
    witchSlot: c.witchSlot === 'open' || c.witchSlot === 'dark' || c.witchSlot === 'plus' ? c.witchSlot : '',
    plus: !!c.plus,
  })).filter(c => c.id && c.name);
}
// ---- 我的卡（账号里存的幻身卡＋篡者卡，开小对战直接用） ----
const CARD_MAX = 40;
const clampN = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
function cleanServant(sv) {
  if (!sv || typeof sv !== 'object') fail(400, '幻身卡格式不对');
  if (JSON.stringify(sv).length > 150e3) fail(400, '幻身卡太大了');
  const abilities = (Array.isArray(sv.abilities) ? sv.abilities : []).slice(0, 16).filter(a => a && typeof a === 'object').map(a => ({
    name: str(a.name, 80), body: str(a.body, 6000), fx: str(a.fx, 4000), type: ['skill', 'noble', 'class'].includes(a.type) ? a.type : 'skill',
    hr: !!a.hr, character: str(a.character, 80), opt: str(a.opt, 10) })).filter(a => a.name);
  if (!abilities.some(a => a.type !== 'class')) fail(400, '幻身卡里没有能力');
  const at = sv.attrs || {}, tc = sv.tactic || {};
  return { trueName: str(sv.trueName, 40), cls: str(sv.cls, 20), attrs: Object.fromEntries(['str', 'end', 'agi', 'mag', 'luk'].map(k => [k, clampN(at[k], 0, 20)])),
    tactic: Object.fromEntries(['r', 'g', 'b'].map(k => [k, clampN(tc[k], 0, 60)])), abilities };
}
function cardSummary(c) {
  return { id: c.id, name: c.name, cls: c.servant.cls, trueName: c.servant.trueName, hasUsurper: !!c.usurper, usurperName: c.usurper ? str(c.usurper.name || c.usurper.title, 40) : '', at: c.at,
    abilities: c.servant.abilities.filter(a => a.type !== 'class').map(a => ({ name: a.name, type: a.type, body: a.body })), attrs: c.servant.attrs };
}
const MASTER_MAX = 60;
function masterId(id) { if (!/^[a-z0-9]{6,24}$/.test(String(id))) fail(400, '篡者卡编号不对'); return String(id); }
function cleanMaster(u) {
  if (!u || typeof u !== 'object') fail(400, '篡者卡格式不对');
  const obj = x => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
  const nums = x => (Array.isArray(x) ? x : []).slice(0, 20).map(n => clampN(n, 0, 99));
  const at = obj(u.attrs), ch = obj(u.choice);
  return { title: str(u.title, 60), name: str(u.name, 60), arch: str(u.arch, 20),
    attrs: Object.fromEntries(['str', 'end', 'mag', 'act'].map(k => [k, clampN(at[k], 0, 20)])), style: str(u.style, 10),
    choice: Object.fromEntries(['lose', 'any'].filter(k => ch[k]).map(k => [k, str(ch[k], 20)])),
    abil: Object.fromEntries(Object.entries(obj(u.abil)).filter(([k, t]) => /^[a-zA-Z]{2,12}\d{1,2}$/.test(k) && t).slice(0, 60).map(([k, t]) => [k, str(t, 6000)])),
    artRoll: nums(u.artRoll), artPick: nums(u.artPick),
    ...Object.fromEntries(['gender', 'hw', 'align', 'persona', 'story', 'wish'].filter(k => u[k]).map(k => [k, str(u[k], 4000)])) };
}
function myCard(acc, id) { const c = (acc.cards || {})[str(id, 60)]; if (!c) fail(404, '合集里没有这张卡'); return c; }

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

const flow = require('./masterflow')({ fail, str, token, shortId, shuffled, cleanMaster, cleanUsurper, setPartner, bindUsurper, teamOpen, closeCredential, isOnline: seatOnline });

// ---------------- 路由 ----------------
function shuffled(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// 魔女杯：自带完整 91 条池（074-魔女杯·完整91池）：15 个角色×6 + 1 条独立 +1。
// 公开 = 8 个明池角色 48 条 + +1 1 条 = 49 条；暗池 = 7 个角色 42 条，随机分给 7 个座位（每人 1 个角色 6 条）。
// 兼容旧房间的 4包7人 逻辑：没有 witchSlot 标记时走旧分支。
function buildWitchPool(cards) {
  const WITCH_PACK = '074-魔女杯·完整91池';
  const wc = cards.filter(c => c.witchSlot || E.cardPack(c) === WITCH_PACK);
  if (wc.length) {
    if (wc.length !== cards.length) throw new Error('魔女杯完整池混入了其它卡包的卡');
    if (cards.length !== 91) throw new Error(`魔女杯完整池应为 91 条，当前是 ${cards.length} 条`);
    const slotOf = c => c.witchSlot || (c.plus ? 'plus' : c.pool === 'open' ? 'open' : 'dark');
    const publicCardIds = cards.filter(c => slotOf(c) !== 'dark').map(c => c.id);
    const plusCard = cards.find(c => slotOf(c) === 'plus');
    const darkChars = new Map();
    for (const c of cards) {
      if (slotOf(c) !== 'dark') continue;
      const ch = c.character || '?';
      if (!darkChars.has(ch)) darkChars.set(ch, []);
      darkChars.get(ch).push(c.id);
    }
    if (darkChars.size !== 7) throw new Error(`魔女杯完整池应有 7 个暗池角色，当前是 ${darkChars.size} 个`);
    for (const [ch, ids] of darkChars) if (ids.length !== 6) throw new Error(`暗池角色「${ch}」有 ${ids.length} 条，应为 6 条`);
    const assignments = shuffled([...darkChars.keys()]).map((character, seat) => ({ seat, character, pack: WITCH_PACK, cardIds: darkChars.get(character).slice() }));
    return { cards, witch: { mode: 'witch91', pack: WITCH_PACK, publicCardIds, plusCardId: plusCard ? plusCard.id : null, assignments } };
  }
  const groups = new Map();
  for (const c of cards) {
    if (c.location) continue;
    const pack = E.cardPack(c);
    if (!groups.has(pack)) groups.set(pack, []);
    groups.get(pack).push(c);
  }
  const packs = [...groups.keys()];
  if (packs.length !== 4) throw new Error(`魔女杯模式必须正好选 4 个卡包，当前是 ${packs.length} 个`);
  const charsOf = pack => {
    const map = new Map();
    for (const c of groups.get(pack)) {
      const ch = c.character || '?';
      if (!map.has(ch)) map.set(ch, []);
      map.get(ch).push(c);
    }
    return map;
  };
  for (const pack of packs) {
    const cs = charsOf(pack);
    if (cs.size !== 4) throw new Error(`「${pack}」有 ${cs.size} 个角色，不能用于 4 包 7 人魔女杯（必须 4 个角色）`);
    for (const [ch, list] of cs) if (list.length !== 6) throw new Error(`「${pack}」的「${ch}」有 ${list.length} 个技能，标准包应为 6 个`);
  }
  const partialPack = packs[Math.floor(Math.random() * packs.length)];
  const partialChars = [...charsOf(partialPack).keys()];
  const teaserChar = partialChars[Math.floor(Math.random() * partialChars.length)];
  const teaserCards = charsOf(partialPack).get(teaserChar);
  const teaser = teaserCards[Math.floor(Math.random() * teaserCards.length)];
  const removed = teaserCards.filter(c => c.id !== teaser.id).map(c => c.id);
  const partialDarkChars = partialChars.filter(ch => ch !== teaserChar);

  const fullPacks = packs.filter(p => p !== partialPack);
  const openPacks = shuffled(fullPacks).slice(0, 2);
  const darkPack = fullPacks.find(p => !openPacks.includes(p));

  const openCards = openPacks.flatMap(p => groups.get(p)).map(c => c.id);
  const publicCardIds = openCards.concat([teaser.id]);
  const darkCharacters = [...charsOf(darkPack).keys()].map(ch => ({ pack: darkPack, character: ch }))
    .concat(partialDarkChars.map(ch => ({ pack: partialPack, character: ch })));
  const assignments = shuffled(darkCharacters).map((x, seat) => ({
    seat,
    character: x.character,
    pack: x.pack,
    cardIds: charsOf(x.pack).get(x.character).map(c => c.id),
  }));

  return {
    cards: cards.filter(c => !removed.includes(c.id)),
    witch: {
      mode: 'witch4x7',
      packs: packs.map(pack => ({
        pack,
        role: pack === partialPack ? 'partial' : openPacks.includes(pack) ? 'open' : 'dark',
        characters: [...charsOf(pack).keys()],
      })),
      openPacks,
      darkPack,
      partial: { pack: partialPack, character: teaserChar, publicCardId: teaser.id, removed },
      publicCardIds,
      assignments,
    },
  };
}

const routes = {
  'GET /api/health': () => ({ ok: true, uptime: Math.round(process.uptime()), rooms: rooms.size, games: games.size, store: store.type, clients: [...subs.values()].reduce((a, s) => a + s.size, 0) }),
  'GET /api/info': (q, ctx) => {
    browserIdentity(ctx, true);
    return { online: true, rooms: listRooms(), resume: null, serverNow: Date.now() };
  },

  'POST /api/feedback': (b, ctx) => {
    const text = str(b.text, 2000).trim();
    if (text.length < 2) fail(400, '先写一下遇到了什么问题');
    const image = typeof b.image === 'string' ? b.image : '';
    if (image && (image.length > FEEDBACK.image || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(image))) fail(400, '截图太大或格式不对，换一张试试');
    const save = typeof b.save === 'string' && b.save.length <= FEEDBACK.save && /^[A-Za-z0-9+/]+=*$/.test(b.save) ? b.save : '';
    checkFeedbackRate(ctx.ip);
    const from = b.where && typeof b.where === 'object' ? b.where : {};
    const where = {};
    for (const k of ['page', 'mode', 'game', 'room', 'map', 'round', 'phase', 'role', 'version', 'screen', 'browser']) if (from[k] != null && from[k] !== '') where[k] = str(from[k], k === 'browser' ? 240 : 60);
    const acc = accountOf(b.session);
    const doc = {
      id: shortId('F'), at: Date.now(), done: false, text, name: acc ? acc.name : str(b.name, 20).trim(), account: !!acc, where,
      errors: Array.isArray(from.errors) ? from.errors.slice(-8).map(e => str(e, 240)) : [],
      image, save: save || feedbackSnapshot(where),
    };
    store.put('feedback', doc.id, doc);
    feedback.set(doc.id, feedbackMeta(doc));
    // 条数或总大小满了，先丢处理过的，再丢最早的
    const full = () => feedback.size > FEEDBACK.keep || [...feedback.values()].reduce((n, x) => n + x.size, 0) > FEEDBACK.total;
    while (full()) dropFeedback([...feedback.values()].sort((x, y) => (y.done - x.done) || (x.at - y.at))[0].id);
    return { ok: true, id: doc.id };
  },
  'POST /api/feedback/list': (b) => {
    needFeedback({ key: b.key });
    return { items: [...feedback.values()].reverse().sort((x, y) => y.at - x.at) };
  },
  'POST /api/feedback/open': (b) => {
    const { image = '', save = '' } = store.get('feedback', needFeedback({ key: b.key, id: str(b.id, 20) }).id) || {};
    return { image, save };
  },
  'POST /api/feedback/done': (b) => {
    const item = needFeedback({ key: b.key, id: str(b.id, 20) });
    item.done = !!b.done;
    store.put('feedback', item.id, { ...store.get('feedback', item.id), done: item.done });
    return { ok: true };
  },
  'POST /api/feedback/delete': (b) => {
    dropFeedback(needFeedback({ key: b.key, id: str(b.id, 20) }).id);
    return { ok: true };
  },

  'POST /api/gm/login': (b, ctx) => {
    checkLoginRate(ctx.ip);
    const name = str(b.name, 24).trim().toLowerCase();
    if (!name && isGM(b.key)) return { ok: true, gm: { role: 'admin' } };
    if (name) {
      const host = hostAccounts.get(name);
      const got = pwHash(str(b.key, 72), host?.salt || 'x'.repeat(32));
      if (host && crypto.timingSafeEqual(got, Buffer.from(host.hash, 'hex'))) {
        return { ok: true, gm: { role: 'host', name }, key: newHostKey(name, host) };
      }
    }
    noteLoginFail(ctx.ip); fail(403, 'GM 账号或密码不对');
  },
  'POST /api/gm/me': (b) => {
    const gm = gmIdentity(b.key); if (!gm) fail(403, 'GM 登录已失效，请重新登录');
    return { gm };
  },
  'GET /api/library': (q, ctx) => { if (!gmIdentity(q.key)) { noteLoginFail(ctx.ip); fail(403, '请先登录 GM'); } return library; },
  'POST /api/library': (b) => {
    if (gmIdentity(b.key)?.role !== 'admin') fail(403, '需要GM权限');
    if (!b.library || typeof b.library.cards !== 'object') fail(400, '素材库格式不对');
    library = { version: Math.max(+b.library.version || 0, seed.version || 0), packFiles: cleanPackFiles(b.library.packFiles), packs: Array.isArray(b.library.packs) ? b.library.packs.map(x => str(x, 40)).filter(Boolean).slice(0, 120) : [], cards: {} };
    for (const c of cleanCards(Object.values(b.library.cards))) library.cards[c.id] = c;
    markDirty('library', 'main');
    return { ok: true, count: Object.keys(library.cards).length };
  },

  'POST /api/library/pack': (b) => {
    if (gmIdentity(b.key)?.role !== 'admin') fail(403, '需要GM权限');
    return saveCardPack(b);
  },
  'POST /api/library/pack/delete': (b) => {
    if (gmIdentity(b.key)?.role !== 'admin') fail(403, '需要GM权限');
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
    const gm = b.kind === 'gm'; // 建 GM 账号要主持人密钥，否则谁都能给自己开权限
    if (gm) { checkLoginRate(ctx.ip); if (!isGM(b.gmKey)) { noteLoginFail(ctx.ip); fail(403, '主持人密钥不对，没有注册成功'); } }
    const id = accId(name);
    if (accounts.has(id)) fail(409, '这个账号名已经被注册了');
    if (accounts.size >= 5000) fail(503, '账号数量已满，请联系GM');
    const salt = crypto.randomBytes(16).toString('hex');
    const acc = { id, name, salt, hash: pwHash(pw, salt).toString('hex'), createdAt: Date.now(), sessions: [], rooms: {}, games: {}, ...(gm ? { gm: true } : {}) };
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
    if (b.kind === 'gm' && !acc.gm) fail(403, '这是普通账号，不能主持。请点上面的「登录」');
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

  // --- 我的卡 ---
  'POST /api/account/cards': (b) => {
    const acc = needAccount(b.session);
    return { cards: Object.values(acc.cards || {}).sort((x, y) => y.at - x.at).map(cardSummary) };
  },
  // 存一张卡：key 相同（同一个房间的同一个座位）就更新那一张；只带篡者卡时补到已存的那张上
  'POST /api/account/cards/save': (b) => {
    const acc = needAccount(b.session); acc.cards = acc.cards || {};
    const key = str(b.key, 60) || shortId('C');
    const old = acc.cards[key];
    if (!b.servant && !old) fail(400, '先完成幻身建卡');
    const servant = b.servant ? cleanServant(b.servant) : old.servant;
    const usurper = b.usurper ? cleanUsurper(b.usurper) : old ? old.usurper : null;
    if (!old && Object.keys(acc.cards).length >= CARD_MAX) fail(409, `合集最多存 ${CARD_MAX} 张卡，先删掉几张`);
    const name = str(b.name, 30) || (old && old.name) || [servant.trueName.replace(/[（(][^（）()]*[）)]\s*$/, ''), servant.cls].filter(Boolean).join(' · ').slice(0, 30) || '未命名'; // 默认名：真名（去掉括号里的出处）· 职阶
    acc.cards[key] = { id: key, name, servant, usurper, at: Date.now(), src: old ? old.src : str(b.src, 40) };
    markDirty('account', acc.id);
    return { card: cardSummary(acc.cards[key]) };
  },
  'POST /api/account/cards/rename': (b) => {
    const acc = needAccount(b.session); const c = myCard(acc, b.id);
    c.name = str(b.name, 30).trim() || c.name; markDirty('account', acc.id);
    return { card: cardSummary(c) };
  },
  'POST /api/account/cards/delete': (b) => {
    const acc = needAccount(b.session); myCard(acc, b.id);
    delete acc.cards[str(b.id, 60)]; markDirty('account', acc.id);
    return { ok: true };
  },
  // --- 个人风格 --- 两张六维图。单人局在玩家自己的浏览器里打，计数由页面带上来
  'POST /api/account/style': (b) => {
    const acc = needAccount(b.session);
    for (const [kind, clean] of [['b', Style.cleanBattle], ['d', Style.cleanDraft]])
      for (const x of (Array.isArray(b[kind]) ? b[kind] : []).slice(0, 20)) if (Array.isArray(x) && /^[\w-]{4,40}$/.test(x[0])) styleAdd(acc.id, kind, 'L-' + x[0], clean(x[1]));
    return styleView(acc.id);
  },
  // GM 看所有账号的，打得多的排前面
  'POST /api/account/styles': (b) => {
    if (gmIdentity(b.key)?.role !== 'admin') fail(403, '需要GM权限');
    const base = styleBase(), games = x => x.battle.n + x.draft.n;
    const people = [...accounts.values()].filter(a => styles.has(a.id)).map(a => ({ name: a.name, ...styleView(a.id, base) })).sort((x, y) => games(y) - games(x) || x.name.localeCompare(y.name, 'zh'));
    return { people, rest: accounts.size - people.length };
  },
  // --- 御主卡 --- 建卡的草稿原样存着，每台设备只交自己改过、删过的，回信是账号里最新的一叠
  'POST /api/account/masters': (b) => {
    const acc = needAccount(b.session), had = acc.masters || {}, left = [];
    const save = (Array.isArray(b.save) ? b.save : []).slice(0, 200).map(c => ({ id: masterId(c && c.id), u: cleanMaster(c && c.u) }));
    const remove = (Array.isArray(b.remove) ? b.remove : []).slice(0, 200).map(String).filter(id => Object.hasOwn(had, id));
    if (save.length || remove.length) {
      const next = { ...had };
      for (const id of remove) delete next[id];
      for (const { id, u } of save) {
        if (!Object.hasOwn(next, id) && Object.keys(next).length >= MASTER_MAX) left.push(id);
        else next[id] = { id, u, at: Date.now() };
      }
      acc.masters = next; markDirty('account', acc.id);
    }
    return { cards: Object.values(acc.masters || {}).map(({ id, u }) => ({ id, u })), left };
  },
  // --- GM 写过的模组 --- 发给御主时存一份，下一局能直接拿来用；内容一样的只留一份，最新的在前
  'POST /api/account/modules': (b) => {
    const acc = needAccount(b.session), had = acc.modules || [];
    const save = (Array.isArray(b.save) ? b.save : []).slice(0, 8).map(flow.cleanModule).filter(m => m.name && Object.keys(m.edits).length);
    const remove = (Array.isArray(b.remove) ? b.remove : []).slice(0, 200).map(String);
    if (save.length || remove.length) {
      const same = m => JSON.stringify([m.name, Object.entries(m.edits).sort()]);
      const fresh = new Set(save.map(same)), ids = new Set(save.map(m => m.id));
      acc.modules = save.concat(had.filter(m => !remove.includes(m.id) && !ids.has(m.id) && !fresh.has(same(m)))).slice(0, 100);
      markDirty('account', acc.id);
    }
    return { modules: acc.modules || [] };
  },
  // 小对战：自己的一张卡对合集里选的几张（AI 操作），场上能力和地点大奖从素材库里随机
  'POST /api/quick/game': (b, ctx) => {
    const acc = needAccount(b.session);
    checkCreateRate(ctx.ip); capCheck(games, LIMITS.games);
    const mine = myCard(acc, b.mine);
    const foes = (Array.isArray(b.foes) ? b.foes : []).slice(0, 6).map(id => myCard(acc, id));
    if (!foes.length) fail(400, '至少选一张卡当对手');
    const mode = ['su', 's', 'u'].includes(b.mode) ? b.mode : 'su';
    const mapId = Gm.MAPS[b.mapId] ? b.mapId : 'chains';
    const locs = shuffled(Gm.MAPS[mapId].nodes.map(n => n.id));
    const defUs = i => ({ name: '篡者', attrs: { str: 1, end: 1, mag: 1, act: 2 }, style: ['r', 'g', 'b'][i % 3] });
    const groups = [mine].concat(foes).map((c, i) => ({ name: (i ? 'AI·' : '') + c.name, start: locs[i % locs.length],
      servant: clone(c.servant), usurper: c.usurper ? clone(c.usurper) : defUs(i) }));
    const libCards = Object.values(library.cards || {});
    const item = c => ({ name: c.name, body: c.body, fx: c.fx || '', type: c.type, hr: c.hr, character: c.character });
    const pool = shuffled(libCards.filter(c => !c.location)).slice(0, 40).map(item);
    const prizes = libCards.filter(c => c.location).map(c => ({ ...item(c), location: c.location }));
    const g = Gm.newGame({ id: shortId('G'), name: '小对战', mapId, groups, prizes, pool });
    if (['off', 'auto', 'strict'].includes(b.chainMode)) g.chainMode = b.chainMode;
    g.groups.forEach((x, i) => { x.bot = i === 0 ? { s: !mode.includes('s'), u: !mode.includes('u') } : { s: true, u: true }; });
    g.solo = { group: 'g0', roles: mode.split('') };
    Gm.act(g, { gm: true }, { type: 'start' });
    const t = token();
    const game = { id: g.id, name: g.name, private: true, owner: t, state: g, tokens: { [t]: { group: 'g0', roles: g.solo.roles, name: acc.name } }, players: { g0: g.solo.roles.map(r => ({ name: acc.name, role: r })) }, solo: g.solo, createdAt: Date.now() };
    games.set(game.id, game); touchGame(game);
    accRemember(acc, 'games', game.id, { token: t, group: 'g0', role: g.solo.roles[0] });
    return { id: game.id, token: t, group: 'g0', roles: g.solo.roles };
  },

  // --- 轮抓房间 ---
  'POST /api/room/create': (b, ctx) => {
    const gm = gmIdentity(b.key); if (!gm) fail(403, '请先登录 GM');
    if (gm.role === 'host') checkCreateRate(ctx.ip);
    capCheck(rooms, LIMITS.rooms);
    let cards = (b.cardIds || []).map(id => library.cards[id]).filter(Boolean);
    if (!cards.length) fail(400, '服务器素材库里找不到这些卡，请GM先登录同步素材库');
    const config = Object.assign({}, b.config, { draftOnly: b.mode === 'draft', timer: 0, autoAI: !(b.config && b.config.autoAI === false), meow: b.config?.meow === true });
    let seats = (b.seats || []).map(s => ({ name: str(s.name, 20), bot: !!s.bot }));
    let witch = null;
    if (config.witch) {
      try { const prep = buildWitchPool(cards); cards = prep.cards; witch = prep.witch; } catch (e) { fail(400, e.message); }
      config.seats = 7;
      while (seats.length < 7) seats.push({ name: '空位' + (seats.length + 1), bot: false });
      seats = seats.slice(0, 7);
    }
    const st = E.newDraft({ cards, config, seatsInit: seats, witch });
    (b.seats || []).forEach((s, i) => { if (st.seats[i] && s.style) st.seats[i].style = str(s.style, 20); });
    const id = shortId('R');
    const room = { id, name: str(b.name, 40) || ('房间 ' + id), private: false, owner: null, host: gm.name || null, state: st, taken: {}, tokens: {}, createdAt: Date.now() };
    if (b.flow === true && !config.draftOnly) room.flow = flow.create();
    rooms.set(id, room); touchRoom(room);
    return { id };
  },
  'POST /api/room/join': (b, ctx) => {
    const room = rooms.get(b.room); if (!room) fail(404, '房间不存在');
    return joinRoom(room, b, ctx);
  },
  // 以篡者身份进房间：不占轮抓座位，交的卡由 GM 审
  'POST /api/room/master': (b) => {
    const acc = needPlayer(b.session, '入座');
    const room = rooms.get(b.room); if (!room || room.private) fail(404, '房间不存在');
    if (activeSeatOfAccount(room, acc.id) != null) fail(409, '你在这个房间里已经是从者了');
    const m = flow.join(room, acc);
    accRemember(acc, 'rooms', room.id, { token: m.token, seat: null });
    touchRoom(room);
    return { room: room.id, token: m.token };
  },
  'POST /api/room/join/status': (b) => {
    const room = rooms.get(b.room); if (!room) fail(410, '房间不存在或已被删除');
    const acc = needLogin(b.session, '入房');
    const req = room.requests?.[b.request];
    if (!req || req.account !== acc.id) fail(404, '入房申请不存在或已过期');
    if (req.status === 'approved') return { approved: true, room: room.id, token: req.token, seat: req.seat, name: req.name };
    if (req.status === 'rejected') return { rejected: true, reason: req.reason || 'GM 拒绝了入房申请' };
    return { pending: true, request: req.id };
  },
  'POST /api/room/join/cancel': (b) => {
    const room = rooms.get(b.room); if (!room) return { ok: true };
    const acc = needLogin(b.session, '取消申请');
    const req = room.requests?.[b.request];
    if (req && req.account === acc.id && req.status === 'pending') { delete room.requests[b.request]; touchRoom(room); }
    return { ok: true };
  },
  'POST /api/room/resume': () => {
    fail(410, '已关闭中途退出与恢复入座功能；当前座位请直接从房间大厅继续，房间开始后不能重新加入');
  },
  'POST /api/room/presence': (b) => {
    const room = rooms.get(b.room); if (!room) fail(410, '房间不存在或已被删除');
    roomAuth(room, b);
    return { ok: true };
  },
  'POST /api/room/leave': () => {
    fail(403, '已关闭中途退出房间功能；返回大厅不会释放座位，需要换人或离座请让 GM 处理');
  },
  'POST /api/room/act': (b) => {
    const room = rooms.get(b.room); if (!room) fail(410, '房间不存在或已被删除');
    const who = roomAuth(room, b);
    const r = roomAct(room, who, b.action);
    if (r.deleted) return { ok: true, deleted: true };
    return { ok: true, view: roomView(room, roomAuth(room, b)) };
  },
  // 观战的人给正在看的那一家这一抓打分（从夯到拉），玩家屏幕上会弹出大字
  'POST /api/room/rate': (b) => {
    const room = rooms.get(b.room); if (!room) fail(410, '房间不存在或已被删除');
    const who = roomAuth(room, b, true);
    if (!who.watch || who.seat == null) fail(403, '先选定要看的那一家才能评价');
    if (room.state.config.rateWindow === false) fail(409, 'GM 关闭了观战评价');
    try { E.rateSeat(room.state, who.seat, str(b.tier, 8), who.acc.name); } catch (e) { fail(409, errMsg(e)); }
    touchRoom(room);
    return { ok: true, view: roomView(room, who) };
  },
  'POST /api/draft/upload': (b, ctx) => {
    checkUploadRate(ctx.ip);
    const d = b.data;
    if (!d || typeof d !== 'object' || !Array.isArray(d.picks) || !Array.isArray(d.seats)) fail(400, '数据格式不对');
    if (typeof d.sampleId !== 'string' || !/^[A-Za-z0-9_-]{4,40}$/.test(d.sampleId)) fail(400, '数据编号不对');
    if (d.picks.length > 3000 || JSON.stringify(d).length > 4e6) fail(413, '数据太大');
    const acc = accountOf(b.session), browser = browserIdentity(ctx, true);
    const uploader = acc ? playerTag(acc.id) : browser ? 'b' + browser.slice(0, 15) : null;
    // 单人局里真人坐 1 号位：标上上传者的匿名编号，其他座位是 AI
    const seats = d.seats.slice(0, 12).map((s, i) => Object.assign({}, s, { player: i === 0 && !s.bot ? uploader : null }));
    store.put('draftCapture', 'S-' + d.sampleId, Object.assign({}, d, { seats, mode: 'solo-local', uploader, receivedAt: new Date().toISOString() }));
    try { styleDraft('S-' + d.sampleId, { ...d, seats }); } catch (e) { /* 样本不完整，算不了就算了 */ }
    return { ok: true };
  },
  // 管理员：下载全部轮抓数据集（房间 + 本机单人上传 + 还在进行中的房间）
  'POST /api/draft/dataset': (b) => {
    if (gmIdentity(b.key)?.role !== 'admin') fail(403, '只有管理员可以下载轮抓数据集');
    const saved = store.all('draftCapture').map(r => Object.assign({ storeId: r.id }, r.data));
    const live = [...rooms.values()].filter(r => r.state.draftCapture && r.state.phase !== 'lobby' && !store.get('draftCapture', r.id))
      .map(r => Object.assign({ storeId: r.id, inProgress: true }, draftCaptureExport(r.state)));
    return { exportedAt: new Date().toISOString(), count: saved.length + live.length, samples: saved.concat(live) };
  },
  'POST /api/room/draft-capture': (b) => {
    if (gmIdentity(b.key)?.role !== 'admin') fail(403, '只有 GM 可以下载轮抓样本');
    if (typeof b.room !== 'string' || !/^[A-Z2-9]{6,7}$/.test(b.room)) fail(400, '房间号无效');
    const state = rooms.get(b.room)?.state;
    // 轮抓结束后用当时存下的那份（之后改座位不影响）；还在进行中就现算
    const room = rooms.get(b.room);
    const data = store.get('draftCapture', b.room) || (state && state.draftCapture && draftCaptureExport(state));
    if (!data) fail(404, '该房间没有开启样本采集');
    return data;
  },
  'GET /api/room/state': (q) => {
    const room = rooms.get(q.room); if (!room) fail(410, '房间不存在或已被删除');
    const who = roomAuth(room, q, true);
    return roomView(room, who);
  },
  'SSE /api/room/events': (q, ctx) => {
    const room = rooms.get(q.room); if (!room) fail(410, '房间不存在或已被删除');
    const who = roomAuth(room, q, true);
    const meta = who.watch ? { watch: true, as: who.seat, acc: who.acc.id, name: who.acc.name } : null;
    subscribe('room:' + room.id, ctx.req, ctx.res, () => {
      if (!rooms.has(room.id)) return null;
      // 篡者抓到信物后就有了座位，每次推送都重新认
      if (!meta) { try { return roomView(room, who.master ? roomAuth(room, q, true) : who); } catch (e) { return null; } }
      // 观战者的座位存在房间上：GM 解除/指定视角后，下一次推送就按新记录算，顺便刷新人名单里的「在看几号」
      let w2;
      try { w2 = roomAuth(room, q, true); } catch (e) { return null; }
      meta.as = w2.watch ? w2.seat : null;
      return roomView(room, w2);
    }, q.token, meta);
  },

  // --- 单人：轮抓和对局都在服务器上跑，AI 也在服务器上 ---
  'POST /api/solo/draft': (b, ctx) => {
    checkCreateRate(ctx.ip); capCheck(rooms, LIMITS.rooms);
    const cards = cleanCards(b.cards);
    const seats = (b.seats || []).map((s, i) => ({ name: str(s.name, 20) || ('座位' + (i + 1)), bot: i !== 0 }));
    const st = E.newDraft({ cards, config: { ...b.config, meow: false }, seatsInit: seats }); // 单人没有 GM，没人点「开始扰动」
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
    if (d.config.draftOnly) fail(409, '本局只进行轮抓');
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
    if (b.start && !Gm.MAPS[mapId].nodes.some(n => n.id === b.start)) fail(400, '这张地图上没有这个落点');
    const g = Gm.newGame({ id: shortId('G'), name: '单人对战', mapId, groups: used, prizes, pool: pool.concat(order.slice(n).flatMap(x => x.servant.abilities.filter(a => a.type !== 'class'))) });
    if (['off', 'auto', 'strict'].includes(b.chainMode)) g.chainMode = b.chainMode;
    g.groups.forEach((x, i) => { x.bot = i === 0 ? { s: !mode.includes('s'), u: !mode.includes('u') } : { s: true, u: true }; });
    g.solo = { group: 'g0', roles: mode.split('') };
    if (Gm.placeStarts) Gm.placeStarts(g, b.start || null);
    Gm.act(g, { gm: true }, { type: 'start' });
    const t = token(); const name = d.seats[seat].name;
    const game = { id: g.id, name: g.name, private: true, owner: t, state: g, tokens: { [t]: { group: 'g0', roles: g.solo.roles, name } }, players: { g0: g.solo.roles.map(r => ({ name, role: r })) }, solo: g.solo, createdAt: Date.now() };
    games.set(game.id, game); touchGame(game);
    accRemember(accountOf(b.session), 'games', game.id, { token: t, group: 'g0', role: g.solo.roles[0] });
    return { id: game.id, token: t, group: 'g0', roles: g.solo.roles };
  },

  // --- 联机对局 ---
  'GET /api/game/list': () => ({ games: listGames(false) }),
  'POST /api/game/create': (b, ctx) => {
    const room = rooms.get(b.fromRoom); if (!room) fail(404, '轮抓房间不存在');
    const gm = gmIdentity(b.key); if (!canHost(gm, room)) fail(403, '只有此房间的主持人或管理员可以开对局');
    if (gm.role === 'host') checkCreateRate(ctx.ip);
    capCheck(games, LIMITS.games);
    if (roomMode(room) === 'draft') fail(409, '仅轮抓的房间不能创建对局');
    const d = room.state;
    if (!['building', 'done'].includes(d.phase)) fail(400, '这个房间还没完成建卡');
    needModules(room);
    if (room.game && games.has(room.game) && !b.again) fail(409, '这个房间已经开了对局：' + room.game);
    const { groups, pool, prizes } = Gm.groupsFromDraft(d, d.seats.map((_, i) => room.usurpers?.[i] || null), crypto.randomInt(1e6));
    const botSeats = d.seats.filter(s => s.kept).map(s => s.bot);
    const mapId = typeof b.mapId === 'string' && Object.hasOwn(Gm.MAPS, b.mapId) ? b.mapId : 'chains';
    const g = Gm.newGame({ id: shortId('G'), name: str(b.name, 40) || '时缝之战', mapId, groups, pool, prizes });
    if (['off', 'auto', 'strict'].includes(b.chainMode)) g.chainMode = b.chainMode;
    g.groups.forEach((x, i) => { if (botSeats[i]) x.bot = { s: true, u: true }; }); // 轮抓时的AI座位，对局里也由AI操作
    const game = { id: g.id, name: g.name, private: false, owner: null, host: room.host || null, room: room.id, state: g, tokens: {}, players: {}, solo: null, createdAt: Date.now() };
    // 房间里入座的人自动分到自己抓的那一组（幻身和篡者都能操作；队友可以之后用「加入对局」接手其中一个角色）
    const keptSeats = d.seats.map((s, i) => i).filter(i => d.seats[i].kept);
    room.gameSeats = {}; room.gameGroups = {};
    room.game = game.id;
    games.set(game.id, game);
    keptSeats.forEach((seat, gi) => {
      const tk = room.taken[seat]; const grp = g.groups[gi];
      if (!grp) return;
      room.gameGroups[seat] = grp.id;
      syncGameSeat(room, seat, tk);
    });
    touchGame(game); touchRoom(room);
    return { id: game.id };
  },
  'POST /api/game/join': (b) => {
    const game = games.get(b.game); if (!game || game.private) fail(404, '对局不存在');
    if (game.state.phase === 'lobby') fail(409, '等待 GM 开始对局');
    const grp = game.state.groups.find(x => x.id === b.group); if (!grp) fail(400, '没有这个组');
    const role = b.role === 'u' ? 'u' : 's';
    const acc = needPlayer(b.session, '加入对局');
    const name = acc.name;
    const t = token();
    game.tokens[t] = { group: grp.id, roles: [role, role === 's' ? 'u' : 's'], name }; // 自己的角色在前；队友掉线时能代为操作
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
    return gameView(game, gameAuth(game, q, q.role, true));
  },
  'SSE /api/game/events': (q, ctx) => {
    const game = games.get(q.game); if (!game) fail(410, '对局不存在或已结束');
    const who = gameAuth(game, q, q.role, true);
    const meta = who.watch ? { watch: true, as: null, acc: who.acc.id, name: who.acc.name } : null;
    subscribe('game:' + game.id, ctx.req, ctx.res, () => games.has(game.id) ? gameView(game, who) : null, q.token, meta);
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
function servePage(req, res, page) {
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'ETag': page.etag, 'X-Content-Type-Options': 'nosniff', 'Vary': 'Accept-Encoding' };
  if (req.headers['if-none-match'] === page.etag) { res.writeHead(304, headers); return res.end(); }
  const ae = req.headers['accept-encoding'] || '';
  if (page.br && /\bbr\b/.test(ae)) { headers['Content-Encoding'] = 'br'; res.writeHead(200, headers); return res.end(req.method === 'HEAD' ? undefined : page.br); }
  if (/\bgzip\b/.test(ae)) { headers['Content-Encoding'] = 'gzip'; res.writeHead(200, headers); return res.end(req.method === 'HEAD' ? undefined : page.gz); }
  res.writeHead(200, headers); res.end(req.method === 'HEAD' ? undefined : page.raw);
}
function serveIndex(req, res) { return servePage(req, res, DIST_INDEX || INDEX); }
function serveLegacy(req, res) { return servePage(req, res, INDEX); }
function serveReview(req, res) { return servePage(req, res, REVIEW); }
function serveDeduce(req, res) { return servePage(req, res, DEDUCE); }
function serveTutorial(req, res) { return servePage(req, res, TUTORIAL); }

// 静态文件通用加载（只认白名单扩展名，防路径穿越）
const STATIC_TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const ENGINE_DIR = path.join(path.dirname(CFG.index), 'engine');
const APP_ASSETS_DIR = path.join(DIST_DIR, 'app-assets');
const COMPRESSIBLE = new Set(['application/javascript', 'text/css', 'application/json', 'image/svg+xml', 'model/gltf+json']);
const staticCache = new Map();

function loadStatic(full, type) {
  const { mtimeMs, size } = fs.statSync(full);
  const cached = staticCache.get(full);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached;

  const raw = fs.readFileSync(full);
  const compressible = COMPRESSIBLE.has(type.split(';')[0]);
  const etag = '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) + '"';
  const file = { mtimeMs, size, type, raw, gz: null, br: null, etag, compressible };
  if (compressible && raw.length > 1024) {
    file.etag = 'W/' + etag; // 不同编码共用同一份内容的弱校验符
    file.gz = zlib.gzipSync(raw, { level: 6 });
    // 首次访问才开始压缩。回调只更新当前版本，文件替换后不会覆盖新缓存。
    zlib.brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }, (err, buf) => {
      if (!err) file.br = buf;
    });
  }
  staticCache.set(full, file);
  return file;
}

function staticEncoding(header, file) {
  if (!header || !file.gz) return null;
  const weights = new Map();
  for (const token of header.toLowerCase().split(',')) {
    const [name, q = '1'] = token.trim().split(/\s*;\s*q\s*=\s*/);
    weights.set(name, Number(q));
  }
  const wildcard = weights.get('*') ?? 0;
  const br = file.br ? (weights.get('br') ?? wildcard) : 0;
  const gzip = weights.get('gzip') ?? wildcard;
  if ((weights.get('identity') ?? 0) > Math.max(br, gzip)) return null;
  if (br > 0 && br >= gzip) return 'br';
  return gzip > 0 ? 'gzip' : null;
}

function serveStatic(req, res, full, type, cacheControl) {
  let file;
  try { file = loadStatic(full, type); }
  catch (e) { staticCache.delete(full); res.writeHead(404); return res.end(); }
  const headers = { 'Content-Type': file.type, 'Cache-Control': cacheControl, 'ETag': file.etag, 'X-Content-Type-Options': 'nosniff' };
  if (file.compressible) headers.Vary = 'Accept-Encoding';
  const tags = req.headers['if-none-match'];
  if (tags && tags.split(',').some(t => t.trim() === '*' || t.trim().replace(/^W\//, '') === file.etag.replace(/^W\//, ''))) {
    res.writeHead(304, headers); return res.end();
  }
  const encoding = staticEncoding(req.headers['accept-encoding'], file);
  const body = encoding === 'br' ? file.br : encoding === 'gzip' ? file.gz : file.raw;
  if (encoding) headers['Content-Encoding'] = encoding;
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function serveSafeDir(req, res, baseDir, relUrl, cacheControl) {
  let clean; try { clean = decodeURIComponent(relUrl); } catch (e) { clean = relUrl; }
  const normalized = path.normalize(clean).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
  const full = path.resolve(baseDir, normalized);
  if (!full.startsWith(path.resolve(baseDir) + path.sep)) { res.writeHead(403); return res.end(); }
  const type = STATIC_TYPES[path.extname(full).toLowerCase()];
  if (!type) { res.writeHead(404); return res.end(); }
  return serveStatic(req, res, full, type, cacheControl);
}

// 静态素材（地图底图、职阶图标）：启动时只登记路径，按需读取并缓存内容。
const ASSET_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
const ASSETS = new Map();
(function loadAssets(dir, rel) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const d of list) {
    const full = path.join(dir, d.name), r = rel + '/' + d.name;
    if (d.isDirectory()) loadAssets(full, r);
    else if (d.isFile()) {
      const type = ASSET_TYPES[path.extname(d.name).toLowerCase()];
      if (type) ASSETS.set(r, { full, type });
    }
  }
})(path.join(path.dirname(CFG.index), 'assets'), '/assets');
function serveAsset(req, res, p) {
  let key; try { key = decodeURIComponent(p); } catch (e) { key = p; }
  const a = ASSETS.get(key);
  if (!a) { res.writeHead(404); return res.end(); }
  return serveStatic(req, res, a.full, a.type, 'public, max-age=86400');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if ((req.method === 'GET' || req.method === 'HEAD') && (p === '/' || p === '/index.html')) return serveIndex(req, res);
    if ((req.method === 'GET' || req.method === 'HEAD') && (p === '/legacy' || p === '/legacy.html')) return serveLegacy(req, res);
    if ((req.method === 'GET' || req.method === 'HEAD') && (p === '/review' || p === '/review.html')) return serveReview(req, res);
    if ((req.method === 'GET' || req.method === 'HEAD') && (p === '/deduce' || p === '/deduce.html')) return serveDeduce(req, res);
    if ((req.method === 'GET' || req.method === 'HEAD') && (p === '/tutorial' || p === '/tutorial.html')) return serveTutorial(req, res);
    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/app-assets/')) return serveSafeDir(req, res, APP_ASSETS_DIR, p.slice('/app-assets/'.length), 'public, max-age=31536000, immutable');
    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/engine/')) return serveSafeDir(req, res, ENGINE_DIR, p.slice('/engine/'.length), 'no-cache');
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
  for (const key of subs.keys()) for (const sub of subs.get(key)) { sseEnd(sub.res); }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', e => { console.error('未捕获的错误', e); flush(); });
process.on('unhandledRejection', e => { console.error('未处理的 Promise 错误', e); });
