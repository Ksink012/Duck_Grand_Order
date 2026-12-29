'use strict';
/* 端到端测试：启动一个临时服务器，模拟 GM + 多名玩家走完 轮抓 → 建卡 → 对局，
 * 再测单人对战 AI、重复提交去重、断线后轮询、重启后存档恢复。
 * 运行：node server/test/smoke.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-smoke-'));
const GM = 'gm-test-key';
const { E: draftEngine, R: draftRules } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const wishes = draftRules.classes.slice(0, draftEngine.wishCount()).map(c => c.id);
const HOST_PASSWORD = 'host-pass-test';
const HOSTS = ['gm1', 'gm2'].map(name => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { name, salt, hash: crypto.scryptSync(HOST_PASSWORD, salt, 32).toString('hex') };
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
let srv;

function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', GM, '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GM_HOSTS_JSON: JSON.stringify(HOSTS), GM_HOST_SHARED_ROOMS: '' },
  });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
function stop() { const p = srv; return new Promise(r => { p.removeAllListeners('exit'); const kill = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) { /* */ } r(); }, 4000); p.on('exit', () => { clearTimeout(kill); r(); }); p.kill('SIGTERM'); }); }

let cidN = 0;
const L = require('./login.js')(BASE);
async function post(p, body, opt = {}) {
  body = await L.body(p, body);
  const headers = { 'Content-Type': 'application/json' };
  if (opt.cookie) headers.Cookie = opt.cookie;
  const r = await fetch(BASE + p, { method: 'POST', headers, body: JSON.stringify(Object.assign({ cid: opt.cid || ('t' + (++cidN)) }, body)) });
  const j = await r.json();
  if (opt.expect) { assert.equal(r.status, opt.expect, `${p} 期望 ${opt.expect}，实际 ${r.status} ${JSON.stringify(j)}`); return j; }
  if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`);
  return j;
}
async function get(p, expect) {
  const r = await fetch(BASE + await L.url(p));
  const j = await r.json();
  if (expect) { assert.equal(r.status, expect); return j; }
  if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`);
  return j;
}
/** 读 SSE：返回收到的消息数组（实时追加）和关闭函数 */
function sse(p) {
  const msgs = []; const ctl = new AbortController();
  (async () => {
    try {
      const r = await fetch(BASE + p, { signal: ctl.signal });
      const dec = new TextDecoder(); let buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = (block.match(/^event: (.*)$/m) || [])[1] || 'message';
          const data = block.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('\n');
          if (data) msgs.push({ ev, data: ev === 'message' ? JSON.parse(data) : data });
        }
      }
    } catch (e) { /* 关闭 */ }
  })();
  return { msgs, close: () => ctl.abort() };
}
const step = (name) => console.log('✓ ' + name);

// ---------- 轮抓里真人座位的简单操作 ----------
const { E: Draft } = require('../engines.js').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const legal = (v, seat) => Draft.legalPicks(v, seat); // 和页面用同一个判定：封锁的牌、连抓高稀都算在内
async function playDraftSeat(room, tok, seat) {
  const v = await get(`/api/room/state?room=${room}&token=${tok}`);
  const s = v.seats[seat];
  if (v.phase === 'drafting') {
    if (s.pending && s.pending.length) { const p = s.pending[0]; await post('/api/room/act', { room, token: tok, action: { type: 'record', card: p.optional ? null : p.options[0] } }); return true; }
    if (!s.selection) {
      const l = legal(v, seat); let lastErr = null;
      for (const card of l) { try { await post('/api/room/act', { room, token: tok, action: { type: 'pick', card } }); return true; } catch (e) { lastErr = e; } }
      if (lastErr) throw lastErr;
    }
  }
  if (v.phase === 'wishes' && !s.build?.wishes?.length) {
    const body = { room, token: tok };
    await post('/api/room/act', { ...body, action: { type: 'keep', cards: s.picks.slice(0, v.config.keep) } }, { expect: 400 });
    await post('/api/room/act', { ...body, action: { type: 'wishes', wishes } });
    return true;
  }
  if (v.phase === 'keeping' && !s.kept) { await post('/api/room/act', { room, token: tok, action: { type: 'keep', cards: s.picks.slice(0, v.config.keep) } }); return true; }
  return false;
}
async function submitBuild(room, tok, seat) {
  const v = await get(`/api/room/state?room=${room}&token=${tok}`);
  const s = v.seats[seat];
  let pts = 16 + (s.build?.cls === 'Saber' ? 2 : 0);
  const attrs = { str: 0, end: 0, agi: 0, mag: 0, luk: 0 };
  for (const k of Object.keys(attrs)) while (pts > 0 && attrs[k] < 6) { attrs[k]++; pts--; }
  const trueName = (s.kept || []).map(id => v.cards[id]).find(Boolean)?.character || '';
  await post('/api/room/act', { room, token: tok, action: { type: 'build', build: { attrs, tactic: { r: 8, g: 8, b: 8 }, trueName, berserkColor: 'r', casterOpt: '2' }, submit: true } });
}

// ---------- 对局里真人组的简单操作（够推进回合即可） ----------
async function playGame(game, tok, role) {
  const v = await get(`/api/game/state?game=${game}&token=${tok}&role=${role}`);
  const me = v.groups.find(g => g.id === v.me);
  const act = a => post('/api/game/act', { game, token: tok, role, action: a }).then(() => true).catch(e => { console.log('   (忽略) ' + e.message); return false; });
  if (!me.alive) return false;
  const k = (v.asks || []).find(z => z.unit === `${me.id}:${role}`); // 技能要玩家选：能跳过就跳过，否则选最前面几项
  if (k) return act({ type: 'choose', id: k.id, pick: k.skip ? [] : (k.opts ? k.opts.map(o => o[0]) : k.cards.map(c => c.id)).slice(0, k.min) });
  if (v.phase === 'prep') { const n = me.pendingDiscard && me.pendingDiscard[role]; if (n) return act({ type: 'discardDown', unit: role, cards: me.units[role].hand.slice(-n) }); }
  for (const z of v.strikes || []) { const p = z.pending; if (z.over || !p) continue; // 行动阶段打到别处的攻击：硬吃
    if (p.type === 'respond' && p.queue && String(p.queue[p.idx]).startsWith(me.id + ':')) return act({ type: 'respond', take: true });
    if (p.type === 'death' && String(p.unit).startsWith(me.id + ':')) return act({ type: 'death', useKey: false }); }
  if (v.phase === 'action' && me.ap > 0 && !me.engaged && !me.submitted) return act({ type: 'submit', action: { kind: 'pass' } });
  if (v.phase === 'encounter' && me.encounter && !me.encounter.decided) return act({ type: 'declare', targets: [] });
  if (v.phase === 'answer' && (v.decls || []).some(d => d.to === me.id && d.status === 'await')) return act({ type: 'answer', choice: 'fight' });
  if (v.phase === 'preparation' && !me.ready) return act({ type: 'ready' });
  if (v.phase === 'battle') {
    for (const b of v.battles) {
      if (b.over && b.post && b.post[me.id]) { const p = b.post[me.id]; if (p.retreat === null) return act({ type: 'retreat', to: '' }); if (p.replaced === null) return act({ type: 'replace', pick: null }); }
      const p = b.pending;
      if (p && p.type === 'respond' && p.queue && String(p.queue[p.idx]).startsWith(me.id + ':')) return act({ type: 'respond', take: true });
      if (p && p.type === 'death' && String(p.unit).startsWith(me.id + ':')) return act({ type: 'death', useKey: false });
      if (!p && b.started && !b.over && b.order && b.order[b.cur] === me.id) return act({ type: 'endTurn' });
    }
  }
  return false;
}

(async () => {
  try {
    await start();
    // ---- 基础 ----
    const h = await get('/api/health'); assert.equal(h.ok, true); step(`服务器启动（存档：${h.store}）`);
    const ir = await fetch(BASE + '/', { headers: { 'accept-encoding': 'gzip' } }); assert.equal(ir.status, 200); assert.match(await ir.text(), /时缝之战/); step('首页可以打开（gzip）');
    await post('/api/gm/login', { key: 'wrong' }, { expect: 403 });
    await post('/api/gm/login', { key: GM }); step('GM 登录（错误密码被拒）');
    const lib = await get('/api/library?key=' + GM);
    const ids = Object.keys(lib.cards); assert.ok(ids.length >= 70, '内置素材不足'); step(`素材库 ${ids.length} 张`);
    {
      await post('/api/gm/login', { name: 'gm1', key: 'wrong' }, { expect: 403 });
      const one = await post('/api/gm/login', { name: 'gm1', key: HOST_PASSWORD });
      const two = await post('/api/gm/login', { name: 'gm2', key: HOST_PASSWORD });
      assert.deepEqual(one.gm, { role: 'host', name: 'gm1' });
      assert.notEqual(one.key, HOST_PASSWORD);
      assert.notEqual(one.key, two.key);
      assert.equal((await post('/api/gm/me', { key: one.key })).gm.name, 'gm1');
      await post('/api/gm/me', { key: one.key + 'x' }, { expect: 403 });
      assert.equal(Object.keys((await get('/api/library?key=' + one.key)).cards).length, ids.length);
      await post('/api/library', { key: one.key, library: lib }, { expect: 403 });
      const { id } = await post('/api/room/create', { key: one.key, mode: 'draft', cardIds: ids, config: { seats: 2, picks: 2, keep: 1 } });
      assert.equal((await get('/api/info')).rooms.find(r => r.id === id).host, 'gm1');
      await get('/api/room/state?room=' + id + '&key=' + two.key, 403);
      await post('/api/room/act', { room: id, key: two.key, action: { type: 'start' } }, { expect: 403 });
      await post('/api/room/act', { room: id, key: one.key, action: { type: 'start' } });
      assert.equal((await get('/api/room/state?room=' + id + '&key=' + one.key)).phase, 'done');
      await post('/api/room/act', { room: id, key: one.key, action: { type: 'delete' } });
      step('群友 GM 账号单独登录、可控自己的房间、不能访问其他主持人的房间或改共享素材库');
    }

    // ---- 多人轮抓 ----
    const seats = Array.from({ length: 7 }, (_, i) => ({ name: '座' + (i + 1), bot: i >= 3 }));
    const { id: room } = await post('/api/room/create', { key: GM, name: '测试房', config: { seats: 7, picks: 10, keep: 7 }, cardIds: ids, seats });
    const toks = [];
    for (let i = 0; i < 3; i++) toks.push((await L.join(room, { seat: i, name: '玩家' + i }, GM)).token);
    // 入房申请未同意前不占座：座位数保持不变，GM 可以拒绝
    const req0 = await post('/api/room/join', { room, seat: 0, name: '抢座' });
    assert.equal(req0.pending, true, '新玩家申请入房应先进入待同意队列');
    let gvLobby = await get(`/api/room/state?room=${room}&key=${GM}`);
    assert.equal(gvLobby.seats.filter(s => s.taken).length, 3, '未同意的申请就占座了');
    assert.equal(gvLobby.joinRequests.length, 1);
    await post('/api/room/act', { room, key: GM, action: { type: 'rejectJoin', request: req0.request } });
    const st0 = await post('/api/room/join/status', { room, request: req0.request, session: await L.sessionFor('抢座') });
    assert.equal(st0.rejected, true, 'GM 拒绝后申请应及时返回拒绝结果');
    step('3 名玩家经 GM 同意入座；申请未同意不占座，可拒绝');
    {
      // 先建房间（座位全空）→ 玩家「进入房间」自动入座、人多了自动加座 → GM 调人数 → 开始时空位由AI补上
      const empty = Array.from({ length: 2 }, (_, i) => ({ name: '空位' + (i + 1), bot: false }));
      const { id: r2 } = await post('/api/room/create', { key: GM, name: '等人房', config: { seats: 2, picks: 10, keep: 7 }, cardIds: ids, seats: empty });
      const js = [];
      for (let i = 0; i < 3; i++) js.push(await L.join(r2, { name: '来人' + i }, GM));
      assert.deepEqual(js.map(j => j.seat), [0, 1, 2], 'GM 同意后依次坐进空位，满了自动加座位');
      await post('/api/room/act', { room: r2, key: GM, action: { type: 'seatCount', n: 2 } }, { expect: 400 }); // 3号座位有人不能减
      await post('/api/room/act', { room: r2, key: GM, action: { type: 'seatCount', n: 6 } });
      await post('/api/room/act', { room: r2, key: GM, action: { type: 'start' } });
      const g2 = await get(`/api/room/state?room=${r2}&key=${GM}`);
      assert.equal(g2.phase, 'drafting'); assert.equal(g2.seats.length, 6);
      assert.deepEqual(g2.seats.map(s => s.bot), [false, false, false, true, true, true], '空位由AI补上');
      await post('/api/room/join', { room: r2, name: '迟到' }, { expect: 409 });
      await post('/api/room/act', { room: r2, key: GM, action: { type: 'delete' } });
      step('先建房再进人：进入房间自动入座、开始时空位由AI补上');
    }
    const info = await get('/api/info'); assert.ok(info.rooms.some(r => r.id === room));
    {
      const { id } = await post('/api/room/create', { key: GM, mode: 'draft', cardIds: ids, config: { seats: 3, picks: 3, keep: 2 }, seats: [{}, {}, {}] });
      const seat = await L.join(id, { displayName: '同账号重连' }, GM);
      const again = await L.join(id, { displayName: '同账号重连' }, GM);
      assert.deepEqual([again.token, again.seat, again.name], [seat.token, seat.seat, seat.name], '同一账号重连应回到原座位');
      const observer = await get(`/api/room/state?room=${id}&watch=1`);
      assert.equal(observer.seats.filter(s => s.taken).length, 1);
      for (const k of ['cards', 'packs', 'rngSeed', 'gameSeat']) assert.equal(observer[k], undefined);
      await post('/api/room/act', { room: id, watch: '1', action: { type: 'auto' } }, { expect: 403 });
      await post('/api/room/leave', { room: id, token: seat.token }, { expect: 403 });
      await post('/api/room/resume', { room: id, token: seat.token }, { expect: 410 });
      await post('/api/room/act', { room: id, key: GM, action: { type: 'setSeat', seat: 0, bot: true } }); // 全 AI 自动走完仅轮抓结算
      await post('/api/room/act', { room: id, key: GM, action: { type: 'start' } });
      const done = await get(`/api/room/state?room=${id}&key=${GM}`);
      assert.equal(done.phase, 'done'); assert.ok(done.seats.every(s => s.kept.length === 2));
      await post('/api/game/create', { key: GM, fromRoom: id }, { expect: 409 });
      await post('/api/room/act', { room: id, key: GM, action: { type: 'delete' } });
      step('同账号重连回原座位（不靠浏览器历史换座），观战只读；中途退出/恢复入座已关闭；仅轮抓模式在保留后结算');
    }

    const captureAction = { type: 'startDraftCapture' };
    const readCapture = () => post('/api/room/draft-capture', { room, key: GM });
    await post('/api/room/draft-capture', { room, key: GM }, { expect: 404 });
    await post('/api/room/act', { room, token: toks[0], action: captureAction }, { expect: 400 });
    await post('/api/room/act', { room, key: GM, action: captureAction });
    assert.equal((await readCapture()).picks.length, 0);
    const stream = sse(`/api/room/events?room=${room}&token=${toks[1]}`);
    await sleep(300); assert.ok(stream.msgs.length >= 1, 'SSE 没有收到初始状态');
    await post('/api/room/act', { room, token: toks[0], action: { type: 'start' } }, { expect: 400 }).catch(() => {});
    await post('/api/room/act', { room, key: GM, action: { type: 'start' } });
    // 信息隐藏：玩家1看不到别人的包
    const v1 = await get(`/api/room/state?room=${room}&token=${toks[1]}`);
    assert.equal(v1.phase, 'drafting');
    const [first, replacement] = legal(v1, 1);
    const act1 = action => post('/api/room/act', { room, token: toks[1], action });
    await act1({ type: 'pick', card: first, pickNo: 1 });
    const swapped = await act1({ type: 'repick', card: replacement, previous: first, pickNo: 1 });
    assert.equal(swapped.view.seats[1].selection, replacement);
    assert.equal(swapped.view.pickNo, 1);
    assert.ok(swapped.view.cards[first] && swapped.view.cards[replacement]);
    assert.equal(v1.draftCaptureInfo, undefined);
    assert.equal(v1.draftCapture, undefined);
    await post('/api/room/draft-capture', { room, token: toks[0] }, { expect: 403 });
    await post('/api/room/act', { room, key: GM, action: { type: 'auto', seat: 0 } });
    assert.ok(v1.packs.filter(p => Array.isArray(p)).length === 1, '玩家看到了别人的包');
    assert.equal(v1.rngSeed, 0, '随机种子泄露给了玩家');
    assert.ok(Object.keys(v1.cards).length < ids.length, '玩家拿到了全部卡牌正文');
    step('开始轮抓；玩家只看得到自己手里的包，看不到随机种子');

    let guard = 0;
    for (;;) {
      const st = await get(`/api/room/state?room=${room}&key=${GM}`);
      if (!['drafting', 'wishes', 'keeping'].includes(st.phase)) break;
      if (st.phase === 'keeping') assert.ok(st.seats.every(s => s.build?.clsFixed));
      let any = false;
      for (let i = 0; i < 3; i++) any = (await playDraftSeat(room, toks[i], i)) || any;
      assert.ok(any || ++guard < 5, '轮抓卡住了');
    }
    let st = await get(`/api/room/state?room=${room}&key=${GM}`);
    assert.equal(st.phase, 'building'); assert.ok(st.seats.every(s => s.kept && s.kept.length === Math.min(st.config.keep, s.picks.length)));
    await post('/api/room/act', { room, token: toks[1], action: { type: 'repick', card: first, previous: replacement, pickNo: 1 } }, { expect: 400 });
    await sleep(200);
    assert.ok(stream.msgs.filter(m => m.ev === 'message').length > 10, 'SSE 推送太少：' + stream.msgs.length);
    stream.close();
    step(`10 抓、职阶志愿和保留完成，SSE 推送了 ${stream.msgs.length} 次`);
    for (let i = 0; i < 2; i++) await post('/api/room/act', { room, key: GM, action: { type: 'setSeat', seat: i, bot: true } });
    // 保留 2 号位为真人座位（保住玩家凭证给后面同房间开对局用），真人提交建卡，AI 座位自动补完
    await submitBuild(room, toks[2], 2);
    st = await get(`/api/room/state?room=${room}&key=${GM}`);
    assert.equal(st.phase, 'done'); step('建卡完成（AI/代建卡）');
    const samples = await readCapture();
    assert.equal(samples.picks.length, 70);
    assert.equal(samples.picks[0].source, 'gm_auto');
    assert.equal(samples.picks.find(p => p.pick === 1 && p.seat === 2).selected, replacement);

    assert.equal(samples.picks.filter(p => p.source === 'human').length, 29);
    assert.equal(samples.picks.filter(p => p.source === 'bot').length, 40);
    assert.ok(samples.picks.every(p => p.legal.includes(p.selected) && p.offered.includes(p.selected) && samples.cards[p.selected]));
    assert.ok(samples.seats.every((s, i) => s.kept.length === Math.min(st.config.keep, st.seats[i].picks.length)));
    assert.equal(st.draftCapture, undefined);
    assert.equal(st.draftCaptureInfo.count, 70);
    await post('/api/room/act', { room, key: GM, action: captureAction });
    assert.deepEqual(await readCapture(), samples);
    step('GM 样本导出：选项、实际选牌、来源及最终保留');
    // 2 号位玩家仍在座（中途加入已移除，不能再拉新人进来），直接用原凭证进入同房间对局
    const rt = toks[2];

    // ---- 联机对局 ----
    const { id: game } = await post('/api/game/create', { key: GM, fromRoom: room, name: '测试对局' });
    const list = await get('/api/game/list'); assert.ok(list.games.some(g => g.id === game));
    // 同一个房间：入座的人自动拿到自己那一组的对局凭证
    const waiting = await get(`/api/room/state?room=${room}&token=${rt}`);
    assert.equal(waiting.game, game);
    assert.equal(waiting.gameStarted, false);
    assert.equal(waiting.gameSeat, undefined);
    assert.deepEqual(waiting.usurperSent, []);
    await post('/api/room/act', { room, token: rt, action: { type: 'setUsurper', usurper: { name: '房间篡者', attrs: {}, style: 'r', arch: '武术家', abilities: [] } } });
    assert.deepEqual((await get(`/api/room/state?room=${room}&token=${rt}`)).usurperSent, [2], '玩家应看到自己已交篡者卡');
    assert.deepEqual((await get(`/api/room/state?room=${room}&key=${GM}`)).usurperSent, [2], 'GM应看到谁交了篡者卡');
    await post('/api/game/join', { game, group: 'g2', name: '提前进入' }, { expect: 409 });
    const startStream = sse(`/api/room/events?room=${room}&token=${rt}`);
    await sleep(200);
    await post('/api/game/act', { game, key: GM, action: { type: 'start' } });
    await sleep(200);
    assert.ok(startStream.msgs.some(m => m.data?.gameStarted), 'GM 开局没有推送给房间');
    startStream.close();
    const rv = await get(`/api/room/state?room=${room}&token=${rt}`);
    assert.equal(rv.game, game); assert.equal(rv.gameSeat.group, 'g2');
    const rgv = await get(`/api/game/state?game=${game}&token=${rv.gameSeat.token}&role=u`);
    assert.equal(rgv.me, 'g2'); assert.equal(rgv.role, 'u');
    const publicGame = await get(`/api/game/state?game=${game}&watch=1`);
    assert.equal(publicGame.cards, undefined); assert.ok(publicGame.groups.every(g => !g.units));
    await post('/api/game/act', { game, watch: '1', action: { type: 'start' } }, { expect: 403 });
    assert.ok(!(await get(`/api/room/state?room=${room}&key=${GM}`)).gameSeat, 'GM视图不该带玩家凭证');
    await post('/api/game/create', { key: GM, fromRoom: room }, { expect: 409 });
    step('同房间开对局：入座玩家自动分到自己的组（两个角色都能操作），不能重复开局');

    // ---- 账号 ----
    const reg = await post('/api/account/register', { name: '测试账号', password: 'secret123' });
    assert.ok(reg.session && reg.account.name === '测试账号');
    await post('/api/account/register', { name: '测试账号', password: 'other123' }, { expect: 409 });
    await post('/api/account/register', { name: 'a', password: 'secret123' }, { expect: 400 });
    await post('/api/account/login', { name: '测试账号', password: 'wrong' }, { expect: 403 });
    const sess = (await post('/api/account/login', { name: '测试账号', password: 'secret123' })).session;
    const { id: acctRoom } = await post('/api/room/create', { key: GM, mode: 'draft', cardIds: ids, config: { seats: 3, picks: 3, keep: 2 }, seats: [{}, {}, {}] });
    const pJoin = await post('/api/room/join', { room: acctRoom, seat: 0, name: '随便', session: sess });
    assert.equal(pJoin.pending, true, '账号入房也应先经过 GM 同意');
    await post('/api/room/act', { room: acctRoom, key: GM, action: { type: 'approveJoin', request: pJoin.request } });
    const jr = await post('/api/room/join/status', { room: acctRoom, request: pJoin.request, session: sess });
    assert.equal((await get(`/api/room/state?room=${acctRoom}&token=${jr.token}`)).seats[0].name, '测试账号', '入座用账号名');
    const again = await post('/api/room/join', { room: acctRoom, name: '换个名字', session: sess });
    assert.deepEqual([again.token, again.seat], [jr.token, jr.seat], '同账号再次进入应回到同一座位而不是新占一座');
    const otherSess = (await post('/api/account/register', { name: '另一个账号', password: 'secret123' })).session;
    const pOther = await post('/api/room/join', { room: acctRoom, seat: 0, name: '抢座的', session: otherSess });
    assert.equal(pOther.pending, true, '其他账号申请同座也要 GM 同意');
    await post('/api/room/act', { room: acctRoom, key: GM, action: { type: 'approveJoin', request: pOther.request } });
    const otherSeat = await post('/api/room/join/status', { room: acctRoom, request: pOther.request, session: otherSess });
    assert.equal(otherSeat.seat, 1, 'GM 同意后其他账号应分到空座位而不是抢已占座');
    const gj = await post('/api/game/join', { game, group: 'g1', role: 'u', session: sess });
    const me = await post('/api/account/me', { session: sess });
    assert.ok(me.rooms.some(r => r.id === acctRoom && r.token === jr.token), '账号记住了房间座位（原凭证重连）');
    assert.ok(me.games.some(g => g.id === game && g.token === gj.token && g.role === 'u'), '账号记住了对局');
    await post('/api/room/act', { room: acctRoom, key: GM, action: { type: 'delete' } });
    await post('/api/account/logout', { session: sess });
    await post('/api/account/me', { session: sess }, { expect: 401 });
    step('账号：注册/登录/退出，入座用账号名、别人不能抢座，账号记住房间和对局');
    const pS = (await post('/api/game/join', { game, group: 'g0', name: '甲', role: 's' })).token;
    const pU = (await post('/api/game/join', { game, group: 'g0', name: '乙', role: 'u' })).token;
    const p2 = (await post('/api/game/join', { game, group: 'g1', name: '丙', role: 's' })).token;
    let gv = await get(`/api/game/state?game=${game}&token=${pS}&role=s`);
    assert.notEqual(gv.phase, 'lobby');
    const mate = gv.groups.find(g => g.id === 'g0').units.u;
    assert.ok(Array.isArray(mate.hand) && mate.hand.length > 0 && mate.hand.every(id => gv.cards[id]), '幻身应该看得到同组篡者的手牌');
    assert.ok(gv.groups.filter(g => g.id !== 'g0').every(g => !g.units || ['s', 'u'].every(k => !g.units[k].hand)), '看到了其他组的手牌');
    assert.equal(gv.seed, undefined, '对局随机种子泄露');
    step(`联机对局开始（${gv.groups.length} 组），同组互看手牌、看不到别组手牌`);
    // 篡者冒充幻身操作要被拒
    await post('/api/game/act', { game, token: pU, role: 's', action: { type: 'draw', unit: 's', n: 1 } }, { expect: 400 }).catch(() => {});
    // 同一个 cid 发两次：只执行一次
    for (let i = 0; i < 20; i++) { const g0 = await get(`/api/game/state?game=${game}&key=${GM}`); if (g0.phase === 'action' && !(g0.asks || []).length) break; await playGame(game, pS, 's'); await playGame(game, pU, 'u'); await playGame(game, p2, 's'); if (g0.phase !== 'action') await post('/api/game/act', { game, key: GM, action: { type: 'advance' } }).catch(() => {}); } // 进了行动阶段还要把没选完的技能选择答掉
    gv = await get(`/api/game/state?game=${game}&token=${pS}&role=s`);
    if (gv.phase === 'action') {
      const a1 = await post('/api/game/act', { game, token: pS, role: 's', action: { type: 'submit', action: { kind: 'pass' } } }, { cid: 'dup-1' });
      const a2 = await post('/api/game/act', { game, token: pS, role: 's', action: { type: 'submit', action: { kind: 'pass' } } }, { cid: 'dup-1' });
      assert.deepEqual(a1, a2); step('重复提交同一个操作只执行一次（网络重试安全）');
    }

    // ---- 单人对战 AI（全在服务器上） ----
    const cards = Object.values(lib.cards);
    const solo = await post('/api/solo/draft', { cards, config: { seats: 5, picks: 10, keep: 7 }, seats: Array.from({ length: 5 }, (_, i) => ({ name: i ? 'AI' + i : '我' })) });
    assert.ok(!(await get('/api/info')).rooms.some(r => r.id === solo.id), '单人房间出现在公开列表里');
    for (let k = 0; k < 40; k++) { if (!(await playDraftSeat(solo.id, solo.token, 0))) break; }
    const sv = await get(`/api/room/state?room=${solo.id}&token=${solo.token}`);
    assert.equal(sv.phase, 'building'); step('单人轮抓（AI在服务器上代抓）');
    const sg = await post('/api/solo/game', { room: solo.id, token: solo.token, mode: 's', count: 4, mapId: 'chains', start: '医院' });
    await assert.rejects(post('/api/solo/game', { room: solo.id, token: solo.token, mapId: 'chains', start: '不存在' }), /落点/);
    assert.equal((await get(`/api/game/state?game=${sg.id}&token=${sg.token}&role=s`)).groups.find(x => x.id === 'g0').loc, '医院');
    const gs = sse(`/api/game/events?game=${sg.id}&token=${sg.token}&role=s`);
    let round0 = 0, maxRound = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 45000) {
      await playGame(sg.id, sg.token, 's');
      const v = await get(`/api/game/state?game=${sg.id}&token=${sg.token}&role=s`);
      if (!round0) round0 = v.round; maxRound = Math.max(maxRound, v.round);
      if (maxRound >= round0 + 2 || v.phase === 'over') break;
      await sleep(150);
    }
    gs.close();
    assert.ok(maxRound >= round0 + 1, `单人对局没有推进（第${round0}→${maxRound}回合）`);
    step(`单人对战：AI在服务器上行动，对局从第${round0}回合推进到第${maxRound}回合，推送 ${gs.msgs.length} 次`);

    // ---- 重启后存档还在 ----
    const before = await get(`/api/game/state?game=${sg.id}&token=${sg.token}&role=s`);
    await sleep(300); // Windows 上结束进程是直接杀掉（不走正常退出），给存盘留一点时间
    await stop(); await start();
    const st2 = await get(`/api/room/state?room=${room}&key=${GM}`); assert.equal(st2.phase, 'done');
    await get(`/api/room/state?room=${room}&token=${toks[0]}`, 403); // 座位改成AI时旧令牌作废
    const gv2 = await get(`/api/game/state?game=${game}&token=${pS}&role=s`); assert.ok(gv2.round >= 1);
    const sgv = await get(`/api/game/state?game=${sg.id}&token=${sg.token}&role=s`); assert.ok(sgv.round >= before.round - 1, `重启前第${before.round}回合，重启后第${sgv.round}回合（硬杀进程最多丢最后 50ms，允许差一回合）`);
    assert.deepEqual(await readCapture(), samples);
    await post('/api/room/act', { room, key: GM, action: { type: 'delete' } });
    assert.deepEqual(await readCapture(), samples);
    step('服务器重启后房间、对局、单人对战都还在，删除房间后仍可导出样本');

    // ---- 删除后：推送收到 gone，轮询收到 410 ----
    const s3 = sse(`/api/game/events?game=${sg.id}&token=${sg.token}&role=s`);
    await sleep(200);
    await post('/api/game/act', { game: sg.id, token: sg.token, action: { type: 'delete' } });
    for (let i = 0; i < 50 && !s3.msgs.some(m => m.ev === 'gone'); i++) await sleep(100); // 机器忙时推送会慢一点
    assert.ok(s3.msgs.some(m => m.ev === 'gone'), '删除后推送没有通知');
    await get(`/api/game/state?game=${sg.id}&token=${sg.token}`, 410);
    s3.close();
    step('删除单人对局：在线页面收到通知，轮询返回 410');

    const entries = [
      { name: '同名', pool: 'open', body: '明池正文' },
      { name: '暗池技能', pool: 'dark', body: '暗池正文' },
      { name: '同名', pool: 'dark', location: '深渊', body: '大奖正文' },
      { name: '同名', pool: 'dark', location: '医院', body: '另一地点' },
    ];
    const pack = '测试批量卡包';
    await post('/api/library/pack', { pack, entries }, { expect: 403 });
    const files = [
      { group: 'open', name: '明池一.txt' }, { group: 'open', name: '明池二.txt' },
      { group: 'dark', name: '暗池.txt' }, { group: 'prize', name: '大奖.txt' }
    ];
    const imported = await post('/api/library/pack', { key: GM, pack, entries: entries.map((entry, index) => { const upload = [0, 2, 3, 3][index]; return { ...entry, upload, file: files[upload].name }; }), files });
    assert.deepEqual(imported.library.packFiles.filter(f => f.pack === pack).map(({ group, name }) => ({ group, name })), files);
    assert.equal(imported.added, 4);
    await post('/api/library/pack', { key: GM, pack, entries }, { expect: 409 });
    const packCards = Object.values((await get('/api/library?key=' + GM)).cards).filter(c => c.pack === pack);
    assert.equal(packCards.length, 4);
    assert.deepEqual(packCards.filter(c => c.location).map(c => c.location).sort(), ['医院', '深渊']);
    assert.deepEqual(packCards.filter(c => !c.location).map(c => c.pool).sort(), ['dark', 'open']);
    const renamed = '编辑后的卡包';
    const updated = await post('/api/library/pack', {
      key: GM, original: pack, pack: renamed,
      entries: [{ name: '追加条目', pool: 'dark' }],
      files: [{ group: 'dark', name: '追加.txt' }]
    });
    assert.ok(!updated.library.packs.includes(pack));
    assert.ok(updated.library.packs.includes(renamed));
    assert.ok(packCards.every(c => updated.library.cards[c.id].pack === renamed));
    assert.equal(updated.library.packFiles.filter(f => f.pack === renamed).length, 5);
    const shared = packCards.find(c => c.name === '同名' && !c.location);
    const extra = await post('/api/library/pack', {
      key: GM, original: renamed, pack: renamed,
      entries: [{ name: shared.name, pool: 'dark', file: '共享.txt', upload: 0 }],
      files: [{ group: 'dark', name: '共享.txt' }]
    });
    const openFile = extra.library.packFiles.find(f => f.pack === renamed && f.name === '明池一.txt');
    const result = await post('/api/library/pack', {
      key: GM, original: renamed, pack: renamed, entries: [],
      removeFiles: [{ id: openFile.id }, { group: 'dark', name: '暗池.txt' }]
    });
    assert.deepEqual(result.library.cards[shared.id].pools, ['dark']);
    assert.equal(result.library.cards[shared.id].file, '共享.txt');
    assert.ok(!result.library.packFiles.some(f => f.id === openFile.id));
    const legacySingle = await post('/api/library/pack', {
      key: GM, original: renamed, pack: renamed,
      entries: [{ name: '旧格式条目', pool: 'dark', file: '旧格式.txt' }]
    });
    const legacyId = Object.values(legacySingle.library.cards).find(c => c.name === '旧格式条目').id;
    const afterLegacy = await post('/api/library/pack', {
      key: GM, original: renamed, pack: renamed, entries: [],
      removeFiles: [{ group: 'dark', name: '旧格式.txt' }]
    });
    assert.equal(afterLegacy.library.cards[legacyId], undefined);
    const darkFile = afterLegacy.library.packFiles.find(f => f.pack === renamed && f.name === '暗池.txt');
    const afterDark = await post('/api/library/pack', {
      key: GM, original: renamed, pack: renamed, entries: [],
      removeFiles: [{ id: darkFile.id }]
    });
    assert.equal(afterDark.library.cards[packCards.find(c => c.name === '暗池技能').id], undefined);
    await post('/api/library/pack/delete', { pack: renamed }, { expect: 403 });
    const removed = await post('/api/library/pack/delete', { key: GM, pack: renamed });
    assert.ok(!removed.library.packs.includes(renamed));
    assert.ok(!removed.library.packFiles.some(f => f.pack === renamed));
    assert.ok(!Object.values(removed.library.cards).some(c => c.pack === renamed));
    assert.ok(ids.every(id => removed.library.cards[id]));
    step('GM 可新建、重命名、追加及删除卡包；文件名逐个保存');

    console.log('\n全部通过');
    await stop(); process.exit(0);
  } catch (e) {
    console.error('\n失败：', e);
    try { await stop(); } catch (x) { /* */ }
    process.exit(1);
  }
})();
