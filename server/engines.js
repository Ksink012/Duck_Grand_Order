'use strict';
/* 从 index.html 里取出规则引擎，在服务器上运行同一份代码。
 * 网页里的引擎（解析器、规则、轮抓、地图、对局）本来就是不依赖页面的纯数据代码，
 * 这样前后端永远是同一套规则，改 index.html 后重启服务器即可。 */
const fs = require('node:fs');
const vm = require('node:vm');

function loadEngines(indexFile) {
  const html = fs.readFileSync(indexFile, 'utf8');
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  const end = blocks.findIndex(b => b.includes('轮抓系统 前端'));
  if (end <= 0) throw new Error('index.html 里找不到规则引擎（「轮抓系统 前端」之前的脚本）');
  const ctx = vm.createContext({ console });
  ctx.self = ctx;
  blocks.slice(0, end).forEach((code, i) => vm.runInContext(code, ctx, { filename: `index.html<script #${i + 1}>` }));
  for (const k of ['SGParser', 'SGRules', 'SGEngine', 'SGMaps', 'SGScripts', 'SGAnalyze', 'SGGame']) if (!ctx[k]) throw new Error('引擎缺少 ' + k);
  const m = html.match(/<script id="seed-library" type="application\/json">([\s\S]*?)<\/script>/);
  let seed = { cards: {} };
  if (m) { try { seed = JSON.parse(m[1]); } catch (e) { /* 内置素材坏了就用空库 */ } }
  return { E: ctx.SGEngine, Gm: ctx.SGGame, R: ctx.SGRules, AN: ctx.SGAnalyze, SC: ctx.SGScripts, seed, html };
}

module.exports = { loadEngines };
