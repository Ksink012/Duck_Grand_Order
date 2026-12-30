// 职阶一律用英文原名，不翻译
const terms: Record<string, string> = {
  GM: '主持人',
  AI: '电脑',
  HP: '生命',
  MP: '魔力',
  AC: '护甲',
  AP: '行动点',
  CD: '冷却',
  LIFO: '后进先出',
  MISS: '未命中',
}
const pattern = new RegExp('(?<![a-zA-Z])(' + Object.keys(terms).join('|') + ')(?![a-zA-Z])', 'g')
// 【复合残灵】是能力的名字，不换
// Keep protocol ids, user input and rules data intact. Translate only at display time.
export const zh = (s?: string | null) =>
  s?.replace(pattern, (token) => terms[token]).replace(/篡者/g, '御主').replace(/幻身(?:从者)?/g, '从者').replace(/(?<!复合)残灵/g, '灵基') ?? ''
