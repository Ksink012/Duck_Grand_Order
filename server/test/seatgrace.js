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
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ cid: 'c' + Math.random() }, body)) });
  const j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`); return j;
}
async function get(p) { const r = await fetch(BASE + p); const j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`); return j; }
function listen(p) { const ctl = new AbortController(); (async () => { try { const r = await fetch(BASE + p, { signal: ctl.signal }); for await (const _ of r.body) { /* */ } } catch (e) { /* */ } })(); return () => ctl.abort(); }

(async () => {
  try {
    await start();
    const lib = await get('/api/library?key=' + GM);
    const ids = Object.values(lib.cards).filter(c => c.pool !== 'loc').slice(0, 40).map(c => c.id);
    const { id: room } = await post('/api/room/create', { key: GM, name: '保留测试', config: { seats: 3, picks: 2, keep: 1 }, cardIds: ids, seats: [{}, {}, {}] });
    const a = await post('/api/room/join', { room, seat: 0, name: '在线' });
    const b = await post('/api/room/join', { room, seat: 1, name: '离线' });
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
    console.log('全部通过');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { await new Promise(r => { srv.once('exit', r); srv.kill('SIGKILL'); }); try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) { /* */ } }
})();
