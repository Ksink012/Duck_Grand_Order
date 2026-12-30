/* 纯 JSON 连锁。栈顶在数组末尾，所有游戏效果由调用方结算。 */
(function (root) {
  'use strict';
  const copy = value => JSON.parse(JSON.stringify(value));

  function create(id) {
    return { id, frames: [], window: null, resolving: false, nextId: 1 };
  }

  function push(chain, frame) {
    const seq = chain.nextId++;
    const entry = { color: null, targets: [], payload: {}, ...frame, id: chain.id + ':' + seq, seq, status: 'pending' };
    chain.frames.push(entry);
    return entry;
  }

  function openWindow(chain, eligibleGroups, priorityGroup, triggerName) {
    const groups = [...new Set(eligibleGroups)];
    if (!groups.length) return (chain.window = null);
    // 加入响应后重新让过，但仍属同一时点。
    const usedFree = chain.window?.usedFree || {};
    return (chain.window = {
      id: chain.id + ':w' + chain.nextId++, priorityGroup: groups.includes(priorityGroup) ? priorityGroup : groups[0],
      eligibleGroups: groups, passedGroups: [], triggerName, usedFree,
    });
  }

  function pass(chain, groupId) {
    const w = chain.window;
    if (!w || w.priorityGroup !== groupId) throw new Error('当前没有让过的优先权');
    w.passedGroups.push(groupId);
    const groups = w.eligibleGroups, start = groups.indexOf(groupId);
    for (let i = 1; i < groups.length; i++) {
      const next = groups[(start + i) % groups.length];
      if (!w.passedGroups.includes(next)) {
        w.priorityGroup = next;
        return { closed: false, priorityGroup: next };
      }
    }
    chain.window = null;
    return { closed: true };
  }

  function negate(chain, frameId) {
    const f = chain.frames.find(f => f.id === frameId && f.status === 'pending');
    if (!f) return false;
    f.status = 'negated';
    return true;
  }

  function popNext(chain) {
    while (chain.frames.length) {
      const f = chain.frames.pop();
      if (f.status === 'negated') return f;
      if (f.status === 'pending') { f.status = 'resolving'; return f; }
    }
    return null;
  }

  function hasUsedFree(chain, unitRef, abilityId) {
    const used = chain.window?.usedFree;
    return !!used && Object.hasOwn(used, unitRef) && used[unitRef].includes(abilityId);
  }

  function markUsedFree(chain, unitRef, abilityId) {
    if (!chain.window || hasUsedFree(chain, unitRef, abilityId)) return false;
    const used = chain.window.usedFree;
    if (!Object.hasOwn(used, unitRef)) Object.defineProperty(used, unitRef, {
      value: [], writable: true, configurable: true, enumerable: true,
    });
    used[unitRef].push(abilityId);
    return true;
  }

  function freeze(value) {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }

  function snapshot(chain, gid) {
    if (!chain) return null;
    const { id, frames, window, resolving, nextId } = chain;
    const visible = frames.map(({ id, seq, kind, srcGroup, srcUnit, name, color, targets, status }) =>
      ({ id, seq, kind, srcGroup, srcUnit, name, color, targets, status }));
    const w = window && {
      id: window.id, priorityGroup: window.priorityGroup, eligibleGroups: window.eligibleGroups,
      passedGroups: window.passedGroups, triggerName: window.triggerName,
      usedFree: Object.fromEntries(Object.entries(window.usedFree).filter(([ref]) => ref.split(':')[0] === gid)),
    };
    return freeze(copy({ id, frames: visible, window: w, resolving, nextId }));
  }

  function emitEvent(g, type, payload = {}, vis = 'all') {
    const events = g.events ||= [];
    g.eventSeq ??= 0;
    const event = { seq: ++g.eventSeq, at: Date.now(), type, payload: copy(payload), vis: Array.isArray(vis) ? vis.slice() : vis };
    events.push(event);
    if (events.length > 200) events.splice(0, events.length - 200);
    return event;
  }

  function filterEvents(g, gid) {
    const list = copy((g.events || []).filter(e => e.vis === 'all' || (Array.isArray(e.vis) && e.vis.includes(gid))));
    // 打中别人能看到扣了几点，看不到对方还剩多少生命
    for (const { type, payload } of list) if (type === 'DAMAGE_DEALT' && String(payload.target).split(':')[0] !== gid) {
      delete payload.before;
      delete payload.after;
    }
    for (const { type, payload } of list) if (type === 'BATTLE_END' && payload.summary?.groups) for (const y of payload.summary.groups) if (y.id !== gid) for (const k of ['s', 'u']) if (y[k]) y[k] = { dead: y[k].dead };
    return list;
  }

  const api = { create, push, openWindow, pass, negate, popNext, markUsedFree, hasUsedFree, snapshot, emitEvent, filterEvents };
  root.SGChain = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
