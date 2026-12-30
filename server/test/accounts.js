'use strict';
/* GM 账号与普通账号：注册时分开；普通账号没有任何主持权限，GM 账号只主持不入座
 * 运行：node server/test/accounts.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const PORT = 20100 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-accounts-'));
const MASTER = 'gm-accounts-test';
const { seed } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
let srv, cid = 0;
const ok = m => console.log('✓ ' + m);
function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--gm', MASTER, '--port', String(PORT), '--host', '127.0.0.1', '--data', DATA], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GM_HOSTS_JSON: '', GM_HOST_SHARED_ROOMS: '' },
  });
  srv.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((res, rej) => {
    srv.stdout.on('data', d => { if (String(d).includes(String(PORT))) res(); });
    srv.on('exit', c => rej(new Error('server exited ' + c)));
  });
}
const stop = () => new Promise(res => { srv.removeAllListeners('exit'); srv.on('exit', res); srv.kill(); });
async function post(p, body) {
  const r = await fetch(BASE + '/api/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cid: 'ac' + (++cid), ...body }) });
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j;
}
const denied = (p, re) => assert.rejects(p, e => e.status === 403 && (!re || re.test(e.message)));
const password = 'secret123';
const cardIds = Object.values(seed.cards).filter(c => !c.location).slice(0, 200).map(c => c.id);
const room = key => post('room/create', { key, name: '测试房', mode: 'draft', cardIds, config: { seats: 2, packSize: 8, picks: 4, keep: 3 }, seats: [{ name: '一' }, { name: '二' }] });

(async () => {
  try {
    await start();
    await denied(post('account/register', { name: '冒充的', password, kind: 'gm' }), /密钥/);
    await denied(post('account/register', { name: '冒充的', password, kind: 'gm', gmKey: '乱猜' }), /密钥/);
    const plain = await post('account/register', { name: '普通人', password, gm: true, gmKey: MASTER });
    assert.equal(plain.account.gm, false);
    const host = await post('account/register', { name: '主持', password, kind: 'gm', gmKey: MASTER });
    assert.equal(host.account.gm, true);
    assert.ok(!JSON.stringify(host).includes(MASTER), '不把主密钥发回去');
    ok('GM 账号要密钥才能注册；普通账号混不进 GM 字段');

    await denied(post('account/login', { name: '普通人', password, kind: 'gm' }), /普通账号/);
    await denied(post('account/login', { name: '主持', password: 'wrong-one', kind: 'gm' }), /密码不对/);
    assert.equal((await post('account/login', { name: '主持', password, kind: 'gm' })).account.gm, true);
    ok('GM 登录只收 GM 账号');

    const pk = 'acct.' + plain.session, hk = 'acct.' + host.session;
    await denied(room(pk)); await denied(post('gm/me', { key: pk })); await denied(post('library/pack', { key: pk }), /权限/);
    const r = await room(hk);
    await denied(post('room/act', { room: r.id, key: pk, action: { type: 'start' } }));
    const st = await fetch(`${BASE}/api/room/state?room=${r.id}&key=${encodeURIComponent(hk)}`);
    assert.equal(st.status, 200);
    ok('GM 账号能开房、进主持席；普通账号的凭证开房、主持、改素材库都被拒绝');

    await denied(post('room/join', { room: r.id, session: host.session }), /只能主持/);
    assert.ok((await post('room/join', { room: r.id, session: plain.session })).pending);
    ok('GM 账号不能入座，普通账号可以申请');

    await new Promise(x => setTimeout(x, 300)); await stop(); await start();
    assert.equal((await post('account/me', { session: host.session })).gm, true);
    assert.equal((await post('gm/me', { key: hk })).gm.role, 'admin');
    const next = (await post('account/password', { session: host.session, old: password, password: 'secret456' })).session;
    await denied(post('gm/me', { key: hk }));
    await post('gm/me', { key: 'acct.' + next });
    await post('account/logout', { session: next });
    await denied(post('gm/me', { key: 'acct.' + next }));
    ok('重启后身份还在；改密码、登出后旧的主持凭证立刻失效');
    console.log('\n全部通过');
  } catch (e) { console.error(e); process.exitCode = 1; }
  finally { if (srv) await stop(); fs.rmSync(DATA, { recursive: true, force: true }); }
})();
