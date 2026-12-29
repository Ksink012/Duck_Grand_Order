'use strict';
// 保留 --index 和现有工具的路径约定，只从页面旁的 engine/ 加载规则和素材。
const path = require('node:path');

function loadEngines(indexFile = path.join(__dirname, '..', 'index.html')) {
  const engineIndex = path.resolve(path.dirname(indexFile), 'engine', 'index.js');
  return require(engineIndex).loadEngineDir();
}

module.exports = { loadEngines };
