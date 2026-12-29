/* 浏览器/Vite ESM 桥接入口：加载同源 window 全局或通过 vite plugin / classic scripts 挂载 */
export function getEngineGlobals() {
  const g = typeof window !== 'undefined' ? window : globalThis;
  return {
    Parser: g.SGParser,
    R: g.SGRules,
    E: g.SGEngine,
    Maps: g.SGMaps,
    SC: g.SGScripts,
    AN: g.SGAnalyze,
    Chain: g.SGChain || null,
    Gm: g.SGGame,
  };
}
