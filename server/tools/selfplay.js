'use strict';
/* AI 自动对打：随机组卡、全程不需要GM，用来检查技能脚本和估计每项能力的强弱
 *   node server/tools/selfplay.js [--games 400] [--keep 7] [--pool script|auto|all] [--seed 1] [--top 15] [--rounds 20] [--map 40] [--jobs 4] [--json 文件]
 * 局数到回合上限还没分出胜负时，由活着的组平分得分。AI打法很粗，结果只能当参考。
 * 每组随机一个职阶，带上它的两项职阶技能；--class 0 不带
 * map：地图上散落几项能力（战斗后替换、技能获取都从这里抽；0=没有），能自动结算的地点大奖也会放上
 * pool：script=只用有脚本的；auto=有脚本＋解析能全自动的（默认）；all=全部素材（没自动化的技能等于白板，强弱不可信） */
const path = require('node:path'); const fs = require('node:fs');
const os = require('node:os'); const { fork } = require('node:child_process');
const { Gm, AN, R: RULES, seed: LIB } = require('../engines.js').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const N = +arg('games', 400), KEEP = +arg('keep', 7), POOL = arg('pool', 'auto'), SEED = +arg('seed', 1), TOP = +arg('top', 15), MAXR = +arg('rounds', 20), MAPN = +arg('map', 40), CLS = +arg('class', 1);
let rs = 0; const reseed = s => { rs = s >>> 0; };
const rnd = () => { let a = rs = (rs + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (arr, n) => { const a = arr.slice(); for (let i = 0; i < n; i++) { const j = i + Math.floor(rnd() * (a.length - i)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };

const seen = new Set();
const usable = c => {
  if (seen.has(c.name + c.body)) return false; seen.add(c.name + c.body);
  const r = AN.analyze(c.name, c.body || '', c.fx || '');
  return POOL === 'all' || !!r.script || (POOL === 'auto' && r.stat.gm === 0 && r.stat.auto > 0);
};
const pool = Object.values(LIB.cards).filter(c => !c.location && usable(c)), prizes = Object.values(LIB.cards).filter(c => c.location && usable(c));
const item = c => ({ name: c.name, body: c.body, fx: c.fx || '', type: c.type, hr: c.hr, character: c.character });
const LOCS = Gm.MAPS.chains.nodes.map(n => n.id);

function play(seed) {
  reseed(Math.imul(seed, 2654435761)); // 每局自带种子：不管分几个进程，结果都一样
  const locs = pick(LOCS, 4);
  const builds = locs.map(() => pick(pool, KEEP));
  const field = MAPN ? pick(pool, MAPN).map(item) : [];
  const kinds = builds.map(() => (CLS ? pick(RULES.classes, 1)[0] : { id: 'Saber', abilities: [] })), opt = n => (n === '狂化' ? pick(['r', 'g', 'b'], 1)[0] : n === '阵地作成' ? pick(['1', '2'], 1)[0] : '');
  const g = Gm.newGame({ seed, mapId: 'chains', pool: field, prizes: MAPN ? prizes.map(c => ({ ...item(c), location: c.location })) : [], groups: builds.map((b, i) => ({
    name: 'G' + i, start: locs[i],
    servant: { trueName: 'x', cls: kinds[i].id, attrs: { str: 2, end: 2, agi: 2, mag: 2, luk: 2 }, tactic: { r: 8, g: 8, b: 8 }, abilities: b.map(c => ({ name: c.name, body: c.body, fx: c.fx || '', type: c.type, hr: c.hr, character: c.character })).concat(kinds[i].abilities.map(a => ({ name: a.name, body: a.text, type: 'class', opt: opt(a.name) }))) },
    usurper: { name: 'u', attrs: { str: 1, end: 1, mag: 1, act: 2 }, style: ['r', 'g', 'b'][i % 3] },
  })) });
  g.headless = true; g.groups.forEach(x => { x.bot = { s: true, u: true }; });
  const GM = { gm: true }; let asks = 0, used = 0, idle = 0;
  const log = g.log; const push = log.push.bind(log); log.push = e => { if (/^GM请结算/.test(e.text)) asks++; return push(e); };
  Gm.act(g, GM, { type: 'start' });
  for (let i = 0; i < 20000 && g.phase !== 'over' && g.round <= MAXR; i++) {
    const r = Gm.botAct(g);
    if (r) { idle = 0; if (r.type === 'ability') used++; continue; }
    if (++idle > 3) throw new Error(`卡住：第${g.round}回合 ${g.phase}`);
    Gm.act(g, GM, { type: 'advance' });
  }
  for (const grp of g.groups) for (const u of Object.values(grp.units)) for (const k of ['hp', 'mp', 'extraMp', 'hpMax', 'dmg', 'handLimit']) if (!Number.isFinite(u[k])) throw new Error(`${u.ref} 的 ${k} 变成了 ${u[k]}`);
  const live = g.phase === 'over' ? g.groups.filter(x => x.id === g.winner) : g.groups.filter(x => x.alive);
  return { over: g.phase === 'over', score: g.groups.map(x => (live.includes(x) ? 1 / live.length : 0)), builds, kinds: kinds.map(k => k.id), rounds: g.round, asks, used, swaps: g.groups.reduce((n, x) => n + (x.units.s.swaps || 0), 0) };
}

const JOBS = Math.max(1, Math.min(+arg('jobs', 4), os.cpus().length - 1, N));
const child = process.argv.includes('--part');
const t0 = Date.now(), st = new Map(), cs = {}, sum = { done: 0, rounds: 0, asks: 0, used: 0, swaps: 0, err: {} };
const at = new Map(pool.map((c, i) => [c, i]));
function run(from, to) { for (let i = from; i < to; i++) {
  let r; try { r = play(SEED * 100000 + i); } catch (e) { const k = e.message.split('\n')[0]; (sum.err[k] ||= []).push(SEED * 100000 + i); continue; }
  sum.rounds += r.rounds; sum.asks += r.asks; sum.used += r.used; sum.swaps += r.swaps;
  if (r.over) sum.done++;
  r.builds.forEach((b, gi) => b.forEach(c => { const s = st.get(c) || { n: 0, w: 0 }; s.n++; s.w += r.score[gi]; st.set(c, s); })); if (CLS) r.kinds.forEach((k, gi) => { const s = cs[k] ||= { n: 0, w: 0 }; s.n++; s.w += r.score[gi]; });
} }
function report() {
const errs = Object.entries(sum.err), ran = N - errs.reduce((t, [, v]) => t + v.length, 0);
console.log(`素材池 ${pool.length} 项，地图上 ${MAPN} 项＋大奖 ${MAPN ? prizes.length : 0} 项，每组 ${KEEP} 项；${N} 局用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
console.log(`${MAXR}回合内打出唯一胜者 ${sum.done}/${N}（其余由活着的组平分得分），平均 ${(sum.rounds / ran).toFixed(1)} 回合，每局AI主动用技能 ${(sum.used / ran).toFixed(1)} 次、替换能力 ${(sum.swaps / ran).toFixed(1)} 次，每局要GM结算 ${(sum.asks / ran).toFixed(1)} 次`);
for (const [k, v] of errs) console.log(`出错 ${v.length} 局：${k}（种子 ${v.slice(0, 3)}）`);
// 得分率：独胜=1，到回合上限时活着的组平分。向 25% 收缩（相当于先垫 40 局平均成绩），样本少的不会冲到两头
const rows = [...st].map(([c, s]) => ({ name: c.name, type: c.type, hr: !!c.hr, n: s.n, win: s.w / s.n, adj: (s.w + 10) / (s.n + 40), se: Math.sqrt(0.1875 / s.n) })).sort((a, b) => b.adj - a.adj);
const show = r => `  ${(r.win * 100).toFixed(1).padStart(5)}% ±${(r.se * 196).toFixed(0)}  ${r.hr ? '★' : ' '}${r.name}（${r.n}局）`;
console.log(`\n得分率最高（平均 25%）\n${rows.slice(0, TOP).map(show).join('\n')}\n\n得分率最低\n${rows.slice(-TOP).reverse().map(show).join('\n')}`);
const ks = Object.entries(cs).sort((a, b) => b[1].w / b[1].n - a[1].w / a[1].n).map(([k, s]) => `${k} ${(s.w / s.n * 100).toFixed(0)}%`); if (ks.length) console.log(`\n各职阶得分率（每个约 ${Math.round(N * 4 / ks.length)} 组）：${ks.join('，')}`);
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(rows, null, 1));
}

if (child) {
  run(+arg('from'), +arg('to'));
  process.send({ sum, cs, st: [...st].map(([c, s]) => [at.get(c), s]) }, () => process.exit(0));
} else if (JOBS === 1) { run(0, N); report(); } else {
  let left = JOBS;
  for (let j = 0; j < JOBS; j++) {
    const p = fork(__filename, [...process.argv.slice(2), '--part', '--from', String(Math.floor(N * j / JOBS)), '--to', String(Math.floor(N * (j + 1) / JOBS))]);
    let got = false;
    p.on('message', m => {
      got = true;
      for (const k of ['done', 'rounds', 'asks', 'used', 'swaps']) sum[k] += m.sum[k];
      for (const k in m.sum.err) (sum.err[k] ||= []).push(...m.sum.err[k]);
      for (const k in m.cs) { const o = cs[k] ||= { n: 0, w: 0 }; o.n += m.cs[k].n; o.w += m.cs[k].w; }
      for (const [i, s] of m.st) { const c = pool[i], o = st.get(c) || { n: 0, w: 0 }; o.n += s.n; o.w += s.w; st.set(c, o); }
    });
    p.on('exit', code => { if (!got) { console.error(`子进程 ${j} 异常退出（${code}）`); process.exit(1); } if (!--left) report(); });
  }
}
