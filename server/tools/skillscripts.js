'use strict';
/* 技能脚本小工具
 *   node server/tools/skillscripts.js            看覆盖率
 *   node server/tools/skillscripts.js --composed 拼装器拼出来的能力：原文和读出来的意思，对照着看
 *   node server/tools/skillscripts.js --missing  拼不出来的能力各卡在哪几句
 *   node server/tools/skillscripts.js 能力名 …    打印正文指纹，写脚本时用 */
const path = require('node:path');
const { AN, SC, seed, R } = require('../engines.js').loadEngines(path.join(__dirname, '..', '..', 'index.html'));
const klass = R.classes.flatMap(k => k.abilities.map(a => ({ name: a.name, body: a.text }))), cards = Object.values(seed.cards); const names = process.argv.slice(2);
const once = l => [...new Map(l.map(c => [c.name + c.body, c])).values()];
if (names[0] === '--composed') {
  for (const c of once(cards)) { const r = AN.analyze(c.name, c.body || '', c.fx || ''); if (r.composed) console.log(`【${c.name}】${c.body.replace(/\s*\n\s*/g, ' / ')}\n    ${SC.says(r.script).join('\n    ')}`); }
} else if (names[0] === '--missing') {
  for (const c of once(cards)) { if (AN.analyze(c.name, c.body || '', c.fx || '').script) continue; const m = SC.missing(c.name, c.body || ''); if (m) console.log(`【${c.name}】${m.join('；')}`); }
} else if (names.length) {
  for (const n of names) {
    const hit = new Map(cards.concat(klass).filter(c => c.name === n).map(c => [SC.sum(c.body), c]));
    if (!hit.size) console.log(`没有叫【${n}】的能力`);
    for (const [h, c] of hit) console.log(`S('${n}', '${h}', { });${SC.find(c.name, c.body) ? '  // 已有脚本' : ''}\n${c.body}\n`);
  }
} else {
  const n = { 有脚本: 0, 拼装: 0, 解析全自动: 0, 部分自动: 0, 全靠GM: 0, 没识别出效果: 0 };
  for (const c of cards) { const r = AN.analyze(c.name, c.body || '', c.fx || ''); const s = r.stat; n[r.composed ? '拼装' : r.script ? '有脚本' : s.gm ? (s.auto ? '部分自动' : '全靠GM') : s.auto ? '解析全自动' : '没识别出效果']++; }
  console.log(`共 ${cards.length} 条`); for (const k in n) console.log(`${k}\t${n[k]}\t${(n[k] / cards.length * 100).toFixed(1)}%`);
  const ok = klass.filter(c => { const r = AN.analyze(c.name, c.body); return r.stat.gm === 0 && (r.script || r.stat.auto); }).length; console.log(`职阶技能\t${ok}/${klass.length} 自动`);
}
