'use strict';
/* 用AI自动对打训练轮抓AI：每项能力值多少、哪些放在一起更好
 *   node server/tools/drafttrain.js play --games 2000 --seed 1 --jobs 5 --out 目录     对打，每局一行写进 目录/种子-进程.jsonl
 *   node server/tools/drafttrain.js fit  --in 目录 --out 权重.json                      从对打结果算每项能力的强度
 *   node server/tools/drafttrain.js duel --w 权重.json --games 500 --seed 9 --jobs 5    新旧AI同桌轮抓，再拿抓到的牌对打
 * 对打规模和真人局一样：7组、每组7项能力，打到只剩一组（最多40回合）。只记谁在第几步退场，不记过程。 */
const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), { fork } = require('node:child_process');
const { E, Gm, AN, R: RULES, seed: LIB } = require('../engines.js').loadEngines(process.env.DGO_INDEX || path.join(__dirname, '..', '..', 'index.html'));
const cmd = process.argv[2], arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const N = +arg('games', 1000), SEED = +arg('seed', 1), MAXR = +arg('rounds', 40), JOBS = Math.max(1, Math.min(+arg('jobs', 4), os.cpus().length - 1));
let rs = 0; const reseed = s => { rs = Math.imul(s, 2654435761) >>> 0; };
const rnd = () => { let a = rs = (rs + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (arr, n) => { const a = arr.slice(); n = Math.min(n, a.length); for (let i = 0; i < n; i++) { const j = i + Math.floor(rnd() * (a.length - i)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };

// 同名同正文的条目只算一项
const key = c => c.name + '\n' + c.body, first = new Map();
const lib = Object.entries(LIB.cards).filter(([, c]) => !c.location).map(([id, c]) => Object.assign({ id }, c));
for (const c of lib) if (!first.has(key(c))) first.set(key(c), c.id);
const canon = c => first.get(key(c)), pool = lib.filter(c => canon(c) === c.id), packs = {};
for (const c of lib) (packs[c.pack || ''] ||= []).push(c);
const item = c => ({ name: c.name, body: c.body, fx: c.fx || '', type: c.type, hr: c.hr, character: c.character });

/** 打一局：返回每组退场的步数（没退场=null）、赢家 */
function battle(seed, groups, field) {
  const g = Gm.newGame({ seed, mapId: 'chains', pool: field, prizes: [], groups });
  g.headless = true; g.groups.forEach(x => { x.bot = { s: true, u: true }; });
  const GM = { gm: true }, out = g.groups.map(() => null); let idle = 0;
  Gm.act(g, GM, { type: 'start' });
  for (let i = 1; i < 80000 && g.phase !== 'over' && g.round <= MAXR; i++) {
    const r = Gm.botAct(g); if (r) idle = 0; else { if (++idle > 3) throw new Error(`卡住：第${g.round}回合 ${g.phase}`); Gm.act(g, GM, { type: 'advance' }); }
    g.groups.forEach((x, k) => { if (!x.alive && out[k] == null) out[k] = i; });
  }
  const win = g.phase === 'over' ? g.groups.findIndex(x => x.id === g.winner) : -1;
  if (win >= 0) g.groups.forEach((x, k) => { if (k !== win && out[k] == null) out[k] = 1e6; }); // 靠能力直接获胜：其他组同时算输
  return { out, win, round: g.round };
}
/** 随机属性和战术牌，和建卡时AI的分法一样 */
function randBuild(cls) {
  const attrs = { str: 0, end: 0, agi: 0, mag: 0, luk: 0 }, ks = Object.keys(attrs); let p = RULES.servantAttrs.points + (cls === 'Saber' ? 2 : 0);
  while (p > 0) { const k = ks[Math.floor(rnd() * 5)]; if (attrs[k] < 6) { attrs[k]++; p--; } }
  const r = 6 + Math.floor(rnd() * 7), gg = 6 + Math.floor(rnd() * (13 - (r - 6)));
  return { attrs, tactic: { r, g: gg, b: 24 - r - gg } };
}
const clsAb = c => c.abilities.map(a => ({ name: a.name, body: a.text, type: 'class', opt: a.name === '狂化' ? 'r' : a.name === '阵地作成' ? '2' : '' }));

function playOne(seed) {
  reseed(seed);
  // 一半局从全部素材里随机抽，一半局像真人局那样只用4个卡包（同一角色、同一套路的能力更容易凑到一起）
  const cards = rnd() < 0.5 ? pick(pool, 90) : [...new Map(pick(Object.keys(packs), 4).flatMap(p => packs[p]).map(c => [canon(c), c])).values()];
  const deal = pick(cards, cards.length), NG = 7, kinds = pick(RULES.classes, NG), locs = pick(Gm.MAPS.chains.nodes.map(n => n.id), NG);
  const ab = kinds.map((_, i) => deal.slice(i * 7, i * 7 + 7)), bs = kinds.map(k => randBuild(k.id));
  const r = battle(seed, ab.map((b, i) => ({ name: 'G' + i, start: locs[i], servant: { trueName: 'x', cls: kinds[i].id, attrs: bs[i].attrs, tactic: bs[i].tactic, abilities: clsAb(kinds[i]).concat(b.map(item)) }, usurper: { name: 'u', attrs: { str: 1, end: 1, mag: 1, act: 2 }, style: ['r', 'g', 'b'][i % 3] } })), deal.slice(NG * 7, NG * 7 + 40).map(item));
  return { s: seed, b: ab.map(b => b.map(canon)), c: kinds.map(k => k.id), a: bs.map(b => Object.values(b.attrs)), t: bs.map(b => Object.values(b.tactic)), o: r.out, w: r.win, r: r.round };
}

const jobs = (extra, onMsg, done) => { let left = JOBS; for (let j = 0; j < JOBS; j++) { const p = fork(__filename, [...process.argv.slice(2), '--part', String(j), ...extra]); let ok = false; p.on('message', m => { ok = true; onMsg(m); }); p.on('exit', c => { if (!ok || c) { console.error(`子进程 ${j} 异常退出（${c}）`); process.exitCode = 1; } if (!--left) done(); }); } };
const part = arg('part', null), range = () => { const j = +part; return [Math.floor(N * j / JOBS), Math.floor(N * (j + 1) / JOBS)]; };

if (cmd === 'play') {
  const dir = arg('out'); if (!dir) throw new Error('要写 --out 目录'); const t0 = Date.now();
  if (part == null) { fs.mkdirSync(dir, { recursive: true }); const err = {}; let n = 0, over = 0; jobs([], m => { n += m.n; over += m.over; for (const k in m.err) (err[k] ||= []).push(...m.err[k]); }, () => { console.log(`${n} 局，决出唯一胜者 ${over}，用时 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`); for (const k in err) console.log(`出错 ${err[k].length} 局：${k}（种子 ${err[k].slice(0, 3)}）`); }); }
  else {
    const f = fs.openSync(path.join(dir, `${SEED}-${part}.jsonl`), 'w'), [a, z] = range(), err = {}; let n = 0, over = 0, buf = '';
    for (let i = a; i < z; i++) { try { const r = playOne(SEED * 1e6 + i); n++; if (r.w >= 0) over++; buf += JSON.stringify(r) + '\n'; } catch (e) { (err[e.message.split('\n')[0]] ||= []).push(SEED * 1e6 + i); } if (buf.length > 60000 || i === z - 1) { fs.writeSync(f, buf); buf = ''; } }
    process.send({ n, over, err }, () => process.exit(0));
  }
}

// ---------- 从对打结果算强度 ----------
/* 每次有人退场，就看“在场的几组里为什么是它先走”（按局分层的 Cox 模型）：没退场的组只算还活着，不强行排名次。
 * 一组的实力 = 各项能力的强度相加 + 搭配加分 + 职阶、属性（只用来扣掉运气成分，不进轮抓AI）。样本少的能力自动往平均靠。 */
const TAGSKIP = /^(被动|自由|临时|抹消|宝具|CD\d*|冷却|消耗|轮抓|公屏|卡牌|战斗|.*动作.*|.*MP.*|.*HP.*|.*CD.*)$/;
const byId = new Map(lib.map(c => [c.id, c])), tagsOf = new Map(), df = {};
for (const c of pool) { const t = new Set([...String(c.body || '').matchAll(/\[([^\]\d]{1,8})\]/g)].map(m => m[1]).filter(x => !TAGSKIP.test(x))); tagsOf.set(c.id, t); for (const x of t) df[x] = (df[x] || 0) + 1; }
for (const t of tagsOf.values()) for (const x of [...t]) if (df[x] < 2 || df[x] > 30) t.delete(x);
const names = pool.filter(c => c.name.length >= 2).map(c => [c.id, c.name]);
const cites = new Map(pool.map(c => [c.id, new Set(names.filter(([id, n]) => id !== c.id && String(c.body || '').includes(n.length > 2 ? n : `【${n}】`)).map(x => x[0]))]));
/** 两项能力的搭配关系：同角色 / 共用少见词条 / 正文提到对方 */
const PAIR = ['同角色', '同词条', '点名'];
const pairOf = (a, b) => { const x = byId.get(a), y = byId.get(b), o = [0, 0, 0]; if (x.character && x.character === y.character) o[0] = 1; for (const t of tagsOf.get(a)) if (tagsOf.get(b).has(t)) { o[1] = 1; break; } if (cites.get(a).has(b) || cites.get(b).has(a)) o[2] = 1; return o; };
// 整套的结构：某一类能力越带越多时是越来越好还是互相抢资源（平方项）
const KIND = { 宝具: c => c.type === 'noble', 被动: c => /\[被动\]/.test(c.body), 耗MP: c => /<[^>]*MP/i.test(c.body), 耗牌: c => /<[^>]*[牌红绿蓝]/.test(c.body), 行动点: c => /<[^>]*行动点/.test(c.body), 攻击: c => /攻击/.test(c.body), 响应: c => /响应/.test(c.body) }, KN = Object.keys(KIND);
const kindOf = new Map(pool.map(c => [c.id, KN.map(k => (KIND[k](c) ? 1 : 0))]));
const extra = ids => { const p = [0, 0, 0], k = KN.map(() => 0); for (let i = 0; i < ids.length; i++) { kindOf.get(ids[i]).forEach((v, z) => { k[z] += v; }); for (let j = i + 1; j < ids.length; j++) pairOf(ids[i], ids[j]).forEach((v, z) => { p[z] += v; }); } return p.concat(k.map(n => n * n / 10)); };

const at = new Map(pool.map((c, i) => [c.id, i])), CL = RULES.classes.map(c => c.id), P = pool.length;
const NX = PAIR.length + KN.length, OFF = { x: P, c: P + NX, a: P + NX + CL.length }, D = OFF.a + 5 + 2;
function load(dirs) { const out = []; for (const d of dirs.split(',')) for (const f of fs.readdirSync(d)) if (f.endsWith('.jsonl')) for (const l of fs.readFileSync(path.join(d, f), 'utf8').split('\n')) { if (!l) continue; let r; try { r = JSON.parse(l); } catch (e) { continue; } out.push(r); } return out; }
function rowsOf(games) { return games.map(r => { const f = r.b.map((ids, i) => { const ix = ids.map(x => at.get(x)), v = ids.map(() => 1), put = (k, y) => { if (y) { ix.push(k); v.push(y); } }; extra(ids).forEach((y, z) => put(OFF.x + z, y)); put(OFF.c + CL.indexOf(r.c[i]), 1); r.a[i].forEach((y, z) => put(OFF.a + z, (y - 2) / 2)); const t = r.t[i]; put(OFF.a + 5, (Math.max(...t) - 8) / 3); put(OFF.a + 6, (t[0] - 8) / 3); return [Int32Array.from(ix), Float64Array.from(v)]; });
  const ts = [...new Set(r.o.filter(x => x != null))].sort((a, b) => a - b), ev = ts.map(t => [r.o.map((x, i) => (x === t ? i : -1)).filter(i => i >= 0), r.o.map((x, i) => (x == null || x >= t ? i : -1)).filter(i => i >= 0)]).filter(([d, k]) => d.length < k.length); return { f, ev }; }); }
/** 对数似然（越大越好）和梯度、对角曲率 */
function pass(rows, w, G, H) { let ll = 0, m = 0; for (const { f, ev } of rows) { const n = f.length, s = new Float64Array(n), gs = new Float64Array(n), hs = new Float64Array(n); for (let i = 0; i < n; i++) { const [ix, v] = f[i]; let t = 0; for (let k = 0; k < ix.length; k++) t += w[ix[k]] * v[k]; s[i] = t; }
  for (const [d, R] of ev) { let z = 0; for (const j of R) z += Math.exp(-s[j]); for (const i of d) { ll += -s[i] - Math.log(z); gs[i] -= 1; m++; } for (const j of R) { const p = Math.exp(-s[j]) / z; gs[j] += p * d.length; hs[j] += p * (1 - p) * d.length; } }
  if (G) for (let i = 0; i < n; i++) { const [ix, v] = f[i]; for (let k = 0; k < ix.length; k++) { G[ix[k]] += gs[i] * v[k]; H[ix[k]] += hs[i] * v[k] * v[k]; } } } return { ll, m }; }
/** 岭回归式收缩：能力用 lam，其余几乎不收缩；allow 决定哪些特征参与 */
function solve(rows, lam, allow = () => true, iters = 250) { const w = new Float64Array(D), m = new Float64Array(D), L = Float64Array.from({ length: D }, (_, i) => (i < P ? lam : 2)); let H;
  for (let it = 0; it < iters; it++) { const G = new Float64Array(D); H = new Float64Array(D); pass(rows, w, G, H); for (let i = 0; i < D; i++) { if (!allow(i)) continue; const st = (G[i] - L[i] * w[i]) / (H[i] + L[i]); m[i] = 0.8 * m[i] + 0.2 * st; w[i] += (i < P ? 0.9 : 0.35) * m[i]; } } const se = Float64Array.from(H, (h, i) => 1 / Math.sqrt(h + L[i])); return { w, se }; }

if (cmd === 'fit') {
  const games = load(arg('in')), rows = rowsOf(games), cut = Math.floor(rows.length * 0.85), tr = rows.slice(0, cut), te = rows.slice(cut), per = r => (r.ll / r.m);
  const base = per(pass(te, new Float64Array(D))), only = (...fs_) => i => fs_.some(f => f(i)), sk = i => i < P, xt = i => i >= OFF.x && i < OFF.c, rest = i => i >= OFF.c;
  console.log(`${games.length} 局，平均 ${(games.reduce((t, r) => t + r.r, 0) / games.length).toFixed(1)} 回合；每项能力平均出场 ${(games.length * 49 / P).toFixed(0)} 次\n没用来训练的局上，每次退场的预测得分（越大越好，瞎猜=0）：`);
  const sc = (name, r) => console.log(`  ${name}：${((per(pass(te, r.w)) - base) * 1000).toFixed(1)}`);
  if (arg('check', '1') === '1') { sc('只看职阶属性', solve(tr, 30, rest, 120)); for (const lam of [15, 30, 60, 120, 240]) sc(`加能力强度 收缩${lam}`, solve(tr, lam, only(sk, rest), 120)); for (const lam of [30, 60, 120]) sc(`再加搭配 收缩${lam}`, solve(tr, lam, undefined, 120)); }
  const LAM = +arg('lam', 60), { w, se } = solve(rows, LAM), mean = w.slice(0, P).reduce((a, b) => a + b, 0) / P;
  const list = pool.map((c, i) => ({ id: c.id, name: c.name, hr: !!c.hr, w: w[i] - mean, se: se[i] })).sort((a, b) => b.w - a.w), sd = Math.sqrt(list.reduce((t, x) => t + x.w * x.w, 0) / P), show = x => `  ${x.w >= 0 ? '+' : ''}${x.w.toFixed(2)} ±${(1.96 * x.se).toFixed(2)} ${x.hr ? '★' : ' '}${x.name}`, avg = f => { const z = list.filter(f); return (z.reduce((t, x) => t + x.w, 0) / z.length).toFixed(3); };
  console.log(`强度离散度 ${sd.toFixed(3)}；★平均 ${avg(x => x.hr)}，非★平均 ${avg(x => !x.hr)}\n搭配：${PAIR.concat(KN.map(k => k + '²/10')).map((n, i) => `${n} ${w[OFF.x + i].toFixed(3)}±${(1.96 * se[OFF.x + i]).toFixed(3)}`).join('，')}\n属性每+2：${['力', '耐', '敏', '魔', '幸'].map((n, i) => `${n}${w[OFF.a + i].toFixed(2)}`).join(' ')}\n职阶：${CL.map((c, i) => [c, w[OFF.c + i]]).sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${v.toFixed(2)}`).join(' ')}`);
  console.log(`最强\n${list.slice(0, 15).map(show).join('\n')}\n最弱\n${list.slice(-12).reverse().map(show).join('\n')}`);
  if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ games: games.length, lam: LAM, w: Object.fromEntries(list.map(x => [x.id, +x.w.toFixed(3)])), se: Object.fromEntries(list.map(x => [x.id, +x.se.toFixed(3)])), pair: PAIR.map((_, i) => +w[OFF.x + i].toFixed(3)), kind: KN.map((_, i) => +w[OFF.x + PAIR.length + i].toFixed(3)) }));
}

// ---------- 新旧轮抓AI对比 ----------
const brainFrom = f => { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return { w: Object.fromEntries(Object.entries(j.w).map(([id, v]) => [E.cardPrint(byId.get(id)), Math.round(v * 100)])), same: +arg('same', j.pair[0]), hr: +arg('hr', 0) }; };
/** 全AI轮抓一桌：style[i]=每个座位用哪种抓法 */
function draft(seed, style) {
  const cards = pick(Object.keys(packs), 4).flatMap(p => packs[p]).map(c => Object.assign({}, c));
  const d = E.newDraft({ cards, seed, config: { seats: 7, leftover: 'field' }, seatsInit: style.map((_, i) => ({ name: 'P' + i, bot: true })) });
  d.seats.forEach((s, i) => { s.style = style[i]; }); E.start(d);
  if (d.phase !== 'done') throw new Error('轮抓没走完：' + d.phase); return d;
}
if (cmd === 'duel') {
  const A = arg('a', 'trained'), B = arg('b', 'balanced'), t0 = Date.now();
  if (part == null) { const T = {}, err = {}; let diff = 0, d2 = 0, n = 0; jobs([], m => { for (const k in m.T) { const o = T[k] ||= { n: 0, win: 0, rank: 0, hr: 0 }; for (const z in m.T[k]) o[z] += m.T[k][z]; } diff += m.diff; d2 += m.d2; n += m.n; for (const k in m.err) (err[k] ||= []).push(...m.err[k]); }, () => {
    console.log(`${n} 局，用时 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`); for (const k in T) { const o = T[k]; console.log(`  ${E.BOT_STYLES[k] || k}：每个座位胜率 ${(o.win / o.n * 100).toFixed(1)}%（平均水平 14.3%），平均名次 ${(o.rank / o.n).toFixed(2)}/7，保留★ ${(o.hr / o.n).toFixed(1)} 项`); }
    const m = diff / n, se = Math.sqrt((d2 / n - m * m) / n); console.log(`  同一局里两种AI的平均名次差 ${m.toFixed(2)} ± ${(1.96 * se).toFixed(2)}（正数=前者更好）`); for (const k in err) console.log(`出错 ${err[k].length} 局：${k}（种子 ${err[k].slice(0, 3)}）`); }); }
  else {
    E.setBrain(brainFrom(arg('w'))); const [a, z] = range(), T = {}, err = {}; let diff = 0, d2 = 0, n = 0;
    for (let i = a; i < z; i++) { const sd = SEED * 1e6 + (i >> 1); try { // 同一副牌打两次，两种AI换座位
      reseed(sd); const who = pick([0, 1, 2, 3, 4, 5, 6], 7), st = who.map((_, k) => { const x = who.indexOf(k); return x === 6 ? null : (x < 3) !== !!(i & 1) ? A : B; }); st[st.indexOf(null)] = i & 1 ? B : A;
      const d = draft(sd, st), { groups, pool: field } = Gm.groupsFromDraft(d, null, sd), r = battle(sd + 5e8 * (i & 1), groups, field.slice(0, 40)), s = { [A]: [0, 0], [B]: [0, 0] };
      const rank = r.out.map(x => { const v = q => (q == null ? 1e9 : q), hi = r.out.filter(y => v(y) > v(x)).length, eq = r.out.filter(y => v(y) === v(x)).length; return hi + (eq + 1) / 2; }), live = r.out.filter(x => x == null).length;
      st.forEach((k, g) => { const o = T[k] ||= { n: 0, win: 0, rank: 0, hr: 0 }; o.n++; o.win += r.win >= 0 ? +(g === r.win) : (r.out[g] == null ? 1 / live : 0); o.rank += rank[g]; o.hr += d.seats[g].kept.filter(id => d.cards[id].hr).length; s[k][0] += rank[g]; s[k][1]++; });
      const y = s[B][0] / s[B][1] - s[A][0] / s[A][1]; diff += y; d2 += y * y; n++;
    } catch (e) { (err[e.message.split('\n')[0]] ||= []).push(sd); } }
    process.send({ T, diff, d2, n, err }, () => process.exit(0));
  }
}
