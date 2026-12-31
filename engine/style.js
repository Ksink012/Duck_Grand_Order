/* 圣杯杀·时缝之战 个人风格：把操作次数（对局的 g.tally）和抓牌记录（draftCapture）算成两张六维图。
 * 每一项比的都是「同样的场合里，这个人选它的比例」和「一般人选它的比例」，50 分是一般水平，越高说明越偏爱这样打。
 * 只看选了什么，不看输赢。纯函数，浏览器 / Node 通用。
 */
(function (root) {
  // ---------- 战斗 ----------
  const BATTLE = [
    { k: 'atk', name: '进攻', title: '猛攻型', hint: '宣战、迎战、追击、用牌攻击' },
    { k: 'def', name: '防守', title: '稳守型', hint: '响应对手的攻击' },
    { k: 'burst', name: '爆发', title: '爆发型', hint: '用技能、宝具、令咒' },
    { k: 'intel', name: '情报', title: '情报型', hint: '侦查、猜真名' },
    { k: 'move', name: '机动', title: '游走型', hint: '移动、逃离、战后撤离' },
    { k: 'grow', name: '发育', title: '运营型', hint: '据点、吸收残灵、阿克夏之钥' },
  ];
  // 场合 → 每一类选择算进哪一项（空着的不算进任何一项，只算做过一次选择）、一般人的次数（从玩家真打过的对局里数出来的）
  const ACTS = {
    m: { // 地图上
      scout: ['intel', 46], guess: ['intel', 4], move: ['move', 56], flee: ['move', 1], leave: ['move', 1],
      base: ['grow', 18], soak: ['grow', 4], key: ['grow', 2], war: ['atk', 6], stand: ['atk', 3], chase: ['atk', 1],
      power: ['burst', 6], calm: ['', 11], rest: ['', 6],
    },
    s: { atk: ['atk', 22], resp: ['def', 22], cast: ['burst', 7], take: ['', 2] }, // 从者在战斗里
    u: { atk: ['atk', 1], resp: ['def', 3], cast: ['burst', 3], seal: ['burst', 1], take: ['', 1] }, // 御主在战斗里
  };
  const PARTS = Object.keys(ACTS);
  const sum = o => Object.values(o || {}).reduce((t, n) => t + n, 0);

  /** 一局里这个人的操作次数，只留认得的几类；什么都没做过是 null */
  function battleRow(game, by) {
    const y = (game.tally || {})[by], row = {};
    for (const p of PARTS) for (const k in ACTS[p]) { const n = y && y[p] && y[p][k]; if (n > 0) (row[p] ||= {})[k] = n; }
    return PARTS.some(p => row[p]) ? row : null;
  }

  // ---------- 轮抓 ----------
  const DRAFT = [
    { k: 'atk', name: '输出', title: '火力型', hint: '爱抓加伤害、多攻击的' },
    { k: 'def', name: '防护', title: '铁壁型', hint: '爱抓护甲、减伤、反制的' },
    { k: 'res', name: '续航', title: '续航型', hint: '爱抓回复、摸牌、减CD的' },
    { k: 'ctl', name: '控制', title: '控场型', hint: '爱抓限制对手、管地图的' },
    { k: 'rare', name: '稀有', title: '追星型', hint: '有★就先拿★' },
    { k: 'pair', name: '搭配', title: '联动型', hint: '爱凑同角色、同一套机制的' },
  ];
  // 正文里提到哪一类的次数多，这张就偏哪一类
  const KIND = {
    atk: /伤害基准|增伤|伤害\s*[+＋]|造成[^。；\n]{0,14}伤害|(?:发动|进行|视为|发起|追加|额外|使用)[^。；\n]{0,12}攻击|攻击次数|攻击命中|响应难度|贯穿|射击|炮击|子弹|连射|动作\s*[+＋]|[+＋][\dX]动作|额外动作|(?:不|无需)[^。；\n]{0,4}消耗动作|击杀|斩杀|(?:目标|其|对方|角色|从者)[^。；\n]{0,8}流失[^。；\n]{0,5}HP/g,
    def: /减伤|护盾|免疫|(?:防止|抵消|规避|回避|闪避|承受|转移|分担)[^。；\n]{0,10}(?:伤害|攻击)|(?:获得|具有|[+＋])[^。；\n]{0,8}AC|AC\s*[+＋]|受到[^。；\n]{0,12}伤害[^。；\n]{0,6}(?:[-－减]|变为|改为|至多)|(?:进行|成功|用来|用于|无法被|一次)响应|响应成功|反制|HP上限\s*[+＋]|[+＋]\d+HP上限|临时HP|不会(?:死亡|死去|退场)|致命伤害|复活|伤害\s*[-－]/g,
    res: /回复|恢复|摸|抽取?[^。；\n]{0,4}牌|MP上限\s*[+＋]|额外MP|获得[^。；\n]{0,6}MP|手牌上限\s*[+＋]|检索|加入[^。；\n]{0,8}手|CD\s*[-－]|(?:清空|清除|重置|减少)[^。；\n]{0,8}CD|不(?:会)?进入CD|充能\s*[+＋]|御主的MP|洗入|吸收残灵|令咒\s*[+＋]|返还/g,
    ctl: /(?:目标|对方|对手|其他|敌方|该角色|其)[^。；\n]{0,14}(?:无法|不能|不可|弃置|失去)|(?:令|使|让)(?:其|目标|对方)[^。；\n]{0,8}(?:减少|跳过)|弃置(?:其|目标|对方|对手)|失效|沉默|跳过|冻结|魅惑|毒|烧伤|灼烧|灼燃|侵蚀|凋亡|恐惧|夺取|偷取|窃取|强制|(?:动作|MP|AC|手牌上限|MP上限|行动点)\s*[-－]\s*[\dX]|揭示|侦查|移动|据点|相邻|真名|逃离|查看[^。；\n]{0,8}牌/g,
  };
  const kindMemo = new Map();
  /** 一张卡四类各占多少，加起来是1；什么都没提到是空的 */
  function kinds(card) {
    const body = String(card.body || ''); let o = kindMemo.get(body);
    if (!o) {
      o = {}; let n = 0;
      for (const k in KIND) { const m = body.match(KIND[k]); if (m) { o[k] = m.length; n += m.length; } }
      for (const k in o) o[k] /= n;
      if (kindMemo.size < 5000) kindMemo.set(body, o);
    }
    return o;
  }
  // 方括号里的词一样，多半是同一套机制（[酒气]、[奇穴]）；到处都有的通用词不算
  const COMMON = /^(?:被动.*|临时|自由|反制|抹消|护盾|揭示|迅捷|衍生|免疫|伤害免疫|回避|虚色.*|卡[牌片]\d*|颜色不明|.*色|[红绿蓝黑白黄]+|CD.*|充能.*|[\dX+\-*/（）()]*|[^\]]*(?:HP|MP|AC|上限|基准)[^\]]*)$/i;
  const words = card => new Set([...String(card.body || '').matchAll(/\[([^[\]]{2,10})\]/g)].map(m => m[1]).filter(w => !COMMON.test(w)));
  const names = (a, b) => b.character && b.character.length > 1 && String(a.body || '').includes(b.character) || b.name && b.name.length > 1 && String(a.body || '').includes(`【${b.name}】`);
  /** 两张卡是不是一套的：同一个角色、同一套机制，或者正文点了对方的名 */
  function paired(a, b) {
    if (a.character && a.character === b.character) return true;
    const w = words(b);
    return [...words(a)].some(x => w.has(x)) || names(a, b) || names(b, a);
  }

  const r2 = n => Math.round(n * 100) / 100;
  /** 一次轮抓里这个座位（从1数）自己抓的每一手，每一项记 [实际抓到几张, 闭着眼抓平均会有几张, 有得选的次数] */
  function draftRow(cards, picks, seat) {
    const row = {}; let n = 0;
    const add = (k, got, all) => { const x = (row[k] ||= [0, 0, 0]); x[0] += got; x[1] += all; x[2]++; };
    for (const p of picks || []) {
      if (p.seat !== seat || p.source !== 'human' || !cards[p.selected]) continue; // 超时、托管、GM代抓的不算
      const legal = (p.legal || []).filter(id => cards[id]); if (legal.length < 2) continue; // 只剩一张，没得选
      const mean = f => legal.reduce((t, id) => t + f(cards[id], id), 0) / legal.length; n++;
      for (const k in KIND) add(k, kinds(cards[p.selected])[k] || 0, mean(c => kinds(c)[k] || 0));
      const rare = id => { const i = (p.offered || []).indexOf(id); return p.rare && i >= 0 ? !!p.rare[i] : !!cards[id].hr; };
      const mine = (p.priorPicks || []).map(id => cards[id]).filter(Boolean), pair = c => mine.some(x => paired(c, x));
      for (const [k, f] of [['rare', (c, id) => +rare(id)], ['pair', c => +pair(c)]]) { const all = mean(f); if (all > 0 && all < 1) add(k, f(cards[p.selected], p.selected), all); }
    }
    for (const k in row) row[k] = row[k].map(r2);
    return n ? Object.assign(row, { n }) : null;
  }

  // ---------- 一般水平 ----------
  // 固定的底子，加上所有账号自己的记录；每个人最多按 CAP 次算，免得一个人打得多就代表了所有人
  const CAP = 60, BASE_PICKS = { atk: [24, 24, 60], def: [7, 7, 60], res: [15, 15, 60], ctl: [10, 10, 60], rare: [46, 33, 60], pair: [9, 5, 60] };
  const add3 = (x, y, w = 1) => { for (let i = 0; i < 3; i++) x[i] += (y && y[i] || 0) * w; return x; };
  const odds = p => p / (1 - p), keep = p => Math.min(0.98, Math.max(0.01, p));
  /** people：[{ b: 各局, d: 各次轮抓 }, …] */
  function baseline(people) {
    const b = {}, d = {};
    for (const p of PARTS) { b[p] = {}; for (const k in ACTS[p]) b[p][k] = ACTS[p][k][1]; }
    for (const { k } of DRAFT) d[k] = BASE_PICKS[k].slice();
    for (const one of people || []) {
      for (const p of PARTS) {
        const c = {}; for (const r of one.b || []) for (const k in r[p]) if (ACTS[p][k]) c[k] = (c[k] || 0) + r[p][k];
        const w = Math.min(1, CAP / (sum(c) || 1)); for (const k in c) b[p][k] += c[k] * w;
      }
      const n = (one.d || []).reduce((t, r) => t + r.n, 0), w = Math.min(1, CAP / (n || 1));
      for (const r of one.d || []) for (const { k } of DRAFT) add3(d[k], r[k], w);
    }
    return { b, d: Object.fromEntries(DRAFT.map(({ k }) => [k, odds(keep(d[k][0] / d[k][2])) / odds(keep(d[k][1] / d[k][2]))])) }; // 一般人比闭着眼抓更爱它几倍
  }

  // ---------- 打分 ----------
  /** 一共 n 次里做了 got 次，一般人的比例是 p。soft：先当他像一般人那样做过这么多次，次数少的时候往 50 靠 */
  function score(got, n, p, soft) {
    p = keep(p); const r = (odds(keep((got + soft * p) / (n + soft))) / odds(p)) ** 1.5;
    return Math.round(100 * r / (1 + r));
  }
  const EVEN = 58; // 最高的一项也不到这么多，就是均衡型
  function chart(axes, value, n, ok) {
    const list = axes.map(a => ({ k: a.k, name: a.name, hint: a.hint, v: ok ? value(a.k) : 0 }));
    const best = list.reduce((x, y) => (y.v > x.v ? y : x)), top = ok && best.v >= EVEN ? best.k : ''; // 最突出的一项，没有就是空的
    return { n, ok, title: !ok ? '' : top ? axes.find(a => a.k === top).title : '均衡型', top, axes: list };
  }
  const NEED = { b: 20, d: 7 }; // 至少做过这么多次选择才画
  function battle(rows, base = baseline()) {
    const x = Object.fromEntries(BATTLE.map(a => [a.k, [0, 0, 0]])); let all = 0; // [做了几次, 一般人会做几次, 这些场合一共几次]
    for (const p of PARTS) {
      const n = rows.reduce((t, r) => t + sum(r[p]), 0), total = sum(base.b[p]), seen = new Set(); all += n;
      for (const k in ACTS[p]) {
        const ax = ACTS[p][k][0]; if (!ax) continue;
        add3(x[ax], [rows.reduce((t, r) => t + ((r[p] || {})[k] || 0), 0), n * base.b[p][k] / total, seen.has(ax) ? 0 : n]); seen.add(ax);
      }
    }
    return chart(BATTLE, k => (x[k][2] ? score(x[k][0], x[k][2], x[k][1] / x[k][2], 10) : 50), rows.length, all >= NEED.b);
  }
  function draft(rows, base = baseline()) {
    const x = Object.fromEntries(DRAFT.map(a => [a.k, rows.reduce((t, r) => add3(t, r[a.k]), [0, 0, 0])]));
    const usual = k => { const z = base.d[k] * odds(keep(x[k][1] / x[k][2])); return z / (1 + z); };
    return chart(DRAFT, k => (x[k][2] ? score(x[k][0], x[k][2], usual(k), 5) : 50), rows.length, rows.reduce((t, r) => t + r.n, 0) >= NEED.d);
  }

  // ---------- 收记录 ----------
  const num = (n, max) => (Number.isFinite(+n) ? Math.min(max, Math.max(0, +n)) : 0);
  /** 浏览器传来的单人局记录：只留认得的，数字限制在合理范围；不像样的是 null */
  function cleanBattle(r) { const y = {}; for (const p of PARTS) for (const k in ACTS[p]) { const n = Math.floor(num(r && r[p] && r[p][k], 2000)); if (n) (y[p] ||= {})[k] = n; } return PARTS.some(p => y[p]) ? y : null; }
  function cleanDraft(r) {
    const n = Math.floor(num(r && r.n, 40)), y = { n }; if (!n) return null;
    for (const { k } of DRAFT) if (Array.isArray(r[k])) { const t = Math.floor(num(r[k][2], n)); if (t) y[k] = [r2(num(r[k][0], t)), r2(num(r[k][1], t)), t]; }
    return y;
  }

  const api = { BATTLE, DRAFT, NEED, battleRow, draftRow, kinds, paired, baseline, battle, draft, cleanBattle, cleanDraft };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SGStyle = api;
})(typeof self !== 'undefined' ? self : this);
