'use strict';
/* 座位保留：连着推送的玩家不算离线；断开推送、也不发请求的玩家超过保留时间才释放座位。
 * 用 SEAT_GRACE_MS 把保留时间缩短到 2 秒来测。运行：node server/test/seatgrace.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const PORT = 19000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-grace-'));
const GM = 'gm-test-key';
const GRACE = 2000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let srv;
const L = require('./login.js')(BASE);

function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', GM, '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SEAT_GRACE_MS: String(GRACE) },
  });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
async function post(p, body) {
  body = await L.body(p, body);
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ cid: 'c' + Math.random() }, body)) });
  const j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`); return j;
}
async function get(p) { const r = await fetch(BASE + await L.url(p)); const j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`); return j; }
function listen(p) { const ctl = new AbortController(); (async () => { try { const r = await fetch(BASE + p, { signal: ctl.signal }); for await (const _ of r.body) { /* */ } } catch (e) { /* */ } })(); return () => ctl.abort(); }

(async () => {
  try {
    await start();
    const lib = await get('/api/library?key=' + GM);
    const ids = Object.values(lib.cards).filter(c => c.pool !== 'loc').slice(0, 40).map(c => c.id);
    const { id: room } = await post('/api/room/create', { key: GM, name: '保留测试', config: { seats: 3, picks: 2, keep: 1 }, cardIds: ids, seats: [{}, {}, {}] });
    const a = await L.join(room, { name: '在线' }, GM);
    const b = await L.join(room, { name: '离线' }, GM);
    const stop = listen(`/api/room/events?room=${room}&token=${a.token}`);
    await sleep(GRACE * 2.5);
    const taken = (await get('/api/room/state?room=' + room + '&key=' + GM)).seats.map(s => s.taken);
    assert.equal(taken[0], true, '连着推送的玩家被当成离线释放了');
    assert.equal(taken[1], false, '一直没动静的玩家没有被释放');
    console.log('✓ 连着推送不算离线；没有连接也没有请求的座位到时释放');
    stop();
    await sleep(GRACE * 2.5);
    assert.equal((await get('/api/room/state?room=' + room + '&key=' + GM)).seats[0].taken, false, '断开推送后到时没有释放');
    console.log('✓ 断开推送后，过了保留时间才释放');

    // 轮抓开始后：已关闭中途退出和加入；释放后的座位不再允许恢复，新人也不能中途加入
    const { id: r2 } = await post('/api/room/create', { key: GM, name: '中途加入测试', config: { seats: 3, picks: 2, keep: 1 }, cardIds: ids, seats: [{}, {}, {}] });
    const p0 = await L.join(r2, { name: '原玩家' }, GM);
    const p1 = await L.join(r2, { name: '一直在' }, GM);
    const p2 = await L.join(r2, { name: '另一个在座' }, GM);
    const stop2 = listen(`/api/room/events?room=${r2}&token=${p1.token}`);
    const stopP2 = listen(`/api/room/events?room=${r2}&token=${p2.token}`);
    await post('/api/room/act', { room: r2, key: GM, action: { type: 'start' } });
    await sleep(GRACE * 2.5);
    assert.equal((await get('/api/room/state?room=' + r2 + '&key=' + GM)).seats[0].taken, false, '离线的原玩家没被释放');
    await assert.rejects(post('/api/room/join', { room: r2, name: '路人' }), /不能中途加入/, '新人能中途加入已开始的房间');
    await assert.rejects(post('/api/room/join', { room: r2, token: p0.token, name: '原玩家' }), /不能中途加入/, '座位释放后还能恢复原座位');
    const reconnect = await post('/api/room/join', { room: r2, token: p1.token, name: '一直在' });
    assert.equal(reconnect.seat, p1.seat, '仍在座的原玩家用原凭证重连失败');
    assert.equal(reconnect.token, p1.token);
    console.log('✓ 轮抓开始后不能中途退出/加入；释放的座位不恢复，仍在座玩家可用原凭证重连');

    // 入座、观战都要登录；GM 看得到谁在看谁，玩家只看得到看自己的人
    await assert.rejects(post('/api/room/join', { room: r2, name: '没登录', session: null }), /需要先登录/);
    const anon = await fetch(`${BASE}/api/room/state?room=${r2}&watch=1&as=1`);
    assert.equal(anon.status, 401, '没登录也能观战');
    const ws = await L.sessionFor('看客');
    const stopW = listen(`/api/room/events?room=${r2}&watch=1&as=1&session=${encodeURIComponent(ws)}`);
    await sleep(300);
    const gmv = await get('/api/room/state?room=' + r2 + '&key=' + GM);
    assert.equal(gmv.watchers.length, 1); assert.equal(gmv.watchers[0].as, 1); assert.match(gmv.watchers[0].name, /看客/);
    assert.ok(gmv.presence[1] && gmv.presence[1].online, 'GM 看不到座位在线状态');
    const mine = await get(`/api/room/state?room=${r2}&token=${p1.token}`);
    assert.equal(mine.watchers.length, 1, '被看的玩家看不到观战者');
    const other = await get(`/api/room/state?room=${r2}&token=${p2.token}`);
    assert.equal(other.watchers.length, 0, '没被看的玩家也看到了观战者');
    assert.equal(other.presence, undefined, '玩家拿到了 GM 的在线状态');
    stopW(); await sleep(300);
    assert.equal((await get('/api/room/state?room=' + r2 + '&key=' + GM)).watchers.length, 0, '观战者离开后还在列表里');
    stop2();
    stopP2();
    console.log('✓ 入座观战都要登录；GM 看到谁在看谁，玩家只看到看自己的人');
    console.log('全部通过');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { await new Promise(r => { srv.once('exit', r); srv.kill('SIGKILL'); }); try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* */ } }
})();
