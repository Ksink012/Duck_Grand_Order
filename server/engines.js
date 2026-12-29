'use strict';
/* 权威规则引擎加载器：
 * 优先从独立目录 engine/ 加载模块化的纯净规则引擎（无 DOM 依赖，前后端同源）；
 * 若不存在则回退从 index.html 提取。 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadEngines(indexFile) {
  const html = fs.readFileSync(indexFile, 'utf8');
  const engineIndex = path.join(path.dirname(indexFile), 'engine', 'index.js');
  if (fs.existsSync(engineIndex)) {
    const { loadEngineDir } = require(engineIndex);
    const loaded = loadEngineDir(path.dirname(engineIndex));
    return Object.assign({}, loaded, { html });
  }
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
  return { E: ctx.SGEngine, Gm: ctx.SGGame, R: ctx.SGRules, AN: ctx.SGAnalyze, SC: ctx.SGScripts, Chain: ctx.SGChain || null, seed, html };
}

module.exports = { loadEngines };
