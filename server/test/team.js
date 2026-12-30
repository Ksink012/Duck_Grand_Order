'use strict';
/* 御主线：一审 → 盲抓从者信物（抓到谁就和谁一组）→ GM 写模组 → 御主挑一个 → 进对局
 * 运行：node server/test/team.js */
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const assert = require('node:assert/strict');

const PORT = 21000 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-team-'));
const MASTER = 'gm-team-test';
const { seed, E } = require('../engines').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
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
  const r = await fetch(BASE + '/api/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cid: 'tm' + (++cid), ...body }) });
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j;
}
const refused = (p, status) => assert.rejects(p, e => e.status === status);
const L = require('./login.js')(BASE);
const cardIds = Object.values(seed.cards).filter(c => !c.location).slice(0, 200).map(c => c.id);
const us = name => ({ name, attrs: { str: 1, end: 1, mag: 1, act: 1 }, style: 'g', arch: '武术家', abilities: [] });

(async () => {
  try {
    await start();
    const key = MASTER;
    const host = (room, action) => post('room/act', { room, key, action });
    const state = async (room, q) => (await fetch(BASE + '/api/room/state?room=' + room + '&' + q)).json();
    const make = async (names, bots, flow = true) => {
      const seats = names.map(name => ({ name })).concat(Array.from({ length: bots }, (_, i) => ({ name: '电脑' + i, bot: true })));
      const { id: room } = await post('room/create', { key, name: '御主房', cardIds, flow, config: { seats: seats.length, packSize: 8, picks: 4, keep: 3 }, seats });
      const who = []; for (const name of names) who.push(await L.join(room, { name }, key));
      return { room, who };
    };
    const draft = async (room, who) => {
      await host(room, { type: 'start' });
      for (let k = 0; k < 80; k++) {
        if (['building', 'done'].includes((await state(room, 'key=' + key)).phase)) return;
        for (const w of who) await host(room, { type: 'auto', seat: w.seat }).catch(() => {});
      }
      throw new Error('轮抓没走完');
    };
    const build = async (room, w) => {
      const v = await state(room, 'token=' + w.token), b = v.seats[w.seat].build;
      const pts = E.servantPoints(b), ks = ['str', 'end', 'agi', 'mag', 'luk'];
      const attrs = Object.fromEntries(ks.map((k, i) => [k, Math.floor(pts / 5) + (i < pts % 5 ? 1 : 0)]));
      await post('room/act', { room, token: w.token, action: { type: 'build', submit: true, build: { ...b, attrs, tactic: { r: 8, g: 8, b: 8 }, trueName: v.cards[v.seats[w.seat].kept[0]].character, relic: '从者自己写的', berserkColor: 'r', casterOpt: '1' } } });
    };
    const card = name => ({ title: '', name, arch: '武术家', attrs: { str: 1, end: 1, mag: 1, act: 1 }, style: 'g', choice: {}, abil: { martial0: '【直拳】[CD2]\n造成2点伤害' }, artRoll: [], artPick: [] });

    const { room, who: [a, b] } = await make(['甲', '乙'], 1);
    const act = (who, action) => post('room/act', { room, token: who.token, action });
    const ses = {}; for (const n of ['丙', '丁', '戊', '己']) ses[n] = await L.sessionFor(n);
    const enter = n => post('room/master', { room, session: ses[n] });
    await refused(post('room/master', { room, session: await L.sessionFor('甲') }), 409);
    const c = await enter('丙'), d = await enter('丁'), e = await enter('戊');
    assert.equal((await enter('丙')).token, c.token, '再进一次还是同一个人');
    await refused(enter('己'), 409);
    let v = await state(room, 'token=' + c.token);
    assert.equal(v.flow.me.st, 'empty'); assert.equal(v.cards, undefined, '没配对的御主看不到牌');
    assert.equal(v.flow.masters[1].u, undefined); ok('御主不占座位进房间，人满就不收');

    // 一审
    await refused(act(c, { type: 'pick', card: 'x' }), 403);
    await act(c, { type: 'masterCard', u: card('丙卡') });
    v = await state(room, 'key=' + key); const id = n => v.flow.masters.find(m => m.name.startsWith(n)).id;
    await host(room, { type: 'masterReview', id: id('丙'), ok: false, note: '太强了' });
    v = await state(room, 'token=' + c.token); assert.equal(v.flow.me.st, 'back'); assert.equal(v.flow.me.note, '太强了');
    await refused(host(room, { type: 'masterReview', id: (await state(room, 'key=' + key)).flow.masters[1].id, ok: true }), 409);
    await act(c, { type: 'masterCard', u: card('丙卡') }); await act(d, { type: 'masterCard', u: card('丁卡') }); await act(e, { type: 'masterCard', u: card('戊卡') });
    v = await state(room, 'key=' + key);
    await host(room, { type: 'masterReview', id: id('丙'), ok: true }); await host(room, { type: 'masterReview', id: id('丁'), ok: true });
    await refused(act(c, { type: 'masterCard', u: card('偷换') }), 409); ok('一审：退回带原因，改了再交，通过后不能偷换');

    await draft(room, [a, b]);
    await refused(host(room, { type: 'relicStart' }), 409); await refused(host(room, { type: 'relicWrite', seat: a.seat, text: 'x' }), 409);
    await build(room, a); await build(room, b);
    await refused(host(room, { type: 'relicStart' }), 409);
    await host(room, { type: 'masterReview', id: id('戊'), ok: true });
    await refused(host(room, { type: 'relicStart' }), 409);
    for (const w of [a, b]) await host(room, { type: 'relicWrite', seat: w.seat, text: '旧怀表' + w.seat });
    await refused(host(room, { type: 'relicStart' }), 409); await host(room, { type: 'relicWrite', seat: 2, text: '电脑的怀表' });
    await refused(act(a, { type: 'relicWrite', seat: a.seat, text: '自己写' }), 400);
    assert.equal((await state(room, 'token=' + c.token)).flow.relicText, undefined);
    await host(room, { type: 'relicStart' }); await refused(enter('己'), 409); ok('从者全交卡、御主全过一审、GM 写好信物才能开抓');

    // 盲抓：三位御主、两位真人从者，电脑从者补一件
    const toks = { [c.token]: c, [d.token]: d, [e.token]: e };
    for (let k = 0; k < 3; k++) {
      const seen = await Promise.all(Object.values(toks).map(w => state(room, 'token=' + w.token)));
      const i = seen.findIndex(x => x.flow.turn?.mine); assert.ok(i >= 0);
      const v0 = seen.find(x => x.flow.me && x.flow.relics.every(r => !r.mine));
      assert.ok(v0.flow.relics.filter(r => !r.opened).every(r => r.relic && r.owner === undefined && r.seat === undefined && r.trueName === undefined && r.cls === undefined), '能看到信物，看不到是谁的');
      const me = Object.values(toks)[i], other = Object.values(toks)[(i + 1) % 3];
      await refused(act(other, { type: 'relic', n: 0 }), 409);
      if (k === 2) await host(room, { type: 'relicFor' });
      else await act(me, { type: 'relic', n: seen[i].flow.relics.findIndex(r => !r.opened) });
      v = await state(room, 'token=' + me.token);
      assert.equal(v.partner, true); const r = v.flow.relics.find(x => x.mine); me.seat = r.seat;
      if (r.seat < 2) assert.equal(r.relic, '旧怀表' + r.seat);
    }
    assert.deepEqual([c, d, e].map(x => x.seat).sort(), [0, 1, 2]);
    v = await state(room, 'token=' + a.token); assert.equal(v.flow.done, true); assert.equal(v.flow.relics.filter(r => r.trueName !== undefined).length, 1, '别组的从者信息看不到');
    ok('轮流盲抓，抓到谁就和谁一组；GM 能替不在的人抓');

    // GM 写模组，御主挑一个
    const mine = [c, d, e].find(x => x.seat === a.seat), bot = [c, d, e].find(x => x.seat === 2);
    const mod = (id, name, edits, usurper = us(name)) => ({ id, name, edits, usurper });
    await refused(act(a, { type: 'modulePick', id: 'Pa' }), 409);
    await refused(act(a, { type: 'setUsurper', usurper: us('绕过') }), 409);
    await refused(act(mine, { type: 'build', build: {} }), 403);
    await refused(act(mine, { type: 'modulePick', id: 'Pa' }), 409);
    await refused(act(mine, { type: 'moduleSend', seat: a.seat, modules: [] }), 403);
    await host(room, { type: 'moduleSave', seat: a.seat, modules: [{ id: 'Pa', name: '月下', edits: { martial0: '【崩拳】[CD1]', 'x y': '乱写' } }] });
    v = await state(room, 'key=' + key); assert.deepEqual(v.flow.finals[a.seat].modules, [{ id: 'Pa', name: '月下', edits: { martial0: '【崩拳】[CD1]' } }]);
    v = await state(room, 'token=' + mine.token); assert.equal(v.flow.final.st, 'write'); assert.deepEqual(v.flow.final.modules, [], '没发出来的看不到');
    await refused(host(room, { type: 'moduleSend', seat: a.seat, modules: [] }), 400);
    await refused(host(room, { type: 'moduleSend', seat: a.seat, modules: [mod('Pa', ' ', { martial0: 'x' }, us('x'))] }), 400);
    await refused(host(room, { type: 'moduleSend', seat: a.seat, modules: [mod('Pa', '空的', {})] }), 400);
    const two = [mod('Pa', '月下', { martial0: '【崩拳】[CD1]' }), mod('Pb', '灰塔', { spell0: '【愈光】回复5HP', martial0: '【直拳】' })];
    await host(room, { type: 'moduleSend', seat: a.seat, modules: two, note: '二选一' });
    v = await state(room, 'token=' + mine.token);
    assert.equal(v.flow.final.st, 'pick'); assert.equal(v.flow.final.note, '二选一'); assert.deepEqual(v.flow.final.modules.map(x => x.name), ['月下', '灰塔']);
    assert.ok(v.flow.final.modules.every(x => x.usurper === undefined));
    assert.equal(v.flow.finals, undefined); assert.equal((await state(room, 'token=' + b.token)).flow.final.modules.length, 0, '看不到别组的');
    await refused(host(room, { type: 'moduleSave', seat: a.seat, modules: [] }), 409);
    await refused(act(a, { type: 'modulePick', id: 'Pa' }), 409); await refused(act(mine, { type: 'modulePick', id: 'Pz' }), 400);
    await act(mine, { type: 'modulePick', id: 'Pa' });
    await refused(act(mine, { type: 'moduleAsk', note: ' ' }), 400);
    await act(mine, { type: 'moduleAsk', note: '想要抽牌' });
    v = await state(room, 'key=' + key); assert.equal(v.flow.finals[a.seat].st, 'write'); assert.equal(v.flow.finals[a.seat].ask, '想要抽牌'); assert.equal(v.flow.finals[a.seat].modules.length, 2);
    assert.deepEqual(v.usurperSent || [], [], '请 GM 再改后，之前选的不算');
    await host(room, { type: 'moduleSend', seat: a.seat, modules: two }); await host(room, { type: 'moduleRecall', seat: a.seat });
    await refused(act(mine, { type: 'modulePick', id: 'Pa' }), 409);
    await host(room, { type: 'moduleSend', seat: a.seat, modules: two });
    await act(mine, { type: 'modulePick', id: 'Pa' }); await act(mine, { type: 'modulePick', id: 'Pb' });
    await refused(host(room, { type: 'moduleBack', seat: a.seat, note: 'x' }), 409);
    await refused(host(room, { type: 'modulePass', seat: 2, usurper: us('跳过') }), 400);
    await refused(host(room, { type: 'moduleSend', seat: 2, modules: [mod('Pe', '没改', { martial0: '【直拳】[CD2]\n造成2点伤害' })] }), 400);
    await refused(post('game/create', { key, fromRoom: room }), 409);
    await host(room, { type: 'moduleSend', seat: 2, modules: [mod('Pe', '电脑的御主', { martial0: '【重拳】' })] }); await host(room, { type: 'moduleFor', seat: 2, id: 'Pe' });
    await refused(post('game/create', { key, fromRoom: room }), 409);
    const settle = async name => { await host(room, { type: 'moduleSend', seat: b.seat, modules: [mod('Pf', name, { martial0: '【重拳】' })] }); await host(room, { type: 'moduleFor', seat: b.seat, id: 'Pf' }); };
    await settle('乙的'); ok('GM 写模组、收回再改；御主挑一个、换一个、请 GM 再改；不能跳过');

    const { id: game } = await post('game/create', { key, fromRoom: room });
    const g = async () => (await fetch(BASE + '/api/game/state?game=' + game + '&key=' + key)).json();
    assert.deepEqual((await g()).groups.map(x => x.units.u.name), ['灰塔', '乙的', '电脑的御主']);
    await host(room, { type: 'moduleRecall', seat: b.seat }); await refused(post('game/act', { game, key, action: { type: 'start' } }), 409);
    await settle('补审');
    assert.equal((await g()).groups[1].units.u.name, '补审');
    await refused(host(room, { type: 'relicReset' }), 409);
    await post('game/act', { game, key, action: { type: 'start' } });
    await refused(host(room, { type: 'moduleRecall', seat: b.seat }), 409);
    const roles = async i => (await g()).players['g' + i].map(x => x.role).sort().join('');
    assert.equal(await roles(0), 'su'); assert.equal(await roles(2), 'u');
    v = await state(room, 'token=' + bot.token); assert.equal(v.gameSeat.group, 'g2');
    assert.equal((await post('game/join', { game, group: 'g2', role: 'u', session: ses[['丙', '丁', '戊'][[c, d, e].indexOf(bot)]] })).role, 'u');
    assert.equal(await roles(2), 'u'); ok('进对局：各归各人，电脑从者也能配真人御主，开战前能补审');

    // 各管各的角色：队友在线时不能替 TA 动手，掉线了才行
    const listen = async tok => { const ac = new AbortController(); const r = await fetch(BASE + '/api/game/events?game=' + game + '&token=' + tok, { signal: ac.signal }); r.body.getReader().read().catch(() => {}); return () => ac.abort(); };
    const seatOf = async w => (await state(room, 'token=' + w.token)).gameSeat;
    const sTok = (await seatOf(a)).token, uSeat = await seatOf(mine);
    const uTok = (uSeat.token || (await post('game/join', { game, group: uSeat.group, role: 'u', session: ses[['丙', '丁', '戊'][[c, d, e].indexOf(mine)]] })).token);
    const view = async tok => (await fetch(BASE + '/api/game/state?game=' + game + '&token=' + tok)).json();
    const useAs = (tok, unit) => post('game/act', { game, token: tok, action: { type: 'self', unit, field: 'mp', delta: 1 } }).catch(e => { if (e.status === 403) throw e; }); // 开局可能正等着别的选择，这里只看准不准动手
    await useAs(sTok, 'u'); assert.equal((await view(sTok)).mate, undefined);
    const offU = await listen(uTok);
    assert.equal((await view(sTok)).mate.role, 'u'); await refused(useAs(sTok, 'u'), 403); await useAs(sTok, 's');
    await useAs(uTok, 's'); const offS = await listen(sTok); await refused(useAs(uTok, 's'), 403); await useAs(uTok, 'u');
    offU(); offS(); for (let k = 0; k < 40 && (await view(sTok)).mate; k++) await new Promise(r => setTimeout(r, 50));
    await useAs(sTok, 'u'); ok('队友在线时各管各的，掉线了才能代劳');

    // 没有御主的房间：从者自己带卡，同样要二审；重抓会清掉分组
    const x = await make(['庚', '辛'], 0), act2 = (w, action) => post('room/act', { room: x.room, token: w.token, action });
    const m = await post('room/master', { room: x.room, session: ses['丙'] });
    await act2(m, { type: 'masterCard', u: card('丙卡') });
    await host(x.room, { type: 'masterReview', id: (await state(x.room, 'key=' + key)).flow.masters[0].id, ok: true });
    await draft(x.room, x.who); for (const w of x.who) await build(x.room, w);
    for (const w of x.who) await host(x.room, { type: 'relicWrite', seat: w.seat, text: '匕首' });
    await host(x.room, { type: 'relicStart' }); await host(x.room, { type: 'relicFor' });
    await host(x.room, { type: 'relicReset' });
    v = await state(x.room, 'token=' + m.token); assert.equal(v.flow.relics, null); assert.equal(v.flow.me.st, 'ok', '重抓后御主还在');
    await act2(m, { type: 'masterLeave' }); assert.match((await state(x.room, 'token=' + m.token)).error, /不在这个房间/);
    await host(x.room, { type: 'relicStart' });
    await act2(x.who[0], { type: 'cardSubmit', u: card('自带') }); await refused(act2(x.who[0], { type: 'cardSubmit', u: card('偷换') }), 409);
    await host(x.room, { type: 'moduleBack', seat: x.who[0].seat, note: '重写' });
    v = await state(x.room, 'token=' + x.who[0].token); assert.equal(v.flow.final.st, 'back'); assert.equal(v.flow.final.note, '重写');
    await act2(x.who[0], { type: 'cardSubmit', u: card('自带') });
    await host(x.room, { type: 'moduleSend', seat: x.who[0].seat, modules: [mod('Pc', '自带', { martial0: '【重拳】' })] });
    await act2(x.who[0], { type: 'modulePick', id: 'Pc' });
    assert.deepEqual((await state(x.room, 'key=' + key)).usurperSent, [x.who[0].seat]); ok('没有御主时从者自己带卡，也走二审；GM 可以全部重抓');

    // 旧界面建的房间没有这条线，照旧直接绑
    const old = await make(['壬', '癸'], 0, false);
    await refused(post('room/master', { room: old.room, session: ses['丙'] }), 409);
    await draft(old.room, old.who);
    await post('room/act', { room: old.room, token: old.who[0].token, action: { type: 'setUsurper', usurper: us('直接绑') } });
    assert.deepEqual((await state(old.room, 'key=' + key)).usurperSent, [old.who[0].seat]); ok('旧房间照旧');
    await stop(); fs.rmSync(DATA, { recursive: true, force: true });
    console.log('御主审核和盲抓信物测试通过');
  } catch (e) { console.error(e); process.exitCode = 1; await stop(); }
})();
