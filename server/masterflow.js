'use strict';
/* 御主这条线：交卡一审 → GM 给成卡的从者写信物 → 盲抓信物（抓到谁就和谁一组）→ GM 二审写模组 → 御主挑一个 → 绑定进对局。
 * 模组 = GM 起的名字 + 任选几条技能的新写法，对着每位御主的卡单独写。
 * 和轮抓并行：一审随时能做，从者全部交卡、信物写好后才能开抓。模组必须有，没定好不能开对局。状态都放在 room.flow 里。 */

module.exports = function masterFlow({ fail, str, token, shortId, shuffled, cleanMaster, cleanUsurper, setPartner, bindUsurper, teamOpen, closeCredential, isOnline }) {
  const create = () => ({ masters: [], relics: null, relicText: {}, finals: {} });
  /** 第一版用的是固定模组表，那时开的房间换成现在的写法 */
  function upgrade(f) {
    if (f) f.relicText ||= {};
    if (!f || !f.modules) return;
    delete f.modules;
    for (const seat of Object.keys(f.finals)) f.finals[seat] = fresh(f.finals[seat].u);
  }
  // st：write GM 在写 / pick 等御主挑 / ok 定了 / back 自带的卡被退回
  const fresh = u => ({ u, st: 'write', modules: [], picked: null, ask: '', note: '' });
  const byToken = (room, t) => (t && room.flow ? room.flow.masters.find(m => m.token === t) || null : null);
  const byId = (room, id) => room.flow.masters.find(m => m.id === id) || fail(404, '没有这位篡者');
  const built = room => room.state.seats.every(s => s.bot || (s.build && s.build.submitted));
  const turnOf = r => r.order.find(t => !Object.values(r.open).includes(t)) || null;
  const done = room => !!room.flow.relics && !turnOf(room.flow.relics);
  const seatOf = (room, m) => (Object.hasOwn(room.tokens, m.token) ? room.tokens[m.token] : null);
  const isOpen = room => !!room.flow && !room.flow.relics && ['lobby', 'leftover', 'drafting', 'scramble', 'wishes', 'keeping', 'building', 'done'].includes(room.state.phase);

  function join(room, acc) {
    if (!room.flow) fail(409, '这个房间没有篡者席');
    const mine = room.flow.masters.find(m => m.account === acc.id);
    if (mine) return mine;
    if (!isOpen(room)) fail(409, '已经开始盲抓信物，不能再加入');
    if (room.flow.masters.length >= room.state.seats.length) fail(409, '篡者已经满了');
    const m = { id: shortId('M'), token: token(), account: acc.id, name: acc.name, u: null, st: 'empty', note: '' };
    room.flow.masters.push(m);
    return m;
  }
  const relicText = (room, seat) => room.flow.relicText?.[seat] ?? str(room.state.seats[seat].build?.relic, 200);
  function choose(room, seat, id) {
    const x = room.flow.finals[seat], mod = x.modules.find(y => y.id === id) || fail(400, '没有这个模组');
    Object.assign(x, { st: 'ok', picked: mod.id });
    bindUsurper(room, seat, mod.usurper);
  }
  /** 还没定好模组的组；有人在的从者和有篡者的组都要有 */
  const missing = room => (!room.flow ? [] : room.state.seats.filter((s, i) => {
    const x = room.flow.finals[i];
    return (x || (!s.bot && room.taken[i])) && !(x && x.st === 'ok' && x.picked);
  }).map(s => s.name));
  function openRelic(room, m, n) {
    const r = room.flow.relics;
    if (!Number.isInteger(n) || n < 0 || n >= r.slots.length) fail(400, '没有这件信物');
    if (Object.hasOwn(r.open, n)) fail(409, '这件信物已经被抓走了');
    const seat = r.slots[n];
    r.open[n] = m.token;
    setPartner(room, seat, { token: m.token, name: m.name, account: m.account });
    room.flow.finals[seat] = fresh(m.u);
  }
  /** 离开或被移出：抓过的信物不再给别人，那一席的从者可以自己带篡者 */
  function remove(room, m, why) {
    const f = room.flow, seat = seatOf(room, m);
    if (seat != null) { setPartner(room, seat, null, why); delete f.finals[seat]; }
    else closeCredential('room:' + room.id, m.token, why);
    f.masters = f.masters.filter(x => x !== m);
    if (f.relics) {
      f.relics.order = f.relics.order.filter(t => t !== m.token);
      for (const k of Object.keys(f.relics.open)) if (f.relics.open[k] === m.token) f.relics.open[k] = 'gone';
    }
  }
  const cleanModule = m => ({
    id: /^[A-Za-z0-9]{2,24}$/.test((m && m.id) || '') ? m.id : shortId('P'), name: str(m && m.name, 30).trim(),
    edits: Object.fromEntries(Object.entries((m && m.edits) || {}).filter(([k]) => /^[a-zA-Z]{2,12}\d{1,2}$/.test(k)).slice(0, 30).map(([k, t]) => [k, str(t, 6000)])),
  });

  /** GM 的操作；不归这里管就返回 false */
  function gmAct(room, a) {
    const f = room.flow; upgrade(f);
    if (!['masterReview', 'masterRemove', 'relicStart', 'relicFor', 'relicReset', 'moduleSave', 'moduleSend', 'moduleRecall', 'moduleFor', 'moduleBack', 'relicWrite'].includes(a.type)) return false;
    if (!f) fail(409, '这个房间没有篡者审核');
    if (room.state.phase !== 'lobby' && ['building', 'done'].includes(room.state.phase) && !teamOpen(room)) fail(409, '对局已经开始，不能再改');
    if (a.type === 'masterReview') {
      const m = byId(room, a.id);
      if (f.relics) fail(409, '已经开始盲抓信物，技能请写进模组');
      if (!m.u) fail(409, '这位篡者还没交卡');
      m.st = a.ok ? 'ok' : 'back'; m.note = str(a.note, 500);
    } else if (a.type === 'masterRemove') remove(room, byId(room, a.id), 'GM 已将你移出房间');
    else if (a.type === 'relicWrite') {
      const s = room.state.seats[a.seat]; if (!s) fail(404, '没有这个座位');
      if (f.relics) fail(409, '已经开始盲抓信物');
      if (!s.bot && !s.build?.submitted) fail(409, '等这位从者交卡后再写信物');
      f.relicText[a.seat] = str(a.text, 200).trim();
    } else if (a.type === 'relicStart') {
      if (f.relics) fail(409, '已经开始盲抓信物');
      if (!teamOpen(room) || !built(room)) fail(409, '等所有从者交卡后才能盲抓信物');
      if (f.masters.some(m => m.st !== 'ok')) fail(409, '还有篡者没过一审');
      const seats = room.state.seats.map((s, i) => i), real = seats.filter(i => !room.state.seats[i].bot);
      const need = Math.max(0, f.masters.length - real.length);
      const spare = shuffled(seats.filter(i => room.state.seats[i].bot && f.relicText[i])).slice(0, need);
      if (f.masters.length && (real.some(i => !f.relicText[i]) || spare.length < need)) fail(409, '还有信物没写');
      for (const i of seats) if (f.relicText[i] && room.state.seats[i].build) room.state.seats[i].build.relic = f.relicText[i];
      for (const i of seats) if (room.partners?.[i]) setPartner(room, i, null, '');
      f.finals = {};
      f.relics = { slots: f.masters.length ? shuffled(real.concat(spare)) : [], order: shuffled(f.masters.map(m => m.token)), open: {} };
    } else if (a.type === 'relicFor') {
      const t = f.relics && turnOf(f.relics); if (!t) fail(409, '现在没有人要抓');
      const left = f.relics.slots.map((_, i) => i).filter(i => !Object.hasOwn(f.relics.open, i));
      openRelic(room, byToken(room, t), shuffled(left)[0]);
    } else if (a.type === 'relicReset') {
      if (!f.relics) fail(409, '还没开始盲抓信物');
      if (room.game) fail(409, '对局已经创建，不能重抓');
      for (const seat of Object.keys(room.partners || {})) setPartner(room, seat, null, '');
      for (const seat of Object.keys(f.finals)) bindUsurper(room, seat, null);
      f.relics = null; f.finals = {};
    } else {
      const x = f.finals[a.seat]; if (!x) fail(404, '这一组还没有篡者');
      const list = Array.isArray(a.modules) ? a.modules.slice(0, 8) : [];
      if (a.type === 'moduleSave') {
        if (x.st !== 'write') fail(409, '模组已经发出去了，先收回再改');
        x.modules = list.map(cleanModule);
        return true;
      }
      if (a.type === 'moduleSend') {
        if (!list.length) fail(400, '至少写一个模组');
        const next = list.map(m => ({ ...cleanModule(m), usurper: cleanUsurper(m.usurper) }));
        if (next.some(m => !m.name)) fail(400, '每个模组都要有名字');
        if (next.some(m => !m.usurper || !Object.entries(m.edits).some(([k, t]) => t.trim() !== String(x.u?.abil?.[k] ?? '').trim()))) fail(400, '每个模组至少改一条技能');
        if (new Set(next.map(m => m.id)).size !== next.length) fail(400, '模组编号重复了');
        Object.assign(x, { modules: next, st: 'pick', picked: null, ask: '' });
      } else if (a.type === 'moduleFor') {
        if (x.st !== 'pick') fail(409, '现在不用选模组');
        choose(room, a.seat, a.id);
        return true;
      } else if (a.type === 'moduleBack') {
        if (room.partners?.[a.seat]) fail(409, '抓到信物的篡者已经过了一审，直接写模组就行');
        Object.assign(x, { st: 'back', picked: null, ask: '' });
      } else Object.assign(x, { st: 'write', picked: null });
      if (a.type !== 'moduleRecall') x.note = str(a.note, 500);
      bindUsurper(room, a.seat, null);
    }
    return true;
  }

  /** 篡者（和自己带篡者的从者）的操作；返回 false 表示交回给轮抓处理 */
  function act(room, who, a) {
    const f = room.flow; if (!f) return false;
    upgrade(f);
    const m = who.master;
    if (a.type === 'setUsurper') fail(409, '这个房间的篡者要先过 GM 审核');
    if (['cardSubmit', 'modulePick', 'moduleAsk'].includes(a.type)) {
      if (who.seat == null || !done(room)) fail(409, '先抓完信物');
      if (!teamOpen(room)) fail(409, '对局已经开始，不能再改');
      const partner = room.partners?.[who.seat], x = f.finals[who.seat];
      if (partner && !who.partner) fail(409, '模组由你的篡者来选');
      if (a.type === 'cardSubmit') {
        if (partner) fail(409, '一审已经通过，要改请等 GM 写模组');
        if (x && x.st !== 'back') fail(409, '卡已经交给 GM 了');
        f.finals[who.seat] = fresh(cleanMaster(a.u));
        return true;
      }
      if (!x || !['pick', 'ok'].includes(x.st) || !x.modules.length) fail(409, 'GM 还没发模组');
      if (a.type === 'moduleAsk') {
        const ask = str(a.note, 500).trim(); if (!ask) fail(400, '写一下想怎么改');
        Object.assign(x, { st: 'write', picked: null, ask });
        bindUsurper(room, who.seat, null);
      } else {
        choose(room, who.seat, a.id);
      }
      return true;
    }
    if (!m) return false;
    if (a.type === 'masterCard') {
      if (f.relics || m.st === 'ok') fail(409, '一审已经通过，要改请等 GM 写模组');
      m.u = cleanMaster(a.u); m.st = 'sent'; m.note = '';
    } else if (a.type === 'relic') {
      if (!f.relics || turnOf(f.relics) !== m.token) fail(409, '还没轮到你');
      openRelic(room, m, a.n);
    } else if (a.type === 'masterLeave') {
      if (f.relics) fail(409, '已经开始盲抓信物，要离开请找 GM');
      remove(room, m, '你已离开房间');
      return 'left';
    } else fail(403, '篡者不能做这个操作');
    return true;
  }

  /** 引擎用的卡只留在服务器；没写完的模组只给 GM 看 */
  const shown = (x, gm) => (x ? { ...x, modules: gm || ['pick', 'ok'].includes(x.st) ? x.modules.map(({ id, name, edits }) => ({ id, name, edits })) : [] } : null);
  function view(room, who) {
    const f = room.flow; if (!f) return undefined;
    upgrade(f);
    const r = f.relics, seats = room.state.seats, m = who.master, turn = r && byToken(room, turnOf(r));
    return {
      open: isOpen(room), built: built(room), done: done(room),
      masters: f.masters.map(x => (who.gm
        ? { id: x.id, name: x.name, st: x.st, note: x.note, u: x.u, seat: seatOf(room, x), online: isOnline(room, x.token) }
        : { name: x.name, st: x.st })),
      turn: turn ? { name: turn.name, mine: turn === m } : null,
      // 信物写的是什么大家都看得到，没翻开时只有 GM 知道是谁的；翻开后大家知道谁和谁一组，从者是什么只给这一组看
      relics: r && r.slots.map((seat, i) => {
        const opened = Object.hasOwn(r.open, i), by = opened ? byToken(room, r.open[i]) : null, b = seats[seat].build || {};
        const mine = opened && (who.seat === seat);
        return { opened, relic: relicText(room, seat), by: by ? by.name : null, mine: !!mine, ...((opened || who.gm) && { seat, owner: seats[seat].name }),
          ...((mine || who.gm) && { trueName: str(b.trueName, 60), cls: b.cls || '' }) };
      }),
      me: m ? { name: m.name, st: m.st, note: m.note, u: m.u } : null,
      final: who.seat != null && !who.watch ? shown(f.finals[who.seat], false) : null,
      ...(who.gm && { relicText: f.relicText, missing: missing(room), finals: Object.fromEntries(Object.entries(f.finals).map(([seat, x]) => [seat, shown(x, true)])) }),
    };
  }
  return { create, join, byToken, isOpen, missing, cleanModule, gmAct, act, view };
};
