'use strict';
/* 地图：每张图的数据自洽（底图存在、连线两端都在图上、坐标在画面内），
 * 大厅里换地图时起始地点、篡者的地点牌、地点大奖都跟着换，AI 在每张图上都能正常打完几回合 */
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert');
const ROOT = path.join(__dirname, '..', '..');
const { Gm, seed: LIB } = require('../engines.js').loadEngines(path.join(ROOT, 'index.html'));
const GM = { gm: true };
const ok = m => console.log('✓ ' + m);

const ids = Object.keys(Gm.MAPS);
assert.ok(ids.length >= 9, '应有旧的两张 + 新的七张地图');
for (const id of ids) {
  const m = Gm.MAPS[id], names = m.nodes.map(n => n.id);
  assert.strictEqual(new Set(names).size, names.length, id + ' 地点重名');
  for (const e of m.edges) {
    assert.ok(names.includes(e.a) && names.includes(e.b), `${id} 的连线 ${e.a}—${e.b} 有地点不在图上`);
    assert.ok(['two', 'one', 'fall', 'block'].includes(e.type), `${id} 连线类型 ${e.type}`);
  }
  if (m.nw) {
    assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'map-bg', id + '.jpg')), id + ' 缺底图');
    for (const n of m.nodes) assert.ok(n.x > 0 && n.x < m.w && n.y > 0 && n.y < m.h, `${id} 的 ${n.id} 坐标出了画面`);
  }
}
ok(`${ids.length} 张地图数据自洽，新图都有底图`);

// 「仅侦查相邻」的图：无法通行的路两端能互相侦查，但不能走
{
  const g = Gm.newGame({ seed: 3, mapId: 'theater', groups: [{ name: 'A', start: '道具间', servant: {}, usurper: {} }, { name: 'B', start: '观众席', servant: {}, usurper: {} }] });
  assert.ok(Gm.scoutTargets(g, '道具间', 1).main.includes('化妆间'), '剧场：道具间能侦查化妆间');
  // 只有这种路能连到的地点（拉特兰、长安……）也要能侦查，不然谁都侦查不到
  for (const [mapId, from, to] of [['jianghu', '天策府', '长安'], ['terra', null, '拉特兰城'], ['dream', null, null]]) {
    const m = Gm.MAPS[mapId], g2 = Gm.newGame({ seed: 3, mapId, groups: [{ name: 'A', start: from || m.nodes[0].id, servant: {}, usurper: {} }] });
    for (const e of m.edges.filter(x => x.type === 'block')) for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) assert.ok(Gm.scoutTargets(g2, a, 1).main.includes(b), `${mapId}：${a} 能侦查 ${b}`);
    if (to) { assert.ok(m.edges.some(e => e.type === 'block' && (e.a === to || e.b === to))); assert.ok(!Gm.adjMoves(g2, m.edges.filter(e => e.type === 'block').map(e => (e.a === to ? e.b : e.b === to ? e.a : null)).find(Boolean)).some(x => x.to === to), `${mapId}：${to} 只能侦查，走不过去`); }
    for (const n of m.nodes) assert.ok(m.nodes.some(o => o.id !== n.id && Gm.scoutTargets(g2, o.id, 1).main.includes(n.id)), `${mapId}：没有任何地点能侦查到 ${n.id}`);
  }
  ok('无法通行的路两端能互相侦查，但走不过去；每个地点都有别处能侦查到它');
}

// 大厅换地图：起始地点、地点牌、大奖跟着换；换回来大奖回原地点
{
  const prizes = Object.values(LIB.cards).filter(c => c.location).slice(0, 6).map(c => ({ name: c.name, body: c.body, type: c.type, location: c.location }));
  const g = Gm.newGame({ seed: 5, mapId: 'chains', prizes, groups: ['A', 'B', 'C'].map((n, i) => ({ name: n, start: '', servant: {}, usurper: { name: 'u' + n } })) });
  const orig = g.prizes.map(z => z.location);
  for (const id of ['jianghu', 'terra', 'chains']) {
    Gm.act(g, GM, { type: 'setMap', mapId: id });
    const names = Gm.MAPS[id].nodes.map(n => n.id);
    for (const grp of g.groups) {
      assert.ok(names.includes(grp.loc), `${id}：${grp.name} 的位置 ${grp.loc} 不在图上`);
      const locs = grp.units.u.deck.filter(k => g.cards[k].kind === 'loc').map(k => g.cards[k].loc);
      assert.strictEqual(locs.length, names.length + 1, `${id}：地点牌应是每地点一张+起始地点一张`);
      assert.ok(locs.every(l => names.includes(l)), `${id}：地点牌里有别的图的地点`);
    }
    assert.ok(g.prizes.every(z => names.includes(z.location)), `${id}：大奖不在图上`);
  }
  assert.deepStrictEqual(g.prizes.map(z => z.location), orig, '换回原图后大奖回到原地点');
  assert.throws(() => Gm.act(g, GM, { type: 'setMap', mapId: 'nope' }), /没有这张地图/);
  ok('大厅换地图：起始地点、篡者地点牌、地点大奖都对上新图，换回来大奖回原处');
}

// 单人开局选落点：玩家落在选的地点，其他组不重叠；随机时不分到出不去的地点
{
  assert.strictEqual(Gm.waysOut('ascend', '窗外风景').length, 0, '窗外风景只进不出');
  const four = () => ['A', 'B', 'C', 'D', 'E', 'F'].map(n => ({ name: n, servant: {}, usurper: { name: 'u' + n } }));
  for (const id of ids) {
    const names = Gm.MAPS[id].nodes.map(n => n.id);
    for (const loc of names.concat(null)) {
      const g = Gm.newGame({ seed: 11 + names.indexOf(loc), mapId: id, groups: four() });
      Gm.placeStarts(g, loc);
      const at = g.groups.map(x => x.loc);
      if (loc) assert.strictEqual(at[0], loc, `${id}：没有落在 ${loc}`);
      assert.strictEqual(new Set(at).size, at.length, `${id}：落点重叠`);
      assert.ok(at.slice(loc ? 1 : 0).every(l => Gm.waysOut(id, l).length), `${id}：随机分到了出不去的地点`);
      for (const grp of g.groups) {
        const locs = grp.units.u.deck.filter(k => g.cards[k].kind === 'loc').map(k => g.cards[k].loc);
        assert.strictEqual(locs.filter(l => l === grp.loc).length, 2, `${id}：起始地点应有两张地点牌`);
        assert.strictEqual(new Set(locs).size, names.length, `${id}：每个地点至少一张地点牌`);
      }
    }
  }
  const g = Gm.newGame({ seed: 1, mapId: 'terra', groups: four() });
  assert.throws(() => Gm.placeStarts(g, '海底'), /没有「海底」/);
  Gm.act(g, GM, { type: 'start' });
  assert.throws(() => Gm.placeStarts(g, '龙门'), /开局后/);
  ok('单人开局选落点：每张图每个地点都能选，其他组不重叠、不落在出不去的地点');
}

// 线索墙的红绳按底图：伦敦、巴比伦、柏林是两段，阿卡迪亚岛不连柏林
{
  const g = Gm.newGame({ seed: 2, mapId: 'cityboard', groups: [{ name: 'A', start: '巴比伦', servant: {}, usurper: {} }] });
  const to = l => Array.from(Gm.adjMoves(g, l), x => x.to).sort();
  assert.deepStrictEqual(to('巴比伦'), ['伦敦', '佛罗伦萨', '柏林', '阿卡迪亚岛'].sort());
  assert.deepStrictEqual(to('切尔诺贝利'), ['无锡', '浮空城乌罗邦', '燃烧的冬木市', '佛罗伦萨'].sort());
  assert.ok(to('无锡').includes('燃烧的冬木市') && !to('柏林').includes('阿卡迪亚岛'));
  ok('线索墙连线和底图的红绳一致');
}

// 每张新图上 AI 对打 6 回合不出错、不卡住
for (const id of ids.filter(k => Gm.MAPS[k].nw)) {
  const names = Gm.MAPS[id].nodes.map(n => n.id);
  const g = Gm.newGame({ seed: 7, mapId: id, groups: [0, 1, 2, 3].map(i => ({ name: 'G' + i, start: names[i * 3], servant: { trueName: 'x', cls: 'Saber', attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 }, tactic: { r: 8, g: 8, b: 8 }, abilities: [] }, usurper: { name: 'u', attrs: { str: 1, end: 1, mag: 1, act: 2 }, style: 'r' } })) });
  g.headless = true; g.groups.forEach(x => { x.bot = { s: true, u: true }; });
  Gm.act(g, GM, { type: 'start' });
  let idle = 0; const moved = new Set();
  for (let i = 0; i < 20000 && g.phase !== 'over' && g.round <= 6; i++) {
    const r = Gm.botAct(g);
    g.groups.forEach(x => moved.add(x.loc));
    if (r) { idle = 0; continue; }
    assert.ok(++idle <= 3, `${id} 卡住：第${g.round}回合 ${g.phase}`);
    Gm.act(g, GM, { type: 'advance' });
  }
  assert.ok([...moved].every(l => names.includes(l)), `${id}：有组走到了图外`);
  assert.ok(moved.size > 4, `${id}：AI 好像没怎么移动（只到过 ${moved.size} 个地点）`);
}
ok('7 张新图上 AI 各打 6 回合，正常移动、不卡住');

console.log('\n全部通过');
