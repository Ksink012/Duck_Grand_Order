'use strict';
/* 圣杯杀·时缝之战 独立引擎加载器（Node / Server / 测试通用） */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ENGINE_FILES = [
  'parser.js',
  'rules.js',
  'draft.js',
  'maps.js',
  'scripts.js',
  'analyze.js',
  'chain.js',
  'game.js',
  'style.js',
];

function loadEngineDir(engineDir = __dirname) {
  const ctx = vm.createContext({ console });
  ctx.self = ctx;
  for (const file of ENGINE_FILES) {
    const full = path.join(engineDir, file);
    if (!fs.existsSync(full)) {
      if (file === 'chain.js') continue; // 兼容尚未写入 chain.js 之前
      throw new Error('缺少引擎模块：' + full);
    }
    const code = fs.readFileSync(full, 'utf8');
    vm.runInContext(code, ctx, { filename: `engine/${file}` });
  }
  for (const k of ['SGParser', 'SGRules', 'SGEngine', 'SGMaps', 'SGScripts', 'SGAnalyze', 'SGGame', 'SGStyle']) {
    if (!ctx[k]) throw new Error('引擎缺少 ' + k);
  }
  let seed = { cards: {} };
  const seedFile = path.join(engineDir, 'seed-library.json');
  if (fs.existsSync(seedFile)) {
    try { seed = JSON.parse(fs.readFileSync(seedFile, 'utf8')); } catch (e) { /* ignore */ }
  }
  return {
    Parser: ctx.SGParser,
    R: ctx.SGRules,
    E: ctx.SGEngine,
    Maps: ctx.SGMaps,
    SC: ctx.SGScripts,
    AN: ctx.SGAnalyze,
    Chain: ctx.SGChain || null,
    Gm: ctx.SGGame,
    Style: ctx.SGStyle,
    seed,
  };
}

module.exports = { loadEngineDir, ENGINE_FILES };
