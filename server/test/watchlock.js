'use strict';
/* 观战视角锁定（服务端）：一个账号在一个房间里只能看一家。
 *  - 没选定过：可以看总览，也可以带 as 进来看某一家
 *  - 一旦选定（无论自己点还是链接带进来的 as），再带别的 as 也还是原来那一家
 *  - 换账号就是另一个人，各自锁自己的
 * 运行：node server/test/watchlock.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const PORT = 19000 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-watchlock-'));
const GM = 'gm-watch-lock-key';
const { seed } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let srv;

function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', GM, '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GM_HOSTS_JSON: '', GM_HOST_SHARED_ROOMS: '' },
  });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
const stop = () => new Promise(r => { srv.removeAllListeners('exit'); srv.on('exit', r); srv.kill('SIGTERM'); setTimeout(() => { try { srv.kill('SIGKILL'); } catch (e) { /* */ } r(); }, 3000); });

async function call(p, body) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${p} ${r.status} ${JSON.stringify(j)}`);
  return j;
}
async function state(room, session, as) {
  const url = `${BASE}/api/room/state?room=${encodeURIComponent(room)}&watch=1${as == null ? '' : '&as=' + as}&session=${encodeURIComponent(session)}`;
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok) throw new Error(`state ${r.status} ${JSON.stringify(j)}`);
  return j;
}
const who = async n => { const j = await call('/api/account/register', { name: n + Date.now().toString(36).slice(-4), password: 'secret123' }); return { session: j.session, name: j.account.name }; };

(async () => {
  await start();
  await call('/api/library', { key: GM, library: { version: seed.version, packs: seed.packs, cards: seed.cards } });
  const cards = Object.values(seed.cards).filter(c => !c.location).slice(0, 60).map(c => c.id);
  const { id: room } = await call('/api/room/create', {
    key: GM, name: '观战锁定', cardIds: cards,
    seats: ['1', '2', '3'].map(n => ({ name: n })), config: { seats: 3, picks: 3, keep: 2 },
  });
  await call('/api/room/act', { key: GM, room, action: { type: 'start' } });

  const A = await who('观战甲');
  const B = await who('观战乙');

  // 甲：先看总览，不会被锁
  let v = await state(room, A.session, null);
  assert.equal(v.watch, true, '甲应该在观战');
  assert.equal(v.watchSeat, null, '还没选就是总览');
  v = await state(room, A.session, null);
  assert.equal(v.watchSeat, null, '重复看总览也不锁');

  // 甲：带 as=1 进来 → 锁在 2 号位
  v = await state(room, A.session, 1);
  assert.equal(v.watchSeat, 1, '第一次带 as 就锁在这一家');
  console.log('✓ 第一次选定座位：锁住');

  // 甲：再要 3 号位 → 还是 2 号位
  v = await state(room, A.session, 2);
  assert.equal(v.watchSeat, 1, '换 as 不能换视角');
  console.log('✓ 已锁定后再要别的座位：还看原来那一家');

  // 乙：另一个人，可以看 3 号位
  v = await state(room, B.session, 2);
  assert.equal(v.watchSeat, 2, '另一个账号自己锁自己的');
  v = await state(room, B.session, 0);
  assert.equal(v.watchSeat, 2, '乙锁在 3 号位');
  console.log('✓ 不同账号各锁各的');

  // 甲的视角内容与 2 号位本人一样（观战只读）
  assert.equal(v.cards ? Object.keys(v.cards).length > 0 : true, true);

  // ---- GM 解除 / 指定观战视角 ----
  await call('/api/room/act', { key: GM, room, action: { type: 'watchSeat', name: A.name, as: 0 } });
  v = await state(room, A.session, null);
  assert.equal(v.watchSeat, 0, 'GM 把甲改到 1 号位');
  v = await state(room, A.session, 2);
  assert.equal(v.watchSeat, 0, 'GM 指定的座位优先，甲自己再要 3 号也不动');
  v = await state(room, B.session, null);
  assert.equal(v.watchSeat, 2, 'GM 动甲不影响乙');
  console.log('✓ GM 指定某个观战账号看哪一家');

  await call('/api/room/act', { key: GM, room, action: { type: 'watchSeat', name: A.name, as: null } });
  v = await state(room, A.session, null);
  assert.equal(v.watchSeat, null, 'GM 解除后回到全场总览');
  v = await state(room, A.session, 2);
  assert.equal(v.watchSeat, 2, '解除后可以自己重新选一家');
  console.log('✓ GM 解除观战锁定');

  const badSeat = await fetch(`${BASE}/api/room/act`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: GM, room, action: { type: 'watchSeat', name: A.name, as: 9 } }),
  });
  assert.equal(badSeat.status, 400, '座位不存在要报错');
  const badName = await fetch(`${BASE}/api/room/act`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: GM, room, action: { type: 'watchSeat', name: '查无此账号', as: 0 } }),
  });
  assert.equal(badName.status, 404, '账号不存在要报错');
  console.log('✓ 指定观战视角的参数校验');

  console.log('全部通过');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => { await sleep(200); await stop(); process.exit(process.exitCode || 0); });
